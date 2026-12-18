'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const model = require('../public/anymine/catalog-items');
const sc = 'streamingcommunity', euro = 'eurostreaming';
const settle = () => new Promise(resolve => setImmediate(resolve));
const film = { type: 'film', source: sc, title: 'Ritorno al mare' };
const series = { type: 'tv', source: euro, title: 'Ritorno a casa' };

function fixture() {
  const elements = new Map(), requests = [], opened = [], lead = [];
  const state = { view: 'discover' }, active = { film: [sc], tv: [euro, sc] };
  const document = new EventTarget();
  function element() {
    const inner = new Map();
    return {
      dataset: {}, style: {}, children: [],
      set innerHTML(html) { this.html = html; this.tabs = null; },
      get innerHTML() { return this.html || ''; },
      get childElementCount() { return this.children.length; },
      classList: { toggle(name, value) { this[name] = value; } },
      append(...items) { this.children.push(...items); },
      prepend(item) { this.children.unshift(item); item.remove = () => this.children.splice(this.children.indexOf(item), 1); },
      replaceChildren() { this.innerHTML = ''; this.children = []; },
      querySelectorAll(selector) {
        if (selector !== '[data-section]') return [];
        return this.tabs ||= Array.from(this.innerHTML.matchAll(/data-section="(\w+)"/g), match => ({ dataset: { section: match[1] } }));
      },
      querySelector(selector) {
        if (selector === '.am-search-live') return this.children.find(el => el.className === 'am-search-live');
        if (selector === '[data-anime-empty]') return null;
        if (selector === 'button, .muted') return this.children.find(el => el.anime);
        if (!inner.has(selector)) inner.set(selector, element());
        return inner.get(selector);
      },
      contains(item) { return this.children.includes(item); },
      setAttribute() {}, toggleAttribute(name, value) { this[name] = value; },
      getBoundingClientRect: () => ({ top: 0 }), scrollIntoView() {},
      addEventListener() {}, after() {},
    };
  }
  document.createElement = element;
  const $ = key => {
    if (!elements.has(key)) elements.set(key, element());
    return elements.get(key);
  };
  const domains = {
    enabledSources(type) { return type === 'all' ? [...new Set([...active.tv, ...active.film])] : active[type]; },
    preferredSource: () => active.tv[0], open: type => opened.push(type),
  };
  // Esercita anche la scelta del tipo nella richiesta reale a /api/preview-browse.
  const ctx = vm.createContext({
    $, state, document, AbortController, AbortSignal, URLSearchParams, CustomEvent: Event, clearTimeout, queueMicrotask,
    ResizeObserver: class { disconnect() {} },
    anyCatalogItems: model, anySpotlight: { render: (_, items) => lead.push(items) }, anyDomains: domains,
    esc: String, icon: () => '', renderSearchStatus() {},
    async api(path, { signal } = {}) {
      if (!path.startsWith('/api/preview-browse?')) return { ok: false };
      const args = Object.fromEntries(new URL(path, 'https://local.invalid').searchParams);
      const { source } = args;
      return new Promise(resolve => requests.push({ ...args, signal, finish: (items, more = [], failed = []) =>
        resolve({ source, items, ok: !failed.includes(source), hasMore: more.includes(source) }) }));
    },
  });
  ctx.window = ctx;
  vm.runInContext(fs.readFileSync(require.resolve('../public/anymine/catalog'), 'utf8'), ctx);
  ctx.anyCatalog.card = item => ({ item });
  ctx.anyCatalog.shelf = (title, items) => ({ title, items });
  for (const name of ['search', 'discover']) {
    vm.runInContext(fs.readFileSync(require.resolve('../public/anymine/' + name), 'utf8'), ctx);
  }
  const nav = $('#am-browse');
  const change = (tv, movies) => {
    Object.assign(active, { tv, film: movies });
    document.dispatchEvent(new Event('anymine:playback-preference'));
  };
  return { $, state, change, requests, opened, lead, nav, search: ctx.anySearch, discover: ctx.anyDiscover };
}

test('la Home offre solo i filtri utilizzabili con le fonti scelte separatamente per film e TV', () => {
  const { $, change, discover, nav } = fixture();
  change([euro], [sc]);
  discover.start('all', true);
  assert.match(nav.innerHTML, /Tutti i titoli/);
  assert.match(nav.innerHTML, /Film più popolari/);
  assert.doesNotMatch(nav.innerHTML, /id="am-provider"[^>]+hidden/);
  $('#am-provider').onchange({ target: { value: sc } });
  assert.match(nav.innerHTML, /Tutti i film/);
  assert.doesNotMatch(nav.innerHTML, /data-section="novita"/);
  change([euro], []);
  assert.equal(discover.sourceFilter(), '');
  assert.equal($('#am-anime').hidden, false);
  assert.match(nav.innerHTML, /Tutte le serie TV/);
  assert.match(nav.innerHTML, /id="am-genre"[^>]+hidden/);
  assert.match(nav.innerHTML, /id="am-provider"[^>]+hidden/);
  assert.doesNotMatch(nav.innerHTML, /data-section="(views|cinema)"|StreamingCommunity/);
  change([sc], []);
  assert.match(nav.innerHTML, /data-section="views"/);
  assert.match(nav.innerHTML, /data-section="novita"/);
  assert.doesNotMatch(nav.innerHTML, /data-section="cinema"|id="am-genre"[^>]+hidden/);
});

