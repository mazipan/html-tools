import { degrees, PDFDocument, rgb, StandardFonts } from 'pdf-lib';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';

// formatBytes is a classic-script global from image-utils.js (see COMMON_BUGS).

// The pdfjs worker is copied to dist/ as a static hashed .js file by
// scripts/build.mjs and its URL is injected into the HTML at build time.
pdfjsLib.GlobalWorkerOptions.workerSrc = window.__PDF_WORKER_URL__;

const $ = (id) => document.getElementById(id);

// ── 1. Constants ───────────────────────────────────────────────────────────
const THUMB_W = 240;
const MAX_UNDO = 50;
const ICON = (id) => `<svg class="icon" aria-hidden="true"><use href="#${id}"/></svg>`;

// ── 2. State ───────────────────────────────────────────────────────────────
// pages: the output document, in order. Each entry points at a source page
// and carries the absolute /Rotate it will be written with.
const state = {
  srcDoc: null,
  pdfJsDoc: null,
  file: null,
  pages: [], // Array<{ id, src (0-based), rotation: 0|90|180|270 }>
  orig: [],
  selected: new Set(), // page ids
  anchor: null, // id of the last clicked page, for Shift-click ranges
  undo: [],
  redo: [],
  busy: false,
  loadToken: 0,
};
let nextId = 1;
let dragId = null;
const thumbCache = new Map(); // 0-based source index → { url, aspect } (unrotated)
let thumbObserver = null;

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
  selAll: $('sel-all'),
  selInvert: $('sel-invert'),
  selClear: $('sel-clear'),
  rotateLabel: $('rotate-label'),
  rotCcw: $('rot-ccw'),
  rotCw: $('rot-cw'),
  rot180: $('rot-180'),
  deleteRow: $('delete-row'),
  deleteSel: $('delete-sel'),
  outName: $('out-name'),
  fileName: $('file-name'),
  selSummary: $('sel-summary'),
  undoBtn: $('undo-btn'),
  redoBtn: $('redo-btn'),
  revertBtn: $('revert-btn'),
  stage: $('pages-stage'),
  grid: $('page-grid'),
  fileStats: $('file-stats'),
  runBtn: $('run-btn'),
  clearBtn: $('clear-btn'),
  status: $('status'),
};

// ── 4. Pure logic ──────────────────────────────────────────────────────────
function plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}
const norm = (deg) => ((deg % 360) + 360) % 360;
const clonePages = (pages) => pages.map((p) => ({ ...p }));
const samePages = (a, b) =>
  a.length === b.length && a.every((p, i) => p.src === b[i].src && p.rotation === b[i].rotation);

// Width/height (as % of the 3:4 face) for an unrotated thumbnail of the given
// aspect (w/h) so that, once rotated by `rot`, it fits the face exactly.
function thumbBox(aspect, rot) {
  const FW = 1;
  const FH = 4 / 3;
  let w;
  let h;
  if (rot % 180 === 0) {
    if (aspect > FW / FH) [w, h] = [FW, FW / aspect];
    else [w, h] = [FH * aspect, FH];
  } else if (1 / aspect > FW / FH) {
    // rotated, its width is our height
    [h, w] = [FW, FW * aspect];
  } else {
    [w, h] = [FH, FH / aspect];
  }
  return { w: (w / FW) * 100, h: (h / FH) * 100 };
}

function stemOf(name) {
  return name.replace(/\.pdf$/i, '') || 'document';
}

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

function setLoaded(loaded) {
  els.workspace.classList.toggle('hidden', !loaded);
  els.sampleRow.classList.toggle('hidden', loaded);
  els.drop.classList.toggle('compact', loaded);
  els.dropFull.classList.toggle('hidden', loaded);
  els.dropCompact.classList.toggle('hidden', !loaded);
}

function applyThumb(img, entry, rot) {
  const box = thumbBox(entry.aspect, rot);
  img.style.width = `${box.w}%`;
  img.style.height = `${box.h}%`;
  img.style.setProperty('--pm-r', `${rot}deg`);
}

function showThumb(tile) {
  const entry = thumbCache.get(Number(tile.dataset.src));
  if (!entry) return false;
  const face = tile.querySelector('.thumb-face');
  let img = face.querySelector('img');
  if (!img) {
    img = document.createElement('img');
    img.className = 'pm-thumb';
    img.alt = '';
    img.draggable = false;
    img.src = entry.url;
    face.replaceChildren(img);
  }
  applyThumb(img, entry, Number(tile.dataset.rotation));
  return true;
}

