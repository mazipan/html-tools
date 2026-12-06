// SVG Optimizer — sibling module. SVGO (svgo/browser, ~800 KB unminified)
// is loaded with a dynamic import() so Parcel emits it as its own hashed
// chunk and the page shell renders before the optimizer arrives.

const $ = (id) => document.getElementById(id);

// ── 1. Constants & defaults ─────────────────────────────────────────
const PREFS_KEY = 'svg-optimizer:prefs';
const OLD_PREFS_KEY = 'svg-optimizer:opts'; // read once as a fallback
const MAX_FILE = 20 * 1024 * 1024;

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

const DEFAULTS = { precision: 3, multipass: true, pretty: false };
const VIEWS = ['code', 'preview', 'diff'];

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
   onload="steal()">
  <title id="title1">Badge</title>
  <metadata id="metadata5">
    <rdf:RDF>
      <dc:format>image/svg+xml</dc:format>
    </rdf:RDF>
  </metadata>
  <sodipodi:namedview id="base" pagecolor="#ffffff" inkscape:zoom="2.8" />
  <defs id="defs2">
    <linearGradient id="grad1" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" style="stop-color:#8b5cf6;stop-opacity:1" id="stop1" />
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
  <script>document.title = 'scripts in SVG never run here'</script>
</svg>
`;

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

// ── 2. State ────────────────────────────────────────────────────────
const state = {
  passes: { ...PASS_DEFAULTS },
  ...DEFAULTS,
  view: 'code',
  fileStem: '',
  result: null, // { src, out, inBytes, outBytes, gzip }
};
loadPrefs();

let optimize = null; // set once svgo/browser has loaded
const urls = { orig: null, opt: null };

// ── 3. Elements ─────────────────────────────────────────────────────
const els = {
  input: $('input'),
  file: $('file-input'),
  inEditor: $('in-editor'),
  inMeta: $('in-meta'),
  inBadge: $('in-badge'),
  clear: $('btn-clear'),
  precisionWrap: $('precision-wrap'),
  precisionPills: $('precision-pills'),
  multipass: $('opt-multipass'),
  pretty: $('opt-pretty'),
  reset: $('btn-reset'),
  passesCount: $('passes-count'),
  outActions: $('out-actions'),
  loader: $('loader'),
  empty: $('empty'),
  error: $('error'),
  errorWhere: $('error-where'),
  errorMsg: $('error-msg'),
  errorSnippet: $('error-snippet'),
  goto: $('btn-goto'),
  warn: $('warn'),
  output: $('output'),
  previews: $('previews'),
  diff: $('diff'),
  outMeta: $('out-meta'),
  copy: $('btn-copy'),
  download: $('btn-download'),
};

// ── 4. Pure logic ───────────────────────────────────────────────────
function loadPrefs() {
  for (const key of [PREFS_KEY, OLD_PREFS_KEY]) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const saved = JSON.parse(raw) || {};
      if (saved.passes) {
        for (const k of Object.keys(PASS_DEFAULTS))
          if (typeof saved.passes[k] === 'boolean') state.passes[k] = saved.passes[k];
      }
      if (Number.isInteger(saved.precision) && saved.precision >= 0 && saved.precision <= 5)
        state.precision = saved.precision;
      for (const k of ['multipass', 'pretty'])
        if (typeof saved[k] === 'boolean') state[k] = saved[k];
      if (VIEWS.includes(saved.view)) state.view = saved.view;
      else if (saved.diff === true) state.view = 'diff';
      return;
    } catch {}
  }
}
function savePrefs() {
  const { passes, precision, multipass, pretty, view } = state;
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ passes, precision, multipass, pretty, view }));
  } catch {}
}
const isDefault = () =>
  Object.keys(PASS_DEFAULTS).every((k) => state.passes[k] === PASS_DEFAULTS[k]) &&
  Object.keys(DEFAULTS).every((k) => state[k] === DEFAULTS[k]);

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

const enc = new TextEncoder();
const byteLen = (s) => enc.encode(s).length;
const plural = (n, w) => `${n.toLocaleString()} ${w}${n === 1 ? '' : 's'}`;
function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 2 : 1)} kB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}
async function gzipLen(s) {
  if (typeof CompressionStream === 'undefined') return null;
  const stream = new Blob([s]).stream().pipeThrough(new CompressionStream('gzip'));
  return (await new Response(stream).arrayBuffer()).byteLength;
}

// Preview only: an SVG without the SVG namespace won't render in <img>.
function previewable(svg) {
  if (/<svg\b[^>]*\sxmlns\s*=/.test(svg)) return svg;
  return svg.replace(/<svg\b/, '<svg xmlns="http://www.w3.org/2000/svg"');
}

function lineColToPos(text, line, col) {
  const lines = text.split('\n');
  let pos = 0;
  for (let i = 0; i < line - 1 && i < lines.length; i++) pos += lines[i].length + 1;
  return Math.min(text.length, pos + Math.max(0, col - 1));
}
function snippet(text, line, col) {
  const lines = text.split('\n');
  const from = Math.max(1, line - 2);
  const width = String(line + 1).length;
  const out = [];
  for (let n = from; n <= Math.min(lines.length, line + 1); n++) {
    const src = lines[n - 1].replace(/\t/g, ' ');
    out.push(
      `${n === line ? '>' : ' '} ${String(n).padStart(width)} │ ${src.length > 160 ? `${src.slice(0, 157)}…` : src}`,
    );
    if (n === line)
      out.push(`  ${' '.repeat(width)} │ ${' '.repeat(Math.min(Math.max(0, col - 1), 160))}^`);
  }
  return out.join('\n');
}

// Output highlighter: tags, attribute names and values, comments (escaped text in, markup out).
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function highlightSvg(svg) {
  const html = svg.replace(
    /(<!--[\s\S]*?-->)|(<\/?)([\w:.-]+)((?:\s+[\w:.-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'))?)*)(\s*\/?>)|([^<]+)|(<)/g,
    (m, comment, open, name, attrs, close, text, lt) => {
      if (comment) return `<span class="so-comment">${esc(comment)}</span>`;
      if (text !== undefined) return esc(text);
      if (lt) return '&lt;';
      const a = attrs.replace(
        /(\s+)([\w:.-]+)(?:(\s*=\s*)("[^"]*"|'[^']*'))?/g,
        (_, sp, an, eq, val) =>
          `${sp}<span class="json-key">${esc(an)}</span>${eq ? `<span class="json-punct">${esc(eq)}</span><span class="json-string">${esc(val)}</span>` : ''}`,
      );
      return `<span class="json-punct">${esc(open)}</span><span class="so-tag">${esc(name)}</span>${a}<span class="json-punct">${esc(close)}</span>`;
    },
  );
  const lines = html.split('\n');
  if (lines.length === 1) return html;
  const pad = String(lines.length).length;
  return lines
    .map((l, i) => `<span class="line-num">${String(i + 1).padStart(pad)}</span>${l}`)
    .join('\n');
}

// ── 5. Render ───────────────────────────────────────────────────────
const show = (el, on) => el.classList.toggle('hidden', !on);

function renderOptions() {
  for (const cb of document.querySelectorAll('[data-pass]'))
    cb.checked = state.passes[cb.dataset.pass];
  for (const btn of els.precisionPills.querySelectorAll('button')) {
    const on = Number(btn.dataset.val) === state.precision;
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-pressed', String(on));
  }
  document
    .querySelectorAll('[data-view]')
    .forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === state.view)));
  show(els.precisionWrap, state.passes.numbers);
  els.multipass.checked = state.multipass;
  els.pretty.checked = state.pretty;
  const on = Object.values(state.passes).filter(Boolean).length;
  els.passesCount.textContent = `— ${on} of ${Object.keys(PASS_DEFAULTS).length} on`;
  show(els.reset, !isDefault());
}

function setBadge(kind, text) {
  show(els.inBadge, !!kind);
  if (!kind) return;
  els.inBadge.className = `badge badge-${kind}`;
  els.inBadge.textContent = text;
}

function updateInputMeta() {
  const v = els.input.value;
  const caret = els.input.selectionStart ?? 0;
  const before = v.slice(0, caret);
  const ln = before.split('\n').length;
  const col = caret - before.lastIndexOf('\n');
  const parts = [`Ln ${ln}, Col ${col}`];
  if (v) parts.push(plural(v.split('\n').length, 'line'), formatBytes(byteLen(v)));
  els.inMeta.textContent = parts.join(' · ');
}

function setPreview(key, svg) {
  const img = $(key === 'orig' ? 'prev-orig' : 'prev-opt');
  const msg = $(key === 'orig' ? 'prev-orig-msg' : 'prev-opt-msg');
  if (urls[key]) URL.revokeObjectURL(urls[key]);
  urls[key] = null;
  show(msg, false);
  show(img, !!svg);
  if (!svg) {
    img.removeAttribute('src');
    return;
  }
  // <img> renders SVG in "secure static" mode: no scripts, no external loads.
  urls[key] = URL.createObjectURL(new Blob([previewable(svg)], { type: 'image/svg+xml' }));
  img.onerror = () => {
    img.removeAttribute('src');
    show(img, false);
    show(msg, true);
  };
  img.src = urls[key];
}

function renderDiff(origSrc, optSrc) {
  els.diff.replaceChildren();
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
        add('gap', `  ⋯ ${plural(skipped, 'unchanged line')}`);
        skipped = 0;
      }
      add(op === '-' ? 'del' : op === '+' ? 'add' : '', `${op} ${text}`);
    });
    if (skipped) add('gap', `  ⋯ ${plural(skipped, 'unchanged line')}`);
    if (!changed.some(Boolean)) add('gap', 'No differences after formatting.');
  }
  els.diff.appendChild(frag);
}

function showError(where, msg, src, loc) {
  els.errorWhere.textContent = where;
  els.errorMsg.textContent = msg;
  if (loc) {
    els.errorSnippet.textContent = snippet(src, loc.line, loc.col);
    els.goto.onclick = () => revealInInput(lineColToPos(src, loc.line, loc.col));
  }
  show(els.errorSnippet, !!loc);
  show(els.goto, !!loc);
  show(els.error, true);
  show(els.empty, false);
}

let runId = 0;
function run() {
  const id = ++runId;
  const src = els.input.value;
  show(els.clear, src.length > 0);
  updateInputMeta();
  show(els.error, false);
  show(els.warn, false);
  if (!optimize) return; // the loader is showing; run() is called again once SVGO arrives
  if (!src.trim()) {
    state.result = null;
    setBadge(null);
    renderOutput();
    return;
  }
  let out;
  try {
    out = optimize(src, buildConfig()).data;
  } catch (err) {
    state.result = null;
    setBadge('error', 'Invalid SVG');
    renderOutput();
    const reason = String(err?.reason || err?.message || err)
      .split('\n')[0]
      .replace(/^<\w+>:\d+:\d+:\s*/, '');
    const loc = err?.line ? { line: err.line, col: err.column || 1 } : null;
    showError(
      loc ? `Not a valid SVG — line ${loc.line}, column ${loc.col}` : 'Not a valid SVG',
      reason.charAt(0).toUpperCase() + reason.slice(1) + (/[.!?]$/.test(reason) ? '' : '.'),
      src,
      loc,
    );
    return;
  }
  if (!/<svg[\s>/]/i.test(src)) {
    state.result = null;
    setBadge('error', 'No <svg>');
    renderOutput();
    showError(
      'No <svg> element found',
      'The input parsed as XML, but there is no <svg> root to optimize.',
      src,
      null,
    );
    return;
  }
  state.result = { src, out, inBytes: byteLen(src), outBytes: byteLen(out), gzip: null };
  setBadge('done', 'Valid SVG');
  renderOutput();
  Promise.all([gzipLen(src), gzipLen(out)]).then(([ga, gb]) => {
    if (id !== runId || !state.result || ga == null || gb == null) return;
    state.result.gzip = [ga, gb];
    renderStats();
  });
}

function renderWarnings() {
  const r = state.result;
  const notes = [];
  if (r.outBytes > r.inBytes)
    notes.push(
      'The optimized file is larger than the original — keep the original, or turn off Prettify output.',
    );
  if (state.passes.title && /<title[\s>]/i.test(r.src))
    notes.push(
      'Removed <title> — the graphic loses its accessible name. Keep it for meaningful images.',
    );
  if (!state.passes.scripts && /<script[\s>]|\son\w+\s*=/i.test(r.src))
    notes.push(
      'Scripts and event handlers are kept — turn on Remove scripts & event handlers before using this SVG inline.',
    );
  if (state.passes.numbers && state.precision <= 1)
    notes.push(
      `Precision ${state.precision} rounds coordinates hard — compare the previews for shifted or wobbly shapes.`,
    );
  els.warn.replaceChildren(
    ...notes.map((t) => Object.assign(document.createElement('p'), { textContent: t })),
  );
  show(els.warn, notes.length > 0);
}

function renderOutput() {
  const r = state.result;
  show(els.loader, !optimize);
  show(els.outActions, !!r);
  show(els.output, !!r && state.view === 'code');
  show(els.previews, !!r && state.view === 'preview');
  show(els.diff, !!r && state.view === 'diff');
  show(els.empty, !!optimize && !r && els.error.classList.contains('hidden'));
  if (!r) {
    els.output.replaceChildren();
    els.diff.replaceChildren();
    els.outMeta.replaceChildren();
    setPreview('orig', null);
    setPreview('opt', null);
    return;
  }
  renderWarnings();
  if (state.view === 'code') els.output.innerHTML = highlightSvg(r.out);
  else els.output.replaceChildren();
  if (state.view === 'preview') {
    setPreview('orig', r.src);
    setPreview('opt', r.out);
    $('prev-orig-size').textContent = formatBytes(r.inBytes);
    $('prev-opt-size').textContent = formatBytes(r.outBytes);
  }
  if (state.view === 'diff') renderDiff(r.src, r.out);
  renderStats();
}

function renderStats() {
  const r = state.result;
  const saved = r.inBytes - r.outBytes;
  const pct = r.inBytes ? (saved / r.inBytes) * 100 : 0;
  els.outMeta.replaceChildren();
  const add = (text, cls) => {
    const s = document.createElement('span');
    s.textContent = text;
    if (cls) s.className = cls;
    els.outMeta.append(s);
  };
  add(`${formatBytes(r.inBytes)} → ${formatBytes(r.outBytes)}`);
  add(
    `${saved >= 0 ? '−' : '+'}${Math.abs(pct).toFixed(1)}%`,
    saved > 0 ? 'delta-good' : saved < 0 ? 'delta-bad' : 'delta-neutral',
  );
  if (r.gzip) add(`gzip ${formatBytes(r.gzip[0])} → ${formatBytes(r.gzip[1])}`);
}

function revealInInput(pos) {
  const ta = els.input;
  ta.focus();
  ta.setSelectionRange(pos, Math.min(pos + 1, ta.value.length));
  const line = ta.value.slice(0, pos).split('\n').length;
  const lh = Number.parseFloat(getComputedStyle(ta).lineHeight) || 20;
  ta.scrollTop = Math.max(0, (line - 4) * lh);
  updateInputMeta();
}

// ── 6. Events ───────────────────────────────────────────────────────
let timer = 0;
els.input.addEventListener('input', () => {
  clearTimeout(timer);
  timer = setTimeout(run, els.input.value.length > 500000 ? 500 : 200);
});
['keyup', 'click', 'select'].forEach((ev) => els.input.addEventListener(ev, updateInputMeta));
els.input.addEventListener('keydown', (e) => {
  if (e.key === 'Tab' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
    e.preventDefault();
    document.execCommand('insertText', false, '  ');
  }
});

function setInput(text, stem = '') {
  state.fileStem = stem;
  els.input.value = text;
  els.input.scrollTop = 0;
  els.input.setSelectionRange(0, 0);
  clearTimeout(timer);
  run();
}
function loadSample() {
  setInput(SAMPLE, 'badge');
  els.input.focus();
}
$('btn-sample').addEventListener('click', loadSample);
$('btn-sample-2').addEventListener('click', loadSample);
$('btn-open').addEventListener('click', () => els.file.click());
els.clear.addEventListener('click', () => {
  setInput('');
  els.input.focus();
});

async function loadFile(file) {
  if (!file) return;
  if (file.size > MAX_FILE) {
    showError(
      `“${file.name}” is too large`,
      `It's ${formatBytes(file.size)} — files over 20 MB are too big to optimize in the browser.`,
      '',
      null,
    );
    return;
  }
  setInput(await file.text(), file.name.replace(/\.[^.]+$/, ''));
}
els.file.addEventListener('change', () => {
  loadFile(els.file.files[0]);
  els.file.value = '';
});

