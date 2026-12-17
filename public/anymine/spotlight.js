'use strict';

/* global esc, icon */
(() => {
  const selected = new Map();
  const labels = { film: 'Film', tv: 'Serie TV', anime: 'Anime' };
  const sources = { unity: 'AnimeUnity', saturn: 'AnimeSaturn', altadefinizione: 'AltaDefinizione', eurostreaming: 'Eurostreaming' };
  const key = item => JSON.stringify([item.type, item.title, item.year]);
  const plus = '<svg class="ico" aria-hidden="true" viewBox="0 0 24 24"><path d="M5 12h14M12 5v14"/></svg>';
  const info = '<svg class="ico" aria-hidden="true" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-9v.5"/></svg>';

  function caption(item) {
    const providers = item.sources?.length ? item.sources : [item.source];
    const origin = providers.map(provider => sources[provider]).filter(Boolean).join(' e ');
    const fields = [labels[item.type], item.year, origin].filter(Boolean);
    const genres = item.genres?.length ? item.genres : item.genre;
    const genre = Array.isArray(genres)
      ? genres.map(value => typeof value === 'string' ? value : value?.name).filter(Boolean).slice(0, 3).join(' · ')
      : genres;
    const rating = item.rating && Number.isFinite(Number(item.rating))
      ? '<span class="as-rating">' + icon('star-filled') + esc(String(item.rating).replace('.', ',')) + '</span>' : '';
    const title = item.title.trim();
    const plot = item.description || item.plot;
    return `
      <div class="as-byline">${fields.map(field => '<span>' + esc(field) + '</span>').join('')}</div>
      <h1 title="${esc(title)}">${esc(title)}</h1>
      ${rating || genre ? '<div class="as-facts">' + rating + esc(genre || '') + '</div>' : ''}
      ${plot ? '<p>' + esc(plot) + '</p>' : ''}`;
  }

  function artwork(container, item) {
    const layer = container.querySelector('.as-art');
    const urls = [...new Set([item.backdrop, item.poster].filter(url => /^https:\/\//i.test(url)))];
    const next = () => {
      const url = urls.shift();
      layer.replaceChildren();
      container.dataset.art = !url ? 'none' : url === item.backdrop ? 'wide' : 'poster';
      if (!url) return;
      const image = new Image();
      image.alt = '';
      image.referrerPolicy = 'no-referrer';
      image.fetchPriority = 'high';
      image.onerror = () => { if (container.contains(image)) next(); };
      image.onload = () => {
        if (!container.contains(image)) return;
        const portrait = image.naturalWidth < 1.2 * image.naturalHeight;
        container.dataset.art = portrait ? 'poster' : 'wide';
        if (portrait) {
          const haze = image.cloneNode();
          haze.className = 'as-haze';
          layer.prepend(haze);
        }
      };
      image.className = 'as-image';
      layer.append(image);
      image.src = url;
    };
    next();
  }

  function render(container, items, { category = 'all', open, play, isSaved, toggle, loading = false }) {
    const list = items.filter(item => item?.title?.trim()).slice(0, 5);
    container.classList.add('am-spotlight');
    container.setAttribute('role', 'region');
    container.setAttribute('aria-label', 'In evidenza');
    container.onkeydown = null;
    if (!list.length) {
      container.dataset.art = 'empty';
      container.innerHTML = '<div role="status" class="as-empty">' + icon(loading ? 'hourglass-low' : 'movie') +
        (loading ? 'Caricamento del catalogo…' : 'Nessun titolo disponibile al momento.') + '</div>';
      return;
    }

    const remembered = selected.get(category);
    let index = Math.max(0, list.findIndex(item => key(item) === remembered));
    const control = container.contains(document.activeElement) ? document.activeElement.dataset.spot : null;
    container.innerHTML = `
      <div class="as-art" aria-hidden="true"></div>
      <div class="as-copy" aria-live="polite" aria-atomic="true"></div>
      <div class="am-actions">
        ${play ? '<button type="button" class="am-primary" data-spot="play">' + icon('player-play-filled') + 'Guarda</button>' : ''}
        <button type="button" class="${play ? 'am-mark' : 'am-primary'}" data-spot="open">${info}Dettagli</button>
        ${toggle ? '<button type="button" class="am-save" data-spot="save"></button>' : ''}
      </div>
      ${list.length === 1 ? '' : `<div class="as-pages" role="group" aria-label="Scorri i titoli in evidenza">
        <button type="button" data-spot="prev" aria-label="Titolo precedente">${icon('chevron-left')}</button>
        <div class="am-dots">${list.map((item, i) => `
          <button type="button" data-spot="dot" data-index="${i}" aria-label="${esc(item.title)}"></button>`).join('')}</div>
        <button type="button" data-spot="next" aria-label="Titolo successivo">${icon('chevron-right')}</button>
      </div>`}`;

    const button = name => container.querySelector('[data-spot="' + name + '"]');
    const dots = container.querySelectorAll('.am-dots button');
    const save = button('save');
    function saved(active) {
      save.innerHTML = active ? icon('check') : plus;
      save.title = active ? 'Rimuovi dai preferiti' : 'Aggiungi ai preferiti';
      save.setAttribute('aria-label', save.title);
      save.setAttribute('aria-pressed', !!active);
    }
    function show() {
      const item = list[index];
      container.querySelector('.as-copy').innerHTML = caption(item);
      if (save) saved(isSaved(item));
      artwork(container, item);
      dots.forEach((dot, i) => dot.setAttribute('aria-pressed', i === index));
    }
    function move(to) {
      index = (list.length + to) % list.length;
      selected.set(category, key(list[index]));
      show();
    }
    button('open').onclick = () => open(list[index]);
    if (play) button('play').onclick = () => play(list[index]);
    if (save) save.onclick = () => saved(toggle(list[index]));
    if (dots.length) {
      button('prev').onclick = () => move(index - 1);
      button('next').onclick = () => move(index + 1);
      dots.forEach((dot, i) => { dot.onclick = () => move(i); });
      container.onkeydown = event => {
        if (event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return;
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        event.preventDefault();
        move(index + (event.key === 'ArrowLeft' ? -1 : 1));
        if (event.target.dataset.spot === 'dot') dots[index].focus({ preventScroll: true });
      };
    }
    show();
    if (control) (control === 'dot' ? dots[index] : button(control))?.focus({ preventScroll: true });
  }

  window.anySpotlight = { render };
})();
