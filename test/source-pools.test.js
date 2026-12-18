'use strict';

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const dns = require('node:dns');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const https = require('node:https');
const { Readable } = require('node:stream');
const { EventEmitter } = require('node:events');
const { createDomainRegistry, defaults, publicLookup, canFailover } = require('../source-domains');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anymine-domains-'));
const previous = process.env.ANYMINE_DATA_DIR;
process.env.ANYMINE_DATA_DIR = dir;
after(() => {
  if (previous === undefined) delete process.env.ANYMINE_DATA_DIR;
  else process.env.ANYMINE_DATA_DIR = previous;
  fs.rmSync(dir, { recursive: true, force: true });
});
const sc = 'streamingcommunity';
const ing = 'https://streamingcommunityz.ing';
const eat = 'https://streamingcommunityz.eat';
const manifest = 'https://raw.githubusercontent.com/dnsmzztt/anymine/main/source-pools.json';
const unity = { status: 200, text: JSON.stringify({ data: [{ id: 2, slug: 'test', title: 'Test', variants: [] }] }) };
const euro = { status: 200, text: '<title>Eurostreaming - Film e serie</title><a href="/film/uno">Uno</a><a href="/serie/due">Due</a>' };
function home(titles) {
  const data = { component: 'Home/Home', props: { sliders: [{ name: 'latest', label: 'Novità', titles }] } };
  return '<title inertia>StreamingCommunity</title><div id="app" data-page="' +
    JSON.stringify(data).replaceAll('"', '&quot;') + '"></div>';
}
const community = { status: 200, text: home([
  { id: 1, slug: 'uno', name: 'Uno', type: 'tv', public: 1 },
  { id: 2, slug: 'due', name: 'Due', type: 'movie', public: 1 },
]) };
const fail = { status: 403, text: 'Forbidden' };

test('mantiene distinti i due cataloghi HTML, blocchi e pagine generiche non attivano una fonte', async () => {
  let response = fail;
  const registry = createDomainRegistry(async () => response);
  for (const [source, catalog, other] of [['streamingcommunity', community, euro], ['eurostreaming', euro, community]]) {
    assert.equal(registry.state[source].origin, null);
    assert.deepEqual(registry.state[source].pool.map(r => r.origin), source === sc ? [ing, eat] : [defaults[source]]);
    for (response of [fail, other, { status: 200, text: '<title>Domain for sale</title>' },
      { status: 200, text: source === 'streamingcommunity' ? catalog.text.replace('data-page=', 'invalid=') :
        catalog.text.replaceAll('href="/', 'href="https://altro.test/') }]) {
      const bad = await registry.check(source, { force: true });
      assert.equal(bad.ok, false);
      assert.equal(bad.origin, null);
      assert.equal(bad.pool[0].ok, false);
      assert.equal(bad.pool[0].reason, response === fail ? 'Accesso negato · HTTP 403' : 'Catalogo non riconosciuto');
    }
    response = catalog;
    const good = await registry.check(source, { force: true });
    assert.equal(good.origin, defaults[source]);
    assert.ok(good.ok && good.pool[0].checkedAt > 0);
    assert.equal(good.pool[0].reason, undefined);
    response = fail;
    const failed = await registry.check(source, { force: true });
    assert.equal(failed.ok, false);
    assert.equal(failed.origin, good.origin);
  }
});

test('passa dal vecchio dominio automatico a evrstrmng.lat dopo la verifica e conserva le scelte manuali', async () => {
  const old = 'https://eurostream.beauty';
  const calls = [];
  const registry = createDomainRegistry(async url => { calls.push(url); return euro; }, { eurostreaming: old });
  assert.equal(registry.state.eurostreaming.origin, null);
  assert.equal((await registry.check('eurostreaming')).origin, 'https://evrstrmng.lat');
  assert.deepEqual(calls, ['https://evrstrmng.lat/']);
  const manual = createDomainRegistry(async () => euro, { eurostreaming: old, pools: { eurostreaming: { manual: [old] } } });
  assert.equal((await manual.check('eurostreaming')).origin, old);
  for (const candidate of ['https://evrstrmng.lat.example.com', 'https://evrstrmng.example']) {
    await assert.rejects(registry.check('eurostreaming', { candidate }), /HTTPS/);
  }
});

