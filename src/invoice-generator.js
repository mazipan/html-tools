import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

// ── Constants ──────────────────────────────────────────────────────────────
const STORE_KEY = 'invoice-generator:v1';
const LOCALE = navigator.language || 'en-US';
const CURRENCIES = [
  'USD',
  'EUR',
  'GBP',
  'JPY',
  'CNY',
  'INR',
  'IDR',
  'SGD',
  'MYR',
  'THB',
  'PHP',
  'VND',
  'KRW',
  'HKD',
  'TWD',
  'AUD',
  'NZD',
  'CAD',
  'CHF',
  'SEK',
  'NOK',
  'DKK',
  'PLN',
  'CZK',
  'HUF',
  'TRY',
  'ILS',
  'AED',
  'SAR',
  'QAR',
  'KWD',
  'BHD',
  'OMR',
  'EGP',
  'NGN',
  'KES',
  'ZAR',
  'BRL',
  'MXN',
  'ARS',
  'CLP',
  'COP',
];
const $ = (id) => document.getElementById(id);

// ── Exact decimal math (BigInt minor units) ────────────────────────────────
// BEGIN:math (pure functions)
const pow10 = (n) => 10n ** BigInt(n);

/** Divide with rounding half away from zero. */
function roundDiv(a, b) {
  const neg = a < 0n !== b < 0n;
  const A = a < 0n ? -a : a;
  const B = b < 0n ? -b : b;
  const q = (A * 2n + B) / (2n * B);
  return neg ? -q : q;
}

/**
 * Parse a user-typed decimal into an integer scaled by 10^scale.
 * Accepts "1234.5", "1,234.50", "1.234,50", "1 234,5", "-3". Returns null when invalid, 0n for empty.
 */
