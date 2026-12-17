'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createCatalogClient } = require('../desktop/catalog-client');
const { defaults } = require('../source-domains');

const euro = 'https://eurostream.beauty';
const alta = defaults.altadefinizione;
const search = { host: new URL(euro).hostname, locale: 'it', searchTerm: 'Mare aperto' };
const archive = alta + '/api/v1/web/archive?offset=30&limit=30&count=1';

function client(handler = () => new Response('ok')) {
  const calls = [];
  let redirect;
  const read = createCatalogClient({
    fromPartition(name, options) {
      assert.ok(name && !name.startsWith('persist:'));
      assert.equal(options.cache, false);
      return {
        webRequest: { onHeadersReceived(listener) { redirect = listener; } },
        fetch: async (url, init) => {
          calls.push({ url, init });
          return handler(url, init, redirect);
        },
      };
    },
  });
  return { read, calls };
}

test('il dominio attuale usa solo il modulo GET e i percorsi pubblici di Eurostreaming', async () => {
  const { read, calls } = client();
  const base = defaults.eurostreaming;
  assert.equal(base, 'https://evrstrmng.lat');
  for (const path of ['/', '/page/2/', '/?s=Breaking+Bad', '/page/2/?s=Breaking+Bad',
    '/category/serie-tv-archive/', '/category/serie-tv-archive/page/3/', '/breaking-bad-36/']) {
    await read(base + path);
    assert.equal(calls.at(-1).init.method, 'GET');
  }
  for (const path of ['/?s=x&s=y', '/?s=', '/?redirect=x', '/?s=x%00', '/wp-admin/', '/slug/?s=x', '/page/0/']) {
    await assert.rejects(read(base + path));
  }
  await assert.rejects(read(base + '/search-route', { method: 'POST', body: JSON.stringify({ ...search, host: 'evrstrmng.lat' }) }));
  assert.equal(calls.length, 7);
});

test('richiede solo i metadati con la sessione temporanea, senza cookie o header del chiamante', async () => {
  const { read, calls } = client(() => new Response('Città', { headers: {
    'Content-Type': 'text/html', 'Set-Cookie': 'example=1', 'X-Private': 'example',
  } }));
  for (const url of [euro + '/', euro + '/film', euro + '/serie/page/2', euro + '/film/azione/page/4',
    euro + '/novita', euro + '/popolare?media_type=series', euro + '/film/mare-aperto',
    alta + '/', alta + '/cinema', alta + '/serie-tv/123-mare-aperto-streaming.html',
    archive + '&tipo=Serie+TV&sort=Views&genere=Commedia&q=Citt%C3%A0']) {
    const result = await read(url, { headers: { Cookie: 'test=1', Authorization: 'test', 'User-Agent': 'test' } });
    assert.deepEqual(result, { status: 200, text: 'Città', headers: { 'content-type': 'text/html' } });
    const { init } = calls.at(-1);
    assert.equal(init.method, 'GET');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.cache, 'no-store');
    assert.equal(init.redirect, 'manual');
    assert.deepEqual(init.headers, url.startsWith(archive) ? { Accept: 'application/json' } : undefined);
    assert.equal(init.body, undefined);
  }
});

test('accetta solo le origini HTTPS delle due fonti e percorsi pubblici del catalogo', async () => {
  const { read, calls } = client();
  for (const url of ['http://eurostream.beauty/', 'https://user:pass@eurostream.beauty/',
    euro + ':443/', euro + ':8080/', 'https://127.0.0.1/', 'https://[::1]/', 'https://eurostream.local/',
    'https://eurostream.beauty.example.org/', 'https://example.org/', defaults.unity, defaults.saturn,
    euro + '/accedi', euro + '/film/uno#video', euro + '/film/private.js', euro + '/film?token=abc',
    euro + '/search-route', euro + '/film/azione/page/0', alta + '/api/admin', alta + '/accedi', null]) {
    await assert.rejects(read(url));
  }
  await assert.rejects(read(euro, { source: 'altadefinizione' }));
  await assert.rejects(read(euro, { source: 'unity' }));
  await assert.rejects(read(alta, { source: '__proto__' }));
  await assert.rejects(read(euro, { method: 'PUT' }));
  await assert.rejects(read(euro, { body: 'test' }));
  assert.equal(calls.length, 0);
});

