'use strict';

/* global Hls */

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

const state = {
  source: localStorage.getItem('animaflow:source') || 'unity',
  view: 'home',
  home: null,
  watchlist: [],
  progress: {},
  detail: null,      // { source, item, meta, episodes, seasons }
  player: null,      // { hls, item, ep, epList, idx, auto }
  searchTimer: null,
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

function showErrors(errors) {
  $('#errors').textContent = errors && errors.length ? 'Errori: ' + errors.join(' | ') : '';
}

function fmtTime(s) {
  if (!isFinite(s) || s <= 0) return '';
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return m + ':' + String(sec).padStart(2, '0');
}

// ---------------------------------------------------------------------------
// views
// ---------------------------------------------------------------------------

function showView(name) {
  state.view = name;
  $$('.view').forEach((v) => v.classList.add('hidden'));
  $('#view-' + name).classList.remove('hidden');
  $$('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.view === name));
  window.scrollTo(0, 0);
}

// ---------------------------------------------------------------------------
// cards
// ---------------------------------------------------------------------------

function animeCard(it, opts = {}) {
  const card = document.createElement('div');
  card.className = 'card';
  const favKey = it.source === 'unity' ? 'unity:' + it.id : 'saturn:' + it.slug;
  const faved = state.watchlist.some((w) => w.key === favKey);
  const score = it.score ? `<span class="badge score">★ ${it.score.toFixed(1)}</span>` : '';
  card.innerHTML = `
    <div class="poster-wrap">
      ${it.poster ? `<img class="poster" src="${esc(it.poster)}" alt="" loading="lazy">` : '<div class="noimg">🎬</div>'}
      <div class="ep-overlay">
        <span class="badge ${it.source}">${it.source === 'unity' ? 'Unity' : 'Saturn'}</span>
        ${score}
      </div>
      <button class="fav-btn ${faved ? 'faved' : ''}" title="Preferiti">${faved ? '♥' : '♡'}</button>
    </div>
    <div class="meta">
      <div class="title">${esc(it.title)}</div>
      <div class="sub">${it.year ? esc(it.year) : ''}${it.episodes ? ' · ' + it.episodes + ' ep' : ''}</div>
    </div>`;
  card.querySelector('.fav-btn').addEventListener('click', async (e) => {
    e.stopPropagation();
    await toggleFav(it);
    const btn = card.querySelector('.fav-btn');
    const nowFaved = state.watchlist.some((w) => w.key === favKey);
    btn.classList.toggle('faved', nowFaved);
    btn.textContent = nowFaved ? '♥' : '♡';
  });
  card.addEventListener('click', () => openDetail(it));
  return card;
}

function episodeCard(it) {
  const card = document.createElement('div');
  card.className = 'card';
  const progKey = progressKeyFor(it);
  const prog = state.progress[progKey];
  const pct = prog && prog.duration ? Math.min(100, (prog.position / prog.duration) * 100) : 0;
  card.innerHTML = `
    <div class="poster-wrap">
      ${it.poster ? `<img class="poster" src="${esc(it.poster)}" alt="" loading="lazy">` : '<div class="noimg">📺</div>'}
      <div class="ep-overlay">
        <span class="badge ${it.source}">${it.source === 'unity' ? 'Unity' : 'Saturn'}</span>
        ${pct > 2 ? `<span class="badge ep">${Math.round(pct)}%</span>` : ''}
      </div>
      ${pct > 2 ? `<div class="prog" style="position:absolute;left:0;bottom:0;height:3px;background:var(--grad);width:${pct}%"></div>` : ''}
    </div>
    <div class="meta">
      <div class="title">${esc(it.title)}</div>
      <div class="ep-line"><span class="ep-label">Episodio ${esc(it.episodeNumber)}</span>${it.runtime ? `<span class="ep-runtime">${Math.round(it.runtime / 60)} min</span>` : ''}</div>
    </div>`;
  card.addEventListener('click', () => {
    if (it.source === 'unity') {
      openDetail({ source: 'unity', id: it.animeId, slug: it.animeSlug, title: it.title, poster: it.poster });
    } else {
      openDetail({ source: 'saturn', slug: it.animeSlug, title: it.title, poster: it.poster });
    }
  });
  return card;
}

function progressKeyFor(it) {
  return it.source === 'unity' ? 'unity:' + it.animeId : 'saturn:' + it.animeSlug;
}

function renderRow(containerId, items, isEpisode) {
  const el = $('#' + containerId);
  el.innerHTML = '';
  for (const it of items) {
    el.appendChild(isEpisode ? episodeCard(it) : animeCard(it));
  }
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
      }),
    });
    state.watchlist = d.items;
    toast('Aggiunto ai preferiti');
  }
  if (state.view === 'watchlist') renderWatchlist();
}

