import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';

pdfjsLib.GlobalWorkerOptions.workerSrc = window.__PDF_WORKER_URL__;

// image-utils.js is a classic script: formatBytes and buildStoreZip are
// globals (see COMMON_BUGS).
const { formatBytes, buildStoreZip } = window;
const $ = (id) => document.getElementById(id);

// ── 1. Constants & defaults ────────────────────────────────────────────────
const SLUG = 'pdf-watermark';
const PREFS_KEY = `${SLUG}:prefs`;
const MAX_FILES = 25;
const STAMP_SCALE = 2; // text stamp pixels per PDF point
const MAX_STAMP_PX = 8000; // keep the stamp canvas inside browser limits
const DEFAULTS = {
  type: 'text',
  text: '© Watermark',
  fontFamily: 'sans-serif',
  fontSize: 48,
  color: '#ff0000',
  opacity: 0.35,
  angleDeg: 0,
  imageOpacity: 0.7,
  imageScale: 20,
  position: 'mc',
  margin: 20,
  tile: false,
  density: 'normal',
};
const POSITIONS = ['tl', 'tc', 'tr', 'ml', 'mc', 'mr', 'bl', 'bc', 'br'];

// ── 2. State ───────────────────────────────────────────────────────────────
const prefs = sanitize({ ...DEFAULTS, ...loadPrefs() });
const state = { pages: '', wmBitmap: null, wmName: '', wmUrl: null };
/** @type {Array<any>} */
const items = [];
let nextId = 1;
let selectedId = null;
let previewPage = 1;
let running = false;
let cancelled = false;
let jobTotal = 0;
let jobDone = 0;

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
function sanitize(p) {
  if (!['text', 'image'].includes(p.type)) p.type = DEFAULTS.type;
  if (typeof p.text !== 'string') p.text = DEFAULTS.text;
  if (!/^#[0-9a-f]{6}$/i.test(p.color)) p.color = DEFAULTS.color;
  if (!POSITIONS.includes(p.position)) p.position = DEFAULTS.position;
  if (!['sparse', 'normal', 'dense'].includes(p.density)) p.density = DEFAULTS.density;
  for (const k of ['fontSize', 'opacity', 'angleDeg', 'imageOpacity', 'imageScale', 'margin'])
    if (!Number.isFinite(Number(p[k]))) p[k] = DEFAULTS[k];
  p.tile = !!p.tile;
  return p;
}

// ── 3. Elements ────────────────────────────────────────────────────────────
const els = {
  drop: $('drop'),
  dropFull: $('drop-full'),
  dropCompact: $('drop-compact'),
  fileInput: $('file-input'),
  sampleRow: $('sample-row'),
  sampleBtn: $('sample-btn'),
  error: $('error'),
  warn: $('warn'),
  workspace: $('workspace'),
  textPanel: $('text-panel'),
  imgPanel: $('img-panel'),
  text: $('text-content'),
  font: $('font-select'),
  fontSize: $('font-size'),
  color: $('text-color'),
  colorBtn: $('text-color-btn'),
  colorHex: $('text-color-hex'),
  opacity: $('text-opacity'),
  opacityVal: $('text-opacity-val'),
  rotCustom: $('rot-custom'),
  wmDrop: $('wm-img-drop'),
  wmInput: $('wm-img-input'),
  wmEmpty: $('wm-img-empty'),
  wmLoaded: $('wm-img-loaded'),
  wmThumb: $('wm-img-thumb'),
  wmName: $('wm-img-name'),
  imgScale: $('img-scale'),
  imgOpacity: $('img-opacity'),
  imgOpacityVal: $('img-opacity-val'),
  tile: $('tile-toggle'),
  densitySection: $('density-section'),
  positionSection: $('position-section'),
  margin: $('margin-input'),
  pages: $('pages-input'),
  pagesHint: $('pages-hint'),
  resetRow: $('reset-row'),
  resetBtn: $('reset-btn'),
  previewName: $('preview-name'),
  pageNav: $('page-nav'),
  prevPage: $('prev-page'),
  nextPage: $('next-page'),
  pageCounter: $('page-counter'),
  stage: $('stage'),
  canvas: $('preview-canvas'),
  previewStats: $('preview-stats'),
  batch: $('batch'),
  summary: $('summary'),
  queue: $('queue'),
  runBtn: $('run-btn'),
  cancelBtn: $('cancel-btn'),
  downloadBtn: $('download-btn'),
  zipBtn: $('zip-btn'),
  clearBtn: $('clear-btn'),
  status: $('status'),
};
const PAGES_HINT = els.pagesHint.innerHTML;

// ── 4. Pure logic ──────────────────────────────────────────────────────────
// Page numbers (1-based Set) or null for "all". Throws on syntax errors;
// pages past the end of a shorter file are ignored rather than rejected,
// because one range applies to every file in the batch.
function parsePageRange(str, total) {
  const text = (str || '').trim();
  if (!text) return null;
  const pages = new Set();
  for (const part of text
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)) {
    const single = part.match(/^(\d+)$/);
    const range = part.match(/^(\d*)\s*-\s*(\d*)$/);
    if (single) {
      const n = Number(single[1]);
      if (n < 1) throw new Error('Page numbers start at 1.');
      if (n <= total) pages.add(n);
    } else if (range && (range[1] || range[2])) {
      const from = range[1] ? Number(range[1]) : 1;
      const to = range[2] ? Number(range[2]) : total;
      if (from < 1) throw new Error('Page numbers start at 1.');
      if (range[2] && to < from)
        throw new Error(`"${part}" runs backwards. Write it as ${to}-${from}.`);
      for (let i = from; i <= Math.min(to, total); i++) pages.add(i);
    } else {
      throw new Error(`Can't read "${part}". Use pages and ranges like 1-3, 5, 7-.`);
    }
  }
  return pages;
}
function rangeError() {
  try {
    parsePageRange(state.pages, 1e6);
    return '';
  } catch (err) {
    return err.message;
  }
}

