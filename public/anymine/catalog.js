'use strict';

/* global $, api, esc, icon, state, renderWatchlist, renderHistory, favoriteLabel, reflectFavorite, showView, scrollContainer, liveSearch, toast */
(() => {
  const { sources, labels, valid, restoreItem, identity, lookupTitle, sameTitle, merge, combine } = window.anyCatalogItems;
  const catalog = new Map();
  const showcases = new Map();
  const community = 'streamingcommunity';
  const storageKey = 'anymine:preview:catalog-favorites:v1';
  const favoriteItems = new WeakMap();
  const description = item => [labels[item.type], item.year, item.runtime].filter(Boolean).join(' · ');
  let selectionRevision = 0;
  function providerOrder(type = 'all', list = Object.keys(sources)) {
    const active = window.anyDomains?.enabledSources?.(type);
    if (active) return active.filter(id => list.includes(id));
    // Anche le anteprime prive del pannello Fonti rispettano le capacità del catalogo.
    return list.includes(community) ? [community] : [];
  }

  function queryType(type, source) {
    if (type !== 'all') return type;
    const types = ['film', 'tv'].filter(kind => providerOrder(kind).includes(source));
    return types.length === 1 ? types[0] : 'all';
  }

  // Solo le immagini di StreamingCommunity seguono il dominio verificato.
  // Non riscrivere gli URL nei preferiti, nei progressi o nei backup.
  let imageOrigin = '';
  const artwork = /^https:\/\/cdn\.streamingcommunityz?\.[a-z]{2,24}(\/images\/[\w-]{1,128}\.(?:webp|jpe?g|png|avif))$/i;
  const imageUrl = url => imageOrigin && typeof url === 'string' ? url.replace(artwork, imageOrigin + '$1') : url;

  function missingImage(image, placeholder) {
    const url = image.getAttribute('src');
    if (artwork.test(url)) placeholder.dataset.amPoster = url;
  }

  function updateImages(origin) {
    const host = typeof origin === 'string' && /^https:\/\/(?:www\.)?(streamingcommunityz?\.[a-z]{2,24})$/.exec(origin)?.[1];
    if (!host || imageOrigin === 'https://cdn.' + host) return;
    imageOrigin = 'https://cdn.' + host;
    // Le schede già montate possono precedere il primo controllo del dominio,
    // oppure restare a schermo durante un cambio automatico nella ricerca.
    for (const image of document.querySelectorAll('img[src^="https://cdn.streamingcommunity"]')) {
      if (image.complete && image.naturalWidth) continue;
      const url = image.getAttribute('src');
      const next = imageUrl(url);
      if (next !== url) {
        image.hidden = false;
        image.src = next;
      }
    }
    for (const placeholder of document.querySelectorAll('[data-am-poster]')) {
      const url = placeholder.dataset.amPoster;
      const next = imageUrl(url);
      if (next === url) continue;
      const image = new Image();
      image.className = 'poster';
      image.alt = '';
      image.referrerPolicy = 'no-referrer';
      image.loading = 'lazy';
      image.src = next;
      placeholder.replaceWith(image);
    }
    const art = document.querySelector('#am-detail-hero .series-backdrop');
    if (art?.dataset.amBackdrop) art.style.backgroundImage = 'url(' + JSON.stringify(imageUrl(art.dataset.amBackdrop)) + ')';
  }

  // Anche l’avvio di un video può cambiare dominio senza una nuova ricerca.
  window.anyViewer?.onCatalogOrigin?.(updateImages);

  function sourceBadges(item, filter, compact = false) {
    const names = { ...sources, unity: 'AnimeUnity', saturn: 'AnimeSaturn' };
    const ids = [...new Set(item.sources?.length ? item.sources : [item.source])]
      .filter(id => Object.hasOwn(names, id) && (!filter || id === filter));
    const visible = Object.hasOwn(labels, item.type) ? providerOrder(item.type, ids) : ids;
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
    saved = merge(JSON.parse(localStorage.getItem(storageKey) || '[]').map(restoreItem).filter(valid).map(item =>
      item.type === 'film' && item.source === 'eurostreaming' ? { ...item, sources: ['streamingcommunity'] } : item));
  } catch { /* Nessun preferito salvato in questo profilo. */ }

  function entries(type = 'all', source) {
    const order = providerOrder(type, source ? [source] : undefined);
    const groups = order.map(id => {
      const kind = queryType(type, id);
      const rows = (id === community && showcases.get(kind)) || catalog.get(id) || [];
      return kind === 'all' ? rows : rows.filter(item => item.type === kind);
    });
    return combine(groups);
  }

  async function browse({ q = '', type = 'all', page = 1, section = 'latest', sources: requested, signal } = {}) {
    if (!q && section === 'novita' && type === 'all') type = 'tv';
    const providers = providerOrder(type, requested).filter(source => {
      if (q) return true;
      if (section === 'cinema') return type !== 'tv' && source === community && providerOrder('film').includes(source);
      if (section === 'featured') return source === community;
      if (section === 'novita') return type === 'tv';
      return true;
    });
    const generation = revision;
    const selection = selectionRevision;
    const batches = await Promise.all(providers.map(async source => {
      try {
        const kind = !q && section === 'cinema' ? 'film' : queryType(type, source);
        const params = new URLSearchParams({ source, q, page, type: kind, section });
        const timeout = AbortSignal.timeout(18000);
        const data = await api('/api/preview-browse?' + params, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
        if (data.ok && data.source === source && Array.isArray(data.items)) {
          if (source === community && generation === revision && !signal?.aborted) updateImages(data.origin);
          const items = data.items.map(item => ({ ...item, source })).filter(item => valid(item) && (kind === 'all' || kind === item.type));
          return { source, items, more: !!data.hasMore };
        }
      } catch (error) {
        if (signal?.aborted && selection === selectionRevision) throw error;
      }
      return { source, items: [], failed: true };
    }));
    if (selection !== selectionRevision) return { items: [], more: [], failed: [] };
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
    const incoming = items.map(restoreItem).filter(valid).map(item => window.anyProgress.metadata(item));
    const next = merge([...saved, ...incoming]);
    const added = next.filter(item => !isSaved(item)).length;
    localStorage.setItem(storageKey, JSON.stringify(next));
    saved = next;
    refreshFavorites();
    return added;
  }

  function search(query, source) {
    // Cercare per nome della fonte deve rispettare anche le scelte sui vecchi
    // preferiti misti. La libreria mantiene tutti i percorsi per i progressi.
    const favorites = [];
    for (const item of saved) {
      const ids = providerOrder(item.type, item.sources || [item.source]).filter(id => !source || id === source);
      // Un preferito della vecchia fonte resta ricercabile per titolo. La nuova
      // scheda sarà risolta per nome e anno, senza riutilizzare il percorso.
      if (!ids.length && item.type === 'tv' && item.source === 'eurostreaming' &&
          (!source || source === community) && providerOrder('tv').includes(community)) ids.push(community);
      if (!ids.length) continue;
      const paths = Object.fromEntries(ids.map(id => [id, item.detailPaths?.[id] || (id === item.source ? item.detailPath : null)])
        .filter(([, path]) => path));
      favorites.push({ ...item, source: ids[0], sources: ids, detailPaths: paths, detailPath: paths[ids[0]] });
    }
    return window.anyCatalogItems.search([...entries('all', source), ...favorites], query);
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
      image.onerror = () => {
        if (urls.length) image.src = imageUrl(urls.shift());
        else if (artwork.test(image.src)) image.hidden = true;
        else image.remove();
      };
      image.src = imageUrl(urls.shift());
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
    bindFavorite(favorite, item);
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

  function bindFavorite(button, item) {
    button.dataset.catalogFavorite = identity(item);
    favoriteItems.set(button, item);
    button.setAttribute('aria-label', 'Preferiti · ' + item.title);
    reflectFavorite(button, isSaved(item));
    button.onclick = () => {
      const list = button.closest('#am-favorites, #am-saved');
      const index = list ? [...list.querySelectorAll('.am-heart')].indexOf(button) : -1;
      toggle(item);
      if (index >= 0 && !button.isConnected) {
        const cards = list.querySelectorAll('.am-catalog-card');
        (cards[Math.min(index, cards.length - 1)] || $('[data-view="watchlist"]')).focus({ preventScroll: true });
      }
    };
  }

  function refreshFavorites() {
    for (const button of document.querySelectorAll('[data-catalog-favorite]')) {
      reflectFavorite(button, isSaved(favoriteItems.get(button)));
    }
    detail?.updateFavorite?.();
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
    if (artwork.test(banner)) art.dataset.amBackdrop = banner;
    else delete art.dataset.amBackdrop;
    if (banner) art.style.backgroundImage = 'url(' + JSON.stringify(imageUrl(banner)) + ')';
    heading.innerHTML = `
      ${poster ? `<img class="series-cover" referrerpolicy="no-referrer" src="${esc(imageUrl(poster))}" alt="">` : ''}
      <div class="series-heading-text">
        <span class="series-source">${sourceBadges(item, detail.sourceFilter)}</span>
        <h1 id="am-card-name">${esc(lookupTitle(item))}</h1>
        <p class="series-facts">${facts.join(' · ')}</p>
      </div>`;
    const image = heading.querySelector('img');
    if (image) image.onerror = () => {
      if (artwork.test(image.src)) image.hidden = true;
      else image.remove();
    };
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
      view: state.view, trigger, previous, selectionRevision, key: trigger.dataset.amKey,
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
    if (page.sourceFilter && !providerOrder(page.item.type).includes(page.sourceFilter)) page.sourceFilter = '';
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
    page.updateFavorite = update;
    update();
    favorite.onclick = () => toggle(item);
    showView('catalog');
    backButton.focus({ preventScroll: true });
    window.anyOnline.prepare(root, item, requested, metadata => {
      if (!root.isConnected || !metadata) return;
      // L'archivio può omettere l'anno di una serie. La scheda verificata
      // permette di ritrovare i preferiti e i progressi migrati senza percorso.
      // Non rinominare una voce già salvata con la chiave priva di anno.
      if (!item.year && metadata.year && !isSaved(item) && !window.anyProgress.latest(item)) {
        item.year = metadata.year;
        update();
      }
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
      const refresh = from.selectionRevision !== selectionRevision || input.value !== from.query || !box.contains(from.trigger) || box.querySelector('[data-am-pending]');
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

  let revision = 0, retryTimer, loading;
  const changed = () => document.dispatchEvent(new CustomEvent('anymine:catalog'));

  async function loadShowcases(id) {
    // Le classifiche di film e serie vengono dalle rispettive pagine. La
    // classifica mista resta nella Home e serve da riserva in caso di errore.
    const activeTypes = ['film', 'tv'].filter(type => providerOrder(type).includes(community));
    await Promise.all(activeTypes.map(async type => {
      const read = section => browse({ type, section, sources: [community], signal: loading?.signal });
      const [featured, views] = await Promise.all([read('featured'), read('views')]).catch(error => {
        if (id !== revision) return [];
        throw error;
      });
      if (id !== revision) return;
      const label = type === 'film' ? 'Film più popolari' : 'Serie più popolari';
      const popular = views.items.map(item => ({ ...item, sections: [label] }));
      if (featured.items.length) showcases.set(type, [...featured.items, ...popular]);
      if (popular.length) catalog.set(community, [...catalog.get(community), ...popular]);
      if (featured.items.length || popular.length) changed();
    }));
  }

  async function refresh(allowRetry = true) {
    clearTimeout(retryTimer);
    const id = ++revision;
    loading?.abort();
    loading = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const active = providerOrder();
    for (const source of catalog.keys()) if (!active.includes(source)) catalog.delete(source);
    for (const type of showcases.keys()) if (!providerOrder(type).includes(community)) showcases.delete(type);
    const results = await Promise.all(active.map(async source => {
      let items = [];
      try {
        const timeout = AbortSignal.timeout(16000);
        const signal = loading ? AbortSignal.any([loading.signal, timeout]) : timeout;
        const data = await api('/api/preview-catalog?source=' + source, { signal });
        if (data.ok && data.source === source && Array.isArray(data.items)) {
          if (source === community && id === revision) updateImages(data.origin);
          items = data.items.map(item => ({ ...item, source,
            ...(source === 'eurostreaming' ? { sections: ['Novità serie TV'] } : {}) })).filter(valid);
        }
      } catch { /* Resta disponibile la libreria locale. */ }
      if (id === revision) {
        if (source === community) showcases.clear();
        // La lentezza di una fonte non ritarda l'altra.
        catalog.set(source, items);
        if (items.length || catalog.size === active.length) changed();
        if (source === community && items.length) await loadShowcases(id);
      }
      return [source, items];
    }));
    if (id !== revision) return;
    // Un solo nuovo tentativo dopo la scadenza dello stato di errore di rete.
    // Nessuna ripetizione per rifiuti HTTP o per pagine non riconosciute.
    if (allowRetry && results.some(([, items]) => !items.length)) {
      const state = await api('/api/domains').catch(() => null);
      if (id !== revision) return;
      const interrupted = results.some(([source, items]) => !items.length &&
        state?.[source]?.pool?.some(row => ['Connessione non riuscita', 'Tempo di attesa scaduto',
          'Dominio non raggiungibile'].includes(row.reason)));
      if (interrupted) retryTimer = setTimeout(() => refresh(false), 12000);
    }
  }

  document.addEventListener?.('anymine:playback-preference', event => {
    selectionRevision++;
    refresh();
    if (state.view === 'catalog' && detail && (!event.detail?.type || detail.item.type === event.detail.type)) render(detail);
    if (state.view === 'watchlist') renderWatchlist();
    if (state.view === 'history') renderHistory();
  });

  window.anyCatalog = { imageUrl, missingImage, sourceBadges, overlay, providerOrder, refresh, entries, browse, search, card, shelf, favorites, exportData, importData, isSaved, toggle, bindFavorite, open,
    back, currentType: () => detail?.item.type, returning: () => returning, loaded: (type, source) => providerOrder(type, source ? [source] : undefined).some(id => catalog.has(id)) };
})();