function renderWatchlist() {
  const grid = $('#watchlist-grid');
  grid.innerHTML = '';
  $('#watchlist-count').textContent = state.watchlist.length + ' titoli';
  $('#watchlist-empty').classList.toggle('hidden', state.watchlist.length > 0);
  for (const w of state.watchlist) {
    const it = {
      source: w.source,
      id: w.animeId,
      slug: w.animeSlug,
      title: w.title,
      poster: w.poster,
      year: w.year,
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

async function saveProgress(animeKey, epNumber, position, duration) {
  state.progress[`${animeKey}:${epNumber}`] = { position, duration, updatedAt: Date.now() };
  try {
    await api('/api/progress', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ animeKey, epNumber, position, duration }),
    });
  } catch (e) { /* non bloccante */ }
}

// ---------------------------------------------------------------------------
// home
// ---------------------------------------------------------------------------

async function loadHome() {
  showView('home');
  $('#hero-title').textContent = 'Caricamento…';
  $('#latest-row').innerHTML = '<div class="muted">Caricamento…</div>';
  try {
    const d = await api('/api/home?source=' + state.source);
    state.home = d;
    showErrors(d.errors);
    renderHome(d);
  } catch (e) {
    $('#latest-row').innerHTML = '<div class="muted">Errore: ' + esc(e.message) + '</div>';
  }
}

function renderHome(d) {
  // hero: primo episodio recente con poster grande
  const first = (d.latestEpisodes || []).find((x) => x.poster) || d.latestEpisodes && d.latestEpisodes[0];
  if (first) {
    $('#hero').style.backgroundImage = '';
    $('.hero-bg').style.backgroundImage = first.poster ? `url('${first.poster}')` : 'none';
    $('#hero-kicker').textContent = d.source === 'saturn' ? 'AnimeSaturn' : 'AnimeUnity';
    $('#hero-title').textContent = first.title || '—';
    $('#hero-meta').textContent = `Episodio ${first.episodeNumber}${first.runtime ? ' · ' + Math.round(first.runtime / 60) + ' min' : ''}`;
    $('#hero-play').onclick = () => {
      if (d.source === 'saturn') {
        openDetail({ source: 'saturn', slug: first.animeSlug, title: first.title, poster: first.poster });
      } else {
        openDetail({ source: 'unity', id: first.animeId, slug: first.animeSlug, title: first.title, poster: first.poster });
      }
    };
    $('#hero-info').onclick = $('#hero-play').onclick;
  }

  renderRow('latest-row', d.latestEpisodes || [], true);
  renderRow('top-row', d.topAnime || [], false);

  const calSec = $('#calendar-section');
  const cal = d.calendar || [];
  if (d.source === 'unity' && cal.length) {
    calSec.classList.remove('hidden');
    renderRow('calendar-row', cal.slice(0, 24).map((c) => ({
      source: 'unity',
      animeId: c.animeId,
      animeSlug: c.animeSlug,
      title: c.title + (c.nextEpisodeNumber ? ' — ep ' + c.nextEpisodeNumber : ''),
      episodeNumber: c.nextEpisodeNumber || '?',
      poster: c.poster,
      pubDate: null,
      runtime: null,
    })), true);
  } else {
    calSec.classList.add('hidden');
  }

  // per saturn: sezione newest
  if (d.source === 'saturn') {
    renderRow('top-row', d.topAnime || [], false);
  }
}

