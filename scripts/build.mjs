import { Parcel } from '@parcel/core';
import { createHash } from 'crypto';
import { writeFileSync, readFileSync, rmSync, copyFileSync, existsSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, resolve } from 'path';
import { glob } from 'fs/promises';

const existsFile = existsSync;

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '..');
const distDir = resolve(root, 'dist');

const t0 = Date.now();
const log = (...args) => console.log('[build]', ...args);

const tools = JSON.parse(readFileSync(resolve(root, 'src/tools.json'), 'utf8'));
const SITE = tools.site;
const SITE_URL = SITE.url;
log(
  `📋 tools.json loaded — ${tools.tools.length} tools: ${tools.tools.map((t) => t.slug).join(', ')}`,
);

const entries = (await Array.fromAsync(glob('src/*.html', { cwd: root }))).filter(
  (f) => !f.split('/').pop().startsWith('_'),
);
log(`📦 Parcel entries — ${entries.length} HTML files`);

const bundler = new Parcel({
  entries: entries.map((f) => resolve(root, f)),
  defaultConfig: '@parcel/config-default',
  mode: 'production',
  additionalReporters: [{ packageName: '@parcel/reporter-cli', resolveFrom: root }],
  defaultTargetOptions: {
    distDir,
    sourceMaps: false,
    publicUrl: './',
  },
});

await bundler.run();

// Copy pdfjs worker as a static hashed .js file so its URL is always valid.
// Parcel's url: / new URL() bundling of .mjs files produces extensionless
// output chunks on some CI hosts; bypassing Parcel entirely is the safe path.
const pdfjsWorkerSrc = resolve(root, 'node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs');
const pdfjsWorkerContent = readFileSync(pdfjsWorkerSrc);
const pdfjsWorkerHash = createHash('sha1').update(pdfjsWorkerContent).digest('hex').slice(0, 8);
const pdfjsWorkerDstName = `pdf.worker.${pdfjsWorkerHash}.js`;
writeFileSync(resolve(distDir, pdfjsWorkerDstName), pdfjsWorkerContent);
log(
  `📋 copied pdfjs worker → ${pdfjsWorkerDstName} (${(pdfjsWorkerContent.length / 1024).toFixed(0)} kB)`,
);

