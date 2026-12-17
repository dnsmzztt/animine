'use strict';

/* global $, $$, icon, esc, init, showView, state, loadHome, openDetail, openHistory, renderHistory,
   renderWatchlist, scrollContainer, seriesInfoFor, resumeEntries, toast, sourceName, homeRequest, editionLabels, seriesCounts, resumeTools, animeResumeTools,
   refreshProgressViews, showMenu, updateFavoritesDot, bindAnimeFavorite, reflectFavorite, episodeSeries, watchlistCard, updateRowControls */

(() => {
  // La libreria dimostrativa è inclusa solo nella build di anteprima.
  const library = document.documentElement.classList.contains('anymine-preview') ? window.anyLibrary : null;
  const catalog = window.anyCatalog;
  const onlineProgress = window.anyProgress;
  const labels = { all: 'Home', anime: 'Anime', film: 'Film', tv: 'Serie TV' };
  let category = 'all';
  let resetSelection = false;
  let detail;
  let recent = [];

  function setup() {
    const nav = $('#nav');
    const anime = $('[data-view="home"]');
    const top = $('[data-view="top"]');
    top.classList.add('action-btn', 'section-action');
    $('#top-row').previousElementSibling.append(top);
    top.textContent = 'Vedi tutti';
    top.setAttribute('aria-label', 'Vedi tutta la classifica anime');
    for (const [view, name, glyph] of [['watchlist', 'Preferiti', 'heart'], ['history', 'Cronologia', 'history'],
      ['downloads', 'Download', 'cloud-download']]) {
      const button = $('[data-view="' + view + '"]');
      button.innerHTML = icon(glyph);
      button.title = name;
      button.setAttribute('aria-label', name);
      $('#source-open').before(button);
    }
    const brand = document.createElement('button');
    brand.className = 'nav-brand';
    brand.innerHTML = '<img src="/anymine/logo.svg" alt="AnyMine · Home" draggable="false">';
    brand.onclick = () => discover('all');
    $('.nav-brand').replaceWith(brand);
    anime.textContent = 'Anime';
    $('#hero').className = 'am-lead';
    for (const [key, name] of Object.entries(labels)) {
      if (key === 'anime') continue;
      const button = document.createElement('button');
      button.className = 'nav-item';
      button.dataset.hub = key;
      button.textContent = name;
      button.onclick = () => discover(key);
      if (key === 'all') nav.prepend(button);
      else nav.append(button);
    }
    const sources = $('#source-open');
    sources.innerHTML = icon('adjustments-horizontal');
    sources.title = 'Fonti del catalogo';
    sources.setAttribute('aria-label', sources.title);
    sources.setAttribute('aria-controls', 'any-domains');
    sources.onclick = () => {
      const type = state.view === 'catalog' ? catalog.currentType() :
        state.view === 'sample' ? detail.item.type : state.view === 'discover' ? category : null;
      window.anyDomains.open(['film', 'tv'].includes(type) ? type : state.source);
    };
    $('#main').insertAdjacentHTML('afterbegin', `
      <section id="view-discover" class="view hidden">
        <div id="am-lead" class="am-lead"></div>
        <div id="am-shelves">
          <div id="am-browse"></div>
          <div id="am-personal"></div>
          <div id="am-saved"></div>
          <div id="am-online"></div>
          <div id="am-anime"></div>
        </div>
      </section>`);
    if (library) {
      $('#am-shelves').insertAdjacentHTML('beforeend', `
        <details id="am-local"><summary>Prova il lettore con un video locale</summary>
          <p class="muted">Scegli una scheda dimostrativa e associa un file dal dispositivo.</p>
          <div id="am-examples"></div>
        </details>`);
      $('#view-discover').insertAdjacentHTML('afterend', '<section id="view-sample" class="view hidden"></section>');
      document.addEventListener('anymine:player-closed', () => {
        if (state.view === 'sample') renderDetail();
      });
    }
    $('#history-query').placeholder = 'Cerca un titolo';
    $('#watchlist-empty').textContent = 'Premi il cuore su un anime, un film o una serie TV per ritrovarli qui.';
    $('#releases-back').innerHTML = icon('arrow-left') + 'Anime';
    $('#releases-back').setAttribute('aria-label', 'Torna ad Anime');
    $('#resume-section').insertAdjacentHTML('afterend', `
      <section id="anime-saved" class="section hidden">
        <div class="section-head"><h2>Preferiti</h2></div>
        <div id="anime-saved-row" class="row"></div>
      </section>`);
    $('#watchlist-grid').insertAdjacentHTML('beforebegin', '<div id="am-anime-heading" class="am-heading hidden"><h2>Anime</h2></div>');
    $('#watchlist-grid').after(section('am-favorites'));
    $('#results-grid').before(section('am-results'));
    const refreshProgress = () => {
      if (state.view === 'discover') personalShelf();
      if (state.view === 'history') renderHistory();
    };
    document.addEventListener('anymine:online-closed', refreshProgress);
    document.addEventListener('anymine:player-closed', refreshProgress);
    document.addEventListener('anymine:catalog', () => {
      if (state.view === 'watchlist') favorites();
    });
    catalog.refresh();
    setInterval(catalog.refresh, 4 * 60 * 60 * 1000);
  }

  function section(id) {
    const el = document.createElement('div');
    el.id = id;
    return el;
  }

  function discover(type) {
    category = type;
    $('#am-personal').dataset.expanded = '';
    resetSelection = true;
    showView('discover');
  }

  function backToHome() {
    if (state.view === 'discover' && window.anyDiscover.atHome()) return false;
    discover('all');
    return true;
  }

  function onView(name) {
    if (name === 'search') window.anySearch.resumeSearch();
    document.body.classList.toggle('am-landing', name === 'discover' || name === 'home');
    const current = name === 'catalog' ? catalog.currentType() : name === 'sample' ? detail.item.type :
      name === 'discover' ? category : ['home', 'releases', 'top', 'detail'].includes(name) ? 'anime' : null;
    for (const button of $$('#nav button')) {
      const active = (button.dataset.hub || 'anime') === current;
      button.classList.toggle('active', active);
      if (active) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    }
    if (name === 'discover') {
      if (catalog.returning()) {
        window.anyDiscover.resume();
        personalShelf();
        return;
      }
      window.anyDiscover.start(category, resetSelection);
      resetSelection = false;
      shelves();
    }
  }

  function art(id) {
    return `<span aria-hidden="true" class="am-still" style="--x:${id % 3 * 50}%;--y:${Math.floor(id / 3) * 50}%"></span>`;
  }

  function duration(seconds) {
    const mins = Math.ceil(seconds / 60);
    return [mins >= 60 ? Math.floor(mins / 60) + ' h' : '', mins % 60 ? mins % 60 + ' min' : ''].filter(Boolean).join(' ');
  }

  function length(item) {
    if (item.type === 'film') return duration(item.duration);
    const seasons = item.episodes.at(-1).season;
    return seasons > 1 ? seasons + ' stagioni' : item.episodes.length + ' episodi';
  }

  function part(item, number) {
    const episode = item.episodes[number - 1];
    if (item.type === 'film') return 'Film';
    return item.type === 'tv' ? 'S' + episode.season + ' E' + episode.episode : 'Ep. ' + number;
  }

  function heroContent(item) {
    return `${art(item.id)}
      <div class="am-kicker">${labels[item.type]} <span>•</span> ${esc(item.genre)}</div>
      <h1>${esc(item.title)}</h1>
      <p>${esc(item.description)}</p>`;
  }

  function bindFavorite(parent, item) {
    const button = parent.querySelector('.am-save');
    function update() {
      const saved = library.isFavorite(item.id);
      reflectFavorite(button, saved);
      button.setAttribute('aria-label', button.title);
    }
    update();
    button.onclick = () => {
      const saved = library.toggleFavorite(item.id);
      update();
      toast(saved ? 'Aggiunto ai preferiti' : 'Rimosso dai preferiti');
    };
  }

  function posterFor(item, wide = false) {
    const url = wide ? item.backdrop || item.poster : item.poster || item.backdrop;
    return `<img class="poster" loading="lazy" referrerpolicy="no-referrer" src="${esc(catalog.imageUrl(url) || '/app-mark.png')}" alt="">`;
  }

  function editProgress(action, message) {
    let undo;
    try { undo = action(); }
    catch { toast('Impossibile salvare la modifica'); return; }
    if (!undo) return toast('Nessuna modifica necessaria');
    refreshProgressViews();
    toast(message, () => {
      try { undo(); }
      catch { return toast('Ripristino non riuscito'); }
      refreshProgressViews();
    });
  }

  function progressTile(button, entry) {
    const { item } = entry;
    const card = document.createElement('div');
    card.className = 'am-resume';
    card.dataset.resumeKey = entry.animeKey || window.anyCatalogItems.identity(item);
    const watched = () => editProgress(() => onlineProgress.mark(item, [entry], true), 'Segnato come visto');
    const hide = () => editProgress(() => onlineProgress.hide(item), item.title + ' rimosso da Continua a guardare');
    const tools = entry.animeKey ? animeResumeTools(entry, item.title) : resumeTools(item.title, watched, hide);
    card.append(button, tools);
    if (!entry.animeKey) {
      const clear = () => {
        if (item.type === 'tv' && !confirm('Cancellare dalla cronologia tutte le puntate di “' + item.title + '” e i loro progressi?')) return;
        editProgress(() => onlineProgress.clear(item), item.title + ' rimosso dalla cronologia');
      };
      button.oncontextmenu = event => {
        event.preventDefault();
        showMenu($('#episode-menu'), button, [
          ['circle-check', 'Segna come visto', watched],
          ['x', 'Rimuovi da Continua a guardare', hide],
          ['trash', item.type === 'tv' ? 'Cancella progressi della serie' : 'Cancella progressi del film', clear, true],
        ], event);
      };
    }
    return card;
  }

  function tile(entry) {
    const { item, number, record, upNext, live, action, subtitle } = entry;
    const button = document.createElement('button');
    button.className = 'am-tile';
    button.dataset.type = item.type || 'anime';
    if (live && item.type) button.dataset.amKey = window.anyCatalogItems.identity(item);
    const progress = record && !upNext ? Math.min(100, 100 * record.position / record.duration) : 0;
    const caption = subtitle || (number
      ? [live ? 'Ep. ' + number : part(item, number), upNext ? 'Prossimo episodio' :
        record.completed ? 'Visto' : 'Mancano ' + duration(record.duration - record.position)].join(' · ')
      : [item.genre, length(item)].join(' · '));
    const poster = live ? posterFor(item, true) : art(item.id);
    button.innerHTML = `<span class="am-thumb">${poster}
      ${live ? catalog.overlay(item, item.type ? window.anyDiscover.sourceFilter() : '') : ''}
      ${progress ? `<span class="am-meter"><i style="width:${progress}%"></i></span>` : ''}
      </span><strong>${esc(item.title)}</strong><small>${esc(caption)}</small>`;
    button.onclick = action || (() => openSample(item, number));
    if (entry.animeKey || entry.kind === 'online') return progressTile(button, entry);
    if (live) {
      const wrapper = document.createElement('div');
      wrapper.className = 'am-poster-item';
      const heart = document.createElement('button');
      heart.type = 'button';
      heart.className = 'am-heart';
      bindAnimeFavorite(heart, item);
      wrapper.append(button, heart);
      return wrapper;
    }
    return button;
  }

  function shelf(title, entries, more, action, columns = 4) {
    const block = document.createElement('section');
    block.className = 'am-shelf';
    block.innerHTML = `<div class="am-heading"><h2>${esc(title)}</h2>
      ${more ? `<button>${esc(more)} ${icon('chevron-right')}</button>` : ''}</div>
      <div class="am-grid" style="--cols:${columns}"></div>`;
    if (more) block.querySelector('button').onclick = action;
    block.lastElementChild.append(...entries.map(tile));
    return block;
  }

  function liveResume() {
    const entries = [];
    for (const entry of resumeEntries()) {
      const item = seriesInfoFor(entry.animeKey, entry.records);
      if (item) entries.push({ ...entry, item, live: true, action: () => openDetail(item, entry.number) });
    }
    return entries;
  }

  function onlinePart({ item, season, episode }) {
    return item.type === 'film' ? 'Film' : 'S' + season + ' E' + episode;
  }

  function personalShelf() {
    const source = window.anyDiscover.sourceFilter();
    const anime = category === 'all' && !source ? liveResume() : [];
    const local = library?.resume({ playedOnly: true }) || [];
    const records = onlineProgress.continueWatching(category, anime, local).filter(({ item }) =>
      !source || item.source === source || item.sources?.includes(source) || item.detailPaths?.[source]).map(entry => {
      const { item, record, upNext } = entry;
      if (entry.kind === 'local') {
        const subtitle = part(item, entry.number) + ' · File locale · ' + duration(record.duration - record.position);
        return { ...entry, subtitle };
      }
      if (entry.kind !== 'online') return entry;
      const status = upNext ? 'Prossimo episodio' : 'Mancano ' + duration(record.duration - record.position);
      return { ...entry, live: true, subtitle: onlinePart(entry) + ' · ' + status, action: event => catalog.open(item, undefined, event.currentTarget, source) };
    });
    const personal = $('#am-personal');
    const active = document.activeElement?.closest?.('.am-resume');
    const priorIndex = active ? [...active.parentElement.children].indexOf(active) : -1;
    const expanded = records.length > 4 && personal.dataset.expanded === category;
    personal.replaceChildren();
    if (!records.length) {
      if (active) $('[data-view="history"]').focus({ preventScroll: true });
      return;
    }
    const section = shelf('Continua a guardare', expanded ? records : records.slice(0, 4), 'Cronologia', openHistory);
    const grid = section.lastElementChild;
    const button = section.querySelector('.am-heading button');
    if (records.length > 4) {
      button.textContent = expanded ? 'Riduci' : 'Vedi tutti';
      button.setAttribute('aria-expanded', String(expanded));
      button.onclick = () => {
        personal.dataset.expanded = expanded ? '' : category;
        personalShelf();
        personal.querySelector('.am-heading button').focus({ preventScroll: true });
      };
    }
    personal.append(section);
    if (active) {
      const next = [...grid.children].find(card => card.dataset.resumeKey === active.dataset.resumeKey) ||
        grid.children[Math.min(priorIndex, grid.children.length - 1)];
      (next?.querySelector('.am-tile') || button).focus({ preventScroll: true });
    }
  }

  function shelves() {
    const mixed = category === 'all';
    personalShelf();
    const anime = $('#am-anime');
    anime.replaceChildren();
    if (mixed && recent.length) anime.append(shelf('Ultimi anime', recent.slice(0, 4), 'Vai ad Anime', () => loadHome()));
    if (!library) return;
    const sampleList = $('#am-examples');
    sampleList.replaceChildren();
    const recordsById = new Map(library.resume().map(entry => [entry.item.id, entry]));
    for (const type of mixed ? ['film', 'tv', 'anime'] : [category]) {
      const items = library.titles.filter(item => item.type === type).map(item => recordsById.get(item.id) || { item });
      sampleList.append(shelf(labels[type] + ' di esempio', items, '', null, 3));
    }
  }

  function animeLoading() {
    window.anySpotlight.render($('#hero'), [], { loading: true });
  }

  function animeLoaded(data) {
    const episodes = (data.latestEpisodes || []).filter(ep => ep.title && (ep.banner || ep.poster));
    const featured = episodes.length ? episodes : data.latestEpisodes?.length ? data.latestEpisodes : data.topAnime || [];
    const seen = new Set();
    const picks = [];
    for (const entry of featured) {
      if (!entry.title || seen.has(entry.title)) continue;
      seen.add(entry.title);
      const episode = entry.episodeNumber != null;
      const item = episode ? episodeSeries({ ...entry, source: data.source }) : entry;
      const facts = [episode ? 'Episodio ' + entry.episodeNumber : seriesCounts(entry),
        ...(entry.editions || []).map(key => editionLabels[key]), entry.runtime && Math.round(entry.runtime / 60) + ' min'];
      picks.push({ ...item, type: 'anime', backdrop: entry.banner, genre: facts.filter(Boolean).join(' · '),
        episode: entry.episodeNumber, item });
      if (picks.length === 5) break;
    }
    window.anySpotlight.render($('#hero'), picks, {
      category: 'anime-' + data.source,
      bindFavorite: (button, pick) => bindAnimeFavorite(button, pick.item),
      open: pick => openDetail(pick.item),
      play: picks[0]?.episode != null ? pick => openDetail(pick.item, pick.episode) : undefined,
    });
    recent = (data.latestEpisodes || []).map(ep => {
      const item = { ...episodeSeries({ ...ep, source: data.source }), backdrop: ep.banner };
      return { item, live: true, subtitle: 'Ep. ' + ep.episodeNumber,
        action: () => openDetail(item, ep.episodeNumber) };
    });
    if (state.view === 'discover' && category === 'all') shelves();
  }

  function openSample(item, number) {
    const current = library.resume().find(entry => entry.item === item);
    const ep = item.episodes[(number || current?.number || 1) - 1];
    const back = state.view === 'sample' ? detail.back : { view: state.view, scroll: scrollContainer().scrollTop };
    detail = { item, number: ep.number, back, season: ep.season };
    showView('sample');
    renderDetail();
    $('#am-back').focus({ preventScroll: true });
  }

  function goBack() {
    const { back } = detail;
    showView(back.view);
    if (back.view === 'watchlist') renderWatchlist();
    if (back.view === 'history') renderHistory();
    scrollContainer().scrollTop = back.scroll;
  }

  function renderDetail() {
    const { item, number, season } = detail;
    const root = $('#view-sample');
    const film = item.type === 'film';
    const current = library.progress(item.id, number);
    const play = window.anyPlayer.has(item, number) ?
      (current && !current.completed ? 'Riprendi' : 'Riproduci') : 'Apri video locale';
    const seasons = item.episodes.at(-1).season;
    root.innerHTML = `
      <button class="action-btn back-btn" id="am-back">${icon('arrow-left')}Indietro</button>
      <div class="am-lead am-feature">${heroContent(item)}
        <div class="am-actions">
          <button class="am-primary">${icon('player-play-filled')}${play}${film ? '' : ' · ' + part(item, number)}</button>
          <button class="am-save"></button>
          ${film ? `<button class="am-mark" aria-pressed="${!!current?.completed}">${icon('check')}${current?.completed ? 'Visto' : 'Segna come visto'}</button>` : ''}
        </div>
      </div>
      <div class="am-caption"><strong>${length(item)} · Titolo dimostrativo</strong>
        <span>Scegli un video per provare il lettore. Il file rimane sul dispositivo.</span></div>
      ${film ? '' : `<div class="am-heading"><h2>Episodi</h2>
        ${seasons > 1 ? `<select aria-label="Stagione" id="am-season">
          ${Array.from({ length: seasons }, (_, i) =>
            `<option value="${i+1}" ${season === i+1 ? 'selected' : ''}>Stagione ${i+1}</option>`).join('')}
        </select>` : ''}</div><div id="am-episodes"></div>`}`;
    $('#am-back').onclick = goBack;
    bindFavorite(root, item);
    root.querySelector('.am-primary').onclick = () => window.anyPlayer.open(item, number);
    function mark(n) {
      library.toggleWatched(item.id, n);
      renderDetail();
      const selector = film ? '.am-mark' : `[data-number="${n}"] .am-mark`;
      root.querySelector(selector)?.focus({ preventScroll: true });
    }
    if (film) {
      root.querySelector('.am-mark').onclick = () => mark(number);
      return;
    }
    if (seasons > 1) $('#am-season').onchange = event => {
      detail.season = Number(event.target.value);
      detail.number = item.episodes.find(ep => ep.season === detail.season).number;
      renderDetail();
      $('#am-season').focus({ preventScroll: true });
    };
    for (const ep of item.episodes.filter(ep => ep.season === season)) {
      const row = document.createElement('div');
      row.className = 'am-episode';
      row.dataset.number = ep.number;
      const record = library.progress(item.id, ep.number);
      const done = !!record?.completed;
      const left = record && !done ? 'Mancano ' + duration(record.duration - record.position) : duration(record?.duration || ep.duration);
      const label = done ? 'Segna come non visto' : 'Segna come visto';
      row.innerHTML = `<button aria-current="${ep.number === number}" class="am-episode-play">
        ${icon('player-play-filled')}<strong>${ep.episode}. ${esc(ep.title)}</strong><small>${left}</small>
        </button><button class="am-mark" aria-pressed="${done}" title="${label}" aria-label="${label} · ${esc(ep.title)}">
        ${icon(done ? 'circle-check' : 'circle')}</button>`;
      row.firstElementChild.onclick = () => {
        detail.number = ep.number;
        renderDetail();
        root.querySelector(`[data-number="${ep.number}"] .am-episode-play`).focus({ preventScroll: true });
        window.anyPlayer.open(item, ep.number);
      };
      row.lastElementChild.onclick = () => mark(ep.number);
      $('#am-episodes').append(row);
    }
  }

  function animeFavorites() {
    const row = $('#anime-saved-row');
    const index = [...row.children].indexOf(document.activeElement.closest('.card'));
    const left = row.scrollLeft;
    $('#anime-saved').classList.toggle('hidden', !state.watchlist.length);
    row.replaceChildren(...state.watchlist.map(watchlistCard));
    row.scrollLeft = left;
    updateRowControls(row);
    if (index >= 0) {
      const next = row.children[Math.min(index, row.children.length - 1)];
      (next?.querySelector('.card-open') || $('#hero .am-save') || $('[data-view="home"]')).focus({ preventScroll: true });
    }
  }

  function favorites() {
    const items = library?.favorites() || [];
    const online = catalog.favorites();
    const total = state.watchlist.length + items.length + online.length;
    $('#watchlist-count').textContent = total + (total === 1 ? ' titolo' : ' titoli');
    $('#watchlist-empty').classList.toggle('hidden', total > 0);
    const box = $('#am-favorites');
    box.replaceChildren();
    $('#am-anime-heading').classList.toggle('hidden', !state.watchlist.length);
    for (const type of ['film', 'tv']) {
      const group = online.filter(item => item.type === type);
      if (group.length) box.append(catalog.shelf(labels[type], group));
    }
    if (items.length) box.append(shelf('In anteprima', items.map(item => ({ item }))));
  }

  function historyCard({ item, record, number }) {
    const partName = part(item, number) + ' · File locale';
    const title = item.title + ' · ' + partName;
    const time = new Date(record.updatedAt).toLocaleString('it-IT',
      { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    const card = document.createElement('article');
    card.className = 'card history-row';
    card.dataset.type = item.type;
    const status = record.completed ? icon('circle-check') + 'Visto' : icon('hourglass-low') + duration(record.duration - record.position);
    card.innerHTML = `
      <button type="button" class="card-open" aria-label="${esc(title)}"></button>
      <div class="history-thumb">${art(item.id)}
        ${record.completed ? '' : `<div class="episode-track"><div class="episode-progress" style="width:${100 * record.position / record.duration}%"></div></div>`}
      </div>
      <div class="history-body">
        <div class="history-line"><span class="title">${esc(item.title)}</span><span class="history-time">${icon('clock')}${esc(time)}</span></div>
        <div class="history-facts"><span>${esc(partName)}</span><span class="time-left">${status}</span></div>
      </div>
      <button type="button" class="tool-btn history-remove" aria-label="Rimuovi ${esc(title)} dalla cronologia">${icon('x')}</button>`;
    const trigger = card.querySelector('.card-open');
    trigger.onclick = () => openSample(item, number);
    card.querySelector('.history-remove').onclick = () => {
      library.removeProgress(item.id, number);
      renderHistory();
      toast(item.title + ' rimosso dalla cronologia');
    };
    return card;
  }

  function history({ query, filter }) {
    if (!library) return;
    const q = query.trim().toLocaleLowerCase('it');
    const records = library.history({ playedOnly: true }).filter(({ item, record }) =>
      item.title.toLocaleLowerCase('it').includes(q) && (filter === 'all' || (filter === 'done') === record.completed))
      .sort((a, b) => b.record.updatedAt - a.record.updatedAt);
    if (!records.length) return;
    $('#history-empty').classList.add('hidden');
    const section = document.createElement('section');
    section.className = 'history-day';
    section.innerHTML = '<h3>Video di esempio</h3><div class="history-rows"></div>';
    section.lastElementChild.append(...records.map(historyCard));
    $('#history-list').prepend(section);
  }

  function libraryLoaded() {
    if (state.view === 'discover') shelves();
    if (state.view === 'history') renderHistory();
    if (state.view !== 'home' && !homeRequest) loadHome(true);
  }

  window.anyMine = { onView, backToHome, editProgress, refreshResume: personalShelf,
    hasFreshEpisodes: window.anyEpisodeNews.pending, acknowledgeFresh: window.anyEpisodeNews.acknowledge,
    favorites, history, animeLoading, animeLoaded, animeFavorites, libraryLoaded, ...window.anySearch };
  setup();
  window.anyEpisodeNews.start();
  $('#gq').maxLength = 120;
  init();
  $('#search-open').title = 'Cerca un titolo (' + (/Mac/.test(navigator.platform) ? '⌘F' : 'Ctrl+F') + ')';
  $('#search-open').setAttribute('aria-label', 'Cerca un titolo');
  $('#search-dialog').setAttribute('aria-label', 'Ricerca');
  $('#gq').placeholder = 'Cerca anime, film e serie TV…';
  $('#gq').setAttribute('aria-label', 'Cerca anime, film e serie TV');
  discover('all');
})();