function stampSize(stamp, pageW, pageH) {
  if (stamp.kind === 'text') return { w: stamp.pdfW, h: stamp.pdfH };
  const h = (Math.min(pageW, pageH) * prefs.imageScale) / 100;
  return { w: stamp.aspect * h, h };
}
// Bottom-left corners for each copy of the stamp, in the page's visual
// (as-displayed) coordinates with a bottom-left origin.
function placements(pageW, pageH, w, h) {
  if (prefs.tile) {
    const gap = prefs.density === 'sparse' ? 3 : prefs.density === 'dense' ? 1.2 : 1.8;
    const sx = w * gap;
    const sy = h * gap;
    const ox = (pageW % sx) / 2;
    const oy = (pageH % sy) / 2;
    const out = [];
    for (let cx = ox + w / 2; cx < pageW; cx += sx)
      for (let cy = oy + h / 2; cy < pageH; cy += sy) out.push({ x: cx - w / 2, y: cy - h / 2 });
    return out;
  }
  const m = Math.max(0, prefs.margin);
  const [v, hz] = prefs.position;
  const x = hz === 'l' ? m : hz === 'r' ? pageW - m - w : (pageW - w) / 2;
  const y = v === 't' ? pageH - m - h : v === 'b' ? m : (pageH - h) / 2;
  return [{ x, y }];
}
// Map a rect's visual bottom-left corner to user space for a page with
// /Rotate, plus the rotation to draw with so the stamp still looks upright.
function toUserSpace(x, y, rot, box) {
  const { x: x0, y: y0, width: W, height: H } = box;
  if (rot === 90) return { x: x0 + W - y, y: y0 + x, rotate: 90 };
  if (rot === 180) return { x: x0 + W - x, y: y0 + H - y, rotate: 180 };
  if (rot === 270) return { x: x0 + y, y: y0 + H - x, rotate: 270 };
  return { x: x0 + x, y: y0 + y, rotate: 0 };
}

// The stamp is a transparent PNG (opacity baked in) so any CSS font works and
// the PDF needs no embedded font. Cached until an option that affects it changes.
let stampCache = null;
async function getStamp() {
  const key = JSON.stringify(
    prefs.type === 'text'
      ? [
          't',
          prefs.text,
          prefs.fontFamily,
          prefs.fontSize,
          prefs.color,
          prefs.opacity,
          prefs.angleDeg,
        ]
      : ['i', state.wmName, prefs.imageOpacity, !!state.wmBitmap],
  );
  if (stampCache?.key === key) return stampCache;
  let stamp;
  if (prefs.type === 'text') {
    if (!prefs.text.trim()) return null;
    const size = Math.min(400, Math.max(4, prefs.fontSize));
    try {
      await document.fonts.load(`bold ${size}px ${prefs.fontFamily}`, prefs.text);
    } catch {}
    const measure = new OffscreenCanvas(8, 8).getContext('2d');
    measure.font = `bold ${size}px ${prefs.fontFamily}`;
    const tw = measure.measureText(prefs.text).width;
    const th = size * 1.25;
    const rad = (prefs.angleDeg * Math.PI) / 180;
    const bw = tw * Math.abs(Math.cos(rad)) + th * Math.abs(Math.sin(rad)) + 2;
    const bh = tw * Math.abs(Math.sin(rad)) + th * Math.abs(Math.cos(rad)) + 2;
    const scale = Math.min(STAMP_SCALE, MAX_STAMP_PX / Math.max(bw, bh));
    const c = new OffscreenCanvas(
      Math.max(1, Math.ceil(bw * scale)),
      Math.max(1, Math.ceil(bh * scale)),
    );
    const g = c.getContext('2d');
    g.translate(c.width / 2, c.height / 2);
    g.rotate(rad);
    g.globalAlpha = prefs.opacity;
    g.font = `bold ${size * scale}px ${prefs.fontFamily}`;
    g.fillStyle = prefs.color;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(prefs.text, 0, 0);
    stamp = { kind: 'text', canvas: c, pdfW: c.width / scale, pdfH: c.height / scale };
  } else {
    const bm = state.wmBitmap;
    if (!bm) return null;
    const w = Math.min(bm.width, 1600);
    const hgt = Math.max(1, Math.round((w / bm.width) * bm.height));
    const c = new OffscreenCanvas(w, hgt);
    const g = c.getContext('2d');
    g.globalAlpha = prefs.imageOpacity;
    g.drawImage(bm, 0, 0, w, hgt);
    stamp = { kind: 'image', canvas: c, aspect: bm.width / bm.height };
  }
  stamp.key = key;
  stamp.png = null;
  stampCache = stamp;
  return stamp;
}
async function stampPng(stamp) {
  if (!stamp.png)
    stamp.png = new Uint8Array(
      await (await stamp.canvas.convertToBlob({ type: 'image/png' })).arrayBuffer(),
    );
  return stamp.png;
}

