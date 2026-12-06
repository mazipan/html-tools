import { dump, loadAll } from 'js-yaml';

const STORE_KEY = 'yaml-formatter:prefs';

const SAMPLE = `# Service config — comments are dropped on re-emit
service:   checkout-api
version: "2.4.1"
replicas: 3
labels: {team: payments, tier: backend,   env: production}
ports: [8080, 9090]
env:
    - name: LOG_LEVEL
      value: info
    - name: FEATURE_FLAGS
      value: "new-cart,fast-pay"
defaults: &defaults
  timeout: 30
  retries: 2
upstreams:
  inventory:
    <<: *defaults
    url: http://inventory.internal:8080
  pricing:
    <<: *defaults
    url: http://pricing.internal:8080
    timeout: 10
description: >
  Handles cart checkout, payment capture and order confirmation
  for every storefront.
---
# Second document
kind: ConfigMap
metadata: {name: checkout-api, namespace: shop}
data:
  enabled: true
  regions: [sg, id, my, th]
`;

const $ = (id) => document.getElementById(id);
const inputEl = $('input');
const outputEl = $('output');
const quoteEl = $('quotes');
const widthEl = $('line-width');
const sortEl = $('sort-keys');
const flowEl = $('flow-arrays');
const refsEl = $('keep-refs');
const indentBtns = [...document.querySelectorAll('[data-indent]')];

let indent = 2;
let timer;
let lastError = null;

// ── Preferences ──────────────────────────────────────────────────────
try {
  const p = JSON.parse(localStorage.getItem(STORE_KEY) || '{}');
  if (p.indent === 2 || p.indent === 4) indent = p.indent;
  if (['single', 'double', 'always-single', 'always-double'].includes(p.quotes))
    quoteEl.value = p.quotes;
  if (['60', '80', '100', '120', '-1'].includes(p.width)) widthEl.value = p.width;
  if (typeof p.sort === 'boolean') sortEl.checked = p.sort;
  if (typeof p.flow === 'boolean') flowEl.checked = p.flow;
  if (typeof p.refs === 'boolean') refsEl.checked = p.refs;
} catch {
  /* ignore corrupt prefs */
}
function savePrefs() {
  try {
    localStorage.setItem(
      STORE_KEY,
      JSON.stringify({
        indent,
        quotes: quoteEl.value,
        width: widthEl.value,
        sort: sortEl.checked,
        flow: flowEl.checked,
        refs: refsEl.checked,
      }),
    );
  } catch {
    /* storage unavailable */
  }
}

// ── Flow style for short arrays ──────────────────────────────────────
// js-yaml only offers a depth-based flowLevel, so short scalar-only arrays are
// swapped for unique placeholder strings before dumping, then each placeholder
// is replaced with the array's flow-style dump ([a, b, c]).
const FLOW_MAX = 60;
const isScalar = (v) => v === null || ['string', 'number', 'boolean'].includes(typeof v);

function swapShortArrays(value, opts, table, nonce, seen = new Map()) {
  if (Array.isArray(value)) {
    if (value.length && value.every(isScalar)) {
      const flow = dump(value, { ...opts, flowLevel: 0, lineWidth: -1 }).trim();
      if (flow.length <= FLOW_MAX && !flow.includes('\n')) {
        const key = `__yf${nonce}_${table.length}__`;
        table.push(flow);
        return key;
      }
    }
  } else if (!value || typeof value !== 'object' || value instanceof Date) {
    return value;
  }
  if (seen.has(value)) return seen.get(value);
  const out = Array.isArray(value) ? [] : {};
  seen.set(value, out);
  for (const k of Object.keys(value)) out[k] = swapShortArrays(value[k], opts, table, nonce, seen);
  return out;
}

function dumpDoc(doc, opts) {
  if (!flowEl.checked) return dump(doc, opts);
  const table = [];
  const nonce = Math.random().toString(36).slice(2, 8);
  const swapped = swapShortArrays(doc, opts, table, nonce);
  let text = dump(swapped, opts);
  if (table.length) {
    // Placeholders may come back quoted when "Always quote" is on — drop those quotes too.
    const re = new RegExp(`(['"]?)__yf${nonce}_(\\d+)__\\1`, 'g');
    text = text.replace(re, (_, _q, i) => table[Number(i)]);
  }
  return text;
}

function dumpOptions() {
  const q = quoteEl.value;
  return {
    indent,
    sortKeys: sortEl.checked,
    lineWidth: Number(widthEl.value),
    noRefs: !refsEl.checked,
    quotingType: q.endsWith('double') ? '"' : "'",
    forceQuotes: q.startsWith('always'),
  };
}

// With indent > 2, js-yaml puts a lone "-" on its own line before a nested
// mapping/sequence. Fold it back onto the item line ("-   key: v"), padding the
// dash so the item's remaining lines stay aligned at the same column.
function fixDashes(text, n) {
  if (n <= 2) return text;
  const lines = text.split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    // A line made only of spaces and dashes, ending in "-", whose next line is
    // indented exactly n past that last dash.
    while (/^[ -]*-$/.test(line) && i + 1 < lines.length) {
      const next = lines[i + 1];
      const want = line.length - 1 + n;
      if (next.length <= want || next.slice(0, want).trim() !== '' || next[want] === ' ') break;
      line = `${line}${' '.repeat(n - 1)}${next.slice(want)}`;
      i++;
    }
    out.push(line);
  }
  return out.join('\n');
}

