'use strict';

/* global Hls, initEpisodeActions, loadEpisodeTimings, updateEpisodeActions, downloadBadge, downloadMenuActions,
   localStream, startStreamingPause, stopStreamingPause, openDownloads */

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

const state = {
  source: localStorage.getItem('anymine:source') === 'saturn' ? 'saturn' : 'unity',
  view: 'home',
  watchlist: [],
  progress: {},
  detail: null,      // { source, item, meta, episodes, related }
  player: null,      // { hls, item, ep, epList, idx, auto }
};

// ---------------------------------------------------------------------------
// utils
// ---------------------------------------------------------------------------

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

async function api(path, options) {
  const r = await fetch(path, options);
  if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + (await r.text()).slice(0, 160));
  if (r.status === 204) return;
  return r.json();
}

// Icone Tabler dallo sprite generato da `npm run icons`.
function icon(name, className = '') {
  return `<svg class="ico${className ? ' ' + className : ''}" aria-hidden="true"><use href="/icons.svg#${name}"/></svg>`;
}

// Con `undo` l'avviso mostra un pulsante "Annulla" e resta visibile più a lungo.
function toast(msg, undo) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.toggle('actionable', !!undo);
  if (undo) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'toast-action';
    button.innerHTML = icon('arrow-back-up') + 'Annulla';
    button.onclick = () => {
      t.classList.add('hidden');
      undo();
    };
    t.append(button);
  }
  t.classList.remove('hidden');
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.add('hidden'), undo ? 6000 : 2200);
}

function minutesLeft(record) {
  return Math.max(1, Math.ceil((record.duration - record.position) / 60)) + ' min';
}

function inProgress(record) {
  return !!record && !record.completed && record.position >= 1 && record.position < record.duration;
}

// Progressi raggruppati per serie: chiave "fonte:id" → Map(numero episodio → record).
function progressBySeries() {
  const series = new Map();
  for (const [key, record] of Object.entries(state.progress)) {
    const parts = key.match(/^((unity|saturn):(.+)):([^:]+)$/);
    if (!parts) continue;
    if (!series.has(parts[1])) series.set(parts[1], new Map());
    series.get(parts[1]).set(parts[4], record);
  }
  return series;
}

// Completamento della serie. Con l'elenco episodi è esatto; senza, usa il totale salvato
// e colloca gli episodi numerati 1…N nella loro posizione.
function seriesSummary(records, episodes) {
  if (!records) return null;
  // Il totale più recente: una serie in corso aggiunge episodi nel tempo.
  const latestTotal = [...records.values()].filter(record => record.series?.total)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0]?.series.total;
  const total = episodes?.length || latestTotal || 0;
  if (!total) return null;
  const states = new Array(total).fill(0);
  if (episodes) {
    episodes.forEach((ep, index) => { states[index] = segmentState(records.get(String(ep.number))); });
  } else {
    for (const [number, record] of records) {
      const index = Number(number) - 1;
      if (Number.isInteger(index) && index >= 0 && index < total) states[index] = segmentState(record);
    }
  }
  const done = states.filter(value => value === 1).length;
  return { total, done, states, pct: Math.round(100 * done / total) };
}

function segmentState(record) {
  if (record?.completed) return 1;
  return inProgress(record) && record.duration > 0 ? Math.min(0.99, record.position / record.duration) : 0;
}

// Barra a segmenti della serie: un segmento per episodio, sempre con la percentuale.
function seriesBar(summary) {
  if (!summary) return '';
  const label = summary.done + ' di ' + summary.total + ' episodi visti';
  const bar = summary.total > 40
    ? `<i class="fill" style="width:${summary.pct}%"></i>`
    : summary.states.map(value => value === 1 ? '<i class="done"></i>'
      : value > 0 ? `<i class="part" style="--part:${Math.round(value * 100)}%"></i>` : '<i></i>').join('');
  return `<div class="series-progress" title="${label}">
    <div class="series-bar${summary.total > 40 ? ' continuous' : ''}" role="img" aria-label="${label}">${bar}</div>
    <span class="series-pct">${summary.pct}%</span>
  </div>`;
}

function fmtTime(s) {
  if (!isFinite(s) || s <= 0) return '0:00';
  const h = Math.floor(s / 3600);
  const m = Math.floor(s / 60) % 60;
  const sec = Math.floor(s % 60);
  const minutes = h ? h + ':' + String(m).padStart(2, '0') : String(m);
  return minutes + ':' + String(sec).padStart(2, '0');
}

// ---------------------------------------------------------------------------
// views
// ---------------------------------------------------------------------------

function scrollContainer() {
  return document.documentElement.classList.contains('desktop-shell') ? $('#app') : document.scrollingElement;
}

function showView(name) {
  if (state.player && name !== 'player') closePlayer();
  state.view = name;
  document.body.classList.toggle('watching', name === 'player');
  $$('.view').forEach((v) => v.classList.add('hidden'));
  $('#view-' + name).classList.remove('hidden');
  if (name === 'home') renderResumeRow();
  for (const card of $$('#view-' + name + ' [data-progress-key]')) updateEpisodeProgress(card);
  $$('.nav-item[data-view]').forEach(b => {
    b.classList.toggle('active', b.dataset.view === name);
    if (b.dataset.view === name) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  scrollContainer().scrollTop = 0;
  window.anyMine?.onView(name);
}

// ---------------------------------------------------------------------------
// cards
// ---------------------------------------------------------------------------

function cardAction(card, title, action) {
  const button = document.createElement('button');
  button.className = 'card-open';
  button.setAttribute('aria-label', title);
  button.onclick = action;
  card.prepend(button);
}

function cardPoster(url) {
  url = window.anyCatalog?.imageUrl?.(url) ?? url;
  return url ? `<img class="poster" src="${esc(url)}" alt="" loading="lazy">` : '<div class="noimg" aria-hidden="true"></div>';
}

// Episodio: linea rossa sull'immagine e minuti rimanenti, mai una percentuale.
function updateEpisodeProgress(card) {
  const record = state.progress[card.dataset.progressKey];
  const watching = inProgress(record);
  const badge = card.querySelector('.badge.ep');
  badge.classList.toggle('hidden', !record?.completed && !watching);
  badge.innerHTML = record?.completed ? icon('circle-check') + '<span class="sr-only">Visto</span>'
    : watching ? icon('hourglass-low') + esc(minutesLeft(record)) : '';
  const line = card.querySelector('.episode-progress');
  line.style.width = (record?.completed ? 100 : watching ? 100 * record.position / record.duration : 0) + '%';
  line.parentElement.classList.toggle('has-progress', !!record?.completed || watching);
}

function favoriteLabel(faved) {
  return icon(faved ? 'heart-filled' : 'heart') + (faved ? 'Nei preferiti' : 'Preferiti');
}

function reflectFavorite(button, active) {
  button.setAttribute('aria-pressed', String(active));
  button.title = active ? 'Rimuovi dai preferiti' : 'Aggiungi ai preferiti';
  button.innerHTML = icon(active ? 'heart-filled' : 'heart');
  button.classList.toggle('faved', active);
}

function bindAnimeFavorite(button, item) {
  const key = seriesKey(item);
  button.dataset.favKey = key;
  button.setAttribute('aria-label', 'Preferiti · ' + item.title);
  reflectFavorite(button, state.watchlist.some(w => w.key === key));
  button.onclick = async event => {
    event.stopPropagation();
    try { await toggleFav(item); }
    catch { toast('Modifica dei preferiti non riuscita'); }
  };
}

function sourceName(source) {
  return source === 'saturn' ? 'AnimeSaturn' : 'AnimeUnity';
}

const editionLabels = { dub: 'AUDIO ITA', sub: 'SUB ITA' };

function editionBadges(item) {
  return (item.editions || []).filter(key => key === 'dub' || key === 'sub')
    .map(key => '<span class="badge edition-' + key + '">' + editionLabels[key] + '</span>').join('');
}

function cardCaption(title, primary, secondary) {
  return `<div class="meta">
    <div class="title">${esc(title)}</div>
    <div class="card-facts">${primary ? `<span class="card-fact">${esc(primary)}</span>` : ''}
      ${secondary ? `<span class="card-extra">${esc(secondary)}</span>` : ''}</div>
  </div>`;
}

const seriesMetadata = new Map();

function seriesCounts(item) {
  const count = Number(item.episodes);
  const seasons = Number(item.seasons);
  return [
    count > 0 ? count + (count === 1 ? ' episodio' : ' episodi') : '',
    seasons > 1 ? seasons + ' stagioni' : '',
  ].filter(Boolean).join(' – ');
}

function loadVisibleCardFacts(card, item) {
  const path = item.source === 'unity'
    ? '/api/unity/summary/' + item.id : '/api/saturn/details/' + encodeURIComponent(item.animeSlug || item.slug);
  const observer = new IntersectionObserver(async ([entry]) => {
    if (!entry.isIntersecting) return;
    observer.disconnect();
    let cached = seriesMetadata.get(path);
    if (!cached || cached.expires < Date.now()) {
      cached = { result: api(path), expires: Date.now() + 10 * 60_000 };
      seriesMetadata.set(path, cached);
    }
    try {
      const details = await cached.result;
      item.episodes ||= Number(details.episodes) || null;
      item.seasons ||= Number(details.seasons) || null;
      item.year ||= String(details.year || '').match(/^\d{4}/)?.[0];
      if (!item.editions?.length) item.editions = details.editions || [];
      card.querySelector('.edition-badges').innerHTML = editionBadges(item);
      if (card.classList.contains('series-card')) card.querySelector('.meta').outerHTML = cardCaption(item.title, seriesCounts(item), item.year);
    } catch {
      seriesMetadata.delete(path);
    }
  });
  observer.observe(card);
}

function animeCard(it) {
  const card = document.createElement('div');
  card.className = 'card series-card';
  const score = it.score ? `<span class="badge score">${icon('star-filled')}${it.score.toFixed(1)}</span>` : '';
  card.innerHTML = `
    <div class="poster-wrap">
      ${cardPoster(it.poster)}
      <div class="ep-overlay">
        <div class="card-badges"><span class="badge ${it.source}">${sourceName(it.source).toUpperCase()}</span><span class="edition-badges">${editionBadges(it)}</span></div>
        ${score}
      </div>
      <button type="button" class="fav-btn"></button>
    </div>
    ${cardCaption(it.title, seriesCounts(it), it.year)}`;
  if (!Number(it.episodes) || !it.editions?.length) loadVisibleCardFacts(card, it);
  bindAnimeFavorite(card.querySelector('.fav-btn'), it);
  cardAction(card, it.title, () => openDetail(it));
  return card;
}

function episodeCard(it, playOnOpen = true) {
  const card = document.createElement('div');
  card.className = 'card';
  card.dataset.progressKey = progressKeyFor(it) + ':' + it.episodeNumber;
  card.innerHTML = `
    <div class="poster-wrap">
      ${cardPoster(it.poster)}
      <div class="ep-overlay">
        <div class="card-badges"><span class="badge ${it.source}">${sourceName(it.source).toUpperCase()}</span><span class="edition-badges">${editionBadges(it)}</span></div>
        <span class="badge ep hidden"></span>
      </div>
      <div class="episode-progress" aria-hidden="true"></div>
    </div>
    ${cardCaption(it.title, 'Episodio ' + (it.episodeNumber ?? '—'), it.runtime ? Math.round(it.runtime / 60) + ' min' : '')}`;
  updateEpisodeProgress(card);
  if (it.source === 'saturn' && !it.editions?.length && it.animeSlug) loadVisibleCardFacts(card, it);
  const label = [it.title, 'Episodio ' + it.episodeNumber, ...(it.editions || []).map(key => editionLabels[key])].filter(Boolean).join(' · ');
  const series = episodeSeries(it);
  if (window.anyMine) {
    const heart = document.createElement('button');
    heart.type = 'button';
    heart.className = 'fav-btn';
    bindAnimeFavorite(heart, series);
    card.querySelector('.poster-wrap').append(heart);
  }
  cardAction(card, label, () => openDetail(series, playOnOpen ? it.episodeNumber : null));
  return card;
}

function episodeSeries(it) {
  return { source: it.source, id: it.animeId, slug: it.animeSlug, title: it.title,
    poster: it.poster, editions: it.editions, preferredEdition: it.editions?.[0] };
}

function progressKeyFor(it) {
  return it.source === 'unity' ? 'unity:' + it.animeId : 'saturn:' + it.animeSlug;
}

function seriesKey(item) {
  return item.source === 'unity' ? 'unity:' + item.id : 'saturn:' + item.slug;
}

function renderRow(containerId, items, isEpisode, playOnOpen = true) {
  const el = $('#' + containerId);
  el.innerHTML = '';
  for (const it of items) {
    el.appendChild(isEpisode ? episodeCard(it, playOnOpen) : animeCard(it));
  }
  el.scrollLeft = 0;
  updateRowControls(el);
}

function updateRowControls(row) {
  const controls = row.previousElementSibling.querySelector('.row-controls');
  if (!controls) return;
  const end = row.scrollWidth - row.clientWidth;
  controls.hidden = end <= 1;
  controls.firstElementChild.disabled = row.scrollLeft <= 1;
  controls.lastElementChild.disabled = row.scrollLeft >= end - 1;
}

function initRowControls() {
  const observer = new ResizeObserver(entries => {
    for (const { target } of entries) updateRowControls(target);
  });
  for (const row of $$('.row')) {
    const header = row.previousElementSibling;
    const section = header.querySelector('h2').textContent;
    const controls = document.createElement('div');
    controls.className = 'row-controls';
    controls.hidden = true;
    for (const direction of [-1, 1]) {
      const arrow = document.createElement('button');
      arrow.setAttribute('aria-label', section + (direction < 0 ? ' · Scorri a sinistra' : ' · Scorri a destra'));
      arrow.setAttribute('aria-controls', row.id);
      arrow.onclick = () => {
        const [first, second] = row.children;
        if (!second) return;
        const step = second.offsetLeft - first.offsetLeft;
        const count = Math.max(1, Math.floor(row.clientWidth / step));
        row.scrollBy({ left: direction * count * step });
      };
      controls.appendChild(arrow);
    }
    header.appendChild(controls);
    observer.observe(row);
    row.addEventListener('scroll', () => updateRowControls(row), { passive: true });
  }
}

function catalogMessage(container, message, retry) {
  const status = document.createElement('div');
  status.className = 'muted';
  status.setAttribute('role', 'status');
  status.textContent = message;
  if (retry) {
    const button = document.createElement('button');
    button.className = 'btn ghost';
    button.textContent = 'Riprova';
    button.onclick = retry;
    status.append(document.createElement('br'), button);
  }
  container.replaceChildren(status);
  if (container.classList.contains('row')) updateRowControls(container);
}

// ---------------------------------------------------------------------------
// watchlist / favorites
// ---------------------------------------------------------------------------

async function loadWatchlist() {
  const d = await api('/api/watchlist');
  state.watchlist = d.items || [];
  refreshAnimeFavorites();
}

// Ogni risposta contiene l'intera lista: applica le modifiche nell'ordine dei clic.
let watchlistWrite = Promise.resolve();
const pendingFavorites = new Set();
async function toggleFav(it) {
  const key = seriesKey(it);
  if (pendingFavorites.has(key)) return;
  pendingFavorites.add(key);
  const write = watchlistWrite.then(() => updateFavorite(it, key));
  watchlistWrite = write.catch(() => {});
  try { await write; }
  finally { pendingFavorites.delete(key); }
}

async function updateFavorite(it, key) {
  if (state.watchlist.some((w) => w.key === key)) {
    const d = await api('/api/watchlist/' + encodeURIComponent(key), { method: 'DELETE' });
    state.watchlist = d.items;
    toast('Rimosso dai preferiti');
  } else {
    const d = await api('/api/watchlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source: it.source,
        id: it.id || null,
        slug: it.slug || null,
        title: it.title,
        poster: it.poster || null,
        year: it.year || null,
        editions: it.editions,
      }),
    });
    state.watchlist = d.items;
    toast('Aggiunto ai preferiti');
  }
  if (state.view === 'watchlist') {
    const active = document.activeElement;
    const grid = $('#watchlist-grid');
    const index = [...grid.children].indexOf(active.closest('.card'));
    renderWatchlist();
    if (index >= 0) {
      const replacement = grid.children[Math.min(index, grid.children.length - 1)];
      (replacement?.querySelector('.card-open') || $('[data-view="watchlist"]')).focus();
    }
  }
  refreshAnimeFavorites(key);
}

