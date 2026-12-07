import {
  PDFArray,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFStream,
  StandardFonts,
  rgb,
} from 'pdf-lib';

// image-utils.js is a classic script: formatBytes, formatPct and buildStoreZip
// are globals (see COMMON_BUGS).
const { formatBytes, formatPct, buildStoreZip } = window;
const $ = (id) => document.getElementById(id);

// ── 1. Constants & defaults ────────────────────────────────────────────────
const SLUG = 'pdf-compressor';
const PREFS_KEY = `${SLUG}:prefs`;
const MAX_FILES = 25;
const PRESETS = {
  lossless: { q: 0.92, hint: 'Lossless, q=0.92: no visible change, smallest savings.' },
  visual: {
    q: 0.85,
    hint: 'Visually identical, q=0.85: looks the same at normal zoom. A good default.',
  },
  smaller: { q: 0.7, hint: 'Smaller, q=0.70: slight softening on close inspection.' },
  smallest: { q: 0.5, hint: 'Smallest, q=0.50: visible artefacts; fine for drafts and email.' },
};
const DEFAULTS = {
  preset: 'visual',
  downscale: false,
  downscalePx: 2000,
  stripMeta: true,
  filenamePattern: 'overwrite',
};

// ── 2. State ───────────────────────────────────────────────────────────────
const prefs = { ...DEFAULTS, ...loadPrefs() };
if (!PRESETS[prefs.preset]) prefs.preset = DEFAULTS.preset;
if (!['overwrite', 'suffix'].includes(prefs.filenamePattern))
  prefs.filenamePattern = DEFAULTS.filenamePattern;
/** @type {Array<any>} */
const items = [];
const queue = new Set();
let nextId = 1;
let current = null;
let jobTotal = 0;
let jobDone = 0;
let split = 50;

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
  error: $('error'),
  warn: $('warn'),
  workspace: $('workspace'),
  presetHint: $('preset-hint'),
  downscale: $('toggle-downscale'),
  downscaleFields: $('downscale-fields'),
  downscalePx: $('downscale-px'),
  stripMeta: $('toggle-strip-meta'),
  pattern: $('filename-pattern'),
  resetRow: $('reset-row'),
  resetBtn: $('reset-btn'),
  single: $('single'),
  singleName: $('single-name'),
  singleBadge: $('single-badge'),
  stage: $('stage'),
  singleError: $('single-error'),
  singleStats: $('single-stats'),
  singleDetail: $('single-detail'),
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