test('non rivela dettagli degli errori di rete nelle motivazioni', async () => {
  const registry = createDomainRegistry(async () => { throw new Error('Dati riservati'); });
  const status = await registry.check('eurostreaming');
  assert.equal(status.pool[0].reason, 'Connessione non riuscita');
  await assert.rejects(registry.check('eurostreaming', { candidate: defaults.eurostreaming }),
    error => !/Dati riservati/.test(error.message));
});

test('il controllo completo verifica le alternative ma mantiene il primo catalogo funzionante', async () => {
  const manual = ['https://animeunity.example', 'https://www.animeunity.example'];
  const saved = { unity: manual[0], pools: { unity: { manual } } };
  const registry = createDomainRegistry(async url => url.startsWith(manual[1]) ? fail : unity, saved);
  const first = await registry.check('unity');
  assert.deepEqual(first.pool.map(row => row.ok), [true, null, null]);
  const all = await registry.check('unity', { force: true });
  assert.deepEqual(all.pool.map(row => row.ok), [true, false, true]);
  assert.equal(all.origin, manual[0]);
  assert.equal(all.pool[1].reason, 'Accesso negato · HTTP 403');
});

test('valida manuali, impedisce spostamenti esterni ed evita richieste a URL non ammessi', async () => {
  const calls = [];
  const registry = createDomainRegistry(async (url, opts) => {
    calls.push(url);
    assert.equal(opts.maxRedirects, 0);
    return { status: 302, headers: { location: 'https://example.org/' } };
  });
  for (const candidate of ['https://animeunity.example:9443', 'http://animeunity.example', 'https://user@animeunity.example',
    'https://animeunity.local/', 'https://127.0.0.1/', 'https://[::1]', 'https://animeunity.example/e', 'https://animeunity.example?x=3',
    'https://animesaturn.example', 'https://animeunity.example.my-site.org', {}, null]) {
    await assert.rejects(registry.check('unity', { candidate }), /HTTPS/);
  }
  await assert.rejects(registry.check('__proto__'), /sconosciuta/);
  assert.deepEqual(calls, []);
  await assert.rejects(registry.check('unity', { candidate:'https://animeunity.example' }), /catalogo/);
  assert.deepEqual(calls, ['https://animeunity.example/api/top-anime']);
  assert.equal(registry.state.unity.origin, defaults.unity);
});

test('vive nella copia del profilo, mantiene il formato precedente e conserva solo i manuali validi', async () => {
  const store = require('../store');
  const first = 'https://animeunity.example', second = 'https://www.animeunity.example';
  store.setDomain('unity', first);
  const registry = createDomainRegistry(async () => unity, store.getDomains(), store.setDomain);
  const active = await registry.check('unity', { candidate: second });
  assert.equal(active.origin, second);
  assert.equal(store.getDomains().unity, second);
  assert.deepEqual(active.pool.filter(r => r.manual).map(r => r.origin), [second, first]);
  const reloaded = createDomainRegistry(async url => url.startsWith(first) ? unity : fail, store.getDomains(), store.setDomain);
  assert.equal(reloaded.state.unity.origin, second);
  const recovered = await reloaded.check('unity', { force: true });
  assert.equal(recovered.origin, first);
  assert.equal(recovered.pool.find(r => r.origin === second).ok, false);
  await assert.rejects(reloaded.remove('unity', defaults.unity), /manualmente/);
  await reloaded.remove('unity', first);
  await reloaded.remove('unity', second);
  assert.equal(store.getDomains().unity, defaults.unity);
  assert.deepEqual(store.getDomains().pools.unity.manual, []);
});

test('il controllo automatico aggiorna la lista senza contattare Eurostreaming fino al primo utilizzo', async () => {
  const extra = 'https://eurostreaming.example';
  const visits = [];
  const registry = createDomainRegistry(async url => {
    visits.push(url);
    if (url === manifest) return { status: 200, text: JSON.stringify({
      unity: [], saturn: [], eurostreaming: [extra], streamingcommunity: [],
    }) };
    return url === extra + '/' ? euro : fail;
  });
  await registry.refresh({ background: true });
  assert.ok(visits.includes(defaults.streamingcommunity + '/'));
  assert.ok(!visits.includes(defaults.eurostreaming + '/') && !visits.includes(extra + '/'));
  assert.equal((await registry.catalog('eurostreaming')).ok, true);
  assert.ok(visits.includes(extra + '/'));
});

