import {
  PDFDocument,
  clip,
  endPath,
  popGraphicsState,
  pushGraphicsState,
  rectangle,
  rgb,
} from 'pdf-lib';

// image-utils.js is a classic script: formatBytes is a global (see COMMON_BUGS).
const { formatBytes } = window;
const $ = (id) => document.getElementById(id);

// ── 1. Constants & defaults ────────────────────────────────────────────────
const SLUG = 'image-to-pdf';
const PREFS_KEY = `${SLUG}:prefs`;
const MM_TO_PT = 72 / 25.4;
const IN_TO_PT = 72;
const PAGE_SIZES = {
  a4: { w: 595, h: 842, label: 'A4' },
  letter: { w: 612, h: 792, label: 'Letter' },
  legal: { w: 612, h: 1008, label: 'Legal' },
};
const TYPES = {
  'image/png': 'png',
  'image/jpeg': 'jpeg',
  'image/jpg': 'jpeg',
  'image/webp': 'webp',
};
const DEFAULTS = {
  pageSize: 'auto', // auto | a4 | letter | legal | custom
  customW: 800,
  customH: 1200,
  customUnit: 'pt', // pt | mm | in
  orientation: 'auto', // auto | portrait | landscape
  fit: 'contain', // contain | cover | stretch
  margin: '0', // '0' | '10' | '20' | 'custom'
  customMarginMm: 5,
  background: 'white', // white | transparent
};

// ── 2. State ───────────────────────────────────────────────────────────────
const prefs = sanitize({ ...DEFAULTS, ...loadPrefs() });
/** @type {Array<any>} */
const items = [];
let nextId = 1;
let selectedId = null;
let busy = false;
let result = null; // { blob, name }
let dragId = null;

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
  if (!['auto', 'a4', 'letter', 'legal', 'custom'].includes(p.pageSize))
    p.pageSize = DEFAULTS.pageSize;
  if (!['pt', 'mm', 'in'].includes(p.customUnit)) p.customUnit = DEFAULTS.customUnit;
  if (!['auto', 'portrait', 'landscape'].includes(p.orientation))
    p.orientation = DEFAULTS.orientation;
  if (!['contain', 'cover', 'stretch'].includes(p.fit)) p.fit = DEFAULTS.fit;
  if (!['0', '10', '20', 'custom'].includes(String(p.margin))) p.margin = DEFAULTS.margin;
  p.margin = String(p.margin);
  if (!['white', 'transparent'].includes(p.background)) p.background = DEFAULTS.background;
  for (const k of ['customW', 'customH', 'customMarginMm'])
    if (!(Number(p[k]) >= 0)) p[k] = DEFAULTS[k];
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
  customSize: $('custom-size'),
  customW: $('custom-w'),
  customH: $('custom-h'),
  customUnit: $('custom-unit'),
  pageHint: $('page-hint'),
  layoutFields: $('layout-fields'),
  fitHint: $('fit-hint'),
  customMarginWrap: $('custom-margin-wrap'),
  customMargin: $('custom-margin'),
  outName: $('out-name'),
  resetRow: $('reset-row'),
  resetBtn: $('reset-btn'),
  previewName: $('preview-name'),
  previewNav: $('preview-nav'),
  prevBtn: $('prev-btn'),
  nextBtn: $('next-btn'),
  previewCounter: $('preview-counter'),
  stage: $('stage'),
  previewStats: $('preview-stats'),
  summary: $('summary'),
  queue: $('queue'),
  orderHint: $('order-hint'),
  runBtn: $('run-btn'),
  downloadBtn: $('download-btn'),
  clearBtn: $('clear-btn'),
  status: $('status'),
};

