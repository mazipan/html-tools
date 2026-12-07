import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';

// formatBytes and buildStoreZip are classic-script globals from image-utils.js
// (see .ai/COMMON_BUGS.md — never import them).

// The pdfjs worker is copied to dist/ by scripts/build.mjs and its URL is
// injected into the HTML at build time (see the pdf-splitter TOOLS.md entry).
pdfjsLib.GlobalWorkerOptions.workerSrc = window.__PDF_WORKER_URL__;

const $ = (id) => document.getElementById(id);

// ── 1. Constants & defaults ────────────────────────────────────────────────
const SLUG = 'pdf-to-image';
const PREFS_KEY = `${SLUG}:prefs`;
const FORMATS = {
  png: { mime: 'image/png', ext: 'png', label: 'PNG', lossy: false, alpha: true },
  jpeg: { mime: 'image/jpeg', ext: 'jpg', label: 'JPEG', lossy: true, alpha: false },
  webp: { mime: 'image/webp', ext: 'webp', label: 'WebP', lossy: true, alpha: true },
};
const DPI_PRESETS = ['72', '150', '300'];
const DPI_HINTS = {
  72: 'Screen size — smallest files.',
  150: 'Sharp on screen, fine for print previews.',
  300: 'Print quality — about 17× the pixels of 72 DPI.',
};
const DEFAULTS = {
  format: 'png',
  quality: 0.85,
  dpi: '150',
  customDpi: 200,
  bg: 'white',
  bgColor: '#ffffff',
};
const THUMB_W = 240;
const MAX_SIDE = 16384; // most browsers refuse canvases wider/taller than this
const MAX_AREA = 268e6; // …or with more pixels than this (Chrome's limit)
const POOL = Math.max(1, Math.min(navigator.hardwareConcurrency || 4, 3)); // full-size canvases are memory-heavy

// ── 2. State ───────────────────────────────────────────────────────────────
const prefs = { ...DEFAULTS, ...loadPrefs() };
if (!FORMATS[prefs.format]) prefs.format = DEFAULTS.format;
if (![...DPI_PRESETS, 'custom'].includes(String(prefs.dpi))) prefs.dpi = DEFAULTS.dpi;
prefs.dpi = String(prefs.dpi);
if (!['white', 'transparent', 'custom'].includes(prefs.bg)) prefs.bg = DEFAULTS.bg;
const state = {
  pdfJsDoc: null,
  file: null,
  pageCount: 0,
  selection: [],
  anchor: null,
  busy: false,
  cancelled: false,
  loadToken: 0,
};
const thumbCache = new Map(); // 1-based page → data URL
const sizeCache = new Map(); // 1-based page → Promise<{ w, h }> in points (rotation applied)
let thumbObserver = null;
let statsToken = 0;

function loadPrefs() {
  try {
    const p = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
    return p && typeof p === 'object' ? p : {};
  } catch {
    return {};
  }
}
function savePrefs() {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {}
}

// ── 3. Elements ────────────────────────────────────────────────────────────
const els = {
  drop: $('drop'),
  dropFull: $('drop-full'),
  dropCompact: $('drop-compact'),
  fileInput: $('file-input'),
  sampleRow: $('sample-row'),
  sampleBtn: $('sample-btn'),
  loader: $('loader'),
  error: $('error'),
  workspace: $('workspace'),
  rangeInput: $('range-input'),
  rangeError: $('range-error'),
  selAll: $('sel-all'),
  selInvert: $('sel-invert'),
  selClear: $('sel-clear'),
  formatHint: $('format-hint'),
  qualityField: $('quality-field'),
  quality: $('quality'),
  qualityVal: $('quality-val'),
  dpiCustomRow: $('dpi-custom-row'),
  dpiCustom: $('dpi-custom'),
  dpiHint: $('dpi-hint'),
  bgRow: $('bg-row'),
  bgColor: $('bg-color'),
  bgColorBtn: $('bg-color-btn'),
  bgColorHex: $('bg-color-hex'),
  bgHint: $('bg-hint'),
  stem: $('filename-stem'),
  stemHint: $('stem-hint'),
  resetRow: $('reset-row'),
  resetBtn: $('reset-btn'),
  fileName: $('file-name'),
  selSummary: $('sel-summary'),
  stage: $('pages-stage'),
  grid: $('page-grid'),
  fileStats: $('file-stats'),
  warn: $('warn'),
  progress: $('progress'),
  progressCount: $('progress-count'),
  progressBar: $('progress-bar'),
  progressFill: $('progress-fill'),
  runBtn: $('run-btn'),
  cancelBtn: $('cancel-btn'),
  copyBtn: $('copy-btn'),
  runHint: $('run-hint'),
  clearBtn: $('clear-btn'),
  status: $('status'),
};
const canCopy = !!(navigator.clipboard?.write && window.ClipboardItem);

