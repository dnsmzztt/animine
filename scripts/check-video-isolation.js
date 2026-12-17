'use strict';

// Electron esegue tutto in memoria su due origini .invalid, senza aprire il profilo utente.
// Aggiungi --bundle per caricare le funzioni dall'app Mac già compilata.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { app, BrowserWindow, session } = require('electron');
const root = path.resolve(__dirname, '..', process.argv.includes('--bundle') ? 'dist/AnyMine.app/Contents/Resources/app' : '');
const { focusEmbed, controlVideo, sizeVideo, isolateSurface } = require(path.join(root, 'desktop/media-surface'));
if (process.platform === 'darwin') app.setActivationPolicy('prohibited');
app.commandLine.appendSwitch('disable-background-networking');

// Chromium scrive ancora sul disco mentre esce. Rimuovi solo il profilo generato
// per il figlio, dopo la sua uscita, anche se una delle verifiche è fallita.
function launch() {
  const { spawnSync } = require('node:child_process');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'anymine-isolation-'));
  let code = 1;
  try {
    const child = spawnSync(process.execPath, [__filename, ...process.argv.slice(2), '--video-test-child'], {
      env: { ...process.env, ANYMINE_VIDEO_TEST_ROOT: profile }, stdio: 'inherit', timeout: 35000,
    });
    if (child.error) throw child.error;
    code = child.status ?? 1;
  } finally {
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
  app.exit(code);
}

// WebM VP8 sintetico verde, 90 secondi. Creato una volta con ffmpeg -f lavfi -i
// color=c=0x16b958:s=64x36:r=1/10:d=90 -an -c:v libvpx -g 1 -map_metadata -1 verde.webm
const green = 'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAS5EU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHGTbuM' +
  'U6uEElTDZ1OsggEjTbuMU6uEHFO7a1OsggQQ7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' +
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmoCrXsYMPQkBNgIRMYXZmV0GETGF2ZkSJiED1+QAAAAAAFlSua9iu' +
  'AQAAAAAAAE/XgQFzxYgAAAAAAAAAAZyBACK1nIN1bmSIgQCGhVZfVlA4g4EBI+ODhQJUC+QA4JCwgUC6gSSagQJVsIRVuYEBVe6BAOwBAAAAAAAA' +
  'AgAAElTDZ9Bzc81jwItjxYgAAAAAAAAAAWfImEWjh0VOQ09ERVJEh4tMYXZjIGxpYnZweGfIoUWjiERVUkFUSU9ORIeTMDA6MDE6MzAuMDAwMDAw' +
  'MDAwAB9DtnXB54EAo7yBAACAEAMAnQEqQAAkAAEHCIWFiJmEiAWCAnWqAgbmPMIKY2eFgP7Lt/+A3XxbTL/8OU/8OU/8OU/4X8AfQ7Z1xeeCJxCj' +
  'v4EAAIBQAwCdASpAACQAAEcIhYWImYSIAgICdaoD+AIHCNzCCmNnhYD+34A/87BsS7Xjn/++QP3yB++QP/e/4B9DtnXF54JOIKO/gQAAgFADAJ0B' +
  'KkAAJAAARwiFhYiZhIgCAgJ1qgP4AgcI3MIKY2eFgP7fgD/zsGxLteOf/75A/fIH75A/97/gH0O2dcXngnUwo7+BAACAUAMAnQEqQAAkAABHCIWF' +
  'iJmEiAICAnWqA/gCBwjcwgpjZ4WA/t+AP/OwbEu145//vkD98gfvkD/3v+AfQ7Z1xeeCnECjv4EAAIBQAwCdASpAACQAAEcIhYWImYSIAgICdaoD' +
  '+AIHCNzCCmNnhYD+34A/87BsS7Xjn/++QP3yB++QP/e/4B9DtnXF54LDUKO/gQAAgFADAJ0BKkAAJAAARwiFhYiZhIgCAgJ1qgP4AgcI3MIKY2eF' +
  'gP7fgD/zsGxLteOf/75A/fIH75A/97/gH0O2dcXngupgo7+BAACAUAMAnQEqQAAkAABHCIWFiJmEiAICAnWqA/gCBwjcwgpjZ4WA/t+AP/OwbEu1' +
  '45//vkD98gfvkD/3v+AfQ7Z1xueDARFwo7+BAACAUAMAnQEqQAAkAABHCIWFiJmEiAICAnWqA/gCBwjcwgpjZ4WA/t+AP/OwbEu145//vkD98gfv' +
  'kD/3v+AfQ7Z1xueDATiAo7+BAACAUAMAnQEqQAAkAABHCIWFiJmEiAICAnWqA/gCBwjcwgpjZ4WA/t+AP/OwbEu145//vkD98gfvkD/3v+AcU7tr' +
  'QKO7j7OBALeK94EB8YIBePCBA7uQs4InELeK94EB8YIBvvCBBLuQs4JOILeK94EB8YICCPCBBLuQs4J1MLeK94EB8YICUvCBBLuQs4KcQLeK94EB' +
  '8YICnPCBBLuQs4LDULeK94EB8YIC5vCBBLuQs4LqYLeK94EB8YIDMPCBBLuRs4MBEXC3iveBAfGCA3rwgQW7kbODATiAt4r3gQHxggPF8IEF';