// Drop a file anywhere on the page.
let dragDepth = 0;
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
document.addEventListener('dragenter', (e) => {
  if (!hasFiles(e)) return;
  dragDepth++;
  els.inEditor.classList.add('so-drop');
});
document.addEventListener('dragleave', (e) => {
  if (!hasFiles(e)) return;
  if (--dragDepth <= 0) {
    dragDepth = 0;
    els.inEditor.classList.remove('so-drop');
  }
});
document.addEventListener('dragover', (e) => {
  if (hasFiles(e)) e.preventDefault();
});
document.addEventListener('drop', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  els.inEditor.classList.remove('so-drop');
  loadFile(e.dataTransfer.files[0]);
});

// Options
for (const cb of document.querySelectorAll('[data-pass]')) {
  cb.addEventListener('change', () => {
    state.passes[cb.dataset.pass] = cb.checked;
    savePrefs();
    renderOptions();
    run();
  });
}
els.precisionPills.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-val]');
  if (!btn) return;
  state.precision = Number(btn.dataset.val);
  savePrefs();
  renderOptions();
  run();
});
els.multipass.addEventListener('change', () => {
  state.multipass = els.multipass.checked;
  savePrefs();
  renderOptions();
  run();
});
els.pretty.addEventListener('change', () => {
  state.pretty = els.pretty.checked;
  savePrefs();
  renderOptions();
  run();
});
els.reset.addEventListener('click', () => {
  state.passes = { ...PASS_DEFAULTS };
  Object.assign(state, DEFAULTS);
  savePrefs();
  renderOptions();
  run();
});
document.querySelectorAll('[data-view]').forEach((b) =>
  b.addEventListener('click', () => {
    if (state.view === b.dataset.view) return;
    state.view = b.dataset.view;
    savePrefs();
    renderOptions();
    if (state.result) renderOutput();
  }),
);

