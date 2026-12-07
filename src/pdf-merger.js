import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNull,
  PDFNumber,
  PDFString,
  StandardFonts,
  rgb,
} from 'pdf-lib';

// image-utils.js is a classic script: formatBytes is a global (see COMMON_BUGS).
const { formatBytes } = window;
const $ = (id) => document.getElementById(id);

// ── 1. Constants & defaults ────────────────────────────────────────────────
const SLUG = 'pdf-merger';
const PREFS_KEY = `${SLUG}:prefs`;
const DEFAULTS = { bookmarks: true, stripMeta: false };
const A4 = { w: 595, h: 842 };
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];

// ── 2. State ───────────────────────────────────────────────────────────────
const prefs = { ...DEFAULTS, ...loadPrefs() };
/** @type {Array<any>} */
const items = [];
let nextId = 1;
let busy = false;
let result = null; // { blob, name, pages }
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
  outName: $('out-name'),
  bookmarks: $('toggle-bookmarks'),
  stripMeta: $('toggle-strip-meta'),
  resetRow: $('reset-row'),
  resetBtn: $('reset-btn'),
  summary: $('summary'),
  queue: $('queue'),
  orderHint: $('order-hint'),
  runBtn: $('run-btn'),
  downloadBtn: $('download-btn'),
  clearBtn: $('clear-btn'),
  status: $('status'),
};

// ── 4. Pure logic ──────────────────────────────────────────────────────────
// Returns 0-based page indices in the typed order (duplicates dropped), or
// null for "all pages". Throws with a message that names the bad part.
function parsePageRange(str, maxPage) {
  const text = str.trim();
  if (!text) return null;
  const seen = new Set();
  const out = [];
  const add = (n) => {
    if (!seen.has(n)) {
      seen.add(n);
      out.push(n - 1);
    }
  };
  for (const part of text
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)) {
    const single = part.match(/^(\d+)$/);
    const range = part.match(/^(\d*)\s*-\s*(\d*)$/);
    if (single) {
      const n = Number(single[1]);
      if (n < 1 || n > maxPage)
        throw new Error(`Page ${n} doesn't exist (this file has 1–${maxPage}).`);
      add(n);
    } else if (range && (range[1] || range[2])) {
      const from = range[1] ? Number(range[1]) : 1;
      const to = range[2] ? Number(range[2]) : maxPage;
      if (from < 1 || from > maxPage)
        throw new Error(`Page ${from} doesn't exist (this file has 1–${maxPage}).`);
      if (to < from || to > maxPage)
        throw new Error(`"${part}" isn't a valid range for 1–${maxPage}.`);
      for (let i = from; i <= to; i++) add(i);
    } else {
      throw new Error(`Can't read "${part}". Use pages and ranges like 1-3, 7, 9-.`);
    }
  }
  return out;
}

function stem(name) {
  return name.replace(/\.[^.]+$/, '');
}
function outputName() {
  const typed = els.outName.value.trim().replace(/[\\/:*?"<>|]+/g, '-');
  if (typed) return /\.pdf$/i.test(typed) ? typed : `${typed}.pdf`;
  return items.length ? `${stem(items[0].name)}-merged.pdf` : `${SLUG}.pdf`;
}
function plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}
function pagesFor(item) {
  if (item.kind === 'image') return 1;
  if (!item.pageCount) return 0;
  try {
    const idx = parsePageRange(item.pages, item.pageCount);
    return idx ? idx.length : item.pageCount;
  } catch {
    return 0;
  }
}
function sameDefaults() {
  return Object.keys(DEFAULTS).every((k) => prefs[k] === DEFAULTS[k]);
}

// EXIF orientation of a JPEG (1 = upright). pdf-lib embeds JPEG bytes as-is
// and PDF viewers ignore EXIF, so rotated phone photos must be re-drawn.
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
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) el.append(c);
  return el;
}
const BADGE = {
  reading: ['badge-working', 'Reading…'],
  ready: ['badge-done', 'Ready'],
  error: ['badge-error', 'Failed'],
};

// ── 5. Render ──────────────────────────────────────────────────────────────
function renderOptions() {
  els.bookmarks.checked = prefs.bookmarks;
  els.stripMeta.checked = prefs.stripMeta;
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
  const focusedAction = document.activeElement?.closest?.('#queue')
    ? document.activeElement.dataset.action
    : null;
  const focusedId = document.activeElement?.closest?.('li')?.dataset.id;
  els.queue.replaceChildren(...items.map(renderCard));
  if (focusedId) {
    const li = els.queue.querySelector(`li[data-id="${focusedId}"]`);
    const target = li?.querySelector(
      focusedAction ? `[data-action="${focusedAction}"]:not(:disabled)` : 'input',
    );
    (target || li?.querySelector('[data-action="remove"]'))?.focus();
  }
  if (!els.outName.value) els.outName.placeholder = outputName();
  renderSummary();
  renderActions();
}