function parseDecimal(raw, scale) {
  let s = String(raw ?? '')
    .trim()
    .replace(/[\s'  _]/g, '');
  if (s === '') return 0n;
  let neg = false;
  if (s[0] === '-' || s[0] === '+') {
    neg = s[0] === '-';
    s = s.slice(1);
  }
  if (!/^[\d.,]+$/.test(s) || !/\d/.test(s)) return null;
  const lastDot = s.lastIndexOf('.');
  const lastComma = s.lastIndexOf(',');
  let intPart = s,
    frac = '';
  if (lastDot >= 0 && lastComma >= 0) {
    const dec = Math.max(lastDot, lastComma);
    intPart = s.slice(0, dec);
    frac = s.slice(dec + 1);
    intPart = intPart.replace(/[.,]/g, '');
  } else if (lastDot >= 0 || lastComma >= 0) {
    const sep = lastDot >= 0 ? '.' : ',';
    const parts = s.split(sep);
    if (parts.length > 2) {
      // Repeated separator → thousands grouping ("1,234,567").
      if (!parts.slice(1).every((p) => p.length === 3)) return null;
      intPart = parts.join('');
    } else if (sep === ',' && parts[1].length === 3 && parts[0].length > 0 && scale < 3) {
      // "1,234" is far more likely thousands than a 3-decimal fraction for money.
      intPart = parts.join('');
    } else {
      intPart = parts[0];
      frac = parts[1];
    }
  }
  if (!/^\d*$/.test(intPart) || !/^\d*$/.test(frac)) return null;
  let v = BigInt(intPart || '0') * pow10(scale);
  if (frac.length <= scale) {
    v += BigInt((frac + '0'.repeat(scale)).slice(0, scale) || '0');
  } else {
    const keep = BigInt(frac.slice(0, scale) || '0');
    const rest = frac.slice(scale);
    v += keep + (rest[0] >= '5' ? 1n : 0n);
  }
  return neg ? -v : v;
}

/** Integer scaled by 10^scale → plain decimal string ("-12.50"). */
function scaledToString(v, scale) {
  const neg = v < 0n;
  const a = neg ? -v : v;
  const whole = a / pow10(scale);
  const frac = (a % pow10(scale)).toString().padStart(scale, '0');
  return (neg ? '-' : '') + whole.toString() + (scale ? '.' + frac : '');
}

function trimScaled(v, scale) {
  return scaledToString(v, scale)
    .replace(/(\.\d*?)0+$/, '$1')
    .replace(/\.$/, '');
}

// END:math

// ── Currency helpers ───────────────────────────────────────────────────────
function minorDigits(currency) {
  return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
    .maximumFractionDigits;
}

function makeMoneyFormatter(currency, display = 'symbol', locale = LOCALE) {
  const digits = minorDigits(currency);
  const nf = new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    currencyDisplay: display,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
  // Intl.NumberFormat accepts exact decimal strings (no float round-trip).
  return (minor) => nf.format(scaledToString(minor, digits));
}

// ── WinAnsi sanitizer (Helvetica can only draw its built-in character set) ─
let CHARSET = null;
const SPACE_LIKE = /[  -   　]/g;

function sanitize(str, report) {
  const s = String(str ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(SPACE_LIKE, ' ')
    .replace(/\t/g, '    ')
    .replace(/[​-‍﻿]/g, '');
  if (!CHARSET) return s;
  let out = '';
  for (const ch of s) {
    const cp = ch.codePointAt(0);
    if (ch === '\n' || CHARSET.has(cp)) {
      out += ch;
      continue;
    }
    const base = ch.normalize('NFKD').replace(/[̀-ͯ]/g, '');
    out += base && [...base].every((c) => CHARSET.has(c.codePointAt(0))) ? base : '?';
    if (report) report.add(ch);
  }
  return out;
}

/** Use `primary()` unless it would need character substitution; then `fallback()`. */
function pdfSafe(primary, fallback) {
  const p = primary();
  const probe = new Set();
  sanitize(p, probe);
  return probe.size ? sanitize(fallback()) : sanitize(p);
}

// ── Form state ─────────────────────────────────────────────────────────────
let items = [];
let idSeq = 0;
let logo = null; // { dataUrl, w, h }
let lastDownloaded = null;

const newItem = (desc = '', qty = '1', price = '') => ({ id: ++idSeq, desc, qty, price });

function todayIso(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function formatDate(iso, locale) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso || '')) return '';
  const [y, m, d] = iso.split('-').map(Number);
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(
    new Date(Date.UTC(y, m - 1, d)),
  );
}

function bumpNumber(s) {
  const m = /(\d+)(?!.*\d)/.exec(s);
  if (!m) return s ? `${s}-2` : 'INV-0001';
  const next = (BigInt(m[1]) + 1n).toString().padStart(m[1].length, '0');
  return s.slice(0, m.index) + next + s.slice(m.index + m[1].length);
}

// ── Persistence ────────────────────────────────────────────────────────────
function loadStore() {
  try {
    return JSON.parse(localStorage.getItem(STORE_KEY)) || null;
  } catch {
    return null;
  }
}

function saveStore(extra = {}) {
  const prev = loadStore() || {};
  const fields = {};
  document.querySelectorAll('[data-persist]').forEach((el) => {
    fields[el.id] = el.value;
  });
  const data = { ...prev, fields, ...extra };
  data.logo = logo;
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(data));
  } catch {
    // Quota exceeded (large logo) — retry without the logo.
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({ ...data, logo: null }));
    } catch {
      /* storage unavailable */
    }
  }
  $('clear-saved').classList.remove('hidden');
}

let saveTimer;
const saveSoon = () => {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => saveStore(), 400);
};

// ── Computation ────────────────────────────────────────────────────────────
function compute() {
  const currency = $('inv-currency').value;
  const digits = minorDigits(currency);
  const invalid = new Set();
  const lines = items.map((it) => {
    const qty = parseDecimal(it.qty, 3);
    const price = parseDecimal(it.price, digits);
    if (qty === null) invalid.add(`qty-${it.id}`);
    if (price === null) invalid.add(`price-${it.id}`);
    const amount = qty === null || price === null ? 0n : roundDiv(qty * price, 1000n);
    return { ...it, qtyV: qty ?? 0n, priceV: price ?? 0n, amount };
  });
  const subtotal = lines.reduce((a, l) => a + l.amount, 0n);

  const discType = $('disc-type').value;
  let discount = 0n,
    discPct = null;
  if (discType === 'pct') {
    discPct = parseDecimal($('disc-value').value, 3);
    if (discPct === null || discPct < 0n || discPct > 100000n) {
      invalid.add('disc-value');
      discPct = 0n;
    }
    discount = roundDiv(subtotal * discPct, 100000n);
  } else {
    const d = parseDecimal($('disc-value').value, digits);
    if (d === null || d < 0n) invalid.add('disc-value');
    else discount = d;
  }
  let discClamped = false;
  if (subtotal >= 0n && discount > subtotal) {
    discount = subtotal;
    discClamped = true;
  }

  const taxRate = parseDecimal($('tax-rate').value, 3);
  if (taxRate === null || taxRate < 0n) invalid.add('tax-rate');
  const rate = taxRate && taxRate > 0n ? taxRate : 0n;
  const taxable = subtotal - discount;
  const tax = roundDiv(taxable * rate, 100000n);
  const total = taxable + tax;
  return {
    currency,
    digits,
    lines,
    subtotal,
    discount,
    discPct,
    discType,
    discClamped,
    taxRate: rate,
    tax,
    total,
    invalid,
  };
}

