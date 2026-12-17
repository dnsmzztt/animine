'use strict';

/* global $, $$, state, api, esc, icon, toast, showView, openDetail, cardPoster, postJson, playEpisode,
   progressBySeries, seriesSummary, seriesBar, minutesLeft, inProgress, restoreProgress, refreshProgressViews,
   showMenu, homeSeries, progressKeyFor, loadWatchlist, loadProgress, loadHidden, renderWatchlist */

// ---------------------------------------------------------------------------
// cronologia
// ---------------------------------------------------------------------------

const historyView = { filter: 'all', query: '' };

function openHistory() {
  showView('history');
  renderHistory();
  $('#history-title').focus({ preventScroll: true });
}

function seriesInfoFor(animeKey, records) {
  const saved = [...records.values()].map(record => record.series).find(Boolean);
  const favorite = state.watchlist.find(item => item.key === animeKey);
  const series = saved || favorite || homeSeries.get(animeKey);
  const slug = series?.slug || series?.animeSlug;
  if (!series?.title || !slug) return null;
  const [, source, id] = animeKey.match(/^(unity|saturn):(.+)$/);
  return { source, slug, id: source === 'unity' ? id : null, title: series.title, poster: series.poster,
    preferredEdition: series.preferredEdition };
}

function dayStart(time) {
  const date = new Date(time);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

function dayLabel(start) {
  const today = dayStart(Date.now());
  if (start === today) return 'Oggi';
  if (start === dayStart(today - 1)) return 'Ieri';
  const label = new Date(start).toLocaleDateString('it-IT', { weekday: 'long', day: 'numeric', month: 'long' });
  return label[0].toUpperCase() + label.slice(1);
}

// Una riga per titolo e giorno, ordinata insieme alle altre fonti.
function historyGroups() {
  const days = new Map();
  function add(key, item, number, record, summary, catalog) {
    const day = record.updatedAt ? dayStart(record.updatedAt) : 0;
    if (!days.has(day)) days.set(day, new Map());
    const rows = days.get(day);
    if (!rows.has(key)) rows.set(key, { key, item, catalog, summary, episodes: [] });
    rows.get(key).episodes.push({ number, record });
  }
  for (const [animeKey, records] of progressBySeries()) {
    const item = seriesInfoFor(animeKey, records);
    if (!item) continue;
    const summary = seriesSummary(records);
    for (const [number, record] of records) {
      if (record.completed || inProgress(record)) add(animeKey, item, number, record, summary, false);
    }
  }
  const summaries = new Map();
  for (const record of window.anyProgress?.history() || []) {
    const { item, season, episode } = record;
    const key = window.anyCatalogItems.identity(item);
    const film = item.type === 'film';
    if (!film && !summaries.has(key)) summaries.set(key, window.anyProgress.summary(item));
    add(key, item, film ? 'Film' : 'S' + season + ' E' + episode, record, summaries.get(key), true);
  }
  return [...days.entries()].sort(([a], [b]) => b - a).map(([day, rows]) => ({
    day,
    rows: [...rows.values()].map(row => {
      row.episodes.sort((a, b) => (a.record.updatedAt || 0) - (b.record.updatedAt || 0));
      row.last = row.episodes.at(-1);
      row.done = row.item.type === 'film' ? row.last.record.completed :
        !!row.summary?.total && row.summary.done === row.summary.total;
      return row;
    }).sort((a, b) => (b.last.record.updatedAt || 0) - (a.last.record.updatedAt || 0)),
  }));
}

function renderHistory() {
  const query = historyView.query.trim().toLocaleLowerCase('it');
  const matches = row => (!query || row.item.title.toLocaleLowerCase('it').includes(query)) &&
    (historyView.filter === 'all' || (historyView.filter === 'done') === row.done);
  const sections = [];
  const groups = historyGroups();
  for (const { day, rows } of groups) {
    const visible = rows.filter(matches);
    if (!visible.length) continue;
    const section = document.createElement('section');
    section.className = 'history-day';
    section.innerHTML = `<h3>${day ? esc(dayLabel(day)) : 'Meno recenti'}</h3><div class="history-rows"></div>`;
    section.lastElementChild.append(...visible.map(historyRow));
    sections.push(section);
  }
  $('#history-list').replaceChildren(...sections);
  renderHistoryStats(groups);
  const empty = $('#history-empty');
  empty.classList.toggle('hidden', sections.length > 0);
  empty.textContent = groups.length || query || historyView.filter !== 'all'
    ? 'Nessun titolo corrisponde alla ricerca.' : window.anyProgress
      ? 'I film e gli episodi che guardi compariranno qui.' : 'Gli episodi che guardi compariranno qui.';
  window.anyMine?.history?.(historyView);
}

function historyRow(row) {
  const { key, item, catalog, summary, episodes, last, done } = row;
  const card = document.createElement('article');
  card.className = 'card history-row';
  if (catalog) card.dataset.type = item.type;
  const watching = catalog ? !last.record.completed : inProgress(last.record);
  const time = last.record.updatedAt
    ? new Date(last.record.updatedAt).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' }) : '';
  const numbers = episodes.map(ep => ep.number);
  const shown = numbers.length > 4 ? numbers.slice(0, 3).join(', ') + ' … ' + numbers.at(-1) : numbers.join(', ');
  const description = catalog ? shown : 'Ep. ' + shown;
  const poster = catalog ? [item.poster, item.backdrop].find(url => /^https:\/\//i.test(url)) : item.poster;
  const status = watching ? `<span class="time-left">${icon('hourglass-low')}${esc(minutesLeft(last.record))}</span>`
    : item.type === 'film' ? `<span class="series-done">${icon('circle-check')}Visto</span>`
    : done ? `<span class="series-done">${icon('trophy')}Serie completata</span>`
    : catalog && !summary ? `<span class="series-done">${icon('circle-check')}Visto</span>` : '';
  card.innerHTML = `<div class="history-thumb">${cardPoster(poster)}
      ${watching ? `<div class="episode-track"><div class="episode-progress" style="width:${100 * last.record.position / last.record.duration}%"></div></div>` : ''}</div>
    <div class="history-body">
      <div class="history-line"><span class="title">${esc(item.title)}</span>${time ? `<span class="history-time">${icon('clock')}${time}</span>` : ''}</div>
      <div class="history-facts"><span>${esc(description)}</span>${status}</div>
      ${seriesBar(summary)}
    </div>
    <button type="button" class="tool-btn history-remove">${icon('x')}</button>`;
  const remove = card.querySelector('.history-remove');
  remove.title = 'Rimuovi dalla cronologia';
  remove.setAttribute('aria-label', 'Rimuovi ' + item.title + ' dalla cronologia di questo giorno');
  remove.onclick = () => catalog
    ? editCatalogHistory(() => window.anyProgress.clear(item, episodes.map(ep => ep.record)), item.title + ' rimosso dalla cronologia')
    : removeHistoryRow(key, item.title, numbers);
  const open = document.createElement('button');
  open.className = 'card-open';
  if (catalog) {
    const { season, episode } = last.record;
    open.dataset.amKey = key + ':' + season + ':' + episode;
    open.setAttribute('aria-label', item.title + ' · ' + last.number);
    open.onclick = () => window.anyCatalog.open(item, { season, episode }, open);
  } else {
    open.setAttribute('aria-label', item.title + ' · Episodio ' + last.number);
    open.onclick = () => openDetail(item);
  }
  card.prepend(open);
  return card;
}

function editCatalogHistory(change, message) {
  let undo;
  try { undo = change(); }
  catch { return toast('Rimozione non riuscita'); }
  refreshProgressViews();
  if (undo) toast(message, () => {
    try { undo(); }
    catch { return toast('Ripristino non riuscito'); }
    refreshProgressViews();
  });
}

async function removeHistoryRow(animeKey, title, numbers) {
  const keys = numbers.map(number => animeKey + ':' + number);
  const before = keys.map(key => [key, state.progress[key]]);
  try { state.progress = (await postJson('/api/progress/remove', { keys })).progress; }
  catch { return toast('Rimozione non riuscita'); }
  refreshProgressViews();
  toast(title + ' rimosso dalla cronologia', () => restoreProgress(before));
}

function formatDuration(seconds) {
  const minutes = Math.round(seconds / 60);
  const hours = Math.floor(minutes / 60);
  return hours ? `${hours} h ${minutes % 60} min` : `${minutes} min`;
}

// Conta una sola volta le serie completate, anche se viste in più giorni.
function renderHistoryStats(groups) {
  const since = Date.now() - 7 * 86_400_000;
  let seconds = 0;
  let watched = 0;
  const finished = new Set();
  function count(record) {
    if ((record.updatedAt || 0) < since) return;
    seconds += record.completed ? record.duration : record.position;
    if (record.completed) watched++;
  }
  // Anche i vecchi progressi privi della scheda contano per il tempo guardato.
  const anime = Object.values(state.progress);
  anime.forEach(count);
  for (const [key, records] of progressBySeries()) {
    const summary = seriesSummary(records);
    if (summary?.total && summary.done === summary.total) finished.add(key);
  }
  for (const { rows } of groups) {
    for (const { key, item, catalog, episodes, done } of rows) {
      if (!catalog) continue;
      if (item.type !== 'film' && done) finished.add(key);
      for (const { record } of episodes) count(record);
    }
  }
  const stats = [
    ['clock', 'Ultimi 7 giorni', formatDuration(seconds)],
    ['movie', window.anyProgress ? 'Film ed episodi visti in 7 giorni' : 'Episodi visti in 7 giorni', watched],
    ['trophy', 'Serie completate', finished.size],
  ];
  $('#history-stats').hidden = !groups.length && !anime.length;
  $('#history-stats').innerHTML = stats.map(([name, label, value]) =>
    `<div class="stat-tile"><span>${icon(name)}${esc(label)}</span><strong>${esc(value)}</strong></div>`).join('');
}

function initHistory() {
  $('#history-query').addEventListener('input', event => {
    historyView.query = event.target.value;
    renderHistory();
  });
  for (const button of $$('.history-filters [data-filter]')) {
    button.onclick = () => {
      historyView.filter = button.dataset.filter;
      for (const other of $$('.history-filters [data-filter]')) other.setAttribute('aria-pressed', other === button);
      renderHistory();
    };
  }
  const more = $('#history-more');
  more.onclick = () => {
    const actions = [
      ['file-export', 'Esporta backup', exportBackup],
      ['file-import', 'Importa backup', () => $('#backup-file').click()],
      ['trash', window.anyProgress ? 'Cancella cronologia anime' : 'Cancella cronologia', clearHistory, true],
    ];
    if (window.anyProgress) actions.push(['trash', 'Cancella cronologia film e serie TV', clearCatalogHistory, true]);
    showMenu($('#history-menu'), more, actions);
  };
  $('#backup-file').onchange = event => {
    const [file] = event.target.files;
    event.target.value = '';
    if (file) importBackup(file);
  };
}

// ---------------------------------------------------------------------------
// backup
// ---------------------------------------------------------------------------

async function exportBackup() {
  const link = document.createElement('a');
  let url;
  if (window.anyProgress) {
    try {
      const data = await api('/api/backup');
      data.catalog = {
        progress: window.anyProgress.exportData(),
        favorites: window.anyCatalog.exportData(),
      };
      url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
    } catch { return toast('Esportazione non riuscita'); }
  }
  link.href = url || '/api/backup';
  link.download = 'anymine-backup-' + new Date().toISOString().slice(0, 10) + '.json';
  document.body.append(link);
  link.click();
  link.remove();
  if (url) setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function importBackup(file) {
  if (file.size > 20 * 1024 * 1024) return toast('Il file è troppo grande per essere un backup');
  let data;
  try { data = JSON.parse(await file.text()); }
  catch { return toast('Il file non è un backup di AnyMine'); }
  if (!data || typeof data !== 'object') return toast('Il file non è un backup di AnyMine');
  // Il server verifica il formato e importa solo la porzione Anime, come nei backup precedenti.
  const { catalog, ...anime } = data;
  if (catalog !== undefined && (!Array.isArray(catalog?.progress) || !Array.isArray(catalog?.favorites))) {
    return toast('Dati di film e serie TV non validi');
  }
  let result;
  try {
    const response = await fetch('/api/backup', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(anime) });
    result = await response.json();
    if (!response.ok) return toast(result.error || 'Importazione non riuscita');
  } catch { return toast('Importazione non riuscita'); }
  const failed = [];
  if (catalog && window.anyProgress) {
    try { result.progress += window.anyProgress.importData(catalog.progress); }
    catch { failed.push('progressi'); }
    try { result.watchlist += window.anyCatalog.importData(catalog.favorites); }
    catch { failed.push('preferiti'); }
  }
  await Promise.allSettled([loadWatchlist(), loadProgress(), loadHidden()]);
  refreshProgressViews();
  if (failed.length) return toast('Importazione parziale. Non ho potuto salvare ' + failed.join(' e ') + ' di film e serie TV.');
  if (catalog && !window.anyProgress && (catalog.progress.length || catalog.favorites.length)) {
    return toast('Importati solo i dati degli anime. Per film e serie TV usa l’app desktop.');
  }
  const records = result.progress === 1 ? '1 progresso' : result.progress + ' progressi';
  const favorites = result.watchlist === 1 ? '1 preferito' : result.watchlist + ' preferiti';
  toast('Importati ' + records + ' e ' + favorites);
}

function clearCatalogHistory() {
  if (!window.anyProgress.history().length) return toast('La cronologia di film e serie TV è già vuota');
  if (!confirm('Cancellare la cronologia di film e serie TV? Perderai i relativi progressi anche in “Continua a guardare”.')) return;
  editCatalogHistory(() => window.anyProgress.clearAll(), 'Cronologia di film e serie TV cancellata');
}

async function clearHistory() {
  const label = window.anyProgress ? 'cronologia degli anime' : 'cronologia';
  if (!Object.keys(state.progress).length) return toast('La ' + label + ' è già vuota');
  if (!confirm('Cancellare la ' + label + '? Perderai i relativi progressi anche in “Continua a guardare”.')) return;
  const before = Object.entries(state.progress);
  try { state.progress = (await postJson('/api/progress/clear-all', {})).progress; }
  catch { return toast('Cancellazione non riuscita'); }
  refreshProgressViews();
  toast(window.anyProgress ? 'Cronologia degli anime cancellata' : 'Cronologia cancellata', () => restoreProgress(before));
}

// ---------------------------------------------------------------------------
// nuovi episodi delle serie nei preferiti
// ---------------------------------------------------------------------------

const NEW_EPISODES = 'anymine:new-episodes';
const NOTIFIED = 'anymine:notified-episodes';

function readStored(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}

function episodeStarted(animeKey, number) {
  const record = state.progress[animeKey + ':' + number];
  return !!record && (record.completed || record.position >= 1);
}

// Le ultime uscite della fonte attiva dicono quali preferiti hanno un episodio nuovo.
function updateNewEpisodes(home) {
  if (!home?.latestEpisodes) return;
  const favorites = new Map(state.watchlist.map(item => [item.key, item]));
  const stored = readStored(NEW_EPISODES, {});
  const firstRun = localStorage.getItem(NOTIFIED) === null;
  const notified = new Set(readStored(NOTIFIED, []));
  const fresh = [];
  for (const episode of home.latestEpisodes) {
    const key = progressKeyFor(episode);
    const number = String(episode.episodeNumber ?? '');
    if (!favorites.has(key) || !number || episodeStarted(key, number) || stored[key]?.ep === number) continue;
    stored[key] = { ep: number, title: favorites.get(key).title, ack: false };
    if (!notified.has(key + ':' + number)) {
      notified.add(key + ':' + number);
      fresh.push(stored[key]);
    }
  }
  for (const [key, entry] of Object.entries(stored)) {
    if (!favorites.has(key) || episodeStarted(key, entry.ep)) delete stored[key];
  }
  localStorage.setItem(NEW_EPISODES, JSON.stringify(stored));
  localStorage.setItem(NOTIFIED, JSON.stringify([...notified].slice(-300)));
  // Al primo avvio registra solo lo stato attuale, senza una raffica di notifiche.
  if (!firstRun) notifyNewEpisodes(fresh);
  updateFavoritesDot();
}

function newEpisodeFor(animeKey) {
  const entry = readStored(NEW_EPISODES, {})[animeKey];
  return entry && !episodeStarted(animeKey, entry.ep) ? entry : null;
}

function markNewEpisode(card, animeKey) {
  const entry = newEpisodeFor(animeKey);
  if (!entry) return;
  const badge = document.createElement('span');
  badge.className = 'new-episode';
  badge.title = 'Nuovo episodio';
  badge.innerHTML = icon('sparkles') + 'Ep. ' + esc(entry.ep);
  card.querySelector('.poster-wrap')?.append(badge);
}

function updateFavoritesDot() {
  const pending = Object.entries(readStored(NEW_EPISODES, {}))
    .some(([key, entry]) => !entry.ack && !episodeStarted(key, entry.ep)) || !!window.anyMine?.hasFreshEpisodes?.();
  const nav = $('[data-view="watchlist"]');
  nav.classList.toggle('has-news', pending);
  nav.title = pending ? 'Preferiti · nuovi episodi' : 'Preferiti';
}

function acknowledgeNewEpisodes() {
  const stored = readStored(NEW_EPISODES, {});
  for (const entry of Object.values(stored)) entry.ack = true;
  localStorage.setItem(NEW_EPISODES, JSON.stringify(stored));
  window.anyMine?.acknowledgeFresh?.();
  updateFavoritesDot();
}

// Notifica di sistema solo nell'app desktop, dove non serve chiedere il permesso.
function notifyNewEpisodes(entries) {
  if (!window.anyMineUpdates || !('Notification' in window) || !entries.length) return;
  const body = entries.length === 1 ? `${entries[0].title} · Episodio ${entries[0].ep}`
    : entries.slice(0, 3).map(entry => entry.title).join(', ') + (entries.length > 3 ? '…' : '');
  const notification = new Notification(entries.length === 1 ? 'Nuovo episodio' : entries.length + ' nuovi episodi', { body });
  notification.onclick = () => {
    window.focus();
    showView('watchlist');
    renderWatchlist();
    acknowledgeNewEpisodes();
  };
}

function initNewEpisodes() {
  updateFavoritesDot();
  // Controlla di nuovo ogni 30 minuti anche se resti su un'altra pagina.
  setInterval(async () => {
    if (!state.watchlist.length) return;
    try { updateNewEpisodes(await api('/api/home?source=' + state.source)); }
    catch { /* Riprova al prossimo controllo. */ }
  }, 30 * 60_000);
}

// ---------------------------------------------------------------------------
// scorciatoie
// ---------------------------------------------------------------------------

const SHORTCUTS = [
  [['Spazio'], 'Play e pausa'],
  [['←', '→'], 'Indietro e avanti di 10 secondi'],
  [['M'], 'Audio sì o no'],
  [['F'], 'Schermo intero'],
  [['S'], 'Salta intro o recap'],
  [['N'], 'Episodio successivo'],
  [['Esc'], 'Torna indietro'],
  [[navigator.platform.startsWith('Mac') ? '⌘' : 'Ctrl', 'F'], 'Cerca un anime'],
  [['?'], 'Mostra le scorciatoie'],
];

function openShortcuts() {
  const dialog = $('#shortcuts-dialog');
  if (dialog.open) return;
  $('#shortcuts-list').innerHTML = SHORTCUTS.map(([keys, label]) =>
    `<dt>${keys.map(key => `<kbd>${esc(key)}</kbd>`).join(' ')}</dt><dd>${esc(label)}</dd>`).join('');
  dialog.showModal();
}

function initShortcuts() {
  const dialog = $('#shortcuts-dialog');
  $('#shortcuts-close').onclick = () => dialog.close();
  $('#p-shortcuts').onclick = openShortcuts;
  dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
    if (event.target.matches?.('input, select, textarea') || document.querySelector('dialog[open]')) return;
    if (event.key === '?') {
      event.preventDefault();
      openShortcuts();
      return;
    }
    const p = state.player;
    if (state.view !== 'player' || !p || $('.player-dock').inert) return;
    const key = event.key.toLowerCase();
    if (key === 'n' && p.hasNext !== false && p.idx < p.epList.length - 1) {
      event.preventDefault();
      if (p.catalog) p.advance();
      else playEpisode(p.epList[p.idx + 1]);
    } else if (key === 's' && !$('#skip-intro').hidden) {
      event.preventDefault();
      $('#skip-intro').click();
    }
  });
}

initHistory();
initNewEpisodes();
initShortcuts();
