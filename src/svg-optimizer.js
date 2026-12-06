// SVG Optimizer — sibling module. SVGO (svgo/browser, ~800 KB unminified)
// is loaded with a dynamic import() so Parcel emits it as its own hashed
// chunk and the page shell renders before the optimizer arrives.

const $ = (id) => document.getElementById(id);
const inputEl = $('input');
const outputEl = $('output');
const fileInput = $('file-input');
const errorBar = $('error-bar');
const loaderEl = $('loader');
const statsEl = $('stats');
const previewsEl = $('previews');
const diffSection = $('diff-section');
const diffEl = $('diff');
const diffNote = $('diff-note');
const btnSample = $('btn-sample');
const btnOpen = $('btn-open');
const btnClear = $('btn-clear');
const btnCopy = $('btn-copy');
const btnDownload = $('btn-download');
const optMultipass = $('opt-multipass');
const optPretty = $('opt-pretty');
const optDiff = $('opt-diff');
const precisionWrap = $('precision-wrap');
const precisionPills = $('precision-pills');

const STORE_KEY = 'svg-optimizer:opts';

// Plugins in SVGO's preset-default order (plus a few opt-in extras), each
// tagged with the UI pass that enables it. Order matters: SVGO runs them
// sequentially and later plugins assume earlier ones already ran.
const PLUGINS = [
  ['removeScripts', 'scripts'],
  ['removeDoctype', 'meta'],
  ['removeXMLProcInst', 'meta'],
  ['removeComments', 'comments'],
  ['removeDeprecatedAttrs', 'clean'],
  ['removeMetadata', 'meta'],
  ['removeEditorsNSData', 'meta'],
  ['cleanupAttrs', 'clean'],
  ['mergeStyles', 'clean'],
  ['inlineStyles', 'clean'],
  ['minifyStyles', 'clean'],
  ['cleanupIds', 'ids'],
  ['removeUselessDefs', 'empty'],
  ['cleanupNumericValues', 'numbers'],
  ['convertColors', 'clean'],
  ['removeUnknownsAndDefaults', 'clean'],
  ['removeNonInheritableGroupAttrs', 'clean'],
  ['removeUselessStrokeAndFill', 'clean'],
  ['cleanupEnableBackground', 'clean'],
  ['removeHiddenElems', 'hidden'],
  ['removeEmptyText', 'empty'],
  ['convertShapeToPath', 'shapes'],
  ['convertEllipseToCircle', 'shapes'],
  ['moveElemsAttrsToGroup', 'collapse'],
  ['moveGroupAttrsToElems', 'collapse'],
  ['collapseGroups', 'collapse'],
  ['convertPathData', 'numbers'],
  ['convertTransform', 'numbers'],
  ['removeEmptyAttrs', 'empty'],
  ['removeEmptyContainers', 'empty'],
  ['mergePaths', 'numbers'],
  ['removeUnusedNS', 'meta'],
  ['sortAttrs', 'clean'],
  ['sortDefsChildren', 'clean'],
  ['removeDesc', 'meta'],
  ['removeTitle', 'title'],
  ['removeDimensions', 'dimensions'],
];

const PASS_DEFAULTS = {
  meta: true,
  comments: true,
  empty: true,
  hidden: true,
  collapse: true,
  numbers: true,
  ids: true,
  shapes: true,
  clean: true,
  scripts: true,
  title: false,
  dimensions: false,
};

const state = {
  passes: { ...PASS_DEFAULTS },
  precision: 3,
  multipass: true,
  pretty: false,
  diff: false,
};

try {
  const saved = JSON.parse(localStorage.getItem(STORE_KEY) || '{}');
  if (saved.passes) {
    for (const k of Object.keys(PASS_DEFAULTS)) {
      if (typeof saved.passes[k] === 'boolean') state.passes[k] = saved.passes[k];
    }
  }
  if (Number.isInteger(saved.precision) && saved.precision >= 0 && saved.precision <= 5)
    state.precision = saved.precision;
  for (const k of ['multipass', 'pretty', 'diff']) {
    if (typeof saved[k] === 'boolean') state[k] = saved[k];
  }
} catch {
  /* ignore corrupt storage */
}

function saveState() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(state));
  } catch {
    /* storage unavailable */
  }
}