// ---------------------------------------------------------------------------
// top / movies
// ---------------------------------------------------------------------------

async function loadTop() {
  showView('top');
  $('#top-grid').innerHTML = '<div class="muted">Caricamento…</div>';
  try {
    const d = await api('/api/top?source=' + state.source);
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
  } catch (e) {
    $('#top-grid').innerHTML = '<div class="muted">Errore: ' + esc(e.message) + '</div>';
  }
}

// ---------------------------------------------------------------------------
// search (globale, live)
// ---------------------------------------------------------------------------

let gqTimer = null;

function initGlobalSearch() {
  const input = $('#gq');
  const box = $('#gq-results');
  input.addEventListener('input', () => {
    clearTimeout(gqTimer);
    const q = input.value.trim();
    if (q.length < 2) {
      box.classList.add('hidden');
      box.innerHTML = '';
      return;
    }
    gqTimer = setTimeout(() => liveSearch(q), 180);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      const q = input.value.trim();
      if (q) doSearch(q);
    }
    if (e.key === 'Escape') {
      box.classList.add('hidden');
      input.blur();
    }
  });
  document.addEventListener('click', (e) => {
    if (!box.contains(e.target) && e.target !== input) box.classList.add('hidden');
  });
}

async function liveSearch(q) {
  const box = $('#gq-results');
  box.classList.remove('hidden');
  box.innerHTML = '<div class="gq-item muted">Ricerca…</div>';
  try {
    const d = await api('/api/search?q=' + encodeURIComponent(q));
    const items = (d.results || []).slice(0, 8);
    box.innerHTML = '';
    if (!items.length) {
      box.innerHTML = '<div class="gq-item muted">Nessun risultato</div>';
      return;
    }
    for (const it of items) {
      const el = document.createElement('div');
      el.className = 'gq-item';
      el.innerHTML = `
        ${it.poster ? `<img src="${esc(it.poster)}" alt="">` : '<div class="gq-noimg">🎬</div>'}
        <div class="gq-meta">
          <div class="gq-title">${esc(it.title)}</div>
          <div class="gq-sub">${it.year ? esc(it.year) : ''} · ${it.source === 'unity' ? 'Unity' : 'Saturn'}</div>
        </div>`;
      el.addEventListener('click', () => {
        box.classList.add('hidden');
        openDetail(it);
      });
      box.appendChild(el);
    }
  } catch (e) {
    box.innerHTML = '<div class="gq-item muted">Errore</div>';
  }
}

async function doSearch(qOverride) {
  const q = (qOverride !== undefined ? qOverride : ($('#gq') ? $('#gq').value : '')).trim();
  if (!q) return;
  showView('search');
  $('#results-grid').innerHTML = '<div class="muted">Ricerca…</div>';
  try {
    const d = await api('/api/search?q=' + encodeURIComponent(q));
    showErrors(d.errors);
    const grid = $('#results-grid');
    grid.innerHTML = '';
    if (!(d.results || []).length) {
      grid.innerHTML = '<div class="muted">Nessun risultato.</div>';
      return;
    }
    for (const it of d.results) grid.appendChild(animeCard(it));
  } catch (e) {
    $('#results-grid').innerHTML = '<div class="muted">Errore: ' + esc(e.message) + '</div>';
  }
}

// ---------------------------------------------------------------------------
// detail (Netflix-style con stagioni)
// ---------------------------------------------------------------------------

