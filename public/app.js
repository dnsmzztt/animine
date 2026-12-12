'use strict';

/* global Hls */

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

const state = {
  source: localStorage.getItem('animaflow:source') === 'saturn' ? 'saturn' : 'unity',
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
  return r.json();
}

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.add('hidden'), 2200);
}

function fmtTime(s) {
  if (!isFinite(s) || s <= 0) return '0:00';
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return m + ':' + String(sec).padStart(2, '0');
}

// ---------------------------------------------------------------------------
// views
// ---------------------------------------------------------------------------

function showView(name) {
  if (state.player && name !== 'player') closePlayer();
  state.view = name;
  document.body.classList.toggle('watching', name === 'player');
  $$('.view').forEach((v) => v.classList.add('hidden'));
  $('#view-' + name).classList.remove('hidden');
  for (const card of $$('#view-' + name + ' [data-progress-key]')) updateEpisodeProgress(card);
  $$('.nav-item[data-view]').forEach(b => {
    b.classList.toggle('active', b.dataset.view === name);
    if (b.dataset.view === name) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  window.scrollTo(0, 0);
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
  return url ? `<img class="poster" src="${esc(url)}" alt="" loading="lazy">` : '<div class="noimg" aria-hidden="true"></div>';
}

function updateEpisodeProgress(card) {
  const record = state.progress[card.dataset.progressKey];
  const pct = record?.completed ? 100 : record?.duration > 0 ? Math.min(99, Math.round(100 * record.position / record.duration)) : 0;
  const badge = card.querySelector('.badge.ep');
  badge.classList.toggle('hidden', pct === 0);
  badge.textContent = record?.completed ? 'Visto' : pct + '%';
  card.querySelector('.episode-progress').style.width = pct + '%';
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
  const favKey = it.source === 'unity' ? 'unity:' + it.id : 'saturn:' + it.slug;
  const faved = state.watchlist.some((w) => w.key === favKey);
  const score = it.score ? `<span class="badge score">★ ${it.score.toFixed(1)}</span>` : '';
  card.innerHTML = `
    <div class="poster-wrap">
      ${cardPoster(it.poster)}
      <div class="ep-overlay">
        <div class="card-badges"><span class="badge ${it.source}">${sourceName(it.source).toUpperCase()}</span><span class="edition-badges">${editionBadges(it)}</span></div>
        ${score}
      </div>
      <button class="fav-btn ${faved ? 'faved' : ''}" data-fav-key="${esc(favKey)}" aria-label="Preferiti · ${esc(it.title)}" aria-pressed="${faved}" title="Preferiti">${faved ? '♥' : '♡'}</button>
    </div>
    ${cardCaption(it.title, seriesCounts(it), it.year)}`;
  if (!Number(it.episodes) || !it.editions?.length) loadVisibleCardFacts(card, it);
  card.querySelector('.fav-btn').addEventListener('click', async (e) => {
    e.stopPropagation();
    try { await toggleFav(it); }
    catch { toast('Modifica dei preferiti non riuscita'); }
  });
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
  cardAction(card, label, () => {
    openDetail({ source: it.source, id: it.animeId, slug: it.animeSlug, title: it.title,
      poster: it.poster, editions: it.editions, preferredEdition: it.editions?.[0] }, playOnOpen ? it.episodeNumber : null);
  });
  return card;
}

function progressKeyFor(it) {
  return it.source === 'unity' ? 'unity:' + it.animeId : 'saturn:' + it.animeSlug;
}

function renderRow(containerId, items, isEpisode, playOnOpen = true) {
  const el = $('#' + containerId);
  el.innerHTML = '';
  for (const it of items) {
    el.appendChild(isEpisode ? episodeCard(it, playOnOpen) : animeCard(it));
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
}

// ---------------------------------------------------------------------------
// watchlist / favorites
// ---------------------------------------------------------------------------

async function loadWatchlist() {
  const d = await api('/api/watchlist');
  state.watchlist = d.items || [];
}

async function toggleFav(it) {
  const key = it.source === 'unity' ? 'unity:' + it.id : 'saturn:' + it.slug;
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
  if (state.view === 'watchlist') renderWatchlist();
  const faved = state.watchlist.some(w => w.key === key);
  for (const button of $$('[data-fav-key]')) {
    if (button.dataset.favKey !== key) continue;
    button.classList.toggle('faved', faved);
    button.setAttribute('aria-pressed', faved);
    button.textContent = faved ? '♥' : '♡';
  }
}

function renderWatchlist() {
  const grid = $('#watchlist-grid');
  grid.innerHTML = '';
  $('#watchlist-count').textContent = state.watchlist.length + (state.watchlist.length === 1 ? ' titolo' : ' titoli');
  $('#watchlist-empty').classList.toggle('hidden', state.watchlist.length > 0);
  for (const w of state.watchlist) {
    const it = {
      source: w.source,
      id: w.animeId,
      slug: w.animeSlug,
      title: w.title,
      poster: w.poster,
      year: w.year,
      editions: w.editions,
    };
    const card = animeCard(it);
    grid.appendChild(card);
  }
}

// ---------------------------------------------------------------------------
// progress
// ---------------------------------------------------------------------------

async function loadProgress() {
  const d = await api('/api/progress');
  state.progress = d.progress || {};
}

function saveProgress(p, completed = false) {
  const video = $('#player');
  if (!p || !p.ready || !Number.isFinite(video.duration) || video.duration <= 0) return p?.pending;
  const duration = video.duration;
  const position = Math.min(duration, completed ? duration : video.currentTime);
  if (!position || (p.completed && !completed)) return p.pending;
  const key = p.animeKey + ':' + p.ep.number;
  const before = state.progress[key];
  if (before && position === before.position && completed === before.completed && !p.saveFailed) return p.pending;
  const updatedAt = Math.max(Date.now(), (before?.updatedAt || 0) + 1);
  const record = { position, duration, completed, updatedAt };
  state.progress[key] = record;
  p.pending = api('/api/progress', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, keepalive: true,
    body: JSON.stringify({ animeKey: p.animeKey, epNumber: p.ep.number, ...record }),
  }).then(() => { p.saveFailed = false; }).catch(() => {
    p.saveFailed = true;
    toast('Salvataggio del progresso non riuscito');
  });
  return p.pending;
}

// ---------------------------------------------------------------------------
// home
// ---------------------------------------------------------------------------

let homeRequest = 0;
async function loadHome() {
  const request = ++homeRequest;
  $('.hero-actions').classList.add('hidden');
  showView('home');
  $('#hero-title').textContent = 'Caricamento…';
  $('#hero-meta').textContent = '';
  $('.hero-bg').style.backgroundImage = 'none';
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

function renderHome(d) {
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
  } else if (d.source === 'unity' && failed('cal') && featured) {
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

function searchAvailability(errors) {
  const unavailable = ['unity', 'saturn'].filter(source => errors?.some(error => error.startsWith(source + ':')));
  if (unavailable.length === 2) return 'Entrambe le fonti sono temporaneamente irraggiungibili.';
  if (unavailable.length === 1) return sourceName(unavailable[0]) + ' è temporaneamente irraggiungibile.';
  return '';
}

function initGlobalSearch() {
  const input = $('#gq');
  const box = $('#gq-results');
  const dialog = $('#search-dialog');
  const open = () => {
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
  try {
    const d = await api('/api/search?q=' + encodeURIComponent(q));
    if (request !== suggestionRequest || !$('#search-dialog').open || $('#gq').value.trim() !== q) return;
    const items = (d.results || []).slice(0, 8);
    box.innerHTML = '';
    if (!items.length) {
      const notice = document.createElement('div');
      notice.className = 'gq-item muted';
      notice.setAttribute('role', 'status');
      notice.textContent = searchAvailability(d.errors) || 'Nessun risultato';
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
    if (request === suggestionRequest && $('#search-dialog').open && $('#gq').value.trim() === q) box.innerHTML = '<div class="gq-item muted" role="status">Ricerca non disponibile</div>';
  }
}

async function doSearch(q) {
  clearTimeout(gqTimer);
  const request = ++searchRequest;
  searchQuery = q;
  $('#gq-results').classList.add('hidden');
  showView('search');
  const heading = $('#search-heading');
  heading.textContent = 'Risultati per “' + q + '”';
  heading.focus({ preventScroll: true });
  const status = $('#search-status');
  const retry = $('#search-retry');
  const grid = $('#results-grid');
  grid.replaceChildren();
  status.textContent = 'Ricerca in corso…';
  retry.classList.add('hidden');
  try {
    const d = await api('/api/search?q=' + encodeURIComponent(q));
    if (request !== searchRequest) return;
    const items = d.results || [];
    const notice = searchAvailability(d.errors);
    const count = items.length ? items.length + (items.length === 1 ? ' risultato.' : ' risultati.') : '';
    status.textContent = [count, notice].filter(Boolean).join(' ') || 'Nessun risultato.';
    retry.classList.toggle('hidden', !notice);
    for (const it of items) grid.appendChild(animeCard(it));
  } catch {
    if (request !== searchRequest) return;
    status.textContent = 'Impossibile caricare i risultati.';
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
    cardIndex: card ? [...container.children].indexOf(card) : -1,
    scrollLeft: container?.scrollLeft || 0,
    scrollY: window.scrollY,
  };
  const detail = { source: item.source, item, back };
  state.detail = detail;
  showView('detail');
  $('#btn-back').focus({ preventScroll: true });
  $('#detail-hero').innerHTML = '<div class="muted" style="padding:40px">Caricamento…</div>';
  $('#ep-grid').innerHTML = '';
  $('#ep-count').textContent = '';
  $('#related-section').classList.add('hidden');

  try {
    let meta = null;
    let related = [];
    let episodes = [];
    if (item.source === 'unity') {
      const eps = await api('/api/unity/episodes/' + item.id);
      const list = eps.episodes || [];
      // per la detail page usa il video id del primo episodio (univoco)
      const firstVideoId = list[0] && list[0].videos && list[0].videos[0] && list[0].videos[0].id;
      const det = firstVideoId ? await api(`/api/unity/details/${item.id}/${encodeURIComponent(item.slug)}/${firstVideoId}`).catch(() => null) : null;
      episodes = list.map((e) => ({ number: e.number, id: e.id, videos: e.videos }));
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
    renderDetail();
    if (episodeNumber != null) {
      const match = episodes.find(e => String(e.number) === String(episodeNumber));
      if (match) return playEpisode(match);
      toast('Questo episodio non è ancora disponibile');
    }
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
  const key = source === 'unity' ? 'unity:' + item.id : 'saturn:' + item.slug;
  const faved = state.watchlist.some((w) => w.key === key);

  const status = { ongoing: 'In corso', finished: 'Conclusa', completed: 'Conclusa', upcoming: 'In arrivo' };
  const facts = [meta?.year, meta?.type?.toUpperCase(), status[meta?.status] || meta?.status,
    meta?.score ? '★ ' + meta.score.toFixed(1) : null].filter(Boolean);
  const plot = meta?.plot?.trim() || '';
  $('#detail-hero').innerHTML = `
    <div class="series-hero">
      <div class="series-backdrop" aria-hidden="true"></div>
      <div class="series-heading">
        ${poster ? `<img class="series-cover" src="${esc(poster)}" alt="">` : ''}
        <div class="series-heading-text">
          <span class="series-source">${sourceName(source)}</span>
          <h1>${esc(title)}</h1>
          ${facts.length ? `<p class="series-facts">${facts.map(esc).join(' · ')}</p>` : ''}
        </div>
      </div>
      ${source === 'unity' && item.editions?.length > 1 ? `<fieldset class="edition-picker">
        <legend>Lingua di riproduzione</legend>
        <label><input type="radio" name="edition" value="dub"><span>Audio italiano</span></label>
        <label><input type="radio" name="edition" value="sub"><span>Sub ITA</span></label>
      </fieldset>` : ''}
      <div class="series-actions">
        <button class="btn primary" id="detail-play">Guarda</button>
        <button class="btn ghost" id="detail-fav" aria-pressed="${faved}">${faved ? '♥ Nei preferiti' : '♡ Preferiti'}</button>
      </div>
    </div>
    ${plot || meta?.genres?.length ? `<div class="series-about">
      ${plot ? `<h2>Trama</h2><p id="series-plot"></p>` : ''}
      ${plot.length > 300 ? '<button id="plot-more" class="link-btn" aria-expanded="false">Leggi tutto</button>' : ''}
      ${meta?.genres?.length ? `<div class="series-genres">${meta.genres.slice(0,6).map(g => `<span>${esc(g)}</span>`).join('')}</div>` : ''}
    </div>` : ''}`;
  if (banner) $('.series-backdrop').style.backgroundImage = 'url(' + JSON.stringify(banner) + ')';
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
      const f = state.watchlist.some((w) => w.key === key);
      button.setAttribute('aria-pressed', f);
      button.textContent = f ? '♥ Nei preferiti' : '♡ Preferiti';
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

  const progressFor = ep => state.progress[key + ':' + ep.number];
  const ongoing = episodes.filter(ep => progressFor(ep)?.position >= 1 && !progressFor(ep).completed)
    .sort((a, b) => progressFor(b).updatedAt - progressFor(a).updatedAt)[0];
  const next = ongoing || episodes.find(ep => !progressFor(ep)?.completed) || episodes[0];
  const play = $('#detail-play');
  play.disabled = !next;
  play.textContent = next ? (ongoing ? 'Riprendi' : 'Guarda') + ' · Ep. ' + next.number : 'Nessun episodio';
  play.onclick = () => playEpisode(next);
}

function episodeRow(ep, animeKey, current = false) {
  const button = document.createElement('button');
  const record = state.progress[animeKey + ':' + ep.number];
  const saved = record?.position >= 1 && !record.completed;
  const status = current ? 'In visione' : record?.completed ? 'Visto' : saved ? 'Riprendi da ' + fmtTime(record.position) : '';
  const number = String(ep.number).padStart(2, '0');
  button.className = 'ep-cell';
  button.dataset.episode = ep.number;
  button.classList.toggle('watched', !!record?.completed);
  if (current) button.setAttribute('aria-current', 'true');
  button.innerHTML = `<span class="episode-glyph" aria-hidden="true"></span>
    <span class="episode-name">Episodio <strong>${esc(number)}</strong></span>
    ${status ? `<span class="episode-status">${esc(status)}</span>` : ''}`;
  if (saved && record.duration > 0) {
    button.style.setProperty('--progress', Math.min(100, 100 * record.position / record.duration) + '%');
    button.classList.add('in-progress');
  }
  button.onclick = () => current ? $('#player').focus() : playEpisode(ep);
  return button;
}

function renderEpisodes(eps) {
  const { source, item } = state.detail;
  const animeKey = source === 'unity' ? 'unity:' + item.id : 'saturn:' + item.slug;
  $('#ep-grid').replaceChildren(...eps.map(ep => episodeRow(ep, animeKey)));
}

// ---------------------------------------------------------------------------
// player
// ---------------------------------------------------------------------------

const INTRO_END = 95;    // secondi: fine tipica intro

function closePlayer(keepQueue = false) {
  const p = state.player;
  if (!p) return;
  saveProgress(p);
  state.player = null;
  if (!keepQueue) $('#queue-grid').replaceChildren();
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
  if (frameHadFocus) $('#player-retry').focus({ preventScroll: true });
}

async function unityPlaylist(item, ep, version, signal) {
  const videoId = version?.id || ep.id;
  const d = await api(`/api/unity/stream/${item.id}/${encodeURIComponent(item.slug)}/${videoId}`, { signal });
  const server = (d.servers || []).find(s => s.playlist);
  if (!server) throw new Error('Nessun server disponibile');
  return server.playlist;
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
    const playlist = await unityPlaylist(p.item, p.ep, version, signal);
    if (state.player !== p) return;
    // Il video precedente continua durante la richiesta: acquisisci il punto solo al passaggio.
    const video = $('#player');
    await playEpisode(p.ep, { version, playlist, position: video.currentTime, paused: video.paused,
      fallback: { version: p.version, playlist: p.playlist } });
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
  closePlayer(Boolean(handoff));
  const p = state.player = {
    events: new AbortController(),
    animeKey: source === 'unity' ? 'unity:' + item.id : 'saturn:' + item.slug,
    item,
    ep,
    epList: episodes,
    idx: episodes.findIndex((x) => x.number === ep.number),
    ready: false,
    completed: false,
    handoff,
    pending: previous?.pending,
    hls: null,
  };
  if (!handoff) {
    showView('player');
    renderPlayerQueue(p);
  }
  $('#queue-meta').textContent = sourceName(source) + ' · Episodio ' + ep.number;
  $('#edition-status').textContent = '';
  $('#overlay-text').textContent = handoff ? 'Cambio lingua…' : 'Risoluzione stream…';
  $('#player-overlay').classList.remove('hidden');
  $('.player-dock').inert = true;
  $('#skip-intro').classList.add('hidden');
  $('#nav-next').classList.add('hidden');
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
    let playlist = null;
    if (source === 'unity') {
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
      playlist = handoff?.playlist || await unityPlaylist(item, ep, version, request.signal);
    } else {
      updatePlayerEditions(p);
      const d = await api(`/api/saturn/stream/${encodeURIComponent(item.slug)}/${ep.number}`, request);
      playlist = d.playlist;
    }
    if (state.player !== p) return;
    if (!playlist) throw new Error('Nessuna sorgente video disponibile');
    p.playlist = playlist;
    setupMedia(playlist, video, p);
  } catch (e) {
    if (state.player === p) playerError(e.message);
  }
}

function renderPlayerQueue(p) {
  $('#queue-title').textContent = p.item.title;
  const list = $('#queue-grid');
  list.replaceChildren(...p.epList.map(ep => episodeRow(ep, p.animeKey, ep === p.ep)));
  const selected = list.querySelector('[aria-current]');
  if (selected && list.scrollHeight > list.clientHeight) {
    list.scrollTop += selected.getBoundingClientRect().top - list.getBoundingClientRect().top
      - (list.clientHeight - selected.offsetHeight) / 2;
  }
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
    const video = $('#player');
    if (video.paused || state.player?.resolvingEdition || $('#player-language').open || $('.player-dock :focus-visible, .speed-control:focus-within')) return;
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
  }, events);
  video.addEventListener('pause', () => {
    if (!video.ended) saveProgress(p);
    setPlayIcon(false);
    resetPlayerUI();
  }, events);
  video.addEventListener('ended', onEnded, events);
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
  const video = $('#player');
  const p = state.player;
  if (!p || !video.duration) return;
  const t = video.currentTime;
  const left = video.duration - t;

  updateSeekUI();
  $('#p-time').textContent = `${fmtTime(t)} / ${fmtTime(video.duration)}`;

  // skip intro: nei primi 95s
  const introBtn = $('#skip-intro');
  introBtn.classList.toggle('hidden', !(t > 8 && t < INTRO_END && video.duration > INTRO_END + 20));
  introBtn.onclick = () => { video.currentTime = INTRO_END; };

  // Proponi la puntata successiva negli ultimi 20 secondi.
  const nearEnd = left > 0 && left < 20 && p.idx < p.epList.length - 1;
  const nextBtn = $('#nav-next');
  nextBtn.classList.toggle('hidden', !nearEnd);
  nextBtn.onclick = () => gotoEpisode(p.idx + 1);
}

function setPlayIcon(playing) {
  const icon = $('#p-play-icon');
  if (icon) icon.setAttribute('d', playing ? 'M6 5h4v14H6zM14 5h4v14h-4z' : 'M8 5v14l11-7z');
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
  const video = $('#player');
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
  const video = $('#player');
  if (!video || !isFinite(video.duration)) return;
  video.currentTime = Math.max(0, Math.min(video.duration - 0.5, video.currentTime + delta));
  flashCenter(delta < 0 ? '−10 s' : '+10 s');
  updateSeekUI();
}

function togglePlay() {
  const video = $('#player');
  if (!video) return;
  if (video.paused) {
    video.play().catch(() => {});
  } else {
    video.pause();
  }
}

function toggleMute() {
  const video = $('#player');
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
  const video = $('#player');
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
  const seek = $('#p-seek');
  const picker = $('#player-language');
  for (const button of $$('#player-editions button')) {
    button.onclick = () => {
      picker.open = false;
      video.focus({ preventScroll: true });
      switchPlayerEdition(button.dataset.language);
    };
  }
  picker.addEventListener('toggle', () => { if (state.player) bumpPlayerUI(); });
  document.addEventListener('pointerdown', e => {
    if (picker.open && !picker.contains(e.target)) picker.open = false;
  });

  $('#p-play').addEventListener('click', event => {
    togglePlay();
    if (event.detail) video.focus({ preventScroll: true });
  });
  $('#p-mute').addEventListener('click', toggleMute);
  const fullscreen = $('#p-fullscreen');
  fullscreen.hidden = !document.fullscreenEnabled;
  fullscreen.addEventListener('click', toggleFullscreen);
  document.addEventListener('fullscreenchange', () => {
    const label = document.fullscreenElement ? 'Esci da schermo intero' : 'Schermo intero';
    fullscreen.title = label + ' (F)';
    fullscreen.setAttribute('aria-label', label);
    if (state.player) video.focus({ preventScroll: true });
  });

  $('#p-volume').addEventListener('input', (e) => {
    video.volume = Number(e.target.value) / 100;
    if (video.volume > 0) video.muted = false;
    updateVolIcon();
  });
  video.addEventListener('volumechange', updateVolIcon);

  // seek: click + drag
  const seekTo = (clientX) => {
    const r = seek.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (clientX - r.left) / r.width));
    if (isFinite(video.duration)) {
      video.currentTime = frac * video.duration;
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
    if (!Number.isFinite(video.duration) || (e.key !== 'Home' && e.key !== 'End')) return;
    e.preventDefault();
    video.currentTime = e.key === 'Home' ? 0 : video.duration;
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
    if (e.pointerType !== 'touch') bumpPlayerUI();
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
    if (e.key === ' ' || e.key === 'k') { e.preventDefault(); togglePlay(); }
    else if (e.key === 'm') { toggleMute(); }
    else if (e.key === 'f') { toggleFullscreen(); }
  });
}

function onEnded() {
  const p = state.player;
  if (!p) return;
  p.completed = true;
  saveProgress(p, true);
  // se l'utente non ha premuto "puntata dopo", passa alla prossima da solo
  if ($('#auto-next').checked && p.idx < p.epList.length - 1) {
    toast('Puntata successiva…');
    gotoEpisode(p.idx + 1);
  }
}

function gotoEpisode(idx) {
  const p = state.player;
  if (!p || idx < 0 || idx >= p.epList.length) return;
  playEpisode(p.epList[idx]);
}

// ---------------------------------------------------------------------------
// init
// ---------------------------------------------------------------------------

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
      if (document.fullscreenElement || active.matches('input[type=search], select')) return;
      const back = { player: '#btn-player-back', detail: '#btn-back', releases: '#releases-back' }[state.view];
      if (back) { event.preventDefault(); $(back).click(); }
      return;
    }
    const direction = directions[event.key];
    if (!direction || (active.matches('select') && !direction[0])) return;
    const [dx, dy] = direction;
    if (active.matches('input, select') && dx) return;
    if (state.view === 'player' && dx && (active === $('#player') || active === $('#p-seek'))) {
      event.preventDefault();
      seekBy(dx * 10);
      bumpPlayerUI();
      return;
    }
    if (state.view === 'player' && active === $('#player') && dy) {
      event.preventDefault();
      bumpPlayerUI();
      (dy > 0 || document.fullscreenElement ? $('#p-play') : $('#btn-player-back')).focus();
      return;
    }
    const scope = document.fullscreenElement || (state.view === 'player' ? $('#view-player') : document);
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
  localStorage.setItem('animaflow:source', src);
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

function init() {
  $('#main').addEventListener('error', event => {
    if (!event.target.matches?.('img.poster')) return;
    const placeholder = document.createElement('div');
    placeholder.className = 'noimg';
    placeholder.setAttribute('aria-hidden', 'true');
    event.target.replaceWith(placeholder);
  }, true);
  const overlay = navigator.windowControlsOverlay;
  if (overlay) {
    const syncTitlebar = () => document.documentElement.classList.toggle('desktop-shell', overlay.visible);
    syncTitlebar();
    overlay.addEventListener('geometrychange', syncTitlebar);
  }
  const updateHeader = () => $('#topbar').classList.toggle('scrolled', window.scrollY > 0);
  window.addEventListener('scroll', updateHeader, { passive: true });
  updateHeader();
  // nav
  $$('.nav-item[data-view]').forEach((b) => {
    b.addEventListener('click', () => {
      const v = b.dataset.view;
      if (v === 'home') loadHome();
      else if (v === 'watchlist') { showView('watchlist'); renderWatchlist(); }
      else if (v === 'top') loadTop();
    });
  });

  initSourceDialog();
  $('#releases-open').onclick = () => loadReleases();
  $('#releases-refresh').onclick = () => loadReleases();
  $('#releases-more').onclick = () => loadReleases(false);
  $('#releases-back').onclick = () => { loadHome(); $('#releases-open').focus(); };
  $('#player-retry').onclick = () => state.player && playEpisode(state.player.ep, state.player.handoff);
  window.addEventListener('pagehide', () => saveProgress(state.player));
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) saveProgress(state.player);
  });
  initDirectionalNavigation();
  const autoNext = $('#auto-next');
  autoNext.checked = localStorage.getItem('animine:auto-next') !== 'off';
  autoNext.onchange = () => localStorage.setItem('animine:auto-next', autoNext.checked ? 'on' : 'off');
  const speed = $('#p-speed');
  speed.value = localStorage.getItem('animine:speed') || '1';
  if (!speed.value) speed.value = '1';
  $('#p-speed-value').textContent = speed.selectedOptions[0].textContent;
  speed.onchange = () => {
    $('#player').playbackRate = Number(speed.value);
    $('#p-speed-value').textContent = speed.selectedOptions[0].textContent;
    localStorage.setItem('animine:speed', speed.value);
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
      const matching = back.cardKey && cards && [...cards].find(card => card.querySelector('[data-fav-key]')?.dataset.favKey === back.cardKey);
      const card = matching || cards?.[Math.min(back.cardIndex, cards.length - 1)];
      target = card?.querySelector('.card-open') || (back.detail ? $('#btn-back') : back.view === 'search' ? $('#search-heading') : $('.nav-item.active'));
    }
    if (back.container) back.container.scrollLeft = back.scrollLeft;
    window.scrollTo(0, back.scrollY);
    target?.focus({ preventScroll: true });
  });
  $('#btn-player-back').addEventListener('click', () => {
    const number = state.player?.ep.number;
    showView('detail');
    renderDetail();
    $$('.ep-cell').find(cell => cell.dataset.episode === String(number))?.focus();
  });

  Promise.allSettled([loadWatchlist(), loadProgress()]).then(results => {
    if (results.some(result => result.status === 'rejected')) toast('Dati locali non disponibili');
    if (state.view === 'home' && homeRequest === 0) loadHome();
    else if (state.view === 'watchlist') renderWatchlist();
  });
}

init();