test('la lista condivisa è un GET fisso senza redirect, si aggiorna senza ritardare la verifica locale', async () => {
  const extra = 'https://eurostreaming.example';
  const visits = [];
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  const registry = createDomainRegistry(async (url, options) => {
    visits.push(url);
    if (url === manifest) {
      assert.equal(options.maxRedirects, 0);
      assert.equal(options.method ?? 'GET', 'GET');
      assert.ok(options.maxBytes <= 16384);
      await waiting;
      return { status: 200, text: JSON.stringify({ unity: [], saturn: [], eurostreaming: [extra], streamingcommunity: [] }) };
    }
    return url === extra + '/' ? euro : fail;
  });
  const first = registry.refresh();
  const second = registry.refresh();
  assert.equal(first, second);
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(visits.includes(defaults.unity+'/api/top-anime'));
  assert.ok(visits.includes(defaults.streamingcommunity+'/'));
  release();
  const state = await first;
  assert.equal(state.eurostreaming.origin, extra);
  assert.equal(state.eurostreaming.pool[0].manual, false);
  await registry.refresh();
  assert.equal(visits.filter(url => url === manifest).length, 1);
});

test('ignora errori, liste troppo grandi e manifest non coerenti senza perdere i candidati salvati', async () => {
  for (const resp of [{ status:404 }, {status:200,text:'<html>404</html>'}, {status:200,text:' '.repeat(16385)},
    {status:200,text:JSON.stringify({unity:['https://animeunity.example'], saturn:[], eurostreaming:['https://example.org'], streamingcommunity:[]})}]) {
    const registry = createDomainRegistry(async url => url === manifest ? resp : fail,
      { pools: { unity: { remote: ['https://animeunity.previous'] } } });
    const data=await registry.refresh();
    assert.deepEqual(data.unity.pool.map(o => o.origin), [defaults.unity, 'https://animeunity.previous']);
  }
});

test('la lookup del socket elimina gli indirizzi locali, anche IPv6 e misti', async t => {
  const answers = ['127.0.0.1', '192.168.0.1', '10.0.0.1', '172.20.1.1', '169.254.169.254', '100.64.10.1',
    '::1', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '2001:db8::1'];
  t.mock.method(dns, 'lookup', (name, opts, callback) => {
    assert.equal(opts.all, true);
    callback(null, answers.map(address => ({ address, family: address.includes(':') ? 6 : 4 })));
  });
  const lookup = all => new Promise((resolve, reject) => publicLookup('animeunity.example', { all }, (error, result) =>
    error ? reject(error) : resolve(result)));
  await assert.rejects(lookup(true), /pubblico/);
  answers.push('1.1.1.1', '2606:4700:4700::1111');
  assert.equal(await lookup(false),'1.1.1.1');
  assert.deepEqual((await lookup(true)).map(r => r.address), answers.slice(-2));
});

test('API domini valida origine e azioni, attiva o rimuove un manuale e aggiorna tutte le fonti', async t => {
  const sources = require('../sources');
  const server = require('../server');
  const original = sources.domains;
  sources.domains = createDomainRegistry(async url => url === manifest ? { status: 404 } : unity);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    sources.domains = original;
    await new Promise(resolve => server.close(resolve));
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  const request = (body, origin = base) => fetch(base + '/api/domains', {
    method: 'POST', headers: { 'Content-Type': 'application/json', origin }, body: JSON.stringify(body),
  });
  const manual = { source: 'unity', candidate: 'https://animeunity.example/' };
  assert.equal((await request(manual, 'https://other.example')).status, 403);
  assert.equal((await request({ action: 'invalid' })).status, 400);
  assert.equal((await request({ source: 'unity', candidate: 'a'.repeat(2100) })).status, 400);
  assert.equal((await request({ source:'bad' })).status, 400);
  assert.equal((await request({ source:'unity', action:'check' })).status, 200);
  assert.equal((await (await request(manual)).json()).origin, 'https://animeunity.example');
  assert.equal((await (await request({ action: 'refresh' })).json()).unity.pool[0].manual, true);
  assert.equal((await (await request({ ...manual, action: 'remove' })).json()).origin, defaults.unity);
  assert.equal((await request({ ...manual, action: 'remove' })).status, 400);
  assert.equal((await (await fetch(base + '/api/domains')).json()).unity.origin, defaults.unity);
});

