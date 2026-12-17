'use strict';

(() => {
  const { identity, sameTitle, valid, restoreItem, merge, sources } = window.anyCatalogItems;
  const storageKey = 'anymine:preview:online-progress:v1';
  let titles = new Map();
  const knownOrder = new WeakMap();
  const positive = n => Number.isSafeInteger(n) && n > 0;
  const part = (season, episode) => season + ':' + episode;
  const keyOf = row => part(row.season, row.episode);
  const isPart = row => positive(row?.season) && positive(row.episode);
  const compare = (a, b) => a.season - b.season || a.episode - b.episode;
  let lastWrite = 0;
  // Date compatibili con gli anni a quattro cifre dell'archivio.
  const validStamp = value => positive(value) && value < 253_402_300_800_000;
  const stamp = () => Math.max(Date.now(), lastWrite + 1);

  // Mantieni una sola scheda per titolo e nessun URL di riproduzione.
  function metadata(item) {
    const copy = { type: item.type, title: item.title, source: item.source };
    for (const field of ['year', 'description', 'genre', 'rating', 'runtime']) {
      if (typeof item[field] === 'string' || Number.isFinite(item[field])) copy[field] = item[field];
    }
    for (const field of ['country', 'originalTitle']) {
      if (typeof item[field] === 'string') copy[field] = item[field].slice(0, 160);
    }
    for (const field of ['genres', 'directors', 'creators', 'cast']) {
      if (Array.isArray(item[field])) copy[field] = item[field].filter(value => typeof value === 'string')
        .slice(0, 12).map(value => value.slice(0, 100));
    }
    for (const field of ['poster', 'backdrop']) {
      if (typeof item[field] === 'string' && /^https:\/\//i.test(item[field])) copy[field] = item[field];
    }
    if (Array.isArray(item.sources)) {
      copy.sources = [...new Set([item.source, ...item.sources.filter(id => typeof id === 'string' && Object.hasOwn(sources, id))])];
    }
    const paths = {};
    for (const source of Object.keys(sources)) {
      const path = (source === item.source && item.detailPath) || item.detailPaths?.[source];
      if (typeof path === 'string' && /^\/(?!\/)[\w./-]{1,511}$/.test(path)) paths[source] = path;
    }
    if (Object.keys(paths).length) copy.detailPaths = paths;
    if (paths[item.source]) copy.detailPath = paths[item.source];
    // Anche i progressi delle prime anteprime devono rispettare la fonte dei film.
    if (copy.type === 'film') return merge([{ ...copy, sources: ['streamingcommunity'] }])[0];
    return copy;
  }

  // Alcuni elenchi omettono l'anno. Accetta la stessa scheda solo se il percorso
  // di una fonte coincide senza ambiguità e non ci sono anni in conflitto.
  function storedId(item, data = titles) {
    const key = identity(item);
    if (data.has(key) || (!item.detailPath && !item.detailPaths)) return key;
    let match;
    for (const [id, { item: saved }] of data) {
      if (!sameTitle(item, saved)) continue;
      if (match) return key;
      match = id;
    }
    return match || key;
  }

  function parse(item, input, updatedAt) {
    if (!input || !valid(item) || !validStamp(updatedAt)) return null;
    const { position, duration, next } = input;
    const film = item.type === 'film';
    const season = film ? 1 : input.season;
    const episode = film ? 1 : input.episode;
    if (!positive(season) || !positive(episode) || !Number.isFinite(duration) || duration < 0 ||
        (duration === 0 && (input.completed !== true || position !== 0)) ||
        !Number.isFinite(position) || position < 0 || (!position && input.completed !== true)) return null;
    const completed = input.completed === true || position >= duration;
    const record = { season, episode, position: completed ? duration : position, duration, completed, updatedAt };
    if (!film && isPart(next) && compare(next, record) > 0) {
      record.next = { season: next.season, episode: next.episode };
    }
    return record;
  }

  // Solo le coordinate delle puntate, mai i collegamenti di riproduzione.
  // Una fonte filtrata può aggiungere puntate ma non accorcia l'indice noto.
  function ordered(rows, known = []) {
    const all = new Map(known.map(row => [keyOf(row), row]));
    if (Array.isArray(rows)) {
      for (const row of rows) {
        if (isPart(row)) all.set(keyOf(row), { season: row.season, episode: row.episode });
      }
    }
    return [...all.values()].sort(compare);
  }

  function serialize(data) {
    return [...data.values()].map(({ item, records, order, hiddenAt }) => ({
      item, records: [...records.values()], ...(order.length && { order }), ...(hiddenAt && { hiddenAt }),
    }));
  }

  function commit(data, strict = true) {
    try { localStorage.setItem(storageKey, JSON.stringify(serialize(data))); }
    catch (error) {
      // I comandi espliciti devono poter segnalare l'errore senza alterare la
      // libreria. La riproduzione può proseguire anche con il solo stato in RAM.
      if (strict) throw error;
    }
    titles = data;
  }

  function put(data, id, entry) {
    if (!entry?.records.size || id !== identity(entry.item)) data.delete(id);
    if (entry?.records.size) data.set(identity(entry.item), entry);
  }

  function entryFor(item, current) {
    const snapshot = metadata(item);
    const combined = current ? merge([snapshot, current.item])[0] : snapshot;
    if (current?.item.detailPaths) combined.detailPaths = { ...current.item.detailPaths, ...snapshot.detailPaths };
    return { ...current, item: combined, records: new Map(current?.records),
      order: current?.order || knownOrder.get(item) || [] };
  }

  function exportData() {
    return JSON.parse(JSON.stringify(serialize(titles)));
  }

  function load(data, initial) {
    if (!Array.isArray(data)) throw new TypeError('Progressi del catalogo non validi');
    const changed = new Map(titles);
    let count = 0, latestWrite = lastWrite;
    for (const source of data) {
      const restored = restoreItem(source?.item);
      if (typeof restored?.type !== 'string' || typeof restored.source !== 'string' || !valid(restored) ||
          !Array.isArray(source.records)) continue;
      const item = metadata(restored);
      const id = storedId(item, changed);
      const entry = entryFor(item, changed.get(id));
      let imported = false;
      for (const input of source.records) {
        const record = parse(item, input, input?.updatedAt);
        if (!record) continue;
        const key = keyOf(record);
        if ((entry.records.get(key)?.updatedAt || 0) >= record.updatedAt) continue;
        entry.records.set(key, record);
        latestWrite = Math.max(latestWrite, record.updatedAt);
        count++;
        imported = true;
      }
      if (!entry.records.size) continue;
      if (!imported) entry.item = changed.get(id).item;
      if (item.type === 'tv') entry.order = ordered(source.order, entry.order);
      if (validStamp(source.hiddenAt)) {
        entry.hiddenAt = Math.max(entry.hiddenAt || 0, source.hiddenAt);
        latestWrite = Math.max(latestWrite, entry.hiddenAt);
      }
      put(changed, id, entry);
    }
    if (initial) titles = changed;
    else commit(changed);
    lastWrite = latestWrite;
    return count;
  }

  try { load(JSON.parse(localStorage.getItem(storageKey)), true); } catch { /* Nessun archivio valido. */ }

  function remember(item, rows) {
    if (!valid(item) || item.type !== 'tv' || !Array.isArray(rows) || !rows.length) return;
    const id = storedId(item);
    const current = titles.get(id);
    const order = ordered(rows, current?.order || knownOrder.get(item));
    knownOrder.set(item, order);
    if (current && current.order.length !== order.length) commit(new Map(titles).set(id, { ...current, order }), false);
  }

  function save(item, input) {
    const record = parse(item, input, stamp());
    if (!record) return null;
    lastWrite = record.updatedAt;
    const id = storedId(item);
    const entry = entryFor(item, titles.get(id));
    entry.records.set(keyOf(record), record);
    const changed = new Map(titles);
    put(changed, id, entry);
    commit(changed, false);
    return { ...record, item: entry.item };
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

  // Le operazioni esplicite sono atomiche. Un annullamento ripristina solo
  // le righe toccate che non sono state modificate da una visione successiva.
  function apply(changes) {
    if (!changes.length) return null;
    const updated = new Map(titles);
    for (const { id, after } of changes) put(updated, id, after);
    commit(updated);
    let used = false;
    return () => {
      if (used) return;
      const restored = new Map(titles);
      for (const { before, after } of changes) {
        const id = storedId((after || before).item, restored);
        const current = restored.get(id);
        if (current === after) {
          put(restored, id, before);
          continue;
        }
        if (!current) continue;
        const records = new Map(current.records);
        const keys = new Set([...(before?.records.keys() || []), ...(after?.records.keys() || [])]);
        for (const key of keys) {
          const prior = before?.records.get(key);
          const written = after?.records.get(key);
          if (prior === written || records.get(key) !== written) continue;
          if (prior) records.set(key, prior);
          else records.delete(key);
        }
        const entry = { ...current, records, order: ordered(before?.order, current.order) };
        if (current.hiddenAt === after?.hiddenAt) entry.hiddenAt = before?.hiddenAt;
        put(restored, id, entry);
      }
      commit(restored);
      used = true;
    };
  }

  function hide(item) {
    const id = storedId(item);
    const before = titles.get(id);
    if (!before || !inResume(item)) return null;
    lastWrite = stamp();
    return apply([{ id, before, after: { ...before, hiddenAt: lastWrite } }]);
  }

  function clear(item, rows) {
    const id = storedId(item);
    const before = titles.get(id);
    if (!before) return null;
    if (rows === undefined) return apply([{ id, before }]);
    const records = new Map(before.records);
    for (const row of ordered(rows)) records.delete(keyOf(row));
    if (records.size === before.records.size) return null;
    return apply([{ id, before, after: records.size ? { ...before, records } : undefined }]);
  }

  function clearAll() {
    return apply([...titles].map(([id, before]) => ({ id, before })));
  }

  function mark(item, rows, completed, allRows) {
    if (!valid(item) || !Array.isArray(rows) || typeof completed !== 'boolean') return null;
    if (!completed) return clear(item, rows);
    const id = storedId(item);
    const before = titles.get(id);
    const after = entryFor(item, before);
    if (item.type === 'tv') after.order = ordered(allRows, after.order);
    const nextByPart = new Map(rows.filter(isPart).map(row => [keyOf(row), row.next]));
    const indexes = new Map(after.order.map((row, i) => [keyOf(row), i]));
    let changed = false;
    for (const row of ordered(rows)) {
      if (item.type === 'film' && keyOf(row) !== '1:1') continue;
      const key = keyOf(row);
      const old = after.records.get(key);
      if (old?.completed) continue;
      const duration = old?.duration || 0;
      const next = (indexes.has(key) && after.order[indexes.get(key) + 1]) || nextByPart.get(key) || old?.next;
      const record = parse(item, { ...row, position: duration, duration, completed, next }, stamp());
      if (!record) continue;
      after.records.set(key, record);
      lastWrite = record.updatedAt;
      changed = true;
    }
    if (!changed) return null;
    const undo = apply([{ id, before, after }]);
    if (after.order.length) knownOrder.set(item, after.order);
    return undo;
  }

  function summary(item, allRows) {
    const entry = titles.get(storedId(item));
    const order = item.type === 'film' ? [{ season: 1, episode: 1 }] :
      allRows ? ordered(allRows) : entry?.order || knownOrder.get(item);
    if (!order?.length) return null;
    const states = order.map(row => {
      const record = entry?.records.get(keyOf(row));
      return record?.completed ? 1 : record ? Math.min(0.99, record.position / record.duration) : 0;
    });
    const total = states.length;
    const done = states.filter(value => value === 1).length;
    const pct = done === total ? 100 : Math.min(99, Math.round(100 * done / total));
    return { total, done, states, pct };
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
    const order = titles.get(storedId(item)).order;
    let index = order.findIndex(row => keyOf(row) === keyOf(last));
    let target = last, record = last;
    // Riguardando una puntata si può arrivare a una già conclusa. I collegamenti
    // validati da parse avanzano sempre, anche fra stagioni.
    while (record?.completed) {
      target = index >= 0 ? order[index + 1] || record.next : record.next;
      if (index >= 0) index++;
      if (!target) return null;
      record = get(item, target.season, target.episode);
    }
    return { item, season: target.season, episode: target.episode, record, upNext: !record, latest: last };
  }

  function visible(item, hiddenAt) {
    const row = resumeFor(item);
    return row && !(hiddenAt >= row.latest.updatedAt) ? row : null;
  }

  function inResume(item) {
    return !!visible(item, titles.get(storedId(item))?.hiddenAt);
  }

  function resume(category = 'all') {
    const rows = [];
    for (const { item, hiddenAt } of titles.values()) {
      if (category !== 'all' && item.type !== category) continue;
      const row = visible(item, hiddenAt);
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

  window.anyProgress = {
    metadata, save, get, latest, hide, clear, clearAll, mark, remember, summary, history, resume, resumeFor, inResume, continueWatching,
    remove: (item, season, episode) => clear(item, [{ season, episode }]),
    exportData, importData: data => load(data, false),
  };
})();
