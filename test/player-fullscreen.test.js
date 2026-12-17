'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createPlayerFullscreen } = require('../desktop/player-fullscreen');

function fixture({ initial = false, synchronous = false } = {}) {
  const win = new EventEmitter();
  const calls = [], changes = [];
  let full = initial, animation = null;
  win.isDestroyed = () => false;
  win.isFullScreen = () => {
    assert.equal(animation, null, 'Lo stato nativo non è stabile durante la transizione');
    return full;
  };
  function complete(enabled = animation) {
    assert.equal(typeof enabled, 'boolean');
    full = enabled;
    animation = null;
    win.emit(full ? 'enter-full-screen' : 'leave-full-screen');
  }
  win.setFullScreen = enabled => {
    assert.equal(animation, null, 'Due animazioni contemporanee');
    assert.notEqual(enabled, full, 'Transizione superflua');
    animation = enabled;
    calls.push(enabled);
    if (synchronous) complete();
  };
  const set = createPlayerFullscreen(win, enabled => changes.push(enabled));
  return { win, calls, changes, set, complete };
}

test('il player notifica solo a fine transizione e ignora richieste duplicate', () => {
  const f = fixture();
  assert.equal(f.set(true), true);
  assert.equal(f.set(true), true);
  assert.deepEqual(f.calls, [true]);
  assert.deepEqual(f.changes, []);
  f.complete();
  assert.equal(f.set(true), true);
  assert.equal(f.set(false), false);
  assert.deepEqual(f.changes, [true]);
  f.complete();
  assert.equal(f.set(false), false);
  assert.deepEqual(f.calls, [true, false]);
  assert.deepEqual(f.changes, [true, false]);
});

test('la chiusura durante l’ingresso attende macOS e non riapre il player', () => {
  const f = fixture();
  f.set(true);
  assert.equal(f.set(false), false);
  assert.deepEqual(f.calls, [true]);
  f.complete();
  assert.deepEqual(f.calls, [true, false]);
  assert.deepEqual(f.changes, []);
  f.complete();
  assert.deepEqual(f.changes, [false]);
  assert.equal(f.win.isFullScreen(), false);
});

test('i comandi rapidi mantengono l’ultima richiesta anche durante l’uscita', () => {
  const f = fixture();
  f.set(true);
  f.set(false);
  f.set(true);
  f.complete();
  assert.deepEqual(f.calls, [true]);
  f.set(false);
  f.set(true);
  assert.deepEqual(f.calls, [true, false]);
  f.complete();
  assert.deepEqual(f.calls, [true, false, true]);
  assert.deepEqual(f.changes, [true]);
  f.complete();
  assert.deepEqual(f.changes, [true, true]);
  assert.equal(f.win.isFullScreen(), true);
});

test('la finestra già a schermo intero resta tale chiudendo il player', () => {
  const f = fixture({ initial: true });
  assert.equal(f.set(true), true);
  assert.equal(f.set(false), false);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.changes, [true, false]);
  assert.equal(f.win.isFullScreen(), true);
});

test('l’ingresso manuale non forza il player, l’uscita manuale lo ripristina', () => {
  const f = fixture();
  f.complete(true);
  assert.deepEqual(f.changes, []);
  f.set(true);
  f.complete(false);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.changes, [true, false]);
  f.set(true);
  f.complete();
  f.complete(false);
  assert.deepEqual(f.calls, [true]);
  assert.deepEqual(f.changes, [true, false, true, false]);
  f.complete(true);
  f.set(false);
  assert.equal(f.win.isFullScreen(), true);
});

test('sono supportati anche gli eventi nativi sincroni', () => {
  const f = fixture({ synchronous: true });
  assert.equal(f.set(true), true);
  assert.equal(f.set(false), false);
  assert.deepEqual(f.calls, [true, false]);
  assert.deepEqual(f.changes, [true, false]);
});

test('nessuna chiamata alla finestra distrutta durante una transizione', () => {
  const f = fixture();
  f.set(true);
  f.set(false);
  f.win.isDestroyed = () => true;
  f.complete();
  assert.equal(f.set(true), false);
  assert.deepEqual(f.calls, [true]);
  assert.deepEqual(f.changes, []);
});
