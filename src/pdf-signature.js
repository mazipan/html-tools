import { degrees, PDFDocument, rgb, StandardFonts } from 'pdf-lib';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';

// formatBytes is a classic-script global from image-utils.js (see COMMON_BUGS).

// The pdfjs worker is copied to dist/ as a static hashed .js file by
// scripts/build.mjs and its URL is injected into the HTML at build time.
pdfjsLib.GlobalWorkerOptions.workerSrc = window.__PDF_WORKER_URL__;

const $ = (id) => document.getElementById(id);

// ── 1. Constants & defaults ────────────────────────────────────────────────
const SLUG = 'pdf-signature';
const PREFS_KEY = `${SLUG}:prefs`;
const DEFAULTS = {
  method: 'draw',
  color: '#000000',
  opacity: 1,
  penWidth: 3,
  font: 'cursive',
  lockAspect: true,
};
const METHODS = ['draw', 'type', 'upload'];
const SIG_SCALE = 4; // signature images are rendered at 4× the pad's CSS size
const MIN_W = 10; // pt
const MIN_H = 5; // pt

// ── 2. State ───────────────────────────────────────────────────────────────
const prefs = { ...DEFAULTS, ...loadPrefs() };
if (!METHODS.includes(prefs.method)) prefs.method = DEFAULTS.method;
const state = {
  pdfBytes: null,
  pdfJsDoc: null,
  file: null,
  page: 1,
  pages: 0,
  vp: null, // pdf.js viewport at scale 1 for the current page (rotation applied)
  ov: null, // signature box in viewport points, origin top-left: { x, y, w, h }
  strokes: [], // draw: Array<Array<{ x, y }>> in pad CSS px
  stroke: null,
  upload: null, // ImageBitmap
  uploadUrl: '',
  sig: null, // { canvas, aspect } — the current signature image (opacity applied)
  busy: false,
  loadToken: 0,
  renderToken: 0,
};
let drag = null;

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
  tabs: document.querySelectorAll('[data-method]'),
  panels: { draw: $('panel-draw'), type: $('panel-type'), upload: $('panel-upload') },
  sigCanvas: $('sig-canvas'),
  drawPlaceholder: $('draw-placeholder'),
  penWidth: $('pen-width'),
  penWidthVal: $('pen-width-val'),
  drawActions: $('draw-actions'),
  undoStroke: $('undo-stroke'),
  clearDraw: $('clear-draw'),
  typeText: $('type-text'),
  typeFont: $('type-font'),
  typePreview: $('type-preview'),
  sigDrop: $('sig-drop'),
  sigDropLabel: $('sig-drop-label'),
  sigUploadInput: $('sig-upload-input'),
  sigUploadPreview: $('sig-upload-preview'),
  sigUploadThumb: $('sig-upload-thumb'),
  uploadActions: $('upload-actions'),
  clearUpload: $('clear-upload'),
  colorField: $('color-field'),
  color: $('sig-color'),
  colorBtn: $('sig-color-btn'),
  colorHex: $('sig-color-hex'),
  opacity: $('sig-opacity'),
  opacityVal: $('sig-opacity-val'),
  ovX: $('ov-x'),
  ovY: $('ov-y'),
  ovW: $('ov-w'),
  ovH: $('ov-h'),
  lockAspect: $('lock-aspect'),
  resetRow: $('reset-row'),
  resetBtn: $('reset-btn'),
  fileName: $('file-name'),
  pager: $('pager'),
  prevPage: $('prev-page'),
  nextPage: $('next-page'),
  pageNum: $('page-num'),
  pageTotal: $('page-total'),
  pdfCanvas: $('pdf-canvas'),
  overlay: $('sig-overlay'),
  overlayImg: $('sig-overlay-preview'),
  overlayHint: $('overlay-hint'),
  pageStats: $('page-stats'),
  downloadBtn: $('download-btn'),
  runHint: $('run-hint'),
  clearBtn: $('clear-btn'),
  status: $('status'),
};
const sigCtx = els.sigCanvas.getContext('2d');