function refreshAnimeFavorites(key) {
  const saved = new Set(state.watchlist.map(w => w.key));
  for (const button of $$('[data-fav-key]')) {
    if (!key || button.dataset.favKey === key) reflectFavorite(button, saved.has(button.dataset.favKey));
  }
  if (state.view === 'detail' && $('#detail-fav')) {
    const faved = saved.has(seriesKey(state.detail.item));
    $('#detail-fav').setAttribute('aria-pressed', faved);
    $('#detail-fav').innerHTML = favoriteLabel(faved);
  }
  window.anyMine?.animeFavorites?.();
}

function watchlistCard(w) {
  const card = animeCard({
    source: w.source, id: w.animeId, slug: w.animeSlug, title: w.title,
    poster: w.poster, year: w.year, editions: w.editions,
  });
  markNewEpisode(card, w.key);
  return card;
}

function renderWatchlist() {
  const grid = $('#watchlist-grid');
  grid.innerHTML = '';
  $('#watchlist-count').textContent = state.watchlist.length + (state.watchlist.length === 1 ? ' titolo' : ' titoli');
  $('#watchlist-empty').classList.toggle('hidden', state.watchlist.length > 0);
  for (const w of state.watchlist) grid.appendChild(watchlistCard(w));
  window.anyMine?.favorites();
}

// ---------------------------------------------------------------------------
// progress
// ---------------------------------------------------------------------------

async function loadProgress() {
  const d = await api('/api/progress');
  state.progress = d.progress || {};
}

function saveProgress(p, completed = false) {
  if (p?.catalog) return p.save(completed);
  const video = $('#player');
  if (!p || !p.ready || !Number.isFinite(video.duration) || video.duration <= 0) return p?.pending;
  const duration = video.duration;
  const position = Math.min(duration, completed ? duration : video.currentTime);
  if (!position || (p.completed && !completed)) return p.pending;
  const key = p.animeKey + ':' + p.ep.number;
  const before = state.progress[key];
  const { title, slug, poster } = p.item;
  const preferredEdition = { ita: 'dub', jpn: 'sub' }[p.version?.language] || p.item.preferredEdition;
  if (before?.series && position === before.position && completed === before.completed &&
      before.series.preferredEdition === preferredEdition && !p.saveFailed) return p.pending;
  const updatedAt = Math.max(Date.now(), (before?.updatedAt || 0) + 1);
  const record = { position, duration, completed, updatedAt,
    series: { title, slug, poster, preferredEdition, total: p.offline?.total || p.epList.length } };
  // L'episodio successivo permette a "Continua a guardare" di proporlo senza riaprire la serie.
  // Offline l'elenco contiene solo gli episodi scaricati: il successivo è quello salvato nel download.
  const next = !completed ? null : p.offline ? p.ep.next : p.epList[p.idx + 1]?.number;
  if (next != null) record.next = String(next);
  state.progress[key] = record;
  p.pending = api('/api/progress', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Prefer: 'return=minimal' }, keepalive: true,
    body: JSON.stringify({ animeKey: p.animeKey, epNumber: p.ep.number, ...record }),
  }).then(() => {
    if (state.progress[key] === record) p.saveFailed = false;
  }).catch(() => {
    if (state.progress[key] !== record) return;
    p.saveFailed = true;
    toast('Salvataggio del progresso non riuscito');
  });
  return p.pending;
}

// Serie tolte da "Continua a guardare" (chiave → data): tornano se le guardi di nuovo dopo quella data.
state.hidden = {};
async function loadHidden() {
  state.hidden = (await api('/api/hidden')).hidden || {};
}

// Una voce per serie: l'episodio iniziato oppure, se l'ultimo è finito, quello successivo.
function resumeEntries() {
  const entries = [];
  for (const [animeKey, records] of progressBySeries()) {
    let latest;
    for (const [number, record] of records) {
      if (!latest || (record.updatedAt || 0) >= (latest.record.updatedAt || 0)) latest = { number, record };
    }
    if ((state.hidden[animeKey] || 0) >= (latest.record.updatedAt || 0)) continue;
    let { number, record } = latest;
    let upNext = false;
    if (!inProgress(record)) {
      const next = record.completed && record.next;
      if (!next || records.get(next)?.completed) continue;
      number = next;
      record = records.get(next);
      upNext = !inProgress(record);
    }
    entries.push({ animeKey, number, record, upNext, records, latest: latest.record });
  }
  return entries.sort((a, b) => (b.latest.updatedAt || 0) - (a.latest.updatedAt || 0));
}

// I vecchi progressi hanno solo una chiave e un tempo. Recupera i titoli noti senza interrogare le fonti.
const homeSeries = new Map();
// Gli stessi comandi sono presenti nelle righe di Anime, Film e Serie TV.
function resumeTools(title, watched, hide) {
  const box = document.createElement('div');
  box.className = 'card-tools';
  for (const [action, glyph, label, run] of [
    ['watched', 'check', 'Segna come visto', watched],
    ['hide', 'x', 'Rimuovi da Continua a guardare', hide],
  ]) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'tool-btn';
    button.dataset.action = action;
    button.title = label;
    button.setAttribute('aria-label', label + ' · ' + title);
    button.innerHTML = icon(glyph);
    button.onclick = run;
    box.append(button);
  }
  return box;
}

function animeResumeTools({ animeKey, number, latest }, title) {
  return resumeTools(title, () => {
    const total = latest.series?.total;
    const next = /^\d+$/.test(number) && total && Number(number) < total ? String(Number(number) + 1) : null;
    return markEpisodes(animeKey, latest.series, [{ number, next }], true);
  }, () => hideSeries(animeKey, title));
}

function renderResumeRow() {
  const favorites = new Map(state.watchlist.map(item => [item.key, item]));
  const cards = [];
  for (const { animeKey, number, record, upNext, latest } of resumeEntries()) {
    const [, source, id] = animeKey.match(/^(unity|saturn):(.+)$/);
    const series = latest.series || favorites.get(animeKey) || homeSeries.get(animeKey);
    const slug = series?.slug || series?.animeSlug;
    if (!series?.title || !slug) continue;
    const item = { source, slug, id: source === 'unity' ? id : null,
      title: series.title, poster: series.poster, preferredEdition: series.preferredEdition };
    const card = document.createElement('div');
    card.className = 'card resume-card';
    card.dataset.resumeKey = animeKey;
    const status = upNext ? `<span class="up-next">${icon('player-track-next-filled')}Prossimo</span>`
      : `<span class="time-left">${icon('hourglass-low')}${esc(minutesLeft(record))}</span>`;
    card.innerHTML = `<div class="resume-poster">${cardPoster(item.poster)}</div>
      <div class="meta">
        <div class="title">${esc(item.title)}</div>
        <div class="resume-facts"><span class="card-fact">Ep. ${esc(number)}</span>${status}</div>
        ${upNext ? '' : `<div class="episode-bar" aria-hidden="true"><div class="episode-progress" style="width:${100 * record.position / record.duration}%"></div></div>`}
      </div>`;
    card.append(animeResumeTools({ animeKey, number, latest }, item.title));
    const facts = upNext ? 'Prossimo episodio' : 'Mancano ' + minutesLeft(record);
    cardAction(card, `${item.title} · Episodio ${number} · ${facts}`, () => openDetail(item, number));
    cards.push(card);
  }
  const row = $('#resume-row');
  const activeKey = document.activeElement.closest('.resume-card')?.dataset.resumeKey;
  $('#resume-section').classList.toggle('hidden', !cards.length);
  row.replaceChildren(...cards);
  updateRowControls(row);
  if (activeKey) cards.find(card => card.dataset.resumeKey === activeKey)?.querySelector('button').focus({ preventScroll: true });
  if (state.view === 'discover') window.anyMine?.refreshResume?.();
}