/** Collects every string that ends up in the PDF, already sanitized. */
function buildModel() {
  const c = compute();
  const report = new Set();
  const S = (v) => sanitize(v, report);
  const money = (v) =>
    pdfSafe(
      () => makeMoneyFormatter(c.currency)(v),
      () => makeMoneyFormatter(c.currency, 'code', 'en-US')(v),
    );
  const date = (iso) =>
    pdfSafe(
      () => formatDate(iso, LOCALE),
      () => formatDate(iso, 'en-US'),
    );
  const taxLabel = S($('tax-label').value.trim() || 'Tax');
  const m = {
    calc: c,
    number: S($('inv-number').value.trim()),
    issue: date($('inv-issue').value),
    due: date($('inv-due').value),
    from: {
      name: S($('from-name').value.trim()),
      company: S($('from-company').value.trim()),
      address: S($('from-address').value.trim()),
      email: S($('from-email').value.trim()),
    },
    to: {
      name: S($('to-name').value.trim()),
      company: S($('to-company').value.trim()),
      address: S($('to-address').value.trim()),
      email: S($('to-email').value.trim()),
    },
    rows: c.lines
      .filter((l) => l.desc.trim() || l.amount !== 0n || l.price.trim())
      .map((l) => ({
        desc: S(l.desc.trim()),
        qty: S(trimScaled(l.qtyV, 3)),
        price: money(l.priceV),
        amount: money(l.amount),
      })),
    subtotal: money(c.subtotal),
    discountLabel: c.discType === 'pct' ? `Discount (${trimScaled(c.discPct, 3)}%)` : 'Discount',
    discount: c.discount ? money(-c.discount) : null,
    taxLabel: `${taxLabel} (${trimScaled(c.taxRate, 3)}%)`,
    tax: c.taxRate ? money(c.tax) : null,
    total: money(c.total),
    notes: S($('notes').value.trim()),
    replaced: report,
  };
  return m;
}

// ── Rendering: form rows ───────────────────────────────────────────────────
const esc = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch],
  );

function renderItems() {
  const wrap = $('items');
  wrap.innerHTML = items
    .map(
      (it, i) => `
    <div class="inv-item" data-id="${it.id}">
      <button type="button" class="btn-icon ghost btn-icon-sm inv-handle" title="Drag to reorder (or press ↑/↓)" aria-label="Reorder item ${i + 1}"><svg class="icon" aria-hidden="true"><use href="#lu-grip-vertical"/></svg></button>
      <input class="input desc" data-k="desc" value="${esc(it.desc)}" placeholder="Description" aria-label="Item ${i + 1} description">
      <input class="input input-mono num-field qty" data-k="qty" id="qty-${it.id}" value="${esc(it.qty)}" inputmode="decimal" aria-label="Item ${i + 1} quantity">
      <input class="input input-mono num-field price" data-k="price" id="price-${it.id}" value="${esc(it.price)}" inputmode="decimal" placeholder="0.00" aria-label="Item ${i + 1} unit price">
      <span class="amount" data-amount></span>
      <button type="button" class="btn-icon ghost remove ${items.length < 2 ? 'hidden' : ''}" title="Remove item" aria-label="Remove item ${i + 1}"><svg class="icon" aria-hidden="true"><use href="#icon-x"/></svg></button>
    </div>`,
    )
    .join('');
}

function moveItem(id, delta) {
  const i = items.findIndex((x) => x.id === id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= items.length) return;
  [items[i], items[j]] = [items[j], items[i]];
  renderItems();
  update();
  wrapRow(id)?.querySelector('.inv-handle').focus();
}

const wrapRow = (id) => $('items').querySelector(`.inv-item[data-id="${id}"]`);

// ── Rendering: preview + totals ────────────────────────────────────────────
function partyHtml(label, p) {
  const lines = [
    p.company && p.name
      ? `<b>${esc(p.name)}</b>\n${esc(p.company)}`
      : `<b>${esc(p.name || p.company)}</b>`,
    esc(p.address),
    esc(p.email),
  ].filter((x) => x && x !== '<b></b>');
  return `<div class="p-party"><div class="p-label">${label}</div>${lines.length ? lines.join('\n') : '<span class="muted">—</span>'}</div>`;
}