test('anche le richieste normali a un catalogo non seguono redirect a un altro provider', async t => {
  const sources = require('../sources');
  const visited = [];
  t.mock.method(https, 'request', (options, callback) => {
    visited.push(options.hostname);
    assert.equal(options.lookup, publicLookup);
    const req = new EventEmitter();
    req.end = () => {
      const ok = options.path === '/api/top-anime';
      callback(Object.assign(Readable.from([Buffer.from(ok ? unity.text : '')]),
        { statusCode: ok ? 200 : 302, headers: { location: 'https://www.animesaturn.net/' } }));
    };
    return req;
  });
  await assert.rejects(sources.fetchText(defaults.unity + '/test'), /HTTPS/);
  assert.ok(!visited.includes('www.animesaturn.net'));
});

test('il client HTTP interrompe le risposte che superano il limite dichiarato', async t => {
  const sources = require('../sources');
  t.mock.method(https, 'request', (options, callback) => {
    const req = new EventEmitter();
    req.end = () => callback(Object.assign(Readable.from([Buffer.alloc(10), Buffer.alloc(20)]),
      { statusCode: 200, headers: {} }));
    return req;
  });
  await assert.rejects(sources.fetchText(manifest, { maxBytes: 16, maxRedirects: 0 }), /troppo grande/);
});

test('condivide il GET iniziale e conserva solo serie da Eurostreaming, con percorsi relativi alle schede', async () => {
  const film = '/it/titles/91-il-ritorno', tv = '/it/titles/92-lisola';
  const pages = {
    streamingcommunity: home([
      { id: 91, slug: 'il-ritorno', name: 'Il ritorno', type: 'movie', release_date: '2026-03-16', plot: "Una storia d'amore.", public: 1 },
      { id: 92, slug: 'lisola', name: "L'isola", type: 'tv', release_date: '2024-01-03', public: 1 },
      { id: 93, slug: '../wrong', name: "Altro", type: 'movie', public: 1 },
    ]),
    eurostreaming: `<title>Eurostreaming - Film e Serie TV</title>
      <a href="${defaults.eurostreaming}/film/uno/"><img src="https://image.tmdb.org/t/p/w300/asd.jpg" alt="Uno &amp; due (2022)"></a>
      <a href="/serie/esempio">Stagioni</a>
      <a href="/serie/esempio/">Stagioni</a>
      <a href="https://forbidden.test/film/no">Falso</a>
      <a href="https://u@eurostream.beauty/film/no">Falso</a>
      <a href="/serie/brutta" data-title="&lt;img onerror=bad()&gt;">Sorpresa</a>
      <a href="/serie/altro?play=1">Falso</a>
      <iframe><a href="/serie/test">Falso</a></iframe>
      <script><a href="/film/test">Falso</a></script>`,
  };
  const visits = [];
  const registry = createDomainRegistry(async url => {
    visits.push(url);
    const source = Object.keys(pages).find(key => defaults[key] + '/' === url);
    return source ? { status: 200, text: pages[source] } : fail;
  });
  const refresh = registry.refresh();
  const [a, e] = await Promise.all([registry.catalog('streamingcommunity'), registry.catalog('eurostreaming')]);
  await refresh;
  assert.ok(a.ok && a.checkedAt > 0 && e.ok && e.checkedAt > 0);
  assert.deepEqual(a.items.map(({ type, title, year, detailPath }) => ({ type, title, year, detailPath })), [
    { type: 'film', title: 'Il ritorno', year: 2026, detailPath: film },
    { type: 'tv', title: "L'isola", year: 2024, detailPath: tv },
  ]);
  assert.equal(a.items[0].description, "Una storia d'amore.");
  assert.deepEqual(e.items, [
    { type: 'tv', title: 'Stagioni', detailPath: '/serie/esempio' },
  ]);
  assert.deepEqual(await registry.catalog('streamingcommunity'), a);
  assert.deepEqual(await registry.catalog('eurostreaming'), e);
  for (const source of Object.keys(pages)) {
    assert.equal(visits.filter(url => url === defaults[source] + '/').length, 1);
    assert.ok(!JSON.stringify(registry.state[source]).includes('items'));
  }
  await assert.rejects(registry.catalog('unity'), /non valida/);
});

