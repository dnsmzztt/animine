'use strict';

// Scarica il runtime Node per Android (nodejs-mobile) e ne verifica l'impronta prima di usarlo.
// I file (circa 180 MB) non stanno nel repository: li prepara questo script, una volta sola.
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const VERSION = 'v18.20.4';
const URL = `https://github.com/nodejs-mobile/nodejs-mobile/releases/download/${VERSION}/nodejs-mobile-${VERSION}-android.zip`;
const SHA256 = 'bd7321eaa1a7602fbe0bb87302df2d79d87835cf4363fbdd17c350dbb485c2af';
const target = path.join(__dirname, 'app', 'libnode');
const marker = path.join(target, 'VERSION');

function get(url, redirects = 5) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'animine-build' } }, res => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirects > 0) {
        res.resume();
        resolve(get(new globalThis.URL(res.headers.location, url).toString(), redirects - 1));
      } else if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`Download non riuscito: HTTP ${res.statusCode}`));
      } else {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => resolve(Buffer.concat(chunks)));
        res.on('error', reject);
      }
    }).on('error', reject);
  });
}

async function main() {
  if (fs.existsSync(marker) && fs.readFileSync(marker, 'utf8').trim() === VERSION) {
    console.log(`nodejs-mobile ${VERSION} già presente`);
    return;
  }
  console.log(`Scarico nodejs-mobile ${VERSION}…`);
  const zip = await get(URL);
  const hash = crypto.createHash('sha256').update(zip).digest('hex');
  if (hash !== SHA256) throw new Error(`Impronta inattesa (${hash}): file scartato`);
  const temp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'nodejs-mobile-'));
  try {
    const file = path.join(temp, 'node.zip');
    fs.writeFileSync(file, zip);
    // tar estrae gli zip sia su macOS sia su Windows 10 e successivi.
    execFileSync('tar', ['-xf', file, '-C', temp]);
    fs.rmSync(target, { recursive: true, force: true });
    fs.mkdirSync(target, { recursive: true });
    fs.cpSync(path.join(temp, 'bin'), path.join(target, 'bin'), { recursive: true });
    fs.cpSync(path.join(temp, 'include'), path.join(target, 'include'), { recursive: true });
    fs.writeFileSync(marker, VERSION + '\n');
    console.log('Pronto:', target);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