// ── 4. Pure logic ──────────────────────────────────────────────────────────
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const norm = (deg) => ((deg % 360) + 360) % 360;

function stemOf(name) {
  return name.replace(/\.pdf$/i, '') || 'document';
}

// Keep the box inside the page and at least the minimum size.
function clampBox(b, pw, ph) {
  const w = clamp(b.w, MIN_W, pw);
  const h = clamp(b.h, MIN_H, ph);
  return { x: clamp(b.x, 0, pw - w), y: clamp(b.y, 0, ph - h), w, h };
}

// Bounding box of everything drawn on a canvas (alpha > 0), or null.
function inkBounds(ctx, w, h) {
  const d = ctx.getImageData(0, 0, w, h).data;
  let x0 = w;
  let y0 = h;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (d[(y * w + x) * 4 + 3] > 8) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

// Crop to the ink (plus a little padding) and apply opacity, so the box on
// the page hugs the signature instead of the whole pad.
function finish(src) {
  const ctx = src.getContext('2d', { willReadFrequently: true });
  const b = inkBounds(ctx, src.width, src.height);
  if (!b) return null;
  const pad = Math.round(Math.max(b.w, b.h) * 0.04) + 2;
  const out = document.createElement('canvas');
  out.width = b.w + pad * 2;
  out.height = b.h + pad * 2;
  const o = out.getContext('2d');
  o.globalAlpha = Number(prefs.opacity);
  o.drawImage(src, b.x, b.y, b.w, b.h, pad, pad, b.w, b.h);
  return { canvas: out, aspect: out.width / out.height };
}

function drawStrokes(ctx, strokes, scale, color, width) {
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = width * scale;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const s of strokes) {
    if (s.length === 1) {
      ctx.beginPath();
      ctx.arc(s[0].x * scale, s[0].y * scale, (width * scale) / 2, 0, Math.PI * 2);
      ctx.fill();
      continue;
    }
    ctx.beginPath();
    ctx.moveTo(s[0].x * scale, s[0].y * scale);
    // Smooth with quadratic curves through the midpoints.
    for (let i = 1; i < s.length - 1; i++) {
      const mx = ((s[i].x + s[i + 1].x) / 2) * scale;
      const my = ((s[i].y + s[i + 1].y) / 2) * scale;
      ctx.quadraticCurveTo(s[i].x * scale, s[i].y * scale, mx, my);
    }
    const last = s[s.length - 1];
    ctx.lineTo(last.x * scale, last.y * scale);
    ctx.stroke();
  }
}

function buildSignature() {
  if (prefs.method === 'draw') {
    if (!state.strokes.length) return null;
    const r = els.sigCanvas.getBoundingClientRect();
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(r.width * SIG_SCALE));
    c.height = Math.max(1, Math.round(r.height * SIG_SCALE));
    drawStrokes(c.getContext('2d'), state.strokes, SIG_SCALE, prefs.color, Number(prefs.penWidth));
    return finish(c);
  }
  if (prefs.method === 'type') {
    const text = els.typeText.value.trim();
    if (!text) return null;
    const size = 160;
    const font = `${size}px ${prefs.font}`;
    const m = document.createElement('canvas').getContext('2d');
    m.font = font;
    const c = document.createElement('canvas');
    c.width = Math.ceil(m.measureText(text).width + size);
    c.height = Math.ceil(size * 1.8);
    const ctx = c.getContext('2d');
    ctx.font = font;
    ctx.fillStyle = prefs.color;
    ctx.textBaseline = 'middle';
    ctx.fillText(text, size / 2, c.height / 2);
    return finish(c);
  }
  if (prefs.method === 'upload' && state.upload) {
    const c = document.createElement('canvas');
    c.width = state.upload.width;
    c.height = state.upload.height;
    const ctx = c.getContext('2d');
    ctx.globalAlpha = Number(prefs.opacity);
    ctx.drawImage(state.upload, 0, 0);
    return { canvas: c, aspect: c.width / c.height };
  }
  return null;
}