async function hideSeries(animeKey, title) {
  try {
    state.hidden = (await postJson('/api/hidden', { animeKey, hidden: true })).hidden;
  } catch { return toast('Modifica non riuscita'); }
  renderResumeRow();
  toast(title + ' rimosso da Continua a guardare', async () => {
    try {
      state.hidden = (await postJson('/api/hidden', { animeKey, hidden: false })).hidden;
      renderResumeRow();
    } catch { toast('Ripristino non riuscito'); }
  });
}

// Segna episodi come visti o da vedere in una sola scrittura, con la possibilità di annullare.
async function markEpisodes(animeKey, series, episodes, completed) {
  if (!episodes.length) return toast('Questi episodi sono già segnati come visti');
  const keys = episodes.map(ep => animeKey + ':' + ep.number);
  const before = keys.map(key => [key, state.progress[key]]);
  const now = Date.now();
  try {
    if (completed) {
      const records = episodes.map((ep, index) => {
        const duration = state.progress[keys[index]]?.duration || 0;
        const record = { animeKey, epNumber: String(ep.number), position: duration, duration, completed: true,
          updatedAt: now + index };
        if (series) record.series = series;
        if (ep.next != null) record.next = String(ep.next);
        return record;
      });
      state.progress = (await postJson('/api/progress/batch', { records })).progress;
    } else {
      state.progress = (await postJson('/api/progress/remove', { keys })).progress;
    }
  } catch { return toast('Modifica non riuscita'); }
  refreshProgressViews();
  const message = completed ? (episodes.length > 1 ? episodes.length + ' episodi segnati come visti' : 'Segnato come visto')
    : 'Segnato come da vedere';
  toast(message, () => restoreProgress(before));
}

async function restoreProgress(before) {
  const now = Date.now();
  const records = before.filter(([, record]) => record).map(([key, record], index) => {
    const split = key.lastIndexOf(':');
    return { ...record, animeKey: key.slice(0, split), epNumber: key.slice(split + 1), updatedAt: now + index };
  });
  const missing = before.filter(([, record]) => !record).map(([key]) => key);
  try {
    if (records.length) state.progress = (await postJson('/api/progress/batch', { records })).progress;
    if (missing.length) state.progress = (await postJson('/api/progress/remove', { keys: missing })).progress;
  } catch { return toast('Ripristino non riuscito'); }
  refreshProgressViews();
}

function postJson(path, body) {
  return api(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}

// Aggiorna le parti visibili che mostrano progressi dopo una modifica fatta fuori dal player.
function refreshProgressViews() {
  renderResumeRow();
  for (const card of $$('[data-progress-key]')) updateEpisodeProgress(card);
  if (state.view === 'detail' && state.detail?.episodes) {
    updateDetailProgress();
    renderEpisodes(state.detail.episodes);
  }
  if (state.player && !state.player.catalog) renderPlayerQueue(state.player, null);
  if (state.view === 'history') renderHistory();
  if (state.view === 'watchlist') renderWatchlist();
  if (window.anyMine) document.dispatchEvent(new CustomEvent('anymine:progress-changed'));
}

// ---------------------------------------------------------------------------
// home
// ---------------------------------------------------------------------------

let homeRequest = 0;
async function loadHome(background = false) {
  const request = ++homeRequest;
  if (background !== true) showView('home');
  if (window.anyMine) window.anyMine.animeLoading();
  else {
    $('.hero-actions').classList.add('hidden');
    $('#hero-title').textContent = 'Caricamento…';
    $('#hero-meta').textContent = '';
    $('.hero-bg').style.backgroundImage = 'none';
  }
  $('#top-row').replaceChildren();
  $('#calendar-section').classList.add('hidden');
  $('#latest-row').innerHTML = '<div class="muted">Caricamento…</div>';
  try {
    const d = await api('/api/home?source=' + state.source);
    if (request !== homeRequest) return;
    renderHome(d);
  } catch (e) {
    if (request !== homeRequest) return;
    renderHome({ source: state.source, unavailable: true });
  }
}

function renderHomeHero(d) {
  const first = (d.latestEpisodes || []).find((x) => x.poster) || d.latestEpisodes && d.latestEpisodes[0];
  const featured = first || d.topAnime?.[0];
  if (featured) {
    const images = [...new Set([featured.banner, featured.poster].filter(Boolean))];
    $('.hero-bg').style.backgroundImage = images.map(url => 'url(' + JSON.stringify(url) + ')').join(', ') || 'none';
    $('#hero-title').textContent = featured.title || '—';
    $('#hero-meta').textContent = first
      ? ['Episodio ' + first.episodeNumber, ...(first.editions || []).map(key => editionLabels[key]),
        first.runtime ? Math.round(first.runtime / 60) + ' min' : ''].filter(Boolean).join(' · ')
      : [seriesCounts(featured), featured.year].filter(Boolean).join(' · ');
    const item = first ? { source: d.source, id: first.animeId, slug: first.animeSlug, title: first.title,
      poster: first.poster, preferredEdition: first.editions?.[0] } : featured;
    $('#hero-play').classList.toggle('hidden', !first);
    $('#hero-play').onclick = () => openDetail(item, first?.episodeNumber);
    $('#hero-info').onclick = () => openDetail(item);
  } else {
    $('#hero-title').textContent = 'Catalogo non disponibile';
    $('#hero-meta').textContent = 'Riprova tra poco o cambia fonte.';
    $('.hero-bg').style.backgroundImage = 'none';
  }
  $('.hero-actions').classList.toggle('hidden', !featured);
  $('#hero-kicker').textContent = sourceName(d.source);
}

function renderHome(d) {
  homeSeries.clear();
  updateNewEpisodes(d);
  for (const item of [...(d.latestEpisodes || []), ...(d.calendar || [])]) homeSeries.set(progressKeyFor(item), item);
  for (const item of d.topAnime || []) {
    homeSeries.set(seriesKey(item), item);
  }
  renderResumeRow();
  if (window.anyMine) window.anyMine.animeLoaded(d);
  else renderHomeHero(d);
  renderRow('latest-row', d.latestEpisodes || [], true);
  const failed = section => d.unavailable || d.errors?.some(message => message.startsWith(d.source + '-' + section + ':'));
  if (!d.latestEpisodes?.length) {
    catalogMessage($('#latest-row'), failed('latest') ? 'Ultime uscite non raggiungibili.' : 'Nessuna uscita disponibile.', failed('latest') && loadHome);
  }
  renderRow('top-row', d.topAnime || [], false);
  if (!d.topAnime?.length) {
    catalogMessage($('#top-row'), failed('top') ? 'Classifica non raggiungibile.' : 'Nessun titolo in classifica.', failed('top') && loadHome);
  }

  const calSec = $('#calendar-section');
  const cal = (d.calendar || []).filter(item => /\boggi\b/i.test(item.day));
  if (d.source === 'unity' && cal.length) {
    calSec.classList.remove('hidden');
    renderRow('calendar-row', cal.map((c) => ({
      source: 'unity',
      animeId: c.animeId,
      animeSlug: c.animeSlug,
      title: c.title,
      editions: c.editions,
      episodeNumber: c.nextEpisodeNumber ?? '—',
      poster: c.poster,
      pubDate: null,
      runtime: null,
    })), true, false);
  } else if (d.source === 'unity' && failed('cal') && (d.latestEpisodes?.length || d.topAnime?.length)) {
    calSec.classList.remove('hidden');
    catalogMessage($('#calendar-row'), 'Calendario non raggiungibile.', loadHome);
  } else {
    calSec.classList.add('hidden');
  }

}

let releasesFeed;

async function loadReleases(reset = true) {
  const grid = $('#releases-grid');
  const more = $('#releases-more');
  const status = $('#releases-status');
  const refresh = $('#releases-refresh');
  const keepCards = reset && releasesFeed?.source === state.source && grid.childElementCount > 0;
  if (reset) {
    const entering = state.view !== 'releases';
    if (!keepCards) {
      releasesFeed = { source: state.source, nextPage: 1, seen: new Set(), loading: false };
      grid.replaceChildren();
    }
    showView('releases');
    if (entering) $('#releases-title').focus();
    $('#releases-source').textContent = sourceName(state.source);
  }
  const feed = releasesFeed;
  if (feed.loading || (!reset && feed.nextPage == null)) return;
  feed.loading = true;
  grid.setAttribute('aria-busy', 'true');
  refresh.disabled = true;
  more.disabled = true;
  more.classList.toggle('hidden', reset || feed.nextPage === 1);
  status.textContent = 'Caricamento delle uscite…';
  try {
    const data = await api('/api/releases?source=' + feed.source + '&page=' + (reset ? 1 : feed.nextPage));
    if (feed !== releasesFeed) return;
    if (keepCards) {
      feed.seen.clear();
      grid.replaceChildren();
    }
    const previousCount = grid.childElementCount;
    for (const item of data.results) {
      const key = JSON.stringify([item.animeId ?? item.animeSlug, item.episodeId ?? item.episodeNumber, item.language ?? item.editions]);
      if (feed.seen.has(key)) continue;
      feed.seen.add(key);
      grid.appendChild(episodeCard(item));
    }
    feed.nextPage = data.nextPage;
    status.textContent = feed.seen.size ? '' : 'Nessuna uscita disponibile.';
    more.textContent = 'Carica altre uscite';
    more.classList.toggle('hidden', feed.nextPage == null);
    if (!reset && state.view === 'releases' && [document.body, more].includes(document.activeElement)) {
      grid.children[previousCount]?.querySelector('.card-open').focus();
    }
  } catch {
    if (feed !== releasesFeed) return;
    status.textContent = keepCards ? 'Aggiornamento non riuscito. Sono visibili le uscite già caricate.'
      : 'Impossibile caricare le uscite da ' + sourceName(feed.source) + '.';
    more.textContent = keepCards ? 'Carica altre uscite' : 'Riprova';
    more.classList.toggle('hidden', keepCards && feed.nextPage == null);
  } finally {
    if (feed === releasesFeed) {
      feed.loading = false;
      grid.setAttribute('aria-busy', 'false');
      refresh.disabled = false;
      more.disabled = false;
    }
  }
}

// ---------------------------------------------------------------------------
// top / movies
// ---------------------------------------------------------------------------

let topRequest = 0;
async function loadTop() {
  const request = ++topRequest;
  const source = state.source;
  showView('top');
  $('#top-grid').innerHTML = '<div class="muted">Caricamento…</div>';
  try {
    const d = await api('/api/top?source=' + state.source);
    if (state.source !== source || request !== topRequest) return;
    const grid = $('#top-grid');
    grid.innerHTML = '';
    (d.results || []).forEach((it, i) => {
      const card = animeCard(it);
      const rank = document.createElement('div');
      rank.className = 'rank-badge';
      rank.textContent = i + 1;
      card.appendChild(rank);
      grid.appendChild(card);
    });
    if (!d.results?.length) catalogMessage(grid, 'Nessun titolo in classifica.');
  } catch (e) {
    if (state.source !== source || request !== topRequest) return;
    catalogMessage($('#top-grid'), 'Classifica di ' + sourceName(source) + ' non raggiungibile.', loadTop);
  }
}

// ---------------------------------------------------------------------------
// search (globale, live)
// ---------------------------------------------------------------------------

let gqTimer = null;
let suggestionRequest = 0;
let searchRequest = 0;
let searchQuery = '';
let animeResults = null;

function renderSearchStatus() {
  const pending = !animeResults || window.anyMine?.searching();
  const total = (animeResults?.count || 0) + (window.anyMine?.resultCount() || 0);
  const count = total ? total + (total === 1 ? ' risultato.' : ' risultati.') : '';
  $('#search-status').textContent = [count, pending ? 'Ricerca in corso…' : '', animeResults?.notice]
    .filter(Boolean).join(' ') || (window.anyMine?.searchIncomplete?.() ? 'Ricerca incompleta.' : 'Nessun risultato.');
}

function searchAvailability(errors) {
  const unavailable = ['unity', 'saturn'].filter(source => errors?.some(error => error.startsWith(source + ':')));
  if (unavailable.length === 2) return 'Entrambe le fonti anime sono temporaneamente irraggiungibili.';
  if (unavailable.length === 1) return sourceName(unavailable[0]) + ' è temporaneamente irraggiungibile.';
  return '';
}

function initGlobalSearch() {
  const input = $('#gq');
  const box = $('#gq-results');
  const dialog = $('#search-dialog');
  const open = () => {
    if (window.anyMine && document.querySelector('dialog[open]:not(#search-dialog)')) return;
    if ($('#source-dialog').open) $('#source-dialog').close();
    if (!dialog.open) {
      input.value = state.view === 'search' ? searchQuery : '';
      box.replaceChildren();
      box.classList.add('hidden');
      dialog.showModal();
    }
    input.focus();
    input.select();
  };
  $('#search-open').onclick = open;
  if (navigator.platform.startsWith('Mac')) $('#search-open').title = 'Cerca un anime (⌘F)';
  $('#search-close').onclick = () => dialog.close();
  $('#search-retry').onclick = () => doSearch(searchQuery);
  document.addEventListener('keydown', event => {
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f') {
      event.preventDefault();
      open();
    }
  });
  dialog.addEventListener('click', event => {
    const rect = dialog.getBoundingClientRect();
    if (event.target === dialog && (event.clientX < rect.left || event.clientX > rect.right ||
        event.clientY < rect.top || event.clientY > rect.bottom)) dialog.close();
  });
  dialog.addEventListener('keydown', event => {
    if (event.key === 'BrowserBack') { event.preventDefault(); dialog.close(); }
    if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    const items = [input, ...box.querySelectorAll('button')];
    const index = items.indexOf(document.activeElement);
    if (index < 0) return;
    event.preventDefault();
    items[Math.min(items.length - 1, Math.max(0, index + (event.key === 'ArrowDown' ? 1 : -1)))].focus();
  });
  $('#search-form').onsubmit = event => {
    event.preventDefault();
    const query = input.value.trim();
    if (query) {
      dialog.close();
      doSearch(query);
    }
  };
  input.addEventListener('input', () => {
    clearTimeout(gqTimer);
    suggestionRequest++;
    const q = input.value.trim();
    box.classList.add('hidden');
    box.replaceChildren();
    if (q.length < 2) return;
    gqTimer = setTimeout(() => liveSearch(q), 180);
  });

}