// ── 4. Pure logic ──────────────────────────────────────────────────────────
function plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

function groupConsecutive(pages) {
  const groups = [];
  for (const p of pages) {
    const run = groups[groups.length - 1];
    if (run && p === run[run.length - 1] + 1) run.push(p);
    else groups.push([p]);
  }
  return groups;
}

function toRangeString(pages) {
  return groupConsecutive(pages)
    .map((g) => (g.length === 1 ? `${g[0]}` : `${g[0]}-${g[g.length - 1]}`))
    .join(', ');
}

function parseRange(str, max) {
  const out = [];
  const seen = new Set();
  const add = (n) => {
    if (!seen.has(n)) {
      seen.add(n);
      out.push(n);
    }
  };
  for (const part of str
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)) {
    let m = part.match(/^(\d+)$/);
    if (m) {
      const n = Number(m[1]);
      if (n < 1 || n > max)
        throw new Error(`Page ${n} doesn't exist — this PDF has pages 1–${max}.`);
      add(n);
      continue;
    }
    m = part.match(/^(\d+)\s*-\s*(\d*)$/);
    if (m) {
      const from = Number(m[1]);
      const to = m[2] ? Number(m[2]) : max;
      if (from < 1 || from > max)
        throw new Error(`Page ${from} doesn't exist — this PDF has pages 1–${max}.`);
      if (to > max) throw new Error(`"${part}" ends past the last page (${max}).`);
      if (to < from) throw new Error(`"${part}" runs backwards — write it as ${to}-${from}.`);
      for (let i = from; i <= to; i++) add(i);
      continue;
    }
    throw new Error(`Can't read "${part}" — use pages and ranges like 1-3, 7, 9-.`);
  }
  return out;
}

function stemOf(name) {
  return name.replace(/\.pdf$/i, '') || 'document';
}

function currentDpi() {
  if (prefs.dpi !== 'custom') return Number(prefs.dpi);
  return Math.max(36, Math.min(600, Math.round(Number(prefs.customDpi)) || DEFAULTS.customDpi));
}

// Fill passed to pdf.js (it paints the canvas before drawing the page; a fully
// transparent fill keeps alpha). JPEG has no alpha, so it never gets "none".
function backgroundFor(format) {
  if (prefs.bg === 'custom') return prefs.bgColor;
  if (prefs.bg === 'transparent' && FORMATS[format].alpha) return 'rgba(0,0,0,0)';
  return '#ffffff';
}

function pxSize(pt, dpi) {
  return { w: Math.round((pt.w * dpi) / 72), h: Math.round((pt.h * dpi) / 72) };
}

function outName(stem, p, ext) {
  return `${stem}-page-${p}.${ext}`;
}