async function buildSamplePdf() {
  const doc = await PDFDocument.create();
  doc.setTitle('Sample agreement');
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const grey = rgb(0.85, 0.86, 0.9);
  const ink = rgb(0.2, 0.22, 0.27);
  for (let i = 0; i < 3; i++) {
    const page = doc.addPage([595, 842]);
    const { width, height } = page.getSize();
    page.drawRectangle({ x: 0, y: height - 90, width, height: 90, color: rgb(0.39, 0.4, 0.95) });
    page.drawText(i === 0 ? 'Sample agreement' : `Schedule ${i}`, {
      x: 48,
      y: height - 58,
      size: 26,
      font: bold,
      color: rgb(1, 1, 1),
    });
    for (let l = 0; l < 22; l++)
      page.drawRectangle({
        x: 48,
        y: height - 150 - l * 20,
        width: (width - 96) * (l % 6 === 5 ? 0.6 : 1),
        height: 6,
        color: grey,
      });
    if (i === 2) {
      page.drawText('Signed', { x: 48, y: 196, size: 12, font: bold, color: ink });
      page.drawLine({
        start: { x: 48, y: 150 },
        end: { x: 300, y: 150 },
        thickness: 1,
        color: ink,
      });
      page.drawText('Signature', {
        x: 48,
        y: 134,
        size: 9,
        font: regular,
        color: rgb(0.45, 0.47, 0.52),
      });
      page.drawLine({
        start: { x: 360, y: 150 },
        end: { x: 547, y: 150 },
        thickness: 1,
        color: ink,
      });
      page.drawText('Date', {
        x: 360,
        y: 134,
        size: 9,
        font: regular,
        color: rgb(0.45, 0.47, 0.52),
      });
    }
    page.drawText(`Page ${i + 1} of 3`, {
      x: 48,
      y: 40,
      size: 10,
      font: regular,
      color: rgb(0.45, 0.47, 0.52),
    });
  }
  return new File([await doc.save()], 'sample-agreement.pdf', { type: 'application/pdf' });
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

function renderOptions() {
  for (const tab of els.tabs) {
    const on = tab.dataset.method === prefs.method;
    tab.classList.toggle('tab-btn-active', on);
    tab.setAttribute('aria-selected', String(on));
    tab.tabIndex = on ? 0 : -1;
  }
  for (const [k, panel] of Object.entries(els.panels))
    panel.classList.toggle('hidden', k !== prefs.method);
  // Ink colour means nothing for an uploaded image.
  els.colorField.classList.toggle('hidden', prefs.method === 'upload');
  els.color.value = prefs.color;
  els.colorBtn.style.setProperty('--color-btn-c', prefs.color);
  els.colorHex.textContent = prefs.color.slice(1).toUpperCase();
  els.opacity.value = String(prefs.opacity);
  els.opacityVal.textContent = `${Math.round(prefs.opacity * 100)}%`;
  els.penWidth.value = String(prefs.penWidth);
  els.penWidthVal.textContent = String(prefs.penWidth);
  els.typeFont.value = prefs.font;
  if (els.typeFont.selectedIndex < 0) els.typeFont.selectedIndex = 0;
  els.lockAspect.checked = !!prefs.lockAspect;
  const changed = Object.keys(DEFAULTS).some((k) => String(prefs[k]) !== String(DEFAULTS[k]));
  els.resetRow.classList.toggle('hidden', !changed);
}

function sizePad(canvas) {
  const r = canvas.getBoundingClientRect();
  if (!r.width) return false;
  const dpr = window.devicePixelRatio || 1;
  const w = Math.round(r.width * dpr);
  const h = Math.round(r.height * dpr);
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  return true;
}

function renderPad() {
  if (!sizePad(els.sigCanvas)) return;
  const dpr = window.devicePixelRatio || 1;
  sigCtx.setTransform(1, 0, 0, 1, 0, 0);
  sigCtx.clearRect(0, 0, els.sigCanvas.width, els.sigCanvas.height);
  sigCtx.globalAlpha = Number(prefs.opacity);
  const strokes = state.stroke ? [...state.strokes, state.stroke] : state.strokes;
  drawStrokes(sigCtx, strokes, dpr, prefs.color, Number(prefs.penWidth));
  sigCtx.globalAlpha = 1;
  const has = strokes.length > 0;
  els.drawPlaceholder.classList.toggle('hidden', has);
  els.drawActions.classList.toggle('hidden', !state.strokes.length);
}

function renderTypePreview() {
  const c = els.typePreview;
  if (!sizePad(c)) return;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, c.width, c.height);
  const text = els.typeText.value.trim();
  const dpr = window.devicePixelRatio || 1;
  ctx.globalAlpha = text ? Number(prefs.opacity) : 0.35;
  let size = c.height * 0.55;
  ctx.font = `${size}px ${prefs.font}`;
  const label = text || 'Your name';
  while (ctx.measureText(label).width > c.width * 0.9 && size > 10 * dpr) {
    size -= dpr;
    ctx.font = `${size}px ${prefs.font}`;
  }
  ctx.fillStyle = text ? prefs.color : '#9ca3af';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, c.width / 2, c.height / 2);
}

