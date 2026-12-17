'use strict';

// Genera public/icons.svg con le sole icone Tabler usate da AniMine.
// Uso: npm run icons (dopo aver aggiunto un nome all'elenco).
const fs = require('node:fs');
const path = require('node:path');

const OUTLINE = [
  'adjustments-horizontal', 'alert-triangle', 'arrow-back-up', 'arrow-bar-to-down', 'arrow-left', 'arrows-exchange', 'check', 'checks',
  'chevron-left', 'chevron-right', 'circle', 'circle-check', 'circle-dashed', 'clock', 'cloud-download', 'database', 'dots', 'download',
  'eye-off', 'file-export', 'file-import', 'folder', 'heart', 'history', 'home', 'hourglass-low', 'keyboard', 'list',
  'maximize', 'message-language', 'movie', 'planet', 'player-skip-forward', 'plug-connected-x', 'progress', 'refresh', 'search',
  'sparkles', 'stack-2', 'star', 'trash', 'trophy', 'volume', 'volume-3', 'wifi-off', 'x',
];
const FILLED = ['heart', 'player-pause', 'player-play', 'player-track-next', 'star'];

const root = path.join(__dirname, '..');
const icons = path.join(root, 'node_modules', '@tabler', 'icons', 'icons');
const pkg = require(path.join(root, 'node_modules', '@tabler', 'icons', 'package.json'));

function symbol(name, variant) {
  const svg = fs.readFileSync(path.join(icons, variant, name + '.svg'), 'utf8');
  const body = svg.slice(svg.indexOf('>') + 1, svg.lastIndexOf('</svg>'))
    .replace(/<path stroke="none" d="M0 0h24v24H0z" fill="none"\s*\/>/, '')
    .replace(/\s*\n\s*/g, '').trim();
  const id = variant === 'filled' ? name + '-filled' : name;
  const paint = variant === 'filled' ? 'fill="currentColor" stroke="none"'
    : 'fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"';
  return `<symbol id="${id}" viewBox="0 0 24 24" ${paint}>${body}</symbol>`;
}

const symbols = [
  ...OUTLINE.map(name => symbol(name, 'outline')),
  ...FILLED.map(name => symbol(name, 'filled')),
];
const sprite = `<svg xmlns="http://www.w3.org/2000/svg">
<!-- Tabler Icons ${pkg.version} (https://tabler.io/icons), MIT License, Copyright (c) 2020-2024 Paweł Kuna -->
${symbols.join('\n')}
</svg>
`;
fs.writeFileSync(path.join(root, 'public', 'icons.svg'), sprite);
console.log(`public/icons.svg: ${symbols.length} icone`);