// A small multi-page PDF built on the fly with pdf-lib (loaded only when asked).
async function buildSamplePdf() {
  const { PDFDocument, StandardFonts, rgb } = await import('pdf-lib');
  const doc = await PDFDocument.create();
  doc.setTitle('Sample document');
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const TITLES = [
    'Cover',
    'Introduction',
    'Methods',
    'Results',
    'Wide chart',
    'Discussion',
    'Appendix',
    'Back matter',
  ];
  const COLORS = [
    [0.39, 0.4, 0.95],
    [0.05, 0.6, 0.5],
    [0.92, 0.45, 0.1],
    [0.85, 0.2, 0.4],
    [0.2, 0.55, 0.9],
    [0.55, 0.35, 0.85],
  ];
  TITLES.forEach((title, i) => {
    const page = doc.addPage(i === 4 ? [842, 595] : [595, 842]);
    const { width, height } = page.getSize();
    const color = rgb(...COLORS[i % COLORS.length]);
    const num = String(i + 1);
    page.drawRectangle({ x: 0, y: height - 110, width, height: 110, color });
    page.drawText(title, { x: 48, y: height - 70, size: 30, font: bold, color: rgb(1, 1, 1) });
    page.drawText(num, {
      x: (width - bold.widthOfTextAtSize(num, 200)) / 2,
      y: height / 2 - 90,
      size: 200,
      font: bold,
      color,
    });
    for (let l = 0; l < 7; l++)
      page.drawRectangle({
        x: 48,
        y: 160 - l * 15,
        width: (width - 96) * (l === 6 ? 0.55 : 1),
        height: 6,
        color: rgb(0.85, 0.86, 0.9),
      });
    page.drawText(`Sample document · page ${num} of ${TITLES.length}`, {
      x: 48,
      y: 40,
      size: 10,
      font: regular,
      color: rgb(0.45, 0.47, 0.52),
    });
  });
  return new File([await doc.save()], 'sample.pdf', { type: 'application/pdf' });
}

// ── 5. Render ──────────────────────────────────────────────────────────────
function showError(msg) {
  els.error.textContent = msg;
  els.error.classList.toggle('hidden', !msg);
}
function setStatus(msg) {
  els.status.textContent = msg;
}
function setPressed(attr, value) {
  document.querySelectorAll(`[data-${attr}]`).forEach((b) => {
    const on = b.dataset[attr] === value;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
  });
}

function renderOptions() {
  const fmt = FORMATS[prefs.format];
  setPressed('format', prefs.format);
  els.formatHint.textContent = fmt.lossy
    ? prefs.format === 'jpeg'
      ? 'Lossy and widely supported. No transparency.'
      : 'Lossy, smallest files, keeps transparency.'
    : 'Lossless — every pixel kept, largest files.';
  els.qualityField.classList.toggle('hidden', !fmt.lossy);
  els.quality.value = String(prefs.quality);
  els.qualityVal.textContent = Number(prefs.quality).toFixed(2);

  setPressed('dpi', prefs.dpi);
  els.dpiCustomRow.classList.toggle('hidden', prefs.dpi !== 'custom');
  if (document.activeElement !== els.dpiCustom) els.dpiCustom.value = String(prefs.customDpi);
  const dpi = currentDpi();
  els.dpiHint.textContent =
    DPI_HINTS[dpi] || `${dpi} DPI — ${(dpi / 72).toFixed(2)}× the page's point size.`;

  // "None" (transparent) is meaningless for JPEG: hide it rather than grey it out.
  const noneBtn = document.querySelector('[data-bg="transparent"]');
  noneBtn.classList.toggle('hidden', !fmt.alpha);
  const bg = prefs.bg === 'transparent' && !fmt.alpha ? 'white' : prefs.bg;
  setPressed('bg', bg);
  els.bgRow.classList.toggle('hidden', bg !== 'custom');
  els.bgColor.value = prefs.bgColor;
  els.bgColorBtn.style.setProperty('--color-btn-c', prefs.bgColor);
  els.bgColorHex.textContent = prefs.bgColor.slice(1).toUpperCase();
  els.bgHint.textContent =
    bg === 'transparent'
      ? 'Areas the PDF leaves unpainted stay transparent. Some viewers show them black.'
      : prefs.format === 'jpeg' && prefs.bg === 'transparent'
        ? 'JPEG has no transparency, so the page is filled with white.'
        : 'Fills behind the page content, like paper.';

  const changed = Object.keys(DEFAULTS).some((k) => String(prefs[k]) !== String(DEFAULTS[k]));
  els.resetRow.classList.toggle('hidden', !changed);
  renderNames();
  renderStats();
}

