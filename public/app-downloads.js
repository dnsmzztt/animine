'use strict';

/* global $, $, state, api, esc, icon, toast, showView, postJson, playEpisode, seriesKey, cardPoster, showMenu */

// ---------------------------------------------------------------------------
// download
// ---------------------------------------------------------------------------

// Le funzioni dipendono dalla build: il server dichiara cosa può fare e qui si mostra solo quello.
const downloads = { caps: null, data: null, byKey: new Map(), timer: null, request: 0, signature: '' };
const GB = 1024 ** 3;

function downloadsEnabled() {
  return Boolean(downloads.caps?.downloads?.enabled);
}

function formatBytes(bytes) {
  if (!bytes) return '0 MB';
  if (bytes >= GB) return (bytes / GB).toLocaleString('it-IT', { maximumFractionDigits: 1 }) + ' GB';
  return Math.max(1, Math.round(bytes / 1024 ** 2)).toLocaleString('it-IT') + ' MB';
}

function errorText(error) {
  try { return JSON.parse(error.message.replace(/^HTTP \d+ /, '')).error || 'Operazione non riuscita'; } catch {
    return 'Operazione non riuscita';
  }
}

const episodeLabel = number => String(number).padStart(2, '0');
const isCatalogDownload = item => item.source === 'catalog';
const isMovieDownload = item => isCatalogDownload(item) && item.series.type === 'film';
const compareEpisodes = (a, b) => isCatalogDownload(a) && isCatalogDownload(b)
  ? a.episode.season - b.episode.season || a.episode.episode - b.episode.episode
  : (Number(a.episode.number) - Number(b.episode.number)) ||
    String(a.episode.number).localeCompare(String(b.episode.number));

// Il nuovo tentativo riprende lo stream del file originale, anche se la serie
// è presente su più fonti. I file già sul disco restano sempre disponibili.
function downloadSourceEnabled(item) {
  if (!item || !isCatalogDownload(item)) return true;
  const { type, source } = item.series;
  return window.anyDomains?.enabledSources?.(type)?.includes(source) ?? true;
}

function restoreDownload(item) {
  if (item?.source !== 'catalog' || !window.anyCatalogItems) return item;
  const series = window.anyCatalogItems.restoreItem(item.series);
  return series === item.series ? item : { ...item, series };
}

function catalogDownloadKey(item) {
  const model = window.anyCatalogItems;
  if (!model?.valid(item) || (item.type === 'film' && item.source !== 'streamingcommunity')) return null;
  return 'catalog:' + model.identity(item);
}

// Anche gli indici letti da un disco esterno devono rispettare l'identità della scheda.
// «1.10» è la decima puntata della prima stagione, non un episodio decimale.
function validDownload(item) {
  if (!item?.episode || !item.series || typeof item.animeKey !== 'string') return false;
  if (!isCatalogDownload(item)) return !item.animeKey.startsWith('catalog:');
  const { season, episode, number } = item.episode;
  return item.animeKey === catalogDownloadKey(item.series) && typeof item.id === 'string' && /^[a-z0-9-]+$/.test(item.id) &&
    Number.isSafeInteger(season) && season > 0 && Number.isSafeInteger(episode) && episode > 0 &&
    number === `${season}.${episode}` && (!isMovieDownload(item) || number === '1.1') &&
    ['queued', 'downloading', 'error', 'done'].includes(item.status) &&
    (item.status !== 'done' || ['hls', 'mp4'].includes(item.kind));
}

// La chiave sul disco è immutabile. Per la scheda aggregata cerca anche le
// copie salvate con il nome di una sola fonte, senza unire remake ambigui.
function catalogMatches(item) {
  const key = catalogDownloadKey(item);
  if (!key) return [];
  const cached = downloads.matches?.get(item);
  if (cached) return cached;
  const rows = [...downloads.byKey.values()].filter(row => isCatalogDownload(row) &&
    (row.animeKey === key || window.anyCatalogItems.sameTitle(item, row.series)));
  const years = new Set(rows.filter(row => row.series.year).map(row => String(row.series.year)));
  const matches = years.size > 1 ? rows.filter(row => row.animeKey === key) : rows;
  downloads.matches?.set(item, matches);
  return matches;
}