const host = 'https://catalogo.invalid/';
const embed = 'https://lettore.invalid/123/1/2';
const frameSelector = 'iframe[data-anymine-embed]';
const videoSelector = 'video[data-anymine-video]';
const html = content => new Response('<!doctype html><body><main id="box">' + content + '</main></body>',
  { headers: { 'Content-Type': 'text/html;charset=utf-8' } });
const call = (fn, ...args) => '(' + fn + ')(...' + JSON.stringify(args) + ')';

async function waitFor(check, what) {
  const end = Date.now() + 7000;
  while (!await check()) {
    if (Date.now() > end) throw new Error('Tempo scaduto, ' + what);
    await sleep(50);
  }
}

// Queste funzioni vengono eseguite nel documento della pagina e in quello del video.
function intrusion() {
  const css = 'display:block!important;visibility:visible!important;position:fixed!important;inset:0!important;' +
    'width:100vw!important;height:100vh!important;background:magenta!important;z-index:2147483647!important';
  const style = document.createElement('style');
  style.textContent = 'html::before,body::after,main::after,dialog::backdrop{content:"Pubblicità"!important;' + css + '}';
  document.head.append(style);
  window.strengthen = () => { style.textContent = style.textContent.replace('main::after', '#box::after'); };
  const added = [];
  for (const tag of ['aside', 'iframe', 'dialog', 'section']) {
    const node = document.createElement(tag);
    node.className = 'intruso';
    node.style.cssText = css;
    if (tag === 'iframe') node.srcdoc = '<body style="background:red">Pagina estranea</body>';
    else node.textContent = 'Pubblicità';
    if (tag === 'section') node.popover = 'manual';
    (tag === 'aside' ? document.querySelector('#box') : document.body).append(node);
    if (tag === 'dialog') node.showModal();
    if (tag === 'section') node.showPopover();
    added.push(node);
  }
  // Anche un elemento già nascosto può tentare di tornare davanti al video.
  setTimeout(() => { for (const node of added) node.style.cssText = css; }, 250);
}

function inspect(selector) {
  const target = document.querySelector(selector);
  const rect = target.getBoundingClientRect();
  const overlays = [...document.querySelectorAll('.intruso')];
  const pseudo = [['html', '::before'], ['body', '::after'], ['#box', '::after']].filter(([node, rule]) => {
    const css = getComputedStyle(document.querySelector(node), rule);
    return css.display !== 'none' && css.visibility === 'visible' && !['none', 'normal'].includes(css.content);
  });
  return { same: target === window.reference, width: rect.width, height: rect.height,
    visible: getComputedStyle(target).visibility === 'visible', count: overlays.length,
    leaked: overlays.filter(node => getComputedStyle(node).display !== 'none').map(node => node.tagName), pseudo };
}

async function verify(wc, frame, width, height, stage, count = 4) {
  const image = await wc.capturePage();
  assert.ok(!image.isEmpty(), stage);
  // Chromium può produrre minime variazioni YUV/RGB. Ogni pixel deve restare verde.
  const data = image.toBitmap();
  let foreign = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 1] < 145 || data[i] > 125 || data[i + 2] > 80 || data[i + 3] !== 255) foreign++;
  }
  for (const [view, selector] of [[wc.mainFrame, frameSelector], [frame, videoSelector]]) {
    const info = await view.executeJavaScript(call(inspect, selector));
    assert.deepEqual(info, { same: true, width, height, visible: true, count, leaked: [], pseudo: [] },
      stage + ', ' + selector + ', pixel esterni ' + foreign + ' · ' + JSON.stringify(info));
  }
  assert.equal(foreign, 0, stage + ', pixel esterni al video. BGRA iniziale ' + data.subarray(0, 4).toString('hex'));
}