async function applyWatermark(item, stamp) {
  const bytes = await item.file.arrayBuffer();
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  if (doc.isEncrypted)
    throw new Error(
      'This PDF is password-protected or encrypted. Remove the protection first, then stamp it.',
    );
  const count = doc.getPageCount();
  const pageSet = parsePageRange(state.pages, count);
  const img = await doc.embedPng(await stampPng(stamp));
  let stamped = 0;
  for (let i = 0; i < count; i++) {
    if (pageSet && !pageSet.has(i + 1)) continue;
    const page = doc.getPage(i);
    const box = page.getCropBox();
    const rot = (Math.round((((page.getRotation().angle % 360) + 360) % 360) / 90) * 90) % 360;
    const turned = rot === 90 || rot === 270;
    const vw = turned ? box.height : box.width;
    const vh = turned ? box.width : box.height;
    const { w, h } = stampSize(stamp, vw, vh);
    for (const p of placements(vw, vh, w, h)) {
      const u = toUserSpace(p.x, p.y, rot, box);
      page.drawImage(img, { x: u.x, y: u.y, width: w, height: h, rotate: degrees(u.rotate) });
    }
    stamped++;
  }
  const out = await doc.save();
  return { blob: new Blob([out], { type: 'application/pdf' }), pages: count, stamped };
}

function outputName(item) {
  return `${item.name.replace(/\.pdf$/i, '')}-watermarked.pdf`;
}
function plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}
function sameDefaults() {
  return Object.keys(DEFAULTS).every((k) => prefs[k] === DEFAULTS[k]);
}
function uniqueName(base, taken) {
  if (!taken.has(base)) {
    taken.add(base);
    return base;
  }
  const stem = base.replace(/\.pdf$/i, '');
  let n = 1;
  while (taken.has(`${stem}-${n}.pdf`)) n++;
  taken.add(`${stem}-${n}.pdf`);
  return `${stem}-${n}.pdf`;
}

// ── DOM helpers ────────────────────────────────────────────────────────────
const SVGNS = 'http://www.w3.org/2000/svg';
function icon(href) {
  const svg = document.createElementNS(SVGNS, 'svg');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(SVGNS, 'use');
  use.setAttribute('href', href);
  svg.append(use);
  return svg;
}
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) el.append(c);
  return el;
}
const BADGE = {
  queued: ['badge-queued', 'Queued'],
  working: ['badge-working', 'Stamping…'],
  done: ['badge-done', 'Done'],
  error: ['badge-error', 'Failed'],
  skipped: ['badge-queued', 'Skipped'],
};

// ── 5. Render ──────────────────────────────────────────────────────────────
function setPills(sel, attr, value) {
  document.querySelectorAll(sel).forEach((p) => {
    const on = p.dataset[attr] === String(value);
    p.classList.toggle('on', on);
    p.setAttribute('aria-pressed', String(on));
  });
}