// ── 4. Pure logic (geometry) ───────────────────────────────────────────────
function marginMm() {
  return prefs.margin === 'custom' ? Number(prefs.customMarginMm) || 0 : Number(prefs.margin);
}
function customToPt() {
  const k = prefs.customUnit === 'mm' ? MM_TO_PT : prefs.customUnit === 'in' ? IN_TO_PT : 1;
  return { w: Math.max(1, prefs.customW * k), h: Math.max(1, prefs.customH * k) };
}
// Page { w, h } in PDF points for one image.
function pageDims(item) {
  if (prefs.pageSize === 'auto')
    return { w: Math.max(1, item.w || 595), h: Math.max(1, item.h || 842) }; // 72 DPI: 1 px = 1 pt
  let { w, h } = prefs.pageSize === 'custom' ? customToPt() : PAGE_SIZES[prefs.pageSize];
  if (prefs.orientation === 'landscape' && w < h) [w, h] = [h, w];
  else if (prefs.orientation === 'portrait' && w > h) [w, h] = [h, w];
  else if (
    prefs.orientation === 'auto' &&
    item.w &&
    item.h &&
    item.w > item.h !== w > h &&
    item.w !== item.h
  )
    [w, h] = [h, w];
  return { w, h };
}
// Where the image goes ({ x, y, w, h } from the bottom-left) and the box it is
// clipped to (the page minus margins).
function layout(pageW, pageH, imgW, imgH) {
  if (prefs.pageSize === 'auto') {
    const box = { x: 0, y: 0, w: pageW, h: pageH };
    return { box, rect: box };
  }
  const m = Math.min(marginMm() * MM_TO_PT, pageW / 2 - 1, pageH / 2 - 1);
  const box = { x: m, y: m, w: Math.max(1, pageW - 2 * m), h: Math.max(1, pageH - 2 * m) };
  if (prefs.fit === 'stretch') return { box, rect: box };
  const s =
    prefs.fit === 'cover'
      ? Math.max(box.w / imgW, box.h / imgH)
      : Math.min(box.w / imgW, box.h / imgH);
  const w = imgW * s;
  const h = imgH * s;
  return { box, rect: { x: box.x + (box.w - w) / 2, y: box.y + (box.h - h) / 2, w, h } };
}
function describePage(w, h) {
  const named = Object.values(PAGE_SIZES).find(
    (p) => (p.w === w && p.h === h) || (p.w === h && p.h === w),
  );
  const mm = `${Math.round(w / MM_TO_PT)} × ${Math.round(h / MM_TO_PT)} mm`;
  const orient = w > h ? 'landscape' : w < h ? 'portrait' : 'square';
  return named
    ? `${named.label} ${orient} · ${mm}`
    : `${Math.round(w)} × ${Math.round(h)} pt · ${mm}`;
}
function stem(name) {
  return name.replace(/\.[^.]+$/, '');
}
function outputName() {
  const typed = els.outName.value.trim().replace(/[\\/:*?"<>|]+/g, '-');
  if (typed) return /\.pdf$/i.test(typed) ? typed : `${typed}.pdf`;
  return items.length ? `${stem(items[0].name)}.pdf` : `${SLUG}.pdf`;
}
function plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}
function sameDefaults() {
  return Object.keys(DEFAULTS).every((k) => prefs[k] === DEFAULTS[k]);
}
// EXIF orientation of a JPEG (1 = upright). pdf-lib embeds JPEG bytes as-is and
// PDF viewers ignore EXIF, so rotated phone photos must be redrawn upright.
function jpegOrientation(buf) {
  const v = new DataView(buf);
  if (v.byteLength < 4 || v.getUint16(0) !== 0xffd8) return 1;
  let off = 2;
  while (off + 4 < v.byteLength) {
    const marker = v.getUint16(off);
    const len = v.getUint16(off + 2);
    if (marker === 0xffe1 && v.getUint32(off + 4) === 0x45786966) {
      const tiff = off + 10;
      const le = v.getUint16(tiff) === 0x4949;
      const ifd = tiff + v.getUint32(tiff + 4, le);
      const n = v.getUint16(ifd, le);
      for (let i = 0; i < n; i++) {
        const e = ifd + 2 + i * 12;
        if (e + 10 > v.byteLength) break;
        if (v.getUint16(e, le) === 0x0112) return v.getUint16(e + 8, le);
      }
      return 1;
    }
    if ((marker & 0xff00) !== 0xff00 || marker === 0xffda) break;
    off += 2 + len;
  }
  return 1;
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
    else if (k === 'style') el.style.cssText = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) el.append(c);
  return el;
}
const pct = (n) => `${(n * 100).toFixed(3)}%`;

// ── 5. Render ──────────────────────────────────────────────────────────────
function setPills(attr, value) {
  document.querySelectorAll(`.pill[data-${attr}]`).forEach((p) => {
    const on = p.dataset[attr] === value;
    p.classList.toggle('on', on);
    p.setAttribute('aria-pressed', String(on));
  });
}

