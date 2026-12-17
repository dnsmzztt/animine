'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const hls = require('../downloads/hls');
const { createDownloadManager, itemId, ROOT } = require('../downloads/manager');
const { nodeFiles, decryptBlock } = require('../downloads/node');

const KEY = crypto.randomBytes(16);

function encrypt(plain, sequence) {
  const iv = Buffer.alloc(16);
  iv.writeUInt32BE(sequence, 12);
  const cipher = crypto.createCipheriv('aes-128-cbc', KEY, iv);
  return Buffer.concat([cipher.update(plain), cipher.final()]);
}

function segment(sequence) {
  const plain = Buffer.alloc(4096, sequence);
  plain[0] = 0x47;
  return encrypt(plain, sequence);
}

function playlist(count) {
  const lines = ['#EXTM3U', '#EXT-X-TARGETDURATION:4', '#EXT-X-MEDIA-SEQUENCE:0',
    '#EXT-X-KEY:METHOD=AES-128,URI="https://cdn.test/enc.key"'];
  for (let i = 0; i < count; i++) lines.push('#EXTINF:4.000,', `seg${i}.ts?token=t`);
  lines.push('#EXT-X-ENDLIST');
  return lines.join('\n');
}

function fakeHttp(routes) {
  const calls = [];
  return {
    calls,
    async text(url) {
      calls.push(url);
      const route = routes[url];
      const value = typeof route === 'function' ? await route() : route;
      return value === undefined ? { status: 404, text: '' } : { status: value.status || 200, text: value.text ?? value };
    },
    async bytes(url) {
      calls.push(url);
      const route = routes[url];
      const value = typeof route === 'function' ? await route() : route;
      if (value === undefined) return { status: 404, body: Buffer.alloc(0) };
      if (value.status) return { status: value.status, body: value.body || Buffer.alloc(0) };
      return { status: 200, body: value };
    },
    async download(url, file, options) { return routes.download(url, file, options); },
  };
}

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'anymine-dl-'));
}

function manager(root, http, extra = {}) {
  return createDownloadManager({
    files: nodeFiles, http, decryptBlock,
    resolve: async () => ({ kind: 'hls', url: 'https://cdn.test/playlist.m3u8', markers: [{ type: 'op', start: 1, end: 2 }] }),
    settingsFile: path.join(root, 'data', 'downloads.json'),
    mirrorFile: path.join(root, 'data', 'downloads-index.json'),
    defaultFolder: path.join(root, 'media'),
    baseDelay: 1, retries: 2, ...extra,
  });
}

const request = (number = 1) => ({
  source: 'unity', animeKey: 'unity:42',
  series: { title: 'Serie', slug: 'serie', id: 42, poster: null },
  episode: { number, id: 100 + number },
});

function hlsRoutes(count, overrides = {}) {
  const routes = { 'https://cdn.test/playlist.m3u8': playlist(count), 'https://cdn.test/enc.key': KEY };
  for (let i = 0; i < count; i++) routes[`https://cdn.test/seg${i}.ts?token=t`] = segment(i);
  return Object.assign(routes, overrides);
}