async function liveSearch(q) {
  if (!$('#search-dialog').open || $('#gq').value.trim() !== q) return;
  const request = ++suggestionRequest;
  const box = $('#gq-results');
  box.classList.remove('hidden');
  box.innerHTML = '<div class="gq-item muted">Ricerca…</div>';
  window.anyMine?.suggestions(q, box);
  try {
    const d = await api('/api/search?q=' + encodeURIComponent(q));
    if (request !== suggestionRequest || !$('#search-dialog').open || $('#gq').value.trim() !== q) return;
    const items = (d.results || []).slice(0, 8);
    box.querySelector('.muted')?.remove();
    if (!items.length) {
      if (!searchAvailability(d.errors) && box.querySelector('button, [data-am-pending]')) return;
      const notice = document.createElement('div');
      notice.className = 'gq-item muted';
      notice.setAttribute('role', 'status');
      notice.textContent = searchAvailability(d.errors) || 'Nessun risultato';
      if (!searchAvailability(d.errors)) notice.dataset.animeEmpty = '';
      box.appendChild(notice);
      return;
    }
    for (const it of items) {
      const el = document.createElement('button');
      el.className = 'gq-item';
      el.innerHTML = `
        ${it.poster ? `<img src="${esc(it.poster)}" alt="">` : '<div class="gq-noimg">🎬</div>'}
        <div class="gq-meta">
          <div class="gq-title">${esc(it.title)}</div>
          <span class="edition-badges">${editionBadges(it)}</span>
          <div class="gq-sub">${it.year ? esc(it.year) + ' · ' : ''}${sourceName(it.source).toUpperCase()}</div>
        </div>`;
      el.addEventListener('click', () => {
        $('#search-dialog').close();
        openDetail(it);
      });
      box.appendChild(el);
      if (!it.editions?.length) loadVisibleCardFacts(el, it);
    }
  } catch (e) {
    if (request === suggestionRequest && $('#search-dialog').open && $('#gq').value.trim() === q) {
      const notice = box.querySelector('.muted');
      if (notice) notice.textContent = 'Ricerca anime non disponibile';
    }
  }
}

async function doSearch(q) {
  clearTimeout(gqTimer);
  const request = ++searchRequest;
  searchQuery = q;
  $('#gq-results').classList.add('hidden');
  const catalogSource = window.anyDiscover?.sourceFilter();
  showView('search');
  const heading = $('#search-heading');
  heading.textContent = 'Risultati per “' + q + '”';
  heading.focus({ preventScroll: true });
  const status = $('#search-status');
  const retry = $('#search-retry');
  const grid = $('#results-grid');
  grid.replaceChildren();
  animeResults = null;
  window.anyMine?.results(q, catalogSource);
  status.textContent = 'Ricerca in corso…';
  retry.classList.add('hidden');
  try {
    const d = await api('/api/search?q=' + encodeURIComponent(q));
    if (request !== searchRequest) return;
    const items = d.results || [];
    const notice = searchAvailability(d.errors);
    animeResults = { count: items.length, notice };
    renderSearchStatus();
    retry.classList.toggle('hidden', !notice);
    for (const it of items) grid.appendChild(animeCard(it));
  } catch {
    if (request !== searchRequest) return;
    animeResults = { count: 0, notice: window.anyMine ? 'Ricerca anime non disponibile.' : 'Impossibile caricare i risultati.' };
    renderSearchStatus();
    retry.classList.remove('hidden');
  }
}

// ---------------------------------------------------------------------------
// Scheda dell'anime
// ---------------------------------------------------------------------------

async function openDetail(item, episodeNumber) {
  const trigger = document.activeElement;
  const nested = state.view === 'detail' || state.view === 'player';
  const card = trigger.closest('.card');
  const container = card?.parentElement;
  const back = nested && !state.detail.episodes ? state.detail.back : {
    view: nested ? 'detail' : state.view,
    detail: nested ? state.detail : null,
    trigger, container,
    cardKey: card?.querySelector('[data-fav-key]')?.dataset.favKey,
    resumeKey: card?.dataset.resumeKey,
    cardIndex: card ? [...container.children].indexOf(card) : -1,
    scrollLeft: container?.scrollLeft || 0,
    scrollY: scrollContainer().scrollTop,
  };
  const detail = { source: item.source, item, back };
  state.detail = detail;
  showView('detail');
  $('#btn-back').focus({ preventScroll: true });
  $('#detail-hero').innerHTML = '<div class="muted" style="padding:40px">Caricamento…</div>';
  $('#ep-grid').innerHTML = '';
  $('#ep-count').textContent = '';
  $('#episode-jump').classList.add('hidden');
  $('#episode-notice').textContent = '';
  $('#related-section').classList.add('hidden');

  try {
    let meta = null;
    let related = [];
    let episodes = [];
    if (item.source === 'unity') {
      const eps = await api('/api/unity/episodes/' + item.id);
      const list = eps.episodes || [];
      // per la detail page usa il video id del primo episodio (univoco)
      if (state.detail !== detail || state.view !== 'detail') return;
      const firstVideoId = list.find(ep => ep.videos?.length)?.videos[0]?.id;
      const det = firstVideoId ? await api(`/api/unity/details/${item.id}/${encodeURIComponent(item.slug)}/${firstVideoId}`).catch(() => null) : null;
      detail.malId = det?.malId;
      episodes = list.map((e) => ({ number: e.number, id: e.id, videos: e.videos || [] }));
      if (det && det.anime) {
        meta = {
          title: det.anime.title,
          year: det.anime.year,
          plot: det.anime.plot,
          genres: (det.anime.genres || []).map((g) => g.name),
          studios: (det.anime.studios || []).map((s) => s.name),
          score: det.anime.score ? Number(det.anime.score) : null,
          status: det.anime.default_status,
          poster: det.anime.images ? det.anime.images.poster : item.poster,
          banner: det.anime.images ? det.anime.images.banner : null,
          type: det.anime.type,
        };
        related = det.related || [];
      }
    } else {
      const [det, eps] = await Promise.all([
        api('/api/saturn/details/' + encodeURIComponent(item.slug)).catch(() => null),
        api('/api/saturn/episodes/' + encodeURIComponent(item.slug)),
      ]);
      detail.malId = det?.malId;
      episodes = (eps.episodes || []).map((e) => ({ number: e.number, url: e.url }));
      if (det) {
        item.editions = det.editions || item.editions;
        meta = {
          title: det.name || item.title,
          year: det.year,
          plot: det.description,
          genres: Array.isArray(det.genre) ? det.genre : det.genre ? [det.genre] : [],
          score: det.rating ? Number(det.rating) : null,
          poster: det.image || item.poster,
          banner: det.image || item.poster,
          type: 'tv',
        };
      }
    }
    if (state.detail !== detail || state.view !== 'detail') return;
    if (item.source === 'unity') {
      const languages = new Set(episodes.flatMap(ep => ep.videos.map(v => v.language)));
      item.editions = [languages.has('ita') && 'dub', languages.has('jpn') && 'sub'].filter(Boolean);
    }
    state.detail.meta = meta;
    state.detail.episodes = episodes;
    state.detail.related = related;
    if (episodeNumber != null) {
      const match = findEpisode(episodes, episodeNumber);
      if (match) return playEpisode(match);
      toast('Questo episodio non è ancora disponibile');
    }
    renderDetail();
    if (document.activeElement === $('#btn-back')) $('#detail-play:enabled, #detail-fav').focus({ preventScroll: true });
  } catch (e) {
    if (state.detail !== detail || state.view !== 'detail') return;
    catalogMessage($('#detail-hero'), 'Impossibile caricare gli episodi da ' + sourceName(item.source) + '.', () => openDetail(item, episodeNumber));
  }
}

