'use strict';

/* global state, updateFavoritesDot, notifyNewEpisodes */
(() => {
  const { identity } = window.anyCatalogItems;
  const catalog = window.anyCatalog;
  const progress = window.anyProgress;
  const key = 'anymine:catalog-episodes:v1';
  const latest = new Map();
  function enabledForTV() {
    const ids = window.anyDomains?.enabledSources?.('tv');
    if (ids === undefined) return null;
    return Array.isArray(ids) ? ids.filter(id => id === 'eurostreaming' || id === 'streamingcommunity') : [];
  }
  const valid = ep => Number.isSafeInteger(ep?.season) && ep.season > 0 &&
    Number.isSafeInteger(ep.episode) && ep.episode > 0;
  try {
    for (const [id, entry] of JSON.parse(localStorage.getItem(key) || '[]')) {
      if (typeof id === 'string' && valid(entry)) latest.set(id, entry);
    }
  } catch { /* Il primo controllo ristabilisce lo stato senza notificare le vecchie puntate. */ }

  function store() {
    try { localStorage.setItem(key, JSON.stringify([...latest])); } catch { /* Resta valido in memoria. */ }
    updateFavoritesDot();
  }
  function fresh(item) {
    if (enabledForTV()?.length === 0) return null;
    const row = latest.get(identity(item));
    return row?.fresh && !progress.get(item, row.season, row.episode) ? row : null;
  }
  function pending() {
    return catalog.favorites().some(item => {
      const row = fresh(item);
      return row && !row.ack;
    });
  }
  function acknowledge() {
    for (const row of latest.values()) row.ack = true;
    store();
  }

  let checking = false, revision = 0, pendingCheck;
  function requestCheck() {
    clearTimeout(pendingCheck);
    pendingCheck = setTimeout(check, 1200);
  }
  async function check() {
    if (checking || !window.anyViewer?.latest || navigator.onLine === false) return;
    const enabled = enabledForTV(), current = revision;
    if (enabled?.length === 0) return;
    checking = true;
    const notices = [];
    try {
      // Una scheda per volta. Una risposta vuota o di una fonte in ritardo
      // non cancella il riferimento all’ultima uscita già verificata.
      for (const item of catalog.favorites()) {
        if (current !== revision || state.player) break;
        if (item.type !== 'tv') continue;
        const id = identity(item);
        let row;
        try {
          const request = progress.metadata(item);
          if (enabled) {
            request.enabledSources = enabled;
            request.sources = enabled;
            request.source = enabled[0];
            request.detailPaths = Object.fromEntries(Object.entries(request.detailPaths || {})
              .filter(([id]) => enabled.includes(id)));
            request.detailPath = request.detailPaths[request.source];
          }
          row = await window.anyViewer.latest(request);
        }
        catch { continue; }
        if (current !== revision || enabled?.join() !== enabledForTV()?.join()) break;
        if (!valid(row) || !catalog.isSaved(item)) continue;
        const old = latest.get(id);
        if (old && (old.season > row.season ||
            (old.season === row.season && old.episode >= row.episode))) continue;
        const isNew = !!old && !progress.get(item, row.season, row.episode);
        latest.set(id, { season: row.season, episode: row.episode, fresh: isNew,
          ack: !isNew || state.view === 'watchlist' });
        if (isNew) notices.push({ title: item.title, ep: 'S' + row.season + ' E' + row.episode });
      }
    } finally {
      checking = false;
      if (current !== revision) requestCheck();
    }
    if (current !== revision) return;
    store();
    if (notices.length) {
      if (state.view === 'watchlist') window.anyMine.favorites();
      notifyNewEpisodes(notices);
    }
  }
  function reconcile() {
    const ids = new Set(catalog.favorites().map(identity));
    for (const id of latest.keys()) if (!ids.has(id)) latest.delete(id);
    for (const item of catalog.favorites()) {
      const row = latest.get(identity(item));
      if (row?.fresh && progress.get(item, row.season, row.episode)) row.fresh = false;
    }
    store();
  }

  function start() {
    reconcile();
    void check();
    let choice = enabledForTV()?.join();
    document.addEventListener('anymine:playback-preference', () => {
      const next = enabledForTV()?.join();
      if (choice === next) return;
      choice = next;
      revision++;
      updateFavoritesDot();
      requestCheck();
    });
    document.addEventListener('anymine:favorites-changed', () => {
      reconcile();
      requestCheck();
    });
    document.addEventListener('anymine:online-closed', reconcile);
    document.addEventListener('anymine:progress-changed', reconcile);
    setInterval(check, 30 * 60_000);
  }

  window.anyEpisodeNews = { fresh, pending, acknowledge, start };
})();