function renderOptions() {
  const auto = prefs.pageSize === 'auto';
  setPills('page', prefs.pageSize);
  setPills('orient', prefs.orientation);
  setPills('fit', prefs.fit);
  setPills('margin', prefs.margin);
  setPills('bg', prefs.background);
  els.customSize.classList.toggle('hidden', prefs.pageSize !== 'custom');
  if (document.activeElement !== els.customW) els.customW.value = String(prefs.customW);
  if (document.activeElement !== els.customH) els.customH.value = String(prefs.customH);
  els.customUnit.value = prefs.customUnit;
  els.pageHint.textContent = auto
    ? 'Each page is exactly its image size (1 px = 1 pt), so fit and margin don’t apply.'
    : '';
  els.pageHint.classList.toggle('hidden', !auto);
  els.layoutFields.classList.toggle('hidden', auto);
  els.fitHint.textContent = {
    contain: 'Shows the whole image; leftover space stays blank.',
    cover: 'Fills the page and crops what overflows the margins.',
    stretch: 'Fills the page exactly; the image is distorted.',
  }[prefs.fit];
  els.customMarginWrap.classList.toggle('hidden', prefs.margin !== 'custom');
  if (document.activeElement !== els.customMargin)
    els.customMargin.value = String(prefs.customMarginMm);
  els.resetRow.classList.toggle('hidden', sameDefaults());
}

function renderLayout() {
  const loaded = items.length > 0;
  els.workspace.classList.toggle('hidden', !loaded);
  els.sampleRow.classList.toggle('hidden', loaded);
  els.drop.classList.toggle('compact', loaded);
  els.dropFull.classList.toggle('hidden', loaded);
  els.dropCompact.classList.toggle('hidden', !loaded);
  els.orderHint.classList.toggle('hidden', items.length < 2);
  if (!items.some((i) => i.id === selectedId)) selectedId = items[0]?.id ?? null;
  const active = document.activeElement;
  const focusedId = active?.closest?.('#queue li')?.dataset.id;
  const focusedAction = focusedId ? active.dataset.action : null;
  els.queue.replaceChildren(...items.map(renderCard));
  if (focusedId) {
    const li = els.queue.querySelector(`li[data-id="${focusedId}"]`);
    (
      li?.querySelector(`[data-action="${focusedAction}"]:not(:disabled)`) ||
      li?.querySelector('[data-action="remove"]')
    )?.focus();
  }
  els.outName.placeholder = outputName();
  renderSummary();
  renderPreview();
  renderActions();
  renderWarnings();
}