// Post-process each HTML: replace __BUILD_TIME__ / __COMMIT_SHA__ and fix
// absolute asset paths. COMMIT_REF is set by Netlify on every build; for
// local `npm run build` it is undefined and the SHA link is omitted.
const buildTime = JSON.stringify(new Date().toISOString());
const commitSha = JSON.stringify(process.env.COMMIT_REF ?? '');
const htmlFiles = await Array.fromAsync(glob('*.html', { cwd: distDir }));
log(`📄 Parcel produced ${htmlFiles.length} dist HTML files: ${htmlFiles.join(', ')}`);
for (const html of htmlFiles) {
  const htmlPath = resolve(distDir, html);
  const updated = readFileSync(htmlPath, 'utf8')
    .replace('"__BUILD_TIME__"', buildTime)
    .replace('"__COMMIT_SHA__"', commitSha)
    .replace('"__PDF_WORKER_URL__"', JSON.stringify(pdfjsWorkerDstName))
    .replace(/src="\/([^"]+)"/g, 'src="./$1"')
    .replace(/href="\/([^"]+)"/g, 'href="./$1"')
    .replace(/href=("?)index\.html\1(?=[ >])/g, 'href="/"')
    // Strip .html from any remaining relative href="*.html" links so
    // internal links never cause redirect chains in production.
    .replace(
      /href="([^"#?:/][^"#?:]*?)\.html(#[^"]*)?"/g,
      (_, path, hash) => `href="/${path}${hash ?? ''}"`,
    );
  writeFileSync(htmlPath, updated);
}
log(
  `🔧 post-process pass — replaced __BUILD_TIME__ / __COMMIT_SHA__ and rewrote relative paths in ${htmlFiles.length} files`,
);

// Remove source maps.
const mapFiles = await Array.fromAsync(glob('*.map', { cwd: distDir }));
for (const f of mapFiles) rmSync(resolve(distDir, f));
if (mapFiles.length)
  log(`🗑️  removed ${mapFiles.length} source map file${mapFiles.length === 1 ? '' : 's'}`);

// Copy static assets at the dist root. og-image.png is pre-generated and
// committed; rerun `npm run generate:og` to refresh it from src/og-image.svg.
copyFileSync(resolve(root, 'src/robots.txt'), resolve(distDir, 'robots.txt'));
copyFileSync(resolve(root, 'src/_headers'), resolve(distDir, '_headers'));
copyFileSync(resolve(root, 'src/og-image.png'), resolve(distDir, 'og-image.png'));
copyFileSync(resolve(root, 'src/BingSiteAuth.xml'), resolve(distDir, 'BingSiteAuth.xml'));
log('📥 copied static assets — robots.txt, _headers, og-image.png, BingSiteAuth.xml');

// Inline js-yaml's UMD bundle into json-to-yaml.html. Parcel's bundler
// can't split js-yaml's internal ES modules into a classic script and
// `type="module"` leaves the imports unresolved, so we side-step it by
// pasting the pre-built UMD bundle. After this, `window.jsyaml` is global.
const yamlPagePath = resolve(distDir, 'json-to-yaml.html');
if (existsFile(yamlPagePath)) {
  const yamlUmd = readFileSync(resolve(root, 'node_modules/js-yaml/dist/js-yaml.min.js'), 'utf8');
  const marker = /<meta\s+name=["']?x-yaml-lib-injection-point["']?\s*\/?>/;
  const content = readFileSync(yamlPagePath, 'utf8');
  if (marker.test(content)) {
    const injected = content.replace(marker, `<script>${yamlUmd}</script>`);
    writeFileSync(yamlPagePath, injected);
    log(`📚 inlined js-yaml UMD into json-to-yaml.html (${(yamlUmd.length / 1024).toFixed(1)} kB)`);
  } else {
    log('⚠️  json-to-yaml.html missing x-yaml-lib-injection-point meta — js-yaml NOT inlined');
  }
}

const cleanPath = (f) => (f === 'index.html' ? '/' : `/${f.replace(/\.html$/, '')}`);
// Internal pages (e.g. the design-system contributor reference) are routable
// — so the clean URL works for direct visits — but excluded from the sitemap.
// The FAQ / More tools / JSON-LD blocks are also skipped for them; see the
// matching filter in scripts/generate-sections.mjs. robots.txt also disallows
// them. The source of truth is the `internal: true` flag in tools.json.
const INTERNAL_PAGES = new Set(tools.tools.filter((t) => t.internal).map((t) => `${t.slug}.html`));
const routable = htmlFiles.filter((f) => !f.startsWith('google') && !f.startsWith('_')).sort();
const sitemapPages = routable.filter((f) => !INTERNAL_PAGES.has(f));
const LEGAL_PAGES = new Set(['privacy.html', 'terms.html']);

// Generate _redirects: 301 .html paths to their clean form so old links keep working.
const redirects = routable.map((f) => `/${f}  ${cleanPath(f)}  301!`).join('\n');
writeFileSync(resolve(distDir, '_redirects'), redirects + '\n');
log(`🔀 generated _redirects — ${routable.length} entries`);

const today = new Date().toISOString().split('T')[0];
// `changefreq` is set to `daily` for every page while the site is under active
// development (see issue #63's update). The homepage gets `priority` 1.0 and
// tool pages 0.8 so crawlers know which to prioritise.
const sitemapUrls = sitemapPages
  .map((f) => {
    const loc = `${SITE_URL}${cleanPath(f)}`;
    // Legal pages (privacy, terms) change rarely and aren't landing pages.
    const legal = LEGAL_PAGES.has(f);
    const priority = f === 'index.html' ? '1.0' : legal ? '0.3' : '0.8';
    return [
      `  <url>`,
      `    <loc>${loc}</loc>`,
      `    <lastmod>${today}</lastmod>`,
      `    <changefreq>${legal ? 'monthly' : 'daily'}</changefreq>`,
      `    <priority>${priority}</priority>`,
      `  </url>`,
    ].join('\n');
  })
  .join('\n');
const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${sitemapUrls}
</urlset>
`;
writeFileSync(resolve(distDir, 'sitemap.xml'), sitemap);
log(`🧭 generated sitemap.xml — ${sitemapPages.length} URLs (lastmod ${today})`);

// ── Service worker (offline support + installable PWA) ─────────────────
// Precache every routable page (by clean URL) plus the assets those pages
// reference directly (CSS, entry JS, icons, manifest). Lazily-loaded chunks
// (Shiki grammars, pdf.js worker, …) are runtime-cached on first use, so a
// tool works offline once it has been opened online. The cache name is
// versioned per build so each deploy replaces the previous cache.
{
  const pagePaths = routable.map(cleanPath);
  const assetSet = new Set();
  for (const f of routable) {
    const html = readFileSync(resolve(distDir, f), 'utf8');
    // Parcel minifies attributes, so values may be quoted or bare.
    for (const m of html.matchAll(/\s(?:src|href)=(?:"([^"]*)"|([^\s>]+))/g)) {
      const file = (m[1] ?? m[2]).replace(/^\.?\//, '').replace(/[?#].*$/, '');
      if (!file || /^[a-z]+:/i.test(file) || file.endsWith('.html')) continue;
      if (existsFile(resolve(distDir, file))) assetSet.add(`/${file}`);
    }
  }
  // Icons listed in the web app manifest.
  if (existsFile(resolve(distDir, 'manifest.webmanifest'))) {
    const manifest = JSON.parse(readFileSync(resolve(distDir, 'manifest.webmanifest'), 'utf8'));
    for (const icon of manifest.icons || []) assetSet.add(`/${icon.src.replace(/^\.?\//, '')}`);
  }
  const precache = [...pagePaths, ...[...assetSet].sort()];
  const bytes = [...assetSet].reduce(
    (n, a) => n + readFileSync(resolve(distDir, a.slice(1))).length,
    0,
  );
  const version = createHash('sha1')
    .update(buildTime)
    .update(precache.join())
    .digest('hex')
    .slice(0, 10);
  const sw = `// GENERATED by scripts/build.mjs — do not edit.
const CACHE = 'htmltools-${version}';
const PRECACHE = ${JSON.stringify(precache)};
const FONT_HOSTS = ['fonts.googleapis.com', 'fonts.gstatic.com'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) =>
      Promise.all(
        PRECACHE.map((url) =>
          cache.add(new Request(url, { cache: 'reload' })).catch(() => undefined),
        ),
      ),
    ),
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((k) => k.startsWith('htmltools-') && k !== CACHE).map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

function put(request, response) {
  if (response && (response.ok || response.type === 'opaque')) {
    const copy = response.clone();
    caches.open(CACHE).then((cache) => cache.put(request, copy));
  }
  return response;
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Pages: stale-while-revalidate, falling back to the cached homepage offline.
  if (req.mode === 'navigate' && url.origin === self.location.origin) {
    event.respondWith(
      caches.match(req, { ignoreSearch: true }).then((cached) => {
        const network = fetch(req)
          .then((res) => put(new Request(url.pathname), res))
          .catch(() => cached || caches.match('/'));
        return cached || network;
      }),
    );
    return;
  }

  // Same-origin assets are content-hashed, and Google Fonts files are
  // immutable: cache-first, filling the cache on first use.
  if (url.origin === self.location.origin || FONT_HOSTS.includes(url.hostname)) {
    event.respondWith(
      caches.match(req).then((cached) => cached || fetch(req).then((res) => put(req, res))),
    );
  }
});
`;
  writeFileSync(resolve(distDir, 'sw.js'), sw);
  log(
    `📴 generated sw.js — precaches ${pagePaths.length} pages + ${assetSet.size} assets (${(bytes / 1024).toFixed(0)} kB), cache htmltools-${version}`,
  );
}

// FAQ, "More tools" cross-link, and JSON-LD blocks are *not* injected here —
// they live in src/*.html, written by scripts/generate-sections.mjs so they
// show up in `npm run dev` and bundle through Parcel like any other markup.
// Re-run `npm run generate:sections` after editing src/tools.json.
log(`🎉 done in ${((Date.now() - t0) / 1000).toFixed(2)}s`);