function renderOptions() {
  setPills('[data-wm-type]', 'wmType', prefs.type);
  els.textPanel.classList.toggle('hidden', prefs.type !== 'text');
  els.imgPanel.classList.toggle('hidden', prefs.type !== 'image');
  if (document.activeElement !== els.text) els.text.value = prefs.text;
  els.font.value = prefs.fontFamily;
  if (document.activeElement !== els.fontSize) els.fontSize.value = String(prefs.fontSize);
  els.color.value = prefs.color;
  els.colorBtn.style.setProperty('--color-btn-c', prefs.color);
  els.colorHex.textContent = prefs.color.slice(1).toUpperCase();
  els.opacity.value = String(prefs.opacity);
  els.opacityVal.textContent = `${Math.round(prefs.opacity * 100)}%`;
  setPills('[data-rot]', 'rot', prefs.angleDeg);
  if (document.activeElement !== els.rotCustom) els.rotCustom.value = String(prefs.angleDeg);
  if (document.activeElement !== els.imgScale) els.imgScale.value = String(prefs.imageScale);
  els.imgOpacity.value = String(prefs.imageOpacity);
  els.imgOpacityVal.textContent = `${Math.round(prefs.imageOpacity * 100)}%`;
  els.tile.checked = prefs.tile;
  els.densitySection.classList.toggle('hidden', !prefs.tile);
  setPills('[data-density]', 'density', prefs.density);
  els.positionSection.classList.toggle('hidden', prefs.tile);
  setPills('[data-pos]', 'pos', prefs.position);
  if (document.activeElement !== els.margin) els.margin.value = String(prefs.margin);
  const err = rangeError();
  els.pages.setAttribute('aria-invalid', String(!!err));
  els.pagesHint.classList.toggle('pw-range-err', !!err);
  if (err) els.pagesHint.textContent = err;
  else els.pagesHint.innerHTML = PAGES_HINT; // static markup from the page itself
  els.resetRow.classList.toggle('hidden', sameDefaults());
}

function renderLayout() {
  const n = items.length;
  const loaded = n > 0;
  els.workspace.classList.toggle('hidden', !loaded);
  els.sampleRow.classList.toggle('hidden', loaded);
  els.drop.classList.toggle('compact', loaded);
  els.dropFull.classList.toggle('hidden', loaded);
  els.dropCompact.classList.toggle('hidden', !loaded);
  els.batch.classList.toggle('hidden', n < 2);
  if (!items.some((i) => i.id === selectedId)) {
    selectedId = items[0]?.id ?? null;
    previewPage = 1;
  }
  if (n > 1) {
    const active = document.activeElement;
    const focusedId = active?.closest?.('#queue li')?.dataset.id;
    const focusedAction = focusedId ? active.dataset.action : null;
    els.queue.replaceChildren(...items.map(renderCard));
    if (focusedId)
      els.queue
        .querySelector(`li[data-id="${focusedId}"] [data-action="${focusedAction}"]`)
        ?.focus();
    renderSummary();
  } else els.queue.replaceChildren();
  renderActions();
  renderWarnings();
}

function renderCard(item) {
  const [cls, text] = BADGE[item.status] || BADGE.queued;
  const meta = [formatBytes(item.size)];
  if (item.pageCount) meta.unshift(plural(item.pageCount, 'page'));
  if (item.result) meta.push(`${item.result.stamped} stamped`);
  return h(
    'li',
    {
      class: `file-card file-row pw-card${item.id === selectedId ? ' is-selected' : ''}`,
      'data-id': item.id,
    },
    h('div', { class: 'thumb-box' }, h('span', { class: 'thumb-icon' }, icon('#lu-file-text'))),
    h(
      'div',
      { class: 'file-row-main' },
      h(
        'div',
        { class: 'file-row-line' },
        h('button', {
          type: 'button',
          class: 'pw-pick',
          'data-action': 'select',
          'aria-pressed': String(item.id === selectedId),
          title: `Preview ${item.name}`,
          text: item.name,
        }),
        h('span', { class: `badge ${cls}`, text }),
      ),
      h('div', { class: 'file-row-line stats', text: meta.join(' · ') }),
      item.error ? h('div', { class: 'inline-error', role: 'alert', text: item.error }) : null,
    ),
    h(
      'div',
      { class: 'file-row-actions' },
      item.result
        ? h(
            'button',
            {
              type: 'button',
              class: 'btn-icon ghost',
              'data-action': 'download',
              'aria-label': `Download ${outputName(item)}`,
              title: `Download ${outputName(item)}`,
            },
            icon('#icon-download'),
          )
        : null,
      h(
        'button',
        {
          type: 'button',
          class: 'btn-icon ghost',
          'data-action': 'remove',
          'aria-label': `Remove ${item.name}`,
          title: 'Remove',
        },
        icon('#icon-x'),
      ),
    ),
  );
}

function renderSummary() {
  const done = items.filter((i) => i.result).length;
  const failed = items.filter((i) => i.status === 'error').length;
  els.summary.textContent = `${plural(items.length, 'file')} · ${formatBytes(items.reduce((a, i) => a + i.size, 0))} · ${done}/${items.length} done${failed ? ` · ${failed} failed` : ''}`;
}