async function run() {
  const isolated = session.fromPartition('video-isolation');
  let loads = 0;
  isolated.protocol.handle('https', request => {
    if (request.url === host) return html('<iframe src="' + embed + '"></iframe>');
    if (request.url === embed) {
      loads++;
      return html('<video class="jw-video" controls muted playsinline preload="auto" src="data:video/webm;base64,' + green + '"></video>');
    }
    return new Response('', { status: 404 });
  });
  const win = new BrowserWindow({ show: false, useContentSize: true, width: 640, height: 360,
    webPreferences: { session: isolated, sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  try {
    await win.loadURL(host);
    const wc = win.webContents;
    const frame = wc.mainFrame.frames.find(candidate => candidate.url === embed);
    assert.ok(frame, 'Iframe del video mancante');
    await waitFor(() => frame.executeJavaScript('document.querySelector("video").readyState >= 2'), 'video non pronto');
    await wc.executeJavaScript('window.reference = document.querySelector("iframe"); true');
    await frame.executeJavaScript('window.reference = document.querySelector("video"); true');
    const guard = call(focusEmbed, embed) + ' && ' + call(isolateSurface, frameSelector);
    assert.equal(await wc.executeJavaScriptInIsolatedWorld(121, [{ code: guard }]), true);
    const control = (action, value) => frame.executeJavaScript(call(controlVideo, action, value, 0, 90, false), true);
    assert.equal((await control('play')).duration, 90);
    assert.equal(await frame.executeJavaScript(call(isolateSurface, videoSelector)), true);
    await frame.executeJavaScript(call(sizeVideo, null));
    await waitFor(async () => (await control('state')).position > 0, 'la riproduzione non avanza');
    await control('volume', 0.42);
    await control('speed', 1.25);
    await sleep(180);
    await verify(wc, frame, 640, 360, 'Prima degli annunci', 0);
    const before = await control('state');
    await Promise.all([wc.executeJavaScript(call(intrusion)), frame.executeJavaScript(call(intrusion))]);
    await sleep(1050);
    await verify(wc, frame, 640, 360, 'Dopo un secondo');
    const after = await control('state');
    assert.ok(!after.paused && after.position > before.position);
    assert.equal(after.volume, 0.42);
    assert.equal(await frame.executeJavaScript('window.reference.playbackRate'), 1.25);
    // Una regola con id è più specifica dei selettori generici sugli pseudo-elementi.
    await Promise.all([wc.executeJavaScript('strengthen()'), frame.executeJavaScript('strengthen()')]);
    win.setContentSize(800, 450);
    await waitFor(() => frame.executeJavaScript('innerWidth === 800 && innerHeight === 450'), 'dimensioni dopo il resize');
    await frame.executeJavaScript(call(sizeVideo, { left: 0, top: 0, width: 800, height: 450 }));
    await sleep(200);
    await verify(wc, frame, 800, 450, 'Dopo il ridimensionamento');
    assert.equal((await control('pause')).paused, true);
    assert.equal((await control('play')).paused, false);
    // La sorgente può sostituire il filmato con un nodo creato in un ramo nascosto.
    await frame.executeJavaScript(`
      const branch = document.createElement('article');
      const replacement = document.createElement('video');
      replacement.className = 'jw-video';
      replacement.muted = true;
      replacement.src = window.reference.currentSrc;
      branch.append(replacement);
      document.body.append(branch);
      true;
    `);
    await waitFor(() => frame.executeJavaScript('replacement.readyState >= 2'), 'secondo video non pronto');
    assert.equal(await frame.executeJavaScript('branch.style.display'), 'none');
    await frame.executeJavaScript('window.reference.remove(); window.reference = replacement; true');
    assert.equal(await frame.executeJavaScript('replacement.getClientRects().length'), 0);
    assert.equal((await control('play')).duration, 90);
    assert.equal(await frame.executeJavaScript(call(isolateSurface, videoSelector)), true);
    await frame.executeJavaScript(call(sizeVideo, null));
    await waitFor(async () => (await control('state')).position > 0, 'il nuovo video non avanza');
    await sleep(220);
    await verify(wc, frame, 800, 450, 'Dopo la sostituzione del video');
    assert.equal(loads, 1, 'Il frame del video è stato ricaricato');
    console.log('Video isolato nella pagina e nell’iframe, comandi, ridimensionamento e cambio video verificati senza rete.');
  } finally { win.destroy(); }
}

if (process.argv.includes('--video-test-child')) {
  const profile = fs.mkdtempSync(path.join(process.env.ANYMINE_VIDEO_TEST_ROOT, 'session-'));
  app.setPath('userData', profile);
  app.setPath('sessionData', profile);
  app.whenReady().then(run).then(() => app.exit(0), error => {
    console.error(error);
    app.exit(1);
  });
} else {
  launch();
}
