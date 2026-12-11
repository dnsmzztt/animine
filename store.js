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
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return fallback;
  }
}

function saveJson(file, obj) {
  ensure();
  fs.writeFileSync(file, JSON.stringify(obj, null, 1));
}

// ---- watchlist: [{ key, source, animeId/slug, title, poster, year, addedAt }]
function getWatchlist() {
  return loadJson(WATCHLIST_FILE, []);
}

function addToWatchlist(item) {
  const list = getWatchlist();
  const key = item.source === 'unity' ? `unity:${item.id}` : `saturn:${item.slug}`;
  if (!list.some((x) => x.key === key)) {
    list.unshift({
      key,
      source: item.source,
      animeId: item.id || null,
      animeSlug: item.slug || null,
      title: item.title,
      poster: item.poster || null,
      year: item.year || null,
      editions: Array.isArray(item.editions) ? item.editions.filter(e => e === 'dub' || e === 'sub') : [],
      addedAt: Date.now(),
    });
    saveJson(WATCHLIST_FILE, list);
  }
  return list;
}

function removeFromWatchlist(key) {
  let list = getWatchlist();
  list = list.filter((x) => x.key !== key);
  saveJson(WATCHLIST_FILE, list);
  return list;
}

// ---- progress: { "<source>:<animeKey>:<epNumber>": { position, duration, updatedAt } }
function getProgress() {
  const records = loadJson(PROGRESS_FILE, {});
  for (const record of Object.values(records)) {
    // Older versions wrote 0/0 exclusively when an episode ended.
    if (record.completed === undefined) record.completed = record.duration === 0 && record.position === 0;
  }
  return records;
}

function setProgress(animeKey, epNumber, position, duration, completed = false, updatedAt = Date.now()) {
  const all = getProgress();
  const key = animeKey + ':' + epNumber;
  if (all[key] && all[key].updatedAt > updatedAt) return all;
  all[key] = { position, duration, completed, updatedAt };
  saveJson(PROGRESS_FILE, all);
  return all;
}

function clearProgress(animeKey, epNumber) {
  const all = getProgress();
  delete all[`${animeKey}:${epNumber}`];
  saveJson(PROGRESS_FILE, all);
  return all;
}

module.exports = {
  getDomains: () => loadJson(path.join(DATA_DIR, 'domains.json'), {}),
  setDomain(source, origin) {
    ensure();
    const file = path.join(DATA_DIR, 'domains.json');
    const domains = { ...loadJson(file, {}), [source]: origin };
    const temp = file + '.' + process.pid + '.tmp';
    fs.writeFileSync(temp, JSON.stringify(domains, null, 2));
    fs.renameSync(temp, file);
  },
  getWatchlist,
  addToWatchlist,
  removeFromWatchlist,
  getProgress,
  setProgress,
  clearProgress,
};
