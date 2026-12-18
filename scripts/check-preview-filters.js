'use strict';

// Verifica la build locale senza contattare i cataloghi né leggere il profilo dell'utente.
const { app, BrowserWindow, session } = require('electron');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const preview = process.argv.includes('--preview');
const windows = process.platform === 'win32' && !preview;
const publicDir = path.resolve(__dirname, '../dist', preview ? 'preview' : '',
  windows ? 'AnyMine/resources/app/public' : 'AnyMine.app/Contents/Resources/app/public');
const widths = [1340, 1280, 1279, 1070, 1051, 1010, 901, 900, 821, 820, 740, 696, 695, 600, 481, 480, 421, 420, 390, 360];
const mime = { '.css': 'text/css', '.svg': 'image/svg+xml', '.js': 'text/javascript', '.html': 'text/html', '.png': 'image/png' };
if (process.platform === 'darwin') app.setActivationPolicy('prohibited');

// Il primo film è secondo nella classifica mista, ma deve diventare primo nella sua sezione.
const titles = Array.from({ length: 10 }, (_, i) => ({
  rank: i + 1, genre: 'Azione', title: 'Titolo ' + (i + 1), type: i % 2 ? 'film' : 'tv', sections: ['Top 10 titoli di oggi'],
  detailPath: '/it/titles/' + (i + 1) + '-titolo-' + (i + 1),
}));

function fixture(pathname, source) {
  switch (pathname) {
    case '/api/domains': return {
      streamingcommunity: { origin: 'https://streamingcommunityz.ing', pool: [
        { origin: 'https://streamingcommunityz.ing', ok: true },
        { origin: 'https://streamingcommunityz.eat', ok: true, redirectTo: 'https://streamingcommunityz.ing' },
      ] },
      eurostreaming: { origin: 'https://evrstrmng.lat', pool: [{ origin: 'https://evrstrmng.lat', ok: true }] },
    };
    case '/api/preview-catalog': return { source, ok: true, items: source === 'streamingcommunity' ? titles : [] };
    case '/api/preview-browse': return { source, ok: true, items: [] };
    case '/api/home': return { source, latestEpisodes: [1, 2].map(n => ({
      source, animeId: n, animeSlug: 'anime-' + n, title: 'Anime ' + n, episodeNumber: n,
      poster: 'https://preview.invalid/app-mark.png', editions: ['sub'],
    })) };
    case '/api/capabilities': return { build: 'desktop', downloads: { enabled: true, offline: true } };
    case '/api/downloads': return { folder: '/prova', folderAvailable: true, limitBytes: 10 * 1024 ** 3, usedBytes: 0,
      items: [{ id: 'prova', animeKey: 'unity:1', series: { title: 'Anime 1' }, episode: { number: 1 },
        status: 'queued', progress: 0, available: true }] };
    default: return {};
  }
}

// Simula solo la risposta del processo principale. La pagina e le azioni sono quelle dell'app.
function installViewer() {
  window.anyViewer = {
    listen() {},
    details: async ({ type, title }) => ({
      id: 1,
      metadata: {
        directors: ['Giulia Rossi'], country: 'Italia', cast: ['Ada Rossi', 'Carlo Bianchi'],
        description: title === 'Senza trama' ? 'Anno:' : 'Una trama di prova con abbastanza caratteri per aprire il testo completo. '.repeat(6),
        genres: ['Avventura', 'Azione'], year: '2026', rating: 8.5,
        poster: 'https://preview.invalid/app-mark.png', backdrop: 'https://preview.invalid/app-mark.png',
      },
      episodes: (title === 'Serie lunga' ? Array.from({ length: 28 }, (_, i) => [1, i + 1]) : type === 'tv' ? [[1, 1], [1, 2], [2, 1]] : [[1, 1]]).map(([season, episode]) => ({
        season, episode, title: 'Episodio ' + episode, sources: type === 'tv' && season === 1 ? ['streamingcommunity', 'eurostreaming'] : ['streamingcommunity'],
      })),
    }),
  };
}