function renderNames() {
  if (!state.file) return;
  const stem = els.stem.value.trim() || stemOf(state.file.name);
  const ext = FORMATS[prefs.format].ext;
  const first = state.selection[0] || 1;
  els.stemHint.textContent =
    state.selection.length > 1
      ? `Files are named like ${outName(stem, first, ext)}, zipped as ${stem}-images.zip.`
      : `Saved as ${outName(stem, first, ext)}.`;
}

function renderSelection() {
  const sel = new Set(state.selection);
  for (const tile of els.grid.children) {
    const on = sel.has(Number(tile.dataset.page));
    tile.classList.toggle('is-selected', on);
    tile.setAttribute('aria-checked', String(on));
  }
  if (document.activeElement !== els.rangeInput) {
    els.rangeInput.value = toRangeString([...state.selection].sort((a, b) => a - b));
    setRangeError('');
  }
  const n = state.selection.length;
  els.selSummary.textContent = n
    ? `${n} of ${plural(state.pageCount, 'page')} selected`
    : plural(state.pageCount, 'page');
  els.selClear.classList.toggle('hidden', n === 0);
  els.selAll.classList.toggle('hidden', n === state.pageCount);
  renderAction();
  renderNames();
  renderStats();
}

function renderAction() {
  const n = state.selection.length;
  const fmt = FORMATS[prefs.format].label;
  if (!state.busy) {
    els.runBtn.innerHTML = `<svg class="icon" aria-hidden="true"><use href="#icon-download"/></svg> <span>${
      n > 1 ? `Download ${n} ${fmt}s (zip)` : `Download ${fmt}`
    }</span>`;
  }
  els.runBtn.classList.toggle('hidden', !n);
  els.copyBtn.classList.toggle('hidden', !(canCopy && n === 1) || state.busy);
  els.runHint.textContent = n ? '' : 'Select at least one page to export.';
  els.runHint.classList.toggle('hidden', !!n);
}

function setRangeError(msg) {
  els.rangeError.textContent = msg;
  els.rangeError.classList.toggle('hidden', !msg);
  els.rangeInput.setAttribute('aria-invalid', msg ? 'true' : 'false');
}

function pageSize(p) {
  if (!sizeCache.has(p)) {
    sizeCache.set(
      p,
      state.pdfJsDoc.getPage(p).then((page) => {
        const vp = page.getViewport({ scale: 1 });
        return { w: vp.width, h: vp.height };
      }),
    );
  }
  return sizeCache.get(p);
}

// Output pixel size of the selected pages + a warning for canvases the
// browser is likely to refuse.
async function renderStats() {
  if (!state.pdfJsDoc) return;
  const token = ++statsToken;
  const pages = [...state.selection].sort((a, b) => a - b);
  const dpi = currentDpi();
  const base = `<span><span class="stats-key">Pages</span><b>${state.pageCount}</b></span><span><span class="stats-key">Size</span><b>${formatBytes(state.file.size)}</b></span>`;
  if (!pages.length) {
    els.fileStats.innerHTML = base;
    showWarn('');
    return;
  }
  const sizes = await Promise.all(pages.slice(0, 2000).map((p) => pageSize(p).catch(() => null)));
  if (token !== statsToken) return;
  const px = sizes.filter(Boolean).map((s) => pxSize(s, dpi));
  if (!px.length) return;
  const same = px.every((s) => s.w === px[0].w && s.h === px[0].h);
  const big = px.reduce((a, s) => (s.w * s.h > a.w * a.h ? s : a), px[0]);
  els.fileStats.innerHTML = `${base}<span><span class="stats-key">Output</span><b>${same ? '' : 'up to '}${big.w} × ${big.h} px</b> at ${dpi} DPI</span>`;
  const tooBig = pages.filter(
    (_, i) => px[i] && (px[i].w > MAX_SIDE || px[i].h > MAX_SIDE || px[i].w * px[i].h > MAX_AREA),
  );
  showWarn(
    tooBig.length
      ? `${tooBig.length === 1 ? `Page ${tooBig[0]} would be` : `${tooBig.length} pages would be`} larger than browsers can render (${big.w} × ${big.h} px). Lower the resolution.`
      : '',
  );
}