function update() {
  let m;
  try {
    m = buildModel();
  } catch (e) {
    console.error(e);
    return;
  }
  const c = m.calc;
  // Inline field validity + row amounts
  document
    .querySelectorAll('#inv-form .is-invalid')
    .forEach((el) => el.classList.remove('is-invalid'));
  document
    .querySelectorAll('#inv-form [aria-invalid]')
    .forEach((el) => el.removeAttribute('aria-invalid'));
  c.invalid.forEach((id) => {
    $(id)?.classList.add('is-invalid');
    $(id)?.setAttribute('aria-invalid', 'true');
  });
  const fmt = makeMoneyFormatter(c.currency);
  c.lines.forEach((l) => {
    const el = wrapRow(l.id)?.querySelector('[data-amount]');
    if (el)
      el.textContent =
        c.invalid.has(`qty-${l.id}`) || c.invalid.has(`price-${l.id}`) ? '—' : fmt(l.amount);
  });
  $('form-totals').innerHTML = [
    `<div class="inv-total-line"><span>Subtotal</span><span>${esc(fmt(c.subtotal))}</span></div>`,
    c.discount
      ? `<div class="inv-total-line"><span>Discount</span><span>${esc(fmt(-c.discount))}</span></div>`
      : '',
    c.taxRate
      ? `<div class="inv-total-line"><span>${esc($('tax-label').value || 'Tax')}</span><span>${esc(fmt(c.tax))}</span></div>`
      : '',
    `<div class="inv-total-line grand"><span>Total</span><span>${esc(fmt(c.total))}</span></div>`,
  ].join('');

  // Warnings
  const warns = [];
  if (m.replaced.size) {
    const list = [...m.replaced]
      .slice(0, 12)
      .map((ch) => `“${ch}”`)
      .join(' ');
    warns.push(
      `The PDF uses the built-in Helvetica font, which can't draw ${list}${m.replaced.size > 12 ? ' …' : ''}. Accented letters are simplified (é → e) and other characters become “?” — the preview shows exactly what the PDF will contain.`,
    );
  }
  if (c.discClamped)
    warns.push('The discount is larger than the subtotal, so it was capped at the subtotal.');
  const warn = $('warn');
  warn.textContent = warns.join(' ');
  warn.classList.toggle('hidden', !warns.length);
  if (!c.invalid.size) $('error').classList.add('hidden');

  // Paper
  const brand = logo
    ? `<img class="p-logo" src="${esc(logo.dataUrl)}" alt="">`
    : `<div class="p-brand">${esc(m.from.company || m.from.name) || '<span class="muted">Your company</span>'}</div>`;
  const rows = m.rows.length
    ? m.rows
        .map(
          (r) =>
            `<tr><td>${esc(r.desc)}</td><td class="r">${esc(r.qty)}</td><td class="r">${esc(r.price)}</td><td class="r">${esc(r.amount)}</td></tr>`,
        )
        .join('')
    : '<tr><td colspan="4" class="muted">Add a line item…</td></tr>';
  $('paper').innerHTML = `
    <div class="p-row">
      <div>${brand}</div>
      <div>
        <div class="p-title">INVOICE</div>
        <dl class="p-meta">
          <dt>Invoice #</dt><dd>${esc(m.number) || '—'}</dd>
          <dt>Issue date</dt><dd>${esc(m.issue) || '—'}</dd>
          ${m.due ? `<dt>Due date</dt><dd>${esc(m.due)}</dd>` : ''}
        </dl>
      </div>
    </div>
    <div class="p-row" style="margin-top:calc(var(--pt)*30)">${partyHtml('FROM', m.from)}${partyHtml('BILL TO', m.to)}</div>
    <table>
      <thead><tr><th>Description</th><th class="r">Qty</th><th class="r">Unit price</th><th class="r">Amount</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <div class="p-totals">
      <div><span>Subtotal</span><span>${esc(m.subtotal)}</span></div>
      ${m.discount ? `<div><span>${esc(m.discountLabel)}</span><span>${esc(m.discount)}</span></div>` : ''}
      ${m.tax ? `<div><span>${esc(m.taxLabel)}</span><span>${esc(m.tax)}</span></div>` : ''}
      <div class="grand"><span>Total (${esc(c.currency)})</span><span>${esc(m.total)}</span></div>
    </div>
    ${m.notes ? `<div class="p-notes"><div class="p-label">NOTES</div>${esc(m.notes)}</div>` : ''}`;
  return m;
}