// Rebuild the signature image, fit the box to its proportions and refresh
// everything that shows it.
function updateSignature() {
  const prev = state.sig;
  state.sig = buildSignature();
  if (state.sig) {
    els.overlayImg.src = state.sig.canvas.toDataURL('image/png');
    if (state.ov && prefs.lockAspect && (!prev || Math.abs(prev.aspect - state.sig.aspect) > 0.001))
      fitBoxToAspect();
  }
  els.overlayImg.classList.toggle('hidden', !state.sig);
  els.overlayHint.classList.toggle('hidden', !!state.sig);
  els.overlay.classList.toggle('has-sig', !!state.sig);
  els.downloadBtn.classList.toggle('hidden', !state.sig || !state.pdfBytes);
  els.runHint.classList.toggle('hidden', !!state.sig);
}

function fitBoxToAspect() {
  if (!state.sig || !state.vp) return;
  const { x, y, w, h } = state.ov;
  const a = state.sig.aspect;
  let nw = w;
  let nh = w / a;
  const pw = state.vp.width;
  const ph = state.vp.height;
  if (nh > ph * 0.9) {
    nh = ph * 0.9;
    nw = nh * a;
  }
  if (nw > pw) {
    nw = pw;
    nh = nw / a;
  }
  // Keep the bottom-centre where it was (signatures sit on a line).
  setBox({ x: x + (w - nw) / 2, y: y + h - nh, w: nw, h: nh });
}

function scaleFactor() {
  return state.vp ? els.pdfCanvas.clientWidth / state.vp.width : 1;
}

function setBox(b, { fromInputs = false } = {}) {
  if (!state.vp) return;
  state.ov = clampBox(b, state.vp.width, state.vp.height);
  renderBox(fromInputs);
}

function renderBox(skipInputs = false) {
  if (!state.ov) return;
  const s = scaleFactor();
  const { x, y, w, h } = state.ov;
  Object.assign(els.overlay.style, {
    left: `${x * s}px`,
    top: `${y * s}px`,
    width: `${w * s}px`,
    height: `${h * s}px`,
  });
  if (!skipInputs) {
    els.ovX.value = String(Math.round(x));
    els.ovY.value = String(Math.round(state.vp.height - y - h));
    els.ovW.value = String(Math.round(w));
    els.ovH.value = String(Math.round(h));
  }
  els.pageStats.innerHTML = `<span><span class="stats-key">Page</span><b>${Math.round(state.vp.width)} × ${Math.round(state.vp.height)} pt</b></span><span><span class="stats-key">Signature</span><b>${Math.round(w)} × ${Math.round(h)} pt</b> at ${Math.round(x)}, ${Math.round(state.vp.height - y - h)}</span><span><span class="stats-key">File</span><b>${formatBytes(state.file?.size || 0)}</b></span>`;
}