function renderCard(item, idx) {
  const { w, h: ph } = pageDims(item);
  const first = idx === 0;
  const last = idx === items.length - 1;
  return h(
    'li',
    {
      class: `file-card file-row itp-card${item.id === selectedId ? ' is-selected' : ''}`,
      'data-id': item.id,
      draggable: items.length > 1 ? 'true' : null,
    },
    h('span', { class: 'itp-handle', 'aria-hidden': 'true' }, icon('#lu-grip-vertical')),
    h('div', { class: 'thumb-box' }, h('img', { src: item.url, alt: '', loading: 'lazy' })),
    h(
      'div',
      { class: 'file-row-main' },
      h(
        'div',
        { class: 'file-row-line' },
        h('button', {
          type: 'button',
          class: 'itp-pick',
          'data-action': 'select',
          'aria-pressed': String(item.id === selectedId),
          title: `Preview ${item.name}`,
          text: `${idx + 1}. ${item.name}`,
        }),
      ),
      h('div', {
        class: 'file-row-line stats',
        text: `${item.w}×${item.h} · ${item.type.toUpperCase()} · ${formatBytes(item.size)} → ${describePage(w, ph)}`,
      }),
    ),
    h(
      'div',
      { class: 'file-row-actions' },
      items.length > 1
        ? [
            h(
              'button',
              {
                type: 'button',
                class: 'btn-icon ghost',
                'data-action': 'up',
                disabled: first,
                'aria-label': `Move ${item.name} up`,
                title: 'Move up',
              },
              icon('#icon-arrow-up'),
            ),
            h(
              'button',
              {
                type: 'button',
                class: 'btn-icon ghost',
                'data-action': 'down',
                disabled: last,
                'aria-label': `Move ${item.name} down`,
                title: 'Move down',
              },
              icon('#icon-arrow-down'),
            ),
          ]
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
  const bytes = items.reduce((a, i) => a + i.size, 0);
  els.summary.textContent = `${plural(items.length, 'page')} · ${formatBytes(bytes)} of images`;
}

// Draws the selected page to scale with the same geometry the export uses.
function renderPreview() {
  const idx = items.findIndex((i) => i.id === selectedId);
  const item = items[idx];
  if (!item) {
    els.stage.replaceChildren();
    return;
  }
  const { w: pw, h: ph } = pageDims(item);
  const { box, rect } = layout(pw, ph, item.w, item.h);
  // Fit the page box inside the stage (about 22rem tall, the column wide).
  const maxH = els.stage.clientHeight ? els.stage.clientHeight - 40 : 330;
  const maxW = els.stage.clientWidth ? els.stage.clientWidth - 40 : 600;
  const s = Math.min(maxW / pw, maxH / ph);
  const page = h('div', {
    class: `itp-page${prefs.background === 'white' ? ' is-white' : ''}`,
    style: `width:${pw * s}px;height:${ph * s}px`,
    role: 'img',
    'aria-label': `Page ${idx + 1}: ${item.name} on ${describePage(pw, ph)}`,
  });
  const clipBox = h('div', {
    class: `itp-clip${box.x > 0 ? ' has-margin' : ''}`,
    style: `left:${pct(box.x / pw)};top:${pct((ph - box.y - box.h) / ph)};width:${pct(box.w / pw)};height:${pct(box.h / ph)}`,
  });
  clipBox.append(
    h('img', {
      src: item.url,
      alt: '',
      style: `left:${pct((rect.x - box.x) / box.w)};top:${pct((box.y + box.h - rect.y - rect.h) / box.h)};width:${pct(rect.w / box.w)};height:${pct(rect.h / box.h)}`,
    }),
  );
  page.append(clipBox);
  els.stage.replaceChildren(page);
  els.previewName.textContent = item.name;
  els.previewName.title = item.name;
  els.previewNav.classList.toggle('hidden', items.length < 2);
  els.previewCounter.textContent = `${idx + 1} / ${items.length}`;
  els.prevBtn.disabled = idx === 0;
  els.nextBtn.disabled = idx === items.length - 1;
  const k = (t) => h('span', { class: 'stats-key', text: t });
  const shown = Math.min(1, (box.w * box.h) / (rect.w * rect.h));
  els.previewStats.replaceChildren(
    ...[
      h(
        'span',
        {},
        k('Image'),
        h('b', { text: `${item.w}×${item.h}` }),
        ` · ${formatBytes(item.size)}`,
      ),
      h('span', {}, k('Page'), h('b', { text: describePage(pw, ph) })),
      prefs.pageSize !== 'auto' && prefs.fit === 'cover' && shown < 0.995
        ? h(
            'span',
            {},
            k('Visible'),
            h('b', { text: `${Math.round(shown * 100)}%` }),
            ' of the image',
          )
        : null,
    ].filter(Boolean),
  );
}

function renderActions() {
  els.runBtn.disabled = busy;
  els.runBtn.querySelector('span').textContent = busy ? 'Working…' : 'Create PDF';
  els.downloadBtn.classList.toggle('hidden', !result || busy);
  if (result) els.downloadBtn.title = `Download ${result.name}`;
  els.clearBtn.disabled = busy;
}

function renderWarnings() {
  const msgs = [];
  if (
    prefs.background === 'transparent' &&
    items.some((i) => i.type !== 'jpeg' || prefs.pageSize !== 'auto')
  )
    msgs.push(
      'Transparent pages show as black in many PDF viewers. Pick White unless you need the transparency.',
    );
  const webp = items.filter((i) => i.type === 'webp').length;
  if (webp)
    msgs.push(
      `${plural(webp, 'WebP image')} will be re-encoded to PNG (pdf-lib can only embed PNG and JPEG). Pixels are kept; the file may be larger.`,
    );
  const rotated = items.filter((i) => i.oriented).length;
  if (rotated)
    msgs.push(
      `${plural(rotated, 'rotated JPEG')} will be re-encoded so ${rotated === 1 ? 'it shows' : 'they show'} upright (PDF viewers ignore EXIF rotation).`,
    );
  if (
    prefs.pageSize !== 'auto' &&
    prefs.fit === 'stretch' &&
    items.some((i) => Math.abs(i.w / i.h - pageAspect(i)) > 0.02)
  )
    msgs.push(
      'Stretch distorts images whose shape differs from the page. Use Contain to keep proportions.',
    );
  els.warn.replaceChildren(...msgs.map((m) => h('div', { text: m })));
  els.warn.classList.toggle('hidden', !msgs.length);
}
function pageAspect(item) {
  const { w, h: ph } = pageDims(item);
  const { box } = layout(w, ph, item.w, item.h);
  return box.w / box.h;
}

function showError(msg) {
  els.error.textContent = msg;
  els.error.classList.toggle('hidden', !msg);
}
function setStatus(msg) {
  els.status.textContent = msg;
}
function invalidate() {
  if (result) {
    result = null;
    setStatus('');
  }
}
function optionsChanged() {
  savePrefs();
  invalidate();
  renderOptions();
  renderLayout();
}

// ── Files in ───────────────────────────────────────────────────────────────
async function addFiles(raw) {
  const ok = raw.filter((f) => TYPES[f.type]);
  const bad = raw.filter((f) => !TYPES[f.type]);
  const msgs = [];
  if (bad.length)
    msgs.push(
      `Skipped ${plural(bad.length, 'file')} that ${bad.length === 1 ? "isn't" : "aren't"} PNG, JPEG or WebP${bad.length <= 3 ? ` (${bad.map((f) => f.name).join(', ')})` : ''}.`,
    );
  const added = [];
  for (const file of ok) {
    try {
      const bm = await createImageBitmap(file);
      const item = {
        id: `f${nextId++}`,
        file,
        name: file.name || `pasted-image.${TYPES[file.type] === 'jpeg' ? 'jpg' : TYPES[file.type]}`,
        type: TYPES[file.type],
        size: file.size,
        w: bm.width,
        h: bm.height,
        url: URL.createObjectURL(file),
        oriented: TYPES[file.type] === 'jpeg' && jpegOrientation(await file.arrayBuffer()) > 1,
      };
      bm.close?.();
      added.push(item);
    } catch {
      msgs.push(
        `Couldn't read "${file.name}" — the file may be damaged or not really a ${TYPES[file.type].toUpperCase()}.`,
      );
    }
  }
  showError(msgs.join(' '));
  if (!added.length) return;
  items.push(...added);
  if (!selectedId || items.length === added.length) selectedId = added[0].id;
  invalidate();
  renderLayout();
}

function removeItem(item) {
  URL.revokeObjectURL(item.url);
  items.splice(items.indexOf(item), 1);
  invalidate();
  renderLayout();
}
function move(item, delta) {
  const i = items.indexOf(item);
  const j = i + delta;
  if (j < 0 || j >= items.length) return;
  items.splice(i, 1);
  items.splice(j, 0, item);
  invalidate();
  renderLayout();
}
function clearAll() {
  for (const it of items) URL.revokeObjectURL(it.url);
  items.length = 0;
  result = null;
  selectedId = null;
  els.outName.value = '';
  showError('');
  setStatus('');
  renderLayout();
  els.fileInput.focus();
}

async function makeSamples() {
  const draw = async (name, w, h, hue, alpha) => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const g = c.getContext('2d');
    const grad = g.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, `hsl(${hue} 80% 62%)`);
    grad.addColorStop(1, `hsl(${(hue + 60) % 360} 70% 40%)`);
    g.fillStyle = grad;
    if (alpha) {
      g.beginPath();
      g.roundRect(w * 0.06, h * 0.06, w * 0.88, h * 0.88, Math.min(w, h) * 0.12);
      g.fill();
    } else g.fillRect(0, 0, w, h);
    g.fillStyle = 'rgba(255,255,255,0.85)';
    g.beginPath();
    g.arc(w * 0.7, h * 0.35, Math.min(w, h) * 0.16, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = `hsl(${(hue + 200) % 360} 45% 22%)`;
    g.beginPath();
    g.moveTo(alpha ? w * 0.06 : 0, h * 0.8);
    for (let i = 0, x = 0; i <= 24; i++, x = (i * w) / 24)
      g.lineTo(x, h * 0.72 - Math.sin(x / (w / 7)) * h * 0.07);
    g.lineTo(alpha ? w * 0.94 : w, h * 0.8);
    g.lineTo(alpha ? w * 0.94 : w, alpha ? h * 0.94 : h);
    g.lineTo(alpha ? w * 0.06 : 0, alpha ? h * 0.94 : h);
    g.fill();
    g.fillStyle = '#fff';
    g.font = `600 ${Math.round(h * 0.07)}px sans-serif`;
    g.fillText(name, w * 0.08, h * 0.17);
    const type = alpha ? 'image/png' : 'image/jpeg';
    const blob = await new Promise((r) => c.toBlob(r, type, 0.9));
    return new File([blob], `${name.toLowerCase().replace(/\s+/g, '-')}.${alpha ? 'png' : 'jpg'}`, {
      type,
    });
  };
  return Promise.all([
    draw('Sample landscape', 1600, 1000, 20, false),
    draw('Sample portrait', 900, 1400, 200, false),
    draw('Sample logo', 1000, 1000, 280, true),
  ]);
}

// ── Build ──────────────────────────────────────────────────────────────────
const tick = () => new Promise((r) => setTimeout(r, 0));

async function embed(doc, item) {
  const buf = await item.file.arrayBuffer();
  if (item.type === 'png') return doc.embedPng(buf);
  if (item.type === 'jpeg' && !item.oriented) return doc.embedJpg(buf);
  // WebP (no decoder in pdf-lib) and EXIF-rotated JPEGs: redraw upright.
  const bm = await createImageBitmap(item.file, { imageOrientation: 'from-image' });
  const c = new OffscreenCanvas(bm.width, bm.height);
  c.getContext('2d').drawImage(bm, 0, 0);
  bm.close?.();
  if (item.type === 'jpeg')
    return doc.embedJpg(
      await (await c.convertToBlob({ type: 'image/jpeg', quality: 0.92 })).arrayBuffer(),
    );
  return doc.embedPng(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer());
}

async function build() {
  if (busy || !items.length) return;
  if (prefs.pageSize === 'custom' && !(prefs.customW > 0 && prefs.customH > 0)) {
    showError('Enter a custom page width and height greater than 0.');
    els.customW.focus();
    return;
  }
  showError('');
  busy = true;
  result = null;
  renderActions();
  try {
    const doc = await PDFDocument.create();
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      setStatus(`Adding page ${i + 1} of ${items.length} — ${item.name}…`);
      await tick();
      let img;
      try {
        img = await embed(doc, item);
      } catch (err) {
        throw new Error(`Couldn't embed "${item.name}": ${err.message || err}`);
      }
      const { w: pw, h: ph } = pageDims(item);
      const { box, rect } = layout(pw, ph, img.width, img.height);
      const page = doc.addPage([pw, ph]);
      if (prefs.background === 'white')
        page.drawRectangle({ x: 0, y: 0, width: pw, height: ph, color: rgb(1, 1, 1) });
      // Clip to the margin box so Cover crops at the margins, not the page edge.
      page.pushOperators(
        pushGraphicsState(),
        rectangle(box.x, box.y, box.w, box.h),
        clip(),
        endPath(),
      );
      page.drawImage(img, { x: rect.x, y: rect.y, width: rect.w, height: rect.h });
      page.pushOperators(popGraphicsState());
    }
    setStatus('Saving…');
    await tick();
    const bytes = await doc.save();
    result = { blob: new Blob([bytes], { type: 'application/pdf' }), name: outputName() };
    saveBlob(result.blob, result.name);
    setStatus(
      `Created ${plural(items.length, 'page')} · ${formatBytes(bytes.length)} — saved as ${result.name}`,
    );
  } catch (err) {
    showError(err.message || String(err));
    setStatus('');
  } finally {
    busy = false;
    renderActions();
  }
}