test('parsePlaylist sceglie la qualità più alta e rifiuta i byte range', () => {
  const master = hls.parsePlaylist('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=640x360\nlow.m3u8\n' +
    '#EXT-X-STREAM-INF:BANDWIDTH=2,RESOLUTION=1920x1080\nhigh.m3u8', 'https://cdn.test/a/master.m3u8');
  assert.equal(master.variants[0].url, 'https://cdn.test/a/high.m3u8');
  assert.throws(() => hls.parsePlaylist('#EXTM3U\n#EXT-X-BYTERANGE:10@0\n#EXTINF:4,\na.ts', 'https://x.test/'), /non supportato/);
  const local = hls.localPlaylist(hls.parsePlaylist(playlist(2), 'https://cdn.test/playlist.m3u8'));
  assert.match(local, /URI="key0\.bin"/);
  assert.match(local, /s00001\.ts\n#EXT-X-ENDLIST/);
});

test('il controllo HLS legge il contenuto in chiaro anche se il primo byte cifrato sembra HTML', () => {
  const bytes = Buffer.alloc(1024, 0x3c);
  const encrypted = { key: KEY, iv: Buffer.alloc(16), decryptBlock: () => Buffer.from([0x47]) };
  assert.equal(hls.validSegment(bytes, encrypted), true);
  assert.equal(hls.validSegment(bytes), false);
  assert.equal(hls.validSegment(bytes, { ts: false }), false);
  assert.equal(hls.validSegment(Buffer.alloc(1025), encrypted), false);
  assert.equal(hls.validSegment(bytes, { ...encrypted, decryptBlock: () => Buffer.from([0x3c]) }), false);
});

test('scarica un episodio HLS cifrato e lo rende riproducibile dal disco', async () => {
  const root = tempDir();
  const dl = manager(root, fakeHttp(hlsRoutes(6)));
  await dl.load();
  const queued = dl.enqueue(request());
  assert.equal(queued.id, itemId('unity:42', 1));
  await dl.idle();
  const { items } = await dl.list();
  assert.equal(items[0].status, 'done');
  assert.equal(items[0].progress, 1);
  assert.deepEqual(items[0].markers, [{ type: 'op', start: 1, end: 2 }]);
  assert.match(fs.readFileSync(dl.filePath(queued.id, 'index.m3u8'), 'utf8'), /s00005\.ts/);
  assert.equal(fs.readFileSync(dl.filePath(queued.id, 'key0.bin')).length, 16);
  assert.equal(dl.filePath(queued.id, '../downloads.json'), null);
  const diskIndex = JSON.parse(fs.readFileSync(path.join(root, 'media', ROOT, 'index.json'), 'utf8'));
  assert.equal(diskIndex.items[0].id, queued.id);
});

test('ripete i segmenti che rispondono 503 e scarta le pagine HTML', async () => {
  const root = tempDir();
  let busy = 2;
  let broken = true;
  const html = Buffer.concat([Buffer.from('<html>'), Buffer.alloc(2048)]);
  const http = fakeHttp(hlsRoutes(4, {
    'https://cdn.test/seg1.ts?token=t': () => (busy-- > 0 ? { status: 503 } : segment(1)),
    'https://cdn.test/seg2.ts?token=t': () => (broken ? html : segment(2)),
  }));
  const dl = manager(root, http);
  await dl.load();
  const { id } = dl.enqueue(request());
  await dl.idle();
  let item = (await dl.list()).items[0];
  assert.equal(item.status, 'error');
  assert.match(item.error, /non validi/);
  broken = false;
  const before = http.calls.filter(url => url.includes('seg0')).length;
  dl.retry(id);
  await dl.idle();
  item = (await dl.list()).items[0];
  assert.equal(item.status, 'done');
  assert.equal(http.calls.filter(url => url.includes('seg0')).length, before, 'i segmenti già salvati non si riscaricano');
});

test('mette in pausa la coda mentre si guarda in streaming', async () => {
  const root = tempDir();
  const http = fakeHttp(hlsRoutes(3));
  const dl = manager(root, http);
  await dl.load();
  dl.setStreaming(true);
  dl.enqueue(request());
  await new Promise(done => setTimeout(done, 60));
  assert.equal(http.calls.length, 0);
  assert.equal((await dl.list()).pausedForStreaming, true);
  dl.setStreaming(false);
  await dl.idle();
  assert.equal((await dl.list()).items[0].status, 'done');
});

test('riprende un MP4 interrotto dal punto raggiunto', async () => {
  const root = tempDir();
  const full = Buffer.alloc(3 * 1024 ** 2, 7);
  const offsets = [];
  const http = fakeHttp({
    async download(url, file, { offset, onProgress }) {
      offsets.push(offset);
      if (offsets.length === 1) {
        fs.writeFileSync(file, full.subarray(0, 1024 ** 2));
        onProgress(1024 ** 2, full.length);
        throw new Error('connessione persa');
      }
      fs.appendFileSync(file, full.subarray(offset));
      onProgress(full.length, full.length);
      return { status: 206, contentType: 'video/mp4' };
    },
  });
  const dl = manager(root, http, { resolve: async () => ({ kind: 'mp4', url: 'https://ddl.test/ep.mp4' }) });
  await dl.load();
  const { id } = dl.enqueue({ ...request(), source: 'saturn', animeKey: 'saturn:serie' });
  await dl.idle();
  assert.deepEqual(offsets, [0, 1024 ** 2]);
  assert.equal(fs.statSync(dl.filePath(id, 'video.mp4')).size, full.length);
});

test('si ferma quando il disco ha poco spazio libero', async () => {
  const root = tempDir();
  const dl = manager(root, fakeHttp(hlsRoutes(2)), { files: { ...nodeFiles, freeSpace: async () => 1024 } });
  await dl.load();
  dl.enqueue(request());
  await dl.idle();
  assert.match((await dl.list()).items[0].error, /Spazio libero insufficiente/);
});

test('un disco scollegato rende i download non disponibili senza cancellarli', async () => {
  const root = tempDir();
  const dl = manager(root, fakeHttp(hlsRoutes(2)));
  await dl.load();
  const media = path.join(root, 'usb');
  await dl.setFolder(media);
  const { id } = dl.enqueue(request());
  await dl.idle();
  const parked = path.join(root, 'parked');
  fs.renameSync(media, parked);
  let state = await dl.list();
  assert.equal(state.items[0].available, false);
  assert.equal(state.folderAvailable, false);
  assert.equal(dl.filePath(id, 'index.m3u8'), null);

  const restarted = manager(root, fakeHttp({}));
  await restarted.load();
  assert.equal((await restarted.list()).items[0].available, false, 'la copia nella cartella dati elenca il download');
  fs.renameSync(parked, media);
  state = await restarted.list();
  assert.equal(state.items[0].available, true);
  assert.ok(restarted.filePath(id, 'index.m3u8'));
});

test('annullare un download in corso cancella i file', async () => {
  const root = tempDir();
  let release;
  const gate = new Promise(done => { release = done; });
  const http = fakeHttp(hlsRoutes(3, { 'https://cdn.test/seg2.ts?token=t': async () => { await gate; return segment(2); } }));
  const dl = manager(root, http);
  await dl.load();
  const { id } = dl.enqueue(request());
  await new Promise(done => setTimeout(done, 30));
  const removing = dl.remove(id);
  release();
  await removing;
  await dl.idle();
  assert.equal((await dl.list()).items.length, 0);
  assert.equal(fs.existsSync(path.join(root, 'media', ROOT, id)), false);
});

test('cambiare cartella con spostamento porta con sé i download', async () => {
  const root = tempDir();
  const dl = manager(root, fakeHttp(hlsRoutes(2)));
  await dl.load();
  const { id } = dl.enqueue(request());
  await dl.idle();
  const usb = path.join(root, 'usb');
  const state = await dl.setFolder(usb, { move: true });
  assert.equal(state.folder, usb);
  assert.ok(dl.filePath(id, 'index.m3u8').startsWith(usb));
  assert.equal(fs.existsSync(path.join(root, 'media', ROOT, id)), false);
  await assert.rejects(dl.setFolder('relativa'), /scrivere/);
});

const http = require('node:http');
const { createDownloadService, validRequest } = require('../downloads/service');

async function serve(service) {
  const send = (res, code, obj) => {
    res.writeHead(code, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(obj));
  };
  const readBody = async req => {
    let data = '';
    for await (const chunk of req) data += chunk;
    return JSON.parse(data || '{}');
  };
  const sameOrigin = (req, url) => req.headers.origin === url.origin && req.headers['content-type'] === 'application/json';
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (url.pathname === '/api/capabilities') return send(res, 200, service.capabilities);
    if (!await service.handle(req, res, url, { sendJson: send, readBody, sameOrigin })) send(res, 404, {});
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const post = (path, body, headers = {}) => fetch(origin + path, { method: 'POST', body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', Origin: origin, ...headers } });
  return { origin, post, close: () => new Promise(done => server.close(done)) };
}

test('la versione web senza cartella non offre i download', async () => {
  const service = createDownloadService({ sources: {}, dataDir: tempDir(), folder: '', build: 'web' });
  assert.deepEqual(service.capabilities.downloads, { enabled: false, chooseFolder: false, moveFiles: false, offline: false });
  const app = await serve(service);
  try {
    assert.equal((await fetch(app.origin + '/api/downloads')).status, 404);
  } finally { await app.close(); }
});

test('solo il desktop sceglie la cartella; le richieste da altre origini sono rifiutate', async () => {
  const root = tempDir();
  const web = createDownloadService({ sources: {}, dataDir: path.join(root, 'web'), folder: path.join(root, 'web-media'), build: 'web' });
  assert.equal(web.capabilities.downloads.enabled, true);
  assert.equal(web.capabilities.downloads.chooseFolder, false);
  const app = await serve(web);
  try {
    const refused = await app.post('/api/downloads/settings', { folder: path.join(root, 'altrove') });
    assert.equal(refused.status, 403);
    const foreign = await app.post('/api/downloads/settings', { limitBytes: 20 * 1024 ** 3 }, { Origin: 'https://evil.test' });
    assert.equal(foreign.status, 403);
    const invalid = await app.post('/api/downloads', { episodes: [{ source: 'unity', animeKey: 'saturn:x' }] });
    assert.equal(invalid.status, 400);
  } finally { await app.close(); }

  const desktop = createDownloadService({ sources: {}, dataDir: path.join(root, 'desk'), folder: path.join(root, 'desk-media'), build: 'desktop' });
  const appDesktop = await serve(desktop);
  try {
    const moved = await appDesktop.post('/api/downloads/settings', { folder: path.join(root, 'usb') });
    assert.equal(moved.status, 200);
    assert.equal((await moved.json()).folder, path.join(root, 'usb'));
  } finally { await appDesktop.close(); }
});

test('le richieste di download accettano solo dati coerenti', () => {
  const base = { source: 'unity', animeKey: 'unity:42', series: { title: 'Serie', slug: 'serie', id: 42, total: 12 },
    episode: { number: 3, id: 99, next: 4, videos: [{ id: 99, language: 'jpn' }] }, version: { id: 99, language: 'jpn' } };
  assert.equal(validRequest(base), true);
  assert.equal(validRequest({ ...base, animeKey: 'saturn:42' }), false);
  assert.equal(validRequest({ ...base, series: { ...base.series, id: '../x' } }), false);
  assert.equal(validRequest({ ...base, episode: { ...base.episode, number: '../../etc' } }), false);
  assert.equal(validRequest({ ...base, version: { id: 99, language: 'fr' } }), false);
  assert.equal(validRequest({ source: 'saturn', animeKey: 'saturn:serie', series: { title: 'S', slug: 'serie' },
    episode: { number: '12.5' } }), true);
});

test('spostare la cartella durante un download non lascia file nella cartella vecchia', async () => {
  const root = tempDir();
  let release;
  const gate = new Promise(done => { release = done; });
  let first = true;
  const http = fakeHttp(hlsRoutes(4, { 'https://cdn.test/seg3.ts?token=t': async () => {
    if (first) { first = false; await gate; }
    return segment(3);
  } }));
  const dl = manager(root, http);
  await dl.load();
  const { id } = dl.enqueue(request());
  await new Promise(done => setTimeout(done, 30));
  const usb = path.join(root, 'usb');
  const moving = dl.setFolder(usb, { move: true });
  release();
  await moving;
  await dl.idle();
  const item = (await dl.list()).items[0];
  assert.equal(item.status, 'done');
  assert.equal(item.folder, usb);
  assert.ok(fs.existsSync(dl.filePath(id, 'index.m3u8')));
  assert.ok(fs.existsSync(dl.filePath(id, 's00003.ts')));
  assert.equal(fs.existsSync(path.join(root, 'media', ROOT, id)), false);
});

test('gli id restano distinti per episodi simili e chiavi lunghe', () => {
  assert.notEqual(itemId('saturn:x', '1.5'), itemId('saturn:x', '1-5'));
  const long = 'saturn:' + 'a'.repeat(290);
  assert.notEqual(itemId(long, 1), itemId(long, 2));
  assert.ok(itemId(long, 1).length <= 120);
});

test('elimina tutti i download insieme, anche quello in corso', async () => {
  const root = tempDir();
  let release;
  const gate = new Promise(done => { release = done; });
  let blocked = false;
  const routes = hlsRoutes(2);
  const http = fakeHttp(new Proxy(routes, { get(target, key) {
    if (key === 'https://cdn.test/seg1.ts?token=t' && blocked) return async () => { await gate; return segment(1); };
    return target[key];
  } }));
  const dl = manager(root, http);
  await dl.load();
  dl.enqueue(request(1));
  await dl.idle();
  blocked = true;
  dl.enqueue(request(2));
  await new Promise(done => setTimeout(done, 30));
  const ids = (await dl.list()).items.map(item => item.id);
  assert.equal(ids.length, 2);
  const removing = dl.removeMany(ids);
  release();
  assert.equal(await removing, 2);
  await dl.idle();
  assert.equal((await dl.list()).items.length, 0);
  assert.deepEqual(fs.readdirSync(path.join(root, 'media', ROOT)).filter(name => name !== 'index.json'), []);
});

test('la cartella dei download esistenti migra al nuovo nome e resta leggibile al riavvio', async t => {
  const root = tempDir();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { previousName } = require('../public/profile-migration');
  const media = path.join(root, 'media');
  const old = path.join(media, previousName + '-downloads');
  const dl = manager(root, fakeHttp(hlsRoutes(2)));
  await dl.load();
  const { id } = dl.enqueue(request());
  await dl.idle();
  assert.equal(ROOT, 'AnyMine-downloads');
  fs.renameSync(path.join(media, ROOT), old);

  for (let launch = 0; launch < 2; launch++) {
    const next = manager(root, fakeHttp({}));
    await next.load();
    const file = next.filePath(id, 'index.m3u8');
    assert.equal(file, path.join(media, ROOT, id, 'index.m3u8'));
    assert.equal(fs.existsSync(old), false);
    assert.ok(fs.existsSync(file));
    assert.equal((await next.list()).items.length, 1);
  }
});

test('riconosce una chiavetta con il vecchio indice anche se collegata dopo l’avvio', async t => {
  const root = tempDir();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { previousName } = require('../public/profile-migration');
  const usb = path.join(root, 'usb');
  const old = path.join(usb, previousName + '-downloads');
  const dl = manager(root, fakeHttp(hlsRoutes(2)));
  await dl.load();
  await dl.setFolder(usb);
  const { id } = dl.enqueue(request());
  await dl.idle();
  fs.renameSync(path.join(usb, ROOT), old);
  const parked = path.join(root, 'parked');
  fs.renameSync(usb, parked);
  const next = manager(root, fakeHttp({}));
  await next.load();
  assert.equal((await next.list()).folderAvailable, false);
  assert.equal(fs.existsSync(usb), false);
  fs.renameSync(parked, usb);
  const state = await next.list();
  assert.equal(state.items[0].available, true);
  assert.ok(fs.existsSync(next.filePath(id, 'index.m3u8')));
  assert.equal(fs.existsSync(old), false);
});

test('la migrazione ignora cartelle estranee e non sostituisce un indice già presente', async t => {
  const root = tempDir();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { previousName } = require('../public/profile-migration');
  const old = path.join(root, previousName + '-downloads');
  const dest = path.join(root, ROOT);
  fs.mkdirSync(old);
  fs.writeFileSync(path.join(old, 'file.txt'), 'originale');
  assert.equal(await nodeFiles.prepareDownloadRoot(root, ROOT), dest);
  assert.ok(!fs.existsSync(dest));
  await nodeFiles.writeJson(path.join(old, 'index.json'), { version: 1, items: [] });
  await nodeFiles.writeJson(path.join(dest, 'index.json'), { version: 1, items: [{ id: 'presente' }] });
  assert.equal(await nodeFiles.prepareDownloadRoot(root, ROOT), dest);
  assert.equal(fs.readFileSync(path.join(old, 'file.txt'), 'utf8'), 'originale');
  assert.equal((await nodeFiles.readJson(path.join(dest, 'index.json'))).items[0].id, 'presente');
});