function checkDetailLayout() {
  const view = document.getElementById('view-catalog');
  const box = view.querySelector('.series-hero').getBoundingClientRect();
  const buttons = [...view.querySelectorAll('.series-actions button:not([hidden])')];
  const rects = buttons.map(button => button.getBoundingClientRect());
  return {
    visible: !view.classList.contains('hidden') && !document.querySelector('dialog[open]'),
    title: view.querySelector('h1').textContent,
    type: document.querySelector('#nav .active')?.dataset.hub,
    width: box.width > innerWidth * .65 && box.left >= 0 && box.right <= innerWidth,
    layout: buttons.length === 3 && buttons.every((btn, i) => {
      const r = rects[i];
      return btn.scrollWidth <= btn.clientWidth + 1 && r.left >= box.left && r.right <= box.right &&
        r.height >= 40 && rects.every((other, j) => i === j || r.right <= other.left || r.left >= other.right ||
          r.bottom <= other.top || r.top >= other.bottom);
    }),
    credits: view.querySelectorAll('.am-credits dd').length,
    providers: [...view.querySelectorAll('.series-source .badge')].map(node => node.textContent),
    plot: view.querySelector('#am-card-plot').textContent.length <= 301,
    genres: view.querySelectorAll('.series-genres span').length,
    episodes: view.querySelectorAll('.ep-cell').length,
  };
}

function navigation() {
  const bar = document.getElementById('topbar');
  const buttons = [...bar.querySelectorAll('button:not([hidden])')];
  return buttons.map(button => {
    const { left, right, top, bottom } = button.getBoundingClientRect();
    return { name: button.id || button.dataset.view || button.dataset.hub || button.className,
      left, right, top, bottom, clipped: button.scrollWidth > button.clientWidth + 1 };
  });
}

function ranking() {
  return [...document.querySelectorAll('#am-online .ranked .am-catalog-card')].map(card => {
    const style = getComputedStyle(card, '::before');
    return { title: card.title, rank: Number(card.dataset.rank), content: style.content,
      size: parseFloat(style.fontSize), paint: style.paintOrder, stroke: parseFloat(style.webkitTextStrokeWidth) };
  });
}

function checkRanks(cards, type) {
  const expected = titles.filter(item => type === 'all' || type === item.type);
  assert.deepEqual(cards.map(card => card.title), expected.map(item => item.title), type);
  cards.forEach((card, index) => {
    assert.equal(card.rank, index + 1, type + ' · ' + card.title);
    assert.equal(card.content, '"' + card.rank + '"');
    assert.ok(card.size >= 40 && card.size <= (card.rank === 10 ? 78 : 92), 'Dimensione posizione ' + card.rank);
    // Il tratto disegnato dopo il riempimento rende visibili gli incroci interni del carattere.
    assert.ok(card.stroke > 0 && card.paint.startsWith('stroke'), 'Contorno posizione ' + card.rank);
  });
}

function measure() {
  const ctx = document.createElement('canvas').getContext('2d');
  return ['am-genre', 'am-provider'].map(id => {
    const field = document.getElementById(id);
    const style = getComputedStyle(field);
    const rect = field.getBoundingClientRect();
    ctx.font = style.fontWeight + ' ' + style.fontSize + ' ' + style.fontFamily;
    const available = field.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const clipped = [...field.options].filter(o => ctx.measureText(o.textContent).width > available).map(o => o.textContent);
    return { id, clipped, right: rect.right, left: rect.left, top: rect.top, height: rect.height,
      inset: parseFloat(style.paddingRight), arrow: style.appearance === 'none' && style.backgroundImage.includes('chevron.svg') };
  });
}