function seasonize(episodes) {
  // raggruppa gli episodi in "stagioni" da 12/24/25/50/100 (e single per film)
  const nums = episodes.map((e) => parseInt(e.number, 10) || 0);
  const max = Math.max(...nums, 0);
  if (max <= 13) return [{ name: 'Serie', eps: episodes }];
  const sizes = [24, 25, 12, 13, 26, 50, 100];
  // sceglie la dimensione che divide meglio
  let best = 24;
  let bestScore = -1;
  for (const s of sizes) {
    const full = Math.floor(max / s);
    const score = full * s; // più coperto = meglio
    if (score > bestScore) { bestScore = score; best = s; }
  }
  const out = [];
  for (let i = 0; i < episodes.length; i += best) {
    out.push({
      name: 'Stagione ' + (Math.floor(i / best) + 1),
      eps: episodes.slice(i, i + best),
    });
  }
  return out;
}

async function openDetail(item) {
  state.detail = { source: item.source, item };
  showView('detail');
  $('#detail-hero').innerHTML = '<div class="muted" style="padding:40px">Caricamento…</div>';
  $('#ep-grid').innerHTML = '';
  $('#season-tabs').classList.add('hidden');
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
      const [det] = await Promise.all([
        api(`/api/unity/details/${item.id}/${encodeURIComponent(item.slug)}/${firstVideoId || 1}`).catch(() => null),
      ]);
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
        meta = {
          title: det.name || item.title,
          year: det.year,
          plot: det.description,
          genres: det.genre || [],
          score: det.rating ? Number(det.rating) : null,
          poster: det.image || item.poster,
          banner: det.image || item.poster,
          type: 'tv',
        };
      }
    }
    state.detail.meta = meta;
    state.detail.episodes = episodes;
    state.detail.related = related;
    renderDetail();
  } catch (e) {
    $('#detail-hero').innerHTML = '<div class="muted" style="padding:40px">Errore: ' + esc(e.message) + '</div>';
  }
}

function renderDetail() {
  const { source, item, meta, episodes, related } = state.detail;
  const title = (meta && meta.title) || item.title;
  const poster = (meta && meta.poster) || item.poster;
  const banner = (meta && meta.banner) || poster;
  const key = source === 'unity' ? 'unity:' + item.id : 'saturn:' + item.slug;
  const faved = state.watchlist.some((w) => w.key === key);

  $('#detail-hero').innerHTML = `
    ${banner ? `
    <div class="detail-banner" style="background-image:url('${esc(banner)}')">
      <div class="detail-banner-fade"></div>
    </div>` : ''}
    <div class="detail-top">
      ${poster ? `<img class="cover" src="${esc(poster)}" alt="">` : '<div class="noimg" style="width:170px;aspect-ratio:2/3;border-radius:14px">🎬</div>'}
      <div class="detail-info">
        <h1>${esc(title)}</h1>
        <div class="detail-subline">
          ${meta && meta.year ? `<span>${esc(meta.year)}</span>` : ''}
          ${(() => {
            const seasons = seasonize(episodes);
            const nS = seasons.length;
            const nE = episodes.length;
            const parts = [];
            if (nS > 1) parts.push(`${nS} stagioni`);
            if (nE > 0) parts.push(`${nE} episodi`);
            return parts.length ? `<span>${parts.join(' · ')}</span>` : '';
          })()}
        </div>
        <div class="detail-tags">
          <span class="tag grad">${source === 'unity' ? 'Unity' : 'Saturn'}</span>
          ${meta && meta.year ? `<span class="tag">${esc(meta.year)}</span>` : ''}
          ${meta && meta.score ? `<span class="tag">★ ${meta.score.toFixed ? meta.score.toFixed(1) : meta.score}</span>` : ''}
          ${meta && meta.type ? `<span class="tag">${esc(meta.type)}</span>` : ''}
          ${meta && meta.status ? `<span class="tag">${esc(meta.status)}</span>` : ''}
          ${((meta && meta.genres) || []).slice(0, 6).map((g) => `<span class="tag">${esc(g)}</span>`).join('')}
        </div>
        ${meta && meta.plot ? `<div class="plot">${esc(meta.plot).slice(0, 400)}${meta.plot.length > 400 ? '…' : ''}</div>` : ''}
        <div class="detail-actions">
          <button class="btn primary" id="detail-play">▶ Guarda</button>
          <button class="btn ghost" id="detail-fav">${faved ? '♥ Nei preferiti' : '♡ Preferiti'}</button>
        </div>
      </div>
    </div>`;

  $('#detail-fav').addEventListener('click', async () => {
    await toggleFav({ source, id: item.id, slug: item.slug, title, poster, year: meta && meta.year });
    const f = state.watchlist.some((w) => w.key === key);
    $('#detail-fav').textContent = f ? '♥ Nei preferiti' : '♡ Preferiti';
  });

  // episodi
  $('#ep-count').textContent = episodes.length + ' episodi';
  const seasons = seasonize(episodes);
  const tabs = $('#season-tabs');
  tabs.innerHTML = '';
  if (seasons.length > 1) {
    tabs.classList.remove('hidden');
    seasons.forEach((s, i) => {
      const b = document.createElement('button');
      b.className = 'season-tab' + (i === 0 ? ' active' : '');
      b.textContent = s.name;
      b.addEventListener('click', () => {
        tabs.querySelectorAll('.season-tab').forEach((x) => x.classList.remove('active'));
        b.classList.add('active');
        renderEpisodes(s.eps);
      });
      tabs.appendChild(b);
    });
  } else {
    tabs.classList.add('hidden');
  }
  renderEpisodes(seasons[0].eps);

  // correlati
  const relSec = $('#related-section');
  if (related && related.length) {
    relSec.classList.remove('hidden');
    renderRow('related-row', related, false);
  } else {
    relSec.classList.add('hidden');
  }

  $('#detail-play').addEventListener('click', () => {
    if (episodes.length) playEpisode(episodes[0]);
  });
}