function catalogDownloadFor(item, season = 1, episode = 1) {
  const number = `${season}.${episode}`;
  const key = catalogDownloadKey(item);
  if (!key) return null;
  return downloadFor(key, number) || catalogMatches(item).find(row => row.episode.number === number) || null;
}

function catalogDownloadsFor(item) {
  const rows = new Map();
  const key = catalogDownloadKey(item);
  for (const row of catalogMatches(item)) {
    if (downloadState(row) !== 'done') continue;
    if (row.animeKey === key || !rows.has(row.episode.number)) rows.set(row.episode.number, row);
  }
  return [...rows.values()].sort(compareEpisodes);
}

function downloadGroupKey(item) {
  if (!isCatalogDownload(item)) return item.animeKey;
  // Se l'anno è arrivato con la seconda scheda, preferisci la chiave completa.
  const matches = catalogMatches(item.series);
  const dated = matches.filter(row => row.series.year);
  return (dated.length ? dated : matches).map(row => row.animeKey).sort()[0] || item.animeKey;
}

function downloadFor(animeKey, number) {
  return downloads.byKey.get(animeKey + ':' + number) || null;
}

function downloadState(item) {
  if (!item) return null;
  if (!item.available) return 'missing';
  return item.status;
}

// Icona di stato sugli episodi: compare solo per gli episodi scaricati, in coda o con un errore.
function downloadBadge(animeKey, number) {
  const status = downloadState(downloadFor(animeKey, number));
  if (!status) return '';
  if (status === 'done') return `<span class="dl-mini done" title="Scaricato">${icon('arrow-bar-to-down')}<span class="sr-only">Scaricato</span></span>`;
  if (status === 'missing') return `<span class="dl-mini missing" title="Disco non collegato">${icon('plug-connected-x')}<span class="sr-only">Disco non collegato</span></span>`;
  if (status === 'error') return `<span class="dl-mini error" title="Download non riuscito">${icon('alert-triangle')}<span class="sr-only">Download non riuscito</span></span>`;
  const pct = Math.round(downloadFor(animeKey, number).progress * 100);
  const label = status === 'queued' ? 'In coda per il download' : `Download al ${pct}%`;
  return `<span class="dl-mini ring${status === 'queued' ? ' queued' : ''}" style="--p:${pct}%" title="${label}"><span class="sr-only">${label}</span></span>`;
}

function updateEpisodeBadges() {
  for (const row of $$('.ep-item[data-dl-key]')) {
    const key = row.dataset.dlKey;
    const split = key.lastIndexOf(':');
    const html = downloadBadge(key.slice(0, split), key.slice(split + 1));
    const slot = row.querySelector('.dl-slot');
    if (slot && slot.innerHTML !== html) slot.innerHTML = html;
  }
}

function validLanguage(video) {
  return video?.id && (video.language === 'ita' || video.language === 'jpn');
}

// Dati necessari a risolvere e riprodurre l'episodio anche senza rete.
function downloadRequest(ep) {
  const { source, item, meta, episodes } = state.detail;
  const language = { dub: 'ita', sub: 'jpn' }[item.preferredEdition];
  const videos = (ep.videos || []).filter(validLanguage);
  const version = source === 'unity' ? videos.find(v => v.language === language) || videos[0] : null;
  const next = episodes[episodes.indexOf(ep) + 1]?.number;
  return {
    source, animeKey: seriesKey(item),
    series: { title: item.title, slug: item.slug, id: source === 'unity' ? item.id : null,
      poster: meta?.poster || item.poster || null, preferredEdition: item.preferredEdition || null, total: episodes.length },
    episode: { number: ep.number, id: ep.id ?? null, next: next ?? null,
      videos: videos.map(v => ({ id: v.id, language: v.language })) },
    version: version ? { id: version.id, language: version.language } : null,
  };
}

async function queueDownloads(eps) {
  try {
    applyDownloads(await postJson('/api/downloads', { episodes: eps.map(downloadRequest) }));
    toast(eps.length === 1 ? 'Episodio ' + eps[0].number + ' in download' : eps.length + ' episodi in download');
    scheduleDownloads(1500);
  } catch (error) { toast(errorText(error)); }
}

async function removeDownloads(ids, message) {
  try {
    applyDownloads(await postJson('/api/downloads/remove', { ids }));
    if (message) toast(message);
  } catch (error) { toast(errorText(error)); }
}

