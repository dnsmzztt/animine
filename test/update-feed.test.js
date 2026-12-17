'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { findUpdate, downloadUpdate } = require('../desktop/update-feed');

const content = Buffer.from('abcd');
const digest = 'sha256:' + createHash('sha256').update(content).digest('hex');
function zip(target = 'macOS-arm64', version = '0.10.0') {
  const name = `AnyMine-${version}-${target}.zip`;
  const url = `https://github.com/dnsmzztt/anymine/releases/download/v${version}/${name}`;
  return { version, name, size: content.length, digest, url };
}
function release(...files) {
  return {
    tag_name: 'v0.10.0', draft: false, prerelease: false,
    assets: files.map(({ name, size, digest, url }) => ({ name, size, digest, state: 'uploaded', browser_download_url: url })),
  };
}
async function destination(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'anymine-download-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return path.join(dir, 'update.zip');
}

test('sceglie solo lo ZIP della piattaforma e confronta numericamente le versioni stabili', async t => {
  const data = release(zip('Windows-x64'), zip(), zip('Windows-arm64'), zip('macOS-x64'));
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(data));
  for (const [platform, osName] of [['darwin', 'macOS'], ['win32', 'Windows']]) {
    for (const arch of ['x64', 'arm64']) {
      const found = await findUpdate('0.9.9', platform, arch);
      assert.deepEqual(found, zip(osName + '-' + arch));
      assert.ok(Object.isFrozen(found));
    }
  }
  for (const current of ['0.10.0', '0.10.1', '1.0.0']) assert.equal(await findUpdate(current, 'win32', 'x64'), null);
  const [url, options] = fetch.mock.calls[0].arguments;
  assert.equal(url, 'https://api.github.com/repos/dnsmzztt/anymine/releases/latest');
  assert.equal(options.redirect, 'error');
  assert.ok(options.signal instanceof AbortSignal);
  data.draft = true;
  assert.equal(await findUpdate('0.1.0', 'darwin', 'arm64'), null);
  data.draft = false;
  data.prerelease = true;
  assert.equal(await findUpdate('0.1.0', 'darwin', 'arm64'), null);
});

test('dopo la rinomina accetta solo gli asset AnyMine della nuova repository', async t => {
  const file = zip('Windows-x64');
  const old = { ...file, name: file.name.replace('AnyMine-', 'AniMine-'), url: file.url.replace('AnyMine-', 'AniMine-') };
  let data = release(old, file);
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(data));
  const check = () => findUpdate('0.7.0', 'win32', 'x64');
  assert.deepEqual(await check(), file);
  data = release(old);
  await assert.rejects(check, /non è ancora disponibile/);
  const legacyRepo = { ...file, url: file.url.replace('/anymine/', '/animine/') };
  data = release(legacyRepo);
  await assert.rejects(check, /non sono validi/);
  const count = fetch.mock.callCount();
  const target = await destination(t);
  for (const asset of [old, legacyRepo]) {
    await assert.rejects(() => downloadUpdate(asset, target), /non sono validi/);
  }
  assert.equal(fetch.mock.callCount(), count);
  await assert.rejects(fs.stat(target), { code: 'ENOENT' });
});

test('rifiuta versioni ambigue, ZIP incompleti, hash mancanti e URL estranei', async t => {
  let data;
  t.mock.method(globalThis, 'fetch', async () => Response.json(data));
  const check = () => findUpdate('0.4.0', 'darwin', 'arm64');
  for (const tag of ['0.10.0', 'v1.0', 'v0.10.0-rc.1', 'v0.10.0+build', 'v01.0.0', 'v1.0.9007199254740992']) {
    data = { ...release(zip()), tag_name: tag };
    await assert.rejects(check, /non sono validi/);
  }
  for (const field of [
    { name: zip('Windows-x64').name }, { state: 'open' }, { digest: undefined }, { digest: 'sha256:123' },
    { size: -1 }, { size: 2 ** 30 }, { browser_download_url: zip().url.replace('dnsmzztt', 'other') },
    { browser_download_url: zip().url.replace('/v0.10.0/', '/v0.9.0/') },
  ]) {
    data = release(zip());
    Object.assign(data.assets[0], field);
    await assert.rejects(check, /non sono validi|non è ancora disponibile/);
  }
  await assert.rejects(() => findUpdate('0.4.0', 'linux', 'arm64'), /questo sistema/);
});

test('segnala il limite delle richieste e non espone messaggi di rete', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 429 }));
  await assert.rejects(() => findUpdate('0.4.0', 'win32', 'x64'), /limitato/);
  fetch.mock.mockImplementation(async () => { throw new Error('dettagli privati'); });
  await assert.rejects(() => findUpdate('0.4.0', 'win32', 'x64'), error =>
    error.message.includes('connessione') && !error.message.includes('privati'));
});

test('scarica da GitHub e dal suo CDN a blocchi, completa il progresso dopo la verifica', async t => {
  const file = await destination(t);
  const cdn = 'https://release-assets.githubusercontent.com/path?token=example';
  const fetch = t.mock.method(globalThis, 'fetch', async url => {
    if (url === zip().url) return Response.redirect(cdn);
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(content.subarray(0, 1));
        controller.enqueue(content.subarray(1));
        controller.close();
      },
    }), { headers: { 'Content-Length': String(content.length) } });
  });
  const progress = [];
  await downloadUpdate(zip(), file, value => progress.push(value));
  assert.deepEqual(await fs.readFile(file), content);
  assert.deepEqual(progress, [0, 25, 99, 100]);
  assert.deepEqual(fetch.mock.calls.map(c => c.arguments[0]), [zip().url, cdn]);
  for (const { arguments: [, options] } of fetch.mock.calls) {
    assert.equal(options.redirect, 'manual');
    assert.ok(options.signal instanceof AbortSignal);
    assert.equal(new Headers(options.headers).get('authorization'), null);
  }
});

test('rifiuta reindirizzamenti estranei, non HTTPS o ciclici', async t => {
  const file = await destination(t);
  let next;
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.redirect(next));
  for (next of ['https://objects.githubusercontent.com.example.test/a', 'http://objects.githubusercontent.com/a',
    'https://objects.githubusercontent.com:8080/a']) {
    const count = fetch.mock.callCount();
    await assert.rejects(() => downloadUpdate(zip(), file), /attendibile/);
    assert.equal(fetch.mock.callCount(), count + 1);
  }
  next = 'https://objects.githubusercontent.com/loop';
  await assert.rejects(() => downloadUpdate(zip(), file), /non disponibile/);
  await assert.rejects(fs.stat(file), { code: 'ENOENT' });
});

test('rimuove solo i file parziali e non conferma download troncati o con hash errato', async t => {
  const file = await destination(t);
  let response;
  const fetch = t.mock.method(globalThis, 'fetch', async () => response);
  for (response of [new Response('1234'), new Response('abc'), new Response('abcde'),
    new Response(content, { headers: { 'Content-Length': '8' } }), new Response(null, { status: 404 })]) {
    const progress = [];
    await assert.rejects(() => downloadUpdate(zip(), file, n => progress.push(n)), /non corrisponde|non disponibile/);
    assert.ok(!progress.includes(100));
    await assert.rejects(fs.stat(file), { code: 'ENOENT' });
  }
  await fs.writeFile(file, 'originale');
  const count = fetch.mock.callCount();
  await assert.rejects(() => downloadUpdate(zip(), file));
  assert.equal(fetch.mock.callCount(), count);
  assert.equal(await fs.readFile(file, 'utf8'), 'originale');
});