function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

// ── 6. Events ──────────────────────────────────────────────────────────────
for (const [attr, key] of [
  ['page', 'pageSize'],
  ['orient', 'orientation'],
  ['fit', 'fit'],
  ['margin', 'margin'],
  ['bg', 'background'],
]) {
  document.querySelectorAll(`.pill[data-${attr}]`).forEach((p) =>
    p.addEventListener('click', () => {
      if (prefs[key] === p.dataset[attr]) return;
      prefs[key] = p.dataset[attr];
      optionsChanged();
    }),
  );
}
for (const [el, key] of [
  [els.customW, 'customW'],
  [els.customH, 'customH'],
  [els.customMargin, 'customMarginMm'],
]) {
  el.addEventListener('input', () => {
    const v = parseFloat(el.value);
    if (!(v >= 0)) return;
    prefs[key] = v;
    optionsChanged();
  });
  el.addEventListener('change', () => renderOptions());
}
els.customUnit.addEventListener('change', () => {
  prefs.customUnit = els.customUnit.value;
  optionsChanged();
});
els.outName.addEventListener('input', () => {
  if (result) result.name = outputName();
});
els.resetBtn.addEventListener('click', () => {
  Object.assign(prefs, DEFAULTS);
  optionsChanged();
  els.runBtn.focus();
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
    await addFiles(await makeSamples());
  } finally {
    els.sampleBtn.disabled = false;
    els.sampleBtn.innerHTML = orig;
  }
});
window.addEventListener('paste', (e) => {
  const files = [...(e.clipboardData?.items || [])]
    .filter((i) => i.kind === 'file' && TYPES[i.type])
    .map((i) => i.getAsFile())
    .filter(Boolean);
  if (files.length) {
    e.preventDefault();
    addFiles(files);
  }
});