function renderDetail() {
  const { source, item, meta, episodes, related } = state.detail;
  const title = (meta && meta.title) || item.title;
  const poster = (meta && meta.poster) || item.poster;
  const banner = (meta && meta.banner) || poster;
  const key = seriesKey(item);
  const faved = state.watchlist.some((w) => w.key === key);

  const status = { ongoing: 'In corso', finished: 'Conclusa', completed: 'Conclusa', upcoming: 'In arrivo' };
  const facts = [meta?.year, meta?.type?.toUpperCase(), status[meta?.status] || meta?.status].filter(Boolean).map(esc);
  if (meta?.score) facts.push(`<span class="score-fact">${icon('star-filled')}${meta.score.toFixed(1)}</span>`);
  const plot = meta?.plot?.trim() || '';
  $('#detail-hero').innerHTML = `
    <div class="series-hero">
      <div class="series-backdrop" aria-hidden="true"></div>
      <div class="series-heading">
        ${poster ? `<img class="series-cover" src="${esc(poster)}" alt="">` : ''}
        <div class="series-heading-text">
          <span class="series-source">${sourceName(source)}</span>
          <h1>${esc(title)}</h1>
          ${facts.length ? `<p class="series-facts">${facts.join(' · ')}</p>` : ''}
          <div id="detail-progress" hidden></div>
        </div>
      </div>
      ${source === 'unity' && item.editions?.length > 1 ? `<fieldset class="edition-picker">
        <legend>Lingua di riproduzione</legend>
        <label><input type="radio" name="edition" value="dub"><span>Audio italiano</span></label>
        <label><input type="radio" name="edition" value="sub"><span>Sub ITA</span></label>
      </fieldset>` : ''}
      <div class="series-actions">
        <button class="btn primary" id="detail-play">Guarda</button>
        <button class="btn ghost" id="detail-fav" aria-pressed="${faved}">${favoriteLabel(faved)}</button>
      </div>
    </div>
    ${plot || meta?.genres?.length ? `<div class="series-about">
      ${plot ? `<h2>Trama</h2><p id="series-plot"></p>` : ''}
      ${plot.length > 300 ? '<button id="plot-more" class="action-btn" aria-controls="series-plot" aria-expanded="false">Leggi tutto</button>' : ''}
      ${meta?.genres?.length ? `<div class="series-genres">${meta.genres.slice(0,6).map(g => `<span>${esc(g)}</span>`).join('')}</div>` : ''}
    </div>` : ''}`;
  if (banner) $('#detail-hero .series-backdrop').style.backgroundImage = 'url(' + JSON.stringify(banner) + ')';
  if (plot) {
    const preview = plot.length > 300 ? plot.slice(0, 300).trimEnd() + '…' : plot;
    $('#series-plot').textContent = preview;
    const more = $('#plot-more');
    if (more) more.onclick = () => {
      const expand = more.getAttribute('aria-expanded') === 'false';
      more.setAttribute('aria-expanded', expand);
      more.textContent = expand ? 'Leggi meno' : 'Leggi tutto';
      $('#series-plot').textContent = expand ? plot : preview;
    };
  }
  const picker = $('.edition-picker');
  if (picker) {
    item.preferredEdition ||= episodes[0]?.videos[0]?.language === 'ita' ? 'dub' : 'sub';
    for (const option of picker.elements) option.checked = option.value === item.preferredEdition;
    picker.onchange = event => { item.preferredEdition = event.target.value; };
  }
  $('#detail-fav').addEventListener('click', async event => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      await toggleFav({ source, id: item.id, slug: item.slug, title, poster, editions: item.editions, year: meta && meta.year });
    } catch { toast('Modifica dei preferiti non riuscita'); }
    finally { button.disabled = false; }
  });

  // episodi
  const bundled = episodes.some(ep => String(ep.number).includes('-'));
  $('#ep-count').textContent = bundled ? episodes.length + ' voci in elenco'
    : episodes.length + (episodes.length === 1 ? ' episodio' : ' episodi');
  renderEpisodes(episodes);

  // correlati
  const relSec = $('#related-section');
  if (related && related.length) {
    relSec.classList.remove('hidden');
    renderRow('related-row', related, false);
  } else {
    relSec.classList.add('hidden');
  }

  updateDetailProgress();
}

// Completamento della serie e pulsante principale: si aggiornano anche quando segni episodi.
function updateDetailProgress() {
  const { item, episodes } = state.detail;
  const key = seriesKey(item);
  const progressFor = ep => state.progress[key + ':' + ep.number];
  const recent = episodes.filter(ep => progressFor(ep)?.completed || progressFor(ep)?.position >= 1)
    .sort((a, b) => (progressFor(b).updatedAt || 0) - (progressFor(a).updatedAt || 0))[0];
  const ongoing = recent && !progressFor(recent).completed && progressFor(recent).position < progressFor(recent).duration;
  const next = ongoing ? recent : episodes.slice(episodes.indexOf(recent) + 1).find(ep => !progressFor(ep)?.completed)
    || episodes.find(ep => !progressFor(ep)?.completed) || episodes[0];
  const play = $('#detail-play');
  play.disabled = !next;
  play.innerHTML = next ? icon('player-play-filled') + esc((ongoing ? 'Riprendi' : 'Guarda') + ' · Ep. ' + next.number)
    : 'Nessun episodio';
  play.onclick = () => playEpisode(next);
  const summary = seriesSummary(progressBySeries().get(key) || new Map(), episodes);
  const box = $('#detail-progress');
  box.hidden = !summary?.done && !summary?.states.some(Boolean);
  box.innerHTML = box.hidden ? '' : seriesBar(summary) +
    `<p class="series-count">${icon('checks')}${summary.done} di ${summary.total} episodi</p>`;
}

function detailSeries() {
  const { item, meta, episodes } = state.detail;
  return { title: meta?.title || item.title, slug: item.slug, poster: meta?.poster || item.poster,
    preferredEdition: item.preferredEdition, total: episodes.length };
}

function findEpisode(episodes, value) {
  const query = String(value).trim().replace(',', '.');
  const exact = episodes.find(ep => String(ep.number) === query);
  if (exact || !/^\d+(?:\.\d+)?$/.test(query)) return exact;
  const number = Number(query);
  return episodes.find(ep => Number(ep.number) === number) || episodes.find(ep => {
    const range = String(ep.number).match(/^(\d+)\s*-\s*(\d+)$/);
    return range && Number.isInteger(number) && number >= Number(range[1]) && number <= Number(range[2]);
  });
}

// Riga episodio con il suo menu (⋯ o clic destro). Il progresso dell'episodio è la linea rossa
// in basso e i minuti rimanenti, come nel resto dell'app.
function episodeRow(ep, animeKey, current = false) {
  const item = document.createElement('div');
  item.className = 'ep-item';
  const button = document.createElement('button');
  const record = state.progress[animeKey + ':' + ep.number];
  const watching = inProgress(record);
  const number = String(ep.number).padStart(2, '0');
  button.className = 'ep-cell';
  button.dataset.episode = ep.number;
  button.classList.toggle('watched', !!record?.completed);
  if (current) button.setAttribute('aria-current', 'true');
  const glyph = current ? '' : record?.completed ? icon('check') : icon('player-play-filled');
  const status = current ? '<span class="sr-only">In visione</span>'
    : record?.completed ? '<span class="sr-only">Visto</span>'
    : watching ? `<span class="episode-status">${icon('hourglass-low')}${esc(minutesLeft(record))}</span>` : '';
  const download = typeof downloadBadge === 'function' ? downloadBadge(animeKey, ep.number) : '';
  button.innerHTML = `<span class="episode-glyph" aria-hidden="true">${glyph}</span>
    <span class="episode-name">Episodio <strong>${esc(number)}</strong></span>${status}<span class="dl-slot">${download}</span>`;
  item.dataset.dlKey = animeKey + ':' + ep.number;
  if (watching) {
    button.style.setProperty('--progress', 100 * record.position / record.duration + '%');
    button.classList.add('in-progress');
  }
  button.onclick = () => current ? $('#player').focus() : playEpisode(ep);
  const more = document.createElement('button');
  more.type = 'button';
  more.className = 'ep-more';
  more.title = 'Altre azioni';
  more.setAttribute('aria-label', 'Altre azioni · Episodio ' + ep.number);
  more.setAttribute('aria-haspopup', 'menu');
  more.innerHTML = icon('dots');
  more.onclick = () => openEpisodeMenu(more, ep, animeKey);
  item.addEventListener('contextmenu', event => {
    event.preventDefault();
    openEpisodeMenu(more, ep, animeKey, event);
  });
  item.append(button, more);
  return item;
}

function openEpisodeMenu(anchor, ep, animeKey, pointer) {
  const menu = $('#episode-menu');
  const episodes = state.detail.episodes;
  const index = episodes.indexOf(ep);
  const record = state.progress[animeKey + ':' + ep.number];
  const series = detailSeries();
  const withNext = list => list.map(episode => ({ number: episode.number,
    next: episodes[episodes.indexOf(episode) + 1]?.number }));
  const actions = [
    !record?.completed && ['circle-check', 'Segna come visto', () => markEpisodes(animeKey, series, withNext([ep]), true)],
    index > 0 && ['checks', 'Segna visti fino a qui',
      () => markEpisodes(animeKey, series, withNext(episodes.slice(0, index + 1).filter(e =>
        !state.progress[animeKey + ':' + e.number]?.completed)), true)],
    record && ['circle-dashed', 'Segna come da vedere', () => markEpisodes(animeKey, series, [ep], false)],
    ...(typeof downloadMenuActions === 'function' ? downloadMenuActions(animeKey, ep) : []),
  ].filter(Boolean);
  showMenu(menu, anchor, actions, pointer);
}

// Menu a comparsa condiviso: azioni [icona, testo, funzione], aperto sotto il pulsante o nel punto del clic.
function showMenu(menu, anchor, actions, pointer) {
  closeMenus();
  menu.replaceChildren(...actions.map(([name, label, action, danger]) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('role', 'menuitem');
    if (danger) button.classList.add('danger');
    button.innerHTML = icon(name) + esc(label);
    button.onclick = () => { closeMenus(); action(); };
    return button;
  }));
  menu.hidden = false;
  menu.returnFocus = anchor;
  anchor.setAttribute('aria-expanded', 'true');
  const box = anchor.getBoundingClientRect();
  const x = pointer ? pointer.clientX : box.right - menu.offsetWidth;
  const y = pointer ? pointer.clientY : box.bottom + 4;
  menu.style.left = Math.max(8, Math.min(x, innerWidth - menu.offsetWidth - 8)) + 'px';
  menu.style.top = Math.max(8, Math.min(y, innerHeight - menu.offsetHeight - 8)) + 'px';
  menu.querySelector('button').focus();
}

function closeMenus(restoreFocus = false) {
  for (const menu of $$('.popover-menu:not([hidden])')) {
    menu.hidden = true;
    menu.returnFocus?.removeAttribute('aria-expanded');
    if (restoreFocus && menu.returnFocus?.isConnected) menu.returnFocus.focus();
  }
}