// ── 4. Pure logic ──────────────────────────────────────────────────────────
function outputName(item) {
  const stem = item.name.replace(/\.pdf$/i, '');
  return prefs.filenamePattern === 'suffix' ? `${stem}-compressed.pdf` : `${stem}.pdf`;
}
function plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}
function deltaClass(after, before) {
  if (!before) return 'delta-neutral';
  const p = (after - before) / before;
  return p <= -0.02 ? 'delta-good' : p >= 0.02 ? 'delta-bad' : 'delta-neutral';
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
function sameDefaults() {
  return Object.keys(DEFAULTS).every((k) => prefs[k] === DEFAULTS[k]);
}

// pdf-lib stores /Filter as a name or an array; the last one is applied first
// when decoding, so a stream "ends" in DCTDecode when its bytes are a JPEG.
function lastFilterName(entry) {
  if (entry instanceof PDFName) return entry.decodeText();
  if (entry instanceof PDFArray) {
    const arr = entry.asArray();
    if (arr.length === 1 && arr[0] instanceof PDFName) return arr[0].decodeText();
  }
  return null;
}
// What to write as /ColorSpace after re-encoding to an RGB JPEG, or null to
// leave the image alone. A browser decodes any JPEG to RGB, so 1-channel
// (gray) sources must be relabelled RGB or the new 3-channel stream would be
// read with the wrong component count.
function colorSpaceFor(ctx, entry) {
  const cs = ctx.lookup(entry);
  if (cs instanceof PDFName) {
    const n = cs.decodeText();
    if (n === 'DeviceRGB' || n === 'CalRGB') return 'keep';
    if (n === 'DeviceGray' || n === 'CalGray') return 'rgb';
    return null;
  }
  if (cs instanceof PDFArray) {
    const [kind, arg] = cs.asArray();
    const name = kind instanceof PDFName ? kind.decodeText() : '';
    if (name === 'CalRGB') return 'keep';
    if (name === 'CalGray') return 'rgb';
    if (name === 'ICCBased') {
      const stream = ctx.lookup(arg);
      const n = stream instanceof PDFStream ? ctx.lookup(stream.dict.get(PDFName.of('N'))) : null;
      const comps = n instanceof PDFNumber ? n.asNumber() : 0;
      if (comps === 3) return 'keep';
      if (comps === 1) return 'rgb';
    }
  }
  return null; // CMYK, DeviceN, Indexed, Lab, Separation… skip
}

async function reencodeJpeg(srcBlob, quality, maxLong) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(srcBlob);
  } catch {
    return null;
  }
  if (!bitmap.width || !bitmap.height) {
    bitmap.close?.();
    return null;
  }
  let w = bitmap.width;
  let h = bitmap.height;
  if (maxLong > 0 && Math.max(w, h) > maxLong) {
    const s = maxLong / Math.max(w, h);
    w = Math.max(1, Math.round(w * s));
    h = Math.max(1, Math.round(h * s));
  }
  const canvas = new OffscreenCanvas(w, h);
  const g = canvas.getContext('2d');
  g.fillStyle = '#fff'; // JPEG has no alpha
  g.fillRect(0, 0, w, h);
  g.drawImage(bitmap, 0, 0, w, h);
  const srcW = bitmap.width;
  const srcH = bitmap.height;
  bitmap.close?.();
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
  return { blob, w, h, srcW, srcH };
}

