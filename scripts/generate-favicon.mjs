// Rasterizes the site's PNG icons. Everything is committed to src/ and picked
// up by Parcel at build time. Re-run via `bun run generate:favicon` whenever a
// tool's `svgIcon` / category colour changes, a tool is added, or
// src/logo.svg changes.
//
// Outputs:
//   - src/favicon-<slug>.png   32×32 per-tool tab icon: a rounded tile in the
//     tool's category colour (`categories[cat].color` in tools.json) with the
//     tool's Lucide `svgIcon` in white — the same glyph as its <h1>. Tools
//     without an `svgIcon` fall back to their Twemoji `icon`.
//   - src/favicon.png          32×32 site-wide fallback, rendered from logo.svg
//   - src/icon-192.png, src/icon-512.png        PWA icons (logo.svg)
//   - src/icon-maskable-512.png                 PWA maskable icon (full-bleed)
//   - src/apple-touch-icon.png                  180×180 iOS home-screen icon
//
// Lucide SVGs come from node_modules/lucide-static and Twemoji SVGs from
// node_modules/@twemoji/svg — no network needed.

import { existsSync, readFileSync, writeFileSync } from 'fs';
import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';
import { Resvg } from '@resvg/resvg-js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '..');
const src = (f) => resolve(root, 'src', f);

const FAVICON_SIZE = 32;
const DEFAULT_COLOR = '#6366f1';

// Twemoji's filename rule: join codepoints with '-' and drop the U+FE0F
// variation selector unless the sequence contains a zero-width joiner.
function toTwemojiBase(emoji) {
  const hasZwj = [...emoji].some((c) => c.codePointAt(0) === 0x200d);
  const cps = [];
  for (const ch of emoji) {
    const cp = ch.codePointAt(0);
    if (!hasZwj && cp === 0xfe0f) continue;
    cps.push(cp.toString(16));
  }
  return cps.join('-');
}

function loadTwemojiSvg(emoji) {
  const base = toTwemojiBase(emoji);
  const svgPath = resolve(root, 'node_modules/@twemoji/svg', `${base}.svg`);
  if (!existsSync(svgPath)) {
    throw new Error(`No Twemoji SVG for "${emoji}" (codepoints "${base}") at ${svgPath}`);
  }
  return readFileSync(svgPath, 'utf8');
}

function lucideInner(name) {
  const file = resolve(root, 'node_modules/lucide-static/icons', `${name}.svg`);
  if (!existsSync(file)) throw new Error(`[generate-favicon] unknown Lucide icon "${name}"`);
  return readFileSync(file, 'utf8')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/^[\s\S]*?<svg[^>]*>/, '')
    .replace(/<\/svg>[\s\S]*$/, '');
}

// Darken a #rrggbb colour by mixing it with black.
function shade(hex, amount) {
  const n = Number.parseInt(hex.slice(1), 16);
  const ch = (v) =>
    Math.round(v * (1 - amount))
      .toString(16)
      .padStart(2, '0');
  return `#${ch((n >> 16) & 255)}${ch((n >> 8) & 255)}${ch(n & 255)}`;
}

// 64×64 tile with a 40×40 white glyph (stroke tuned to stay ~2 px at 32 px).
function toolTileSvg(iconName, color) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <defs><linearGradient id="g" x1="0" y1="0" x2="64" y2="64" gradientUnits="userSpaceOnUse">
    <stop offset="0" stop-color="${color}"/><stop offset="1" stop-color="${shade(color, 0.28)}"/>
  </linearGradient></defs>
  <rect width="64" height="64" rx="15" fill="url(#g)"/>
  <g transform="translate(12 12) scale(1.6667)" fill="none" stroke="#ffffff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">${lucideInner(iconName)}</g>
</svg>`;
}

// Full-bleed version of logo.svg for maskable / apple-touch icons: square
// background (the OS applies its own mask) and the mark shrunk into the
// central 80% safe zone.
function fullBleedLogoSvg() {
  const logo = readFileSync(src('logo.svg'), 'utf8');
  const defs = logo.match(/<defs>[\s\S]*?<\/defs>/)?.[0] || '';
  const body = logo
    .replace(/^[\s\S]*?<\/defs>/, '')
    .replace(/<\/svg>\s*$/, '')
    .replace(/<rect[^>]*\/>/, '');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">${defs}
  <rect width="64" height="64" fill="url(#htmltools-logo-bg)"/>
  <g transform="translate(6.4 6.4) scale(0.8)">${body}</g>
</svg>`;
}

const render = (svg, size) =>
  new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render().asPng();

const tools = JSON.parse(readFileSync(src('tools.json'), 'utf8'));
const logoSvg = readFileSync(src('logo.svg'), 'utf8');

const targets = [
  { outFile: 'favicon.png', svg: logoSvg, size: FAVICON_SIZE, label: 'fallback (logo)' },
  { outFile: 'icon-192.png', svg: logoSvg, size: 192, label: 'pwa 192 (logo)' },
  { outFile: 'icon-512.png', svg: logoSvg, size: 512, label: 'pwa 512 (logo)' },
  { outFile: 'icon-maskable-512.png', svg: fullBleedLogoSvg(), size: 512, label: 'pwa maskable' },
  { outFile: 'apple-touch-icon.png', svg: fullBleedLogoSvg(), size: 180, label: 'apple-touch' },
  ...tools.tools.map((t) => {
    const color = tools.categories?.[t.category]?.color || DEFAULT_COLOR;
    return {
      outFile: `favicon-${t.slug}.png`,
      svg: t.svgIcon ? toolTileSvg(t.svgIcon, color) : loadTwemojiSvg(t.icon),
      size: FAVICON_SIZE,
      label: `${t.slug} (${t.svgIcon || t.icon})`,
    };
  }),
];

for (const { outFile, svg, size, label } of targets) {
  const png = render(svg, size);
  writeFileSync(src(outFile), png);
  console.log(`[generate-favicon] ${label.padEnd(40)} → src/${outFile} (${png.length} B)`);
}
console.log(`[generate-favicon] 🎉 wrote ${targets.length} icons`);
