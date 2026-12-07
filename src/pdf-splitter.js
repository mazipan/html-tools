import { PDFDocument, rgb, StandardFonts } from 'pdf-lib';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';

// formatBytes and buildStoreZip are classic-script globals from image-utils.js
// (see .ai/COMMON_BUGS.md — never import them).

// The pdfjs worker is copied to dist/ as a static hashed .js file by
// scripts/build.mjs and its URL is injected into the HTML at build time.
// Reading it from window avoids any Parcel url: / new URL() bundling quirks
// that produce extensionless filenames on some CI hosts.
pdfjsLib.GlobalWorkerOptions.workerSrc = window.__PDF_WORKER_URL__;

const $ = (id) => document.getElementById(id);

// ── 1. Constants & defaults ────────────────────────────────────────────────
const SLUG = 'pdf-splitter';
const PREFS_KEY = `${SLUG}:prefs`;
const DEFAULTS = { mode: 'extract', group: true };
const THUMB_W = 240; // px — rendered once per page, shown at ~120 CSS px (2× for HiDPI)

// ── 2. State ───────────────────────────────────────────────────────────────
const prefs = { ...DEFAULTS, ...loadPrefs() };
if (!['extract', 'split'].includes(prefs.mode)) prefs.mode = DEFAULTS.mode;
const state = {
  srcDoc: null, // pdf-lib document (for copying pages)
  pdfJsDoc: null, // pdf.js document (for thumbnails)
  file: null,
  pageCount: 0,
  selection: [], // 1-based page numbers, in the order they were picked
  anchor: null, // last clicked page, for Shift-click ranges
  busy: false,
  loadToken: 0,
};
const thumbCache = new Map(); // 1-based page → data URL
let thumbObserver = null;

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
  modeHint: $('mode-hint'),
  groupField: $('group-field'),
  toggleGroup: $('toggle-group'),
  extractNameField: $('extract-name-field'),
  extractName: $('extract-name'),
  splitNameField: $('split-name-field'),
  splitName: $('split-name'),
  splitNameHint: $('split-name-hint'),
  resetRow: $('reset-row'),
  resetBtn: $('reset-btn'),
  fileName: $('file-name'),
  selSummary: $('sel-summary'),
  stage: $('pages-stage'),
  grid: $('page-grid'),
  fileStats: $('file-stats'),
  runBtn: $('run-btn'),
  runHint: $('run-hint'),
  clearBtn: $('clear-btn'),
  status: $('status'),
};

// ── 4. Pure logic ──────────────────────────────────────────────────────────
function plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

// Group consecutive page numbers: [1,2,3,7,9,10] → [[1,2,3],[7],[9,10]]
function groupConsecutive(pages) {
  const groups = [];
  for (const p of pages) {
    const run = groups[groups.length - 1];
    if (run && p === run[run.length - 1] + 1) run.push(p);
    else groups.push([p]);
  }
  return groups;
}

// Pages (in order) → compact range string. Only ascending runs collapse, so
// a picked order like [5, 2, 3, 4] reads "5, 2-4" and parses back the same.
function toRangeString(pages) {
  return groupConsecutive(pages)
    .map((g) => (g.length === 1 ? `${g[0]}` : `${g[0]}-${g[g.length - 1]}`))
    .join(', ');
}

// Range string → 1-based pages in typed order (duplicates dropped).
// Throws an Error naming the bad part.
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

function splitFileName(stem, group) {
  return group.length === 1
    ? `${stem}-page-${group[0]}.pdf`
    : `${stem}-pages-${group[0]}-${group[group.length - 1]}.pdf`;
}

function splitGroups() {
  const sorted = [...state.selection].sort((a, b) => a - b);
  return prefs.group ? groupConsecutive(sorted) : sorted.map((p) => [p]);
}