async function compressPdf(item, isCancelled, onProgress) {
  const sourceBytes = new Uint8Array(await item.file.arrayBuffer());
  const doc = await PDFDocument.load(sourceBytes, {
    ignoreEncryption: true,
    updateMetadata: false,
  });
  if (doc.isEncrypted)
    throw new Error(
      'This PDF is password-protected or encrypted, so its images can’t be read. Remove the protection first.',
    );
  const ctx = doc.context;
  const quality = PRESETS[prefs.preset].q;
  const maxLong = prefs.downscale ? Math.max(200, prefs.downscalePx | 0) : 0;
  let replaced = 0;
  let skipped = 0;
  let downscaled = 0;
  let biggest = null; // largest replaced image, for the before/after preview

  const candidates = [];
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    const subtype = obj.dict.get(PDFName.of('Subtype'));
    if (!(subtype instanceof PDFName) || subtype.decodeText() !== 'Image') continue;
    candidates.push([ref, obj]);
  }
  let n = 0;
  for (const [ref, obj] of candidates) {
    if (isCancelled()) throw new Error('cancelled');
    onProgress(++n, candidates.length);
    const dict = obj.dict;
    const cs = colorSpaceFor(ctx, dict.get(PDFName.of('ColorSpace')));
    if (
      lastFilterName(dict.get(PDFName.of('Filter'))) !== 'DCTDecode' ||
      !cs ||
      dict.get(PDFName.of('ImageMask')) ||
      dict.get(PDFName.of('SMaskInData')) ||
      dict.get(PDFName.of('Decode'))
    ) {
      skipped++;
      continue;
    }
    const srcBytes = obj.contents;
    const res = await reencodeJpeg(new Blob([srcBytes], { type: 'image/jpeg' }), quality, maxLong);
    if (!res) {
      skipped++;
      continue;
    }
    const newBytes = new Uint8Array(await res.blob.arrayBuffer());
    if (newBytes.length >= srcBytes.length) {
      skipped++; // already as small as this quality gets — keep the original
      continue;
    }
    dict.set(PDFName.of('Filter'), PDFName.of('DCTDecode'));
    dict.delete(PDFName.of('DecodeParms'));
    dict.set(PDFName.of('Width'), PDFNumber.of(res.w));
    dict.set(PDFName.of('Height'), PDFNumber.of(res.h));
    dict.set(PDFName.of('BitsPerComponent'), PDFNumber.of(8));
    if (cs === 'rgb') dict.set(PDFName.of('ColorSpace'), PDFName.of('DeviceRGB'));
    ctx.assign(ref, PDFRawStream.of(dict, newBytes));
    replaced++;
    if (res.w !== res.srcW) downscaled++;
    if (!biggest || res.srcW * res.srcH > biggest.w * biggest.h) {
      biggest = {
        before: new Blob([srcBytes], { type: 'image/jpeg' }),
        after: res.blob,
        w: res.srcW,
        h: res.srcH,
      };
    }
  }

  if (prefs.stripMeta) {
    doc.setTitle('');
    doc.setAuthor('');
    doc.setSubject('');
    doc.setKeywords([]);
    doc.setCreator('');
    doc.setProducer('');
  }
  const out = await doc.save({ useObjectStreams: true, addDefaultPage: false });
  return {
    blob: new Blob([out], { type: 'application/pdf' }),
    stats: {
      before: sourceBytes.length,
      after: out.length,
      replaced,
      skipped,
      downscaled,
      images: candidates.length,
      pages: doc.getPageCount(),
    },
    biggest,
  };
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
  working: ['badge-working', 'Compressing…'],
  done: ['badge-done', 'Done'],
  unchanged: ['badge-warn', 'Unchanged'],
  error: ['badge-error', 'Failed'],
  skipped: ['badge-queued', 'Skipped'],
};
function badgeFor(item) {
  const [cls, text] = BADGE[item.status] || BADGE.queued;
  if (item.status === 'working' && item.progress) return [cls, `Image ${item.progress}…`];
  return [cls, text];
}
function hasOutput(item) {
  return item.status === 'done' && item.blob;
}
function diffView(item, pos) {
  return h(
    'div',
    {
      class: 'diff-wrap ratio-box',
      style: `--ratio:${item.preview.w / item.preview.h};--split:${pos}%`,
    },
    h('img', {
      class: 'after',
      src: item.preview.afterUrl,
      alt: `${item.name}: largest image after`,
    }),
    h('img', {
      class: 'before',
      src: item.preview.beforeUrl,
      alt: `${item.name}: largest image before`,
    }),
    h('div', { class: 'diff-handle' }),
    h('span', { class: 'diff-tag before', text: 'before' }),
    h('span', { class: 'diff-tag after', text: 'after' }),
    h('input', {
      type: 'range',
      class: 'diff-slider',
      min: '0',
      max: '100',
      value: String(pos),
      'aria-label': 'Drag to compare the image before and after',
    }),
  );
}
function sizeLine(item) {
  const src = h(
    'span',
    {},
    h('span', { class: 'stats-key', text: 'In' }),
    h('b', { text: formatBytes(item.size) }),
  );
  if (!item.stats) return [src];
  const { before, after } = item.stats;
  if (item.status !== 'done') return [src, ` · ${plural(item.stats.pages, 'page')}`];
  return [
    src,
    h('span', { 'aria-hidden': 'true', text: '→' }),
    h(
      'span',
      {},
      h('span', { class: 'stats-key', text: 'Out' }),
      h('b', { text: formatBytes(after) }),
    ),
    h('span', { class: deltaClass(after, before), text: formatPct(after, before) }),
    ` · ${plural(item.stats.pages, 'page')}`,
  ];
}
function detailText(item) {
  const s = item.stats;
  if (!s) return '';
  if (!s.images) return 'No images in this PDF — only metadata and structure could change.';
  const parts = [`${s.replaced} of ${plural(s.images, 'image')} re-encoded`];
  if (s.downscaled) parts.push(`${s.downscaled} downscaled`);
  if (s.skipped) parts.push(`${s.skipped} kept as-is (not JPEG, CMYK, masks, or already small)`);
  return `${parts.join(' · ')}.`;
}

