'use strict';

const fs = require('fs');
const path = require('path');

const DATA_DIR = process.env.ANIMINE_DATA_DIR || path.join(__dirname, 'data');
const WATCHLIST_FILE = path.join(DATA_DIR, 'watchlist.json');
const PROGRESS_FILE = path.join(DATA_DIR, 'progress.json');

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
  return info;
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
  }
  return result;
}

function setProgress(animeKey, epNumber, position, duration, completed = false, updatedAt = Date.now(), series, minimal = false) {
  const all = readProgress();
  const key = animeKey + ':' + epNumber;
  const previous = all[key];
  if (!Number.isSafeInteger(previous?.updatedAt) || previous.updatedAt <= updatedAt) {
    const info = seriesInfo(series) || seriesInfo(previous?.series);
    all[key] = { position, duration, completed, updatedAt };
    if (info) all[key].series = info;
    saveJson(PROGRESS_FILE, all);
  }
  return minimal ? undefined : getProgress(all);
}

function clearProgress(animeKey, epNumber) {
  const all = readProgress();
  delete all[`${animeKey}:${epNumber}`];
  saveJson(PROGRESS_FILE, all);
  return getProgress(all);
}

module.exports = {
  getDomains() {
    try { return loadJson(path.join(DATA_DIR, 'domains.json'), {}); }
    catch { return {}; }
  },
  setDomain(source, origin) {
    const file = path.join(DATA_DIR, 'domains.json');
    const domains = { ...module.exports.getDomains(), [source]: origin };
    saveJson(file, domains);
  },
  getWatchlist,
  addToWatchlist,
  removeFromWatchlist,
  getProgress,
  setProgress,
  clearProgress,
};