function renderCard(item, idx) {
  const [cls, text] = BADGE[item.status];
  const meta = [];
  if (item.kind === 'pdf') meta.push(item.pageCount ? plural(item.pageCount, 'page') : '… pages');
  else meta.push(item.imgW ? `${item.imgW}×${item.imgH} → 1 A4 page` : '1 page');
  meta.push(formatBytes(item.size));
  const thumb = h('div', { class: 'thumb-box' });
  if (item.thumbUrl) thumb.append(h('img', { src: item.thumbUrl, alt: '', loading: 'lazy' }));
  else thumb.append(h('span', { class: 'thumb-icon' }, icon('#lu-file-text')));

  const main = h(
    'div',
    { class: 'file-row-main' },
    h(
      'div',
      { class: 'file-row-line' },
      h('span', { class: 'file-name', title: item.name, text: `${idx + 1}. ${item.name}` }),
      h('span', { class: `badge ${cls}`, text }),
    ),
    h('div', { class: 'file-row-line stats', text: meta.join(' · ') }),
  );
  if (item.kind === 'pdf' && item.status !== 'error') {
    const inputId = `pages-${item.id}`;
    const errId = `pages-err-${item.id}`;
    main.append(
      h(
        'div',
        { class: 'pm-range' },
        h('label', { class: 'field-label', for: inputId, text: 'Pages' }),
        h('input', {
          id: inputId,
          type: 'text',
          class: 'input input-mono',
          placeholder: 'all',
          value: item.pages,
          spellcheck: 'false',
          autocomplete: 'off',
          'data-action': 'pages',
          'aria-invalid': item.rangeError ? 'true' : 'false',
          'aria-describedby': item.rangeError ? errId : null,
        }),
      ),
    );
    if (item.rangeError)
      main.append(
        h('div', { id: errId, class: 'inline-error', role: 'alert', text: item.rangeError }),
      );
  }
  if (item.error) main.append(h('div', { class: 'inline-error', role: 'alert', text: item.error }));

  const first = idx === 0;
  const last = idx === items.length - 1;
  const actions = h(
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
  );
  const li = h(
    'li',
    {
      class: 'file-card file-row pm-card',
      'data-id': item.id,
      draggable: items.length > 1 ? 'true' : null,
    },
    h('span', { class: 'pm-handle', 'aria-hidden': 'true' }, icon('#lu-grip-vertical')),
    thumb,
    main,
    actions,
  );
  return li;
}

function renderSummary() {
  const pages = items.reduce((a, i) => a + pagesFor(i), 0);
  const bytes = items.reduce((a, i) => a + i.size, 0);
  els.summary.textContent = `${plural(items.length, 'file')} · ${plural(pages, 'page')} · ${formatBytes(bytes)}`;
}

function renderActions() {
  const label = els.runBtn.querySelector('span');
  els.runBtn.disabled = busy;
  label.textContent = busy ? 'Working…' : 'Merge PDFs';
  els.downloadBtn.classList.toggle('hidden', !result || busy);
  if (result) els.downloadBtn.title = `Download ${result.name}`;
  els.clearBtn.disabled = busy;
}