function renderActions() {
  const n = items.length;
  const ready = items.filter((i) => i.result).length;
  els.runBtn.disabled = running;
  els.runBtn.querySelector('span').textContent = running
    ? 'Working…'
    : n > 1
      ? 'Apply to all'
      : 'Apply watermark';
  els.cancelBtn.classList.toggle('hidden', !(running && jobTotal > 1));
  els.downloadBtn.classList.toggle('hidden', !(n === 1 && items[0].result) || running);
  if (n === 1 && items[0].result) els.downloadBtn.title = `Download ${outputName(items[0])}`;
  els.zipBtn.classList.toggle('hidden', !(n > 1 && ready > 0) || running);
  els.clearBtn.disabled = running;
  if (els.status.dataset.sticky === '1') return;
  els.status.textContent = running
    ? jobTotal > 1
      ? `Stamping ${Math.min(jobDone + 1, jobTotal)} of ${jobTotal}…`
      : 'Stamping…'
    : '';
}

function renderWarnings() {
  const msgs = [];
  if (prefs.type === 'image' && !state.wmBitmap)
    msgs.push('Choose a watermark image in the options to stamp it.');
  if (prefs.type === 'text' && !prefs.text.trim())
    msgs.push('The watermark text is empty. Type something in the options.');
  if (
    prefs.type === 'text' &&
    /^'(Bricolage|IBM)/.test(prefs.fontFamily) &&
    !document.fonts.check(`bold 12px ${prefs.fontFamily}`)
  )
    msgs.push("That web font hasn't loaded, so a fallback font is used in the stamp.");
  els.warn.replaceChildren(...msgs.map((m) => h('div', { text: m })));
  els.warn.classList.toggle('hidden', !msgs.length);
}

function showError(msg) {
  els.error.textContent = msg;
  els.error.classList.toggle('hidden', !msg);
}
function setStatus(msg) {
  els.status.textContent = msg;
  els.status.dataset.sticky = msg ? '1' : '';
  if (msg)
    setTimeout(() => {
      if (els.status.textContent === msg) {
        els.status.dataset.sticky = '';
        renderActions();
      }
    }, 4000);
}

// ── Preview (pdf.js page + the same stamp and geometry as the export) ─────
let previewToken = 0;
let previewTimer = null;
function schedulePreview(delay = 120) {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(renderPreview, delay);
}
async function pdfjsDoc(item) {
  item.pdfjs ||= item.file
    .arrayBuffer()
    .then((b) => pdfjsLib.getDocument({ data: new Uint8Array(b) }).promise);
  return item.pdfjs;
}
async function renderPreview() {
  const token = ++previewToken;
  const item = items.find((i) => i.id === selectedId);
  if (!item) return;
  els.previewName.textContent = item.name;
  els.previewName.title = item.name;
  let doc;
  try {
    doc = await pdfjsDoc(item);
  } catch (err) {
    if (token !== previewToken) return;
    item.pdfjs = null;
    els.previewStats.textContent = `Can't preview this file: ${err.message || err}`;
    return;
  }
  if (token !== previewToken) return;
  item.pageCount = doc.numPages;
  previewPage = Math.min(Math.max(1, previewPage), doc.numPages);
  els.pageNav.classList.toggle('hidden', doc.numPages < 2);
  els.pageCounter.textContent = `${previewPage} / ${doc.numPages}`;
  els.prevPage.disabled = previewPage <= 1;
  els.nextPage.disabled = previewPage >= doc.numPages;
  const page = await doc.getPage(previewPage);
  const vp1 = page.getViewport({ scale: 1 });
  const avail = Math.max(200, els.stage.clientWidth - 34);
  const maxH = Math.max(260, window.innerHeight * 0.7);
  const s = Math.min(avail / vp1.width, maxH / vp1.height, 2);
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const vp = page.getViewport({ scale: s * dpr });
  const off = document.createElement('canvas');
  off.width = Math.round(vp.width);
  off.height = Math.round(vp.height);
  const g = off.getContext('2d');
  g.fillStyle = '#fff'; // PDF paper
  g.fillRect(0, 0, off.width, off.height);
  await page.render({ canvasContext: g, viewport: vp }).promise;
  if (token !== previewToken) return;
  let pageSet = null;
  let inRange = true;
  try {
    pageSet = parsePageRange(state.pages, doc.numPages);
    inRange = !pageSet || pageSet.has(previewPage);
  } catch {}
  const stamp = await getStamp();
  if (token !== previewToken) return;
  let copies = 0;
  if (stamp && inRange) {
    const k = s * dpr;
    const { w, h: sh } = stampSize(stamp, vp1.width, vp1.height);
    for (const p of placements(vp1.width, vp1.height, w, sh)) {
      g.drawImage(stamp.canvas, p.x * k, (vp1.height - p.y - sh) * k, w * k, sh * k);
      copies++;
    }
  }
  els.canvas.width = off.width;
  els.canvas.height = off.height;
  els.canvas.style.width = `${off.width / dpr}px`;
  els.canvas.getContext('2d').drawImage(off, 0, 0);
  const kTag = (t) => h('span', { class: 'stats-key', text: t });
  const stampedCount = pageSet ? pageSet.size : doc.numPages;
  els.previewStats.replaceChildren(
    h(
      'span',
      {},
      kTag('Page'),
      h('b', { text: `${Math.round(vp1.width)} × ${Math.round(vp1.height)} pt` }),
    ),
    h(
      'span',
      {},
      kTag('Stamped'),
      h('b', { text: `${stampedCount} of ${plural(doc.numPages, 'page')}` }),
    ),
    inRange
      ? copies > 1
        ? h('span', { text: `${copies} copies on this page` })
        : ''
      : h('span', { text: 'This page is outside the page range, so it stays unstamped.' }),
  );
  if (items.length > 1) renderSummaryCard(item);
}
function renderSummaryCard(item) {
  const li = els.queue.querySelector(`li[data-id="${item.id}"] .stats`);
  if (li && item.pageCount && !li.textContent.includes('page')) renderLayout();
}

