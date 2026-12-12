'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const https = require('node:https');
const { EventEmitter } = require('node:events');
const { Readable } = require('node:stream');
const sources = require('../sources');

test('AnimeUnity decodifica gli apostrofi della trama dopo aver letto i metadati', async t => {
  const anime = { title: 'L&#39;isola', plot: 'L&#39;obiettivo è trovare &quot;il tesoro&quot;.' };
  const data = JSON.stringify({ anime, episode: {} }).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  t.mock.method(https, 'request', (options, callback) => {
    const req = new EventEmitter();
    req.end = () => {
      const body = options.path === '/api/top-anime'
        ? JSON.stringify({ data: [{ id: 5, slug: 'isola', title: 'Isola', variants: [] }] })
        : `<div data-page="${data}"></div>`;
      callback(Object.assign(Readable.from([Buffer.from(body)]), { statusCode: 200, headers: {} }));
    };
    return req;
  });
  const detail = await sources.unityDetails(5, 'isola', 10);
  assert.equal(detail.anime.title, "L'isola");
  assert.equal(detail.anime.plot, 'L\'obiettivo è trovare "il tesoro".');
});

test('AnimeSaturn ordina la coda, legge la trama completa e condivide la pagina della serie', async t => {
  const links = ['1', '12', '1', '2', '2.5', '3-4', '10', '12']
    .map(number => `<a href="/episode/serie/ep-${number}">Episodio ${number}</a>`).join('');
  const html = `<title>Serie Streaming Sub ITA</title>
    <script type="application/ld+json">{"name":"Serie","numberOfEpisodes":"??","description":"Inizio…"}</script>
    <div class="text-pretty story-clip">Inizio &amp; fine<br />Seconda riga</div>
    ${links}`;
  let pageReads = 0;
  t.mock.method(https, 'request', (options, callback) => {
    const req = new EventEmitter();
    req.end = () => {
      const rss = options.path === '/rss/episodes';
      if (!rss) {
        assert.equal(options.path, '/anime/serie');
        pageReads++;
      }
      const body = rss ? '<rss><channel><item>/episode/serie/ep-2</item></channel></rss>' : html;
      callback(Object.assign(Readable.from([Buffer.from(body)]), { statusCode: 200, headers: {} }));
    };
    return req;
  });
  const [detail, episodes] = await Promise.all([sources.saturnDetails('serie'), sources.saturnEpisodes('serie')]);
  assert.equal(pageReads, 1);
  assert.deepEqual(episodes.map(e => e.number), ['1', '2', '2.5', '3-4', '10', '12']);
  assert.equal(detail.episodes, episodes.length);
  assert.equal(detail.description, 'Inizio & fine\nSeconda riga');
  assert.deepEqual(detail.editions, ['sub']);
  await sources.saturnEpisodes('serie');
  assert.equal(pageReads, 2);
});
