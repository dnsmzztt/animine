'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const https = require('node:https');
const { EventEmitter } = require('node:events');
const { Readable } = require('node:stream');
const sources = require('../sources');
const server = require('../server');

function mockProvider(t, read) {
  t.mock.method(https, 'request', (options, callback) => {
    const req = new EventEmitter();
    req.end = () => {
      const body = read(options);
      if (body instanceof Error) return req.emit('error', body);
      const text = typeof body === 'string' ? body : JSON.stringify(body);
      callback(Object.assign(Readable.from([Buffer.from(text)]), { statusCode: 200, headers: {} }));
    };
    return req;
  });
}

test('associa la stagione a MyAnimeList solo tramite l’ID di Unity o il link di Saturn', async t => {
  mockProvider(t, ({ path }) => {
    if (path === '/api/top-anime') return { data: [{ id: 8, slug: 'serie', title: 'Serie', variants: [] }] };
    if (path === '/rss/episodes') return '<rss><channel><item>/episode/serie/ep-2</item></channel></rss>';
    if (path.endsWith('/serie')) return `
      <script type="application/ld+json">{"name":"Serie"}</script>
      <a href="https://anilist.co/anime/500/">AniList</a>
      <a href="https://myanimelist.net/anime/1234/Serie">MyAnimeList</a>`;
    const anime = { id: 8, mal_id: 1234, anilist_id: 500 };
    const data = JSON.stringify({ anime, episode: {} }).replace(/"/g, '&quot;');
    return `<div data-page="${data}"></div>`;
  });
  assert.equal((await sources.unityDetails('8', 'serie', 45)).malId, 1234);
  assert.equal((await sources.unityDetails('9', 'serie', 45)).malId, null);
  assert.equal((await sources.saturnDetails('serie')).malId, 1234);
});

test('i tempi del video Unity seguono l’edizione e un dato guasto non blocca il player', async t => {
  mockProvider(t, ({ path }) => {
    if (path === '/api/top-anime') return { data: [{ id: 8, slug: 'serie', title: 'Serie', variants: [] }] };
    if (path.startsWith('/anime/')) return `embedUrl&quot;:&quot;https://embed.test/${path.split('/').pop()}&quot;`;
    if (path.startsWith('/master')) return '#EXT-X-STREAM-INF:RESOLUTION=1280x720\nhttps://media.test/episode.m3u8';
    const times = path === '/42' ? JSON.stringify([
      { kind: 'intro', start_time: 253.88, end_time: 342.88 },
      { kind: 'recap', start_time: 100, end_time: 30 },
      { kind: 'unknown', start_time: 100, end_time: 150 },
      { kind: 'outro', start_time: 1340, end_time: 1429 },
    ]) : '[invalid]';
    return `window.streams = [{"name":"Test","url":"https://embed.test/master"}];
      window.masterPlaylist = {};
      window.video = {timestamps: ${times}};`;
  });
  const first = await sources.unityStreamFor(8, 'serie', 42);
  assert.deepEqual(first.segments, [
    { type: 'op', start: 253.88, end: 342.88 }, { type: 'ed', start: 1340, end: 1429 },
  ]);
  const second = await sources.unityStreamFor(8, 'serie', 43);
  assert.deepEqual(second.segments, []);
  assert.equal(second.servers[0].playlist, 'https://media.test/episode.m3u8');
});

test('la API verifica ID, numero, durata e intervalli, condivide le richieste e tollera AniSkip offline', async t => {
  const requests = [];
  mockProvider(t, options => {
    requests.push(options);
    if (options.path.includes('/2?')) return new Error('offline');
    const marker = (skipType, startTime, endTime, episodeLength = 1429.8) =>
      ({ skipType, interval: { startTime, endTime }, episodeLength });
    return { found: true, results: [
      marker('ed', 1340, 1430.1, 1430.2),
      marker('op', 154.2, 244),
      marker('recap', 0, 55),
      marker('op', 10, 100, 1330),
      marker('op', '10', 100),
      marker('ed', 760, 850),
      marker('recap', 10, 2),
      marker('ed', 1380, 1470),
      marker('mixed-ed', 1340, 1410),
    ] };
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port + '/api/markers?';
  for (const query of ['malId=0&episode=1&duration=1430', 'malId=10&episode=1-2&duration=1430',
    'malId=10&duration=1430', 'malId=10&episode=1&duration=Infinity', 'malId=10&episode=1&duration=0']) {
    assert.equal((await fetch(base + query)).status, 400);
  }
  assert.equal(requests.length, 0);
  const lookup = (episode, duration = 1430) =>
    fetch(base + `malId=10&episode=${episode}&duration=${duration}`).then(res => res.json());
  const [a, b] = await Promise.all([lookup(1.5), lookup(1.5)]);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].hostname, 'api.aniskip.com');
  assert.equal(requests[0].path, '/v2/skip-times/10/1.5?types=op&types=ed&types=recap&episodeLength=1430');
  assert.deepEqual(a, b);
  assert.deepEqual(a.segments, [
    { type: 'recap', start: 0, end: 55 },
    { type: 'op', start: 154.2, end: 244 },
    { type: 'ed', start: 1340, end: 1430 },
  ]);
  assert.deepEqual(await lookup(1.5, 1200), { segments: [] });
  assert.deepEqual(await lookup(2), { segments: [] });
  assert.equal(requests.length, 3);
});