// ── 5. Render ──────────────────────────────────────────────────────────────
function renderOptions() {
  document.querySelectorAll('.pill[data-preset]').forEach((p) => {
    const on = p.dataset.preset === prefs.preset;
    p.classList.toggle('on', on);
    p.setAttribute('aria-pressed', String(on));
  });
  els.presetHint.textContent = PRESETS[prefs.preset].hint;
  els.downscale.checked = prefs.downscale;
  els.downscaleFields.classList.toggle('hidden', !prefs.downscale);
  if (document.activeElement !== els.downscalePx) els.downscalePx.value = String(prefs.downscalePx);
  els.stripMeta.checked = prefs.stripMeta;
  els.pattern.value = prefs.filenamePattern;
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
  els.single.classList.toggle('hidden', n !== 1);
  els.batch.classList.toggle('hidden', n < 2);
  if (n === 1) {
    els.queue.replaceChildren();
    renderSingle();
  } else if (n > 1) {
    for (const it of items) renderCard(it);
    renderSummary();
  }
  renderActions();
  renderWarnings();
}

function renderItem(item) {
  if (!items.includes(item)) return;
  if (items.length === 1) renderSingle();
  else {
    renderCard(item);
    renderSummary();
  }
  renderActions();
  renderWarnings();
}

function renderSingle() {
  const item = items[0];
  els.singleName.textContent = item.name;
  els.singleName.title = item.name;
  const [cls, text] = badgeFor(item);
  els.singleBadge.className = `badge ${cls}`;
  els.singleBadge.textContent = text;
  if (item.preview) {
    els.stage.replaceChildren(diffView(item, split));
  } else {
    const msg =
      item.status === 'working' || item.status === 'queued'
        ? ['Compressing…', 'The biggest re-encoded image shows here so you can check the quality.']
        : item.status === 'error'
          ? ['Nothing to preview', 'This file could not be compressed.']
          : [
              'No image was re-encoded',
              'This PDF has no JPEG images that got smaller at this quality. Try a lower quality or downscaling.',
            ];
    els.stage.replaceChildren(
      h(
        'div',
        { class: 'empty-state' },
        h('span', { class: 'empty-state-icon' }, icon('#lu-image')),
        h('span', { class: 'empty-state-title', text: msg[0] }),
        h('span', { class: 'empty-state-hint', text: msg[1] }),
      ),
    );
  }
  els.singleError.textContent = item.error || '';
  els.singleError.classList.toggle('hidden', !item.error);
  els.singleStats.replaceChildren(...sizeLine(item));
  els.singleDetail.textContent = detailText(item);
}

function renderCard(item) {
  const card = document.getElementById(`card-${item.id}`);
  const focused = card?.contains(document.activeElement)
    ? document.activeElement.dataset.action
    : null;
  const [cls, text] = badgeFor(item);
  const next = h(
    'li',
    { id: `card-${item.id}`, class: 'file-card file-row', 'data-id': item.id },
    h(
      'div',
      { class: 'thumb-box' },
      item.preview
        ? h('img', { src: item.preview.afterUrl, alt: '', loading: 'lazy' })
        : h('span', { class: 'thumb-icon' }, icon('#lu-file-text')),
    ),
    h(
      'div',
      { class: 'file-row-main' },
      h(
        'div',
        { class: 'file-row-line' },
        h('span', { class: 'file-name', title: item.name, text: item.name }),
        h('span', { class: `badge ${cls}`, text }),
      ),
      h('div', { class: 'file-row-line stats' }, ...sizeLine(item)),
      item.stats ? h('div', { class: 'pdfc-detail', text: detailText(item) }) : null,
      item.error ? h('div', { class: 'inline-error', role: 'alert', text: item.error }) : null,
    ),
    h(
      'div',
      { class: 'file-row-actions' },
      item.preview
        ? h(
            'button',
            {
              type: 'button',
              class: 'btn-icon ghost',
              'data-action': 'compare',
              'aria-pressed': String(!!item.compare),
              'aria-label': `Compare the largest image in ${item.name} before and after`,
              title: 'Compare',
            },
            icon('#lu-git-compare'),
          )
        : null,
      hasOutput(item)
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
          'data-action': 'rerun',
          'aria-label': `Compress ${item.name} again`,
          title: 'Compress again',
        },
        icon('#lu-refresh-cw'),
      ),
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
  if (item.compare && item.preview)
    next.append(h('div', { class: 'file-row-compare' }, diffView(item, item.split ?? 50)));
  if (card) card.replaceWith(next);
  else {
    const after = items
      .slice(items.indexOf(item) + 1)
      .map((i) => document.getElementById(`card-${i.id}`))
      .find(Boolean);
    els.queue.insertBefore(next, after || null);
  }
  if (focused) next.querySelector(`[data-action="${focused}"]`)?.focus();
}