// ── Processing ─────────────────────────────────────────────────────────────
function invalidateResults() {
  if (running) return;
  for (const it of items) {
    if (it.result || it.status === 'error' || it.status === 'skipped') {
      it.result = null;
      it.status = 'queued';
      it.error = null;
    }
  }
}

async function runAll() {
  if (running || !items.length) return;
  const err = rangeError();
  if (err) {
    showError(`Fix the page range first: ${err}`);
    els.pages.focus();
    return;
  }
  const stamp = await getStamp();
  if (!stamp) {
    showError(
      prefs.type === 'text' ? 'Type some watermark text first.' : 'Choose a watermark image first.',
    );
    (prefs.type === 'text' ? els.text : els.wmInput).focus();
    return;
  }
  showError('');
  running = true;
  cancelled = false;
  const list = [...items];
  jobTotal = list.length;
  jobDone = 0;
  for (const it of list) {
    it.status = 'queued';
    it.result = null;
    it.error = null;
  }
  renderLayout();
  for (const it of list) {
    if (cancelled) {
      it.status = 'skipped';
      continue;
    }
    if (!items.includes(it)) continue;
    it.status = 'working';
    renderLayout();
    await new Promise((r) => setTimeout(r, 0));
    try {
      it.result = await applyWatermark(it, stamp);
      it.pageCount = it.result.pages;
      it.status = 'done';
    } catch (e) {
      it.status = 'error';
      it.error = /password|encrypt/i.test(e.message)
        ? e.message
        : `Couldn't stamp this PDF — it may be damaged (${e.message || e}).`;
    }
    jobDone++;
    renderLayout();
  }
  running = false;
  const ok = list.filter((i) => i.result).length;
  if (cancelled) setStatus(`Cancelled — ${ok} of ${plural(list.length, 'file')} stamped.`);
  else if (list.length === 1 && ok)
    setStatus(
      `Stamped ${plural(list[0].result.stamped, 'page')} · ${formatBytes(list[0].result.blob.size)}`,
    );
  else setStatus(`Stamped ${ok} of ${plural(list.length, 'file')}.`);
  renderLayout();
}

// ── Files in ───────────────────────────────────────────────────────────────
function isPdf(f) {
  return f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
}
function addFiles(raw) {
  const pdfs = raw.filter(isPdf);
  const room = Math.max(0, MAX_FILES - items.length);
  const take = pdfs.slice(0, room);
  const msgs = [];
  const bad = raw.filter((f) => !isPdf(f));
  if (bad.length)
    msgs.push(
      `Skipped ${plural(bad.length, 'file')} that ${bad.length === 1 ? "isn't a PDF" : "aren't PDFs"}${bad.length <= 3 ? ` (${bad.map((f) => f.name).join(', ')})` : ''}.`,
    );
  if (pdfs.length > take.length)
    msgs.push(
      `Skipped ${plural(pdfs.length - take.length, 'PDF')}: the limit is ${MAX_FILES} at a time.`,
    );
  showError(msgs.join(' '));
  if (!take.length) return;
  const added = take.map((file) => ({
    id: `f${nextId++}`,
    file,
    name: file.name || 'document.pdf',
    size: file.size,
    status: 'queued',
    result: null,
    error: null,
    pageCount: 0,
    pdfjs: null,
  }));
  items.push(...added);
  if (!selectedId) {
    selectedId = added[0].id;
    previewPage = 1;
  }
  renderLayout();
  schedulePreview(0);
}
function releaseDoc(item) {
  item.pdfjs?.then((d) => d.destroy()).catch(() => {});
  item.pdfjs = null;
}
function removeItem(item) {
  releaseDoc(item);
  items.splice(items.indexOf(item), 1);
  if (item.id === selectedId) {
    selectedId = items[0]?.id ?? null;
    previewPage = 1;
  }
  renderLayout();
  schedulePreview(0);
}
function clearAll() {
  for (const it of items) releaseDoc(it);
  items.length = 0;
  selectedId = null;
  showError('');
  setStatus('');
  renderLayout();
  els.fileInput.focus();
}