function renderEpisodes(eps) {
  const { source, item } = state.detail;
  const animeKey = source === 'unity' ? 'unity:' + item.id : 'saturn:' + item.slug;
  const grid = $('#ep-grid');
  grid.innerHTML = '';
  for (const e of eps) {
    const cell = document.createElement('button');
    cell.className = 'ep-cell';
    const progKey = `${animeKey}:${e.number}`;
    const prog = state.progress[progKey];
    const pct = prog && prog.duration ? Math.min(100, (prog.position / prog.duration) * 100) : 0;
    if (pct > 90) cell.classList.add('watched');
    cell.innerHTML = `${esc(e.number)}${pct > 2 ? `<span class="prog" style="width:${pct}%"></span>` : ''}`;
    cell.title = pct > 2 ? `Riprendi da ${fmtTime(prog.position)}` : 'Guarda';
    cell.addEventListener('click', () => playEpisode(e));
    grid.appendChild(cell);
  }
}

// ---------------------------------------------------------------------------
// player
// ---------------------------------------------------------------------------

const INTRO_END = 95;    // secondi: fine tipica intro

function playerKeyFor(ep) {
  const { source, item } = state.detail;
  return source === 'unity' ? 'unity:' + item.id : 'saturn:' + item.slug;
}

async function playEpisode(ep, opts = {}) {
  const { source, item, episodes } = state.detail;
  const epInfo = seasonLabelFor(ep);
  state.player = {
    item,
    ep,
    epList: episodes,
    idx: episodes.findIndex((x) => x.number === ep.number),
    auto: true,
    hls: null,
    resumed: false,
  };
  showView('player');
  $('#overlay-text').textContent = 'Risoluzione stream…';
  $('#player-overlay').classList.remove('hidden');
  $('#skip-intro').classList.add('hidden');
  $('#nav-prev').classList.add('hidden');
  $('#nav-next').classList.add('hidden');
  $('#p-anime-title').textContent = item.title;
  $('#p-ep-info').textContent = `Episodio ${ep.number}${epInfo ? ' · ' + epInfo : ''}`;
  showInfoCard(item.title, `Episodio ${ep.number}${epInfo ? ' · ' + epInfo : ''}`);
  setPlayIcon(false);
  updateVolIcon();
  resetPlayerUI();

  const video = $('#player');
  if (state.player.hls) { state.player.hls.destroy(); state.player.hls = null; }
  video.removeAttribute('src');

  try {
    let playlist = null;
    let serverName = '';
    if (source === 'unity') {
      // usa il VIDEO id (univoco): l'episode id può collidere con altri anime
      const videoId = (ep.videos && ep.videos[0] && ep.videos[0].id) || ep.id;
      const d = await api(`/api/unity/stream/${item.id}/${encodeURIComponent(item.slug)}/${videoId}`);
      const srv = (d.servers || []).find((s) => s.playlist);
      if (!srv) throw new Error('nessun server disponibile');
      playlist = srv.playlist;
      serverName = srv.name + ' · ' + (srv.resolution || '');
    } else {
      const d = await api(`/api/saturn/stream/${encodeURIComponent(item.slug)}/${ep.number}`);
      playlist = d.playlist;
      serverName = (d.servers || []).join(', ');
    }
    state.player.playlist = playlist;
    state.player.serverName = serverName;

    setupHls(playlist, video, ep, opts);
  } catch (e) {
    $('#overlay-text').textContent = 'Errore: ' + e.message;
  }
}