// Thumbnails are rendered with rotation 0 and turned with CSS, so rotating a
// page never re-renders it (and pages that already carry /Rotate aren't
// turned twice).
async function renderThumb(src) {
  if (thumbCache.has(src)) return;
  const doc = state.pdfJsDoc;
  if (!doc) return;
  try {
    const page = await doc.getPage(src + 1);
    const base = page.getViewport({ scale: 1, rotation: 0 });
    const vp = page.getViewport({ scale: THUMB_W / base.width, rotation: 0 });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(vp.width);
    canvas.height = Math.round(vp.height);
    await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
    page.cleanup();
    const url = canvas.toDataURL('image/jpeg', 0.85);
    canvas.width = 0;
    if (doc !== state.pdfJsDoc) return;
    thumbCache.set(src, { url, aspect: base.width / base.height });
    for (const t of els.grid.querySelectorAll(`[data-src="${src}"]`)) showThumb(t);
  } catch {
    // keep the placeholder
  }
}

function tileHtml(pg, idx) {
  const moved = pg.src !== idx;
  const rot = pg.rotation;
  const one = state.pages.length <= 1;
  return `<span class="thumb-check" aria-hidden="true">${ICON('lu-check')}</span>
    <div class="thumb-face">${ICON('lu-file-text')}</div>
    <div class="thumb-cap">
      <span><span class="pm-num">${idx + 1}</span>${moved ? ` <span class="pm-src">p.${pg.src + 1}</span>` : ''}${rot ? ` <span class="pm-rot">${rot}°</span>` : ''}</span>
      <span class="pm-actions">
        <button type="button" class="btn-icon btn-icon-sm ghost pm-move${idx === 0 ? ' hidden' : ''}" data-act="up" tabindex="-1" aria-label="Move page ${idx + 1} earlier">${ICON('icon-arrow-left')}</button>
        <button type="button" class="btn-icon btn-icon-sm ghost pm-move${idx === state.pages.length - 1 ? ' hidden' : ''}" data-act="down" tabindex="-1" aria-label="Move page ${idx + 1} later">${ICON('icon-arrow-right')}</button>
        <button type="button" class="btn-icon btn-icon-sm ghost" data-act="rotate" tabindex="-1" aria-label="Rotate page ${idx + 1} clockwise" title="Rotate (R)">${ICON('icon-rotate-cw')}</button>
        ${one ? '' : `<button type="button" class="btn-icon btn-icon-sm danger" data-act="delete" tabindex="-1" aria-label="Delete page ${idx + 1}" title="Delete (Del)">${ICON('icon-x')}</button>`}
      </span>
    </div>`;
}

function renderGrid() {
  const focusedId = document.activeElement?.closest?.('.thumb-tile')?.dataset.id;
  thumbObserver?.disconnect();
  thumbObserver = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        thumbObserver.unobserve(entry.target);
        renderThumb(Number(entry.target.dataset.src));
      }
    },
    { root: els.stage, rootMargin: '300px' },
  );
  const frag = document.createDocumentFragment();
  state.pages.forEach((pg, idx) => {
    const tile = document.createElement('div');
    tile.className = 'thumb-tile';
    tile.draggable = true;
    tile.tabIndex = -1;
    tile.setAttribute('role', 'option');
    tile.dataset.id = String(pg.id);
    tile.dataset.src = String(pg.src);
    tile.dataset.rotation = String(pg.rotation);
    tile.setAttribute(
      'aria-label',
      `Page ${idx + 1}${pg.src !== idx ? `, from page ${pg.src + 1}` : ''}${pg.rotation ? `, rotated ${pg.rotation}°` : ''}`,
    );
    tile.innerHTML = tileHtml(pg, idx);
    frag.appendChild(tile);
    if (!showThumb(tile)) thumbObserver.observe(tile);
  });
  els.grid.replaceChildren(frag);
  const focusTarget =
    els.grid.querySelector(`[data-id="${focusedId}"]`) || els.grid.firstElementChild;
  if (focusTarget) focusTarget.tabIndex = 0;
  if (focusedId && focusTarget) focusTarget.focus({ preventScroll: true });
  renderSelection();
  renderChrome();
}