test('nessuna fonte attiva conserva la Home anime e mostra la gestione mirata nelle sezioni disattivate', () => {
  const { $, change, discover, nav, requests, lead, opened } = fixture();
  change([], []);
  discover.start('all', true);
  assert.equal(nav.hidden, true);
  assert.equal($('#am-anime').hidden, false);
  assert.equal($('#am-online').childElementCount, 0);
  assert.equal($('#am-lead').classList.hidden, true);
  for (const type of ['film', 'tv']) {
    discover.start(type, true);
    const status = $('#am-online').children[0];
    assert.match(status.innerHTML, /Nessuna fonte attiva/);
    assert.doesNotMatch(status.innerHTML, /non disponibile|Caricamento/);
    status.querySelector('button').onclick();
  }
  assert.deepEqual(opened, ['film', 'tv']);
  assert.deepEqual(requests, []);
  assert.deepEqual(lead, []);
  change([euro], []);
  assert.equal(nav.hidden, false);
  assert.equal($('#am-lead').classList.hidden, false);
  assert.equal($('#am-shelves').style.paddingTop, '');
});

test('un archivio in corso viene annullato e ricostruito anche tornando da una scheda', async () => {
  const { $, change, discover, nav, state, requests } = fixture();
  discover.start('tv', true);
  $('#am-provider').onchange({ target: { value: sc } });
  nav.querySelectorAll('[data-section]').find(el => el.dataset.section === 'latest').onclick();
  assert.equal(requests[0].source, sc);
  state.view = 'catalog';
  change([euro], [sc]);
  assert.ok(requests[0].signal.aborted);
  assert.equal(requests.length, 1);
  state.view = 'discover';
  discover.resume();
  assert.equal(discover.sourceFilter(), '');
  assert.equal(requests[1].source, euro);
  assert.equal(requests[1].section, 'latest');
  requests[0].finish([], [], [sc]);
  requests[1].finish([]);
  await settle();
  const status = $('#am-online').children[0].querySelector('[role=status]');
  assert.match(status.textContent, /Nessun titolo/);
  assert.doesNotMatch(status.textContent, /StreamingCommunity/);
});

test('la ricerca aperta elimina subito la fonte spenta e ignora anche risposte tardive', async () => {
  const { $, state, search, requests, change } = fixture();
  state.view = 'search';
  search.results('Ritorno', euro);
  change([], [sc]);
  assert.equal(requests[0].signal.aborted, true);
  assert.equal(requests[1].source, sc);
  requests[1].finish([film], [sc]);
  requests[0].finish([series], [], [euro]);
  await settle();
  const root = $('#am-results');
  assert.equal(root.children[0].title, 'Film');
  assert.equal(search.resultCount(), 1);
  assert.equal(root.children[1].children[0].children[0], 'Carica altri film');
  assert.equal(search.searchIncomplete(), false);
  change([], []);
  assert.equal(search.resultCount(), 0);
  assert.equal(search.searching(), false);
  assert.equal(root.childElementCount, 0);
  assert.equal(requests.length, 2);
});

test('i suggerimenti globali mantengono gli anime e cancellano i risultati della fonte disattivata', async () => {
  const { $, search, requests, change } = fixture();
  const box = $('#gq-results');
  const anime = { anime: true };
  box.append(anime);
  $('#search-dialog').open = true;
  $('#gq').value = 'Ritorno';
  search.suggestions('Ritorno', box);
  assert.deepEqual(requests.map(r => r.source), [euro, sc]);
  change([euro], []);
  assert.ok(requests.slice(0, 2).every(r => r.signal.aborted));
  assert.equal(requests[2].source, euro);
  requests[1].finish([film]);
  requests[2].finish([series]);
  await settle();
  assert.equal(box.children[0].children[0].textContent, 'Serie TV');
  assert.equal(box.children[0].children[1].item.title, series.title);
  change([], []);
  assert.equal(box.children[0].childElementCount, 0);
  assert.equal(box.children[1], anime);
  assert.equal(requests.length, 3);
});

test('una ricerca nascosta riparte solo al rientro e mai quando se ne avvia un’altra', async () => {
  const { state, search, requests, change } = fixture();
  state.view = 'search';
  search.results('Ritorno', sc);
  state.view = 'catalog';
  change([euro], []);
  assert.ok(requests[0].signal.aborted);
  assert.equal(requests.length, 1);
  state.view = 'search';
  search.resumeSearch();
  await settle();
  assert.equal(requests[1].source, euro);
  assert.equal(requests[1].q, 'Ritorno');
  state.view = 'discover';
  change([], [sc]);
  state.view = 'search';
  search.resumeSearch();
  search.results('Partenza');
  await settle();
  assert.deepEqual(requests.map(r => r.q), ['Ritorno', 'Ritorno', 'Partenza']);
});