// Rough count of comments (# at line start or after whitespace, outside quotes).
function countComments(src) {
  let n = 0;
  for (const line of src.split('\n')) {
    let q = '';
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (q) {
        if (c === q) q = '';
        continue;
      }
      if ((c === '"' || c === "'") && (i === 0 || /[\s:[{,-]/.test(line[i - 1]))) q = c;
      else if (c === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
        n++;
        break;
      }
    }
  }
  return n;
}

// ── Main ─────────────────────────────────────────────────────────────
function run() {
  const src = inputEl.value;
  lastError = null;
  $('error').classList.add('hidden');
  $('warn').classList.add('hidden');
  $('btn-clear').classList.toggle('hidden', !src);
  if (!src.trim()) {
    setOutput('');
    setBadge('');
    $('status').textContent = '';
    return;
  }
  const t0 = performance.now();
  let docs;
  try {
    docs = loadAll(src);
  } catch (e) {
    showError(e);
    return;
  }
  try {
    const opts = dumpOptions();
    const parts = docs.map((d) =>
      d === undefined ? '' : fixDashes(dumpDoc(d, opts), opts.indent),
    );
    const out = parts.length > 1 ? parts.map((p) => `---\n${p}`).join('') : parts[0] || '';
    setOutput(out.replace(/\n$/, ''));
    setBadge('valid');
    const ms = Math.max(1, Math.round(performance.now() - t0));
    const lines = out ? out.replace(/\n$/, '').split('\n').length : 0;
    $('status').textContent =
      `${docs.length} document${docs.length === 1 ? '' : 's'} · ${lines.toLocaleString()} line${lines === 1 ? '' : 's'} · ${out.length.toLocaleString()} chars (input ${src.length.toLocaleString()}) · ${ms} ms`;
    const comments = countComments(src);
    if (comments) {
      $('warn').textContent =
        `${comments} comment${comments === 1 ? '' : 's'} in the input ${comments === 1 ? 'is' : 'are'} not kept in the output — YAML comments aren't part of the data model, so they're lost on re-emit.`;
      $('warn').classList.remove('hidden');
    }
  } catch (e) {
    showError(e);
  }
}

function showError(e) {
  setOutput('');
  setBadge('invalid');
  $('status').textContent = '';
  const mark = e && e.mark;
  const reason = (e && (e.reason || e.message)) || String(e);
  lastError = mark ? { line: mark.line, column: mark.column } : null;
  $('error-msg').textContent = mark
    ? `Line ${mark.line + 1}, column ${mark.column + 1}: ${reason}`
    : reason.split('\n')[0];
  $('error-snippet').textContent = (mark && mark.snippet) || '';
  $('error-snippet').classList.toggle('hidden', !(mark && mark.snippet));
  $('btn-goto').classList.toggle('hidden', !mark);
  $('error').classList.remove('hidden');
}

function setBadge(state) {
  const b = $('badge');
  b.className = `badge ${state === 'valid' ? 'badge-done' : 'badge-error'}${state ? '' : ' hidden'}`;
  b.textContent = state === 'valid' ? 'Valid YAML' : 'Invalid YAML';
}

function setOutput(text) {
  outputEl.value = text;
  $('btn-copy').classList.toggle('hidden', !text);
  $('btn-download').classList.toggle('hidden', !text);
}

function gotoError() {
  if (!lastError) return;
  const lines = inputEl.value.split('\n');
  let pos = 0;
  for (let i = 0; i < lastError.line && i < lines.length; i++) pos += lines[i].length + 1;
  const lineLen = (lines[lastError.line] || '').length;
  inputEl.focus();
  inputEl.setSelectionRange(pos, pos + lineLen);
  // Scroll the textarea so the error line is roughly centred.
  const lh = parseFloat(getComputedStyle(inputEl).lineHeight) || 20;
  inputEl.scrollTop = Math.max(0, lastError.line * lh - inputEl.clientHeight / 2);
}

function setIndent(n) {
  indent = n;
  indentBtns.forEach((b) => {
    const on = Number(b.dataset.indent) === n;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
  });
}

// ── Wiring ───────────────────────────────────────────────────────────
indentBtns.forEach((b) =>
  b.addEventListener('click', () => {
    setIndent(Number(b.dataset.indent));
    savePrefs();
    run();
  }),
);
for (const el of [quoteEl, widthEl, sortEl, flowEl, refsEl]) {
  el.addEventListener('change', () => {
    savePrefs();
    run();
  });
}
$('btn-sample').addEventListener('click', () => {
  inputEl.value = SAMPLE;
  run();
});
$('btn-clear').addEventListener('click', () => {
  inputEl.value = '';
  run();
  inputEl.focus();
});
$('btn-open').addEventListener('click', () => $('file').click());
$('file').addEventListener('change', async (e) => {
  const f = e.target.files && e.target.files[0];
  if (!f) return;
  inputEl.value = await f.text();
  e.target.value = '';
  run();
});
$('btn-goto').addEventListener('click', gotoError);
inputEl.addEventListener('input', () => {
  clearTimeout(timer);
  timer = setTimeout(run, 250);
});
inputEl.addEventListener('keydown', (e) => {
  if (e.key === 'Tab' && !e.shiftKey) {
    // YAML forbids tabs for indentation — insert spaces instead.
    e.preventDefault();
    inputEl.setRangeText(' '.repeat(indent), inputEl.selectionStart, inputEl.selectionEnd, 'end');
    inputEl.dispatchEvent(new Event('input'));
  }
});
$('btn-copy').addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  try {
    await navigator.clipboard.writeText(outputEl.value);
    const old = btn.innerHTML;
    btn.textContent = '✓ Copied';
    setTimeout(() => {
      btn.innerHTML = old;
    }, 1200);
  } catch {
    /* clipboard blocked */
  }
});
$('btn-download').addEventListener('click', () => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([`${outputEl.value}\n`], { type: 'application/yaml' }));
  a.download = 'formatted.yaml';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

setIndent(indent);
run();