async function retryDownload(id) {
  const item = downloads.data?.items.find(row => row.id === id);
  if (downloadState(item) !== 'error') return;
  if (!downloadSourceEnabled(item)) return toast('Riattiva la fonte nelle impostazioni per riprovare il download.');
  try {
    applyDownloads(await postJson('/api/downloads/retry', { id }));
    scheduleDownloads(1500);
  } catch (error) { toast(errorText(error)); }
}

// Azioni del menu episodio: cambiano con lo stato del download.
function downloadMenuActions(animeKey, ep) {
  if (!downloadsEnabled() || !state.detail || state.detail.offline) return [];
  const item = downloadFor(animeKey, ep.number);
  const status = downloadState(item);
  const episodes = state.detail.episodes;
  if (!status) {
    const index = episodes.indexOf(ep);
    const following = episodes.slice(index, index + 3).filter(e => !downloadFor(animeKey, e.number));
    return [['arrow-bar-to-down', 'Scarica', () => queueDownloads([ep])],
      following.length > 1 && ['cloud-download', `Scarica ${following.length} episodi da qui`, () => queueDownloads(following)]]
      .filter(Boolean);
  }
  if (status === 'queued' || status === 'downloading') {
    return [['x', 'Annulla download', () => removeDownloads([item.id], 'Download annullato'), true]];
  }
  if (status === 'error') {
    return [['refresh', 'Riprova download', () => retryDownload(item.id)],
      ['trash', 'Elimina download', () => removeDownloads([item.id], 'Download eliminato'), true]];
  }
  return [['trash', 'Elimina download', () => removeDownloads([item.id], 'Download eliminato'), true]];
}

// Stream locale per il player: niente rete se l'episodio è sul disco e il disco è collegato.
function localStream(animeKey, ep) {
  const item = downloadFor(animeKey, ep.number);
  if (!item || item.status !== 'done' || !item.available) return null;
  return { playlist: `/downloads/${item.id}/${item.file || (item.kind === 'mp4' ? 'video.mp4' : 'index.m3u8')}`,
    segments: item.markers || [], version: item.version || null, local: true };
}

// Mentre si guarda in streaming la coda si ferma, per non togliere banda alla riproduzione.
// Lo stato è unico per tutta la pagina: cambiando episodio non partono richieste opposte in disordine.
let streamPing = null;
let onlineStreaming = false;

// Durante la ricerca di una fonte per il catalogo la pausa resta attiva
// anche se il supporto video viene sostituito.
function setOnlineStreamingPause(active) {
  if (onlineStreaming === active) return;
  onlineStreaming = active;
  if (active) startStreamingPause();
  else if (!state.player || state.player.catalog || state.player.local) stopStreamingPause();
}

function startStreamingPause() {
  if (!downloadsEnabled()) return;
  const ping = () => postJson('/api/downloads/streaming', { active: true }).catch(() => {});
  if (!streamPing) streamPing = setInterval(() => (state.player || onlineStreaming ? ping() : stopStreamingPause()), 60000);
  ping();
}

// Al cambio di episodio (switching) la pausa resta: decide il player successivo.
function stopStreamingPause(switching = false) {
  if (!streamPing || switching || onlineStreaming) return;
  clearInterval(streamPing);
  streamPing = null;
  postJson('/api/downloads/streaming', { active: false }).catch(() => {});
}

function playDownloaded(item) {
  item = restoreDownload(item);
  if (!validDownload(item)) return;
  if (isCatalogDownload(item)) {
    const current = catalogDownloadFor(item.series, item.episode.season, item.episode.episode);
    if (current?.id === item.id && downloadState(current) === 'done') return window.anyOnline?.openDownloaded?.(current);
    return;
  }
  const group = downloads.data.items
    .filter(row => row.animeKey === item.animeKey && row.status === 'done' && row.available)
    .sort(compareEpisodes);
  const episodes = group.map(row => ({ ...row.episode }));
  const series = { ...item.series, source: item.source };
  state.detail = { source: item.source, item: series, meta: null, episodes, related: [],
    offline: { total: item.series.total || episodes.length } };
  playEpisode(episodes.find(ep => String(ep.number) === String(item.episode.number)));
}

