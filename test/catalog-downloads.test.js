'use strict';

// Solo file e risposte sintetiche. Nessun server, nemmeno su localhost.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const https = require('node:https');
const { EventEmitter } = require('node:events');
const { identity } = require('../public/anymine/catalog-items');
const { createDownloadService, validRequest } = require('../downloads/service');
const { nodeHttp, catalogUrl } = require('../downloads/node');
const { itemId, ROOT } = require('../downloads/manager');

const origin = 'https://maxstream.video';

function request(format = 'mp4', film = false) {
  const series = { source: film ? 'streamingcommunity' : 'eurostreaming', type: film ? 'film' : 'tv',
    title: 'Prova', year: 2025, poster: 'https://example.invalid/poster.jpg', detailPath: film ? '/it/titles/123-prova' : '/prova/' };
  const episode = film ? { season: 1, episode: 1, number: '1.1' } :
    { season: 1, episode: 2, number: '1.2', title: 'Prova due', next: { season: 2, episode: 1 } };
  return { source: 'catalog', animeKey: 'catalog:' + identity(series), series, episode,
    stream: { format, url: origin + (format === 'mp4' ? '/film.mp4' : '/serie/master.m3u8') } };
}

async function setup(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'anymine-catalog-'));
  t.after(() => fs.rm(root, { force: true, recursive: true }));
  t.mock.method(https, 'get', () => { throw Object.assign(new Error('Rete disattivata'), { permanent: true }); });
  const folder = path.join(root, 'media');
  const dataDir = path.join(root, 'data');
  return {
    service: (build = 'desktop') => createDownloadService({ sources: {}, dataDir, folder, build }),
    folder, mirror: path.join(dataDir, 'downloads-index.json'), index: path.join(folder, ROOT, 'index.json'),
  };
}

async function api(service, body) {
  let response;
  await service.handle({ method: body ? 'POST' : 'GET' }, {}, new URL('http://localhost/api/downloads'), {
    sameOrigin: () => true, readBody: async () => body,
    sendJson: (_res, status, data) => { response = { status, data }; },
  });
  return response;
}

function box(type, content) {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(8 + content.length);
  header.write(type, 4);
  return Buffer.concat([header, content]);
}

function mp4(protectedFile = false) {
  return Buffer.concat([box('ftyp', Buffer.from('isom0000')), box('mdat', Buffer.alloc(1024 ** 2)),
    box('moov', Buffer.from(protectedFile ? 'encv' : 'avc1'))]);
}

async function download(_url, file, { onProgress }) {
  const body = mp4();
  await fs.writeFile(file, body);
  onProgress(body.length, body.length);
  return { status: 200, contentType: 'video/mp4' };
}

test('la coda riservata al desktop non è accessibile via HTTP, web o Android', async t => {
  const { service } = await setup(t);
  const input = request();
  assert.equal(validRequest(input), false);
  for (const build of ['desktop', 'web', 'android']) {
    const app = service(build);
    if (build !== 'desktop') assert.equal(app.enqueueCatalog, undefined);
    assert.equal((await api(app, { episodes: [input] })).status, 400);
    assert.deepEqual((await api(app)).data.items, []);
  }
});

test('URL anonimi e metadati convalidati prima di accodare', async t => {
  const { service } = await setup(t);
  const app = service();
  for (const host of ['vixcloud.cc', 'maxstream.video', 'www.maxstream.video']) {
    assert.equal(catalogUrl('https://' + host + '/a.mp4').hostname, host);
  }
  for (const url of ['http://maxstream.video/a.mp4', 'https://maxstream.video:443/a.mp4',
    'https://foo@maxstream.video/a.mp4', 'https://maxstream.video.invalid/a.mp4', origin + '/a.mp4?',
    origin + '/a.mp4?token=1', origin + '/a.mp4#t', origin + '/a.html', '/a.mp4']) {
    await assert.rejects(app.enqueueCatalog({ ...request(), stream: { format: 'mp4', url } }));
  }
  for (const change of [{ animeKey: 'catalog:x' }, { source: 'unity' },
    { episode: { ...request().episode, number: '1.3' } }, { episode: { ...request().episode, next: { season: 1, episode: 1 } } },
    { series: { ...request().series, source: 'altro' } }]) {
    await assert.rejects(app.enqueueCatalog({ ...request(), ...change }));
  }
  assert.deepEqual((await api(app)).data.items, []);
});