const SAMPLE = `<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<!-- Created with Inkscape (http://www.inkscape.org/) -->
<svg
   xmlns:dc="http://purl.org/dc/elements/1.1/"
   xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"
   xmlns:sodipodi="http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd"
   xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape"
   xmlns="http://www.w3.org/2000/svg"
   width="120.00000"
   height="120.00000"
   viewBox="0 0 120 120"
   version="1.1"
   id="svg8"
   inkscape:version="1.3 (0e150ed6c4, 2023-07-21)"
   sodipodi:docname="badge.svg"
   onload="alert('scripts in SVG never run here')">
  <title id="title1">Badge</title>
  <metadata id="metadata5">
    <rdf:RDF>
      <dc:format>image/svg+xml</dc:format>
    </rdf:RDF>
  </metadata>
  <sodipodi:namedview id="base" pagecolor="#ffffff" inkscape:zoom="2.8" />
  <defs id="defs2">
    <linearGradient id="grad1" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" style="stop-color:#6366f1;stop-opacity:1" id="stop1" />
      <stop offset="1" style="stop-color:#ec4899;stop-opacity:1" id="stop2" />
    </linearGradient>
    <linearGradient id="unused-gradient">
      <stop offset="0" stop-color="#000000" />
    </linearGradient>
  </defs>
  <g id="layer1" inkscape:label="Layer 1" inkscape:groupmode="layer">
    <g id="g10">
      <rect id="rect1" x="10.000000" y="10.000000" width="100.000000" height="100.000000" rx="24.000000" ry="24.000000" fill="url(#grad1)" />
    </g>
    <g id="empty-group"></g>
    <circle id="hidden-circle" cx="60" cy="60" r="40" style="display:none" fill="#ff0000" />
    <path id="path12" d="M 38.123456,62.987654 L 52.000001,76.500000 L 82.345678,44.111111" fill="none" stroke="#FFFFFF" stroke-width="10.000000" stroke-linecap="round" stroke-linejoin="round" />
  </g>
  <script>alert('scripts in SVG never run here')</script>
</svg>
`;

let optimize = null; // set once svgo/browser has loaded
let fileName = 'image.svg';
let urls = { orig: null, opt: null };

// ---------------------------------------------------------------------------
// Helpers

const enc = new TextEncoder();
const byteLen = (s) => enc.encode(s).length;

function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 2 : 1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

async function gzipLen(s) {
  if (typeof CompressionStream === 'undefined') return null;
  const stream = new Blob([s]).stream().pipeThrough(new CompressionStream('gzip'));
  const buf = await new Response(stream).arrayBuffer();
  return buf.byteLength;
}

function showError(msg) {
  errorBar.textContent = msg;
  errorBar.classList.toggle('hidden', !msg);
}

function buildConfig() {
  const plugins = [];
  for (const [name, pass] of PLUGINS) {
    if (!state.passes[pass]) continue;
    if (name === 'cleanupIds') plugins.push({ name, params: { remove: true, minify: true } });
    else plugins.push(name);
  }
  const cfg = {
    multipass: state.multipass,
    plugins,
    js2svg: state.pretty ? { pretty: true, indent: 2 } : { pretty: false },
  };
  if (state.passes.numbers) cfg.floatPrecision = state.precision;
  return cfg;
}

// Preview only: an SVG without the SVG namespace won't render in <img>.
function previewable(svg) {
  if (/<svg\b[^>]*\sxmlns\s*=/.test(svg)) return svg;
  return svg.replace(/<svg\b/, '<svg xmlns="http://www.w3.org/2000/svg"');
}

function setPreview(key, svg) {
  const img = $(key === 'orig' ? 'prev-orig' : 'prev-opt');
  const msg = $(key === 'orig' ? 'prev-orig-msg' : 'prev-opt-msg');
  if (urls[key]) URL.revokeObjectURL(urls[key]);
  urls[key] = null;
  msg.classList.add('hidden');
  if (!svg) {
    img.removeAttribute('src');
    return;
  }
  // <img> renders SVG in "secure static" mode: no scripts, no external loads.
  urls[key] = URL.createObjectURL(new Blob([previewable(svg)], { type: 'image/svg+xml' }));
  img.onerror = () => {
    img.removeAttribute('src');
    msg.classList.remove('hidden');
  };
  img.src = urls[key];
}

// ---------------------------------------------------------------------------
// Line diff (LCS) — both sides pretty-printed by SVGO first so lines align.

const MAX_DIFF_CELLS = 4_000_000;