test('trasmette esclusivamente il modulo di ricerca pubblico per il dominio attivo', async () => {
  const { read, calls } = client();
  const options = { method: 'POST', headers: { Authorization: 'test' }, body: JSON.stringify(search) };
  await read(euro + '/search-route', options);
  assert.equal(calls[0].init.method, 'POST');
  assert.deepEqual(calls[0].init.headers, { 'Content-Type': 'application/json' });
  assert.deepEqual(JSON.parse(calls[0].init.body), search);
  assert.equal(calls[0].init.credentials, 'omit');
  for (const url of [euro, euro + '/search-route?test=1', alta + '/search-route']) {
    await assert.rejects(read(url, options));
  }
  for (const changes of [{ host: 'example.org' }, { locale: 'fr' }, { token: 'test' }, { searchTerm: ' ' },
    { searchTerm: 'a\nb' }, { searchTerm: 'x'.repeat(121) }, { searchTerm: [1] }]) {
    await assert.rejects(read(euro + '/search-route', { method: 'POST', body: JSON.stringify({ ...search, ...changes }) }));
  }
  await assert.rejects(read(euro + '/search-route', { method: 'POST', body: '{' }));
  assert.equal(calls.length, 1);
});

test('rifiuta parametri dell’archivio sconosciuti, ambigui o fuori limite', async () => {
  const { read, calls } = client();
  for (const url of [archive.replace('offset=30', 'offset=1'), archive.replace('offset=30', 'offset=45000'),
    archive.replace('limit=30', 'limit=3000'), archive.replace('&count=1', ''),
    archive + '&limit=30', archive + '&tipo=Altro', archive + '&q=test%00', archive + '&account=test']) {
    await assert.rejects(read(url));
  }
  assert.equal(calls.length, 0);
});

test('lascia i redirect al registro e non riprova dopo un rifiuto della fonte', async () => {
  const { read, calls } = client(() => calls.length === 1
    ? new Response(null, { status: 302, headers: { location: 'https://example.org/' } })
    : new Response('Access denied', { status: 403 }));
  assert.deepEqual(await read(euro), { status: 302, text: '', headers: { location: 'https://example.org/' } });
  assert.equal(calls.length, 1);
  assert.equal((await read(alta)).status, 403);
  assert.equal(calls.length, 2);
});

test('conserva il 3xx manuale segnalato da Electron prima della cancellazione', async () => {
  const target = 'https://eurostreaming.example/';
  const { read, calls } = client((url, init, redirect) => {
    if (calls.length === 1) {
      redirect({ url, statusCode: 308, responseHeaders: { Location: [target] } }, edits => assert.deepEqual(edits, {}));
    }
    throw new Error('Redirect was cancelled');
  });
  assert.deepEqual(await read(euro), { status: 308, text: '', headers: { location: target } });
  assert.equal(calls.length, 1);
  await assert.rejects(read(euro), /cancelled/);
});

test('limita i byte dopo la decompressione e chiude il flusso eccedente', async () => {
  let cancelled = false;
  const { read } = client(() => new Response(new ReadableStream({
    pull(controller) { controller.enqueue(Buffer.from('é')); },
    cancel() { cancelled = true; },
  }), { headers: { 'Content-Length': '1' } }));
  await assert.rejects(read(euro, { maxBytes: 3 }), /troppo grande/);
  assert.ok(cancelled);
});

test('rispetta annullamento esterno e limite temporale', async () => {
  const { read, calls } = client((url, { signal }) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout ignorato')), 500);
    signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
  }));
  await assert.rejects(read(euro, { signal: AbortSignal.abort() }), { code: 'ABORT_ERR' });
  assert.equal(calls.length, 0);
  await assert.rejects(read(euro, { timeout: 10 }), { code: 'ETIMEDOUT' });
  assert.ok(calls[0].init.signal.aborted);
});

test('interrompe la risposta anche se il flusso si ferma dopo gli header', async () => {
  let cancelled = false;
  const { read } = client(() => new Response(new ReadableStream({
    start(controller) { controller.enqueue(Buffer.from('a')); },
    cancel() { cancelled = true; },
  })));
  const controller = new AbortController();
  const pending = read(euro, { signal: controller.signal });
  setImmediate(() => controller.abort());
  await assert.rejects(pending, { code: 'ABORT_ERR' });
  assert.ok(cancelled);
});

test('un reset di rete consente un solo nuovo GET entro la scadenza iniziale', async () => {
  const { read, calls } = client(() => {
    if (calls.length === 2) return new Response('ok');
    throw new Error('net::ERR_CONNECTION_RESET');
  });
  assert.equal((await read(defaults.eurostreaming)).text, 'ok');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].init.signal, calls[1].init.signal);
  await assert.rejects(read(alta), /CONNECTION_RESET/);
  assert.equal(calls.length, 4);
  await assert.rejects(read(euro + '/search-route', { method: 'POST', body: JSON.stringify(search) }), /CONNECTION_RESET/);
  assert.equal(calls.length, 5);
});