function scheduleDownloads(delay) {
  clearTimeout(downloads.timer);
  downloads.timer = setTimeout(refreshDownloads, delay);
}

async function refreshDownloads() {
  if (!downloadsEnabled()) return;
  clearTimeout(downloads.timer);
  const request = ++downloads.request;
  try {
    const data = await api('/api/downloads');
    if (request === downloads.request) applyDownloads(data);
  } catch { /* Il server può essere occupato: il prossimo giro riprova. */ }
  if (request !== downloads.request) return;
  const busy = downloads.data?.items.some(item => item.status === 'queued' || item.status === 'downloading');
  const delay = busy ? 1500 : state.view === 'downloads' ? 15000 : 0;
  if (delay) scheduleDownloads(delay);
}

function applyDownloads(data) {
  data = { ...data, items: data.items.map(restoreDownload).filter(validDownload) };
  downloads.data = data;
  downloads.byKey = new Map(data.items.map(item => [item.animeKey + ':' + item.episode.number, item]));
  downloads.matches = new WeakMap();
  const active = data.items.filter(item => item.status === 'queued' || item.status === 'downloading').length;
  const nav = $('#nav-downloads');
  nav.classList.toggle('has-activity', active > 0);
  nav.title = active ? `Download · ${active} in corso` : 'Download';
  // App Android: un servizio tiene vivi i download con lo schermo spento; si ferma da solo a coda vuota.
  if (window.anyMineAndroid && active > 0 && !downloads.nativeBusy) window.anyMineAndroid.setDownloading(true);
  downloads.nativeBusy = active > 0;
  updateEpisodeBadges();
  if (state.view === 'downloads') renderDownloads();
  if (window.anyCatalogItems) {
    const signature = JSON.stringify([data.pausedForStreaming, data.items.map(item =>
      [item.id, item.status, item.available, item.progress, item.error, item.bytes, item.total])]);
    if (signature !== downloads.catalogSignature) {
      downloads.catalogSignature = signature;
      document.dispatchEvent(new CustomEvent('anymine:downloads-changed'));
    }
  }
}

function openDownloads() {
  showView('downloads');
  renderDownloads();
  refreshDownloads();
  $('#downloads-title').focus({ preventScroll: true });
}

function rowStatus(item) {
  const status = downloadState(item);
  const pct = Math.round(item.progress * 100);
  if (status === 'missing') return 'Disco non collegato';
  if (status === 'error' && !downloadSourceEnabled(item)) return 'Fonte disattivata';
  if (status === 'error') return item.error || 'Download non riuscito';
  if (status === 'queued') return downloads.data.pausedForStreaming ? 'In pausa' : 'In coda';
  if (status === 'downloading') {
    if (downloads.data.pausedForStreaming) return `In pausa · ${pct}%`;
    return `${pct}% · ${formatBytes(item.bytes)}${item.total ? ' di ' + formatBytes(item.total) : ''}`;
  }
  return formatBytes(item.bytes);
}

function rowBadge(item) {
  const status = downloadState(item);
  if (status === 'done') return `<span class="dl-badge done">${icon('arrow-bar-to-down')}</span>`;
  if (status === 'missing') return `<span class="dl-badge missing">${icon('plug-connected-x')}</span>`;
  if (status === 'error') return `<span class="dl-badge error">${icon('alert-triangle')}</span>`;
  return `<span class="dl-badge ring${status === 'queued' ? ' queued' : ''}" style="--p:${Math.round(item.progress * 100)}%"></span>`;
}