async function loadWmImage(file) {
  if (!file || !/^image\/(png|jpeg|webp)$/.test(file.type)) {
    showError('The watermark image must be a PNG, JPEG or WebP.');
    return;
  }
  try {
    const bm = await createImageBitmap(file);
    state.wmBitmap?.close?.();
    if (state.wmUrl) URL.revokeObjectURL(state.wmUrl);
    state.wmBitmap = bm;
    state.wmName = `${file.name}:${file.size}:${file.lastModified}`;
    state.wmUrl = URL.createObjectURL(file);
    els.wmThumb.src = state.wmUrl;
    els.wmName.textContent = file.name;
    els.wmEmpty.classList.add('hidden');
    els.wmLoaded.classList.remove('hidden');
    showError('');
    optionChanged();
  } catch (err) {
    showError(`Couldn't load the watermark image: ${err.message || err}`);
  }
}

async function makeSample() {
  const doc = await PDFDocument.create();
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc.setTitle('Sample agreement');
  const words =
    'the parties agree that all services described in this agreement are provided as is and that any changes must be made in writing and signed by both sides before they take effect'.split(
      ' ',
    );
  for (let p = 1; p <= 3; p++) {
    const page = doc.addPage([595, 842]);
    page.drawText('Sample agreement', {
      x: 56,
      y: 770,
      size: 26,
      font: bold,
      color: rgb(0.1, 0.12, 0.2),
    });
    page.drawText(`Section ${p} · page ${p} of 3`, {
      x: 56,
      y: 746,
      size: 11,
      font,
      color: rgb(0.4, 0.42, 0.5),
    });
    for (let line = 0; line < 30; line++) {
      const start = (line * 7 + p * 3) % words.length;
      const text = Array.from({ length: 13 }, (_, i) => words[(start + i) % words.length]).join(
        ' ',
      );
      page.drawText(text.charAt(0).toUpperCase() + text.slice(1), {
        x: 56,
        y: 700 - line * 20,
        size: 10.5,
        font,
        color: rgb(0.2, 0.22, 0.28),
      });
    }
  }
  return new File([await doc.save()], 'sample-agreement.pdf', { type: 'application/pdf' });
}

// ── Downloads ──────────────────────────────────────────────────────────────
function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
async function downloadZip() {
  const ready = items.filter((i) => i.result);
  if (!ready.length) return;
  const orig = els.zipBtn.innerHTML;
  els.zipBtn.disabled = true;
  els.zipBtn.textContent = 'Zipping…';
  try {
    const taken = new Set();
    const zip = await buildStoreZip(
      ready.map((i) => ({ name: uniqueName(outputName(i), taken), blob: i.result.blob })),
    );
    saveBlob(zip, `${SLUG}.zip`);
    setStatus(`Saved ${plural(ready.length, 'PDF')} as ${SLUG}.zip`);
  } catch (err) {
    showError(`Couldn't build the zip: ${err.message || err}`);
  }
  els.zipBtn.disabled = false;
  els.zipBtn.innerHTML = orig;
}

// ── 6. Events ──────────────────────────────────────────────────────────────
function optionChanged() {
  savePrefs();
  invalidateResults();
  renderOptions();
  renderLayout();
  schedulePreview();
}
function bindPills(sel, attr, key, parse = (v) => v) {
  document.querySelectorAll(sel).forEach((b) =>
    b.addEventListener('click', () => {
      prefs[key] = parse(b.dataset[attr]);
      optionChanged();
    }),
  );
}
bindPills('[data-wm-type]', 'wmType', 'type');
bindPills('[data-rot]', 'rot', 'angleDeg', Number);
bindPills('[data-density]', 'density', 'density');
bindPills('[data-pos]', 'pos', 'position');

function bindNumber(el, key, min, max) {
  el.addEventListener('input', () => {
    const v = parseFloat(el.value);
    if (!Number.isFinite(v)) return;
    prefs[key] = Math.min(max, Math.max(min, v));
    optionChanged();
  });
  el.addEventListener('change', () => {
    el.value = String(prefs[key]);
  });
}
bindNumber(els.fontSize, 'fontSize', 4, 400);
bindNumber(els.rotCustom, 'angleDeg', -360, 360);
bindNumber(els.imgScale, 'imageScale', 1, 200);
bindNumber(els.margin, 'margin', 0, 2000);