function showWarn(msg) {
  els.warn.textContent = msg;
  els.warn.classList.toggle('hidden', !msg);
}

function setLoaded(loaded) {
  els.workspace.classList.toggle('hidden', !loaded);
  els.sampleRow.classList.toggle('hidden', loaded);
  els.drop.classList.toggle('compact', loaded);
  els.dropFull.classList.toggle('hidden', loaded);
  els.dropCompact.classList.toggle('hidden', !loaded);
}

// ── Thumbnails (lazy, cached) ──────────────────────────────────────────────
async function renderThumb(p, face) {
  let url = thumbCache.get(p);
  if (!url) {
    const doc = state.pdfJsDoc;
    if (!doc) return;
    try {
      const page = await doc.getPage(p);
      const base = page.getViewport({ scale: 1 });
      const vp = page.getViewport({ scale: THUMB_W / base.width });
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(vp.width);
      canvas.height = Math.round(vp.height);
      await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
      page.cleanup();
      url = canvas.toDataURL('image/jpeg', 0.85);
      canvas.width = 0;
      if (doc !== state.pdfJsDoc) return;
      thumbCache.set(p, url);
    } catch {
      return;
    }
  }
  const img = document.createElement('img');
  img.src = url;
  img.alt = '';
  img.draggable = false;
  face.replaceChildren(img);
}

function renderGrid() {
  thumbObserver?.disconnect();
  thumbObserver = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        thumbObserver.unobserve(entry.target);
        renderThumb(Number(entry.target.dataset.page), entry.target.querySelector('.thumb-face'));
      }
    },
    { root: els.stage, rootMargin: '300px' },
  );
  const frag = document.createDocumentFragment();
  for (let p = 1; p <= state.pageCount; p++) {
    const tile = document.createElement('div');
    tile.className = 'thumb-tile';
    tile.tabIndex = p === 1 ? 0 : -1;
    tile.setAttribute('role', 'checkbox');
    tile.setAttribute('aria-checked', 'false');
    tile.setAttribute('aria-label', `Page ${p}`);
    tile.dataset.page = String(p);
    tile.innerHTML = `<span class="thumb-check" aria-hidden="true"><svg class="icon" aria-hidden="true"><use href="#lu-check"/></svg></span>
      <div class="thumb-face"><svg class="icon" aria-hidden="true"><use href="#lu-file-text"/></svg></div>
      <div class="thumb-cap"><span>Page ${p}</span></div>`;
    frag.appendChild(tile);
    thumbObserver.observe(tile);
  }
  els.grid.replaceChildren(frag);
  renderSelection();
}