function renderPager() {
  els.pager.classList.toggle('hidden', state.pages <= 1);
  els.pageNum.max = String(state.pages);
  els.pageNum.value = String(state.page);
  els.pageTotal.textContent = `of ${state.pages}`;
  els.prevPage.classList.toggle('invisible', state.page <= 1);
  els.nextPage.classList.toggle('invisible', state.page >= state.pages);
}

async function renderPage() {
  const token = ++state.renderToken;
  const page = await state.pdfJsDoc.getPage(state.page);
  if (token !== state.renderToken) return;
  const vp = page.getViewport({ scale: 1 });
  // Render sharp enough for a ~900 px wide preview on HiDPI screens.
  const scale = Math.min(4, Math.max(1, (1000 * (window.devicePixelRatio || 1)) / vp.width));
  const rvp = page.getViewport({ scale });
  const c = document.createElement('canvas');
  c.width = Math.round(rvp.width);
  c.height = Math.round(rvp.height);
  await page.render({ canvasContext: c.getContext('2d'), viewport: rvp }).promise;
  page.cleanup();
  if (token !== state.renderToken) return;
  els.pdfCanvas.width = c.width;
  els.pdfCanvas.height = c.height;
  els.pdfCanvas.getContext('2d').drawImage(c, 0, 0);
  c.width = 0;
  const first = !state.vp;
  state.vp = vp;
  if (first || !state.ov) {
    // Start bottom-right-ish, where signatures usually go.
    const w = Math.min(180, vp.width * 0.35);
    const h = state.sig ? w / state.sig.aspect : w * 0.35;
    setBox({ x: vp.width - w - 56, y: vp.height - h - 120, w, h });
  } else {
    setBox(state.ov); // re-clamp to this page's size
  }
  renderPager();
}

