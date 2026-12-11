'use strict';

const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, 'data');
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
  return loadJson(PROGRESS_FILE, {});
}

function setProgress(animeKey, epNumber, position, duration) {
  const all = getProgress();
  all[`${animeKey}:${epNumber}`] = { position, duration, updatedAt: Date.now() };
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
  getWatchlist,
  addToWatchlist,
  removeFromWatchlist,
  getProgress,
  setProgress,
  clearProgress,
};