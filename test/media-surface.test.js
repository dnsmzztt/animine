'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { focusEmbed, controlVideo } = require('../desktop/media-surface');

class Element {
  attributes = new Map();
  hasAttribute(key) { return this.attributes.has(key); }
  setAttribute(key, value) { this.attributes.set(key, value); }
  removeAttribute(key) { this.attributes.delete(key); }
}

class Video extends Element {
  constructor(fields = {}) {
    super();
    Object.assign(this, {
      id: 'media', className: 'player', loop: false, error: null, controls: true, readyState: 4,
      duration: 5400, currentTime: 0, paused: true, volume: 0.8, muted: false, seeking: false, ended: false,
      plays: 0, pauses: 0,
    }, fields);
  }
  matches(selector) { return selector === 'video.jw-video' && this.className.split(/\s+/).includes('jw-video'); }
  get src() { throw new Error('URL riservato'); }
  get currentSrc() { throw new Error('URL riservato'); }
  closest() { return this.adContainer ? {} : null; }
  play() { this.plays++; this.paused = false; return Promise.resolve(); }
  pause() { this.pauses++; this.paused = true; }
}

// Ricostruzione delle funzioni in un contesto separato, come in WebFrameMain.
function fixture(videos = [], frames = []) {
  class CSSStyleSheet { replaceSync(text) { this.text = text; } }
  const document = { adoptedStyleSheets: [], querySelectorAll: tag => tag === 'video' ? videos : frames };
  const ctx = vm.createContext({ document, CSSStyleSheet, HTMLVideoElement: Video });
  const control = vm.runInContext('(' + controlVideo.toString() + ')', ctx);
  const focus = vm.runInContext('(' + focusEmbed.toString() + ')', ctx);
  return { document, focus, act: (...args) => structuredClone(control(...args)) };
}

test('isola l’iframe esatto sul posto e non accetta URL simili o documenti srcdoc', () => {
  const url = 'https://player.invalid/74/1/1?se=0';
  const frame = Object.assign(new Element(), { src: url });
  const other = Object.assign(new Element(), { src: url + '1' });
  const srcdoc = Object.assign(new Element(), { src: url });
  srcdoc.setAttribute('srcdoc', 'contenuto');
  const { focus, document } = fixture([], [other, srcdoc, frame]);
  assert.equal(focus(url.split('?')[0]), false);
  assert.equal(focus('http://player.invalid/74/1/1?se=0'), false);
  assert.equal(document.adoptedStyleSheets.length, 0);
  assert.equal(focus(url), true);
  assert.equal(focus(url), true);
  assert.equal(frame.hasAttribute('data-anymine-embed'), true);
  assert.equal(other.attributes.size, 0);
  assert.equal(srcdoc.attributes.size, 1);
  assert.equal(focus(other.src), true);
  assert.equal(frame.attributes.size, 0);
  assert.equal(other.hasAttribute('data-anymine-embed'), true);
  assert.equal(document.adoptedStyleSheets.length, 1);
  assert.equal(frame.src, url);
});

test('scarta trailer, annunci e durate non utilizzabili senza avviare contenuti arbitrari', () => {
  const invalid = [
    new Video({ id: 'preroll-1' }), new Video({ className: 'player ad-video' }), new Video({ loop: true }),
    new Video({ adContainer: true }), new Video({ id: 'TRAILER' }),
    ...[Infinity, NaN, -1, 0, 59, 86401].map(duration => new Video({ duration })),
  ];
  const { act, document } = fixture(invalid);
  assert.equal(act('play'), null);
  assert.equal(document.adoptedStyleSheets.length, 0);
  assert.ok(invalid.every(n => n.plays === 0 && n.controls));
  assert.equal(fixture([]).act('state'), null);
  assert.deepEqual(fixture([new Video({ error: {} })]).act('state'), { error: true });
});

test('prima dei metadati avvia soltanto un video univoco a richiesta, senza attendere la Promise', () => {
  const pending = () => new Video({ duration: NaN, readyState: 0, play() { this.plays++; return new Promise(() => {}); } });
  const first = pending();
  const second = pending();
  assert.equal(fixture([first, second]).act('play'), null);
  assert.equal(first.plays + second.plays, 0);
  const { act, document } = fixture([first]);
  assert.equal(act('state'), null);
  assert.equal(first.plays, 0);
  assert.equal(act('play'), null);
  assert.equal(first.plays, 1);
  assert.equal(document.adoptedStyleSheets.length, 0);
  first.readyState = 1;
  first.duration = 60;
  assert.equal(act('state').duration, 60);
  assert.equal(first.controls, false);
  assert.equal(document.adoptedStyleSheets.length, 1);
});

test('la durata attesa seleziona il film, riprende solo la stessa edizione e restituisce solo lo stato', () => {
  const video = new Video({ duration: 1800 });
  const other = new Video({ duration: 86400 });
  const { act, document } = fixture([other, video]);
  assert.deepEqual(act('state', null, 245, 1802), {
    position: 245, duration: 1800, paused: true, volume: 0.8, muted: false, completed: false, seeking: false,
  });
  assert.equal(video.controls, false);
  assert.equal(other.controls, true);
  assert.equal(act('state', null, 12, 1802).position, 245);
  assert.equal(document.adoptedStyleSheets.length, 1);
  assert.match(document.adoptedStyleSheets[0].text, /object-fit:contain/);
  const solo = fixture([video]);
  video.currentTime = 0;
  assert.equal(solo.act('state', null, 245, 2000).position, 0);
  assert.equal(solo.act('state', null, 1800, 1800).position, 0);
  video.seeking = true;
  assert.equal(solo.act('state', null, 245, 1800).position, 0);
});

