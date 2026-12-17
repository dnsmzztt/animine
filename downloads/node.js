'use strict';

// Adattatori Node per il gestore dei download: desktop Electron e versione web.

const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const http = require('node:http');
const https = require('node:https');
const path = require('node:path');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0 Safari/537.36';
const MAX_BYTES = 64 * 1024 ** 2;

function open(url, { headers = {}, signal, redirects = 0 } = {}) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    if (target.protocol !== 'https:' && target.protocol !== 'http:') return reject(new Error('Indirizzo non supportato'));
    const client = target.protocol === 'https:' ? https : http;
    const req = client.get(target, { headers: { 'User-Agent': UA, Accept: '*/*', ...headers }, timeout: 30000, signal }, res => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirects < 6) {
        res.resume();
        return resolve(open(new URL(res.headers.location, url).href, { headers, signal, redirects: redirects + 1 }));
      }
      resolve(res);
    });
    req.on('timeout', () => req.destroy(new Error('Il server video non risponde')));
    req.on('error', reject);
  });
}

async function collect(res) {
  const chunks = [];
  let size = 0;
  for await (const chunk of res) {
    size += chunk.length;
    if (size > MAX_BYTES) {
      res.destroy();
      throw new Error('Risposta troppo grande');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

const nodeHttp = {
  async text(url, { signal } = {}) {
    const res = await open(url, { signal });
    const body = await collect(res);
    return { status: res.statusCode, text: body.toString('utf8') };
  },
  async bytes(url, { signal } = {}) {
    const res = await open(url, { signal });
    return { status: res.statusCode, body: await collect(res) };
  },
  // Scrive in coda al file parziale se il server accetta la richiesta Range, altrimenti riparte da zero.
  async download(url, file, { offset = 0, signal, onProgress } = {}) {
    const res = await open(url, { signal, headers: offset ? { Range: `bytes=${offset}-` } : {} });
    if (res.statusCode === 416 && offset) {
      res.resume();
      return { status: 206, contentType: res.headers['content-type'] };
    }
    // Una pagina d'errore non deve mai finire nel file parziale, o la ripresa la incollerebbe al video.
    if (/text\/html/i.test(res.headers['content-type'] || '')) {
      res.resume();
      await fsp.rm(file, { force: true });
      return { status: res.statusCode, contentType: res.headers['content-type'] };
    }
    if (res.statusCode !== 200 && res.statusCode !== 206) {
      res.resume();
      return { status: res.statusCode, contentType: res.headers['content-type'] };
    }
    const append = res.statusCode === 206;
    const start = append ? offset : 0;
    const length = Number(res.headers['content-length']) || 0;
    const total = length ? start + length : 0;
    let written = start;
    const out = fs.createWriteStream(file, { flags: append ? 'a' : 'w' });
    try {
      for await (const chunk of res) {
        if (!out.write(chunk)) await new Promise(done => out.once('drain', done));
        written += chunk.length;
        onProgress?.(written, total);
        if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new Error('Download interrotto');
      }
    } finally {
      await new Promise(done => out.end(done));
    }
    return { status: res.statusCode, contentType: res.headers['content-type'], total };
  },
};

async function writeAtomic(file, data) {
  const temp = file + '.' + process.pid + '.tmp';
  try {
    await fsp.writeFile(temp, data, { flush: true });
    await fsp.rename(temp, file);
  } catch (error) {
    await fsp.rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

const nodeFiles = {
  join: (...parts) => path.join(...parts),
  mkdir: dir => fsp.mkdir(dir, { recursive: true }),
  async readJson(file, fallback) {
    try { return JSON.parse((await fsp.readFile(file, 'utf8')).replace(/^﻿/, '')); } catch { return fallback; }
  },
  async writeJson(file, value) {
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await writeAtomic(file, JSON.stringify(value, null, 1));
  },
  writeBytes: (file, bytes) => writeAtomic(file, bytes),
  writeText: (file, text) => writeAtomic(file, text),
  async size(file) {
    try { return (await fsp.stat(file)).size; } catch { return null; }
  },
  remove: target => fsp.rm(target, { recursive: true, force: true }),
  rename: (from, to) => fsp.rename(from, to),
  copyDir: (from, to) => fsp.cp(from, to, { recursive: true, force: true }),
  async exists(dir) {
    try { return (await fsp.stat(dir)).isDirectory(); } catch { return false; }
  },
  // Crea la cartella se manca e prova a scriverci un file: un disco NTFS di sola lettura fallisce qui.
  async writable(dir) {
    if (typeof dir !== 'string' || !path.isAbsolute(dir)) return false;
    const probe = path.join(dir, '.animine-write-test-' + process.pid);
    try {
      await fsp.mkdir(dir, { recursive: true });
      await fsp.writeFile(probe, 'ok');
      await fsp.rm(probe, { force: true });
      return true;
    } catch { return false; }
  },
  async freeSpace(dir) {
    try {
      const stats = await fsp.statfs(dir);
      return stats.bavail * stats.bsize;
    } catch { return null; }
  },
};

function decryptBlock(key, iv, block) {
  const decipher = crypto.createDecipheriv('aes-128-cbc', key, iv);
  decipher.setAutoPadding(false);
  return decipher.update(block);
}

module.exports = { nodeHttp, nodeFiles, decryptBlock };