// Output actions
function flash(btn, text = '✓ Copied!') {
  const orig = btn.innerHTML;
  btn.textContent = text;
  setTimeout(() => {
    btn.innerHTML = orig;
  }, 1500);
}
async function copyOutput() {
  if (!state.result) return;
  try {
    await navigator.clipboard.writeText(state.result.out);
    flash(els.copy);
  } catch {
    flash(els.copy, 'Copy failed');
  }
}
els.copy.addEventListener('click', copyOutput);
els.download.addEventListener('click', () => {
  if (!state.result) return;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([state.result.out], { type: 'image/svg+xml' }));
  a.download = `${state.fileStem || 'svg-optimizer'}.min.svg`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

// Ctrl/⌘+Enter: optimize now (skip the debounce) and copy the result.
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    e.preventDefault();
    clearTimeout(timer);
    run();
    copyOutput();
  }
});

// ── 7. Init ─────────────────────────────────────────────────────────
renderOptions();
updateInputMeta();
import('svgo/browser')
  .then((mod) => {
    optimize = mod.optimize;
    show(els.loader, false);
    run();
  })
  .catch((err) => {
    show(els.loader, false);
    showError(
      'Could not load the optimizer',
      `${err?.message || err} — check your connection and reload the page.`,
      '',
      null,
    );
  });