function renderSummary() {
  const n = items.length;
  const finished = items.filter(
    (i) => i.stats && (i.status === 'done' || i.status === 'unchanged'),
  );
  const before = finished.reduce((a, i) => a + i.size, 0);
  const after = finished.reduce((a, i) => a + (hasOutput(i) ? i.stats.after : i.size), 0);
  const failed = items.filter((i) => i.status === 'error').length;
  const total = items.reduce((a, i) => a + i.size, 0);
  els.summary.replaceChildren(
    finished.length
      ? `${formatBytes(before)} → ${formatBytes(after)} `
      : `${plural(n, 'file')} · ${formatBytes(total)}`,
    finished.length
      ? h('span', { class: deltaClass(after, before), text: `(${formatPct(after, before)})` })
      : '',
    ` · ${finished.length}/${n} done${failed ? ` · ${failed} failed` : ''}`,
  );
}

function renderActions() {
  const n = items.length;
  const busy = !!current || queue.size > 0;
  const ready = items.filter(hasOutput).length;
  els.runBtn.disabled = busy;
  els.runBtn.querySelector('span').textContent = busy
    ? 'Working…'
    : n > 1
      ? 'Compress all'
      : 'Compress';
  els.cancelBtn.classList.toggle('hidden', !(busy && jobTotal > 1));
  els.downloadBtn.classList.toggle('hidden', !(n === 1 && hasOutput(items[0])));
  if (n === 1 && hasOutput(items[0])) els.downloadBtn.title = `Download ${outputName(items[0])}`;
  els.zipBtn.classList.toggle('hidden', !(n > 1 && ready > 0) || busy);
  if (els.status.dataset.sticky === '1') return;
  els.status.textContent = busy
    ? jobTotal > 1
      ? `Compressing ${Math.min(jobDone + 1, jobTotal)} of ${jobTotal}…`
      : 'Compressing…'
    : '';
}