// ── Actions ────────────────────────────────────────────────────────────────
function triggerDownload(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

async function loadFile(file) {
  if (!file) return;
  if (file.type !== 'application/pdf' && !/\.pdf$/i.test(file.name)) {
    showError(`"${file.name}" isn't a PDF. Drop a .pdf file.`);
    return;
  }
  if (state.busy) cancel();
  const token = ++state.loadToken;
  showError('');
  setStatus('');
  els.loader.classList.remove('hidden');
  try {
    const buf = await file.arrayBuffer();
    const pdfJsDoc = await pdfjsLib.getDocument({ data: new Uint8Array(buf) }).promise;
    if (token !== state.loadToken) {
      pdfJsDoc.destroy();
      return;
    }
    resetDoc();
    Object.assign(state, { pdfJsDoc, file, pageCount: pdfJsDoc.numPages });
    // Exporting the whole document is the common case: start with every page selected.
    state.selection = Array.from({ length: state.pageCount }, (_, i) => i + 1);
    els.stem.value = stemOf(file.name);
    els.fileName.textContent = file.name;
    els.fileName.title = file.name;
    setLoaded(true);
    renderGrid();
  } catch (err) {
    const msg =
      err?.name === 'PasswordException'
        ? `"${file.name}" is password-protected. Remove the password first, then try again.`
        : `Couldn't read "${file.name}" as a PDF: ${err?.message || err}`;
    showError(msg);
  } finally {
    if (token === state.loadToken) els.loader.classList.add('hidden');
  }
}

function resetDoc() {
  state.pdfJsDoc?.destroy();
  thumbObserver?.disconnect();
  thumbCache.clear();
  sizeCache.clear();
  Object.assign(state, { pdfJsDoc: null, file: null, pageCount: 0, selection: [], anchor: null });
}

function clearAll() {
  if (state.busy) cancel();
  state.loadToken++;
  resetDoc();
  els.grid.replaceChildren();
  setLoaded(false);
  showError('');
  showWarn('');
  setStatus('');
  els.loader.classList.add('hidden');
}

async function renderPageToBlob(p, format, dpi) {
  const page = await state.pdfJsDoc.getPage(p);
  const viewport = page.getViewport({ scale: dpi / 72 });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  try {
    await page.render({
      canvasContext: canvas.getContext('2d'),
      viewport,
      background: backgroundFor(format),
    }).promise;
    const f = FORMATS[format];
    const blob = await new Promise((resolve) =>
      canvas.toBlob(resolve, f.mime, f.lossy ? Number(prefs.quality) : undefined),
    );
    if (!blob)
      throw new Error(
        `page ${p} is too large to render at ${dpi} DPI (${canvas.width} × ${canvas.height} px)`,
      );
    return blob;
  } finally {
    page.cleanup();
    canvas.width = 0; // free the backing store right away
  }
}

function setBusy(busy) {
  state.busy = busy;
  els.runBtn.disabled = busy;
  els.cancelBtn.classList.toggle('hidden', !busy);
  els.progress.classList.toggle('hidden', !busy);
  if (busy)
    els.runBtn.innerHTML =
      '<svg class="icon" aria-hidden="true"><use href="#icon-download"/></svg> <span>Working…</span>';
  renderAction();
}

function setProgress(done, total) {
  const pct = Math.round((done / total) * 100);
  els.progressFill.style.width = `${pct}%`;
  els.progressBar.setAttribute('aria-valuenow', String(pct));
  els.progressCount.textContent = `${done} / ${total}`;
}

async function run() {
  const pages = [...state.selection].sort((a, b) => a - b);
  if (!state.pdfJsDoc || !pages.length || state.busy) return;
  const format = prefs.format;
  const dpi = currentDpi();
  const ext = FORMATS[format].ext;
  const stem = els.stem.value.trim() || stemOf(state.file.name);
  const doc = state.pdfJsDoc;
  state.cancelled = false;
  showError('');
  setStatus('');
  setBusy(true);
  setProgress(0, pages.length);
  const results = new Array(pages.length);
  let next = 0;
  let done = 0;
  try {
    // Small pool: a 300 DPI page is ~35 MB of canvas, so don't run one per core.
    const worker = async () => {
      while (next < pages.length && !state.cancelled && doc === state.pdfJsDoc) {
        const i = next++;
        results[i] = { p: pages[i], blob: await renderPageToBlob(pages[i], format, dpi) };
        setProgress(++done, pages.length);
      }
    };
    await Promise.all(Array.from({ length: Math.min(POOL, pages.length) }, worker));
    if (state.cancelled || doc !== state.pdfJsDoc) {
      setStatus(`Cancelled after ${plural(done, 'page')}.`);
      return;
    }
    const total = results.reduce((s, r) => s + r.blob.size, 0);
    if (results.length === 1) {
      triggerDownload(results[0].blob, outName(stem, results[0].p, ext));
      setStatus(`Saved ${outName(stem, results[0].p, ext)} · ${formatBytes(total)}`);
    } else {
      setStatus('Zipping…');
      const zip = await buildStoreZip(
        results.map((r) => ({ name: outName(stem, r.p, ext), blob: r.blob })),
      );
      triggerDownload(zip, `${stem}-images.zip`);
      setStatus(
        `Saved ${plural(results.length, 'image')} · ${formatBytes(total)} (avg ${formatBytes(Math.round(total / results.length))})`,
      );
    }
  } catch (err) {
    console.error(err);
    state.cancelled = true;
    showError(`Couldn't render: ${err?.message || err}. Try a lower resolution.`);
  } finally {
    setBusy(false);
  }
}

function cancel() {
  if (state.busy) state.cancelled = true;
}

async function copyImage() {
  const p = state.selection[0];
  if (!p || state.busy) return;
  const orig = els.copyBtn.innerHTML;
  try {
    // The clipboard reliably takes PNG only, whatever the export format.
    const blob = await renderPageToBlob(p, 'png', currentDpi());
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    els.copyBtn.textContent = '✓ Copied!';
    setStatus(`Copied page ${p} as PNG · ${formatBytes(blob.size)}`);
  } catch (err) {
    showError(`Couldn't copy to the clipboard: ${err?.message || err}`);
  }
  setTimeout(() => {
    els.copyBtn.innerHTML = orig;
  }, 1500);
}

// ── Selection ──────────────────────────────────────────────────────────────
function setSelection(pages) {
  state.selection = pages;
  renderSelection();
}
function togglePage(p, e = {}) {
  const sel = state.selection;
  if (e.shiftKey && state.anchor != null) {
    const step = p >= state.anchor ? 1 : -1;
    const next = [...sel];
    for (let i = state.anchor; i !== p + step; i += step) if (!next.includes(i)) next.push(i);
    setSelection(next);
  } else {
    setSelection(sel.includes(p) ? sel.filter((x) => x !== p) : [...sel, p]);
  }
  state.anchor = p;
}
function allPages() {
  return Array.from({ length: state.pageCount }, (_, i) => i + 1);
}
function focusTile(p) {
  const tile = els.grid.querySelector(`[data-page="${p}"]`);
  if (!tile) return;
  for (const t of els.grid.children) t.tabIndex = t === tile ? 0 : -1;
  tile.focus();
}
function gridColumns() {
  return getComputedStyle(els.grid).gridTemplateColumns.split(' ').length || 1;
}

// ── 6. Events ──────────────────────────────────────────────────────────────
els.fileInput.addEventListener('change', () => {
  const f = els.fileInput.files?.[0];
  if (f) loadFile(f);
  els.fileInput.value = '';
});

let dragDepth = 0;
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
document.addEventListener('dragenter', (e) => {
  if (!hasFiles(e)) return;
  dragDepth++;
  els.drop.classList.add('dragover');
});
document.addEventListener('dragleave', (e) => {
  if (!hasFiles(e)) return;
  if (--dragDepth <= 0) {
    dragDepth = 0;
    els.drop.classList.remove('dragover');
  }
});
document.addEventListener('dragover', (e) => {
  if (hasFiles(e)) e.preventDefault();
});
document.addEventListener('drop', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  els.drop.classList.remove('dragover');
  const files = [...e.dataTransfer.files];
  const pdf = files.find((f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name));
  if (pdf) loadFile(pdf);
  else if (files.length) showError(`"${files[0].name}" isn't a PDF. Drop a .pdf file.`);
});