test('Genere usa solo il tipo attivo di StreamingCommunity, anche cambiando le fonti con un filtro aperto', async () => {
  const { $, change, discover, requests, nav } = fixture();
  const genre = () => $('#am-genre').onchange({ target: { value: 'fantascienza' } });
  discover.start('tv', true);
  genre();
  assert.equal(requests[0].source, sc);
  assert.equal(requests[0].type, 'tv');
  change([euro], [sc]);
  assert.ok(requests[0].signal.aborted);
  assert.match(nav.innerHTML, /id="am-genre"[^>]+hidden/);
  assert.match(nav.innerHTML, /data-section="home" aria-pressed="true"/);
  genre();
  assert.equal(requests.length, 1);
  discover.start('all', true);
  assert.match(nav.innerHTML, /Generi film/);
  genre();
  assert.match($('#am-online').children[0].innerHTML, /Film · Fantascienza/);
  change([sc], []);
  assert.ok(requests[1].signal.aborted);
  assert.deepEqual(requests.map(r => [r.source, r.type, r.section]), [
    [sc, 'tv', 'fantascienza'], [sc, 'film', 'fantascienza'], [sc, 'tv', 'fantascienza'],
  ]);
  requests[1].finish([], [], [sc]);
  requests[2].finish([]);
  await settle();
  assert.doesNotMatch($('#am-online').children[0].querySelector('[role=status]').textContent, /Nessuna risposta/);
});

test('la ricerca da Serie TV perde il vecchio filtro se quella fonte resta attiva solo per i film', async () => {
  const { $, state, discover, search, requests, change } = fixture();
  discover.start('tv', true);
  $('#am-provider').onchange({ target: { value: sc } });
  const selected = discover.sourceFilter();
  assert.equal(selected, sc);
  state.view = 'search';
  search.results('Ritorno', selected);
  change([euro], [sc]);
  assert.ok(requests[0].signal.aborted);
  assert.deepEqual(requests.slice(1).map(r => [r.source, r.type]), [[euro, 'tv'], [sc, 'film']]);
  requests[0].finish([{ ...series, title: 'Ritorno da escludere' }]);
  requests[1].finish([series, film]);
  requests[2].finish([film, { ...series, title: 'Ritorno di una serie disattivata' }]);
  await settle();
  assert.equal(search.resultCount(), 2);
  assert.deepEqual($('#am-results').children[0].items.map(item => item.title), [series.title, film.title]);
});

test('le sezioni Home interrogano solo le fonti che forniscono i titoli richiesti', () => {
  const { change, discover, requests, nav } = fixture();
  const select = key => nav.querySelectorAll('[data-section]').find(el => el.dataset.section === key).onclick();
  change([euro], [sc]);
  discover.start('all', true);
  for (const section of ['latest', 'views', 'cinema', 'novita']) select(section);
  assert.deepEqual(requests.map(r => [r.section, r.source, r.type]), [
    ['latest', euro, 'tv'], ['latest', sc, 'film'], ['views', sc, 'film'],
    ['cinema', sc, 'film'], ['novita', euro, 'tv'],
  ]);
  change([sc], []);
  assert.ok(requests.slice(0, 5).every(r => r.signal.aborted));
  assert.match(nav.innerHTML, /data-section="novita"/);
  assert.doesNotMatch(nav.innerHTML, /data-section="cinema"/);
  assert.deepEqual(requests.slice(5).map(r => [r.section, r.source, r.type]), [['novita', sc, 'tv']]);
  select('views');
  assert.equal(requests.length, 7);
  assert.equal(requests[6].type, 'tv');
  assert.equal(requests[6].source, sc);
});

test('Carica altri si aggiorna in base alle pagine rimaste e perde le richieste della vecchia selezione', async () => {
  const { $, state, change, search, requests } = fixture();
  state.view = 'search';
  change([euro], [sc]);
  search.results('Ritorno');
  requests[0].finish([series], [euro]);
  requests[1].finish([film]);
  await settle();
  const more = $('#am-results').children[1].children[0];
  assert.equal(more.children[0], 'Carica altre serie TV');
  more.onclick();
  assert.equal(requests[2].source, euro);
  assert.equal(requests[2].page, '2');
  change([sc], []);
  assert.ok(requests[2].signal.aborted);
  assert.equal(requests[3].source, sc);
  assert.equal(requests[3].page, '1');
  requests[2].finish([], [], [euro]);
  requests[3].finish([series]);
  await settle();
  assert.equal(search.searchIncomplete(), false);
  assert.equal(search.resultCount(), 1);
  assert.equal($('#am-results').children[0].items[0].source, sc);
});
