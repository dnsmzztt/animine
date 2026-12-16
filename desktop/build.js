'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const { NtExecutable, NtExecutableResource, Data, Resource } = require('resedit');
const { productName, version } = require('../package.json');
const output = path.join(root, 'dist', 'AniMine');
const bundle = path.join(output, 'resources', 'app');

function buildWindows(runtime) {
  fs.mkdirSync(bundle, { recursive: true });
  fs.cpSync(runtime, output, {
    recursive: true,
    filter: file => !['electron.exe', 'default_app.asar'].includes(path.basename(file)),
  });
  const exe = NtExecutable.from(fs.readFileSync(path.join(runtime, 'electron.exe')), { ignoreCert: true });
  const resources = NtExecutableResource.from(exe);
  const icon = Data.IconFile.from(fs.readFileSync(path.join(__dirname, 'AniMine.ico')));
  const groups = Resource.IconGroupEntry.fromEntries(resources.entries);
  for (const { id, lang } of groups.length ? groups : [{ id: 1, lang: 1033 }]) {
    Resource.IconGroupEntry.replaceIconsForResource(resources.entries, id, lang, icon.icons.map(item => item.data));
  }
  for (const info of Resource.VersionInfo.fromEntries(resources.entries)) {
    info.setFileVersion(version);
    info.setProductVersion(version);
    for (const lang of info.getAllLanguagesForStringValues()) {
      info.setStringValues(lang, {
        CompanyName: productName, FileDescription: productName, ProductName: productName,
        InternalName: `${productName}.exe`, OriginalFilename: `${productName}.exe`,
        FileVersion: version, ProductVersion: version,
      });
    }
    info.outputToResourceEntries(resources.entries);
  }
  resources.outputResource(exe);
  fs.writeFileSync(path.join(output, 'AniMine.exe'), Buffer.from(exe.generate()));
  require('./copy-app')(bundle, ['desktop/AniMine.ico', 'desktop/prepare-windows.ps1', 'desktop/install-windows.ps1']);
  const executable = path.join(output, 'AniMine.exe');
  if (process.platform === 'win32') execFileSync('powershell.exe', [
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'refresh-icon.ps1'), executable,
  ], { windowsHide: true });
  console.log(executable);
}

// Scarica il runtime Windows separatamente, senza sostituire Electron per Mac.
async function buildFromMac() {
  const { downloadArtifact } = require('@electron/get');
  const zip = await downloadArtifact({
    artifactName: 'electron', version: require('electron/package.json').version,
    platform: 'win32', arch: 'x64', checksums: require('electron/checksums.json'),
  });
  const runtime = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'animine-win-'));
  try {
    execFileSync('ditto', ['-x', '-k', zip, runtime]);
    buildWindows(runtime);
  } finally {
    fs.rmSync(runtime, { recursive: true, force: true });
  }
}

if (process.platform === 'win32') buildWindows(path.dirname(require('electron')));
else if (process.platform === 'darwin') buildFromMac().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
else throw new Error('Esegui la build Windows su Windows o macOS.');