function renderWarnings() {
  const msgs = [];
  const unchanged = items.filter((i) => i.status === 'unchanged').length;
  if (unchanged)
    msgs.push(
      `${unchanged === 1 && items.length === 1 ? 'This PDF' : plural(unchanged, 'PDF')} didn't get smaller, so there's nothing to download for ${unchanged === 1 ? 'it' : 'them'}. Only JPEG images can be re-encoded here; try a lower quality or Downscale.`,
    );
  if (prefs.downscale && items.some((i) => i.stats?.downscaled))
    msgs.push(
      `Downscaling lowers image resolution for good; zoomed-in or printed pages will look softer.`,
    );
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

// ── Processing queue ───────────────────────────────────────────────────────
function enqueue(list) {
  for (const it of list) {
    if (!items.includes(it) || queue.has(it)) continue;
    queue.add(it);
    jobTotal++;
    if (it !== current) {
      it.status = 'queued';
      renderItem(it);
    }
  }
  pump();
}

let pumping = false;
async function pump() {
  if (pumping) return;
  pumping = true;
  renderActions();
  while (queue.size) {
    const it = queue.values().next().value;
    queue.delete(it);
    current = it;
    await compressOne(it);
    current = null;
    jobDone++;
  }
  pumping = false;
  jobTotal = jobDone = 0;
  renderActions();
}

let cancelled = false;
function cancelRun() {
  if (!current && !queue.size) return;
  cancelled = true;
  for (const it of queue) {
    it.status = 'skipped';
    renderItem(it);
  }
  const skipped = queue.size + (current ? 1 : 0);
  queue.clear();
  setStatus(`Cancelled — ${plural(skipped, 'file')} skipped.`);
  renderActions();
}

async function compressOne(item) {
  if (!items.includes(item)) return;
  cancelled = false;
  item.status = 'working';
  item.progress = '';
  item.error = null;
  renderItem(item);
  try {
    const res = await compressPdf(
      item,
      () => cancelled || !items.includes(item),
      (i, total) => {
        item.progress = `${i}/${total}`;
        renderItem(item);
      },
    );
    if (!items.includes(item)) return;
    revoke(item);
    item.stats = res.stats;
    // Unchanged = no image re-encoded and the file didn't really shrink.
    if (res.stats.after >= res.stats.before * 0.999) {
      item.status = 'unchanged';
      item.blob = null;
    } else {
      item.status = 'done';
      item.blob = res.blob;
    }
    if (res.biggest)
      item.preview = {
        ...res.biggest,
        beforeUrl: URL.createObjectURL(res.biggest.before),
        afterUrl: URL.createObjectURL(res.biggest.after),
      };
  } catch (err) {
    if (!items.includes(item)) return;
    if (err.message === 'cancelled') {
      item.status = 'skipped';
    } else {
      item.status = 'error';
      item.error = /password|encrypt/i.test(err.message)
        ? err.message
        : `Couldn't compress this PDF — it may be damaged (${err.message || err}).`;
    }
  }
  item.progress = '';
  renderItem(item);
}

function revoke(item) {
  if (item.preview) {
    URL.revokeObjectURL(item.preview.beforeUrl);
    URL.revokeObjectURL(item.preview.afterUrl);
  }
  item.preview = null;
  item.blob = null;
  item.stats = null;
}

let optTimer = null;
function optionsChanged({ rerun = true } = {}) {
  savePrefs();
  renderOptions();
  if (!rerun) {
    renderLayout();
    return;
  }
  clearTimeout(optTimer);
  optTimer = setTimeout(() => enqueue(items), 250);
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
    progress: '',
    error: null,
    blob: null,
    stats: null,
    preview: null,
    compare: false,
    split: 50,
  }));
  if (items.length === 1) items[0].split = split;
  items.push(...added);
  renderLayout();
  enqueue(added);
}

function removeItem(item) {
  queue.delete(item);
  revoke(item);
  items.splice(items.indexOf(item), 1);
  document.getElementById(`card-${item.id}`)?.remove();
  if (items.length === 1) split = items[0].split ?? 50;
  renderLayout();
}

function clearAll() {
  cancelled = true;
  queue.clear();
  for (const it of items) revoke(it);
  items.length = 0;
  els.queue.replaceChildren();
  els.stage.replaceChildren();
  showError('');
  setStatus('');
  renderLayout();
  els.fileInput.focus();
}

