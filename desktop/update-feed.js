'use strict';

const fs = require('node:fs/promises');
const { createHash } = require('node:crypto');

const repo = 'dnsmzztt/anymine';
const latest = `https://api.github.com/repos/${repo}/releases/latest`;
const downloads = `https://github.com/${repo}/releases/download`;
const assetHosts = new Set([
  'release-assets.githubusercontent.com', 'objects.githubusercontent.com', 'github-releases.githubusercontent.com',
]);
const headers = { 'User-Agent': 'AnyMine-Updater', 'Accept-Encoding': 'identity' };
const invalidRelease = 'I dati della nuova versione non sono validi. Riprova più tardi.';
const invalidFile = 'Il pacchetto non corrisponde alla release. Ripeti il download.';
const maxSize = 512 * 1024 * 1024;
class UpdateError extends Error {}

function parts(version) {
  if (typeof version !== 'string' || !/^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/.test(version)) {
    throw new UpdateError(invalidRelease);
  }
  const numbers = version.split('.').map(Number);
  if (!numbers.every(Number.isSafeInteger)) throw new UpdateError(invalidRelease);
  return numbers;
}

function newer(version, current) {
  const next = parts(version);
  const previous = parts(current);
  const index = next.findIndex((value, i) => value !== previous[i]);
  return index !== -1 && next[index] > previous[index];
}

function validate({ version, name, size, digest, url }) {
  parts(version);
  if (typeof name !== 'string' || !name.startsWith(`AnyMine-${version}-`) ||
      !/^(?:Windows|macOS)-(?:arm64|x64)\.zip$/.test(name.slice(`AnyMine-${version}-`.length)) ||
      url !== `${downloads}/v${version}/${name}` ||
      !Number.isSafeInteger(size) || size <= 0 || size > maxSize ||
      typeof digest !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(digest)) {
    throw new UpdateError(invalidRelease);
  }
}

async function findUpdate(current, platform = process.platform, arch = process.arch) {
  const system = platform === 'darwin' ? 'macOS' : platform === 'win32' ? 'Windows' : null;
  if (!system || !['x64', 'arm64'].includes(arch)) {
    throw new UpdateError('Gli aggiornamenti non sono disponibili per questo sistema.');
  }
  let release;
  try {
    const response = await fetch(latest, {
      headers: { ...headers, Accept: 'application/vnd.github+json' },
      redirect: 'error', signal: AbortSignal.timeout(15000),
    });
    if (response.status !== 200) {
      await response.body?.cancel();
      if (response.status === 403 || response.status === 429) {
        throw new UpdateError('GitHub ha limitato le richieste. Riprova più tardi.');
      }
      throw new UpdateError('Impossibile controllare gli aggiornamenti su GitHub. Riprova più tardi.');
    }
    release = await response.json();
  } catch (error) {
    if (error instanceof UpdateError) throw error;
    throw new UpdateError('Impossibile verificare gli aggiornamenti. Controlla la connessione e riprova.');
  }
  if (release?.draft === true || release?.prerelease === true) return null;
  if (release?.draft !== false || release.prerelease !== false ||
      typeof release.tag_name !== 'string' || !release.tag_name.startsWith('v')) throw new UpdateError(invalidRelease);
  const version = release.tag_name.slice(1);
  if (!newer(version, current)) return null;
  const name = `AnyMine-${version}-${system}-${arch}.zip`;
  const file = Array.isArray(release.assets) && release.assets.find(asset => asset?.name === name);
  if (!file || file.state !== 'uploaded') {
    throw new UpdateError('La nuova versione non è ancora disponibile per questo dispositivo.');
  }
  const asset = { version, name, size: file.size, digest: file.digest, url: file.browser_download_url };
  validate(asset);
  return Object.freeze(asset);
}

async function fetchArchive(url, signal) {
  // La richiesta iniziale punta al repository. I link firmati dei CDN restano nel processo principale.
  for (let hop = 0; hop <= 3; hop++) {
    const response = await fetch(url, { headers, signal, redirect: 'manual' });
    if (response.status === 200 && response.body) return response;
    await response.body?.cancel();
    if (![301, 302, 303, 307, 308].includes(response.status)) break;
    const next = new URL(response.headers.get('location'), url);
    if (next.protocol !== 'https:' || next.username || next.password || next.port || !assetHosts.has(next.hostname)) {
      throw new UpdateError('Il collegamento al pacchetto non è attendibile.');
    }
    url = next.href;
  }
  throw new UpdateError('Pacchetto non disponibile. Riprova più tardi.');
}

async function downloadUpdate(asset, destination, onProgress = () => {}) {
  validate(asset);
  const { url, size, digest } = asset;
  const controller = new AbortController();
  const stalled = setTimeout(() => controller.abort(), 45000);
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15 * 60 * 1000)]);
  let file;
  try {
    // Non sovrascrivere o cancellare un file preesistente, nemmeno se il download fallisce.
    file = await fs.open(destination, 'wx', 0o600);
    onProgress(0);
    const response = await fetchArchive(url, signal);
    const length = response.headers.get('content-length');
    if (length !== null && Number(length) !== size) {
      await response.body.cancel();
      throw new UpdateError(invalidFile);
    }
    const hash = createHash('sha256');
    let received = 0, progress = 0;
    for await (const chunk of response.body) {
      stalled.refresh();
      received += chunk.length;
      if (received > size) throw new UpdateError(invalidFile);
      hash.update(chunk);
      await file.writeFile(chunk);
      const percent = Math.min(99, Math.floor(100 * received / size));
      if (percent > progress) onProgress(progress = percent);
    }
    if (received !== size || `sha256:${hash.digest('hex')}` !== digest) throw new UpdateError(invalidFile);
    await file.sync();
    await file.close();
    onProgress(100);
  } catch (error) {
    if (file) {
      await file.close().catch(() => {});
      await fs.unlink(destination).catch(() => {});
    }
    if (error instanceof UpdateError) throw error;
    if (error.code === 'ENOSPC') throw new UpdateError('Spazio insufficiente per scaricare l’aggiornamento.');
    throw new UpdateError('Download non riuscito. Controlla la connessione e riprova.');
  } finally {
    clearTimeout(stalled);
  }
}

module.exports = { findUpdate, downloadUpdate };
