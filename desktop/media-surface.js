'use strict';

// Queste funzioni vengono serializzate ed eseguite separatamente nei due frame.
// Non spostare l'iframe nel DOM: Chromium lo ricaricherebbe, perdendo la sessione.
function focusEmbed(absoluteUrl) {
  if (typeof absoluteUrl !== 'string' || !absoluteUrl.startsWith('https://')) return false;
  const frames = [...document.querySelectorAll('iframe')];
  const frame = frames.find(node => !node.hasAttribute('srcdoc') && node.src === absoluteUrl);
  if (!frame) return false;
  const marker = 'data-anymine-embed';
  for (const other of frames) {
    if (other !== frame && other.hasAttribute(marker)) other.removeAttribute(marker);
  }
  if (!frame.hasAttribute(marker)) frame.setAttribute(marker, '');
  const key = Symbol.for('anymine.embed.layout');
  if (!document.adoptedStyleSheets.includes(document[key])) {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync([
      'html,body{background:#000!important;overflow:hidden!important;margin:0!important}',
      'body,body *{visibility:hidden!important;pointer-events:none!important}',
      'html,body,body :has(iframe[data-anymine-embed]){display:block!important;transform:none!important;filter:none!important;contain:none!important;clip-path:none!important;opacity:1!important}',
      'iframe[data-anymine-embed]{display:block!important;visibility:visible!important;position:fixed!important;inset:0!important;width:100vw!important;height:100vh!important;max-width:none!important;max-height:none!important;margin:0!important;padding:0!important;border:0!important;transform:none!important;opacity:1!important;z-index:2147483647!important}',
    ].join('\n'));
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    document[key] = sheet;
  }
  return true;
}

function controlVideo(action, value, resume, expected, maxStream) {
  const marker = 'data-anymine-video';
  const all = [...document.querySelectorAll('video')];
  const candidates = all.filter(node => {
    if (!(node instanceof HTMLVideoElement) || node.loop) return false;
    if (maxStream && !node.matches('video#vjsplayer_html5_api.vjs-tech')) return false;
    if (/(?:^|[\s_-])(?:ads?|advertisement|preroll|promo|trailer|preview)(?:$|[\s_-])/i.test(node.id + ' ' + node.className)) return false;
    return !node.closest('[data-ad-slot],[data-ad="true"],[data-promo],.ima-ad-container,.vjs-ad-playing,.jw-flag-ads,.preroll,.ad-container');
  });
  const matches = duration => Number.isFinite(expected) && expected > 0 &&
    Math.abs(duration - expected) < Math.max(5, expected * 0.02);
  const valid = node => Number.isFinite(node.duration) && node.duration >= 60 && node.duration <= 86400;
  const ready = candidates.filter(node => !node.error && node.readyState >= 1 && valid(node));
  const video = ready.sort((a, b) => Number(matches(b.duration)) - Number(matches(a.duration)) ||
    Number(b.hasAttribute(marker)) - Number(a.hasAttribute(marker)) || b.duration - a.duration)[0];
  const play = node => {
    // Il caricamento può restare in sospeso. Non bloccare l'intervallo di stato.
    try { node.play()?.catch(() => {}); } catch { /* Il comando può essere ripetuto dall'utente. */ }
  };
  if (!video) {
    for (const node of all) if (node.hasAttribute(marker)) node.removeAttribute(marker);
    const pending = candidates.filter(node => !node.error && node.readyState === 0 &&
      (Number.isNaN(node.duration) || valid(node)));
    if (action === 'play' && pending.length === 1 && !pending[0].seeking) play(pending[0]);
    if (!pending.length && candidates.some(node => node.error)) return { error: true };
    return null;
  }

  for (const node of all) {
    if (node !== video && node.hasAttribute(marker)) node.removeAttribute(marker);
  }
  if (!video.hasAttribute(marker)) video.setAttribute(marker, '');
  if (video.controls) video.controls = false;
  const key = Symbol.for('anymine.video.layout');
  if (!document.adoptedStyleSheets.includes(document[key])) {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync([
      'html,body{background:#000!important;overflow:hidden!important;margin:0!important}',
      'body,body *{visibility:hidden!important;pointer-events:none!important}',
      'html,body,body :has(video[data-anymine-video]){display:block!important;transform:none!important;filter:none!important;contain:none!important;clip-path:none!important;opacity:1!important}',
      'video[data-anymine-video]{display:block!important;visibility:visible!important;position:fixed!important;inset:0!important;width:100vw!important;height:100vh!important;max-width:none!important;max-height:none!important;margin:0!important;padding:0!important;border:0!important;transform:none!important;opacity:1!important;z-index:2147483647!important;background:#000!important;object-fit:contain!important;object-position:center!important}',
    ].join('\n'));
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    document[key] = sheet;
  }

  const duration = video.duration;
  try {
    if (action !== 'seek' && Number.isFinite(resume) && resume > 0 && resume < duration &&
        matches(duration) && video.currentTime < 4 && !video.seeking) video.currentTime = resume;
    if (action === 'play' || (action === 'toggle' && (video.paused || video.ended))) {
      if (video.ended) video.currentTime = 0;
      if (video.paused || video.ended) play(video);
    } else if (action === 'toggle' || action === 'pause') video.pause();
    else if (action === 'speed' && [0.75, 1, 1.25, 1.5, 2].includes(value)) video.playbackRate = value;
    else if (action === 'seek' && Number.isFinite(value)) video.currentTime = Math.max(0, Math.min(duration, value));
    else if (action === 'volume' && Number.isFinite(value)) {
      video.volume = Math.max(0, Math.min(1, value));
      if (video.volume > 0) video.muted = false;
    } else if (action === 'mute') video.muted = !video.muted;
  } catch { /* Un cambio di sorgente può invalidare un comando già in corso. */ }
  if (video.error) return { error: true };
  if (!Number.isFinite(video.currentTime) || !Number.isFinite(video.volume)) return null;
  return { position: video.currentTime, duration, paused: video.paused, volume: video.volume,
    muted: video.muted, completed: video.ended, seeking: video.seeking };
}

// La vista nativa si ferma prima dei comandi. Il fotogramma sottostante
// conserva le dimensioni originali anche quando la barra è visibile.
function sizeVideo(area) {
  const video = document.querySelector('video[data-anymine-video]');
  if (!video) return;
  const style = video.style;
  const values = area ? [area.left + 'px', area.top + 'px', area.width + 'px', area.height + 'px'] :
    ['0px', '0px', '100vw', '100vh'];
  ['left', 'top', 'width', 'height'].forEach((key, index) => {
    if (style.getPropertyValue(key) !== values[index] || style.getPropertyPriority(key) !== 'important') {
      style.setProperty(key, values[index], 'important');
    }
  });
}

module.exports = { focusEmbed, controlVideo, sizeVideo };