els.queue.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-action]');
  if (!btn || busy) return;
  const item = items.find((i) => i.id === btn.closest('li').dataset.id);
  if (!item) return;
  const act = btn.dataset.action;
  if (act === 'select') {
    selectedId = item.id;
    renderLayout();
  } else if (act === 'remove') {
    const li = btn.closest('li');
    const next = li.nextElementSibling?.dataset.id || li.previousElementSibling?.dataset.id;
    removeItem(item);
    const target = next
      ? els.queue.querySelector(`li[data-id="${next}"] [data-action="remove"]`)
      : null;
    (target || els.fileInput).focus();
  } else if (act === 'up') move(item, -1);
  else if (act === 'down') move(item, 1);
});
function step(delta) {
  const i = items.findIndex((x) => x.id === selectedId) + delta;
  if (items[i]) {
    selectedId = items[i].id;
    renderLayout();
  }
}
els.prevBtn.addEventListener('click', () => step(-1));
els.nextBtn.addEventListener('click', () => step(1));

// Reorder by dragging cards; file drags fall through to the page handler.
const isFileDrag = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
els.queue.addEventListener('dragstart', (e) => {
  const li = e.target.closest?.('li[draggable]');
  if (!li) return;
  dragId = li.dataset.id;
  li.classList.add('is-dragging');
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', li.dataset.id);
});
els.queue.addEventListener('dragend', () => {
  dragId = null;
  els.queue
    .querySelectorAll('.is-dragging, .is-drop-target')
    .forEach((el) => el.classList.remove('is-dragging', 'is-drop-target'));
});
els.queue.addEventListener('dragover', (e) => {
  if (!dragId || isFileDrag(e)) return;
  const li = e.target.closest('li');
  if (!li) return;
  e.preventDefault();
  els.queue
    .querySelectorAll('.is-drop-target')
    .forEach((el) => el !== li && el.classList.remove('is-drop-target'));
  if (li.dataset.id !== dragId) li.classList.add('is-drop-target');
});
els.queue.addEventListener('drop', (e) => {
  if (!dragId || isFileDrag(e)) return;
  e.preventDefault();
  e.stopPropagation();
  const from = items.findIndex((i) => i.id === dragId);
  const to = items.findIndex((i) => i.id === e.target.closest('li')?.dataset.id);
  dragId = null;
  if (from < 0 || to < 0 || from === to) return renderLayout();
  const [moved] = items.splice(from, 1);
  items.splice(to, 0, moved);
  invalidate();
  renderLayout();
});

let dragDepth = 0;
window.addEventListener('dragenter', (e) => {
  if (!isFileDrag(e)) return;
  dragDepth++;
  els.drop.classList.add('dragover');
});
window.addEventListener('dragleave', (e) => {
  if (!isFileDrag(e)) return;
  if (--dragDepth <= 0) {
    dragDepth = 0;
    els.drop.classList.remove('dragover');
  }
});
window.addEventListener('dragover', (e) => {
  if (isFileDrag(e)) e.preventDefault();
});
window.addEventListener('drop', (e) => {
  if (!isFileDrag(e)) return;
  e.preventDefault();
  dragDepth = 0;
  els.drop.classList.remove('dragover');
  addFiles([...e.dataTransfer.files]);
});

els.runBtn.addEventListener('click', build);
els.downloadBtn.addEventListener('click', () => {
  if (result) saveBlob(result.blob, result.name);
});
els.clearBtn.addEventListener('click', clearAll);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && items.length && !busy) {
    e.preventDefault();
    build();
  }
});
let resizeTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(renderPreview, 120);
});

// ── 7. Init ────────────────────────────────────────────────────────────────
renderOptions();
renderLayout();