// ── Actions ────────────────────────────────────────────────────────────────
async function loadFile(file) {
  if (!file) return;
  if (file.type !== 'application/pdf' && !/\.pdf$/i.test(file.name)) {
    showError(
      `"${file.name}" isn't a PDF. Drop a .pdf file here — signature images go in the Upload tab.`,
    );
    return;
  }
  const token = ++state.loadToken;
  showError('');
  setStatus('');
  els.loader.classList.remove('hidden');
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const pdfJsDoc = await pdfjsLib.getDocument({ data: bytes.slice() }).promise;
    if (token !== state.loadToken) {
      pdfJsDoc.destroy();
      return;
    }
    state.pdfJsDoc?.destroy();
    Object.assign(state, {
      pdfBytes: bytes,
      pdfJsDoc,
      file,
      page: 1,
      pages: pdfJsDoc.numPages,
      vp: null,
      ov: null,
    });
    els.fileName.textContent = file.name;
    els.fileName.title = file.name;
    setLoaded(true);
    // The pads only get a size once the workspace is visible.
    renderPad();
    renderTypePreview();
    updateSignature();
    await renderPage();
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

function clearAll() {
  state.loadToken++;
  state.renderToken++;
  state.pdfJsDoc?.destroy();
  Object.assign(state, {
    pdfBytes: null,
    pdfJsDoc: null,
    file: null,
    page: 1,
    pages: 0,
    vp: null,
    ov: null,
  });
  setLoaded(false);
  showError('');
  setStatus('');
  els.loader.classList.add('hidden');
}

async function goToPage(n) {
  if (!state.pdfJsDoc) return;
  const p = clamp(Math.round(n) || 1, 1, state.pages);
  if (p === state.page) {
    renderPager();
    return;
  }
  state.page = p;
  renderPager();
  await renderPage();
}

async function download() {
  if (!state.pdfBytes || state.busy) return;
  if (!state.sig) {
    showError('Draw, type or upload a signature first.');
    return;
  }
  state.busy = true;
  showError('');
  const orig = els.downloadBtn.innerHTML;
  els.downloadBtn.disabled = true;
  els.downloadBtn.innerHTML =
    '<svg class="icon" aria-hidden="true"><use href="#icon-download"/></svg> <span>Working…</span>';
  setStatus('Signing…');
  try {
    const png = await new Promise((resolve) => state.sig.canvas.toBlob(resolve, 'image/png'));
    const doc = await PDFDocument.load(state.pdfBytes);
    const page = doc.getPage(state.page - 1);
    const image = await doc.embedPng(new Uint8Array(await png.arrayBuffer()));
    // The box is in the page's *displayed* space (rotation and crop box
    // applied). Map its bottom-left corner back to PDF user space with
    // pdf.js, then turn the image by the page's /Rotate so it reads upright.
    const { x, y, w, h } = state.ov;
    const [px, py] = state.vp.convertToPdfPoint(x, y + h);
    page.drawImage(image, {
      x: px,
      y: py,
      width: w,
      height: h,
      rotate: degrees(norm(state.vp.rotation)),
    });
    const bytes = await doc.save();
    const blob = new Blob([bytes], { type: 'application/pdf' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${stemOf(state.file.name)}-signed.pdf`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    setStatus(`Signed page ${state.page} · ${formatBytes(bytes.length)}`);
  } catch (err) {
    console.error(err);
    const msg = /encrypt/i.test(String(err?.message))
      ? 'This PDF is encrypted, so it can’t be changed here. Remove its protection first.'
      : `Couldn't sign the PDF: ${err?.message || err}`;
    showError(msg);
    setStatus('');
  } finally {
    state.busy = false;
    els.downloadBtn.disabled = false;
    els.downloadBtn.innerHTML = orig;
  }
}

async function handleSigUpload(file) {
  if (!file) return;
  if (!/^image\/(png|jpeg|webp)$/.test(file.type)) {
    showError(`"${file.name}" isn't a PNG, JPEG or WebP image.`);
    return;
  }
  try {
    const bmp = await createImageBitmap(file);
    state.upload?.close?.();
    state.upload = bmp;
    if (state.uploadUrl) URL.revokeObjectURL(state.uploadUrl);
    state.uploadUrl = URL.createObjectURL(file);
    els.sigUploadThumb.src = state.uploadUrl;
    els.sigUploadPreview.classList.remove('hidden');
    els.uploadActions.classList.remove('hidden');
    els.sigDropLabel.textContent = 'Replace image';
    showError('');
    updateSignature();
  } catch {
    showError(`Couldn't decode "${file.name}" as an image.`);
  }
}

function clearUpload() {
  state.upload?.close?.();
  state.upload = null;
  if (state.uploadUrl) URL.revokeObjectURL(state.uploadUrl);
  state.uploadUrl = '';
  els.sigUploadThumb.removeAttribute('src');
  els.sigUploadPreview.classList.add('hidden');
  els.uploadActions.classList.add('hidden');
  els.sigDropLabel.textContent = 'Choose an image';
  updateSignature();
}

function setPref(key, value) {
  prefs[key] = value;
  savePrefs();
  renderOptions();
  renderPad();
  renderTypePreview();
  updateSignature();
}

// ── 6. Events ──────────────────────────────────────────────────────────────
els.fileInput.addEventListener('change', () => {
  const f = els.fileInput.files?.[0];
  if (f) loadFile(f);
  els.fileInput.value = '';
});

// Drop anywhere: a PDF loads the document; an image dropped while a PDF is
// open becomes the uploaded signature.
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
  const img = files.find((f) => /^image\/(png|jpeg|webp)$/.test(f.type));
  if (pdf) loadFile(pdf);
  else if (img && state.pdfBytes) {
    setPref('method', 'upload');
    handleSigUpload(img);
  } else if (files.length) showError(`"${files[0].name}" isn't a PDF. Drop a .pdf file.`);
});

els.sampleBtn.addEventListener('click', async () => {
  els.sampleBtn.disabled = true;
  try {
    await loadFile(await buildSamplePdf());
    await goToPage(3);
  } finally {
    els.sampleBtn.disabled = false;
  }
});

// Tabs: click, or ←/→ between them.
for (const tab of els.tabs) {
  tab.addEventListener('click', () => {
    setPref('method', tab.dataset.method);
  });
  tab.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    const i = METHODS.indexOf(prefs.method);
    const next = METHODS[(i + (e.key === 'ArrowRight' ? 1 : METHODS.length - 1)) % METHODS.length];
    setPref('method', next);
    document.querySelector(`[data-method="${next}"]`).focus();
  });
}