function seasonLabelFor(ep) {
  const d = state.detail;
  if (!d || !d.episodes) return '';
  const seasons = seasonize(d.episodes);
  for (const s of seasons) {
    if (s.eps.some((e) => e.number === ep.number)) return s.name;
  }
  return '';
}

let infoCardTimer = null;
function showInfoCard(title, sub) {
  const card = $('#p-info-card');
  $('#p-info-title').textContent = title;
  $('#p-info-sub').textContent = sub;
  card.classList.remove('hidden', 'fade');
  clearTimeout(infoCardTimer);
  infoCardTimer = setTimeout(() => card.classList.add('fade'), 4000);
}

function resetPlayerUI() {
  $('#p-top').classList.remove('hidden-ui');
  $('#p-controls').classList.remove('hidden-ui');
}

let uiHideTimer = null;
function bumpPlayerUI() {
  resetPlayerUI();
  clearTimeout(uiHideTimer);
  uiHideTimer = setTimeout(() => {
    const video = $('#player');
    if (video && video.paused) return; // in pausa: resta visibile
    $('#p-top').classList.add('hidden-ui');
    $('#p-controls').classList.add('hidden-ui');
  }, 3000);
}

function setupHls(playlist, video, ep, opts) {
  if (!window.Hls || !window.Hls.isSupported()) {
    if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = playlist;
      onManifestLoaded(video, ep, opts);
      return;
    }
    $('#overlay-text').textContent = 'HLS non supportato';
    return;
  }
  const hls = new window.Hls({
    maxBufferLength: 30,
  });
  state.player.hls = hls;
  hls.loadSource(playlist);
  hls.attachMedia(video);

  // popol selettori qualità/lingua/sub (rimossi dall'UI: non presenti nelle fonti)
  hls.on(window.Hls.Events.MANIFEST_PARSED, () => {
    onManifestLoaded(video, ep, opts);
  });

  hls.on(window.Hls.Events.ERROR, (_e, data) => {
    if (!data.fatal) return;
    if (data.type === window.Hls.ErrorTypes.NETWORK_ERROR) {
      $('#overlay-text').textContent = 'Errore di rete, ritento…';
      $('#player-overlay').classList.remove('hidden');
      hls.startLoad();
    } else if (data.type === window.Hls.ErrorTypes.MEDIA_ERROR) {
      hls.recoverMediaError();
    } else {
      $('#overlay-text').textContent = 'Errore: ' + data.type;
    }
  });
}

