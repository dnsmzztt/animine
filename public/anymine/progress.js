'use strict';

(() => {
  const { identity, valid, merge } = window.anyCatalogItems;
  const storageKey = 'anymine:preview:online-progress:v1';
  const titles = new Map();
  const positive = n => Number.isSafeInteger(n) && n > 0;
  const part = (season, episode) => season + ':' + episode;
  let lastWrite = 0;

  // Mantieni una sola scheda per titolo e nessun URL di riproduzione.
  function metadata(item) {
    const copy = {};
    for (const field of ['title', 'type', 'year', 'source', 'sources', 'detailPath', 'detailPaths',
      'description', 'genre', 'rating', 'runtime', 'poster', 'backdrop']) {
      if (item[field] != null) copy[field] = item[field];
    }
    if (item.detailPath || item.detailPaths) {
      copy.detailPaths = { ...item.detailPaths };
      if (item.detailPath) copy.detailPaths[item.source] = item.detailPath;
    }
    // Anche i progressi delle prime anteprime devono rispettare la fonte dei film.
    if (copy.type === 'film') return merge([{ ...copy, sources: ['altadefinizione'] }])[0];
    return copy;
  }

  // Alcuni elenchi omettono l'anno. Accetta la stessa scheda solo se il percorso
  // di una fonte coincide senza ambiguità e non ci sono anni in conflitto.
  function storedId(item) {
    const key = identity(item);
    if (titles.has(key) || (!item.detailPath && !item.detailPaths)) return key;
    let match;
    for (const [id, { item: saved }] of titles) {
      if (item.year && saved.year || identity({ ...item, year: saved.year }) !== id) continue;
      const shared = Object.entries(saved.detailPaths || {}).some(([source, path]) =>
        path && path === (item.detailPaths?.[source] || (source === item.source && item.detailPath)));
      if (!shared) continue;
      if (match) return key;
      match = id;
    }
    return match || key;
  }

  function parse(item, input, updatedAt) {
    if (!input || !valid(item) || !positive(updatedAt)) return null;
    const { position, duration, next } = input;
    const film = item.type === 'film';
    const season = film ? 1 : input.season;
    const episode = film ? 1 : input.episode;
    if (!positive(season) || !positive(episode) || !(duration > 0) || !Number.isFinite(duration) ||
        !Number.isFinite(position) || position < 0 || (!position && !input.completed)) return null;
    const completed = input.completed === true || position >= duration;
    const record = { season, episode, position: completed ? duration : position, duration, completed, updatedAt };
    if (!film && positive(next?.season) && positive(next.episode) &&
        (next.season > season || (next.season === season && next.episode > episode))) {
      record.next = { season: next.season, episode: next.episode };
    }
    return record;
  }

  function persist() {
    const data = [...titles.values()].map(({ item, records }) => ({ item, records: [...records.values()] }));
    try { localStorage.setItem(storageKey, JSON.stringify(data)); }
    catch { /* Il lettore può ancora riprendere la visione in questa finestra. */ }
  }

  let stored;
  try { stored = JSON.parse(localStorage.getItem(storageKey)); } catch { /* Nessun archivio valido. */ }
  if (Array.isArray(stored)) {
    for (const entry of stored) {
      if (!valid(entry?.item) || !Array.isArray(entry.records)) continue;
      const item = metadata(entry.item);
      const records = new Map();
      for (const input of entry.records) {
        const record = parse(item, input, input?.updatedAt);
        if (!record) continue;
        records.set(part(record.season, record.episode), record);
        lastWrite = Math.max(lastWrite, record.updatedAt);
      }
      if (records.size) titles.set(identity(item), { item, records });
    }
  }

  function save(item, input) {
    const record = parse(item, input, Math.max(Date.now(), lastWrite + 1));
    if (!record) return null;
    lastWrite = record.updatedAt;
    const snapshot = metadata(item);
    const id = storedId(snapshot);
    const existing = titles.get(id);
    const records = existing?.records || new Map();
    const current = existing ? merge([snapshot, existing.item])[0] : snapshot;
    if (existing?.item.detailPaths) current.detailPaths = { ...existing.item.detailPaths, ...snapshot.detailPaths };
    records.set(part(record.season, record.episode), record);
    const key = identity(current);
    if (key !== id) titles.delete(id);
    titles.set(key, { item: current, records });
    persist();
    return { ...record, item: current };
  }

  function get(item, season = 1, episode = 1) {
    const entry = titles.get(storedId(item));
    const record = entry?.records.get(part(season, episode));
    return record ? { ...record, item: entry.item } : null;
  }

  function latest(item) {
    const entry = titles.get(storedId(item));
    if (!entry) return null;
    let newest;
    for (const record of entry.records.values()) {
      if (!newest || record.updatedAt > newest.updatedAt) newest = record;
    }
    return { ...newest, item: entry.item };
  }

  function remove(item, season, episode) {
    const id = storedId(item);
    const entry = titles.get(id);
    if (!entry?.records.delete(part(season, episode))) return;
    if (!entry.records.size) titles.delete(id);
    persist();
  }

  function history() {
    const rows = [];
    for (const { item, records } of titles.values()) {
      for (const record of records.values()) rows.push({ ...record, item });
    }
    return rows.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  function resumeFor(item) {
    const last = latest(item);
    if (!last) return null;
    let target = last, record = last;
    // Riguardando una puntata si può arrivare a una già conclusa. I collegamenti
    // validati da parse avanzano sempre, anche fra stagioni.
    while (record?.completed) {
      target = record.next;
      if (!target) return null;
      record = get(item, target.season, target.episode);
    }
    return { item, season: target.season, episode: target.episode, record, upNext: !record, latest: last };
  }

  function resume(category = 'all') {
    const rows = [];
    for (const { item } of titles.values()) {
      if (category !== 'all' && item.type !== category) continue;
      const row = resumeFor(item);
      if (row) rows.push(row);
    }
    return rows.sort((a, b) => b.latest.updatedAt - a.latest.updatedAt);
  }

  function continueWatching(category, anime, local) {
    const rows = resume(category).map(entry => ({ ...entry, kind: 'online' }));
    if (category === 'all') rows.push(...anime);
    for (const entry of local) {
      if (entry.record?.played && (category === 'all' || entry.item.type === category)) {
        rows.push({ ...entry, kind: 'local', latest: entry.record });
      }
    }
    return rows.sort((a, b) => b.latest.updatedAt - a.latest.updatedAt);
  }

  window.anyProgress = { save, get, latest, remove, history, resume, resumeFor, continueWatching };
})();