function initEpisodeMenu() {
  document.addEventListener('pointerdown', event => {
    if (!event.target.closest('.popover-menu')) closeMenus();
  });
  addEventListener('resize', () => closeMenus());
  document.addEventListener('scroll', event => {
    if (!event.target.closest?.('.popover-menu')) closeMenus();
  }, true);
  for (const menu of $$('.popover-menu')) {
    menu.addEventListener('keydown', event => {
      const items = [...menu.querySelectorAll('button')];
      const index = items.indexOf(document.activeElement);
      if (event.key === 'Escape' || event.key === 'Tab') {
        event.preventDefault();
        event.stopPropagation();
        closeMenus(true);
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        event.stopPropagation();
        items[(index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus();
      }
    });
  }
}

function renderEpisodes(eps) {
  const animeKey = seriesKey(state.detail.item);
  $('#ep-grid').replaceChildren(...eps.map(ep => episodeRow(ep, animeKey)));
  $('#episode-jump').classList.toggle('hidden', eps.length <= 24);
  $('#episode-number').value = '';
  $('#episode-notice').textContent = '';
}

// ---------------------------------------------------------------------------
// player
// ---------------------------------------------------------------------------

function closePlayer(switching = false) {
  const p = state.player;
  if (p?.catalog) return window.anyOnline.close();
  if (!p) return;
  saveProgress(p);
  if (typeof stopStreamingPause === 'function') stopStreamingPause(switching);
  state.player = null;
  if ($('#timing-dialog').open) $('#timing-dialog').close();
  if (!switching) {
    $('#queue-grid').replaceChildren();
    if (document.fullscreenElement === $('#player-frame')) document.exitFullscreen().catch(() => {});
  }
  $('#player-language').open = false;
  p.events.abort();
  clearInterval(p.timer);
  clearTimeout(p.startupTimer);
  clearTimeout(uiHideTimer);
  p.hls?.destroy();
  const video = $('#player');
  video.pause();
  video.removeAttribute('src');
  video.load();
}

function playerError(message) {
  const p = state.player;
  clearTimeout(p?.startupTimer);
  if (p?.handoff?.fallback) {
    const { position, paused, fallback } = p.handoff;
    playEpisode(p.ep, { position, paused, ...fallback, restored: true });
    return;
  }
  $('#player-overlay').classList.remove('hidden');
  $('#overlay-text').textContent = message;
  $('.spinner').classList.add('hidden');
  $('#player-retry').classList.remove('hidden');
  const frameHadFocus = $('#player-frame').contains(document.activeElement);
  $('.player-dock').inert = true;
  $$('.timing-open').forEach(button => { button.disabled = true; });
  if (frameHadFocus) $('#player-retry').focus({ preventScroll: true });
}

async function unityPlaylist(item, ep, version, signal) {
  const videoId = version?.id || ep.id;
  const d = await api(`/api/unity/stream/${item.id}/${encodeURIComponent(item.slug)}/${videoId}`, { signal });
  const server = (d.servers || []).find(s => s.playlist);
  if (!server) throw new Error('Nessun server disponibile');
  return { playlist: server.playlist, segments: d.segments };
}

function updatePlayerEditions(p) {
  const group = $('#player-editions');
  const choices = group.querySelectorAll('button');
  const available = [...choices].every(b => p.ep.videos?.some(v => v.id && v.language === b.dataset.language));
  $('#player-language').classList.toggle('hidden', !available);
  for (const button of choices) {
    button.disabled = !p.ready || Boolean(p.resolvingEdition);
    button.setAttribute('aria-pressed', String(button.dataset.language === p.version?.language));
  }
}

async function switchPlayerEdition(language) {
  const p = state.player;
  if (!p?.ready || p.resolvingEdition || p.version?.language === language) return;
  const version = p.ep.videos?.find(v => v.id && v.language === language);
  if (!version) return;
  p.resolvingEdition = true;
  updatePlayerEditions(p);
  $('#edition-status').textContent = 'Caricamento della versione…';
  try {
    const signal = AbortSignal.any([p.events.signal, AbortSignal.timeout(30000)]);
    const stream = await unityPlaylist(p.item, p.ep, version, signal);
    if (state.player !== p) return;
    // Il video precedente continua durante la richiesta: acquisisci il punto solo al passaggio.
    await playEpisode(p.ep, { version, ...stream, position: video.currentTime, paused: video.paused,
      fallback: { version: p.version, playlist: p.playlist, segments: p.nativeSegments } });
  } catch {
    if (state.player === p) $('#edition-status').textContent = 'Cambio lingua non riuscito. Riprova.';
  } finally {
    if (state.player === p) {
      p.resolvingEdition = false;
      bumpPlayerUI();
      updatePlayerEditions(p);
    }
  }
}

async function playEpisode(ep, handoff = null) {
  const { source, item, episodes } = state.detail;
  const previous = state.player;
  closePlayer(true);
  const p = state.player = {
    events: new AbortController(),
    animeKey: seriesKey(item),
    item,
    ep,
    epList: episodes,
    idx: episodes.indexOf(ep),
    ready: false,
    completed: false,
    stay: previous?.ep === ep && previous.stay,
    autoSkipped: new Set(),
    segments: [],
    handoff,
    pending: previous?.pending,
    offline: state.detail.offline || null,
    hls: null,
  };
  if (!handoff) {
    showView('player');
    renderPlayerQueue(p, previous);
  }
  $('#queue-meta').textContent = sourceName(source) + ' · Episodio ' + ep.number;
  $('#edition-status').textContent = '';
  $('#overlay-text').textContent = handoff ? 'Cambio lingua…' : 'Risoluzione stream…';
  $('#player-overlay').classList.remove('hidden');
  $('.player-dock').inert = true;
  $('.episode-actions').hidden = true;
  $$('.timing-open').forEach(button => { button.disabled = true; });
  $('#p-anime-title').textContent = item.title;
  $('#p-ep-info').textContent = 'Episodio ' + ep.number;
  setPlayIcon(false);
  updateVolIcon();
  resetPlayerUI();

  const video = $('#player');
  $('.spinner').classList.remove('hidden');
  $('#player-retry').classList.add('hidden');
  $('#p-time').textContent = '0:00 / 0:00';
  $('#p-seek-progress').style.width = $('#p-seek-buffered').style.width = '0%';
  $('#p-seek').setAttribute('aria-valuenow', '0');
  $('#p-seek').setAttribute('aria-valuetext', '0:00');
  video.focus({ preventScroll: true });
  const request = { signal: p.events.signal };
  p.startupTimer = setTimeout(() => playerError('Il video tarda a rispondere. Puoi attendere o riprovare.'), 30000);

  try {
    let stream;
    const local = !handoff && typeof localStream === 'function' ? localStream(p.animeKey, ep) : null;
    if (local) {
      // Episodio scaricato: si riproduce dal disco, anche senza rete.
      p.version = local.version;
      const label = { ita: 'AUDIO ITA', jpn: 'SUB ITA' }[local.version?.language];
      if (label) $('#p-ep-info').textContent += ' · ' + label;
      $('#queue-meta').textContent += ' · Scaricato';
      updatePlayerEditions(p);
      stream = local;
    } else if (source === 'unity') {
      // usa il VIDEO id (univoco): l'episode id può collidere con altri anime
      const language = { dub: 'ita', sub: 'jpn' }[item.preferredEdition];
      const preferred = ep.videos?.find(v => v.language === language);
      const version = p.version = handoff?.version || preferred || ep.videos?.[0];
      const label = { ita: 'AUDIO ITA', jpn: 'SUB ITA' }[version?.language];
      if (label) {
        $('#p-ep-info').textContent += ' · ' + label;
        $('#queue-meta').textContent += ' · ' + label;
        if (!handoff && language && !preferred) toast('Questa puntata è disponibile in ' + label);
      }
      updatePlayerEditions(p);
      stream = handoff?.playlist ? handoff : await unityPlaylist(item, ep, version, request.signal);
    } else {
      updatePlayerEditions(p);
      stream = await api(`/api/saturn/stream/${encodeURIComponent(item.slug)}/${ep.number}`, request);
    }
    if (state.player !== p) return;
    if (!stream.playlist) throw new Error('Nessuna sorgente video disponibile');
    p.local = Boolean(stream.local);
    if (typeof startStreamingPause === 'function') {
      if (p.local) stopStreamingPause();
      else startStreamingPause();
    }
    p.playlist = stream.playlist;
    p.nativeSegments = stream.segments || [];
    setupMedia(p.playlist, video, p);
  } catch {
    if (state.player === p) playerError('Impossibile caricare la puntata da ' + sourceName(source) + '. Riprova tra poco.');
  }
}

function renderPlayerQueue(p, previous) {
  $('#queue-title').textContent = p.item.title;
  const list = $('#queue-grid');
  if (previous?.epList === p.epList && list.children.length === p.epList.length) {
    // Per le serie lunghe evita di ricostruire migliaia di pulsanti a ogni cambio puntata.
    if (previous.idx !== p.idx) list.children[previous.idx].replaceWith(episodeRow(previous.ep, p.animeKey));
    list.children[p.idx].replaceWith(episodeRow(p.ep, p.animeKey, true));
  } else {
    list.replaceChildren(...p.epList.map(ep => episodeRow(ep, p.animeKey, ep === p.ep)));
  }
  const selected = list.querySelector('[aria-current]');
  if (selected && list.scrollHeight > list.clientHeight) {
    list.scrollTop += selected.getBoundingClientRect().top - list.getBoundingClientRect().top
      - (list.clientHeight - selected.offsetHeight) / 2;
  }
}

// Il player e tutti i suoi controlli sono unici. Quando un video richiede
// la sessione della fonte, l'adattatore espone gli stessi comandi del tag video.
function playbackMedia() {
  return state.player?.mediaAdapter || $('#player');
}

function resetPlayerUI() {
  $('#p-top').classList.remove('hidden-ui');
  $('.player-dock').classList.remove('hidden-ui');
}

let uiHideTimer = null;
function bumpPlayerUI() {
  resetPlayerUI();
  clearTimeout(uiHideTimer);
  uiHideTimer = setTimeout(() => {
    if (playbackMedia().paused || state.player?.resolvingEdition || $('#player-language').open || $('#player-frame button:focus-visible, .player-dock :focus-visible, .speed-control:focus-within')) return;
    $('#p-top').classList.add('hidden-ui');
    $('.player-dock').classList.add('hidden-ui');
  }, 3000);
}

function setupMedia(playlist, video, p) {
  const events = { signal: p.events.signal };
  video.addEventListener('loadedmetadata', () => {
    video.playbackRate = Number($('#p-speed').value);
    const saved = state.progress[p.animeKey + ':' + p.ep.number];
    const handoff = p.handoff;
    function finish() {
      clearTimeout(p.startupTimer);
      p.ready = true;
      p.handoff = null;
      if (handoff && !handoff.restored) p.item.preferredEdition = p.version.language === 'ita' ? 'dub' : 'sub';
      if (handoff?.restored) $('#edition-status').textContent = 'Versione precedente ripristinata.';
      updatePlayerEditions(p);
      if (document.activeElement === $('#player-retry')) video.focus({ preventScroll: true });
      $('#player-overlay').classList.add('hidden');
      $('.player-dock').inert = false;
      $$('.timing-open').forEach(button => { button.disabled = false; });
      loadEpisodeTimings(p);
      if (!handoff?.paused) video.play().catch(() => resetPlayerUI());
      p.timer = setInterval(() => saveProgress(p), 5000);
      onTimeUpdate();
    }
    if (handoff) {
      const position = Math.min(handoff.position, Math.max(0, video.duration - 0.1));
      if (position > 0) {
        video.addEventListener('seeked', finish, { ...events, once: true });
        video.currentTime = position;
        return;
      }
    } else if (saved?.position >= 1 && !saved.completed && saved.position < video.duration) {
      video.currentTime = saved.position;
      toast('Ripreso da ' + fmtTime(saved.position));
    }
    finish();
  }, { ...events, once: true });
  video.addEventListener('play', () => {
    p.completed = false;
    setPlayIcon(true);
    bumpPlayerUI();
    updateEpisodeActions(p);
  }, events);
  video.addEventListener('pause', () => {
    if (!video.ended) saveProgress(p);
    setPlayIcon(false);
    resetPlayerUI();
  }, events);
  video.addEventListener('ended', onEnded, events);
  video.addEventListener('seeking', () => {
    p.countdown = null;
    if (p.ready && video.currentTime < p.lastPlayedTime) p.rewindTarget = video.currentTime;
  }, events);
  video.addEventListener('seeked', () => updateEpisodeActions(p), events);
  video.addEventListener('durationchange', () => {
    if (p.ready && Number.isFinite(video.duration) && Math.abs(video.duration - (p.timedDuration || 0)) > 2) loadEpisodeTimings(p);
  }, events);
  video.addEventListener('timeupdate', onTimeUpdate, events);
  video.addEventListener('progress', updateSeekUI, events);
  video.addEventListener('error', () => playerError('Impossibile riprodurre questo video'), events);
  const mediaPath = new URL(playlist, location.href).pathname;
  if (/\.(mp4|m4v|webm)$/i.test(mediaPath)) {
    video.src = playlist;
  } else if (window.Hls?.isSupported()) {
    const hls = p.hls = new window.Hls({ maxBufferLength: 30 });
    hls.on(window.Hls.Events.ERROR, (_, data) => {
      if (data.fatal && state.player === p) playerError('Riproduzione interrotta. Riprova per ricaricare il video.');
    });
    hls.loadSource(playlist);
    hls.attachMedia(video);
  } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
    video.src = playlist;
  } else {
    playerError('Questo dispositivo non supporta HLS');
  }
}

function onTimeUpdate() {
  const video = playbackMedia();
  const p = state.player;
  if (!p || !video.duration) return;
  const t = video.currentTime;
  if (!video.seeking) p.lastPlayedTime = t;

  updateSeekUI();
  $('#p-time').textContent = `${fmtTime(t)} / ${fmtTime(video.duration)}`;

  if (!p.catalog || p.item.type === 'tv') updateEpisodeActions(p);
}

function setPlayIcon(playing) {
  $('#p-play-use').setAttribute('href', '/icons.svg#' + (playing ? 'player-pause-filled' : 'player-play-filled'));
  $('#p-play').title = playing ? 'Pausa (spazio)' : 'Riproduci (spazio)';
  $('#p-play').setAttribute('aria-label', playing ? 'Pausa' : 'Riproduci');
}

function flashCenter(symbol) {
  const f = $('#p-center-flash');
  f.textContent = symbol;
  f.classList.remove('hidden');
  f.style.animation = 'none';
  void f.offsetWidth;
  f.style.animation = '';
  clearTimeout(f._t);
  f._t = setTimeout(() => f.classList.add('hidden'), 600);
}

function updateSeekUI() {
  const video = playbackMedia();
  if (!video || !video.duration || !isFinite(video.duration)) return;
  const pct = (video.currentTime / video.duration) * 100;
  $('#p-seek').setAttribute('aria-valuenow', Math.round(pct));
  $('#p-seek').setAttribute('aria-valuetext', fmtTime(video.currentTime) + ' di ' + fmtTime(video.duration));
  $('#p-seek-progress').style.width = pct + '%';
  let buf = 0;
  try {
    for (let i = 0; i < video.buffered.length; i++) {
      if (video.buffered.start(i) <= video.currentTime && video.currentTime <= video.buffered.end(i)) {
        buf = (video.buffered.end(i) / video.duration) * 100;
        break;
      }
    }
  } catch (e) { /* buffered non disponibile */ }
  $('#p-seek-buffered').style.width = buf + '%';
}

function seekBy(delta) {
  const video = playbackMedia();
  if (!video || !isFinite(video.duration)) return;
  video.currentTime = Math.max(0, Math.min(video.duration - 0.5, video.currentTime + delta));
  flashCenter(delta < 0 ? '−10 s' : '+10 s');
  updateSeekUI();
}

function togglePlay() {
  const video = playbackMedia();
  if (!video) return;
  if (video.paused) {
    video.play().catch(() => {});
  } else {
    video.pause();
  }
}

function toggleMute() {
  const video = playbackMedia();
  if (video.muted || video.volume === 0) {
    if (video.volume === 0) video.volume = lastAudibleVolume;
    video.muted = false;
  } else {
    video.muted = true;
  }
  updateVolIcon();
}

let lastAudibleVolume = 1;
function updateVolIcon() {
  const video = playbackMedia();
  if (!video) return;
  const off = video.muted || video.volume === 0;
  if (video.volume > 0) lastAudibleVolume = video.volume;
  $('#p-volume').value = off ? 0 : Math.round(video.volume * 100);
  $('#p-mute').title = off ? 'Attiva audio (M)' : 'Disattiva audio (M)';
  $('#p-mute').setAttribute('aria-label', off ? 'Attiva audio' : 'Disattiva audio');
  $('#p-vol-on').classList.toggle('hidden', off);
  $('#p-vol-off').classList.toggle('hidden', !off);
}

function toggleFullscreen() {
  if (state.player?.nativeFullscreen) return window.anyOnline.toggleFull();
  const frame = $('#player-frame');
  if (!frame.requestFullscreen) return;
  if (!document.fullscreenElement) {
    frame.requestFullscreen().catch(() => {});
  } else {
    document.exitFullscreen().catch(() => {});
  }
}

function initPlayerControls() {
  const video = $('#player');
  initEpisodeActions(video);
  const seek = $('#p-seek');
  const picker = $('#player-language');
  for (const button of $$('#player-editions button')) {
    button.onclick = () => {
      picker.open = false;
      video.focus({ preventScroll: true });
      switchPlayerEdition(button.dataset.language);
    };
  }
  picker.addEventListener('toggle', () => {
    if (!state.player) return;
    bumpPlayerUI();
    updateEpisodeActions(state.player);
  });
  document.addEventListener('pointerdown', e => {
    if (picker.open && !picker.contains(e.target)) picker.open = false;
  });

  $('#p-play').addEventListener('click', event => {
    togglePlay();
    if (event.detail) video.focus({ preventScroll: true });
  });
  $('#p-mute').addEventListener('click', toggleMute);
  const fullscreen = $('#p-fullscreen');
  fullscreen.hidden = !document.fullscreenEnabled && !window.anyViewer?.fullscreen;
  fullscreen.addEventListener('click', toggleFullscreen);
  document.addEventListener('fullscreenchange', () => {
    const label = document.fullscreenElement ? 'Esci da schermo intero' : 'Schermo intero';
    fullscreen.title = label + ' (F)';
    fullscreen.setAttribute('aria-label', label);
    if (state.player) video.focus({ preventScroll: true });
  });

  $('#p-volume').addEventListener('input', (e) => {
    const media = playbackMedia();
    media.volume = Number(e.target.value) / 100;
    if (media.volume > 0 && media.muted) media.muted = false;
    updateVolIcon();
  });
  video.addEventListener('volumechange', updateVolIcon);

  // seek: click + drag
  const seekTo = (clientX) => {
    const r = seek.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (clientX - r.left) / r.width));
    const media = playbackMedia();
    if (isFinite(media.duration)) {
      media.currentTime = frac * media.duration;
      updateSeekUI();
    }
  };
  seek.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary || e.button !== 0) return;
    seek.setPointerCapture(e.pointerId);
    seekTo(e.clientX);
  });
  seek.addEventListener('pointermove', (e) => { if (seek.hasPointerCapture(e.pointerId)) seekTo(e.clientX); });
  seek.addEventListener('keydown', e => {
    const media = playbackMedia();
    if (!Number.isFinite(media.duration) || (e.key !== 'Home' && e.key !== 'End')) return;
    e.preventDefault();
    media.currentTime = e.key === 'Home' ? 0 : media.duration;
    updateSeekUI();
  });

  // click sul video: play/pausa + mostra UI
  let revealOnTap = false;
  video.addEventListener('pointerdown', event => {
    revealOnTap = event.pointerType === 'touch' && $('.player-dock').classList.contains('hidden-ui');
  });
  video.addEventListener('pointercancel', () => { revealOnTap = false; });
  video.addEventListener('click', () => {
    if (!revealOnTap) togglePlay();
    revealOnTap = false;
    bumpPlayerUI();
  });

  // mostri UI al movimento del mouse sopra il player
  $('#player-frame').addEventListener('pointermove', e => {
    if (e.pointerType !== 'touch' && (e.movementX || e.movementY)) bumpPlayerUI();
  });
  $('#player-frame').addEventListener('focusin', bumpPlayerUI);
  $('#player-frame').addEventListener('focusout', () => { if (state.player) bumpPlayerUI(); });

  // tastiera
  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || state.view !== 'player' || document.querySelector('dialog[open]') || e.ctrlKey || e.metaKey) return;
    if (e.altKey || e.target.matches('input, select, textarea')) return;
    if (e.key === 'Tab' && e.target === video) bumpPlayerUI();
    if (e.repeat || $('.player-dock').inert) return;
    if (e.key === ' ' && e.target.closest('button, summary')) return;
    if (e.key.startsWith('Arrow') && e.target.closest('button, summary')) return;
    // Tasti multimediali dei telecomandi (Google TV, Android TV) e delle tastiere.
    if (e.key === 'MediaPlay' && playbackMedia().paused) { e.preventDefault(); togglePlay(); }
    else if (e.key === 'MediaPause' && !playbackMedia().paused) { e.preventDefault(); togglePlay(); }
    else if (e.key === 'MediaFastForward' || e.key === 'MediaRewind') { e.preventDefault(); seekBy(e.key === 'MediaRewind' ? -10 : 10); bumpPlayerUI(); }
    else if (e.key === ' ' || e.key === 'k' || e.key === 'K' || e.key === 'MediaPlayPause') { e.preventDefault(); togglePlay(); }
    else if (e.key === 'm' || e.key === 'M') { toggleMute(); }
    else if (e.key === 'f' || e.key === 'F') { toggleFullscreen(); }
  });
}