// ── PDF ────────────────────────────────────────────────────────────────────
function wrapText(text, font, size, maxWidth) {
  const out = [];
  for (const para of String(text).split('\n')) {
    if (!para) {
      out.push('');
      continue;
    }
    let line = '';
    for (const word of para.split(/ +/)) {
      const cand = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(cand, size) <= maxWidth) {
        line = cand;
        continue;
      }
      if (line) out.push(line);
      // Hard-break words longer than a line.
      let w = word;
      while (font.widthOfTextAtSize(w, size) > maxWidth && w.length > 1) {
        let k = w.length - 1;
        while (k > 1 && font.widthOfTextAtSize(w.slice(0, k), size) > maxWidth) k--;
        out.push(w.slice(0, k));
        w = w.slice(k);
      }
      line = w;
    }
    out.push(line);
  }
  return out;
}

async function buildPdf(m) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  doc.setTitle(`Invoice ${m.number}`.trim());
  doc.setCreator('HTML Tools — Invoice Generator');
  doc.setProducer('pdf-lib');
  if (m.from.company || m.from.name) doc.setAuthor(m.from.company || m.from.name);

  const PW = 595.28,
    PH = 841.89,
    M = 50;
  const ink = rgb(0.067, 0.094, 0.153),
    muted = rgb(0.42, 0.45, 0.5),
    rule = rgb(0.9, 0.91, 0.92),
    band = rgb(0.953, 0.957, 0.965);
  let page = doc.addPage([PW, PH]);
  let y = PH - M;

  const text = (s, x, yy, { size = 10, f = font, color = ink, align = 'left' } = {}) => {
    if (!s) return;
    const w = f.widthOfTextAtSize(s, size);
    const dx = align === 'right' ? x - w : x;
    page.drawText(s, { x: dx, y: yy, size, font: f, color });
  };

  // Header: logo or brand (left), title + meta (right)
  let leftBottom = y;
  if (logo) {
    const img = logo.dataUrl.startsWith('data:image/jpeg')
      ? await doc.embedJpg(logo.dataUrl)
      : await doc.embedPng(logo.dataUrl);
    const scale = Math.min(160 / img.width, 60 / img.height, 1);
    const w = img.width * scale,
      h = img.height * scale;
    page.drawImage(img, { x: M, y: y - h, width: w, height: h });
    leftBottom = y - h;
  } else {
    const brand = m.from.company || m.from.name;
    if (brand) {
      const lines = wrapText(brand, bold, 18, 250);
      lines.forEach((l, i) => text(l, M, y - 16 - i * 21, { size: 18, f: bold }));
      leftBottom = y - 16 - (lines.length - 1) * 21 - 6;
    }
  }
  text('INVOICE', PW - M, y - 22, { size: 26, f: bold, align: 'right' });
  let my = y - 44;
  const metaRows = [
    ['Invoice #', m.number],
    ['Issue date', m.issue],
    ...(m.due ? [['Due date', m.due]] : []),
  ];
  for (const [k, v] of metaRows) {
    const vv = v || '—';
    const vw = bold.widthOfTextAtSize(vv, 9.5);
    text(vv, PW - M, my, { size: 9.5, f: bold, align: 'right' });
    text(k, PW - M - Math.max(vw, 80) - 12, my, { size: 9.5, color: muted, align: 'right' });
    my -= 14;
  }
  y = Math.min(leftBottom, my) - 26;

  // Parties
  const colW = (PW - 2 * M - 20) / 2;
  const party = (label, p, x) => {
    let yy = y;
    text(label, x, yy, { size: 8, f: bold, color: muted });
    yy -= 14;
    const blocks = [];
    if (p.name) blocks.push({ s: p.name, f: bold, size: 11 });
    if (p.company && p.company !== p.name)
      blocks.push({ s: p.company, f: p.name ? font : bold, size: p.name ? 10 : 11 });
    if (p.address) blocks.push({ s: p.address, f: font, size: 10 });
    if (p.email) blocks.push({ s: p.email, f: font, size: 10 });
    for (const b of blocks) {
      for (const l of wrapText(b.s, b.f, b.size, colW)) {
        text(l, x, yy, { size: b.size, f: b.f });
        yy -= b.size + 3;
      }
    }
    return yy;
  };
  y = Math.min(party('FROM', m.from, M), party('BILL TO', m.to, M + colW + 20)) - 18;

  // Items table
  const X = { desc: M + 6, qty: M + 300, price: M + 395, amount: PW - M - 6 };
  const descW = X.qty - 50 - X.desc;
  const bottom = M + 30;
  const header = () => {
    page.drawRectangle({ x: M, y: y - 20, width: PW - 2 * M, height: 20, color: band });
    text('Description', X.desc, y - 14, { size: 9, f: bold });
    text('Qty', X.qty, y - 14, { size: 9, f: bold, align: 'right' });
    text('Unit price', X.price, y - 14, { size: 9, f: bold, align: 'right' });
    text('Amount', X.amount, y - 14, { size: 9, f: bold, align: 'right' });
    y -= 20;
  };
  const newPage = () => {
    page = doc.addPage([PW, PH]);
    y = PH - M;
  };
  header();
  for (const r of m.rows) {
    const lines = wrapText(r.desc || '', font, 10, descW);
    const rowH = Math.max(1, lines.length) * 13 + 10;
    if (y - rowH < bottom) {
      newPage();
      header();
    }
    let ly = y - 15;
    lines.forEach((l) => {
      text(l, X.desc, ly);
      ly -= 13;
    });
    text(r.qty, X.qty, y - 15, { align: 'right' });
    text(r.price, X.price, y - 15, { align: 'right' });
    text(r.amount, X.amount, y - 15, { align: 'right' });
    y -= rowH;
    page.drawLine({ start: { x: M, y }, end: { x: PW - M, y }, thickness: 0.6, color: rule });
  }

  // Totals
  const totals = [['Subtotal', m.subtotal]];
  if (m.discount) totals.push([m.discountLabel, m.discount]);
  if (m.tax) totals.push([m.taxLabel, m.tax]);
  const blockH = totals.length * 15 + 40;
  if (y - blockH < bottom) newPage();
  y -= 20;
  const tl = PW - M - 220;
  for (const [k, v] of totals) {
    text(k, tl, y, { size: 10, color: muted });
    text(v, PW - M - 6, y, { size: 10, align: 'right' });
    y -= 15;
  }
  page.drawLine({
    start: { x: tl, y: y + 6 },
    end: { x: PW - M, y: y + 6 },
    thickness: 1,
    color: ink,
  });
  y -= 10;
  text(`Total (${m.calc.currency})`, tl, y, { size: 12, f: bold });
  text(m.total, PW - M - 6, y, { size: 12, f: bold, align: 'right' });
  y -= 30;

  // Notes
  if (m.notes) {
    if (y - 30 < bottom) newPage();
    text('NOTES', M, y, { size: 8, f: bold, color: muted });
    y -= 14;
    for (const l of wrapText(m.notes, font, 10, PW - 2 * M)) {
      if (y < bottom) newPage();
      text(l, M, y, { size: 10, color: rgb(0.22, 0.25, 0.32) });
      y -= 13;
    }
  }

  // Footer on every page
  const pages = doc.getPages();
  pages.forEach((p, i) => {
    const label = `${m.number ? `${m.number} · ` : ''}Page ${i + 1} of ${pages.length}`;
    const w = font.widthOfTextAtSize(label, 8);
    p.drawText(label, { x: (PW - w) / 2, y: M / 2, size: 8, font, color: muted });
  });
  return doc.save();
}

