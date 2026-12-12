'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const https = require('node:https');
const { EventEmitter } = require('node:events');
const { Readable } = require('node:stream');
const sources = require('../sources');
const server = require('../server');

test('il feed conserva puntata zero, lingua e ordine e segnala l’ultima pagina', async t => {
  const anime = { id: 8, slug: 'serie', title: 'Serie', variants: [] };
  t.mock.method(https, 'request', (options, callback) => {
    const req = new EventEmitter();
    req.end = () => {
      let body;
      if (options.path === '/api/top-anime') body = { data: [anime] };
      else {
        const page = Number(new URL(options.path, 'https://example.test').searchParams.get('page'));
        assert.ok([1, 2].includes(page));
        body = { current_page: page, last_page: 2, data: [
          { episode: null },
          ...['ita', 'jpn'].map(language => ({ language, episode: { id: page, number: page - 1, anime } })),
        ] };
      }
      const response = Readable.from([Buffer.from(JSON.stringify(body))]);
      callback(Object.assign(response, { statusCode: 200, headers: {} }));
    };
    return req;
  });
  const first = await sources.latestReleases('unity');
  assert.equal(first.nextPage, 2);
  assert.deepEqual(first.results.map(e => [e.episodeNumber, e.editions]), [[0, ['dub']], [0, ['sub']]]);
  const last = await sources.latestReleases('unity', 2);
  assert.equal(last.nextPage, null);
  assert.equal(last.results[0].episodeNumber, 1);
});

test('il feed RSS usa il numero completo della puntata e ignora le voci senza link', async t => {
  const xml = '<rss><channel><item><category><![CDATA[Serie (ITA)]]></category>' +
    '<link>https://www.animesaturn.net/episode/serie/ep-4.5</link></item><item><title>X</title></item></channel></rss>';
  t.mock.method(https, 'request', (_options, callback) => {
    const req = new EventEmitter();
    req.end = () => callback(Object.assign(Readable.from([Buffer.from(xml)]), { statusCode: 200, headers: {} }));
    return req;
  });
  const { results, nextPage } = await sources.latestReleases('saturn');
  assert.equal(nextPage, null);
  assert.deepEqual(results.map(e => [e.title, e.animeSlug, e.episodeNumber, e.editions]), [['Serie', 'serie', '4.5', ['dub']]]);
});

test('la API rifiuta pagine non valide e preferiti incompleti', async t => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port;
  for (const query of ['source=saturn&page=2', 'page=0', 'page=1.5', 'source=altro']) {
    assert.equal((await fetch(base + '/api/releases?' + query)).status, 400);
  }
  for (const body of ['{', 'null', '{}']) {
    assert.equal((await fetch(base + '/api/watchlist', { method: 'POST', body })).status, 400);
  }
});
