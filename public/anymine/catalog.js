'use strict';

/* global $, api, esc, icon, state, renderWatchlist, renderHistory, favoriteLabel, showView, scrollContainer, liveSearch, toast */
(() => {
  const { sources, labels, valid, identity, lookupTitle, sameTitle, merge, combine } = window.anyCatalogItems;
  const catalog = new Map();
  const storageKey = 'anymine:preview:catalog-favorites:v1';
  const favoriteItems = new WeakMap();
  const description = item => [labels[item.type], item.year, item.runtime].filter(Boolean).join(' · ');
  const preferred = () => window.anyDomains?.preferredSource() || 'eurostreaming';
  const providerOrder = (type, list = Object.keys(sources)) => {
    const first = preferred();
    return type === 'film' ? ['altadefinizione'] :
      [...list].sort((a, b) => Number(b === first) - Number(a === first));
  };

  function sourceBadges(item, filter, compact = false) {
    const names = { ...sources, unity: 'AnimeUnity', saturn: 'AnimeSaturn' };
    const ids = [...new Set(item.sources?.length ? item.sources : [item.source])]
      .filter(id => Object.hasOwn(names, id) && (!filter || id === filter));
    const visible = item.type === 'tv' ? providerOrder('tv', ids) : ids;
    return (compact ? visible.slice(0, 1) : visible).map(id =>
      '<span class="badge ' + id + '">' + names[id] + '</span>').join('');
  }

  function overlay(item, filter) {
    const badges = sourceBadges(item, filter, true);
    return badges ? '<span class="ep-overlay am-provider-overlay"><span class="card-badges">' +
      badges + '</span></span>' : '';
  }

  let saved = [];
  try {
    saved = merge(JSON.parse(localStorage.getItem(storageKey) || '[]').filter(valid).map(item =>
      item.type === 'film' && item.source === 'eurostreaming' ? { ...item, sources: ['altadefinizione'] } : item));
  } catch { /* Nessun preferito salvato in questo profilo. */ }

  function entries(type, source) {
    const order = type === 'tv' ? providerOrder(type) : Object.keys(sources);
    const groups = (source ? [source] : order).map(id => catalog.get(id) || []);
    return combine(groups, type);
  }

  async function browse({ q = '', type = 'all', page = 1, section = 'latest', sources: requested, signal } = {}) {
    const providers = (requested || providerOrder(type)).filter(source => {
      if (!Object.hasOwn(sources, source)) return false;
      if (type === 'film') return source === 'altadefinizione';
      if (q) return true;
      if (section === 'cinema') return source === 'altadefinizione';
      if (section === 'novita') return source === 'eurostreaming';
      return true;
    });
    const batches = await Promise.all(providers.map(async source => {
      try {
        const params = new URLSearchParams({ source, q, page, type, section });
        const timeout = AbortSignal.timeout(18000);
        const data = await api('/api/preview-browse?' + params, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
        if (data.ok && data.source === source && Array.isArray(data.items)) {
          const items = data.items.map(item => ({ ...item, source })).filter(item => valid(item) && (type === 'all' || type === item.type));
          return { source, items, more: !!data.hasMore };
        }
      } catch (error) {
        if (signal?.aborted) throw error;
      }
      return { source, items: [], failed: true };
    }));
    return {
      items: combine(batches.map(batch => batch.items)),
      more: batches.filter(batch => batch.more).map(batch => batch.source),
      failed: batches.filter(batch => batch.failed).map(batch => batch.source),
    };
  }

  function favorites() {
    const current = new Map(entries().map(item => [identity(item), item]));
    return saved.map(item => {
      const match = current.get(identity(item)) || [...current.values()].find(other => sameTitle(item, other));
      return match ? merge([match, item])[0] : item;
    });
  }

  function exportData() {
    return saved.map(item => window.anyProgress.metadata(item));
  }

  function importData(items) {
    if (!Array.isArray(items)) throw new TypeError('Preferiti non validi');
    const incoming = items.filter(valid).map(item => window.anyProgress.metadata(item));
    const next = merge([...saved, ...incoming]);
    const added = next.filter(item => !isSaved(item)).length;
    localStorage.setItem(storageKey, JSON.stringify(next));
    saved = next;
    refreshFavorites();
    return added;
  }

  function search(query, source) {
    const favorites = source ? saved.filter(item => item.source === source || item.sources?.includes(source)) : saved;
    return window.anyCatalogItems.search([...entries(undefined, source), ...favorites], query);
  }

  // Solo metadati e locandine. Nessuna pagina dei fornitori viene aperta nel renderer.
  function cover(item, wide = false) {
    const art = document.createElement('span');
    art.className = 'am-cover';
    art.setAttribute('aria-hidden', 'true');
    art.innerHTML = icon(item.type === 'tv' ? 'list' : 'movie') + '<b>' + esc(item.title) + '</b>';
    const urls = [...new Set(wide ? [item.backdrop, item.poster] : [item.poster, item.backdrop])]
      .filter(url => /^https:\/\//i.test(url));
    if (urls.length) {
      const image = new Image();
      image.referrerPolicy = 'no-referrer';
      image.alt = '';
      image.loading = 'lazy';
      image.onload = () => art.classList.add('has-image');
      image.onerror = () => { if (urls.length) image.src = urls.shift(); else image.remove(); };
      image.src = urls.shift();
      art.append(image);
    }
    return art;
  }

  function card(item, suggestion = false, wide = false, sourceFilter) {
    const button = document.createElement('button');
    button.className = suggestion ? 'gq-item' : 'am-catalog-card';
    button.innerHTML = suggestion
      ? `<div class="gq-meta">${sourceBadges(item, sourceFilter, true)}<div class="gq-title">${esc(lookupTitle(item))}</div><div class="gq-sub">${esc(description(item))}</div></div>`
      : `<strong>${esc(lookupTitle(item))}</strong><small>${esc(description(item))}</small>`;
    button.title = item.title;
    const art = cover(item, wide);
    if (item.rating && !suggestion) {
      const badge = document.createElement('span');
      badge.className = 'am-rating';
      badge.innerHTML = icon('star-filled') + esc(String(item.rating).replace('.', ','));
      art.append(badge);
    }
    if (!suggestion) art.insertAdjacentHTML('beforeend', overlay(item, sourceFilter));
    button.prepend(art);
    button.dataset.amKey = identity(item);
    button.onclick = () => open(item, undefined, button, sourceFilter);
    if (suggestion) return button;
    const wrapper = document.createElement('div');
    wrapper.className = 'am-poster-item';
    const favorite = document.createElement('button');
    favorite.type = 'button';
    favorite.className = 'am-heart';
    favorite.dataset.catalogFavorite = identity(item);
    favoriteItems.set(favorite, item);
    favorite.setAttribute('aria-label', 'Preferiti · ' + item.title);
    reflectFavorite(favorite, isSaved(item));
    favorite.onclick = () => {
      const index = state.view === 'watchlist' ? [...wrapper.parentElement.children].indexOf(wrapper) : -1;
      toggle(item);
      if (index >= 0) {
        const cards = document.querySelectorAll('#am-favorites .am-catalog-card');
        (cards[Math.min(index, cards.length - 1)] || $('[data-view="watchlist"]')).focus({ preventScroll: true });
      }
    };
    wrapper.append(button, favorite);
    if (state.view === 'watchlist') {
      const fresh = window.anyEpisodeNews?.fresh(item);
      if (fresh) {
        const badge = document.createElement('span');
        badge.className = 'new-episode';
        badge.title = 'Nuovo episodio';
        badge.innerHTML = icon('sparkles');
        badge.append('S' + fresh.season + ' E' + fresh.episode);
        art.querySelector('.am-rating')?.remove();
        art.append(badge);
      }
    }
    return wrapper;
  }

  function shelf(title, items, limited = false, sourceFilter) {
    const section = document.createElement('section');
    section.className = 'am-shelf am-catalog';
    section.innerHTML = `<div class="am-heading"><h2>${esc(title)}</h2></div><div class="am-posters"></div>`;
    const list = section.lastElementChild;
    const visible = limited ? items.slice(0, 6) : items;
    list.append(...visible.map(item => card(item, false, false, sourceFilter)));
    if (visible.length < items.length) {
      const button = document.createElement('button');
      button.innerHTML = 'Vedi tutti ' + icon('chevron-right');
      button.onclick = () => {
        list.append(...items.slice(visible.length).map(item => card(item, false, false, sourceFilter)));
        button.remove();
        list.children[visible.length].querySelector('.am-catalog-card').focus({ preventScroll: true });
        list.children[visible.length].scrollIntoView({ block: 'nearest' });
      };
      section.firstElementChild.append(button);
    }
    return section;
  }

  let view, backButton, detail;
  let returning = false;

  function setupPage() {
    view = document.createElement('section');
    view.id = 'view-catalog';
    view.className = 'view hidden';
    view.setAttribute('aria-labelledby', 'am-card-name');
    view.innerHTML = `<button class="action-btn back-btn" id="am-card-back">${icon('arrow-left')}Indietro</button>`;
    $('#view-detail').after(view);
    backButton = $('#am-card-back');
    backButton.onclick = back;
  }

  const isSaved = item => saved.some(s => sameTitle(s, item));

  function reflectFavorite(button, active) {
    button.setAttribute('aria-pressed', String(active));
    button.title = active ? 'Rimuovi dai preferiti' : 'Aggiungi ai preferiti';
    button.innerHTML = icon(active ? 'heart-filled' : 'heart');
  }

  function refreshFavorites() {
    for (const button of document.querySelectorAll('[data-catalog-favorite]')) {
      reflectFavorite(button, isSaved(favoriteItems.get(button)));
    }
    document.dispatchEvent(new CustomEvent('anymine:favorites-changed'));
    if (state.view === 'watchlist') renderWatchlist();
  }

  function toggle(item) {
    const next = isSaved(item) ? saved.filter(s => !sameTitle(s, item)) : [item, ...saved];
    try { localStorage.setItem(storageKey, JSON.stringify(next)); }
    catch { toast('Salvataggio non riuscito'); return isSaved(item); }
    saved = next;
    refreshFavorites();
    return isSaved(item);
  }

  function genresOf(value) {
    const raw = value.genres || value.genre || '';
    return (Array.isArray(raw) ? raw : String(raw).split(/[,·|/]/))
      .map(g => String(g).trim()).filter(Boolean);
  }

  function relatedTitles(item, genres, filter) {
    const normalize = value => value.toLocaleLowerCase('it');
    const wanted = new Set(genres.map(normalize));
    if (!wanted.size) return [];
    return entries(item.type, filter)
      .filter(other => normalize(lookupTitle(other)) !== normalize(lookupTitle(item)))
      .map(other => ({ other, shared: genresOf(other).filter(g => wanted.has(normalize(g))).length }))
      .filter(match => match.shared > 0)
      .sort((a, b) => b.shared - a.shared)
      .slice(0, 12).map(match => match.other);
  }

  function information(root, item, metadata) {
    const meta = metadata || {};
    const poster = [meta.poster, item.poster, item.backdrop].find(url => /^https:\/\//i.test(url));
    const banner = [meta.backdrop, meta.banner, item.backdrop, poster].find(url => /^https:\/\//i.test(url));
    const facts = [meta.year || item.year, labels[item.type].toUpperCase(), meta.runtime || item.runtime,
      meta.status].filter(Boolean).map(value => esc(String(value)));
    const rating = meta.rating || item.rating;
    if (rating) facts.push(`<span class="score-fact">${icon('star-filled')}${esc(String(rating).replace('.', ','))}</span>`);
    const heading = root.querySelector('.series-heading');
    const art = root.querySelector('.series-backdrop');
    if (banner) art.style.backgroundImage = 'url(' + JSON.stringify(banner) + ')';
    heading.innerHTML = `
      ${poster ? `<img class="series-cover" referrerpolicy="no-referrer" src="${esc(poster)}" alt="">` : ''}
      <div class="series-heading-text">
        <span class="series-source">${sourceBadges(item, detail.sourceFilter)}</span>
        <h1 id="am-card-name">${esc(lookupTitle(item))}</h1>
        <p class="series-facts">${facts.join(' · ')}</p>
      </div>`;
    const image = heading.querySelector('img');
    if (image) image.onerror = () => image.remove();
    const plot = [meta.description, meta.plot, item.description]
      .map(value => typeof value === 'string' ? value.trim() : '')
      .find(value => value && !/^[\p{L}\s]+:\s*$/u.test(value)) || '';
    const original = String(meta.originalTitle || item.originalTitle || '');
    const credits = [
      ['Titolo originale', original && original.toLocaleLowerCase('it') !== lookupTitle(item).toLocaleLowerCase('it') ? original : ''],
      ['Regia', meta.directors || item.directors],
      ['Ideazione', meta.creators || item.creators],
      ['Paese', meta.country || item.country],
      ['Cast', meta.cast || item.cast],
    ].map(([label, names]) => {
      const value = Array.isArray(names) ? names.slice(0, 8).join(', ') : names;
      if (!value) return '';
      return '<div' + (label === 'Cast' ? ' class="am-cast"' : '') + '><dt>' + label +
        '</dt><dd>' + esc(value) + '</dd></div>';
    }).join('');
    const present = genresOf(meta);
    const genres = present.length ? present : genresOf(item);
    const matches = relatedTitles(item, genres, detail.sourceFilter);
    const related = root.querySelector('#am-related');
    related.replaceChildren();
    related.hidden = !matches.length;
    if (matches.length) related.append(shelf('Titoli simili', matches, true, detail.sourceFilter));
    const about = root.querySelector('.series-about');
    const expanded = about.querySelector('[aria-expanded="true"]');
    about.hidden = !plot && !genres.length && !credits;
    about.innerHTML = `
      ${plot ? '<h2>Trama</h2><p id="am-card-plot"></p>' : '<h2>Informazioni</h2>'}
      ${plot.length > 300 ? '<button id="am-plot-more" class="action-btn" aria-controls="am-card-plot"></button>' : ''}
      ${credits ? '<dl class="am-credits">' + credits + '</dl>' : ''}
      ${genres.length ? `<div class="series-genres">${genres.slice(0, 6).map(g => `<span>${esc(g)}</span>`).join('')}</div>` : ''}`;
    const text = about.querySelector('#am-card-plot');
    const more = about.querySelector('#am-plot-more');
    if (more) {
      function expand(open) {
        more.setAttribute('aria-expanded', open);
        more.textContent = open ? 'Leggi meno' : 'Leggi tutto';
        text.textContent = open ? plot : plot.slice(0, 300).trimEnd() + '…';
      }
      more.onclick = () => expand(more.getAttribute('aria-expanded') === 'false');
      expand(!!expanded);
    } else if (text) text.textContent = plot;
  }

  function remember(trigger) {
    const search = $('#search-dialog');
    const list = trigger.closest('.am-posters');
    const container = list || trigger.parentElement;
    const child = trigger.closest('.am-poster-item') || trigger;
    const previous = state.view === 'catalog' ? detail : null;
    const from = {
      view: state.view, trigger, previous, key: trigger.dataset.amKey,
      index: container ? [...container.children].indexOf(child) : -1,
      list, left: list?.scrollLeft || 0, top: scrollContainer().scrollTop,
    };
    if (search.open) {
      from.query = $('#gq').value;
      from.resultsTop = $('#gq-results').scrollTop;
      search.close();
    }
    return from;
  }

  function dispose() {
    const root = view.querySelector('#am-card-content');
    root?.dispatchEvent(new Event('close'));
    root?.remove();
  }

  function render(page) {
    if (!view) setupPage();
    dispose();
    detail = page;
    const { item, requested } = page;
    const root = document.createElement('div');
    root.id = 'am-card-content';
    root.innerHTML = `
      <div id="am-detail-hero">
        <div class="series-hero">
          <div class="series-backdrop" aria-hidden="true"></div>
          <div class="series-heading"></div>
          <div class="series-actions">
            <div id="am-watch"></div>
            <button class="btn ghost" id="am-card-favorite"></button>
            <button class="btn ghost" id="am-card-local" hidden>${icon('folder')}Apri file</button>
          </div>
        </div>
        <div class="series-about" hidden></div>
      </div>
      <div id="am-episode-picker"></div>
      <div id="am-related" hidden></div>`;
    view.append(root);
    information(root, item);
    const favorite = $('#am-card-favorite');
    function update() {
      const active = isSaved(item);
      favorite.setAttribute('aria-pressed', active);
      favorite.title = active ? 'Rimuovi dai preferiti' : 'Aggiungi ai preferiti';
      favorite.innerHTML = favoriteLabel(active);
    }
    update();
    favorite.onclick = () => {
      toggle(item);
      update();
    };
    showView('catalog');
    backButton.focus({ preventScroll: true });
    window.anyOnline.prepare(root, item, requested, metadata => {
      if (!root.isConnected || !metadata) return;
      // Salva nei progressi anche i dati della scheda, senza cambiare la chiave
      // (titolo e anno) con cui è stata aperta o conservare percorsi del player.
      for (const key of ['description', 'runtime', 'rating', 'poster', 'backdrop', 'genres',
        'originalTitle', 'country', 'directors', 'creators', 'cast']) {
        if (metadata[key]) item[key] = metadata[key];
      }
      information(root, item, metadata);
    }, page.sourceFilter);
  }

  function open(item, requested, trigger = document.activeElement, sourceFilter) {
    render({ item: { ...item }, requested, sourceFilter, from: remember(trigger) });
  }

  function back() {
    if (state.view !== 'catalog' || !detail) return false;
    const { from } = detail;
    dispose();
    detail = null;
    if (from.previous) render(from.previous);
    else {
      returning = true;
      try { showView(from.view); } finally { returning = false; }
      if (from.view === 'watchlist') renderWatchlist();
      if (from.view === 'history') renderHistory();
    }
    const parent = $('#view-' + from.view);
    let target = from.trigger;
    if (!target.isConnected || target === document.body || !target.getClientRects().length) {
      target = from.key && [...parent.querySelectorAll('[data-am-key]')].find(card => card.dataset.amKey === from.key);
      target ||= from.list?.children[Math.min(from.index, from.list.children.length - 1)]?.querySelector('.am-catalog-card');
      target ||= from.trigger.dataset.spot && parent.querySelector('[data-spot="open"]');
      target ||= parent.querySelector('.back-btn, [tabindex="-1"], button:not([hidden])') || $('.nav-item.active');
    }
    if (from.list) from.list.scrollLeft = from.left;
    scrollContainer().scrollTop = from.top;
    if (from.query) {
      const search = $('#search-dialog');
      const input = $('#gq');
      const box = $('#gq-results');
      const refresh = input.value !== from.query || !box.contains(from.trigger) || box.querySelector('[data-am-pending]');
      input.value = from.query;
      search.showModal();
      if (refresh) {
        input.focus();
        liveSearch(from.query.trim());
      } else {
        box.scrollTop = from.resultsTop;
        from.trigger.focus({ preventScroll: true });
      }
    } else target?.focus({ preventScroll: true });
    return true;
  }

  let revision = 0, retryTimer;
  async function refresh(allowRetry = true) {
    clearTimeout(retryTimer);
    const id = ++revision;
    const results = await Promise.all(Object.keys(sources).map(async source => {
      try {
        const data = await api('/api/preview-catalog?source=' + source, { signal: AbortSignal.timeout(16000) });
        if (data.ok && data.source === source && Array.isArray(data.items)) {
          return [source, data.items.map(item => ({ ...item, source,
            ...(source === 'eurostreaming' ? { sections: ['Novità serie TV'] } : {}) })).filter(valid)];
        }
      } catch { /* Resta disponibile la libreria locale. */ }
      return [source, []];
    }));
    if (id !== revision) return;
    for (const [source, items] of results) catalog.set(source, items);
    document.dispatchEvent(new CustomEvent('anymine:catalog'));
    // Un solo nuovo tentativo dopo la scadenza dello stato di errore di rete.
    // Nessuna ripetizione per rifiuti HTTP o per pagine non riconosciute.
    if (allowRetry && results.some(([, items]) => !items.length)) {
      const state = await api('/api/domains').catch(() => null);
      if (id !== revision) return;
      const interrupted = results.some(([source, items]) => !items.length &&
        state?.[source]?.pool?.some(row => ['Connessione non riuscita', 'Tempo di attesa scaduto',
          'Dominio non raggiungibile'].includes(row.reason)));
      if (interrupted) retryTimer = setTimeout(() => refresh(false), 65000);
    }
    // Arricchisci la vetrina con le liste dell'archivio anche quando i film
    // in prima pagina sono pochi. Il caricamento iniziale resta indipendente.
    const alta = 'altadefinizione';
    const extra = await Promise.all([['film', 'cinema', 'Al cinema'], ['film', 'views', 'Film più popolari'],
      ['tv', 'views', 'Serie più popolari']].map(async ([type, section, label]) => {
      const { items } = await browse({ type, section, sources: [alta] });
      return items.map(item => ({ ...item, sections: [label] }));
    }));
    if (id !== revision || !extra.some(items => items.length)) return;
    catalog.set(alta, [...catalog.get(alta), ...extra.flat()]);
    document.dispatchEvent(new CustomEvent('anymine:catalog'));
  }

  window.anyCatalog = { sourceBadges, overlay, providerOrder, refresh, entries, browse, search, card, shelf, favorites, exportData, importData, isSaved, toggle, open,
    back, currentType: () => detail?.item.type, returning: () => returning, loaded: () => catalog.size > 0 };
})();