function onManifestLoaded(video, ep, opts) {
  const p = state.player;
  if (!p) return;
  $('#player-overlay').classList.add('hidden');

  // riprendi da dove eravamo
  const animeKey = playerKeyFor(ep);
  const progKey = `${animeKey}:${ep.number}`;
  const saved = state.progress[progKey];
  const startAt = opts.restart ? 0 : saved && saved.position > 30 ? saved.position : 0;

  const tryPlay = () => {
    if (startAt > 0 && !p.resumed && !opts.restart) {
      p.resumed = true;
      video.currentTime = startAt;
      toast('Ripreso da ' + fmtTime(startAt));
    }
    video.play().catch(() => {});
  };

  if (video.readyState >= 1) {
    tryPlay();
  } else {
    video.addEventListener('loadedmetadata', tryPlay, { once: true });
  }

  // salva progresso ogni 5s
  clearInterval(p._saveTimer);
  p._saveTimer = setInterval(() => {
    if (video.currentTime > 0 && video.duration) {
      saveProgress(animeKey, ep.number, video.currentTime, video.duration);
    }
  }, 5000);

  // remove previous listeners (evita listener multipli tra episodi)
  video.removeEventListener('timeupdate', p._onTime);
  video.removeEventListener('ended', p._onEnded);
  video.removeEventListener('play', p._onPlay);
  video.removeEventListener('pause', p._onPause);
  video.removeEventListener('progress', p._onProgress);
  video.removeEventListener('durationchange', p._onDuration);
  p._onTime = onTimeUpdate;
  p._onEnded = onEnded;
  p._onPlay = () => { setPlayIcon(true); bumpPlayerUI(); };
  p._onPause = () => { setPlayIcon(false); resetPlayerUI(); };
  p._onProgress = updateSeekUI;
  p._onDuration = updateSeekUI;
  video.addEventListener('timeupdate', p._onTime);
  video.addEventListener('ended', p._onEnded);
  video.addEventListener('play', p._onPlay);
  video.addEventListener('pause', p._onPause);
  video.addEventListener('progress', p._onProgress);
  video.addEventListener('durationchange', p._onDuration);
  updateSeekUI();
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
  introBtn.classList.toggle('hidden', !(t > 8 && t < INTRO_END));
  introBtn.onclick = () => { video.currentTime = INTRO_END; };

  // navigazione manuali
  $('#nav-prev').classList.toggle('hidden', p.idx <= 0);
  $('#nav-prev').onclick = () => gotoEpisode(p.idx - 1);

  // "puntata dopo" in alto: compare solo alla FINE della puntata (ultimi 20s)
  const nearEnd = left > 0 && left < 20 && p.idx < p.epList.length - 1;
  const nextBtn = $('#nav-next');
  nextBtn.classList.toggle('hidden', !nearEnd);
  nextBtn.onclick = () => gotoEpisode(p.idx + 1);
}

function setPlayIcon(playing) {
  const icon = $('#p-play-icon');
  if (icon) icon.setAttribute('d', playing ? 'M6 5h4v14H6zM14 5h4v14h-4z' : 'M8 5v14l11-7z');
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
  flashCenter(delta < 0 ? '« 10s' : '10s »');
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
  if (!video) return;
  video.muted = !video.muted;
  updateVolIcon();
}

function updateVolIcon() {
  const video = $('#player');
  if (!video) return;
  const off = video.muted || video.volume === 0;
  $('#p-vol-on').classList.toggle('hidden', off);
  $('#p-vol-off').classList.toggle('hidden', !off);
}

function toggleFullscreen() {
  const frame = $('#player-frame');
  if (!document.fullscreenElement) {
    frame.requestFullscreen().catch(() => {});
  } else {
    document.exitFullscreen().catch(() => {});
  }
}

