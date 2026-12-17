'use strict';

const fs = require('fs');
const path = require('path');

const DATA_DIR = process.env.ANYMINE_DATA_DIR || path.join(__dirname, 'data');
const WATCHLIST_FILE = path.join(DATA_DIR, 'watchlist.json');
const PROGRESS_FILE = path.join(DATA_DIR, 'progress.json');
const HIDDEN_FILE = path.join(DATA_DIR, 'hidden.json');

function ensure() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

function loadJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch (e) {
    if (e.code === 'ENOENT') return fallback;
    throw e;
  }
}

function saveJson(file, obj) {
  ensure();
  const temp = file + '.' + process.pid + '.tmp';
  try {
    fs.writeFileSync(temp, JSON.stringify(obj, null, 1), { flush: true });
    fs.renameSync(temp, file);
  } catch (error) {
    try { fs.unlinkSync(temp); } catch { /* Il file temporaneo può non esistere. */ }
    throw error;
  }
}

function isEdition(value) {
  return value === 'dub' || value === 'sub';
}

function readWatchlist() {
  const rows = loadJson(WATCHLIST_FILE, []);
  if (!Array.isArray(rows)) throw new Error('Formato dei preferiti non valido.');
  return rows;
}

function getWatchlist(rows = readWatchlist()) {
  const items = [];
  for (const item of rows) {
    if (!['unity', 'saturn'].includes(item?.source) || typeof item.key !== 'string' ||
        typeof item.title !== 'string' || !item.title.trim()) continue;
    const slug = item.animeSlug ?? item.slug;
    if (typeof slug !== 'string' || !slug.trim()) continue;
    const animeId = item.source === 'unity' ? item.animeId ?? item.id : item.animeId;
    if (item.source === 'unity' && typeof animeId !== 'number' && typeof animeId !== 'string') continue;
    items.push({
      ...item, animeId, animeSlug: slug,
      poster: typeof item.poster === 'string' ? item.poster : null,
      editions: Array.isArray(item.editions) ? item.editions.filter(isEdition) : [],
    });
  }
  return items;
}

function addToWatchlist(item) {
  const list = readWatchlist();
  const key = item.source === 'unity' ? `unity:${item.id}` : `saturn:${item.slug}`;
  if (!getWatchlist(list).some(x => x.key === key)) {
    list.unshift({
      key,
      source: item.source,
      animeId: item.id || null,
      animeSlug: item.slug || null,
      title: item.title,
      poster: item.poster || null,
      year: item.year || null,
      editions: Array.isArray(item.editions) ? item.editions.filter(isEdition) : [],
      addedAt: Date.now(),
    });
    saveJson(WATCHLIST_FILE, list);
  }
  return getWatchlist(list);
}

function removeFromWatchlist(key) {
  const list = readWatchlist().filter(item => item?.key !== key);
  saveJson(WATCHLIST_FILE, list);
  return getWatchlist(list);
}

function readProgress() {
  const records = loadJson(PROGRESS_FILE, {});
  if (!records || typeof records !== 'object' || Array.isArray(records)) {
    throw new Error('Formato dei progressi non valido.');
  }
  return records;
}

function seriesInfo(series) {
  if (typeof series?.title !== 'string' || !series.title.trim() ||
      typeof series.slug !== 'string' || !series.slug.trim()) return undefined;
  const info = { title: series.title.trim(), slug: series.slug.trim() };
  if (typeof series.poster === 'string' && series.poster.trim()) info.poster = series.poster.trim();
  if (isEdition(series.preferredEdition)) info.preferredEdition = series.preferredEdition;
  // Numero di voci nell'elenco episodi: serve a calcolare il completamento della serie.
  if (Number.isSafeInteger(series.total) && series.total > 0 && series.total <= 10000) info.total = series.total;
  return info;
}

function episodeLabel(value) {
  return (typeof value === 'string' && value.trim() && value.length <= 24) ? value.trim() : undefined;
}

// Keep unreadable rows on disk so a damaged entry cannot erase unrelated history.
function getProgress(records = readProgress()) {
  const result = {};
  for (const [key, record] of Object.entries(records)) {
    if (!Number.isFinite(record?.position) || !Number.isFinite(record.duration) ||
        record.position < 0 || record.duration < record.position) continue;
    const { position, duration } = record;
    // Older versions wrote 0/0 exclusively when an episode ended.
    const completed = typeof record.completed === 'boolean' ? record.completed : duration === 0 && position === 0;
    const updatedAt = Number.isSafeInteger(record.updatedAt) ? record.updatedAt : 0;
    result[key] = { position, duration, completed, updatedAt };
    const series = seriesInfo(record.series);
    if (series) result[key].series = series;
    const next = episodeLabel(record.next);
    if (next) result[key].next = next;
  }
  return result;
}

// Applica un progresso solo se è più recente di quello salvato. Restituisce true se cambia qualcosa.
function applyProgress(all, { animeKey, epNumber, position, duration, completed = false, updatedAt = Date.now(), series, next }) {
  const key = animeKey + ':' + epNumber;
  const previous = all[key];
  if (Number.isSafeInteger(previous?.updatedAt) && previous.updatedAt > updatedAt) return false;
  const info = seriesInfo(series) || seriesInfo(previous?.series);
  all[key] = { position, duration, completed, updatedAt };
  if (info) all[key].series = info;
  const label = episodeLabel(next);
  if (label) all[key].next = label;
  return true;
}

