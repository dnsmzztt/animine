'use strict';

/* global $, esc, icon, state */
(() => {
  const catalog = window.anyCatalog;
  const { sources, identity } = window.anyCatalogItems;
  const names = { all: 'Tutti i titoli', film: 'Tutti i film', tv: 'Tutte le serie TV' };
  const genres = { azione: 'Azione', commedia: 'Commedia', drammatico: 'Dramma', fantascienza: 'Fantascienza',
    horror: 'Horror', thriller: 'Thriller' };
  let category = 'all';
  let source = '';
  let filter = 'home';
  let pending;
  let preferencesChanged = false;
  const sourceFilter = (includeHidden = false) => {
    if ((!includeHidden && state.view !== 'discover') || !source) return '';
    const enabled = catalog.providerOrder(category);
    return enabled.length > 1 && enabled.includes(source) ? source : '';
  };
  let generation = 0;

  function row(title, items, format = '', expanded = false) {
    const section = document.createElement('section');
    section.className = 'am-shelf am-catalog am-strip ' + format;
    section.innerHTML = `<div class="am-heading"><h2>${esc(title)}</h2>
      <div class="am-strip-actions">
        <button class="am-expand" aria-expanded="false">Vedi tutti</button>
        <button class="am-prev" aria-label="Scorri indietro · ${esc(title)}">${icon('chevron-left')}</button>
        <button class="am-next" aria-label="Scorri avanti · ${esc(title)}">${icon('chevron-right')}</button>
      </div></div><div class="am-posters"></div>`;
    const list = section.lastElementChild;
    const prev = section.querySelector('.am-prev');
    const next = section.querySelector('.am-next');
    const expand = section.querySelector('.am-expand');
    const update = () => {
      const room = list.scrollWidth - list.clientWidth;
      prev.disabled = list.scrollLeft <= 1;
      next.disabled = list.scrollLeft >= room - 1;
      section.querySelector('.am-strip-actions').hidden = room <= 1 && !section.classList.contains('expanded');
    };
    for (const [index, item] of items.entries()) {
      const card = catalog.card(item, false, format === 'wide', source);
      // Le posizioni visibili partono sempre da uno, anche con una classifica parziale.
      if (format === 'ranked') card.querySelector('.am-catalog-card').dataset.rank = index + 1;
      list.append(card);
    }
    prev.onclick = () => list.scrollBy({ left: -list.clientWidth, behavior: 'smooth' });
    next.onclick = () => list.scrollBy({ left: list.clientWidth, behavior: 'smooth' });
    function setExpanded(visible) {
      section.classList.toggle('expanded', visible);
      expand.textContent = visible ? 'Riduci' : 'Vedi tutti';
      expand.setAttribute('aria-expanded', visible);
      list.scrollLeft = 0;
      update();
    }
    expand.onclick = () => setExpanded(!section.classList.contains('expanded'));
    if (expanded) setExpanded(true);
    list.onscroll = update;
    resize.observe(list);
    list.updateControls = update;
    return section;
  }

  const resize = new ResizeObserver(changes => {
    for (const { target } of changes) target.updateControls?.();
  });

  function favoriteShelf() {
    const box = $('#am-saved');
    const list = box.firstElementChild?.lastElementChild;
    const left = list?.scrollLeft || 0;
    const expanded = box.firstElementChild?.classList.contains('expanded');
    if (list) resize.unobserve(list);
    box.replaceChildren();
    if (filter !== 'home' || category === 'all') return;
    const items = catalog.favorites().filter(item => item.type === category &&
      (!source || item.source === source || item.sources?.includes(source) || item.detailPaths?.[source]));
    if (!items.length) return;
    const section = row('Preferiti', items, '', expanded);
    box.append(section);
    section.lastElementChild.scrollLeft = left;
  }

  function spotlight(items) {
    const candidates = items.filter(item => item.backdrop || item.poster);
    const picks = [];
    // Le immagini panoramiche e la selezione editoriale provengono dalle due fonti.
    const add = item => {
      if (item && !picks.some(found => identity(found) === identity(item))) picks.push(item);
    };
    const pool = candidates.filter(item => item.featured && item.backdrop && item.description);
    if (category === 'all') add(pool.find(item => item.sections?.includes('Film del giorno')));
    for (const type of category === 'all' ? ['film', 'tv'] : [category]) {
      if (!picks.some(item => item.type === type)) add(pool.find(item => item.type === type));
    }
    for (const item of [...pool, ...candidates.filter(item => item.backdrop), ...candidates, ...items]) {
      if (picks.length >= 5) break;
      add(item);
    }
    window.anySpotlight.render($('#am-lead'), picks, {
      category: category + source, open: item => catalog.open(item, undefined, undefined, source),
      bindFavorite: catalog.bindFavorite, loading: !catalog.loaded(category, source),
    });
  }

  function toolbar(enabled) {
    const nav = $('#am-browse');
    nav.hidden = !enabled.length;
    if (!enabled.length) {
      nav.replaceChildren();
      filter = 'home';
      return;
    }
    const selected = source ? [source] : enabled;
    const film = category !== 'tv' && catalog.providerOrder('film', selected).length > 0;
    const tv = category !== 'film' ? catalog.providerOrder('tv', selected) : [];
    const community = selected.includes('streamingcommunity');
    const moviesOnly = film && tv.length > 0 && !tv.includes('streamingcommunity');
    const options = { home: 'In evidenza', latest: names[film ? (tv.length ? 'all' : 'film') : 'tv'] };
    if (community) options.views = moviesOnly ? 'Film più popolari' : 'Più popolari';
    if (film) options.cinema = 'Film recenti';
    if (tv.length) options.novita = 'Novità serie TV';
    if (!Object.hasOwn(options, filter) && (!community || !Object.hasOwn(genres, filter))) filter = 'home';
    nav.innerHTML = `<div role="group" aria-label="Sfoglia il catalogo" class="am-tabs">
      ${Object.entries(options).map(([key, title]) =>
        `<button data-section="${key}" aria-pressed="${filter === key}">${esc(title)}</button>`).join('')}
      </div>
      <div class="am-selectors" ${!community && enabled.length < 2 ? 'hidden' : ''}>
        <select id="am-genre" aria-label="${moviesOnly ? 'Genere del film' : 'Genere'}" ${community ? '' : 'hidden'}>
          <option value="">${moviesOnly ? 'Generi film' : 'Generi'}</option>
          ${Object.entries(genres).map(([key, title]) =>
            `<option value="${key}" ${key === filter ? 'selected' : ''}>${esc(title)}</option>`).join('')}</select>
        <select id="am-provider" aria-label="Filtra per fonte" ${enabled.length < 2 ? 'hidden' : ''}><option value="">Tutte le fonti</option>
          ${enabled.map(key =>
            `<option value="${key}" ${source === key ? 'selected' : ''}>${esc(sources[key])}</option>`).join('')}</select>
      </div>`;
    for (const button of nav.querySelectorAll('[data-section]')) {
      button.onclick = () => choose(button.dataset.section);
    }
    $('#am-genre').onchange = event => choose(event.target.value || 'home');
    $('#am-provider').onchange = event => {
      source = event.target.value;
      choose(filter);
    };
  }

  function choose(section) {
    filter = section;
    render();
    if (filter !== 'home' || $('#am-browse').getBoundingClientRect().top < 0) {
      $('#am-browse').scrollIntoView({ block: 'start' });
    }
  }

  function showStatus(container, message, provider, loading = false) {
    const status = document.createElement('div');
    status.className = 'am-catalog-status';
    status.innerHTML = loading ? '<span>Caricamento delle sezioni…</span>' :
      `<span>${esc(message)}</span><button>Gestisci fonti ${icon('chevron-right')}</button>`;
    const button = status.querySelector('button');
    if (button) button.onclick = () => window.anyDomains.open(provider || 'catalog');
    container.append(status);
  }

  function editorial(container, items, enabled) {
    const groups = new Map();
    for (const item of items) {
      for (const name of item.sections || []) {
        if (!groups.has(name)) groups.set(name, []);
        groups.get(name).push(item);
      }
    }
    const daily = ['Film del giorno', 'Serie del giorno'];
    const charts = [...groups.keys()].filter(name => /^Top 10/.test(name));
    const trending = ['I titoli del momento', 'Titoli del momento'];
    const first = category === 'all' ? [...daily, ...charts, ...trending] :
      [...daily, ...trending, ...charts];
    if (category === 'tv' && !source && window.anyDomains.preferredSource() === 'eurostreaming') {
      first.unshift('Novità serie TV');
    }
    const order = new Set([...first, 'Novità serie TV', 'Aggiunti di recente', 'Novità', 'Inseriti di recente', 'Film più popolari', 'Serie più popolari', ...groups.keys()]);
    const used = new Set();
    for (const name of order) {
      const group = groups.get(name);
      const ranked = /^Top 10/.test(name);
      if (!group || (!ranked && group.length < 2)) continue;
      if (ranked) group.sort((a, b) => a.rank - b.rank);
      const wide = daily.includes(name) || trending.includes(name) || name === 'Novità';
      const label = category !== 'all' && ranked ? (category === 'film' ? 'Film in classifica' : 'Serie TV in classifica') : name;
      container.append(row(label, group, ranked ? 'ranked' : wide ? 'wide' : ''));
      group.forEach(item => used.add(identity(item)));
    }
    const rest = items.filter(item => !used.has(identity(item)));
    if (rest.length) container.append(row(used.size ? 'Altri titoli in evidenza' : 'In evidenza', rest, 'wide'));
    if (!container.childElementCount) {
      const provider = source || (enabled.length === 1 ? enabled[0] : '');
      const message = provider ? 'Catalogo di ' + sources[provider] + ' non disponibile.' : 'Nessun titolo disponibile per questa selezione.';
      showStatus(container, message, provider, !catalog.loaded(category, source));
    }
  }

  async function archive(container, id, enabled) {
    const section = document.createElement('section');
    const filmGenre = category === 'all' && !catalog.providerOrder('tv').includes('streamingcommunity');
    const label = $('#am-browse [aria-pressed=true]')?.textContent || (filmGenre ? 'Film · ' : '') + genres[filter];
    section.className = 'am-shelf am-catalog am-archive';
    section.innerHTML = `<div class="am-heading"><h2>${esc(label)}</h2><span></span></div>
      <div class="am-posters"></div><div class="am-archive-footer">
      <span role="status"></span><button class="am-retry" hidden>Riprova</button>
      <button class="am-more" hidden>Carica altri</button></div>`;
    container.append(section);
    const list = section.querySelector('.am-posters');
    const status = section.querySelector('[role=status]');
    const button = section.querySelector('.am-more');
    const retry = section.querySelector('.am-retry');
    const controller = pending = new AbortController();
    const seen = new Map();
    const selected = source ? [source] : enabled;
    const providers = filter === 'novita' ? catalog.providerOrder('tv', selected) :
      selected.filter(provider => filter === 'latest' || provider === 'streamingcommunity');
    const next = window.anyCatalogItems.createArchive(providers, (provider, page) =>
      catalog.browse({ type: category, section: filter, page, sources: [provider], signal: controller.signal }));
    async function more(retrying = false) {
      button.disabled = retry.disabled = true;
      status.textContent = 'Caricamento…';
      const { items, failed, changed, hasMore } = await next(retrying);
      if (id !== generation || controller.signal.aborted) return;
      const keys = new Set(items.map(identity));
      for (const [key, card] of seen) {
        if (keys.has(key) && !changed.has(key)) continue;
        card.remove();
        seen.delete(key);
      }
      for (const [index, item] of items.entries()) {
        const key = identity(item);
        if (seen.has(key)) continue;
        const card = catalog.card(item, false, false, source);
        list.insertBefore(card, list.children[index] || null);
        seen.set(key, card);
      }
      section.querySelector('.am-heading span').textContent = seen.size ? seen.size + (seen.size === 1 ? ' titolo' : ' titoli') : '';
      status.textContent = failed.length ? 'Nessuna risposta da ' + failed.map(key => sources[key]).join(' e ') + '.' :
        seen.size ? '' : 'Nessun titolo disponibile con questi filtri.';
      retry.hidden = !failed.length;
      button.hidden = !hasMore;
      button.disabled = retry.disabled = false;
    }
    retry.onclick = () => more(true);
    button.onclick = () => more();
    await more();
  }

  function render() {
    generation++;
    pending?.abort();
    resize.disconnect();
    preferencesChanged = false;
    const enabled = catalog.providerOrder(category);
    if (enabled.length < 2 || !enabled.includes(source)) source = '';
    toolbar(enabled);
    const lead = $('#am-lead');
    lead.classList.toggle('hidden', !enabled.length);
    // Senza vetrina il contenuto parte sotto la barra di navigazione.
    $('#am-shelves').style.paddingTop = enabled.length ? '' : 'var(--header-height)';
    const items = enabled.length ? catalog.entries(category === 'all' ? undefined : category, source) : [];
    if (enabled.length) spotlight(items);
    else {
      lead.replaceChildren();
      lead.onkeydown = null;
    }
    const online = $('#am-online');
    const anime = $('#am-anime');
    online.after(anime);
    online.replaceChildren();
    anime.hidden = !!source || filter !== 'home' || category !== 'all';
    $('#am-personal').hidden = filter !== 'home';
    favoriteShelf();
    if (filter === 'home') window.anyMine?.refreshResume?.();
    const samples = $('#am-local');
    if (samples) samples.hidden = !!source || filter !== 'home';
    if (!enabled.length) {
      if (category !== 'all') showStatus(online, 'Nessuna fonte attiva per ' +
        (category === 'film' ? 'i film.' : 'le serie TV.'), category);
    } else if (filter === 'home') {
      editorial(online, items, enabled);
      if (!anime.hidden) online.children[1]?.after(anime);
    } else archive(online, generation, enabled);
  }

  function start(type, reset) {
    category = type;
    if (reset) {
      $('#am-saved').replaceChildren();
      source = '';
      filter = 'home';
    }
    render();
  }

  document.addEventListener('anymine:favorites-changed', favoriteShelf);
  document.addEventListener('anymine:playback-preference', () => {
    if (state.view === 'discover') render();
    else {
      pending?.abort();
      preferencesChanged = true;
    }
  });
  document.addEventListener('anymine:catalog', () => {
    if (state.view !== 'discover') return;
    if (filter === 'home') render();
    else spotlight(catalog.entries(category === 'all' ? undefined : category, source));
  });
  // Al ritorno dalla scheda conserva filtri, pagine già scaricate e righe espanse.
  function resume() {
    if (preferencesChanged || (filter === 'home' && !$('#am-online .am-catalog-card'))) return render();
    spotlight(catalog.entries(category === 'all' ? undefined : category, source));
  }
  window.anyDiscover = { start, resume, sourceFilter, atHome: () => category === 'all' && !source && filter === 'home' };
})();