// A small multi-page PDF built on the fly — no bundled binaries.
async function buildSamplePdf() {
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

function renderOptions() {
  document.querySelectorAll('[data-mode]').forEach((b) => {
    const on = b.dataset.mode === prefs.mode;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
  });
  const split = prefs.mode === 'split';
  els.modeHint.textContent = split
    ? 'One PDF per page (or per run of pages), bundled as a zip.'
    : 'Selected pages go into one PDF, in the order you picked them.';
  els.groupField.classList.toggle('hidden', !split);
  els.toggleGroup.checked = prefs.group;
  els.extractNameField.classList.toggle('hidden', split);
  els.splitNameField.classList.toggle('hidden', !split);
  els.resetRow.classList.toggle(
    'hidden',
    prefs.mode === DEFAULTS.mode && prefs.group === DEFAULTS.group,
  );
}

function renderSelection() {
  const sel = state.selection;
  const order = new Map(sel.map((p, i) => [p, i + 1]));
  const showOrder = prefs.mode === 'extract';
  for (const tile of els.grid.children) {
    const p = Number(tile.dataset.page);
    const on = order.has(p);
    tile.classList.toggle('is-selected', on);
    tile.setAttribute('aria-checked', String(on));
    const check = tile.querySelector('.thumb-check');
    if (on && showOrder) check.textContent = String(order.get(p));
    else check.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#lu-check"/></svg>';
  }
  if (document.activeElement !== els.rangeInput) {
    els.rangeInput.value = toRangeString(sel);
    setRangeError('');
  }
  const n = sel.length;
  els.selSummary.textContent = n
    ? `${n} of ${plural(state.pageCount, 'page')} selected`
    : `${plural(state.pageCount, 'page')}`;
  els.selClear.classList.toggle('hidden', n === 0);
  els.selAll.classList.toggle('hidden', n === state.pageCount);
  renderAction();
}

function renderAction() {
  const n = state.selection.length;
  const icon = '<svg class="icon" aria-hidden="true"><use href="#icon-download"/></svg>';
  let label = '';
  let hint = '';
  if (prefs.mode === 'extract') {
    label = n ? `Download PDF (${plural(n, 'page')})` : '';
  } else {
    const files = splitGroups().length;
    label = files === 1 ? 'Download PDF' : `Download ${files} PDFs (zip)`;
    const stem = els.splitName.value.trim() || 'document';
    const first = splitGroups()[0];
    els.splitNameHint.textContent = first
      ? `Files are named like ${splitFileName(stem, first)}`
      : '';
  }
  if (!n)
    hint =
      'Select the pages you want — click a page, Shift-click for a range, or type ranges in Pages.';
  if (!state.busy) els.runBtn.innerHTML = `${icon} <span>${label}</span>`;
  els.runBtn.classList.toggle('hidden', !n);
  els.runHint.textContent = hint;
  els.runHint.classList.toggle('hidden', !hint);
}

function setRangeError(msg) {
  els.rangeError.textContent = msg;
  els.rangeError.classList.toggle('hidden', !msg);
  els.rangeInput.setAttribute('aria-invalid', msg ? 'true' : 'false');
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
      if (doc !== state.pdfJsDoc) return; // a different PDF was loaded meanwhile
      thumbCache.set(p, url);
    } catch {
      return; // keep the placeholder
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
    tile.innerHTML = `<span class="thumb-check" aria-hidden="true"></span>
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
  const token = ++state.loadToken;
  showError('');
  setStatus('');
  els.loader.classList.remove('hidden');
  try {
    const buf = await file.arrayBuffer();
    // pdf-lib keeps its own parse for copying pages; pdf.js gets a copy for thumbnails.
    const srcDoc = await PDFDocument.load(buf, { ignoreEncryption: true });
    const pdfJsDoc = await pdfjsLib.getDocument({ data: new Uint8Array(buf) }).promise;
    if (token !== state.loadToken) {
      pdfJsDoc.destroy();
      return;
    }
    resetDoc();
    Object.assign(state, { srcDoc, pdfJsDoc, file, pageCount: srcDoc.getPageCount() });
    const stem = stemOf(file.name);
    els.extractName.value = `${stem}-extract.pdf`;
    els.splitName.value = stem;
    els.fileName.textContent = file.name;
    els.fileName.title = file.name;
    els.fileStats.innerHTML = `<span><span class="stats-key">Pages</span><b>${state.pageCount}</b></span><span><span class="stats-key">Size</span><b>${formatBytes(file.size)}</b></span>`;
    setLoaded(true);
    renderGrid();
  } catch (err) {
    const msg = /password|encrypt/i.test(String(err?.message))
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
  Object.assign(state, {
    srcDoc: null,
    pdfJsDoc: null,
    file: null,
    pageCount: 0,
    selection: [],
    anchor: null,
  });
}

function clearAll() {
  state.loadToken++;
  resetDoc();
  els.grid.replaceChildren();
  setLoaded(false);
  showError('');
  setStatus('');
  els.loader.classList.add('hidden');
}

async function buildPdf(pages) {
  const out = await PDFDocument.create();
  const copied = await out.copyPages(
    state.srcDoc,
    pages.map((p) => p - 1),
  );
  for (const page of copied) out.addPage(page);
  return new Blob([await out.save()], { type: 'application/pdf' });
}

async function run() {
  if (!state.srcDoc || !state.selection.length || state.busy) return;
  state.busy = true;
  showError('');
  els.runBtn.disabled = true;
  els.runBtn.innerHTML =
    '<svg class="icon" aria-hidden="true"><use href="#icon-download"/></svg> <span>Working…</span>';
  try {
    if (prefs.mode === 'extract') {
      setStatus('Extracting…');
      const blob = await buildPdf(state.selection);
      const name = els.extractName.value.trim() || `${stemOf(state.file.name)}-extract.pdf`;
      triggerDownload(blob, /\.pdf$/i.test(name) ? name : `${name}.pdf`);
      setStatus(`Saved ${plural(state.selection.length, 'page')} · ${formatBytes(blob.size)}`);
    } else {
      const groups = splitGroups();
      const stem = els.splitName.value.trim() || stemOf(state.file.name);
      const entries = [];
      for (const [i, group] of groups.entries()) {
        setStatus(`Building file ${i + 1} of ${groups.length}…`);
        entries.push({ name: splitFileName(stem, group), blob: await buildPdf(group) });
      }
      if (entries.length === 1) {
        triggerDownload(entries[0].blob, entries[0].name);
        setStatus(`Saved ${entries[0].name} · ${formatBytes(entries[0].blob.size)}`);
      } else {
        setStatus('Zipping…');
        const zip = await buildStoreZip(entries);
        triggerDownload(zip, `${stem}-split.zip`);
        setStatus(`Saved ${entries.length} PDFs · ${formatBytes(zip.size)} zip`);
      }
    }
  } catch (err) {
    console.error(err);
    showError(`Couldn't build the output: ${err?.message || err}`);
    setStatus('');
  } finally {
    state.busy = false;
    els.runBtn.disabled = false;
    renderAction();
  }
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

// Columns in the current grid layout, for ↑/↓.
function gridColumns() {
  return getComputedStyle(els.grid).gridTemplateColumns.split(' ').length || 1;
}

// ── 6. Events ──────────────────────────────────────────────────────────────
els.fileInput.addEventListener('change', () => {
  const f = els.fileInput.files?.[0];
  if (f) loadFile(f);
  els.fileInput.value = '';
});

// Drop anywhere on the page.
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
      // Shift+arrow extends the selection to the page it lands on.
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
  } else if (e.key === 'Escape') {
    setSelection([]);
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
  if (els.rangeInput.getAttribute('aria-invalid') !== 'true')
    els.rangeInput.value = toRangeString(state.selection);
});

els.selAll.addEventListener('click', () => setSelection(allPages()));
els.selInvert.addEventListener('click', () =>
  setSelection(allPages().filter((p) => !state.selection.includes(p))),
);
els.selClear.addEventListener('click', () => setSelection([]));

document.querySelectorAll('[data-mode]').forEach((b) =>
  b.addEventListener('click', () => {
    prefs.mode = b.dataset.mode;
    savePrefs();
    renderOptions();
    renderSelection();
  }),
);
els.toggleGroup.addEventListener('change', () => {
  prefs.group = els.toggleGroup.checked;
  savePrefs();
  renderOptions();
  renderAction();
});
els.splitName.addEventListener('input', renderAction);
els.resetBtn.addEventListener('click', () => {
  Object.assign(prefs, DEFAULTS);
  savePrefs();
  renderOptions();
  renderSelection();
});

els.runBtn.addEventListener('click', run);
els.clearBtn.addEventListener('click', clearAll);

document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && state.srcDoc) {
    e.preventDefault();
    run();
  }
});

// ── 7. Init ────────────────────────────────────────────────────────────────
renderOptions();