test('la cache non serve risultati dopo una verifica fallita, un blocco o un problema di rete', async () => {
  let response = euro;
  const registry = createDomainRegistry(async () => {
    if (!response) throw new Error('Offline');
    return response;
  });
  assert.equal((await registry.catalog('eurostreaming')).items.length, 1);
  for (response of [fail, null, { status: 200, text: '<title>In vendita</title>' }]) {
    const current = await registry.check('eurostreaming', { force: true });
    assert.deepEqual(await registry.catalog('eurostreaming'), {
      source: 'eurostreaming', ok: false, items: [], checkedAt: current.checkedAt,
    });
  }
});

test('il catalogo in sola lettura è disponibile solo sul desktop e accetta solo le due fonti HTML', async t => {
  const sources = require('../sources');
  const server = require('../server');
  const original = sources.domains;
  const previous = process.env.ANYMINE_BUILD;
  sources.domains = createDomainRegistry(async url => url === defaults.streamingcommunity + '/' ? community : fail);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    sources.domains = original;
    if (previous === undefined) delete process.env.ANYMINE_BUILD;
    else process.env.ANYMINE_BUILD = previous;
    await new Promise(resolve => server.close(resolve));
  });
  const base = 'http://127.0.0.1:' + server.address().port + '/api/preview-catalog?source=';
  assert.equal((await fetch(base + 'streamingcommunity')).status, 404);
  process.env.ANYMINE_BUILD = 'android';
  assert.equal((await fetch(base + 'streamingcommunity')).status, 404);
  process.env.ANYMINE_BUILD = 'desktop';
  assert.match(await (await fetch(new URL('/', base))).text(), /<html lang="it" class="anymine">/);
  for (const source of ['', 'unity', 'saturn', '__proto__', 'https://example.com']) {
    assert.equal((await fetch(base + source)).status, 400);
  }
  assert.equal((await fetch(base + 'eurostreaming', { method: 'POST' })).status, 404);
  const a = await (await fetch(base + 'streamingcommunity')).json();
  assert.equal(a.source, 'streamingcommunity');
  assert.equal(a.origin, ing);
  assert.equal(a.ok, true);
  // Mantiene l'ordine editoriale del sito anche quando film e serie sono alternati.
  assert.deepEqual(a.items.map(({ title, type, detailPath }) => ({ title, type, detailPath })), [{ title: 'Uno', type: 'tv', detailPath: '/it/titles/1-uno' },
    { title: 'Due', type: 'film', detailPath: '/it/titles/2-due' }]);
  const e = await (await fetch(base + 'eurostreaming')).json();
  assert.equal(e.ok, false);
  assert.deepEqual(e.items, []);
});

test('un vecchio dominio personale non viene usato come indirizzo di StreamingCommunity', async () => {
  const calls = [];
  const registry = createDomainRegistry(async url => { calls.push(url); return community; },
    { altadefinizione: 'https://altadefinizionex.press' });
  assert.equal((await registry.check(sc)).origin, ing);
  for (const candidate of ['https://altadefinizionex.press', 'https://streamingcommunityz.eat.evil.com',
    'http://streamingcommunityz.eat', 'https://user@streamingcommunityz.eat']) {
    await assert.rejects(registry.check('streamingcommunity', { candidate }), /HTTPS/);
  }
  assert.deepEqual(calls, [ing + '/']);
});