async function makeSample() {
  // Two pages, each with a high-quality camera-sized JPEG: the kind of PDF
  // that shrinks a lot.
  const photo = async (hue) => {
    const c = document.createElement('canvas');
    c.width = 2400;
    c.height = 1600;
    const g = c.getContext('2d');
    const sky = g.createLinearGradient(0, 0, 0, 1600);
    sky.addColorStop(0, `hsl(${hue} 70% 65%)`);
    sky.addColorStop(1, `hsl(${(hue + 50) % 360} 60% 35%)`);
    g.fillStyle = sky;
    g.fillRect(0, 0, 2400, 1600);
    for (let i = 0; i < 26000; i++) {
      g.fillStyle = `hsla(${(hue + (i % 90)) % 360} 60% ${30 + (i % 40)}% / 0.35)`;
      g.fillRect((i * 7919) % 2400, (i * 104729) % 1600, 3 + (i % 5), 3 + (i % 4));
    }
    g.fillStyle = `hsl(${(hue + 180) % 360} 40% 20%)`;
    g.beginPath();
    g.moveTo(0, 1250);
    for (let x = 0; x <= 2400; x += 60) g.lineTo(x, 1150 - Math.sin(x / 210) * 120 - (x % 180) / 4);
    g.lineTo(2400, 1600);
    g.lineTo(0, 1600);
    g.fill();
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.97));
    return new Uint8Array(await blob.arrayBuffer());
  };
  const doc = await PDFDocument.create();
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc.setTitle('Sample brochure');
  doc.setAuthor('HTML Tools sample');
  for (const [i, hue] of [200, 25].entries()) {
    const img = await doc.embedJpg(await photo(hue));
    const page = doc.addPage([595, 842]);
    page.drawText(`Sample brochure — page ${i + 1}`, {
      x: 48,
      y: 780,
      size: 24,
      font: bold,
      color: rgb(0.1, 0.1, 0.15),
    });
    page.drawText(
      'The photo below is a high-quality JPEG; the text stays selectable after compressing.',
      { x: 48, y: 755, size: 10, font, color: rgb(0.3, 0.3, 0.35) },
    );
    page.drawImage(img, { x: 48, y: 380, width: 499, height: 333 });
  }
  return new File([await doc.save()], 'sample-brochure.pdf', { type: 'application/pdf' });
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
  const ready = items.filter(hasOutput);
  if (!ready.length) return;
  const orig = els.zipBtn.innerHTML;
  els.zipBtn.disabled = true;
  els.zipBtn.textContent = 'Zipping…';
  try {
    const taken = new Set();
    const zip = await buildStoreZip(
      ready.map((i) => ({ name: uniqueName(outputName(i), taken), blob: i.blob })),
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
document.querySelectorAll('.pill[data-preset]').forEach((p) =>
  p.addEventListener('click', () => {
    if (prefs.preset === p.dataset.preset) return;
    prefs.preset = p.dataset.preset;
    optionsChanged();
  }),
);
els.downscale.addEventListener('change', () => {
  prefs.downscale = els.downscale.checked;
  optionsChanged();
});
els.downscalePx.addEventListener('change', () => {
  prefs.downscalePx = Math.min(
    20000,
    Math.max(200, parseInt(els.downscalePx.value, 10) || DEFAULTS.downscalePx),
  );
  els.downscalePx.value = String(prefs.downscalePx);
  optionsChanged();
});
els.stripMeta.addEventListener('change', () => {
  prefs.stripMeta = els.stripMeta.checked;
  optionsChanged();
});
els.pattern.addEventListener('change', () => {
  prefs.filenamePattern = els.pattern.value;
  optionsChanged({ rerun: false });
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
  addFiles([...e.dataTransfer.files]);
});

els.runBtn.addEventListener('click', () => enqueue(items));
els.cancelBtn.addEventListener('click', cancelRun);
els.clearBtn.addEventListener('click', clearAll);
els.downloadBtn.addEventListener('click', () => {
  const it = items[0];
  if (hasOutput(it)) saveBlob(it.blob, outputName(it));
});
els.zipBtn.addEventListener('click', downloadZip);

els.stage.addEventListener('input', (e) => {
  if (!e.target.classList.contains('diff-slider')) return;
  split = Number(e.target.value);
  e.target.closest('.diff-wrap').style.setProperty('--split', `${split}%`);
});
els.queue.addEventListener('input', (e) => {
  if (!e.target.classList.contains('diff-slider')) return;
  const item = items.find((i) => i.id === e.target.closest('li').dataset.id);
  if (item) item.split = Number(e.target.value);
  e.target.closest('.diff-wrap').style.setProperty('--split', `${e.target.value}%`);
});
els.queue.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-action]');
  if (!btn) return;
  const item = items.find((i) => i.id === btn.closest('li').dataset.id);
  if (!item) return;
  const act = btn.dataset.action;
  if (act === 'remove') {
    const li = btn.closest('li');
    const nextFocus = li.nextElementSibling || li.previousElementSibling;
    removeItem(item);
    const target = nextFocus?.isConnected
      ? nextFocus.querySelector('[data-action="remove"]')
      : null;
    (target || els.runBtn).focus();
  } else if (act === 'download') saveBlob(item.blob, outputName(item));
  else if (act === 'rerun') enqueue([item]);
  else if (act === 'compare') {
    item.compare = !item.compare;
    renderCard(item);
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && items.length && !els.runBtn.disabled) {
    e.preventDefault();
    enqueue(items);
  } else if (e.key === 'Escape' && (queue.size || current) && jobTotal > 1) {
    cancelRun();
  }
});

// ── 7. Init ────────────────────────────────────────────────────────────────
renderOptions();
renderLayout();