function onEnded() {
  const p = state.player;
  if (!p || !playbackMedia().ended) return;
  finishEpisode(p, $('#auto-next').checked && !p.stay && !p.resolvingEdition && !$('#player-language').open);
}

function finishEpisode(p, advance) {
  if (!p?.ready || state.player !== p) return;
  p.completed = true;
  saveProgress(p, true);
  if (advance && p.hasNext !== false && p.idx < p.epList.length - 1) {
    toast('Puntata successiva…');
    if (p.catalog) p.advance();
    else playEpisode(p.epList[p.idx + 1]);
  }
}

// ---------------------------------------------------------------------------
// init
// ---------------------------------------------------------------------------

// Tasto Indietro di Android e del telecomando: chiude ciò che è aperto o torna indietro di un passo.
// Restituisce false solo sulla Home, così l'app può uscire.
window.anyMineBack = () => {
  const dialog = document.activeElement?.closest('dialog[open]') || document.querySelector('dialog[open]');
  if (dialog) {
    dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
    if (dialog.open) dialog.close();
    return true;
  }
  const menu = document.querySelector('.popover-menu:not([hidden])');
  if (menu) {
    menu.hidden = true;
    return true;
  }
  if ($('#player-language')?.open) {
    $('#player-language').open = false;
    return true;
  }
  if (state.player?.desktopFull) {
    toggleFullscreen();
    return true;
  }
  if (document.fullscreenElement) {
    document.exitFullscreen().catch(() => {});
    return true;
  }
  const back = { player: '#btn-player-back', detail: '#btn-back', releases: '#releases-back', sample: '#am-back', catalog: '#am-card-back' }[state.view];
  if (back) {
    $(back).click();
    return true;
  }
  if (window.anyMine) return window.anyMine.backToHome();
  if (state.view !== 'home') {
    $('.nav-item[data-view="home"]').click();
    return true;
  }
  return false;
};

