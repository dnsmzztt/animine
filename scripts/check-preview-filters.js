'use strict';

// Verifica la build locale senza contattare i cataloghi né leggere il profilo dell'utente.
const { app, BrowserWindow, session } = require('electron');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const preview = process.argv.includes('--preview');
const publicDir = path.resolve(__dirname, '../dist', preview ? 'preview' : '', 'AnyMine.app/Contents/Resources/app/public');
const widths = [1340, 1280, 1279, 1070, 1051, 1010, 901, 900, 821, 820, 740, 696, 695, 600, 481, 480, 421, 420, 390, 360];
const mime = { '.css': 'text/css', '.svg': 'image/svg+xml', '.js': 'text/javascript', '.html': 'text/html', '.png': 'image/png' };
if (process.platform === 'darwin') app.setActivationPolicy('prohibited');

// Il primo film è secondo nella classifica mista, ma deve diventare primo nella sua sezione.
const titles = Array.from({ length: 10 }, (_, i) => ({
  rank: i + 1, title: 'Titolo ' + (i + 1), type: i % 2 ? 'film' : 'tv', sections: ['Top 10 titoli di oggi'],
}));

function fixture(pathname, source) {
  switch (pathname) {
    case '/api/preview-catalog': return { source, ok: true, items: source === 'altadefinizione' ? titles : [] };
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
  assert.ok(fs.existsSync(path.join(publicDir, 'index.html')), 'Prima esegui npm run ' + (preview ? 'build:preview:mac' : 'build:mac'));
  const isolated = session.fromPartition('filter-layout-test');
  isolated.protocol.handle('https', request => {
    const { hostname, pathname, searchParams } = new URL(request.url);
    if (hostname === 'preview.invalid' && pathname.startsWith('/api/')) {
      return Response.json(fixture(pathname, searchParams.get('source')));
    }
    const file = path.resolve(publicDir, pathname === '/' ? 'index.html' : '.' + pathname);
    const type = mime[path.extname(file)];
    if (hostname !== 'preview.invalid' || !type || !file.startsWith(publicDir + path.sep) || !fs.existsSync(file)) {
      return new Response('', { status: 404 });
    }
    // Usa il codice reale del pannello, simulando solo il bridge IPC senza richieste a GitHub.
    const body = pathname === '/app-updates.js' && !preview
      ? `window.aniMineUpdates = {
          status: async () => ({ phase: 'available', current: '0.7.0', version: '0.7.1' }),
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
    await waitFor('#am-online .ranked [data-rank="10"]');
    await waitFor('.nav-tools #nav-downloads.has-activity:not([hidden])');
    if (preview) await waitFor('#am-local #am-examples .am-tile');
    else {
      await waitFor('.nav-tools #update-open.has-update:not([hidden])');
      assert.equal(await read(() => Boolean(window.anyLibrary ||
        document.querySelector('#am-local, #am-examples, #view-sample, #am-personal .am-tile'))), false);
      await click('#update-open');
      await waitFor('#update-dialog[open] #update-action:not([hidden])');
      assert.match(await read(() => document.getElementById('update-status').textContent), /0\.7\.1/);
      await click('#update-close');
      await click('#am-online .ranked [data-rank="2"]');
      await waitFor('#am-card-dialog[open] #am-card-local:not([hidden])');
      await click('#am-card-close');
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
      const [genre, provider] = await read(measure);
      for (const field of [genre, provider]) {
        assert.deepEqual(field.clipped, [], field.id + ' taglia il testo a ' + width + ' px');
        assert.ok(field.arrow && field.inset >= 30 && field.height >= 36, field.id + ' a ' + width + ' px');
      }
      assert.equal(genre.top, provider.top);
      assert.equal(genre.height, provider.height);
      assert.ok(genre.left >= 0 && provider.left - genre.right >= 8 && provider.right <= width);
      checkRanks(await read(ranking), 'all');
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
    assert.deepEqual(hero, { title: 'Anime 1', actions: ['play', 'open'], next: 'Anime 2', sameFont: true });
    console.log('Menu, barra con download' + (preview ? '' : ' e aggiornamenti') + ' e Top 10 verificati a ' + widths.length + ' larghezze, da 360 a 1340 px.');
    console.log('Classifiche Film e Serie TV, coda download e vetrina Anime verificate offline.');
  } finally { win.destroy(); }
}).then(() => app.quit(), error => { console.error(error); app.exit(1); });