function downloadRow(item) {
  const row = document.createElement('div');
  row.className = 'dl-row';
  row.dataset.dlId = item.id;
  const status = downloadState(item);
  const title = item.series.title;
  const { number, season, episode } = item.episode;
  const label = isMovieDownload(item) ? 'Film' : isCatalogDownload(item)
    ? `<strong>S${season} E${episode}</strong>` : `Episodio <strong>${esc(episodeLabel(number))}</strong>`;
  const description = isMovieDownload(item) ? title : isCatalogDownload(item)
    ? `${title}, stagione ${season}, episodio ${episode}` : `${title} episodio ${number}`;
  const cancel = status === 'queued' || status === 'downloading';
  const actions = [];
  if (status === 'done') actions.push(`<button type="button" class="icon-btn dl-play" aria-label="Guarda ${esc(description)}" title="Guarda">${icon('player-play-filled')}</button>`);
  if (status === 'error' && downloadSourceEnabled(item)) actions.push(`<button type="button" class="icon-btn dl-retry" aria-label="Riprova il download di ${esc(description)}" title="Riprova">${icon('refresh')}</button>`);
  actions.push(`<button type="button" class="icon-btn dl-remove" aria-label="${cancel ? 'Annulla' : 'Elimina'} il download di ${esc(description)}" title="${cancel ? 'Annulla' : 'Elimina'}">${icon(cancel ? 'x' : 'trash')}</button>`);
  row.innerHTML = `${rowBadge(item)}
    <div class="dl-row-text">
      <span class="dl-ep"${isCatalogDownload(item) && item.episode.title ? ` title="${esc(item.episode.title)}"` : ''}>${label}</span>
      <span class="dl-meta${status === 'error' ? ' error' : ''}">${esc(rowStatus(item))}</span>
      ${cancel ? `<div class="dl-progress"><i style="width:${item.progress * 100}%"></i></div>` : ''}
    </div>
    <div class="dl-row-actions">${actions.join('')}</div>`;
  row.querySelector('.dl-play')?.addEventListener('click', () => playDownloaded(item));
  row.querySelector('.dl-retry')?.addEventListener('click', () => retryDownload(item.id));
  row.querySelector('.dl-remove').addEventListener('click', () =>
    removeDownloads([item.id], cancel ? 'Download annullato' : 'Download eliminato'));
  return row;
}

function downloadCount(rows) {
  const movies = rows.filter(isMovieDownload).length;
  const episodes = rows.length - movies;
  return [movies && `${movies} film`, episodes && `${episodes} ${episodes === 1 ? 'episodio' : 'episodi'}`].filter(Boolean).join(' · ');
}

function seriesFacts(rows) {
  const { series } = rows[0];
  if (isMovieDownload(rows[0])) {
    const source = downloadSourceEnabled(rows[0]) ? window.anyCatalogItems.sources[series.source]
      : rows[0].status === 'done' ? 'File locale' : 'Film';
    return [series.year, source].filter(Boolean).join(' · ');
  }
  const done = rows.filter(item => item.status === 'done').length;
  const size = rows.reduce((sum, item) => sum + (item.bytes || 0), 0);
  const facts = [downloadCount(rows), formatBytes(size)];
  if (isCatalogDownload(rows[0])) facts.unshift(series.year ? `Serie TV · ${series.year}` : 'Serie TV');
  if (done !== rows.length) facts.push(done === 1 ? '1 pronto' : done + ' pronti');
  return facts.join(' · ');
}