test('film MP4 offline, nessun URL dello stream nelle risposte o negli indici finali', async t => {
  const { service, index, mirror } = await setup(t);
  const call = t.mock.method(nodeHttp, 'download', download);
  const app = service();
  const input = request('mp4', true);
  const queued = await app.enqueueCatalog(input);
  assert.equal(queued.stream, undefined);
  await app.manager.idle();
  const { data } = await api(app);
  const [row] = data.items;
  assert.equal(row.status, 'done');
  assert.equal(row.series.type, 'film');
  assert.equal(call.mock.calls[0].arguments[2].catalogOrigin, origin);
  assert.equal((await fs.stat(app.manager.filePath(row.id, 'video.mp4'))).size, mp4().length);
  for (const value of [JSON.stringify(data), await fs.readFile(index, 'utf8'), await fs.readFile(mirror, 'utf8')]) {
    assert.ok(!value.includes(input.stream.url));
  }
  const reloaded = service();
  assert.equal((await api(reloaded)).data.items[0].id, row.id);
  assert.equal(call.mock.callCount(), 1);
});

test('serie HLS, variante e segmenti sulla stessa origine, playlist locale', async t => {
  const { service } = await setup(t);
  const app = service();
  const manifests = t.mock.method(nodeHttp, 'text', async url => ({ status: 200,
    text: url.endsWith('master.m3u8') ? '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2000\nhd/video.m3u8' :
      '#EXTM3U\n#EXTINF:5,\nprima.ts\n#EXT-X-ENDLIST' }));
  const bytes = t.mock.method(nodeHttp, 'bytes', async () => ({ status: 200, body: Buffer.alloc(4096, 0x47) }));
  const input = request('hls');
  await app.enqueueCatalog(input);
  await app.manager.idle();
  const [row] = (await api(app)).data.items;
  assert.equal(row.status, 'done');
  assert.deepEqual(row.episode, input.episode);
  assert.equal(row.series.detailPath, input.series.detailPath);
  assert.equal(manifests.mock.callCount(), 2);
  assert.equal(bytes.mock.calls[0].arguments[0], origin + '/serie/hd/prima.ts');
  for (const call of [...manifests.mock.calls, ...bytes.mock.calls]) assert.equal(call.arguments[1].catalogOrigin, origin);
  const playlist = await fs.readFile(app.manager.filePath(row.id, 'index.m3u8'), 'utf8');
  assert.match(playlist, /s00000\.ts/);
  assert.doesNotMatch(playlist, /https:/);
});

test('playlist protette, parametri e cambi di origine sono rifiutati prima di richiedere altri file', async t => {
  const { service } = await setup(t);
  const app = service();
  let manifest;
  const texts = t.mock.method(nodeHttp, 'text', async () => ({ status: 200, text: '#EXTM3U\n' + manifest }));
  const bytes = t.mock.method(nodeHttp, 'bytes', async () => ({ status: 403 }));
  for (const line of ['#EXT-X-KEY:METHOD=AES-128,URI="key.bin"\nvideo.ts',
    '#EXT-X-SESSION-KEY:METHOD=SAMPLE-AES,URI="key.bin"\nvideo.ts',
    '#EXT-X-STREAM-INF:BANDWIDTH=2000\nhttps://vixcloud.cc/variant.m3u8',
    '#EXT-X-MAP:URI="https://example.invalid/init.mp4"\nvideo.ts', 'video.ts?token=1',
    '#EXT-X-MAP:URI=https://maxstream.video:443/init.mp4\nvideo.ts',
    'https://maxstream.video:443/video.ts', 'https://example.invalid/video.ts']) {
    manifest = line;
    const queued = await app.enqueueCatalog(request('hls'));
    await app.manager.idle();
    assert.equal((await api(app)).data.items[0].status, 'error');
    await app.manager.remove(queued.id);
  }
  assert.equal(texts.mock.callCount(), 8);
  assert.equal(bytes.mock.callCount(), 0);
});

