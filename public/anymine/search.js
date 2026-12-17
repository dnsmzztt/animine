'use strict';

/* global $, icon, renderSearchStatus */
(() => {
  const catalog = window.anyCatalog;
  const { sources, identity, search } = window.anyCatalogItems;
  const busy = session => session?.feeds.some(feed => feed.pending) || false;
  let live;
  let full;

  const names = feeds => feeds.map(feed => sources[feed.id]).join(' e ');

  function controls(session) {
    const pending = session.feeds.filter(feed => feed.pending);
    const failed = session.feeds.filter(feed => feed.failed);
    const more = session.feeds.filter(feed => feed.page && !feed.failed);
    const bar = document.createElement('div');
    bar.className = 'am-search-tools';

    function message(text, error = false) {
      const line = document.createElement('span');
      line.setAttribute('role', 'status');
      if (error) line.className = 'am-search-error';
      line.textContent = text;
      bar.append(line);
    }
    function button(action, feeds) {
      const el = document.createElement('button');
      el.type = 'button';
      el.dataset.amSearch = action;
      if (action === 'retry') el.innerHTML = icon('refresh');
      el.append(action === 'retry' ? 'Riprova' : 'Carica altri film e serie TV');
      if (pending.length) el.setAttribute('aria-disabled', 'true');
      el.onclick = () => {
        if (busy(session)) return;
        const cards = session.root.querySelectorAll('[data-am-key]');
        session.action = { name: action, prior: new Set([...cards].map(card => card.dataset.amKey)) };
        load(session, feeds);
        if (!session.compact) renderSearchStatus();
      };
      bar.append(el);
    }

    if (pending.length) message('Ricerca su ' + names(pending) + '…');
    if (failed.length) {
      message(names(failed) + (failed.length === 1 ? ' non disponibile.' : ' non disponibili.'), true);
      if (!pending.length) button('retry', failed);
    }
    if (pending.length && session.action) button(session.action.name, pending);
    if (!pending.length && !session.compact && more.length) button('more', more);
    return bar;
  }

  function suggest(session, items, bar) {
    const { root, box } = session;
    root.toggleAttribute('data-am-pending', busy(session));
    if (items.length || bar.childElementCount) box.querySelector('[data-anime-empty]')?.remove();
    if (items.length) {
      const label = document.createElement('div');
      label.className = 'am-search-label';
      label.textContent = session.source ? sources[session.source] : 'Film e serie TV';
      root.append(label, ...items.slice(0, 5).map(item => catalog.card(item, true, false, session.source)));
    }
    if (bar.childElementCount) root.append(bar);
    // L'altra ricerca può essere già terminata mentre una fonte era ancora in attesa.
    if (!root.childElementCount && !box.querySelector('button, .muted')) {
      const empty = document.createElement('div');
      empty.className = 'am-search-empty';
      empty.setAttribute('role', 'status');
      empty.textContent = 'Nessun risultato';
      root.append(empty);
    }
  }

  function draw(session) {
    const { root, compact } = session;
    if (session.controller.signal.aborted) return;
    if (compact && (!session.box.contains(root) || !$('#search-dialog').open || $('#gq').value.trim() !== session.q)) return;
    const active = root.contains(document.activeElement) ? document.activeElement.dataset : null;
    const items = search([...session.feeds.flatMap(feed => feed.items), ...session.local], session.q);
    const bar = controls(session);
    root.replaceChildren();
    if (compact) suggest(session, items, bar);
    else {
      session.count = items.length;
      if (items.length) root.append(catalog.shelf(sources[session.source] || 'Film e serie TV', items, false, session.source));
      if (bar.childElementCount) root.append(bar);
      if (items.length) {
        const heading = document.createElement('h2');
        heading.className = 'am-search-anime';
        heading.textContent = 'Anime';
        root.append(heading);
      }
    }
    const cards = root.querySelectorAll(compact ? '.gq-item' : '.am-catalog-card');
    cards.forEach((card, index) => { card.dataset.amKey = identity(items[index]); });
    if (active) {
      const next = active.amSearch && session.action && !busy(session) &&
        [...cards].find(card => !session.action.prior.has(card.dataset.amKey));
      const target = active.amKey ? [...cards].find(card => card.dataset.amKey === active.amKey) :
        root.querySelector('[data-am-search="' + active.amSearch + '"]');
      (next || target || (compact ? $('#gq') : $('#search-heading'))).focus({ preventScroll: !next });
    }
    if (!busy(session)) session.action = null;
  }

  // Pagine indipendenti. Se una fonte fallisce, Riprova richiede soltanto la sua pagina mancante.
  function load(session, feeds) {
    const { signal } = session.controller;
    if (signal.aborted) return;
    for (const feed of feeds) {
      feed.pending = true;
      feed.failed = false;
    }
    draw(session);
    for (const feed of feeds) {
      const options = { q: session.q, type: 'all', section: 'latest', page: feed.page, sources: [feed.id], signal };
      catalog.browse(options).then(({ items, more, failed }) => {
        if (signal.aborted) return;
        if (failed.includes(feed.id)) feed.failed = true;
        else {
          feed.items.push(...items);
          feed.page = more.includes(feed.id) ? feed.page + 1 : null;
        }
      }, () => { feed.failed = true; }).finally(() => {
        if (signal.aborted) return;
        feed.pending = false;
        draw(session);
        if (!session.compact) renderSearchStatus();
      });
    }
  }

  function sessionFor(q, root, box, source) {
    const feeds = (source ? [source] : window.anyCatalog.providerOrder()).map(id => ({ id, page: 1, items: [] }));
    return { q, root, box, source, compact: !!box, feeds, count: 0, local: catalog.search(q, source), controller: new AbortController() };
  }

  function cancelLive() {
    live?.controller.abort();
    live = null;
  }

  function suggestions(q, box) {
    cancelLive();
    const root = document.createElement('div');
    root.className = 'am-search-live';
    box.querySelector('.am-search-live')?.remove();
    box.prepend(root);
    live = sessionFor(q, root, box, window.anyDiscover.sourceFilter());
    load(live, live.feeds);
  }

  function results(q, source) {
    cancelLive();
    full?.controller.abort();
    full = sessionFor(q, $('#am-results'), null, source);
    load(full, full.feeds);
  }

  $('#gq').addEventListener('input', cancelLive);
  $('#search-dialog').addEventListener('close', cancelLive);
  document.addEventListener('anymine:catalog', () => {
    for (const session of [live, full]) {
      if (!session) continue;
      session.local = catalog.search(session.q, session.source);
      draw(session);
    }
    if (full) renderSearchStatus();
  });
  window.anySearch = {
    suggestions, results, resultCount: () => full?.count || 0, searching: () => busy(full),
    searchIncomplete: () => full?.feeds.some(feed => feed.failed) || false,
  };
})();