// ── Logo handling ──────────────────────────────────────────────────────────
async function loadLogo(file) {
  if (!file || !/^image\//.test(file.type)) {
    showError('Logo must be an image (PNG, JPEG, WebP, SVG or GIF).');
    return;
  }
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => {
      const i = new Image();
      i.onload = () => res(i);
      i.onerror = () => rej(new Error('Could not read that image'));
      i.src = url;
    });
    const w0 = img.naturalWidth || 600,
      h0 = img.naturalHeight || 300;
    const s = Math.min(640 / w0, 240 / h0, 1);
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w0 * s));
    c.height = Math.max(1, Math.round(h0 * s));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    logo = { dataUrl: c.toDataURL('image/png'), w: c.width, h: c.height };
    showLogo();
    saveStore();
    update();
  } catch (e) {
    showError(e.message);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function showLogo() {
  $('logo-empty').classList.toggle('hidden', !!logo);
  $('logo-loaded').classList.toggle('hidden', !logo);
  $('logo-loaded').classList.toggle('flex', !!logo);
  if (logo) $('logo-thumb').src = logo.dataUrl;
}

// ── Status helpers ─────────────────────────────────────────────────────────
function showError(msg) {
  const el = $('error');
  el.textContent = msg;
  el.classList.remove('hidden');
}
const STATUS_IDLE = $('status').innerHTML; // the keyboard-shortcut hint
function setStatus(msg, id = 'status') {
  const el = $(id);
  const idle = id === 'status' ? STATUS_IDLE : '';
  el.textContent = msg;
  clearTimeout(el._timer);
  el._timer = setTimeout(() => {
    el.innerHTML = idle;
  }, 5000);
}
function updateNextHint() {
  const s = loadStore();
  $('next-hint').textContent = s?.nextNumber
    ? `Next invoice number saved as ${s.nextNumber} after your last download.`
    : 'After you download, the next invoice number is remembered for next time.';
}

// ── Events ─────────────────────────────────────────────────────────────────
const form = $('inv-form');
form.addEventListener('submit', (e) => e.preventDefault());
form.addEventListener('input', (e) => {
  const row = e.target.closest('.inv-item');
  if (row) {
    const it = items.find((x) => x.id === +row.dataset.id);
    if (it && e.target.dataset.k) it[e.target.dataset.k] = e.target.value;
  }
  if (e.target.matches('[data-persist]')) saveSoon();
  update();
});
form.addEventListener('change', (e) => {
  if (e.target.matches('[data-persist]')) saveStore();
  update();
});

$('items').addEventListener('click', (e) => {
  const row = e.target.closest('.inv-item');
  if (!row) return;
  if (e.target.closest('.remove')) {
    items = items.filter((x) => x.id !== +row.dataset.id);
    renderItems();
    update();
  }
});
$('items').addEventListener('keydown', (e) => {
  const h = e.target.closest('.inv-handle');
  if (!h) return;
  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
    e.preventDefault();
    moveItem(+h.closest('.inv-item').dataset.id, e.key === 'ArrowUp' ? -1 : 1);
  }
});