function lineDiff(a, b) {
  // Trim common prefix / suffix to keep the DP table small.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const A = a.slice(start, endA);
  const B = b.slice(start, endB);
  const n = A.length;
  const m = B.length;
  if ((n + 1) * (m + 1) > MAX_DIFF_CELLS) return null;
  const w = m + 1;
  const dp = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * w + j] =
        A[i] === B[j]
          ? dp[(i + 1) * w + j + 1] + 1
          : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
    }
  }
  const ops = [];
  for (let k = 0; k < start; k++) ops.push([' ', a[k]]);
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (A[i] === B[j]) {
      ops.push([' ', A[i]]);
      i++;
      j++;
    } else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) ops.push(['-', A[i++]]);
    else ops.push(['+', B[j++]]);
  }
  while (i < n) ops.push(['-', A[i++]]);
  while (j < m) ops.push(['+', B[j++]]);
  for (let k = endA; k < a.length; k++) ops.push([' ', a[k]]);
  return ops;
}

function renderDiff(origSrc, optSrc) {
  diffEl.replaceChildren();
  let left;
  let right;
  try {
    const fmt = { plugins: [], js2svg: { pretty: true, indent: 2 } };
    left = optimize(origSrc, fmt).data.split('\n');
    right = optimize(optSrc, fmt).data.split('\n');
  } catch {
    return;
  }
  const ops = lineDiff(left, right);
  const frag = document.createDocumentFragment();
  const add = (cls, text) => {
    const div = document.createElement('div');
    div.className = `so-diff-line ${cls}`;
    div.textContent = text; // never innerHTML — the SVG text is untrusted
    frag.appendChild(div);
  };
  if (!ops) {
    add('gap', 'File too large for a line diff.');
  } else {
    // Collapse long unchanged runs to 3 lines of context around changes.
    const CONTEXT = 3;
    const changed = ops.map((o) => o[0] !== ' ');
    const near = (idx) => {
      for (let d = -CONTEXT; d <= CONTEXT; d++) if (changed[idx + d]) return true;
      return false;
    };
    let skipped = 0;
    ops.forEach(([op, text], idx) => {
      if (op === ' ' && !near(idx)) {
        skipped++;
        return;
      }
      if (skipped) {
        add('gap', `  ⋯ ${skipped} unchanged line${skipped === 1 ? '' : 's'}`);
        skipped = 0;
      }
      add(op === '-' ? 'del' : op === '+' ? 'add' : '', `${op} ${text}`);
    });
    if (skipped) add('gap', `  ⋯ ${skipped} unchanged line${skipped === 1 ? '' : 's'}`);
    if (!changed.some(Boolean)) add('gap', 'No differences after formatting.');
  }
  diffEl.appendChild(frag);
}

// ---------------------------------------------------------------------------
// Main run

let runId = 0;

function resetOutput() {
  outputEl.value = '';
  statsEl.classList.add('hidden');
  previewsEl.classList.add('hidden');
  diffSection.classList.add('hidden');
  setPreview('orig', null);
  setPreview('opt', null);
}

function updateButtons() {
  btnClear.classList.toggle('hidden', !inputEl.value);
  const hasOut = !!outputEl.value;
  btnCopy.classList.toggle('hidden', !hasOut);
  btnDownload.classList.toggle('hidden', !hasOut);
}

async function run() {
  const id = ++runId;
  const src = inputEl.value;
  showError('');
  if (!optimize) {
    updateButtons();
    return;
  }
  if (!src.trim()) {
    resetOutput();
    updateButtons();
    return;
  }
  let out;
  try {
    out = optimize(src, buildConfig()).data;
  } catch (err) {
    resetOutput();
    const msg = String(err?.message || err).split('\n')[0];
    showError(`Not a valid SVG: ${msg}`);
    setPreview('orig', null);
    updateButtons();
    return;
  }
  outputEl.value = out;

  const a = byteLen(src);
  const b = byteLen(out);
  const saved = a - b;
  const pct = a ? (saved / a) * 100 : 0;
  $('st-orig').textContent = formatBytes(a);
  $('st-opt').textContent = formatBytes(b);
  $('st-saved').textContent = saved >= 0 ? formatBytes(saved) : `+${formatBytes(-saved)}`;
  const pctEl = $('st-pct');
  pctEl.textContent = `${saved >= 0 ? '−' : '+'}${Math.abs(pct).toFixed(1)}%`;
  pctEl.className = saved > 0 ? 'delta-good' : saved < 0 ? 'delta-bad' : 'delta-neutral';
  statsEl.classList.remove('hidden');

  setPreview('orig', src);
  setPreview('opt', out);
  previewsEl.classList.remove('hidden');
  diffSection.classList.remove('hidden');
  if (state.diff) renderDiff(src, out);
  updateButtons();

  const [ga, gb] = await Promise.all([gzipLen(src), gzipLen(out)]);
  if (id !== runId) return;
  if (ga != null && gb != null) {
    $('st-gzip').textContent = `${formatBytes(ga)} → ${formatBytes(gb)}`;
    $('st-gzip-wrap').classList.remove('hidden');
  }
}