test('un reindirizzamento verso un altro host viene bloccato prima della seconda connessione', async t => {
  const get = t.mock.method(https, 'get', (_url, _options, callback) => {
    queueMicrotask(() => callback({ statusCode: 302, headers: { location: 'https://vixcloud.cc/film.mp4' }, resume() {} }));
    return new EventEmitter();
  });
  await assert.rejects(nodeHttp.text(origin + '/film.mp4', { catalogOrigin: origin }), /Reindirizzamento/);
  assert.equal(get.mock.callCount(), 1);
});

test('MP4 protetto rifiutato, nessun file riproducibile', async t => {
  const { service, folder } = await setup(t);
  const app = service();
  t.mock.method(nodeHttp, 'download', async (_url, file) => {
    await fs.writeFile(file, mp4(true));
    return { status: 200 };
  });
  const row = await app.enqueueCatalog(request());
  await app.manager.idle();
  assert.equal((await api(app)).data.items[0].status, 'error');
  assert.equal(app.manager.filePath(row.id, 'video.mp4'), null);
  assert.deepEqual(await fs.readdir(path.join(folder, ROOT, row.id)), []);
});

test('la ripresa usa solo l’indice privato e non espone indirizzi negli errori', async t => {
  const { service, mirror, index } = await setup(t);
  const app = service();
  const input = request();
  const attempts = t.mock.method(nodeHttp, 'download', async url => {
    throw Object.assign(new Error('Errore di rete ' + url), { permanent: true });
  });
  await app.enqueueCatalog(input);
  await app.manager.idle();
  const result = await api(app);
  assert.equal(result.data.items[0].status, 'error');
  assert.ok(!JSON.stringify(result).includes(input.stream.url));
  assert.ok(!(await fs.readFile(index, 'utf8')).includes(input.stream.url));
  const local = JSON.parse(await fs.readFile(mirror, 'utf8'));
  assert.deepEqual(local.items[0].stream, input.stream);
  local.items[0].status = 'downloading';
  await fs.writeFile(mirror, JSON.stringify(local));
  local.items[0].stream.url = origin + '/estraneo.mp4';
  await fs.writeFile(index, JSON.stringify(local));
  attempts.mock.mockImplementation(download);
  const restarted = service();
  await api(restarted);
  await restarted.manager.idle();
  assert.equal(attempts.mock.calls[1].arguments[0], input.stream.url);
  assert.equal((await api(restarted)).data.items[0].status, 'done');
});

test('un indice esterno non può avviare o riattivare un download del catalogo', async t => {
  const { service, index } = await setup(t);
  const input = request();
  const id = itemId(input.animeKey, input.episode.number);
  await fs.mkdir(path.dirname(index), { recursive: true });
  await fs.writeFile(index, JSON.stringify({ items: [{ ...input, id, status: 'queued' }] }));
  const call = t.mock.method(nodeHttp, 'download', download);
  const app = service();
  assert.deepEqual((await api(app)).data.items, []);
  await app.manager.idle();
  assert.equal(call.mock.callCount(), 0);
});

test('un vecchio film completato conserva file e ID senza riutilizzare indirizzi della fonte ritirata', async t => {
  const { service, index, mirror } = await setup(t);
  const call = t.mock.method(nodeHttp, 'download', download);
  const app = service();
  const queued = await app.enqueueCatalog(request('mp4', true));
  await app.manager.idle();
  for (const filename of [index, mirror]) {
    const data = JSON.parse(await fs.readFile(filename, 'utf8'));
    const series = data.items[0].series;
    series.source = 'altadefinizione';
    series.detailPath = '/azione/123-example-streaming.html';
    series.detailPaths = { [series.source]: series.detailPath };
    await fs.writeFile(filename, JSON.stringify(data));
  }
  const reloaded = service();
  const [row] = (await api(reloaded)).data.items;
  assert.equal(row.status, 'done');
  assert.equal(row.id, queued.id);
  assert.equal(row.series.source, 'streamingcommunity');
  assert.ok(!JSON.stringify(row.series).includes('123-example'));
  assert.equal((await fs.stat(reloaded.manager.filePath(row.id, 'video.mp4'))).size, mp4().length);
  assert.equal(call.mock.callCount(), 1);
  const legacy = request('mp4', true);
  legacy.series.source = 'altadefinizione';
  await assert.rejects(reloaded.enqueueCatalog(legacy));
});