// Pointer-based drag (works for mouse and touch): move the DOM row live, sync order on release.
$('items').addEventListener('pointerdown', (e) => {
  const h = e.target.closest('.inv-handle');
  if (!h || e.button > 0) return;
  const row = h.closest('.inv-item');
  const wrap = $('items');
  e.preventDefault();
  // Listen on window: re-inserting the row would drop pointer capture on the handle.
  row.classList.add('dragging');
  const onMove = (ev) => {
    const others = [...wrap.children].filter((r) => r !== row);
    const after = others.find((r) => {
      const b = r.getBoundingClientRect();
      return ev.clientY < b.top + b.height / 2;
    });
    if (after) {
      if (row.nextElementSibling !== after) wrap.insertBefore(row, after);
    } else if (wrap.lastElementChild !== row) wrap.appendChild(row);
  };
  const onUp = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onUp);
    row.classList.remove('dragging');
    const order = [...wrap.children].map((r) => +r.dataset.id);
    items.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
    renderItems();
    update();
  };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);
});

$('add-item').addEventListener('click', () => {
  items.push(newItem());
  renderItems();
  update();
  wrapRow(items[items.length - 1].id)
    ?.querySelector('.desc')
    .focus();
});

const logoZone = $('logo-zone');
logoZone.addEventListener('click', (e) => {
  if (!e.target.closest('#logo-remove')) $('logo-input').click();
});
logoZone.addEventListener('keydown', (e) => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target === logoZone) {
    e.preventDefault();
    $('logo-input').click();
  }
});
logoZone.addEventListener('dragover', (e) => {
  e.preventDefault();
  logoZone.classList.add('dragover');
});
logoZone.addEventListener('dragleave', () => logoZone.classList.remove('dragover'));
logoZone.addEventListener('drop', (e) => {
  e.preventDefault();
  logoZone.classList.remove('dragover');
  loadLogo(e.dataTransfer.files[0]);
});
$('logo-input').addEventListener('change', (e) => {
  loadLogo(e.target.files[0]);
  e.target.value = '';
});
$('logo-remove').addEventListener('click', (e) => {
  e.stopPropagation();
  logo = null;
  showLogo();
  saveStore();
  update();
});