app.whenReady().then(async () => {
  assert.ok(fs.existsSync(path.join(publicDir, 'index.html')), 'Prima esegui npm run ' + (windows ? 'build:windows' : preview ? 'build:preview:mac' : 'build:mac'));
  const isolated = session.fromPartition('filter-layout-test');
  const anime = new Map();
  isolated.protocol.handle('https', async request => {
    const { hostname, pathname, searchParams } = new URL(request.url);
    if (hostname === 'preview.invalid' && pathname.startsWith('/api/')) {
      if (pathname === '/api/preview-browse' && searchParams.get('section') === 'novita' &&
          searchParams.get('type') === 'tv' && searchParams.get('source') === 'streamingcommunity') {
        return Response.json({ source: 'streamingcommunity', ok: true, items: titles.filter(item => item.type === 'tv') });
      }
      if (pathname === '/api/watchlist' || pathname.startsWith('/api/watchlist/')) {
        if (request.method === 'POST') {
          const item = await request.json();
          const key = item.source === 'unity' ? 'unity:' + item.id : 'saturn:' + item.slug;
          anime.set(key, { ...item, key, animeId: item.id, animeSlug: item.slug });
        }
        if (request.method === 'DELETE') anime.delete(decodeURIComponent(pathname.split('/').pop()));
        return Response.json({ items: [...anime.values()] });
      }
      return Response.json(fixture(pathname, searchParams.get('source')));
    }
    const file = path.resolve(publicDir, pathname === '/' ? 'index.html' : '.' + pathname);
    const type = mime[path.extname(file)];
    if (hostname !== 'preview.invalid' || !type || !file.startsWith(publicDir + path.sep) || !fs.existsSync(file)) {
      return new Response('', { status: 404 });
    }
    // Usa il codice reale del pannello, simulando solo il bridge IPC senza richieste a GitHub.
    const body = pathname === '/anymine/online.js'
      ? '(' + installViewer + ')();\n' + fs.readFileSync(file, 'utf8') : pathname === '/app-updates.js' && !preview
      ? `window.anyMineUpdates = {
          status: async () => ({ phase: 'available', current: '0.7.1', version: '1.0.0' }),
          onStatus: () => () => {}
        };\n` + fs.readFileSync(file, 'utf8') : fs.readFileSync(file);
    return new Response(body, { headers: { 'Content-Type': type + ';charset=utf-8' } });
  });
  const win = new BrowserWindow({ show: false, webPreferences: { session: isolated, backgroundThrottling: false } });
  try {
    await win.loadURL('https://preview.invalid/' + (preview ? '?preview=anymine' : ''));
    const wc = win.webContents;
    const read = fn => wc.executeJavaScript('(' + fn + ')()');
    const click = selector => wc.executeJavaScript('document.querySelector(' + JSON.stringify(selector) + ').click()');
    const waitFor = selector => wc.executeJavaScript(`new Promise((resolve, reject) => {
      const start = performance.now();
      function check() {
        if (document.querySelector(${JSON.stringify(selector)})) return resolve(true);
        if (performance.now() - start > 3000) return reject(new Error('Elemento mancante: ' + ${JSON.stringify(selector)}));
        requestAnimationFrame(check);
      }
      check();
    })`);
    await waitFor('#am-online .ranked .am-catalog-card');
    const activeSources = () => read(() => ['tv', 'film'].map(type => window.anyDomains.enabledSources(type)));
    const tv = '#any-playback-source [data-type="tv"]';
    const film = '#any-playback-source [data-type="film"]';
    const euro = '#any-domains [data-provider="eurostreaming"]';
    const community = '#any-domains [data-provider="streamingcommunity"]';
    const closeSources = '#any-domains [data-action="close"]';
    const swap = '#any-domains [data-action="swap"]';
    const single = [['streamingcommunity'], ['streamingcommunity']];
    const both = [['eurostreaming', 'streamingcommunity'], ['streamingcommunity']];
    assert.deepEqual(await activeSources(), single);
    assert.ok(await read(() => window.anyCatalog.entries('tv').length > 0));
    const news = '#am-browse [data-section="novita"]';
    for (const hub of ['all', 'tv']) {
      if (hub === 'tv') await click('#nav [data-hub="tv"]');
      await waitFor(news);
      await click(news);
      await waitFor('#am-online .am-archive .am-catalog-card');
      assert.equal(await read(() => document.querySelectorAll('#am-online .am-archive .am-catalog-card').length), 5);
      await click('#am-browse [data-section="home"]');
    }
    await click('#nav [data-hub="film"]');
    assert.equal(await read(() => !!document.querySelector('#am-browse [data-section="novita"]')), false);
    await click('#nav [data-hub="all"]');
    console.log('Novità serie TV in Home e Serie TV con la sola StreamingCommunity.');
    await click('#source-open');
    await waitFor('#any-domains[open]');
    assert.equal(await read(() => document.querySelectorAll('#any-playback-source input').length), 0);
    await click(community);
    assert.deepEqual(await read(() => Array.from(document.querySelectorAll('#any-playback-source input'), e => e.checked)), [true, true]);
    await click(tv);
    assert.deepEqual(await activeSources(), [[], ['streamingcommunity']]);
    await click(euro);
    assert.deepEqual(await read(() => [...document.querySelectorAll('#any-playback-source input')].map(e => e.dataset.type)), ['tv']);
    assert.equal(await read(() => document.querySelector('#any-playback-source input').checked), false);
    await click(tv);
    await click(community);
    await waitFor('#any-addresses .ad-address');
    await read(() => Promise.all(Array.from(document.querySelectorAll('#any-domains .ad-logo'), image => image.decode())));
    assert.equal(await read(() => document.querySelectorAll('#any-domains .ad-logo').length), 4);
    assert.deepEqual(await read(() => Array.from(document.querySelectorAll('#any-playback-source input'), e => e.checked)), [false, true]);
    const priorityVisible = () => read(() => document.querySelector('#any-domains .ad-priority').getClientRects().length > 0);
    assert.equal(await priorityVisible(), false);
    await click(film);
    assert.deepEqual(await activeSources(), [['eurostreaming'], []]);
    assert.equal(await read(() => window.anyCatalog.entries('film').length), 0);
    await click(film);
    await click(tv);
    assert.deepEqual(await activeSources(), both);
    assert.equal(await priorityVisible(), true);
    await click(swap);
    assert.deepEqual(await activeSources(), [['streamingcommunity', 'eurostreaming'], ['streamingcommunity']]);
    await click(swap);
    await click(euro);
    await click(tv);
    assert.deepEqual(await activeSources(), [['streamingcommunity'], ['streamingcommunity']]);
    await click(tv);
    await click(swap);
    await click(closeSources);
    await waitFor('#am-online .ranked [data-rank="10"]');
    assert.deepEqual(await activeSources(), both);
    console.log('Loghi, fonti per sezione e priorità TV verificati.');
    const saved = (selector, active) => waitFor(selector + '[aria-pressed="' + active + '"] use[href="/icons.svg#heart' +
      (active ? '-filled' : '') + '"]');
    const banner = '#am-lead [data-spot="save"]';
    const card = '#am-online .ranked .am-poster-item:first-child .am-heart';
    for (const type of ['film', 'tv']) {
      await click('#nav [data-hub="' + type + '"]');
      await saved(banner, false);
      await click(banner);
      await saved(card, true);
      await saved('#am-saved .am-heart', true);
      await click(card);
      await saved(banner, false);
      await waitFor('#am-saved:empty');
      await click('#am-lead [data-spot="open"]');
      await waitFor('#view-catalog:not(.hidden) #am-card-play');
      await click('#am-card-favorite');
      await saved(banner, true);
      await saved(card, true);
      await click('#am-card-back');
      await click('#am-saved .am-heart');
      await saved(banner, false);
      await saved(card, false);
      await click(card);
      await saved(banner, true);
      await click('#am-lead [data-spot="next"]');
      await saved(banner, false);
      await click('#am-lead [data-spot="prev"]');
      await saved(banner, true);
      assert.deepEqual(await read(() => [...document.querySelectorAll('#am-saved .am-catalog-card')].map(c => c.title)),
        [type === 'film' ? 'Titolo 2' : 'Titolo 1']);
    }
    await click('#nav [data-view="home"]');
    const animeBanner = '#hero [data-spot="save"]';
    const episode = '#latest-row .card:first-child .fav-btn';
    await saved(animeBanner, false);
    await click(animeBanner);
    await saved(episode, true);
    await saved('#anime-saved-row .fav-btn', true);
    await click('#anime-saved-row .fav-btn');
    await saved(animeBanner, false);
    await saved(episode, false);
    await click(episode);
    await saved(animeBanner, true);
    await click('#nav [data-hub="all"]');
    await saved('#am-anime .am-poster-item:first-child .am-heart', true);
    await click('[data-view="watchlist"]');
    await waitFor('#watchlist-grid .fav-btn');
    assert.deepEqual(await read(() => [...document.querySelectorAll('#view-watchlist .am-heading h2')]
      .map(h => h.textContent).filter(text => ['Anime', 'Film', 'Serie TV'].includes(text))), ['Anime', 'Film', 'Serie TV']);
    await click('#watchlist-grid .fav-btn');
    await saved(animeBanner, false);
    await saved(episode, false);
    await saved('#am-anime .am-poster-item:first-child .am-heart', false);
    await click('#nav [data-hub="tv"]');
    await saved(banner, true);
    await click('[data-view="watchlist"]');
    await click('#am-favorites .am-heart');
    await click('#am-favorites .am-heart');
    await saved(banner, false);
    await saved(card, false);
    await waitFor('#am-saved:empty');
    await click('#nav [data-hub="all"]');
    console.log('Cuori sincronizzati fra banner, schede e preferiti di Anime, Film e Serie TV.');
    if (process.argv.includes('--favorites')) return;
    await waitFor('.nav-tools #nav-downloads.has-activity:not([hidden])');
    if (preview) await waitFor('#am-local #am-examples .am-tile');
    else {
      await waitFor('.nav-tools #update-open.has-update:not([hidden])');
      assert.equal(await read(() => Boolean(window.anyLibrary ||
        document.querySelector('#am-local, #am-examples, #view-sample, #am-personal .am-tile'))), false);
      await click('#update-open');
      await waitFor('#update-dialog[open] #update-action:not([hidden])');
      assert.match(await read(() => document.getElementById('update-status').textContent), /1\.0\.0/);
      await click('#update-close');
    }
    const detailReady = '#view-catalog:not(.hidden) #am-card-play';
    async function checkDetail(type) {
      const rank = type === 'film' ? '2' : '1';
      const offset = await read(() => {
        const scroller = scrollContainer();
        const strip = document.querySelector('#am-online .ranked .am-posters');
        scroller.scrollTop = 90;
        strip.scrollLeft = 64;
        return [scroller.scrollTop, strip.scrollLeft];
      });
      await click('#am-online .ranked [data-rank="' + rank + '"]');
      await waitFor(detailReady);
      assert.deepEqual(await read(checkDetailLayout), { visible: true, title: 'Titolo ' + rank, type,
        width: true, layout: true, plot: true, genres: 2, credits: 3,
        providers: type === 'tv' ? ['Eurostreaming', 'StreamingCommunity'] : ['StreamingCommunity'], episodes: type === 'film' ? 0 : 2 });
      assert.equal(await read(() => document.activeElement.id), 'am-card-back');
      await click('#am-plot-more');
      assert.ok(await read(() => document.getElementById('am-card-plot').textContent.length > 300));
      if (type === 'tv') {
        await read(() => {
          const field = document.querySelector('#am-episode-picker select');
          field.value = '2';
          field.dispatchEvent(new Event('change'));
        });
        assert.equal(await read(() => document.querySelectorAll('#am-episode-picker .ep-cell').length), 1);
        assert.match(await read(() => document.getElementById('am-card-play').textContent), /S2 E1/);
        assert.equal(await read(() => document.querySelector('#am-detail-hero .series-source').textContent), 'StreamingCommunity');
      }
      await click('#am-card-back');
      assert.equal(await read(() => document.activeElement.dataset.rank), rank);
      assert.deepEqual(await read(() => [scrollContainer().scrollTop,
        document.querySelector('#am-online .ranked .am-posters').scrollLeft]), offset);
    }
    for (const width of widths) {
      win.setContentSize(width, 778);
      // Il processo di rendering può ricevere il resize dopo più di due frame.
      const actualWidth = await wc.executeJavaScript(`new Promise(resolve => {
        const start = performance.now();
        function measureWidth() {
          if (innerWidth === ${width} || performance.now() - start > 3000) return resolve(innerWidth);
          requestAnimationFrame(measureWidth);
        }
        requestAnimationFrame(measureWidth);
      })`);
      assert.equal(actualWidth, width);
      await read(() => window.anyDomains.open('streamingcommunity'));
      const clippedSources = await read(() => {
        const dialog = document.querySelector('#any-domains');
        const nodes = dialog.querySelectorAll('[data-provider], [data-playback], .ad-priority button, .ad-heading, .ad-host, .ad-entry');
        return [dialog, ...nodes].filter(node => node.scrollWidth > node.clientWidth + 1)
          .map(node => node.className || node.tagName);
      });
      assert.deepEqual(clippedSources, [], 'Impostazioni delle fonti tagliate a ' + width + ' px');
      await click(closeSources);
      if ([1340, 900, 600, 360].includes(width)) {
        await checkDetail('film');
        await checkDetail('tv');
      }
      const [genre, provider] = await read(measure);
      for (const field of [genre, provider]) {
        assert.deepEqual(field.clipped, [], field.id + ' taglia il testo a ' + width + ' px');
        assert.ok(field.arrow && field.inset >= 30 && field.height >= 36, field.id + ' a ' + width + ' px');
      }
      assert.equal(genre.top, provider.top);
      assert.equal(genre.height, provider.height);
      assert.ok(genre.left >= 0 && provider.left - genre.right >= 8 && provider.right <= width);
      checkRanks(await read(ranking), 'all');
      const clipped = await read(() => [...document.querySelectorAll('#am-online .am-catalog-card')].filter(card => {
        const cover = card.querySelector('.am-cover').getBoundingClientRect();
        const badge = card.querySelector('.am-provider-overlay .badge');
        if (!badge || !badge.classList.contains('streamingcommunity')) return true;
        const b = badge.getBoundingClientRect();
        const number = card.dataset.rank && getComputedStyle(card, '::before');
        return b.width === 0 || badge.scrollWidth > badge.clientWidth + 1 ||
          b.left < cover.left || b.right > cover.right || b.bottom > cover.bottom ||
          (number && b.top < card.getBoundingClientRect().bottom - parseFloat(number.bottom) + 2);
      }).map(card => card.title));
      assert.deepEqual(clipped, [], 'Fonte sovrapposta o tagliata a ' + width + ' px');
      const buttons = await read(navigation);
      assert.equal(buttons.length, preview ? 10 : 11, 'Logo, quattro sezioni e strumenti a ' + width + ' px');
      for (const [i, button] of buttons.entries()) {
        const { name, left, right, top, bottom, clipped } = button;
        assert.ok(!clipped && left >= 0 && right <= width && right - left >= 32 && bottom - top >= 36,
          name + ' tagliato a ' + width + ' px');
        for (const other of buttons.slice(i + 1)) {
          assert.ok(right <= other.left || left >= other.right || bottom <= other.top || top >= other.bottom,
            name + ' si sovrappone a ' + other.name + ' a ' + width + ' px');
        }
      }
    }
    const old = await read(() => {
      const item = { type: 'tv', source: 'eurostreaming', title: 'Esempio (Serie TV)', detailPath: '/esempio/' };
      const card = window.anyCatalogItems.merge([{ type: 'tv', source: 'streamingcommunity', year: 2026,
        title: 'Esempio', detailPath: '/it/titles/1-esempio' }, item])[0];
      const catalog = window.anyCatalog;
      const source = catalog.card(card).querySelector('.am-provider-overlay .badge').textContent;
      const filtered = catalog.card(card, false, false, 'streamingcommunity').querySelector('.am-provider-overlay .badge').textContent;
      catalog.toggle(item);
      const saved = catalog.isSaved(card);
      catalog.toggle(card);
      return [source, filtered, saved, catalog.isSaved(item)];
    });
    assert.deepEqual(old, ['Eurostreaming', 'StreamingCommunity', true, false]);
    await read(() => window.anyCatalog.open({ type: 'film', title: 'Senza trama', source: 'streamingcommunity' }));
    await waitFor(detailReady);
    assert.deepEqual(await read(() => [document.querySelector('#am-detail-hero h2').textContent,
      !!document.querySelector('#am-card-plot'), document.querySelector('.am-credits dd').textContent]),
      ['Informazioni', false, 'Giulia Rossi']);
    await click('#am-card-back');
    // La scheda è la stessa per suggerimenti, risultati completi e preferiti.
    await click('#search-open');
    await read(() => {
      const input = document.getElementById('gq');
      input.value = 'Titolo 2';
      input.dispatchEvent(new Event('input'));
    });
    await waitFor('#search-dialog[open] .am-search-live .gq-item');
    await click('.am-search-live .gq-item');
    await waitFor(detailReady);
    await click('#am-card-favorite');
    await click('#am-card-back');
    await waitFor('#search-dialog[open] .am-search-live .gq-item');
    assert.equal(await read(() => document.getElementById('gq').value), 'Titolo 2');
    await read(() => document.getElementById('search-form').requestSubmit());
    await waitFor('#am-results .am-catalog-card');
    await click('#am-results .am-catalog-card');
    await waitFor(detailReady);
    await read(() => window.anyMineBack());
    await waitFor('#view-search:not(.hidden) #am-results .am-catalog-card');
    assert.equal(await read(() => document.activeElement.title), 'Titolo 2');
    await click('[data-view="watchlist"]');
    await waitFor('#am-favorites .am-catalog-card');
    await click('#am-favorites .am-catalog-card');
    await waitFor(detailReady);
    await click('#am-card-favorite');
    await click('#am-card-back');
    assert.equal(await read(() => document.querySelectorAll('#am-favorites .am-catalog-card').length), 0);
    await click('#nav [data-hub="all"]');
    for (const type of ['film', 'tv', 'all']) {
      await click('#nav [data-hub="' + type + '"]');
      checkRanks(await read(ranking), type);
    }
    if (!preview) {
      await click('[data-view="watchlist"]');
      await waitFor('#view-watchlist:not(.hidden) #watchlist-empty:not(.hidden)');
      assert.equal(await read(() => document.getElementById('am-favorites').childElementCount), 0);
      await click('[data-view="history"]');
      await waitFor('#view-history:not(.hidden) #history-empty:not(.hidden)');
      assert.equal(await read(() => document.getElementById('history-list').childElementCount), 0);
    }
    await read(() => {
      const item = window.anyCatalog.entries('tv')[0];
      window.anyProgress.save(item, { season: 2, episode: 1, position: 72, duration: 1500 });
    });
    await click('[data-view="history"]');
    await waitFor('#history-list [data-am-key]');
    await click('#history-list [data-am-key]');
    await waitFor(detailReady);
    assert.match(await read(() => document.getElementById('am-card-play').textContent), /Riprendi.*S2 E1/);
    await click('#am-card-back');
    assert.equal(await read(() => document.activeElement.matches('#history-list [data-am-key]')), true);
    await click('#nav [data-hub="all"]');
    await waitFor('#am-personal .am-tile[data-type="tv"]');
    await click('#am-personal .am-tile[data-type="tv"]');
    await waitFor(detailReady);
    assert.match(await read(() => document.getElementById('am-card-play').textContent), /Riprendi.*S2 E1/);
    await click('#am-card-back');

    // Il comando X deve conservare il punto di ripresa e rispettare la sezione.
    await read(() => {
      const item = window.anyCatalog.entries('film')[0];
      window.anyProgress.save(item, { season: 1, episode: 1, position: 240, duration: 5400 });
      window.anyMine.refreshResume();
    });
    const resumeCount = () => read(() => [...document.querySelectorAll('#am-personal .am-resume .am-tile')]
      .map(tile => tile.dataset.type).sort());
    const hide = '#am-personal [data-action="hide"]';
    for (const type of ['film', 'tv']) {
      await click('#nav [data-hub="' + type + '"]');
      await waitFor(hide);
      assert.deepEqual(await resumeCount(), [type]);
      const tools = await read(() => {
        const card = document.querySelector('#am-personal .am-resume');
        const cover = card.querySelector('.am-thumb').getBoundingClientRect();
        return [...card.querySelectorAll('.tool-btn')].map(button => {
          const rect = button.getBoundingClientRect();
          return { action: button.dataset.action, visible: getComputedStyle(button.parentElement).opacity === '1' &&
            rect.width >= 28 && rect.height >= 28 && rect.right <= cover.right && rect.left >= cover.left &&
            rect.top >= cover.top && rect.bottom <= cover.bottom };
        });
      });
      assert.deepEqual(tools, [{ action: 'watched', visible: true }, { action: 'hide', visible: true }]);
      await click(hide);
      assert.deepEqual(await resumeCount(), []);
      await click('#toast .toast-action');
      assert.deepEqual(await resumeCount(), [type]);
    }
    await click('#nav [data-hub="all"]');
    assert.deepEqual(await resumeCount(), ['film', 'tv']);
    await click('#am-personal .am-resume:has([data-type="film"]) [data-action="hide"]');
    assert.deepEqual(await resumeCount(), ['tv']);
    await win.loadURL(wc.getURL());
    assert.deepEqual(await activeSources(), both, 'Preferenze per sezione perse dopo il riavvio');
    await waitFor('#am-online .ranked [data-rank="10"]');
    await waitFor('#am-personal .am-tile[data-type="tv"]');
    assert.deepEqual(await resumeCount(), ['tv']);
    assert.equal(await read(() => window.anyProgress.resumeFor(window.anyCatalog.entries('film')[0]).record.position), 240);
    await click('[data-view="history"]');
    await waitFor('#history-list [data-am-key]');
    assert.equal(await read(() => document.querySelectorAll('#history-list [data-am-key]').length), 2);
    await click('#nav [data-hub="all"]');
    await click('#am-online .ranked .am-heart');
    assert.equal(await read(() => document.querySelector('#am-online .ranked .am-heart').getAttribute('aria-pressed')), 'true');
    await click('#am-online .ranked .am-heart');
    assert.equal(await read(() => window.anyCatalog.favorites().length), 0);
    console.log('Continua a guardare, annullamento, cronologia, riavvio e preferiti rapidi verificati.');
    await read(() => window.anyCatalog.open({ type: 'tv', title: 'Serie lunga', source: 'streamingcommunity' }));
    await waitFor(detailReady);
    await waitFor('#am-episode-jump:not(.hidden)');
    await read(() => {
      document.getElementById('am-episode-number').value = '26';
      document.getElementById('am-episode-jump').requestSubmit();
    });
    assert.equal(await read(() => document.activeElement.dataset.catalogEpisode), '1-26');
    assert.equal(await read(() => document.querySelectorAll('#am-related .am-catalog-card').length), 5);
    await click('#am-related .am-catalog-card');
    await waitFor(detailReady);
    await click('#am-card-back');
    await waitFor('#am-episode-jump:not(.hidden)');
    await click('#am-card-back');
    await click('#am-lead [data-spot="open"]');
    await waitFor(detailReady);
    await click('#am-card-back');
    await click('#nav-downloads');
    await waitFor('#view-downloads:not(.hidden) [data-dl-id="prova"]');
    await click('#nav [data-view="home"]');
    await waitFor('#view-home:not(.hidden) #hero.am-spotlight .as-copy h1');
    const hero = await read(() => {
      const root = document.querySelector('#hero.am-lead.am-spotlight');
      const title = root.querySelector('h1').textContent;
      const actions = [...root.querySelectorAll('.am-actions button')].map(button => button.dataset.spot);
      root.querySelector('[data-spot="next"]').click();
      const anime = getComputedStyle(root.querySelector('h1'));
      const home = getComputedStyle(document.querySelector('#am-lead.am-spotlight h1'));
      return { title, actions, next: root.querySelector('h1').textContent,
        sameFont: ['fontFamily', 'fontSize', 'fontWeight', 'letterSpacing'].every(key => anime[key] === home[key]) };
    });
    assert.deepEqual(hero, { title: 'Anime 1', actions: ['play', 'open', 'save'], next: 'Anime 2', sameFont: true });
    // La ricerca della nuova fonte può omettere l'anno. Una volta verificata
    // la scheda, deve riconoscere anche un preferito senza percorso comune.
    await read(() => {
      const item = { type: 'tv', title: 'Ritorno a casa', year: 2026, source: 'altadefinizione',
        detailPath: '/serie-tv/18-ritorno-a-casa-streaming.html' };
      window.anyCatalog.importData([item]);
      window.anyProgress.importData([{ item, records: [
        { season: 1, episode: 2, position: 161, duration: 2410, updatedAt: 500 },
      ] }]);
      window.anyCatalog.open({ type: 'tv', title: item.title, source: 'streamingcommunity',
        detailPath: '/it/titles/156-ritorno-a-casa' });
    });
    await waitFor(detailReady);
    assert.equal(await read(() => document.getElementById('am-card-favorite').getAttribute('aria-pressed')), 'true');
    assert.match(await read(() => document.getElementById('am-card-play').textContent), /Riprendi.*S1 E2/);
    console.log('Recupero di preferiti e puntata da una ricerca senza anno verificato.');
    console.log('Menu, barra con download' + (preview ? '' : ' e aggiornamenti') + ' e Top 10 verificati a ' + widths.length + ' larghezze, da 360 a 1340 px.');
    console.log('Schede Film e Serie TV, stagioni, ricerca, preferiti, coda download e vetrina Anime verificate offline.');
  } finally { win.destroy(); }
}).then(() => app.quit(), error => { console.error(error); app.exit(1); });