function setProgress(animeKey, epNumber, position, duration, completed = false, updatedAt = Date.now(), series, minimal = false, next) {
  const all = readProgress();
  if (applyProgress(all, { animeKey, epNumber, position, duration, completed, updatedAt, series, next })) {
    saveJson(PROGRESS_FILE, all);
  }
  return minimal ? undefined : getProgress(all);
}

// Più episodi in una sola scrittura, ad esempio "segna visti fino a qui".
function setProgressBatch(records) {
  const all = readProgress();
  let changed = false;
  for (const record of records) changed = applyProgress(all, record) || changed;
  if (changed) saveJson(PROGRESS_FILE, all);
  return getProgress(all);
}

function clearProgress(animeKey, epNumber) {
  return removeProgress([`${animeKey}:${epNumber}`]);
}

function removeProgress(keys) {
  const all = readProgress();
  let changed = false;
  for (const key of keys) {
    if (Object.hasOwn(all, key)) { delete all[key]; changed = true; }
  }
  if (changed) saveJson(PROGRESS_FILE, all);
  return getProgress(all);
}

function clearAllProgress() {
  saveJson(PROGRESS_FILE, {});
  return {};
}

// Serie tolte da "Continua a guardare": tornano se l'utente guarda di nuovo dopo questa data.
function getHidden() {
  const hidden = loadJson(HIDDEN_FILE, {});
  if (!hidden || typeof hidden !== 'object' || Array.isArray(hidden)) return {};
  return Object.fromEntries(Object.entries(hidden).filter(([, at]) => Number.isSafeInteger(at)));
}

function setHidden(animeKey, hidden, at = Date.now()) {
  const all = getHidden();
  if (hidden) all[animeKey] = Math.max(at, all[animeKey] || 0);
  else delete all[animeKey];
  saveJson(HIDDEN_FILE, all);
  return all;
}

const { previousName } = require('./public/profile-migration');
const BACKUP_KIND = 'anymine-backup';
const IMPORT_KINDS = new Set([BACKUP_KIND, previousName.toLowerCase() + '-backup']);

function exportBackup() {
  return {
    kind: BACKUP_KIND, version: 1, exportedAt: new Date().toISOString(),
    watchlist: readWatchlist(), progress: readProgress(), hidden: getHidden(),
  };
}

// Unisce un backup senza perdere dati: tiene il progresso più recente di ogni episodio.
function importBackup(backup) {
  if (!IMPORT_KINDS.has(backup?.kind) || backup.version !== 1) throw new Error('Il file non è un backup di AnyMine.');
  const progress = readProgress();
  let progressCount = 0;
  if (backup.progress && typeof backup.progress === 'object' && !Array.isArray(backup.progress)) {
    for (const [key, record] of Object.entries(getProgress(backup.progress))) {
      const split = key.lastIndexOf(':');
      if (split <= 0) continue;
      // Conta solo ciò che il backup aggiunge o rende più recente.
      if ((progress[key]?.updatedAt ?? -1) >= record.updatedAt) continue;
      if (applyProgress(progress, { animeKey: key.slice(0, split), epNumber: key.slice(split + 1), ...record })) progressCount++;
    }
  }
  const list = readWatchlist();
  const known = new Set(getWatchlist(list).map(item => item.key));
  let watchlistCount = 0;
  for (const item of Array.isArray(backup.watchlist) ? getWatchlist(backup.watchlist) : []) {
    if (known.has(item.key)) continue;
    known.add(item.key);
    list.push(item);
    watchlistCount++;
  }
  const hidden = getHidden();
  for (const [key, at] of Object.entries(backup.hidden && typeof backup.hidden === 'object' ? backup.hidden : {})) {
    if (Number.isSafeInteger(at) && at > (hidden[key] || 0)) hidden[key] = at;
  }
  saveJson(PROGRESS_FILE, progress);
  saveJson(WATCHLIST_FILE, list);
  saveJson(HIDDEN_FILE, hidden);
  return { progress: progressCount, watchlist: watchlistCount };
}

module.exports = {
  getDomains() {
    try { return loadJson(path.join(DATA_DIR, 'domains.json'), {}); }
    catch { return {}; }
  },
  setDomain(source, origin, pool) {
    const file = path.join(DATA_DIR, 'domains.json');
    const domains = { ...module.exports.getDomains(), [source]: origin };
    // Mantiene gli indirizzi attivi nel formato usato dalle versioni precedenti.
    if (pool) domains.pools = { ...domains.pools, [source]: pool };
    saveJson(file, domains);
  },
  getWatchlist,
  addToWatchlist,
  removeFromWatchlist,
  getProgress,
  setProgress,
  setProgressBatch,
  clearProgress,
  removeProgress,
  clearAllProgress,
  getHidden,
  setHidden,
  exportBackup,
  importBackup,
};