function seriesGroup(rows, animeKey = rows[0].animeKey) {
  const { series } = rows.find(row => row.animeKey === animeKey) || rows[0];
  const card = document.createElement('article');
  card.className = 'card dl-series';
  card.dataset.animeKey = animeKey;
  const removeGroup = !isMovieDownload(rows[0]);
  const poster = isCatalogDownload(rows[0])
    ? rows.find(row => downloadSourceEnabled(row) && /^https:\/\//i.test(row.series.poster))?.series.poster
    : series.poster;
  card.innerHTML = `<header class="dl-series-head">
      <div class="dl-thumb">${cardPoster(poster)}</div>
      <div class="dl-series-text"><span class="title">${esc(series.title)}</span>
        <span class="dl-series-facts">${esc(seriesFacts(rows))}</span></div>
      ${removeGroup ? `<button type="button" class="icon-btn dl-series-remove" title="Elimina tutti" aria-label="Elimina tutti i download di ${esc(series.title)}">${icon('trash')}</button>` : ''}
    </header>
    <div class="dl-rows"></div>`;
  card.querySelector('.dl-rows').append(...rows.map(downloadRow));
  if (!removeGroup) return card;
  card.querySelector('.dl-series-remove').onclick = async () => {
    const size = rows.reduce((sum, item) => sum + (item.bytes || 0), 0);
    if (await askConfirm('Eliminare i download di questa serie?',
      `${series.title} · ${downloadCount(rows)} · ${formatBytes(size)} liberati.`)) {
      removeDownloads(rows.map(item => item.id), 'Download eliminati');
    }
  };
  return card;
}

function renderStorage(data) {
  const pct = data.limitBytes ? Math.min(100, 100 * data.usedBytes / data.limitBytes) : 0;
  const free = data.freeBytes == null ? '' : ` · ${formatBytes(data.freeBytes)} liberi sul disco`;
  $('#downloads-usage').textContent = `${formatBytes(data.usedBytes)} di ${formatBytes(data.limitBytes)}${free}`;
  const bar = $('#downloads-bar');
  bar.querySelector('i').style.width = pct + '%';
  bar.classList.toggle('full', pct >= 90);
  bar.setAttribute('aria-valuenow', String(Math.round(pct)));
  bar.setAttribute('aria-valuetext', `${formatBytes(data.usedBytes)} di ${formatBytes(data.limitBytes)}`);
  const folder = $('#downloads-folder');
  // I segni LRM tengono il percorso da sinistra a destra anche con i puntini all'inizio.
  folder.textContent = '\u200e' + data.folder + '\u200e' + (data.folderAvailable ? '' : ' · non collegata');
  folder.title = data.folder;
  folder.classList.toggle('missing', !data.folderAvailable);
  const select = $('#downloads-limit');
  const value = String(Math.round(data.limitBytes / GB));
  if (![...select.options].some(option => option.value === value)) select.add(new Option(value + ' GB', value));
  if (document.activeElement !== select) select.value = value;
  const notice = !data.folderAvailable ? 'La cartella dei download non è raggiungibile. Ricollega il disco o scegli un’altra cartella.'
    : !navigator.onLine ? 'Sei offline. Puoi guardare i video scaricati.'
    : data.pausedForStreaming ? 'I download sono in pausa durante la visione in streaming.' : '';
  $('#downloads-notice').textContent = notice;
}

document.addEventListener('anymine:playback-preference', () => {
  // La coda e gli ID restano uguali, ma le azioni disponibili possono cambiare.
  downloads.signature = '';
  if (state.view === 'downloads') renderDownloads();
});

function renderDownloads() {
  const data = downloads.data;
  if (!data) return;
  renderStorage(data);
  $('#downloads-count').textContent = downloadCount(data.items);
  const empty = $('#downloads-empty');
  if (window.anyCatalogItems && !data.items.length) {
    empty.textContent = 'Nessun download. Scegli Scarica nel player dei film e delle serie compatibili o nel menu del singolo episodio Anime.';
  }
  empty.classList.toggle('hidden', data.items.length > 0);
  const signature = data.pausedForStreaming + '|' + data.items.map(item => `${item.id}:${downloadState(item)}`).join(',');
  const list = $('#downloads-list');
  const groups = new Map();
  const keys = new Map();
  for (const item of [...data.items].sort((a, b) => b.createdAt - a.createdAt)) {
    if (!keys.has(item.animeKey)) keys.set(item.animeKey, downloadGroupKey(item));
    const key = keys.get(item.animeKey);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  if (signature === downloads.signature && list.children.length) {
    // Durante il download si aggiornano solo testi e barre, così il focus resta dov'è.
    for (const item of data.items) {
      const row = list.querySelector(`[data-dl-id="${item.id}"]`);
      if (!row) continue;
      row.querySelector('.dl-meta').textContent = rowStatus(item);
      const bar = row.querySelector('.dl-progress i');
      if (bar) bar.style.width = item.progress * 100 + '%';
      row.querySelector('.dl-badge.ring')?.style.setProperty('--p', Math.round(item.progress * 100) + '%');
    }
    for (const card of list.querySelectorAll('.dl-series')) {
      const rows = groups.get(card.dataset.animeKey);
      if (rows) card.querySelector('.dl-series-facts').textContent = seriesFacts(rows);
    }
    return;
  }
  downloads.signature = signature;
  const focused = document.activeElement?.closest?.('[data-dl-id], .dl-series');
  const focusKey = focused?.dataset.dlId || focused?.dataset.animeKey;
  const focusClass = [...(document.activeElement?.classList || [])].find(name => name.startsWith('dl-'));
  list.replaceChildren(...[...groups].map(([key, rows]) => seriesGroup(rows.sort(compareEpisodes), key)));
  if (focusKey) {
    const scope = list.querySelector(`[data-dl-id="${CSS.escape(focusKey)}"]`) ||
      list.querySelector(`[data-anime-key="${CSS.escape(focusKey)}"]`);
    (focusClass && scope?.querySelector('.' + focusClass) || scope?.querySelector('button'))?.focus({ preventScroll: true });
  }
}

// Gruppi pronti da eliminare in un colpo: già visti, non riusciti o incompleti (la cache), tutto.
function cleanupGroups() {
  const items = downloads.data?.items || [];
  const watched = items.filter(item => item.status === 'done' && (isCatalogDownload(item)
    ? window.anyProgress?.get(item.series, item.episode.season, item.episode.episode)?.completed
    : state.progress[item.animeKey + ':' + item.episode.number]?.completed));
  const partial = items.filter(item => item.status === 'error' || ((item.status === 'queued' || item.status === 'downloading') && item.bytes > 0));
  const size = rows => formatBytes(rows.reduce((sum, item) => sum + (item.bytes || 0), 0));
  return { items, watched, partial, size, count: downloadCount };
}

function openCleanupMenu(anchor) {
  const { items, watched, partial, size, count } = cleanupGroups();
  if (!items.length) {
    toast('Non ci sono download da eliminare');
    return;
  }
  const actions = [
    watched.length && ['circle-check', `Già visti · ${count(watched)} · ${size(watched)}`,
      () => removeDownloads(watched.map(item => item.id), 'Download già visti eliminati')],
    partial.length && ['alert-triangle', `Non riusciti o incompleti · ${size(partial)}`,
      () => removeDownloads(partial.map(item => item.id), 'Download incompleti eliminati')],
    ['trash', `Elimina tutto · ${size(items)}`, async () => {
      if (await askConfirm('Eliminare tutti i download?',
        `${count(items)} e ${size(items)} verranno cancellati da questo dispositivo. I progressi di visione restano.`)) {
        removeDownloads(items.map(item => item.id), 'Tutti i download sono stati eliminati');
      }
    }, true],
  ].filter(Boolean);
  showMenu($('#downloads-menu'), anchor, actions);
}

function askConfirm(title, text) {
  const dialog = $('#downloads-confirm-dialog');
  $('#downloads-confirm-heading').textContent = title;
  $('#downloads-confirm-text').textContent = text;
  return new Promise(resolve => {
    const done = value => {
      dialog.removeEventListener('cancel', cancel);
      for (const button of dialog.querySelectorAll('button')) button.onclick = null;
      if (dialog.open) dialog.close();
      resolve(value);
    };
    const cancel = event => {
      event.preventDefault();
      done(false);
    };
    dialog.addEventListener('cancel', cancel);
    for (const button of dialog.querySelectorAll('button')) button.onclick = () => done(button.value === 'ok');
    dialog.showModal();
    // Il focus parte da Annulla: con il telecomando un OK involontario non cancella nulla.
    dialog.querySelector('button[value=cancel]').focus();
  });
}

function askMove(count, folder) {
  const dialog = $('#downloads-move-dialog');
  $('#downloads-move-text').textContent = count === 1
    ? `Puoi spostare il video scaricato in ${folder} oppure lasciarlo nella cartella attuale. Resta disponibile finché la cartella è raggiungibile.`
    : `Puoi spostare i ${count} video scaricati in ${folder} oppure lasciarli nella cartella attuale. Restano disponibili finché la cartella è raggiungibile.`;
  return new Promise(resolve => {
    const done = value => {
      dialog.removeEventListener('cancel', cancel);
      for (const button of dialog.querySelectorAll('button')) button.onclick = null;
      if (dialog.open) dialog.close();
      resolve(value);
    };
    const cancel = event => {
      event.preventDefault();
      done('cancel');
    };
    dialog.addEventListener('cancel', cancel);
    for (const button of dialog.querySelectorAll('button')) button.onclick = () => done(button.value);
    dialog.showModal();
    dialog.querySelector('button').focus();
  });
}

// Su Android (e Google TV, dove spesso manca il selettore di file) i dischi arrivano dall'app:
// memoria interna e chiavette o dischi USB collegati, ognuno con la sua cartella privata.
function chooseVolume() {
  let volumes = [];
  try { volumes = JSON.parse(window.anyMineAndroid.storageVolumes()); } catch { volumes = []; }
  const dialog = $('#downloads-volume-dialog');
  const list = $('#downloads-volume-list');
  list.innerHTML = volumes.map((volume, index) => `
    <button type="button" class="volume-option" data-index="${index}" ${volume.path === downloads.data?.folder ? 'aria-current="true"' : ''}>
      ${icon(volume.removable ? 'plug-connected-x' : 'database')}
      <span><strong>${esc(volume.label)}</strong><small>${esc(formatBytes(volume.freeBytes))} liberi${volume.path === downloads.data?.folder ? ' · in uso' : ''}</small></span>
    </button>`).join('') || '<p>Nessun disco disponibile.</p>';
  return new Promise(resolve => {
    const done = value => {
      dialog.removeEventListener('cancel', cancel);
      list.onclick = null;
      if (dialog.open) dialog.close();
      resolve(value);
    };
    const cancel = event => {
      event.preventDefault();
      done(null);
    };
    dialog.addEventListener('cancel', cancel);
    dialog.querySelector('button[value=cancel]').onclick = () => done(null);
    list.onclick = event => {
      const option = event.target.closest('.volume-option');
      if (option) done(volumes[Number(option.dataset.index)].path);
    };
    dialog.showModal();
    (list.querySelector('.volume-option') || dialog.querySelector('button')).focus();
  });
}

async function chooseDownloadFolder() {
  const folder = window.anyMineAndroid ? await chooseVolume() : await window.anyMineDesktop?.chooseDownloadFolder();
  if (!folder || folder === downloads.data?.folder) return;
  const count = downloads.data.items.filter(item => item.folder === downloads.data.folder).length;
  let move = false;
  if (count) {
    const answer = await askMove(count, folder);
    if (answer === 'cancel') return;
    move = answer === 'move';
  }
  const button = $('#downloads-choose');
  button.disabled = true;
  if (move) $('#downloads-notice').textContent = 'Spostamento dei download in corso…';
  try {
    applyDownloads(await postJson('/api/downloads/settings', { folder, move }));
    toast('Cartella dei download aggiornata');
  } catch (error) {
    toast(errorText(error));
    refreshDownloads();
  } finally {
    button.disabled = false;
  }
}

async function initDownloads() {
  // App Android: lo schermo resta acceso mentre il video va, così la TV non avvia lo screensaver.
  if (window.anyMineAndroid) {
    const video = $('#player');
    video.addEventListener('playing', () => window.anyMineAndroid.setPlaying(true));
    for (const name of ['pause', 'ended', 'emptied']) video.addEventListener(name, () => window.anyMineAndroid.setPlaying(false));
  }
  try { downloads.caps = await api('/api/capabilities'); } catch { downloads.caps = null; }
  const enabled = downloadsEnabled();
  $('#nav-downloads').hidden = !enabled;
  document.documentElement.classList.toggle('has-downloads', enabled);
  if (!enabled) return;
  if (onlineStreaming) startStreamingPause();
  $('#downloads-choose').hidden = !(downloads.caps.downloads.chooseFolder && (window.anyMineDesktop || window.anyMineAndroid));
  $('#downloads-choose').onclick = chooseDownloadFolder;
  $('#downloads-clean').onclick = event => openCleanupMenu(event.currentTarget);
  $('#downloads-limit').onchange = async event => {
    try {
      applyDownloads(await postJson('/api/downloads/settings', { limitBytes: Number(event.target.value) * GB }));
    } catch (error) {
      toast(errorText(error));
      refreshDownloads();
    }
  };
  addEventListener('online', () => state.view === 'downloads' && renderDownloads());
  addEventListener('offline', () => {
    if (state.view === 'downloads') renderDownloads();
    else if (downloads.data?.items.some(item => item.status === 'done' && item.available)) {
      toast('Sei offline. Trovi i video scaricati in Download.');
    }
  });
  await refreshDownloads();
  if (!navigator.onLine && downloads.data?.items.some(item => item.status === 'done' && item.available)) openDownloads();
}

// La pagina desktop inserisce i moduli del catalogo dopo questo script.
if (document.readyState === 'loading' && document.documentElement.classList.contains('anymine')) {
  document.addEventListener('DOMContentLoaded', initDownloads, { once: true });
} else initDownloads();