test('aggiorna le altre fonti anche con un elenco precedente o un dominio film estraneo', async () => {
  const extra = 'https://animeunity.example';
  const keep = 'https://streamingcommunityz.previous';
  for (const old of [{ altadefinizione: ['https://example.invalid'] }, { streamingcommunity: ['https://example.invalid'] }]) {
    const calls = [];
    const registry = createDomainRegistry(async url => {
      calls.push(url);
      return url === manifest ? { status: 200, text: JSON.stringify({ unity: [extra], saturn: [], eurostreaming: [], ...old }) } : fail;
    }, { pools: { streamingcommunity: { remote: [keep] } } });
    const data = await registry.refresh();
    assert.ok(data.unity.pool.some(row => row.origin === extra));
    assert.deepEqual(data.streamingcommunity.pool.map(row => row.origin), [keep, ing, eat]);
    assert.ok(!calls.some(url => url.includes('example.invalid')));
  }
});

test('un reset temporaneo consente una nuova verifica del catalogo, un rifiuto HTTP resta in cache', async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  for (const reset of [true, false]) {
    let connected = false;
    const read = t.mock.fn(async () => {
      if (connected) return community;
      if (reset) throw Object.assign(new Error('reset'), { code: 'ECONNRESET' });
      return fail;
    });
    const registry = createDomainRegistry(read);
    assert.equal((await registry.catalog('streamingcommunity')).ok, false);
    now += 1000;
    assert.equal((await registry.catalog('streamingcommunity')).ok, false);
    assert.equal(read.mock.callCount(), 2);
    connected = true;
    now += 5000;
    assert.equal((await registry.catalog('streamingcommunity')).ok, reset);
    assert.equal(read.mock.callCount(), reset ? 3 : 2);
  }
});

test('classifica solo errori di rete e HTTP 5xx per il cambio di dominio ad app aperta', () => {
  for (const code of ['ENOTFOUND', 'ECONNRESET', 'ETIMEDOUT', 'ERR_CERT_DATE_INVALID', -7, -105, -101, -356]) {
    assert.equal(canFailover({ code }), true, String(code));
  }
  assert.equal(canFailover(new Error('net::ERR_QUIC_PROTOCOL_ERROR')), true);
  assert.equal(canFailover({ cause: { code: 'ECONNREFUSED' } }), true);
  assert.equal(canFailover(null, 503), true);
  for (const status of [200, 302, 401, 403, 404, 429, 451]) assert.equal(canFailover(null, status), false);
  for (const code of [-3, -20, 'ABORT_ERR', 'ERR_BLOCKED_BY_CLIENT', 'EACCES']) assert.equal(canFailover({ code }), false);
  assert.equal(canFailover(new Error('parametri non validi')), false);
});

test('il dominio già salvato può indirizzare alla nuova home e il successivo avvio ne ricorda la scelta', async () => {
  for (const redirected of [false, true]) {
    const saved = { [sc]: eat }, urls = [];
    const read = async url => {
      urls.push(url);
      if (url === eat + '/') {
        if (redirected) return { status: 301, headers: { location: ing + '/it?old=1' } };
        throw Object.assign(new Error(), { code: 'ECONNRESET' });
      }
      return url === ing + '/' ? community : fail;
    };
    const registry = createDomainRegistry(read, saved, (source, origin) => { saved[source] = origin; });
    const data = await registry.catalog(sc);
    assert.ok(data.ok && data.items.length === 2);
    assert.equal(data.origin, ing);
    const previous = registry.state[sc].pool.find(row => row.origin === eat);
    assert.equal(previous.redirectTo, redirected ? ing : undefined);
    assert.equal(saved[sc], ing);
    assert.deepEqual(urls, [eat + '/', ing + '/']);
    urls.length = 0;
    assert.equal((await createDomainRegistry(read, saved).catalog(sc)).origin, ing);
    assert.deepEqual(urls, [ing + '/']);
  }
});

test('il cambio durante la sessione condivide la verifica, non riprova il dominio caduto e ignora errori in ritardo', async () => {
  let resume;
  const wait = new Promise(resolve => { resume = resolve; });
  const calls = [], writes = [];
  const registry = createDomainRegistry(async url => {
    calls.push(url);
    if (url === ing + '/') await wait;
    return community;
  }, { [sc]: eat }, (_, origin) => writes.push(origin));
  await registry.check(sc);
  const a = registry.failover(sc, eat), b = registry.failover(sc, eat);
  const c = registry.catalog(sc);
  resume();
  const result = await Promise.all([a, b, c]);
  assert.ok(result.every(row => row.ok && row.origin === ing));
  assert.equal(registry.state[sc].pool.find(r => r.origin === eat).ok, false);
  assert.equal((await registry.failover(sc, eat)).origin, ing);
  assert.deepEqual(calls, [eat + '/', ing + '/']);
  assert.deepEqual(writes, [ing]);
});