els.text.addEventListener('input', () => {
  prefs.text = els.text.value;
  optionChanged();
});
els.font.addEventListener('change', () => {
  prefs.fontFamily = els.font.value;
  optionChanged();
});
els.color.addEventListener('input', () => {
  prefs.color = els.color.value;
  optionChanged();
});
els.opacity.addEventListener('input', () => {
  prefs.opacity = parseFloat(els.opacity.value);
  optionChanged();
});
els.imgOpacity.addEventListener('input', () => {
  prefs.imageOpacity = parseFloat(els.imgOpacity.value);
  optionChanged();
});
els.tile.addEventListener('change', () => {
  prefs.tile = els.tile.checked;
  optionChanged();
});
els.pages.addEventListener('input', () => {
  state.pages = els.pages.value;
  invalidateResults();
  renderOptions();
  renderLayout();
  schedulePreview();
});
els.resetBtn.addEventListener('click', () => {
  Object.assign(prefs, DEFAULTS);
  optionChanged();
  els.runBtn.focus();
});

els.wmInput.addEventListener('change', () => {
  if (els.wmInput.files?.[0]) loadWmImage(els.wmInput.files[0]);
  els.wmInput.value = '';
});
els.wmDrop.addEventListener('dragover', (e) => {
  e.preventDefault();
  e.stopPropagation();
  els.wmDrop.classList.add('dragover');
});
els.wmDrop.addEventListener('dragleave', () => els.wmDrop.classList.remove('dragover'));
els.wmDrop.addEventListener('drop', (e) => {
  e.preventDefault();
  e.stopPropagation();
  els.wmDrop.classList.remove('dragover');
  els.drop.classList.remove('dragover');
  dragDepth = 0;
  loadWmImage(e.dataTransfer?.files?.[0]);
});

els.fileInput.addEventListener('change', () => {
  if (els.fileInput.files?.length) addFiles([...els.fileInput.files]);
  els.fileInput.value = '';
});
els.sampleBtn.addEventListener('click', async () => {
  const orig = els.sampleBtn.innerHTML;
  els.sampleBtn.disabled = true;
  els.sampleBtn.textContent = 'Generating…';
  try {
    addFiles([await makeSample()]);
  } catch (err) {
    showError(`Couldn't build the sample: ${err.message || err}`);
  } finally {
    els.sampleBtn.disabled = false;
    els.sampleBtn.innerHTML = orig;
  }
});

let dragDepth = 0;
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
window.addEventListener('dragenter', (e) => {
  if (!hasFiles(e)) return;
  dragDepth++;
  els.drop.classList.add('dragover');
});
window.addEventListener('dragleave', (e) => {
  if (!hasFiles(e)) return;
  if (--dragDepth <= 0) {
    dragDepth = 0;
    els.drop.classList.remove('dragover');
  }
});
window.addEventListener('dragover', (e) => {
  if (hasFiles(e)) e.preventDefault();
});
window.addEventListener('drop', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  els.drop.classList.remove('dragover');
  const files = [...e.dataTransfer.files];
  // An image dropped while in image mode is meant as the watermark.
  if (prefs.type === 'image' && files.length === 1 && /^image\//.test(files[0].type))
    loadWmImage(files[0]);
  else addFiles(files);
});

els.prevPage.addEventListener('click', () => {
  previewPage--;
  schedulePreview(0);
});
els.nextPage.addEventListener('click', () => {
  previewPage++;
  schedulePreview(0);
});
els.queue.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-action]');
  if (!btn) return;
  const item = items.find((i) => i.id === btn.closest('li').dataset.id);
  if (!item) return;
  const act = btn.dataset.action;
  if (act === 'select') {
    selectedId = item.id;
    previewPage = 1;
    renderLayout();
    schedulePreview(0);
  } else if (act === 'download') saveBlob(item.result.blob, outputName(item));
  else if (act === 'remove' && !running) {
    const li = btn.closest('li');
    const next = li.nextElementSibling?.dataset.id || li.previousElementSibling?.dataset.id;
    removeItem(item);
    (els.queue.querySelector(`li[data-id="${next}"] [data-action="remove"]`) || els.runBtn).focus();
  }
});

els.runBtn.addEventListener('click', runAll);
els.cancelBtn.addEventListener('click', () => {
  cancelled = true;
});
els.downloadBtn.addEventListener('click', () => {
  const it = items[0];
  if (it?.result) saveBlob(it.result.blob, outputName(it));
});
els.zipBtn.addEventListener('click', downloadZip);
els.clearBtn.addEventListener('click', clearAll);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && items.length && !running) {
    e.preventDefault();
    runAll();
  } else if (e.key === 'Escape' && running) {
    cancelled = true;
  }
});
let resizeTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => schedulePreview(0), 150);
});
document.fonts?.addEventListener?.('loadingdone', () => {
  stampCache = null;
  renderWarnings();
  schedulePreview();
});

// ── 7. Init ────────────────────────────────────────────────────────────────
renderOptions();
renderLayout();