test('il lettore gestisce riproduzione, pausa, fine, posizione e audio con valori limitati', () => {
  const video = new Video();
  const { act } = fixture([video]);
  assert.equal(act('play').paused, false);
  assert.equal(act('play').paused, false);
  assert.equal(video.plays, 1);
  assert.equal(act('toggle').paused, true);
  assert.equal(video.pauses, 1);
  assert.equal(act('toggle').paused, false);
  assert.equal(act('seek', 120).position, 120);
  assert.equal(act('seek', NaN).position, 120);
  assert.equal(act('seek', -2).position, 0);
  assert.equal(act('seek', 10000).position, video.duration);
  assert.equal(act('mute').muted, true);
  assert.equal(act('volume', 0.2).muted, false);
  assert.equal(act('volume', Infinity).volume, 0.2);
  assert.equal(act('volume', -1).volume, 0);
  assert.equal(act('volume', 2).volume, 1);
  video.ended = true;
  video.paused = true;
  assert.equal(act('state').completed, true);
  assert.equal(act('toggle').position, 0);
});

test('la sessione remota supporta velocità e pausa esplicita senza cambiare la puntata', () => {
  const video = new Video({ playbackRate: 1 });
  const { act } = fixture([video]);
  act('speed', 1.5);
  assert.equal(video.playbackRate, 1.5);
  act('speed', 50);
  assert.equal(video.playbackRate, 1.5);
  assert.equal(act('play').paused, false);
  assert.equal(act('pause').paused, true);
  assert.equal(act('pause').paused, true);
});

test('StreamingCommunity accetta solo il video del lettore e scarta le sovrimpressioni pubblicitarie', () => {
  const ad = new Video({ className: 'jw-video', adContainer: true });
  const unrelated = new Video({ duration: 7200 });
  const main = new Video({ className: 'jw-video' });
  assert.equal(fixture([ad, unrelated]).act('state', null, 0, 0, false), null);
  const { act } = fixture([ad, unrelated, main]);
  assert.equal(act('play', null, 0, 0, false).duration, main.duration);
  assert.deepEqual([ad.plays, unrelated.plays, main.plays], [0, 0, 1]);
});

test('la ripresa dopo un errore del file diretto usa la posizione aggiornata solo per la stessa durata', () => {
  const video = new Video({ currentTime: 32, className: 'jw-video' });
  const { act } = fixture([video]);
  act('state', null, 900.25, 8000, false, true);
  assert.equal(video.currentTime, 32);
  act('state', null, 900.25, 5400, false, false);
  assert.equal(video.currentTime, 32);
  act('state', null, 900.25, 5400, false, true);
  assert.equal(video.currentTime, 900.25);
});

test('prima dei metadati si passa al player diretto solo un file dichiarato, pubblico e della stessa origine', () => {
  const { declaredSource, startMedia } = require('../desktop/online-player');
  const video = {
    paused: true, duration: NaN, currentSrc: '', src: '/film.mp4', getAttribute() { return this.src; },
    closest() { return this.isAd; }, querySelector() { return null; },
    play() { this.paused = false; }, pause() { this.paused = true; },
  };
  const location = new URL('https://vixcloud.cc/embed/91');
  const document = { querySelectorAll: selector => selector === 'video.jw-video' ? [video] : [] };
  const frame = vm.createContext({ document, location, URL });
  const direct = vm.runInContext('(' + declaredSource + ')', frame);
  const start = vm.runInContext('(' + startMedia + ')', frame);
  assert.equal(direct(true), null);
  assert.equal(direct(false), 'https://vixcloud.cc/film.mp4');
  video.src = '/playlist.m3u8';
  assert.equal(direct(false), 'https://vixcloud.cc/playlist.m3u8');
  for (const patch of [{ src: 'https://example.org/a.mp4' }, { src: '/film.mp4?token=abc' },
    { src: '/film.mp4#t=4' }, { src: 'blob:https://vixcloud.cc/88' }, { mediaKeys: {} },
    { currentSrc: 'blob:https://vixcloud.cc/88' }, { crossOrigin: 'use-credentials' },
    { duration: 12 }, { isAd: true }, { loop: true }, { id: 'preroll' }]) {
    const original = { ...video };
    Object.assign(video, patch);
    assert.equal(direct(false), null, JSON.stringify(patch));
    for (const key of Object.keys(patch)) video[key] = original[key];
  }
  video.isAd = true;
  assert.equal(start(false), 'waiting');
  video.isAd = false;
  video.src = '';
  assert.equal(start(false), 'waiting');
  video.currentSrc = 'blob:https://vixcloud.cc/88';
  assert.equal(start(false), 'requested');
  assert.equal(start(false), 'running');
});