function renderSelection() {
  const ids = new Set(state.pages.map((p) => p.id));
  for (const id of state.selected) if (!ids.has(id)) state.selected.delete(id);
  for (const tile of els.grid.children) {
    const on = state.selected.has(Number(tile.dataset.id));
    tile.classList.toggle('is-selected', on);
    tile.setAttribute('aria-selected', String(on));
  }
  const n = state.selected.size;
  const total = state.pages.length;
  els.selSummary.textContent = n
    ? `${n} of ${plural(total, 'page')} selected`
    : plural(total, 'page');
  els.selClear.classList.toggle('hidden', n === 0);
  els.selAll.classList.toggle('hidden', n === total);
  els.rotateLabel.textContent = n ? `Rotate ${plural(n, 'selected page')}` : 'Rotate all pages';
  els.deleteRow.classList.toggle('hidden', n === 0 || n === total);
  els.deleteSel.innerHTML = `${ICON('icon-trash')} <span>Delete ${plural(n, 'page')}</span>`;
}

function renderChrome() {
  els.undoBtn.classList.toggle('hidden', !state.undo.length);
  els.redoBtn.classList.toggle('hidden', !state.redo.length);
  const changed = !samePages(state.pages, state.orig);
  els.revertBtn.classList.toggle('hidden', !changed);
  if (!state.file) return;
  const removed = state.orig.length - state.pages.length;
  const rotated = state.pages.filter(
    (p) => p.rotation !== state.orig.find((o) => o.src === p.src)?.rotation,
  ).length;
  const moved = state.pages.some((p, i) => p.src !== i) && !removed ? 'reordered' : '';
  const changes = [removed ? `${removed} removed` : '', rotated ? `${rotated} rotated` : '', moved]
    .filter(Boolean)
    .join(', ');
  els.fileStats.innerHTML = `<span><span class="stats-key">Pages</span><b>${state.pages.length}</b>${
    removed ? ` of ${state.orig.length}` : ''
  }</span><span><span class="stats-key">Size</span><b>${formatBytes(state.file.size)}</b></span>${
    changes ? `<span><span class="stats-key">Changes</span><b>${changes}</b></span>` : ''
  }`;
}

// ── Mutations (all undoable) ───────────────────────────────────────────────
function commit(mutator) {
  const before = clonePages(state.pages);
  mutator();
  if (samePages(before, state.pages)) return;
  state.undo.push(before);
  if (state.undo.length > MAX_UNDO) state.undo.shift();
  state.redo = [];
  setStatus('');
  renderGrid();
}

function targetIds(id) {
  // Acting on a selected page acts on the whole selection.
  return id != null && !state.selected.has(id)
    ? [id]
    : state.selected.size
      ? [...state.selected]
      : state.pages.map((p) => p.id);
}

function rotate(ids, delta) {
  const set = new Set(ids);
  commit(() => {
    state.pages = state.pages.map((p) =>
      set.has(p.id) ? { ...p, rotation: norm(p.rotation + delta) } : p,
    );
  });
}

function remove(ids) {
  const set = new Set(ids);
  if (set.size >= state.pages.length) {
    showError('A PDF needs at least one page — keep at least one before downloading.');
    return;
  }
  const idx = state.pages.findIndex((p) => set.has(p.id));
  commit(() => {
    state.pages = state.pages.filter((p) => !set.has(p.id));
    for (const id of set) state.selected.delete(id);
  });
  focusIndex(Math.min(idx, state.pages.length - 1));
}

function move(id, toIdx) {
  commit(() => {
    const from = state.pages.findIndex((p) => p.id === id);
    if (from < 0) return;
    const [pg] = state.pages.splice(from, 1);
    state.pages.splice(Math.max(0, Math.min(state.pages.length, toIdx)), 0, pg);
  });
}

function undo() {
  if (!state.undo.length) return;
  state.redo.push(clonePages(state.pages));
  state.pages = state.undo.pop();
  renderGrid();
}
function redo() {
  if (!state.redo.length) return;
  state.undo.push(clonePages(state.pages));
  state.pages = state.redo.pop();
  renderGrid();
}
function revert() {
  commit(() => {
    state.pages = clonePages(state.orig);
  });
}