// Drawing
function padPoint(e) {
  const r = els.sigCanvas.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}
els.sigCanvas.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  els.sigCanvas.setPointerCapture(e.pointerId);
  state.stroke = [padPoint(e)];
  renderPad();
});
els.sigCanvas.addEventListener('pointermove', (e) => {
  if (!state.stroke) return;
  for (const ev of e.getCoalescedEvents?.() || [e]) state.stroke.push(padPoint(ev));
  renderPad();
});
function endStroke() {
  if (!state.stroke) return;
  state.strokes.push(state.stroke);
  state.stroke = null;
  renderPad();
  updateSignature();
}
els.sigCanvas.addEventListener('pointerup', endStroke);
els.sigCanvas.addEventListener('pointercancel', endStroke);

function undoStroke() {
  if (!state.strokes.length) return;
  state.strokes.pop();
  renderPad();
  updateSignature();
}
els.undoStroke.addEventListener('click', undoStroke);
els.clearDraw.addEventListener('click', () => {
  state.strokes = [];
  renderPad();
  updateSignature();
});
new ResizeObserver(() => renderPad()).observe(els.sigCanvas);

// Typing
els.typeText.addEventListener('input', () => {
  renderTypePreview();
  updateSignature();
});
els.typeFont.addEventListener('change', () => setPref('font', els.typeFont.value));
new ResizeObserver(() => renderTypePreview()).observe(els.typePreview);

// Upload
els.sigUploadInput.addEventListener('change', () => {
  const f = els.sigUploadInput.files?.[0];
  if (f) handleSigUpload(f);
  els.sigUploadInput.value = '';
});
els.clearUpload.addEventListener('click', clearUpload);

// Appearance
els.color.addEventListener('input', () => setPref('color', els.color.value));
els.opacity.addEventListener('input', () => setPref('opacity', Number(els.opacity.value)));
els.penWidth.addEventListener('input', () => setPref('penWidth', Number(els.penWidth.value)));
els.lockAspect.addEventListener('change', () => {
  setPref('lockAspect', els.lockAspect.checked);
  if (prefs.lockAspect) fitBoxToAspect();
});
els.resetBtn.addEventListener('click', () => {
  Object.assign(prefs, DEFAULTS);
  savePrefs();
  renderOptions();
  renderPad();
  renderTypePreview();
  updateSignature();
  fitBoxToAspect();
});

// Numeric placement (points, Y from the bottom like PDF coordinates).
function fromInputs(changed) {
  if (!state.vp) return;
  const ph = state.vp.height;
  let w = Number(els.ovW.value) || state.ov.w;
  let h = Number(els.ovH.value) || state.ov.h;
  if (prefs.lockAspect && state.sig) {
    if (changed === 'w') h = w / state.sig.aspect;
    if (changed === 'h') w = h * state.sig.aspect;
  }
  const x = Number(els.ovX.value) || 0;
  const yBottom = Number(els.ovY.value) || 0;
  setBox({ x, y: ph - yBottom - h, w, h }, { fromInputs: true });
  if (changed === 'w') els.ovH.value = String(Math.round(state.ov.h));
  if (changed === 'h') els.ovW.value = String(Math.round(state.ov.w));
}
els.ovX.addEventListener('input', () => fromInputs('x'));
els.ovY.addEventListener('input', () => fromInputs('y'));
els.ovW.addEventListener('input', () => fromInputs('w'));
els.ovH.addEventListener('input', () => fromInputs('h'));
for (const input of [els.ovX, els.ovY, els.ovW, els.ovH])
  input.addEventListener('change', () => renderBox());

