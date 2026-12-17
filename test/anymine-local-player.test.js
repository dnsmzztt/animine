'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function fixture() {
  const calls = [];
  let input;
  const video = {
    paused: false, currentSrc: 'blob:one',
    pause() { this.paused = true; },
    async play() { this.paused = false; },
  };
  const window = {
    anyCatalogItems: { identity: item => item.title },
    anyOnline: { openFile: args => calls.push(args), close: () => calls.push('close') },
  };
  const document = {
    body: { append(node) { input = node; } },
    createElement(tag) {
      // La versione desktop non crea un secondo dialog né un secondo video.
      assert.equal(tag, 'input');
      return { click() { calls.push('choose'); } };
    },
    querySelector(selector) { assert.equal(selector, '#player'); return video; },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public/anymine/player.js'), 'utf8'), { window, document });
  return { calls, video, input, player: window.anyPlayer,
    choose(file) { input.files = [file]; input.onchange(); return calls.at(-1); } };
}

test('il file di un episodio arriva al player condiviso e resta associato solo a quella puntata', () => {
  const f = fixture();
  const item = { type: 'tv', title: 'Il porto' };
  const row = { season: 2, episode: 3 };
  const next = { season: 2, episode: 4 };
  const first = { name: 'video.mp4', size: 12, lastModified: 1 };
  f.player.openCatalog(item, row, next);
  assert.deepEqual(f.calls, ['choose']);
  const playback = f.choose(first);
  assert.equal(playback.item, item);
  assert.equal(playback.row, row);
  assert.equal(playback.next, next);
  assert.equal(playback.file, first);
  assert.equal(playback.resume, true);
  playback.loaded();
  f.player.openCatalog(item, row, next);
  assert.equal(f.calls.at(-1).file, first);
  assert.equal(f.calls.at(-1).resume, true);
  playback.change();
  const changed = f.choose({ ...first, size: 77 });
  assert.equal(changed.resume, false);
  changed.loaded();
  playback.failed();
  f.player.openCatalog(item, row, next);
  assert.equal(f.calls.at(-1).file, changed.file);
  f.player.openCatalog(item, next);
  assert.equal(f.calls.at(-1), 'choose');
  f.input.oncancel();
  changed.failed();
  f.player.openCatalog(item, row, next);
  assert.equal(f.calls.at(-1), 'choose');
});

test('annullare Cambia file ripristina solo la riproduzione corrente e la chiusura annulla la scelta', () => {
  const f = fixture();
  f.player.openCatalog({ type: 'film', title: 'La villa' }, { season: 1, episode: 1 });
  const playback = f.choose({ name: 'film.mp4' });
  playback.change();
  assert.equal(f.video.paused, true);
  f.input.oncancel();
  assert.equal(f.video.paused, false);
  playback.change();
  f.video.currentSrc = 'blob:two';
  f.input.oncancel();
  assert.equal(f.video.paused, true);
  playback.change();
  f.player.close();
  f.choose({ name: 'ritardo.mp4' });
  assert.equal(f.calls.at(-1), 'close');
});