els.sampleBtn.addEventListener('click', async () => {
  els.sampleBtn.disabled = true;
  try {
    await loadFile(await buildSamplePdf());
  } catch (err) {
    showError(`Couldn't build the sample: ${err?.message || err}`);
  } finally {
    els.sampleBtn.disabled = false;
  }
});

els.grid.addEventListener('click', (e) => {
  const tile = e.target.closest('.thumb-tile');
  if (!tile) return;
  const p = Number(tile.dataset.page);
  togglePage(p, e);
  focusTile(p);
});
els.grid.addEventListener('keydown', (e) => {
  const tile = e.target.closest('.thumb-tile');
  if (!tile) return;
  const p = Number(tile.dataset.page);
  const cols = gridColumns();
  const moves = {
    ArrowRight: 1,
    ArrowLeft: -1,
    ArrowDown: cols,
    ArrowUp: -cols,
    Home: -Infinity,
    End: Infinity,
  };
  if (e.key in moves) {
    e.preventDefault();
    const to = Math.max(1, Math.min(state.pageCount, p + moves[e.key]));
    if (e.shiftKey) {
      setSelection([
        ...state.selection,
        ...[p, to].filter((x, i, a) => a.indexOf(x) === i && !state.selection.includes(x)),
      ]);
      state.anchor = to;
    }
    focusTile(to);
  } else if (e.key === ' ' || e.key === 'Enter') {
    e.preventDefault();
    togglePage(p, e);
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
    e.preventDefault();
    setSelection(allPages());
  }
});