// ── Selection ──────────────────────────────────────────────────────────────
function toggle(id, e = {}) {
  if (e.shiftKey && state.anchor != null) {
    const a = state.pages.findIndex((p) => p.id === state.anchor);
    const b = state.pages.findIndex((p) => p.id === id);
    if (a >= 0 && b >= 0)
      for (let i = Math.min(a, b); i <= Math.max(a, b); i++) state.selected.add(state.pages[i].id);
  } else if (state.selected.has(id)) state.selected.delete(id);
  else state.selected.add(id);
  state.anchor = id;
  renderSelection();
}
function setSelected(ids) {
  state.selected = new Set(ids);
  renderSelection();
}
function focusIndex(i) {
  const tile = els.grid.children[i];
  if (!tile) return;
  for (const t of els.grid.children) t.tabIndex = t === tile ? 0 : -1;
  tile.focus();
}
function gridColumns() {
  return getComputedStyle(els.grid).gridTemplateColumns.split(' ').length || 1;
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
    const srcDoc = await PDFDocument.load(buf, { ignoreEncryption: true });
    const pdfJsDoc = await pdfjsLib.getDocument({ data: new Uint8Array(buf) }).promise;
    if (token !== state.loadToken) {
      pdfJsDoc.destroy();
      return;
    }
    resetDoc();
    const pages = srcDoc.getPages().map((page, i) => {
      const r = norm(page.getRotation().angle);
      return { id: nextId++, src: i, rotation: [0, 90, 180, 270].includes(r) ? r : 0 };
    });
    Object.assign(state, { srcDoc, pdfJsDoc, file, pages, orig: clonePages(pages) });
    els.outName.value = `${stemOf(file.name)}-edited.pdf`;
    els.fileName.textContent = file.name;
    els.fileName.title = file.name;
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
    pages: [],
    orig: [],
    selected: new Set(),
    anchor: null,
    undo: [],
    redo: [],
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

async function run() {
  if (!state.srcDoc || !state.pages.length || state.busy) return;
  state.busy = true;
  showError('');
  const orig = els.runBtn.innerHTML;
  els.runBtn.disabled = true;
  els.runBtn.innerHTML = `${ICON('icon-download')} <span>Working…</span>`;
  setStatus('Building PDF…');
  try {
    const out = await PDFDocument.create();
    const copied = await out.copyPages(
      state.srcDoc,
      state.pages.map((p) => p.src),
    );
    copied.forEach((page, i) => {
      page.setRotation(degrees(state.pages[i].rotation));
      out.addPage(page);
    });
    const bytes = await out.save();
    const name = els.outName.value.trim() || `${stemOf(state.file.name)}-edited.pdf`;
    triggerDownload(
      new Blob([bytes], { type: 'application/pdf' }),
      /\.pdf$/i.test(name) ? name : `${name}.pdf`,
    );
    setStatus(`Saved ${plural(state.pages.length, 'page')} · ${formatBytes(bytes.length)}`);
  } catch (err) {
    console.error(err);
    showError(`Couldn't build the PDF: ${err?.message || err}`);
    setStatus('');
  } finally {
    state.busy = false;
    els.runBtn.disabled = false;
    els.runBtn.innerHTML = orig;
  }
}

// ── 6. Events ──────────────────────────────────────────────────────────────
els.fileInput.addEventListener('change', () => {
  const f = els.fileInput.files?.[0];
  if (f) loadFile(f);
  els.fileInput.value = '';
});

// Drop a PDF anywhere (page tiles use their own drag events for reordering,
// which carry no files, so the two never mix).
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
  const id = Number(tile.dataset.id);
  const idx = [...els.grid.children].indexOf(tile);
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (act === 'rotate') rotate([id], 90);
  else if (act === 'delete') remove([id]);
  else if (act === 'up') move(id, idx - 1);
  else if (act === 'down') move(id, idx + 1);
  else {
    toggle(id, e);
    focusIndex(idx);
  }
});

