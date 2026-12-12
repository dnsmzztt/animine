'use strict';

const fs = require('node:fs');
const path = require('node:path');
if (process.platform !== 'win32') throw new Error('Esegui la build Windows su Windows.');
const root = path.resolve(__dirname, '..');
const { NtExecutable, NtExecutableResource, Data, Resource } = require('resedit');
const { productName, version } = require('../package.json');
const runtime = path.dirname(require('electron'));
const output = path.join(root, 'dist', 'AniMine');
const bundle = path.join(output, 'resources', 'app');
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
for (const name of ['package.json', 'server.js', 'sources.js', 'source-domains.js', 'store.js', 'desktop/main.js', 'desktop/preload.js', 'desktop/AniMine.ico', 'public']) {
  fs.cpSync(path.join(root, name), path.join(bundle, name), { recursive: true });
}
const executable = path.join(output, 'AniMine.exe');
require('node:child_process').execFileSync('powershell.exe', [
  '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'refresh-icon.ps1'), executable,
], { windowsHide: true });
console.log(executable);