function initDirectionalNavigation() {
  const directions = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] };
  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
    const active = document.activeElement;
    if (document.querySelector('dialog[open]')) return;
    if (event.key === 'Escape' || event.key === 'BrowserBack') {
      if ($('#player-language').open) {
        event.preventDefault();
        $('#player-language').open = false;
        $('#player-language summary').focus();
        return;
      }
      if (state.player?.desktopFull) { event.preventDefault(); toggleFullscreen(); return; }
      if (document.fullscreenElement || active.matches('input[type=search], select')) return;
      const back = { player: '#btn-player-back', detail: '#btn-back', releases: '#releases-back', sample: '#am-back', catalog: '#am-card-back' }[state.view];
      if (back) { event.preventDefault(); $(back).click(); }
      return;
    }
    const direction = directions[event.key];
    if (!direction) return;
    const [dx, dy] = direction;
    // Le frecce spostano il focus anche dai menu a tendina (OK li apre): con il telecomando
    // un menu non deve diventare una trappola. Solo nei campi di testo sinistra/destra muovono il cursore.
    if (active.matches('input') && dx) return;
    if (state.view === 'player' && dx && (active === $('#player') || active === $('#p-seek'))) {
      event.preventDefault();
      seekBy(dx * 10);
      bumpPlayerUI();
      return;
    }
    if (state.view === 'player' && active === $('#player') && dy) {
      event.preventDefault();
      bumpPlayerUI();
      (dy > 0 || document.fullscreenElement || state.player?.desktopFull ? $('#p-play') : $('#btn-player-back')).focus();
      return;
    }
    const scope = document.fullscreenElement || (state.player?.desktopFull && $('#player-frame')) || (state.view === 'player' ? $('#view-player') : document);
    const candidates = [...scope.querySelectorAll('button:enabled, input, select, summary, [tabindex="0"]')]
      .filter(el => el !== active && el.getClientRects().length && getComputedStyle(el).visibility === 'visible');
    if (!active || active === document.body) {
      const first = scope.querySelector('.nav-item.active') || candidates[0];
      if (first) { event.preventDefault(); first.focus(); }
      return;
    }
    const origin = active.getBoundingClientRect();
    let closest, best = Infinity;
    for (const el of candidates) {
      const rect = el.getBoundingClientRect();
      const x = rect.left + rect.width / 2 - origin.left - origin.width / 2;
      const y = rect.top + rect.height / 2 - origin.top - origin.height / 2;
      const forward = dx * x + dy * y;
      if (forward < 2) continue;
      const across = Math.abs(dx ? y : x);
      const score = forward + across * 3;
      if (score < best) { best = score; closest = el; }
    }
    if (closest) { event.preventDefault(); closest.focus(); }
  });
}

function setSource(src) {
  state.source = src;
  localStorage.setItem('anymine:source', src);
  if (state.view === 'releases') loadReleases();
  else if (state.view === 'top') loadTop();
  else loadHome();
}

function initSourceDialog() {
  const dialog = $('#source-dialog');
  const trigger = $('#source-open');
  const choices = [...dialog.querySelectorAll('[data-source]')];
  const list = $('#source-list');
  const form = $('#domain-form');
  const back = $('#domain-back');
  const field = $('#domain-url');
  const entry = $('#domain-entry');
  const edit = $('#domain-edit');
  const submit = $('#domain-submit');
  const status = $('#domain-status');
  const checks = new Map();
  let entries = {};
  let source = null;
  let revision = 0;

  function host(key) {
    return entries[key]?.origin ? new URL(entries[key].origin).hostname : 'Dominio non disponibile';
  }
  function showHosts() {
    for (const el of list.querySelectorAll('[data-host]')) el.textContent = host(el.dataset.host);
    if (source) $('#domain-host').textContent = host(source);
  }
  function showList() {
    source = null;
    $('#source-heading').textContent = 'Fonti del catalogo';
    back.hidden = form.hidden = true;
    list.hidden = false;
    choices.forEach(button => button.setAttribute('aria-pressed', button.dataset.source === state.source));
  }
  function showCheck() {
    const check = checks.get(source);
    field.disabled = edit.disabled = submit.disabled = Boolean(check?.pending);
    status.textContent = check?.message || '';
    status.dataset.kind = check?.kind || '';
    submit.textContent = check?.pending ? 'Verifica in corso…' : entry.hidden ? 'Verifica dominio' : 'Verifica e salva';
  }
  for (const manage of list.querySelectorAll('[data-manage]')) {
    manage.onclick = () => {
      source = manage.dataset.manage;
      $('#source-heading').textContent = sourceName(source);
      list.hidden = true;
      back.hidden = form.hidden = false;
      entry.hidden = true;
      field.required = false;
      field.value = '';
      edit.textContent = 'Modifica';
      showHosts();
      showCheck();
      back.focus();
    };
  }
  back.onclick = () => {
    const previous = source;
    showList();
    list.querySelector('[data-manage="' + previous + '"]').focus();
  };
  edit.onclick = () => {
    entry.hidden = !entry.hidden;
    field.required = !entry.hidden;
    field.value = '';
    edit.textContent = entry.hidden ? 'Modifica' : 'Annulla';
    checks.delete(source);
    showCheck();
    if (!entry.hidden) field.focus();
  };
  form.onsubmit = async event => {
    event.preventDefault();
    const key = source;
    if (!key || checks.get(key)?.pending) return;
    checks.set(key, { pending: true });
    showCheck();
    try {
      const response = await fetch('/api/domains', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source: key, candidate: entry.hidden ? '' : field.value.trim() }) });
      const result = await response.json();
      if (!response.ok || !result.ok) throw new Error(result.error || 'Dominio irraggiungibile. Riprova.');
      revision++;
      entries[key] = result;
      showHosts();
      checks.set(key, { kind: 'success', message: 'Dominio verificato.' });
      if (source === key) {
        field.value = '';
        entry.hidden = true;
        field.required = false;
        edit.textContent = 'Modifica';
      }
    } catch (error) { checks.set(key, { kind: 'error', message: error.message }); }
    if (source === key) showCheck();
  };
  trigger.onclick = async () => {
    showList();
    dialog.showModal();
    choices.find(button => button.dataset.source === state.source).focus();
    const version = revision;
    try {
      const data = await api('/api/domains');
      if (version === revision) entries = data;
    } catch { /* Mantieni gli ultimi indirizzi caricati. */ }
    showHosts();
  };
  choices.forEach(button => {
    button.onclick = () => {
      dialog.close();
      if (state.source !== button.dataset.source) setSource(button.dataset.source);
    };
  });
  $('#source-close').onclick = () => dialog.close();
  dialog.addEventListener('click', event => {
    const rect = dialog.getBoundingClientRect();
    if (event.target === dialog && (event.clientX < rect.left || event.clientX > rect.right ||
        event.clientY < rect.top || event.clientY > rect.bottom)) dialog.close();
  });
  dialog.addEventListener('keydown', event => {
    if (event.key === 'BrowserBack') { event.preventDefault(); dialog.close(); }
    if (!list.hidden && event.key.startsWith('Arrow')) {
      const row = document.activeElement.closest('.source-row');
      if (!row) return;
      const column = document.activeElement.hasAttribute('data-manage') ? '[data-manage]' : '[data-source]';
      const next = event.key === 'ArrowRight' ? row.querySelector('[data-manage]')
        : event.key === 'ArrowLeft' ? row.querySelector('[data-source]')
        : (row.nextElementSibling || row.previousElementSibling)?.querySelector(column);
      if (next) { event.preventDefault(); next.focus(); }
    }
  });
}

function bindEpisodeJump(form, input, notice, findButton, message) {
  form.onsubmit = event => {
    event.preventDefault();
    const button = findButton(input.value);
    if (!button) {
      notice.textContent = message;
      input.select();
      return;
    }
    notice.textContent = '';
    button.focus({ preventScroll: true });
    button.scrollIntoView({ block: 'center' });
  };
  input.oninput = () => { notice.textContent = ''; };
}

function init() {
  initRowControls();
  bindEpisodeJump($('#episode-jump'), $('#episode-number'), $('#episode-notice'), value => {
    const { episodes } = state.detail;
    const episode = findEpisode(episodes, value);
    return episode && $('#ep-grid').children[episodes.indexOf(episode)].querySelector('.ep-cell');
  }, 'Episodio non trovato in questa serie.');
  $('#main').addEventListener('error', event => {
    if (!event.target.matches?.('img.poster')) return;
    const placeholder = document.createElement('div');
    placeholder.className = 'noimg';
    placeholder.setAttribute('aria-hidden', 'true');
    window.anyCatalog?.missingImage?.(event.target, placeholder);
    event.target.replaceWith(placeholder);
  }, true);
  const overlay = navigator.windowControlsOverlay;
  if (overlay) {
    const syncTitlebar = () => document.documentElement.classList.toggle('desktop-shell', overlay.visible);
    syncTitlebar();
    overlay.addEventListener('geometrychange', syncTitlebar);
  }
  const updateHeader = () => $('#topbar').classList.toggle('scrolled', scrollContainer().scrollTop > 0);
  document.addEventListener('scroll', updateHeader, { capture: true, passive: true });
  updateHeader();
  // nav
  $$('.nav-item[data-view]').forEach((b) => {
    b.addEventListener('click', () => {
      const v = b.dataset.view;
      if (v === 'home') loadHome();
      else if (v === 'watchlist') { showView('watchlist'); renderWatchlist(); acknowledgeNewEpisodes(); }
      else if (v === 'top') loadTop();
      else if (v === 'history') openHistory();
      else if (v === 'downloads') openDownloads();
    });
  });

  if (!window.anyDomains) initSourceDialog();
  $('#releases-open').onclick = () => loadReleases();
  $('#releases-refresh').onclick = () => loadReleases();
  $('#releases-more').onclick = () => loadReleases(false);
  $('#releases-back').onclick = () => { loadHome(); $('#releases-open').focus(); };
  $('#player-retry').onclick = () => state.player?.catalog ? state.player.retry() :
    state.player && playEpisode(state.player.ep, state.player.handoff);
  window.addEventListener('pagehide', () => saveProgress(state.player));
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) saveProgress(state.player);
  });
  initDirectionalNavigation();
  const speed = $('#p-speed');
  speed.value = localStorage.getItem('anymine:speed') || '1';
  if (!speed.value) speed.value = '1';
  $('#p-speed-value').textContent = speed.selectedOptions[0].textContent;
  speed.onchange = () => {
    playbackMedia().playbackRate = Number(speed.value);
    $('#p-speed-value').textContent = speed.selectedOptions[0].textContent;
    localStorage.setItem('anymine:speed', speed.value);
  };

  // search
  initGlobalSearch();

  // player controls
  initPlayerControls();

  // back
  $('#btn-back').addEventListener('click', () => {
    if (state.view !== 'detail') return;
    const back = state.detail.back;
    state.detail = back.detail;
    showView(back.view);
    if (back.detail) renderDetail();
    if (back.view === 'watchlist') renderWatchlist();
    let target = back.trigger;
    if (!target.isConnected || target === document.body || !target.getClientRects().length) {
      const cards = back.container?.children;
      const matching = cards && [...cards].find(card => back.resumeKey
        ? card.dataset.resumeKey === back.resumeKey
        : back.cardKey && card.querySelector('[data-fav-key]')?.dataset.favKey === back.cardKey);
      const card = matching || cards?.[Math.min(back.cardIndex, cards.length - 1)];
      target = card?.querySelector('.card-open') || (back.detail ? $('#btn-back') : back.view === 'search' ? $('#search-heading') : $('.nav-item.active'));
    }
    if (back.container) back.container.scrollLeft = back.scrollLeft;
    scrollContainer().scrollTop = back.scrollY;
    target?.focus({ preventScroll: true });
    if (back.resumeKey) target?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  });
  $('#btn-player-back').addEventListener('click', () => {
    if (state.player?.catalog) return window.anyOnline.back();
    if (state.detail?.offline) return openDownloads();
    const number = state.player?.ep.number;
    showView('detail');
    renderDetail();
    $('#ep-grid .ep-cell').find(cell => cell.dataset.episode === String(number))?.focus();
  });

  initEpisodeMenu();
  Promise.allSettled([loadWatchlist(), loadProgress(), loadHidden()]).then(results => {
    if (results.some(result => result.status === 'rejected')) toast('Dati locali non disponibili');
    if (state.view === 'home' && homeRequest === 0) loadHome();
    else if (state.view === 'watchlist') renderWatchlist();
    window.anyMine?.libraryLoaded();
  });
}

if (!document.documentElement.classList.contains('anymine')) init();
