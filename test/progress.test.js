'use strict';

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'animine-progress-'));
process.env.ANIMINE_DATA_DIR = dir;
const store = require('../store');
const file = path.join(dir, 'progress.json');
after(() => {
  if (fs.existsSync(file)) fs.unlinkSync(file);
  fs.rmdirSync(dir);
});

test('recupera gli episodi completati dal formato precedente', () => {
  fs.writeFileSync(file, JSON.stringify({
    'unity:7:1': { position: 0, duration: 0, updatedAt: 1 },
    'unity:7:2': { position: 63, duration: 240, updatedAt: 2 },
  }));
  const records = store.getProgress();
  assert.equal(records['unity:7:1'].completed, true);
  assert.equal(records['unity:7:2'].completed, false);
  assert.equal(records['unity:7:2'].position, 63);
});

test('un salvataggio in ritardo non sovrascrive il completamento né la puntata successiva', () => {
  store.setProgress('saturn:serie', 1, 120, 120, true, 12);
  store.setProgress('saturn:serie', 2, 8, 120, false, 13);
  store.setProgress('saturn:serie', 1, 110, 120, false, 11);
  const records = store.getProgress();
  assert.equal(records['saturn:serie:1'].completed, true);
  assert.equal(records['saturn:serie:2'].position, 8);
  store.setProgress('saturn:serie', 1, 4, 120, false, 14);
  assert.equal(store.getProgress()['saturn:serie:1'].completed, false);
});

test('un salvataggio preserva la libreria se il file esistente è illeggibile', () => {
  fs.writeFileSync(file, '{');
  assert.throws(() => store.setProgress('unity:1', 1, 5, 120), SyntaxError);
  assert.equal(fs.readFileSync(file, 'utf8'), '{');
});