async function downloadPdf() {
  const m = update();
  if (!m) return;
  if (m.calc.invalid.size) {
    showError(
      'Some numbers could not be read — fix the fields outlined in red (use digits with an optional decimal point).',
    );
    document.querySelector('#inv-form .is-invalid')?.focus();
    return;
  }
  const btn = $('download');
  if (btn.disabled) return;
  const label = btn.innerHTML;
  btn.disabled = true;
  btn.textContent = 'Working…';
  $('error').classList.add('hidden');
  try {
    const bytes = await buildPdf(m);
    const blob = new Blob([bytes], { type: 'application/pdf' });
    const name = `invoice-${(m.number || 'draft').replace(/[^A-Za-z0-9._-]+/g, '-')}.pdf`;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    const next = bumpNumber($('inv-number').value.trim());
    lastDownloaded = $('inv-number').value.trim();
    saveStore({ nextNumber: next });
    updateNextHint();
    $('new-invoice').classList.remove('hidden');
    btn.textContent = '✓ Downloaded';
    setStatus(`Saved ${name}`);
    setTimeout(() => {
      btn.innerHTML = label;
      btn.disabled = false;
    }, 1500);
  } catch (e) {
    console.error(e);
    showError(`Could not build the PDF: ${e.message || e}`);
    btn.innerHTML = label;
    btn.disabled = false;
  }
}
$('download').addEventListener('click', downloadPdf);
// Ctrl/⌘+Enter downloads from anywhere on the page.
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    e.preventDefault();
    downloadPdf();
  }
});

$('new-invoice').addEventListener('click', () => {
  $('inv-number').value = bumpNumber(lastDownloaded || $('inv-number').value.trim());
  for (const id of ['to-name', 'to-company', 'to-address', 'to-email', 'disc-value'])
    $(id).value = '';
  $('inv-issue').value = todayIso();
  $('inv-due').value = todayIso(30);
  items = [newItem()];
  renderItems();
  $('new-invoice').classList.add('hidden');
  update();
  $('to-name').focus();
});

$('clear-saved').addEventListener('click', () => {
  localStorage.removeItem(STORE_KEY);
  $('clear-saved').classList.add('hidden');
  updateNextHint();
  setStatus('Saved details forgotten — the form keeps its values until you reload.', 'form-status');
});

$('load-sample').addEventListener('click', () => {
  const set = (id, v) => {
    $(id).value = v;
  };
  set('from-name', 'Alex Morgan');
  set('from-company', 'Morgan Studio');
  set('from-address', '12 Harbour Street\nSingapore 049705');
  set('from-email', 'billing@morgan.studio');
  set('to-name', 'Jamie Lee');
  set('to-company', 'Acme Corporation');
  set('to-address', '500 Market Street, Suite 200\nSan Francisco, CA 94105');
  set('to-email', 'ap@acme.example');
  set('disc-type', 'pct');
  set('disc-value', '5');
  set('tax-label', 'GST');
  set('tax-rate', '9');
  set('notes', 'Payment due within 30 days by bank transfer.\nThank you for your business!');
  items = [
    newItem('Website redesign — discovery & wireframes', '1', '2400'),
    newItem('Front-end development (hours)', '32.5', '95'),
    newItem('Hosting setup', '1', '149.99'),
  ];
  renderItems();
  saveStore();
  update();
});

// ── Init ───────────────────────────────────────────────────────────────────
(async function init() {
  const sel = $('inv-currency');
  let names = null;
  try {
    names = new Intl.DisplayNames([LOCALE], { type: 'currency' });
  } catch {
    /* older browsers */
  }
  sel.innerHTML = CURRENCIES.map(
    (c) => `<option value="${c}">${c}${names ? ` — ${esc(names.of(c))}` : ''}</option>`,
  ).join('');
  sel.value = 'USD';

  const store = loadStore();
  if (store) {
    Object.entries(store.fields || {}).forEach(([id, v]) => {
      const el = $(id);
      if (el && el.matches('[data-persist]') && typeof v === 'string') el.value = v;
    });
    if (!CURRENCIES.includes(sel.value)) sel.value = 'USD';
    if (store.logo?.dataUrl) logo = store.logo;
    $('clear-saved').classList.remove('hidden');
  }
  $('inv-number').value = store?.nextNumber || 'INV-0001';
  $('inv-issue').value = todayIso();
  $('inv-due').value = todayIso(30);
  items = [newItem()];
  renderItems();
  showLogo();
  updateNextHint();
  update();

  // Helvetica's real character set drives the sanitizer.
  const probe = await PDFDocument.create();
  const f = await probe.embedFont(StandardFonts.Helvetica);
  CHARSET = new Set(f.getCharacterSet());
  update();
})();