els.grid.addEventListener('keydown', (e) => {
  const tile = e.target.closest('.thumb-tile');
  if (!tile || e.target !== tile) return;
  const id = Number(tile.dataset.id);
  const idx = [...els.grid.children].indexOf(tile);
  const mod = e.ctrlKey || e.metaKey;
  const cols = gridColumns();
  const steps = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: cols, ArrowUp: -cols };
  if (e.altKey && e.key in steps) {
    e.preventDefault();
    move(id, idx + steps[e.key]);
  } else if (e.key in steps || e.key === 'Home' || e.key === 'End') {
    e.preventDefault();
    const to =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? state.pages.length - 1
          : Math.max(0, Math.min(state.pages.length - 1, idx + steps[e.key]));
    if (e.shiftKey) {
      state.selected.add(id);
      state.selected.add(state.pages[to].id);
      renderSelection();
    }
    focusIndex(to);
  } else if (e.key === ' ' || e.key === 'Enter') {
    if (mod) return; // Ctrl/⌘+Enter is the download shortcut
    e.preventDefault();
    toggle(id, e);
  } else if (!mod && (e.key === 'r' || e.key === 'R')) {
    e.preventDefault();
    rotate(targetIds(id), e.shiftKey ? -90 : 90);
  } else if (e.key === 'Delete' || e.key === 'Backspace') {
    e.preventDefault();
    remove(targetIds(id));
  } else if (mod && e.key.toLowerCase() === 'a') {
    e.preventDefault();
    setSelected(state.pages.map((p) => p.id));
  } else if (e.key === 'Escape' && state.selected.size) {
    setSelected([]);
  }
});

// HTML5 drag-and-drop reordering. The drop goes before or after the tile
// under the pointer depending on which half it's in.
function dropSide(tile, e) {
  const r = tile.getBoundingClientRect();
  return e.clientX < r.left + r.width / 2 ? 'before' : 'after';
}
function clearDropMarks() {
  for (const t of els.grid.querySelectorAll('.pm-drop-before, .pm-drop-after'))
    t.classList.remove('pm-drop-before', 'pm-drop-after');
}
els.grid.addEventListener('dragstart', (e) => {
  const tile = e.target.closest?.('.thumb-tile');
  if (!tile) return;
  dragId = Number(tile.dataset.id);
  tile.classList.add('pm-dragging');
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', `page ${dragId}`);
});
els.grid.addEventListener('dragend', () => {
  dragId = null;
  clearDropMarks();
  for (const t of els.grid.querySelectorAll('.pm-dragging')) t.classList.remove('pm-dragging');
});
els.grid.addEventListener('dragover', (e) => {
  if (dragId == null) return;
  const tile = e.target.closest('.thumb-tile');
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  clearDropMarks();
  if (tile && Number(tile.dataset.id) !== dragId)
    tile.classList.add(`pm-drop-${dropSide(tile, e)}`);
});
els.grid.addEventListener('drop', (e) => {
  if (dragId == null) return;
  e.preventDefault();
  e.stopPropagation();
  const tile = e.target.closest('.thumb-tile');
  clearDropMarks();
  if (!tile || Number(tile.dataset.id) === dragId) return;
  let to = [...els.grid.children].indexOf(tile) + (dropSide(tile, e) === 'after' ? 1 : 0);
  const from = state.pages.findIndex((p) => p.id === dragId);
  if (from < to) to--;
  move(dragId, to);
  dragId = null;
});

els.selAll.addEventListener('click', () => setSelected(state.pages.map((p) => p.id)));
els.selInvert.addEventListener('click', () =>
  setSelected(state.pages.map((p) => p.id).filter((id) => !state.selected.has(id))),
);
els.selClear.addEventListener('click', () => setSelected([]));
els.rotCw.addEventListener('click', () => rotate(targetIds(null), 90));
els.rotCcw.addEventListener('click', () => rotate(targetIds(null), -90));
els.rot180.addEventListener('click', () => rotate(targetIds(null), 180));
els.deleteSel.addEventListener('click', () => remove([...state.selected]));
els.undoBtn.addEventListener('click', undo);
els.redoBtn.addEventListener('click', redo);
els.revertBtn.addEventListener('click', revert);
els.runBtn.addEventListener('click', run);
els.clearBtn.addEventListener('click', clearAll);

document.addEventListener('keydown', (e) => {
  if (!state.srcDoc) return;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key === 'Enter') {
    e.preventDefault();
    run();
    return;
  }
  // Leave undo/redo to text fields when one has focus.
  if (e.target.closest?.('input, textarea, select, [contenteditable="true"]')) return;
  const key = e.key.toLowerCase();
  if (mod && key === 'z' && !e.shiftKey) {
    e.preventDefault();
    undo();
  } else if (mod && (key === 'y' || (key === 'z' && e.shiftKey))) {
    e.preventDefault();
    redo();
  }
});