function renderWarnings() {
  const msgs = [];
  if (items.length === 1)
    msgs.push(
      'Only one file so far. Add another to merge, or use Pages to extract part of this one.',
    );
  const oriented = items.filter((i) => i.oriented).length;
  if (oriented)
    msgs.push(
      `${plural(oriented, 'rotated JPEG')} will be re-encoded so ${oriented === 1 ? 'it shows' : 'they show'} upright (PDF viewers ignore EXIF rotation).`,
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
}

function invalidate() {
  if (result) {
    result = null;
    setStatus('');
  }
}

function rerender() {
  renderLayout();
  renderWarnings();
}

// ── Files in ───────────────────────────────────────────────────────────────
function isPdf(f) {
  return f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
}

function addFiles(raw) {
  const ok = raw.filter((f) => isPdf(f) || IMAGE_TYPES.includes(f.type));
  const bad = raw.filter((f) => !ok.includes(f));
  showError(
    bad.length
      ? `Skipped ${plural(bad.length, 'file')} that ${bad.length === 1 ? "isn't" : "aren't"} a PDF, PNG, JPEG or WebP${bad.length <= 3 ? ` (${bad.map((f) => f.name).join(', ')})` : ''}.`
      : '',
  );
  if (!ok.length) return;
  const added = ok.map((file) => ({
    id: `f${nextId++}`,
    file,
    name: file.name || 'untitled.pdf',
    kind: isPdf(file) ? 'pdf' : 'image',
    size: file.size,
    pageCount: isPdf(file) ? 0 : 1,
    pages: '',
    rangeError: '',
    status: 'reading',
    error: '',
    thumbUrl: null,
    imgW: 0,
    imgH: 0,
    oriented: false,
    loading: null,
  }));
  items.push(...added);
  invalidate();
  rerender();
  for (const it of added) it.loading = readItem(it);
}

async function readItem(item) {
  try {
    if (item.kind === 'pdf') {
      item.bytes = await item.file.arrayBuffer();
      const doc = await PDFDocument.load(item.bytes, {
        ignoreEncryption: true,
        updateMetadata: false,
      });
      if (doc.isEncrypted)
        throw new Error(
          'This PDF is password-protected or encrypted, so its pages would come out blank. Remove the protection first (for example, print it to a new PDF).',
        );
      item.pageCount = doc.getPageCount();
    } else {
      const bm = await createImageBitmap(item.file);
      item.imgW = bm.width;
      item.imgH = bm.height;
      bm.close?.();
      item.thumbUrl = URL.createObjectURL(item.file);
      if (item.file.type === 'image/jpeg')
        item.oriented = jpegOrientation(await item.file.arrayBuffer()) > 1;
    }
    item.status = 'ready';
  } catch (err) {
    item.status = 'error';
    item.error = /password|encrypt/i.test(err.message)
      ? err.message
      : `Couldn't read this file — it may be damaged (${err.message || err}). Remove it to merge the rest.`;
  }
  if (!items.includes(item)) return;
  validateRange(item);
  rerender();
}

function validateRange(item) {
  item.rangeError = '';
  if (item.kind !== 'pdf' || !item.pageCount) return;
  try {
    const idx = parsePageRange(item.pages, item.pageCount);
    if (idx && !idx.length) item.rangeError = 'That range selects no pages.';
  } catch (err) {
    item.rangeError = err.message;
  }
}

function removeItem(item) {
  if (item.thumbUrl) URL.revokeObjectURL(item.thumbUrl);
  items.splice(items.indexOf(item), 1);
  invalidate();
  rerender();
}

function move(item, delta) {
  const i = items.indexOf(item);
  const j = i + delta;
  if (j < 0 || j >= items.length) return;
  items.splice(i, 1);
  items.splice(j, 0, item);
  invalidate();
  rerender();
}

function clearAll() {
  for (const it of items) if (it.thumbUrl) URL.revokeObjectURL(it.thumbUrl);
  items.length = 0;
  result = null;
  showError('');
  setStatus('');
  els.outName.value = '';
  rerender();
  els.fileInput.focus();
}

// ── Sample ─────────────────────────────────────────────────────────────────
async function makeSamplePdf(title, pages, hue) {
  const doc = await PDFDocument.create();
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc.setTitle(title);
  doc.setAuthor('HTML Tools sample');
  const tint = (l) => rgb(...hslToRgb(hue, 0.55, l));
  for (let p = 1; p <= pages; p++) {
    const page = doc.addPage([A4.w, A4.h]);
    page.drawRectangle({ x: 0, y: A4.h - 140, width: A4.w, height: 140, color: tint(0.45) });
    page.drawText(title, { x: 48, y: A4.h - 80, size: 30, font: bold, color: rgb(1, 1, 1) });
    page.drawText(`Page ${p} of ${pages}`, {
      x: 48,
      y: A4.h - 112,
      size: 13,
      font,
      color: rgb(1, 1, 1),
    });
    for (let line = 0; line < 14; line++) {
      const w = 420 - ((line * 37 + p * 53) % 160);
      page.drawRectangle({
        x: 48,
        y: A4.h - 200 - line * 26,
        width: w,
        height: 9,
        color: tint(0.88),
      });
    }
    page.drawRectangle({ x: 48, y: 120, width: A4.w - 96, height: 220, color: tint(0.75) });
    page.drawText(`${title} · sample content`, {
      x: 64,
      y: 140,
      size: 11,
      font,
      color: tint(0.25),
    });
  }
  const bytes = await doc.save();
  return new File([bytes], `${title.toLowerCase().replace(/\s+/g, '-')}.pdf`, {
    type: 'application/pdf',
  });
}
function hslToRgb(h, s, l) {
  const k = (n) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [f(0), f(8), f(4)];
}

// ── Merge ──────────────────────────────────────────────────────────────────
const tick = () => new Promise((r) => setTimeout(r, 0));

async function merge() {
  if (busy || !items.length) return;
  showError('');
  busy = true;
  result = null;
  renderActions();
  setStatus('Reading files…');
  try {
    await Promise.all(items.map((i) => i.loading));
    const broken = items.find((i) => i.status === 'error');
    if (broken) throw new Error(`"${broken.name}" can't be merged: ${broken.error}`);
    for (const it of items) validateRange(it);
    const badRange = items.find((i) => i.rangeError);
    if (badRange) {
      rerender();
      $(`pages-${badRange.id}`)?.focus();
      throw new Error(`Fix the page range for "${badRange.name}": ${badRange.rangeError}`);
    }

    const out = await PDFDocument.create();
    const outline = [];
    let total = 0;
    for (let n = 0; n < items.length; n++) {
      const item = items[n];
      setStatus(`Adding ${n + 1} of ${items.length} — ${item.name}…`);
      await tick();
      const firstPage = total;
      if (item.kind === 'pdf') {
        const src = await PDFDocument.load(item.bytes, {
          ignoreEncryption: true,
          updateMetadata: false,
        });
        const indices = parsePageRange(item.pages, src.getPageCount()) || src.getPageIndices();
        const copied = await out.copyPages(src, indices);
        for (const p of copied) out.addPage(p);
        total += copied.length;
      } else {
        const embedded = await embedImage(out, item);
        const s = Math.min(A4.w / embedded.width, A4.h / embedded.height);
        const w = embedded.width * s;
        const hgt = embedded.height * s;
        const page = out.addPage([A4.w, A4.h]);
        page.drawImage(embedded, { x: (A4.w - w) / 2, y: (A4.h - hgt) / 2, width: w, height: hgt });
        total += 1;
      }
      if (prefs.bookmarks) outline.push({ title: stem(item.name), pageIndex: firstPage });
    }
    if (prefs.bookmarks && outline.length) addOutline(out, outline);
    if (prefs.stripMeta) {
      out.setTitle('');
      out.setAuthor('');
      out.setSubject('');
      out.setKeywords([]);
      out.setCreator('');
      out.setProducer('');
    }
    setStatus('Saving…');
    await tick();
    const bytes = await out.save();
    result = {
      blob: new Blob([bytes], { type: 'application/pdf' }),
      name: outputName(),
      pages: total,
    };
    saveBlob(result.blob, result.name);
    setStatus(
      `Merged ${plural(total, 'page')} · ${formatBytes(bytes.length)} — saved as ${result.name}`,
    );
  } catch (err) {
    showError(err.message || String(err));
    setStatus('');
  } finally {
    busy = false;
    renderActions();
  }
}

async function embedImage(doc, item) {
  const buf = await item.file.arrayBuffer();
  if (item.file.type === 'image/png') return doc.embedPng(buf);
  if (item.file.type === 'image/jpeg' && !item.oriented) return doc.embedJpg(buf);
  // WebP (pdf-lib has no decoder) and EXIF-rotated JPEGs: draw upright on a canvas.
  const bm = await createImageBitmap(item.file, { imageOrientation: 'from-image' });
  const c = new OffscreenCanvas(bm.width, bm.height);
  c.getContext('2d').drawImage(bm, 0, 0);
  bm.close?.();
  if (item.file.type === 'image/jpeg')
    return doc.embedJpg(
      await (await c.convertToBlob({ type: 'image/jpeg', quality: 0.92 })).arrayBuffer(),
    );
  return doc.embedPng(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer());
}

// pdf-lib 1.x has no public outline API, so write the object graph directly.
// Best-effort: if it fails the merge still completes.
function addOutline(doc, entries) {
  try {
    const context = doc.context;
    const pages = doc.getPages();
    const refs = entries
      .map((e) =>
        pages[e.pageIndex]
          ? { ref: context.nextRef(), title: e.title, page: pages[e.pageIndex] }
          : null,
      )
      .filter(Boolean);
    if (!refs.length) return;
    const outlinesRef = context.nextRef();
    refs.forEach((it, idx) => {
      const dest = PDFArray.withContext(context);
      dest.push(it.page.ref);
      dest.push(PDFName.of('XYZ'));
      dest.push(PDFNull);
      dest.push(PDFNull);
      dest.push(PDFNull);
      const dict = PDFDict.withContext(context);
      dict.set(PDFName.of('Title'), PDFString.of(it.title));
      dict.set(PDFName.of('Parent'), outlinesRef);
      dict.set(PDFName.of('Dest'), dest);
      if (idx > 0) dict.set(PDFName.of('Prev'), refs[idx - 1].ref);
      if (idx < refs.length - 1) dict.set(PDFName.of('Next'), refs[idx + 1].ref);
      context.assign(it.ref, dict);
    });
    const outlines = PDFDict.withContext(context);
    outlines.set(PDFName.of('Type'), PDFName.of('Outlines'));
    outlines.set(PDFName.of('First'), refs[0].ref);
    outlines.set(PDFName.of('Last'), refs[refs.length - 1].ref);
    outlines.set(PDFName.of('Count'), PDFNumber.of(refs.length));
    context.assign(outlinesRef, outlines);
    doc.catalog.set(PDFName.of('Outlines'), outlinesRef);
    doc.catalog.set(PDFName.of('PageMode'), PDFName.of('UseOutlines'));
  } catch (e) {
    console.warn('Outline build failed (merge still succeeds):', e);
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
els.fileInput.addEventListener('change', () => {
  if (els.fileInput.files?.length) addFiles([...els.fileInput.files]);
  els.fileInput.value = '';
});
els.sampleBtn.addEventListener('click', async () => {
  const orig = els.sampleBtn.innerHTML;
  els.sampleBtn.disabled = true;
  els.sampleBtn.textContent = 'Generating…';
  try {
    addFiles([
      await makeSamplePdf('Sample Report', 3, 230),
      await makeSamplePdf('Sample Appendix', 2, 150),
    ]);
  } catch (err) {
    showError(`Couldn't build the sample: ${err.message || err}`);
  } finally {
    els.sampleBtn.disabled = false;
    els.sampleBtn.innerHTML = orig;
  }
});

els.bookmarks.addEventListener('change', () => {
  prefs.bookmarks = els.bookmarks.checked;
  savePrefs();
  invalidate();
  renderOptions();
});
els.stripMeta.addEventListener('change', () => {
  prefs.stripMeta = els.stripMeta.checked;
  savePrefs();
  invalidate();
  renderOptions();
});
els.outName.addEventListener('input', () => {
  if (result) result.name = outputName();
});
els.resetBtn.addEventListener('click', () => {
  Object.assign(prefs, DEFAULTS);
  savePrefs();
  invalidate();
  renderOptions();
  els.runBtn.focus();
});

els.queue.addEventListener('input', (e) => {
  if (e.target.dataset.action !== 'pages') return;
  const item = items.find((i) => i.id === e.target.closest('li').dataset.id);
  if (!item) return;
  item.pages = e.target.value;
  const had = item.rangeError;
  validateRange(item);
  invalidate();
  // Re-render only when the error state flips, so typing keeps focus/caret.
  if (had !== item.rangeError) {
    const pos = e.target.selectionStart;
    rerender();
    const input = $(`pages-${item.id}`);
    input?.focus();
    input?.setSelectionRange(pos, pos);
  } else {
    renderSummary();
  }
});
els.queue.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-action]');
  if (!btn || busy) return;
  const item = items.find((i) => i.id === btn.closest('li').dataset.id);
  if (!item) return;
  const act = btn.dataset.action;
  if (act === 'remove') {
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

// Reorder by dragging cards. File drags (from the desktop) fall through to the
// page-level handler below.
const isFileDrag = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
els.queue.addEventListener('dragstart', (e) => {
  const li = e.target.closest?.('li[draggable]');
  if (!li || e.target.closest('input')) return;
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
  e.dataTransfer.dropEffect = 'move';
  els.queue
    .querySelectorAll('.is-drop-target')
    .forEach((el) => el !== li && el.classList.remove('is-drop-target'));
  if (li.dataset.id !== dragId) li.classList.add('is-drop-target');
});
els.queue.addEventListener('drop', (e) => {
  if (!dragId || isFileDrag(e)) return;
  e.preventDefault();
  e.stopPropagation();
  const li = e.target.closest('li');
  const from = items.findIndex((i) => i.id === dragId);
  const to = items.findIndex((i) => i.id === li?.dataset.id);
  dragId = null;
  if (from < 0 || to < 0 || from === to) return rerender();
  const [moved] = items.splice(from, 1);
  items.splice(to, 0, moved);
  invalidate();
  rerender();
});

// Drop files anywhere on the page; the drop zone lights up while dragging.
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

els.runBtn.addEventListener('click', merge);
els.downloadBtn.addEventListener('click', () => {
  if (result) saveBlob(result.blob, result.name);
});
els.clearBtn.addEventListener('click', clearAll);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && items.length && !busy) {
    e.preventDefault();
    merge();
  }
});

// ── 7. Init ────────────────────────────────────────────────────────────────
renderOptions();
rerender();
