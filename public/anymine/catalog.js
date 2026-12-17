'use strict';

/* global $, api, esc, icon, state, renderWatchlist, toast */
(() => {
  const { sources, labels, valid, identity, byline, merge, combine } = window.anyCatalogItems;
  const catalog = new Map();
  const storageKey = 'anymine:preview:catalog-favorites:v1';
  const description = item => [labels[item.type], item.year, byline(item)].filter(Boolean).join(' · ');

  let saved = [];
  try {
    saved = merge(JSON.parse(localStorage.getItem(storageKey) || '[]').filter(valid).map(item =>
      item.type === 'film' && item.source === 'eurostreaming' ? { ...item, sources: ['altadefinizione'] } : item));
  } catch { /* Nessun preferito salvato in questo profilo. */ }

  function entries(type, source) {
    const groups = source ? [catalog.get(source) || []] : [...catalog.values()];
    return combine(groups, type);
  }

  async function browse({ q = '', type = 'all', page = 1, section = 'latest', sources: requested, signal } = {}) {
    const providers = (requested || Object.keys(sources)).filter(source => {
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
    return saved.map(item => current.get(identity(item)) || item);
  }

  function search(query) {
    return window.anyCatalogItems.search([...entries(), ...saved], query);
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
      image.onerror = () => { if (urls.length) image.src = urls.shift(); else image.remove(); };
      image.src = urls.shift();
      art.append(image);
    }
    return art;
  }

  function card(item, suggestion = false, wide = false) {
    const button = document.createElement('button');
    button.className = suggestion ? 'gq-item' : 'am-catalog-card';
    button.innerHTML = suggestion
      ? `<div class="gq-meta"><div class="gq-title">${esc(item.title)}</div><div class="gq-sub">${esc(description(item))}</div></div>`
      : `<strong>${esc(item.title)}</strong><small>${esc(description(item))}</small>`;
    button.title = item.title;
    const art = cover(item, wide);
    if (item.rating && !suggestion) {
      const badge = document.createElement('span');
      badge.className = 'am-rating';
      badge.innerHTML = icon('star-filled') + esc(String(item.rating).replace('.', ','));
      art.append(badge);
    }
    button.prepend(art);
    button.onclick = () => {
      if ($('#search-dialog').open) $('#search-dialog').close();
      open(item);
    };
    return button;
  }

  function shelf(title, items, limited = false) {
    const section = document.createElement('section');
    section.className = 'am-shelf am-catalog';
    section.innerHTML = `<div class="am-heading"><h2>${esc(title)}</h2></div><div class="am-posters"></div>`;
    const list = section.lastElementChild;
    const visible = limited ? items.slice(0, 6) : items;
    list.append(...visible.map(item => card(item)));
    if (visible.length < items.length) {
      const button = document.createElement('button');
      button.innerHTML = 'Vedi tutti ' + icon('chevron-right');
      button.onclick = () => {
        list.append(...items.slice(visible.length).map(item => card(item)));
        button.remove();
        list.children[visible.length].focus({ preventScroll: true });
        list.children[visible.length].scrollIntoView({ block: 'nearest' });
      };
      section.firstElementChild.append(button);
    }
    return section;
  }

  const modal = document.createElement('dialog');
  modal.id = 'am-card-dialog';
  modal.setAttribute('aria-labelledby', 'am-card-name');
  modal.onclick = event => {
    if (event.target !== modal) return;
    const rect = modal.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) modal.close();
  };
  document.body.append(modal);

  const isSaved = item => saved.some(s => identity(s) === identity(item));

  function toggle(item) {
    const next = isSaved(item) ? saved.filter(s => identity(s) !== identity(item)) : [item, ...saved];
    try { localStorage.setItem(storageKey, JSON.stringify(next)); }
    catch { toast('Salvataggio non riuscito'); return isSaved(item); }
    saved = next;
    if (state.view === 'watchlist') renderWatchlist();
    return isSaved(item);
  }

  function open(item, requested) {
    modal.innerHTML = `
      <button class="icon-btn" id="am-card-close" aria-label="Chiudi">${icon('x')}</button>
      <div class="am-card-body">
        <div class="am-kicker">${esc(labels[item.type])}${item.year ? ' · ' + esc(item.year) : ''}</div>
        <h2 id="am-card-name">${esc(item.title)}</h2>
        <div class="am-card-facts">${esc([item.genre, item.runtime, item.rating ? '★ ' + String(item.rating).replace('.', ',') : null].filter(Boolean).join(' · '))}</div>
        ${item.description ? '<p>' + esc(item.description) + '</p>' : ''}
        <div id="am-watch"></div>
        <div class="am-card-tools">
          <button class="btn" id="am-card-favorite"></button>
          <button class="btn" id="am-card-local" hidden>${icon('folder')}Apri file</button>
        </div>
      </div>`;
    modal.querySelector('.am-card-body').before(cover(item));
    const favorite = $('#am-card-favorite');
    function update() {
      const active = isSaved(item);
      favorite.setAttribute('aria-pressed', active);
      favorite.innerHTML = icon(active ? 'check' : 'heart') + (active ? 'Rimuovi dai preferiti' : 'Aggiungi ai preferiti');
    }
    update();
    favorite.onclick = () => {
      toggle(item);
      update();
    };
    $('#am-card-close').onclick = () => modal.close();
    modal.showModal();
    window.anyOnline.prepare(modal, item, requested);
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

  window.anyCatalog = { refresh, entries, browse, search, card, shelf, favorites, isSaved, toggle, open,
    loaded: () => catalog.size > 0 };
})();
