'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { productName, version } = require('../package.json');
const copyApp = require('./copy-app');

if (process.platform !== 'darwin') throw new Error('Esegui la build macOS su un Mac.');

const root = path.resolve(__dirname, '..');
const runtime = path.resolve(path.dirname(require('electron')), '../..');
const dist = path.join(root, 'dist');
const bundleId = 'it.animine.desktop';
const output = path.join(dist, productName + '.app');
fs.mkdirSync(dist, { recursive: true });
const stage = fs.mkdtempSync(path.join(dist, '.build-mac-'));
const app = path.join(stage, productName + '.app');
const resources = path.join(app, 'Contents', 'Resources');
const frameworks = path.join(app, 'Contents', 'Frameworks');

function configureBundle(bundle, oldName, name, id, extra = {}) {
  const contents = path.join(bundle, 'Contents');
  const bin = path.join(contents, 'MacOS');
  fs.renameSync(path.join(bin, oldName), path.join(bin, name));
  const plist = path.join(contents, 'Info.plist');
  const info = {
    CFBundleExecutable: name, CFBundleName: name, CFBundleDisplayName: name,
    CFBundleIdentifier: id, CFBundleVersion: version, CFBundleShortVersionString: version,
    ...extra,
  };
  for (const [key, value] of Object.entries(info)) {
    execFileSync('plutil', ['-replace', key, '-string', value, plist]);
  }
}

function buildIcon() {
  const iconset = path.join(stage, productName + '.iconset');
  fs.mkdirSync(iconset);
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const file = `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`;
      execFileSync('sips', ['-Z', String(size * scale), path.join(__dirname, 'icon-mac.png'),
        '--out', path.join(iconset, file)]);
    }
  }
  execFileSync('iconutil', ['-c', 'icns', iconset, '-o', path.join(resources, productName + '.icns')]);
}

// Firma ad hoc per uso locale, dall'interno verso l'esterno.
function sign(file) {
  execFileSync('codesign', ['--force', '--sign', '-', file], { stdio: 'pipe' });
}

try {
  execFileSync('ditto', [runtime, app]);
  configureBundle(app, 'Electron', productName, bundleId, {
    CFBundleIconFile: productName + '.icns',
    LSApplicationCategoryType: 'public.app-category.entertainment',
  });
  fs.unlinkSync(path.join(resources, 'default_app.asar'));
  fs.unlinkSync(path.join(resources, 'electron.icns'));
  execFileSync('plutil', ['-remove', 'ElectronAsarIntegrity', path.join(app, 'Contents', 'Info.plist')]);
  buildIcon();
  copyApp(path.join(resources, 'app'), ['desktop/install-mac.sh']);
  for (const license of ['LICENSE', 'LICENSES.chromium.html']) {
    fs.copyFileSync(path.join(runtime, '..', license), path.join(resources, license));
  }
  for (const entry of fs.readdirSync(frameworks)) {
    const file = path.join(frameworks, entry);
    if (entry.endsWith('.framework')) {
      sign(file);
    } else if (entry.startsWith('Electron Helper') && entry.endsWith('.app')) {
      const name = path.basename(entry, '.app').replace(/^Electron/, productName);
      const type = entry.match(/\((\w+)\)/)?.[1];
      const helper = path.join(frameworks, name + '.app');
      fs.renameSync(file, helper);
      configureBundle(helper, path.basename(entry, '.app'), name,
        bundleId + '.helper' + (type ? '.' + type.toLowerCase() : ''));
      sign(helper);
    }
  }
  sign(app);
  execFileSync('codesign', ['--verify', '--deep', '--strict', app]);
  if (fs.existsSync(output)) fs.renameSync(output, path.join(stage, 'previous.app'));
  fs.renameSync(app, output);
  console.log(output);
} finally {
  fs.rmSync(stage, { recursive: true, force: true });
}