let seekDragging = false;
function initPlayerControls() {
  const video = $('#player');
  const seek = $('#p-seek');

  $('#p-play').addEventListener('click', togglePlay);
  $('#p-back10').addEventListener('click', () => seekBy(-10));
  $('#p-fwd10').addEventListener('click', () => seekBy(10));
  $('#p-mute').addEventListener('click', toggleMute);
  $('#p-fullscreen').addEventListener('click', toggleFullscreen);

  $('#p-volume').addEventListener('input', (e) => {
    video.volume = Number(e.target.value) / 100;
    if (video.volume > 0 && video.muted) { video.muted = false; updateVolIcon(); }
    if (video.volume === 0) updateVolIcon();
  });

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
    seekDragging = true;
    seek.setPointerCapture(e.pointerId);
    seekTo(e.clientX);
  });
  seek.addEventListener('pointermove', (e) => { if (seekDragging) seekTo(e.clientX); });
  seek.addEventListener('pointerup', () => { seekDragging = false; });

  // click sul video: play/pausa + mostra UI
  video.addEventListener('click', () => { togglePlay(); bumpPlayerUI(); });

  // mostri UI al movimento del mouse sopra il player
  $('#player-frame').addEventListener('mousemove', bumpPlayerUI);

  // tastiera
  document.addEventListener('keydown', (e) => {
    if (state.view !== 'player') return;
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.target.tagName === 'TEXTAREA') return;
    if (e.key === ' ' || e.key === 'k') { e.preventDefault(); togglePlay(); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); seekBy(-10); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); seekBy(10); }
    else if (e.key === 'm') { toggleMute(); }
    else if (e.key === 'f') { toggleFullscreen(); }
  });
}

function onEnded() {
  const p = state.player;
  if (!p) return;
  clearInterval(p._saveTimer);
  saveProgress(playerKeyFor(p.ep), p.ep.number, 0, 0); // marca come visto
  // se l'utente non ha premuto "puntata dopo", passa alla prossima da solo
  if (p.idx < p.epList.length - 1) {
    toast('Puntata successiva…');
    gotoEpisode(p.idx + 1);
  }
}

function gotoEpisode(idx) {
  const p = state.player;
  if (!p || idx < 0 || idx >= p.epList.length) return;
  playEpisode(p.epList[idx], { restart: true });
}

// ---------------------------------------------------------------------------
// init
// ---------------------------------------------------------------------------

function setSource(src) {
  state.source = src;
  localStorage.setItem('animaflow:source', src);
  $$('.src-btn').forEach((b) => b.classList.toggle('active', b.dataset.source === src));
  loadHome();
}

function init() {
  // nav
  $$('.nav-item').forEach((b) => {
    b.addEventListener('click', () => {
      const v = b.dataset.view;
      if (v === 'home') loadHome();
      else if (v === 'watchlist') { showView('watchlist'); renderWatchlist(); }
      else if (v === 'top') loadTop();
      else if (v === 'search') showView('search');
    });
  });

  // gear / source switch
  $('#gear-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    $('#source-pop').classList.toggle('hidden');
  });
  document.addEventListener('click', (e) => {
    if (!$('#source-pop').contains(e.target) && e.target !== $('#gear-btn')) {
      $('#source-pop').classList.add('hidden');
    }
  });
  $$('.src-btn').forEach((b) => {
    b.addEventListener('click', () => {
      setSource(b.dataset.source);
      $('#source-pop').classList.add('hidden');
    });
  });
  $$('.src-btn').forEach((b) => b.classList.toggle('active', b.dataset.source === state.source));

  // search
  initGlobalSearch();

  // player controls
  initPlayerControls();

  // back
  $('#btn-back').addEventListener('click', () => {
    if (state.view === 'detail') showView('home');
  });
  $('#btn-player-back').addEventListener('click', () => {
    const p = state.player;
    if (p) {
      clearInterval(p._saveTimer);
      if (p.hls) p.hls.destroy();
    }
    showView('detail');
    renderEpisodes(state.detail.episodes);
  });

  Promise.all([loadWatchlist(), loadProgress()]).then(loadHome);
}

init();