// Overlay: drag to move, handles to resize (display px → points).
els.overlay.addEventListener('pointerdown', (e) => {
  if (!state.ov) return;
  e.preventDefault();
  els.overlay.focus({ preventScroll: true });
  els.overlay.setPointerCapture(e.pointerId);
  drag = {
    dir: e.target.dataset.dir || 'move',
    sx: e.clientX,
    sy: e.clientY,
    start: { ...state.ov },
  };
});
els.overlay.addEventListener('pointermove', (e) => {
  if (!drag) return;
  const s = scaleFactor();
  const dx = (e.clientX - drag.sx) / s;
  const dy = (e.clientY - drag.sy) / s;
  const o = drag.start;
  const pw = state.vp.width;
  const ph = state.vp.height;
  if (drag.dir === 'move') {
    setBox({ ...o, x: clamp(o.x + dx, 0, pw - o.w), y: clamp(o.y + dy, 0, ph - o.h) });
    return;
  }
  let { x, y, w, h } = o;
  const d = drag.dir;
  if (d.includes('e')) w = clamp(o.w + dx, MIN_W, pw - o.x);
  if (d.includes('s')) h = clamp(o.h + dy, MIN_H, ph - o.y);
  if (d.includes('w')) {
    w = clamp(o.w - dx, MIN_W, o.x + o.w);
    x = o.x + o.w - w;
  }
  if (d.includes('n')) {
    h = clamp(o.h - dy, MIN_H, o.y + o.h);
    y = o.y + o.h - h;
  }
  if (prefs.lockAspect && state.sig) {
    const a = state.sig.aspect;
    if (d === 'n' || d === 's') w = h * a;
    else h = w / a;
    if (d.includes('n')) y = o.y + o.h - h;
    if (d.includes('w')) x = o.x + o.w - w;
    if (d === 'n' || d === 's') x = o.x + (o.w - w) / 2;
    if (d === 'e' || d === 'w') y = o.y + (o.h - h) / 2;
    if (x < 0 || y < 0 || x + w > pw || y + h > ph) return; // would leave the page
  }
  setBox({ x, y, w, h });
});
const endDrag = () => {
  drag = null;
};
els.overlay.addEventListener('pointerup', endDrag);
els.overlay.addEventListener('pointercancel', endDrag);

els.overlay.addEventListener('keydown', (e) => {
  const step = e.shiftKey ? 10 : 1;
  const d = {
    ArrowLeft: [-step, 0],
    ArrowRight: [step, 0],
    ArrowUp: [0, -step],
    ArrowDown: [0, step],
  }[e.key];
  if (!d || !state.ov) return;
  e.preventDefault();
  const o = state.ov;
  if (e.ctrlKey || e.metaKey) {
    let w = o.w + d[0];
    let h = o.h + d[1];
    if (prefs.lockAspect && state.sig) {
      if (d[0]) h = w / state.sig.aspect;
      else w = h * state.sig.aspect;
    }
    setBox({ ...o, w, h });
  } else {
    setBox({ ...o, x: o.x + d[0], y: o.y + d[1] });
  }
});

new ResizeObserver(() => renderBox()).observe(els.pdfCanvas);

// Pages
els.prevPage.addEventListener('click', () => goToPage(state.page - 1));
els.nextPage.addEventListener('click', () => goToPage(state.page + 1));
els.pageNum.addEventListener('change', () => goToPage(Number(els.pageNum.value)));

els.downloadBtn.addEventListener('click', download);
els.clearBtn.addEventListener('click', clearAll);

document.addEventListener('keydown', (e) => {
  if (!state.pdfBytes) return;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key === 'Enter') {
    e.preventDefault();
    download();
    return;
  }
  if (e.target.closest?.('input, textarea, select, [contenteditable="true"]')) return;
  if (
    mod &&
    !e.shiftKey &&
    e.key.toLowerCase() === 'z' &&
    prefs.method === 'draw' &&
    state.strokes.length
  ) {
    e.preventDefault();
    undoStroke();
  } else if (e.key === 'PageDown') {
    e.preventDefault();
    goToPage(state.page + 1);
  } else if (e.key === 'PageUp') {
    e.preventDefault();
    goToPage(state.page - 1);
  }
});

// ── 7. Init ────────────────────────────────────────────────────────────────
renderOptions();