let timer = 0;
function scheduleRun() {
  clearTimeout(timer);
  timer = setTimeout(run, 200);
}

// ---------------------------------------------------------------------------
// Options UI

function syncUI() {
  for (const cb of document.querySelectorAll('[data-pass]'))
    cb.checked = state.passes[cb.dataset.pass];
  for (const btn of precisionPills.querySelectorAll('button')) {
    const on = Number(btn.dataset.val) === state.precision;
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-pressed', String(on));
  }
  precisionWrap.classList.toggle('hidden', !state.passes.numbers);
  optMultipass.checked = state.multipass;
  optPretty.checked = state.pretty;
  optDiff.checked = state.diff;
  diffEl.classList.toggle('hidden', !state.diff);
  diffNote.classList.toggle('hidden', !state.diff);
}

for (const cb of document.querySelectorAll('[data-pass]')) {
  cb.addEventListener('change', () => {
    state.passes[cb.dataset.pass] = cb.checked;
    saveState();
    syncUI();
    run();
  });
}
precisionPills.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-val]');
  if (!btn) return;
  state.precision = Number(btn.dataset.val);
  saveState();
  syncUI();
  run();
});
optMultipass.addEventListener('change', () => {
  state.multipass = optMultipass.checked;
  saveState();
  run();
});
optPretty.addEventListener('change', () => {
  state.pretty = optPretty.checked;
  saveState();
  run();
});
optDiff.addEventListener('change', () => {
  state.diff = optDiff.checked;
  saveState();
  syncUI();
  if (state.diff && outputEl.value) renderDiff(inputEl.value, outputEl.value);
});

// ---------------------------------------------------------------------------
// Input: typing, file open / drop

inputEl.addEventListener('input', scheduleRun);

function loadFile(file) {
  if (!file) return;
  if (file.size > 20 * 1024 * 1024) {
    showError('That file is larger than 20 MB — too big to optimize in the browser.');
    return;
  }
  file.text().then((text) => {
    inputEl.value = text;
    fileName = file.name || 'image.svg';
    run();
  });
}

btnOpen.addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => {
  loadFile(fileInput.files[0]);
  fileInput.value = '';
});
for (const evt of ['dragenter', 'dragover']) {
  inputEl.addEventListener(evt, (e) => {
    if (!e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    inputEl.classList.add('dragover');
  });
}
for (const evt of ['dragleave', 'drop']) {
  inputEl.addEventListener(evt, () => inputEl.classList.remove('dragover'));
}
inputEl.addEventListener('drop', (e) => {
  const file = e.dataTransfer?.files?.[0];
  if (!file) return;
  e.preventDefault();
  loadFile(file);
});

// ---------------------------------------------------------------------------
// Actions

btnSample.addEventListener('click', () => {
  inputEl.value = SAMPLE;
  fileName = 'badge.svg';
  run();
});

btnClear.addEventListener('click', () => {
  inputEl.value = '';
  fileName = 'image.svg';
  run();
  inputEl.focus();
});

btnCopy.addEventListener('click', async () => {
  const label = btnCopy.querySelector('span');
  try {
    await navigator.clipboard.writeText(outputEl.value);
    label.textContent = 'Copied!';
  } catch {
    outputEl.select();
    label.textContent = 'Press Ctrl+C';
  }
  setTimeout(() => {
    label.textContent = 'Copy';
  }, 1500);
});

btnDownload.addEventListener('click', () => {
  const stem = fileName.replace(/\.svg$/i, '') || 'image';
  const url = URL.createObjectURL(new Blob([outputEl.value], { type: 'image/svg+xml' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `${stem}.min.svg`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

// ---------------------------------------------------------------------------
// Init

syncUI();
inputEl.value = SAMPLE;
fileName = 'badge.svg';
updateButtons();

import('svgo/browser')
  .then((mod) => {
    optimize = mod.optimize;
    loaderEl.classList.add('hidden');
    run();
  })
  .catch((err) => {
    loaderEl.classList.add('hidden');
    showError(`Could not load the optimizer: ${err?.message || err}`);
  });