test('la destinazione del redirect è solo un suggerimento, mai un URL da aprire direttamente', async () => {
  const calls = [];
  const next = 'https://streamingcommunityz.example';
  const registry = createDomainRegistry(async url => { calls.push(url); return community; });
  await registry.check(sc);
  for (const bad of [ing + '/login', 'http://streamingcommunityz.example/', 'https://example.org/', 'https://user@streamingcommunityz.example']) {
    assert.equal((await registry.failover(sc, ing, bad)).ok, false);
    assert.equal(registry.state[sc].origin, ing);
  }
  assert.deepEqual(calls, [ing + '/']);
  const state = await registry.failover(sc, ing, next + '/it/watch/1?secret=private');
  assert.equal(state.origin, next);
  assert.deepEqual(calls, [ing + '/', next + '/']);
  assert.equal(JSON.stringify(state).includes('secret'), false);
  await assert.rejects(registry.failover('unity', defaults.unity), /Fonte non valida/);
});

test('evita cicli di redirect e pagine generiche, senza sostituire l’ultimo indirizzo salvato', async () => {
  for (const bad of [{ status: 302, headers: { location: ing } }, { status: 200, text: '<title>StreamingCommunity</title>' }]) {
    const calls = [];
    const registry = createDomainRegistry(async url => { calls.push(url); return url === ing + '/' ? community : bad; });
    await registry.check(sc);
    const state = await registry.failover(sc, ing);
    assert.equal(state.ok, false);
    assert.equal(state.origin, ing);
    assert.deepEqual((await registry.catalog(sc)).items, []);
    assert.deepEqual(calls, [ing + '/', eat + '/']);
  }
});

test('una riserva lenta non blocca la home e non annulla un passaggio successivo', async () => {
  let hold;
  const delayed = new Promise(resolve => { hold = resolve; });
  let checks = 0;
  const registry = createDomainRegistry(async url => {
    if (url === eat + '/' && ++checks === 1) return delayed;
    return url === ing + '/' || url === eat + '/' ? community : fail;
  });
  const refresh = registry.refresh();
  assert.equal((await registry.catalog(sc)).origin, ing);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(checks, 1);
  assert.equal((await registry.failover(sc, ing)).origin, eat);
  hold(fail);
  await refresh;
  assert.equal((await registry.catalog(sc)).origin, eat);
  assert.equal(registry.state[sc].pool[0].ok, true);
});

test('le copertine ricevono solo le origini SC confermate e mai percorsi, domini scartati o altre fonti', async () => {
  const events = [];
  const registry = createDomainRegistry(async url => url === defaults.eurostreaming + '/' ? euro :
    url === ing + '/' || url === eat + '/' ? community : fail);
  const unsubscribe = registry.onCatalogOrigin(origin => events.push(origin));
  await registry.check('eurostreaming');
  await registry.check(sc);
  await registry.check(sc, { force: true });
  await assert.rejects(registry.check(sc, { candidate: 'https://streamingcommunityz.example' }));
  await registry.failover(sc, ing, eat + '/it/archive?search=private');
  unsubscribe();
  await registry.failover(sc, eat);
  assert.deepEqual(events, [ing, eat]);
});

test('un vecchio dominio che inoltra a quello attivo non è segnalato come una copia autonoma', async () => {
  const registry = createDomainRegistry(async url => url === eat + '/' ?
    { status: 301, headers: { location: ing + '/it' } } : url === ing + '/' ? community : fail);
  const state = (await registry.refresh())[sc];
  assert.equal(state.origin, ing);
  assert.equal(state.pool.find(row => row.origin === eat).redirectTo, ing);
  assert.equal(state.pool.find(row => row.origin === ing).redirectTo, undefined);
});