els.rangeInput.addEventListener('input', () => {
  try {
    const pages = parseRange(els.rangeInput.value, state.pageCount);
    setRangeError('');
    state.selection = pages;
    renderSelection();
  } catch (err) {
    setRangeError(err.message);
  }
});
els.rangeInput.addEventListener('blur', () => {
  if (els.rangeInput.getAttribute('aria-invalid') !== 'true') renderSelection();
});
els.selAll.addEventListener('click', () => setSelection(allPages()));
els.selInvert.addEventListener('click', () =>
  setSelection(allPages().filter((p) => !state.selection.includes(p))),
);
els.selClear.addEventListener('click', () => setSelection([]));

function setPref(key, value) {
  prefs[key] = value;
  savePrefs();
  renderOptions();
  renderAction();
}
document
  .querySelectorAll('[data-format]')
  .forEach((b) => b.addEventListener('click', () => setPref('format', b.dataset.format)));
document.querySelectorAll('[data-dpi]').forEach((b) =>
  b.addEventListener('click', () => {
    setPref('dpi', b.dataset.dpi);
    if (b.dataset.dpi === 'custom') els.dpiCustom.focus();
  }),
);
document
  .querySelectorAll('[data-bg]')
  .forEach((b) => b.addEventListener('click', () => setPref('bg', b.dataset.bg)));
els.quality.addEventListener('input', () => setPref('quality', Number(els.quality.value)));
els.dpiCustom.addEventListener('input', () => {
  if (els.dpiCustom.value !== '') setPref('customDpi', Number(els.dpiCustom.value));
});
els.dpiCustom.addEventListener('change', () => {
  prefs.customDpi = currentDpi();
  els.dpiCustom.value = String(prefs.customDpi);
  setPref('customDpi', prefs.customDpi);
});
els.bgColor.addEventListener('input', () => setPref('bgColor', els.bgColor.value));
els.stem.addEventListener('input', renderNames);
els.resetBtn.addEventListener('click', () => {
  Object.assign(prefs, DEFAULTS);
  savePrefs();
  renderOptions();
  renderAction();
});

els.runBtn.addEventListener('click', run);
els.cancelBtn.addEventListener('click', cancel);
els.copyBtn.addEventListener('click', copyImage);
els.clearBtn.addEventListener('click', clearAll);

document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && state.pdfJsDoc) {
    e.preventDefault();
    run();
  } else if (e.key === 'Escape' && state.busy) {
    cancel();
  }
});

// ── 7. Init ────────────────────────────────────────────────────────────────
renderOptions();
