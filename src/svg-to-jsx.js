// SVG to JSX — sibling module. The optional SVGO pass is loaded on first
// use with a dynamic import('svgo/browser'), so Parcel emits it as its own
// hashed chunk (shared with svg-optimizer) instead of fetching it from a CDN.

const $ = (id) => document.getElementById(id);

// ── 1. Constants & defaults ─────────────────────────────────────────
const PREFS_KEY = 'svg-to-jsx:prefs';
const DEFAULTS = {
  wrap: true,
  name: 'MyIcon',
  spread: true,
  removeComments: true,
  svgo: false,
  view: 'code',
};
const MAX_FILE = 20 * 1024 * 1024;

const SAMPLE = `<?xml version="1.0" encoding="UTF-8"?>
<!-- Generator: Inkscape 1.3 -->
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"
     xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape"
     width="48" height="48" viewBox="0 0 48 48" class="icon icon-bell"
     role="img" aria-labelledby="bell-title" data-icon="bell" inkscape:version="1.3">
  <title id="bell-title">Notifications</title>
  <defs>
    <linearGradient id="bell-fill" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#8b5cf6"/>
      <stop offset="1" stop-color="#ec4899"/>
    </linearGradient>
  </defs>
  <!-- bell body -->
  <path fill="url(#bell-fill)" fill-rule="evenodd" clip-rule="evenodd"
        style="stroke: #ffffff; stroke-width: 1.5; stroke-linejoin: round"
        d="M24 6a12 12 0 0 0-12 12v8l-4 6h32l-4-6v-8A12 12 0 0 0 24 6Z"/>
  <circle cx="24" cy="38" r="4" fill="#ec4899" onclick="ring()"/>
  <use xlink:href="#badge" x="30" y="4"/>
  <text x="40" y="12" font-size="8" text-anchor="middle" fill="#fff">{3}</text>
</svg>
`;

// Attributes React names differently. Anything else with a hyphen or a
// colon is camelCased (stroke-width → strokeWidth, xml:space → xmlSpace).
const ATTR_REMAP = {
  class: 'className',
  for: 'htmlFor',
  tabindex: 'tabIndex',
  'xlink:href': 'href', // React 16+ accepts href on <use>/<image>; xlink:href is deprecated in SVG 2
};
const STRIP_ATTRS = new Set(['xmlns', 'version', 'xml:space']);
// Editor namespaces: their elements and attributes mean nothing in React.
const EDITOR_NS = /^(sodipodi|inkscape|sketch|serif|figma|illustrator|i|x|a|graph|dc|cc|rdf)$/;

// ── 2. State ────────────────────────────────────────────────────────
const state = { ...DEFAULTS, ...loadPrefs(), fileStem: '', result: null };
let optimize = null; // svgo/browser's optimize, once loaded
let svgoLoading = null;
let previewUrl = null;

// ── 3. Elements ─────────────────────────────────────────────────────
const els = {
  input: $('input'),
  file: $('file-input'),
  inEditor: $('in-editor'),
  inMeta: $('in-meta'),
  inBadge: $('in-badge'),
  clear: $('btn-clear'),
  wrap: $('opt-wrap'),
  name: $('opt-name'),
  nameWrap: $('name-wrap'),
  spread: $('opt-spread'),
  spreadWrap: $('spread-wrap'),
  comments: $('opt-comments'),
  svgo: $('opt-svgo'),
  reset: $('btn-reset'),
  outTitle: $('out-title'),
  outActions: $('out-actions'),
  dlExt: $('dl-ext'),
  loader: $('loader'),
  empty: $('empty'),
  error: $('error'),
  errorWhere: $('error-where'),
  errorMsg: $('error-msg'),
  errorSnippet: $('error-snippet'),
  goto: $('btn-goto'),
  warn: $('warn'),
  output: $('output'),
  preview: $('preview'),
  previewImg: $('preview-img'),
  previewMsg: $('preview-msg'),
  outMeta: $('out-meta'),
  copy: $('btn-copy'),
  download: $('btn-download'),
};

// ── 4. Pure logic ───────────────────────────────────────────────────
function loadPrefs() {
  try {
    const saved = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') || {};
    const out = {};
    for (const k of ['wrap', 'spread', 'removeComments', 'svgo'])
      if (typeof saved[k] === 'boolean') out[k] = saved[k];
    if (typeof saved.name === 'string' && saved.name) out.name = saved.name.slice(0, 80);
    if (saved.view === 'code' || saved.view === 'preview') out.view = saved.view;
    return out;
  } catch {
    return {};
  }
}
function savePrefs() {
  const { wrap, name, spread, removeComments, svgo, view } = state;
  try {
    localStorage.setItem(
      PREFS_KEY,
      JSON.stringify({ wrap, name, spread, removeComments, svgo, view }),
    );
  } catch {}
}
const isDefault = () =>
  ['wrap', 'name', 'spread', 'removeComments', 'svgo'].every((k) => state[k] === DEFAULTS[k]);

// "my-icon 2" → "MyIcon2"; must start with an uppercase letter to be a component.
function componentName(raw) {
  const words = String(raw).match(/[A-Za-z0-9]+/g) || [];
  let name = words.map((w) => w[0].toUpperCase() + w.slice(1)).join('');
  if (!name) return 'MyIcon';
  if (/^[0-9]/.test(name)) name = `Svg${name}`;
  return name;
}

const camel = (s) => s.replace(/[-:]([a-z])/g, (_, c) => c.toUpperCase());

function jsxAttrName(name) {
  if (name in ATTR_REMAP) return ATTR_REMAP[name];
  if (name.startsWith('data-') || name.startsWith('aria-')) return name; // React keeps these hyphenated
  return camel(name);
}

// Split "a: b; c: url(data:x;y)" on top-level semicolons only.
function splitDeclarations(css) {
  const out = [];
  let depth = 0;
  let quote = '';
  let buf = '';
  for (const ch of css) {
    if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (ch === ';' && depth === 0) {
      out.push(buf);
      buf = '';
      continue;
    }
    buf += ch;
  }
  out.push(buf);
  return out.map((s) => s.trim()).filter(Boolean);
}

// style="stroke-width: 2; --x: 1" → [['strokeWidth', '2'], ["'--x'", '1']]
// Only real CSS property names become object keys; anything else could break out
// of the generated code, so it is dropped (and reported) instead.
const CSS_PROP = /^-{0,2}[A-Za-z][A-Za-z0-9-]*$/;

function styleEntries(css, dropped) {
  const entries = [];
  for (const decl of splitDeclarations(css.replace(/\/\*[\s\S]*?\*\//g, ''))) {
    const i = decl.indexOf(':');
    if (i < 1) continue;
    const prop = decl.slice(0, i).trim();
    const value = decl.slice(i + 1).trim();
    if (!CSS_PROP.test(prop)) {
      dropped?.add(prop.length > 24 ? `${prop.slice(0, 23)}…` : prop);
      continue;
    }
    let key;
    if (prop.startsWith('--')) key = `'${prop}'`;
    else if (/^-ms-/i.test(prop)) key = camel(prop.slice(1).toLowerCase());
    else if (prop.startsWith('-'))
      key = camel(prop.slice(1).toLowerCase()).replace(/^./, (c) => c.toUpperCase());
    else key = camel(prop.toLowerCase());
    const num = /^-?\d*\.?\d+$/.test(value) && !/^0\d/.test(value) ? value : null;
    entries.push([
      key,
      num ??
        `'${value
          .replace(/\\/g, '\\\\')
          .replace(/'/g, "\\'")
          .replace(/\r/g, '\\r')
          .replace(/\n/g, '\\n')
          .replace(/\u2028/g, '\\u2028')
          .replace(/\u2029/g, '\\u2029')}'`,
    ]);
  }
  return entries;
}

// URL-valued attributes keep only web-safe targets: http(s), mailto, relative
// paths and #fragments. Control characters and whitespace are removed before the
// scheme check, as browsers do, so "java\tscript:" can't slip through.
const URL_ATTR = /(^|:)(href|src|action|formaction|xlink:href)$/i;
function safeUrl(value) {
  const v = value.replace(/[\u0000-\u0020\u007f]/g, '');
  if (!v || v.startsWith('#')) return true;
  const scheme = v.match(/^([A-Za-z][A-Za-z0-9+.-]*):/);
  if (!scheme) return true; // relative reference
  return /^(https?|mailto)$/i.test(scheme[1]);
}

const ANIM_TAGS = new Set(['set', 'animate', 'animatemotion', 'animatetransform', 'animatecolor']);
function animatesUrl(el) {
  const target = (el.getAttribute('attributeName') || '').split(':').pop();
  if (/^(href|src|action|formaction)$/i.test(target)) return true;
  // Unknown target: still refuse any unsafe URL hidden in the animated values.
  const vals = ['to', 'from', 'by'].map((a) => el.getAttribute(a) || '');
  vals.push(...(el.getAttribute('values') || '').split(';'));
  return vals.some((v) => /:/.test(v) && !safeUrl(v.trim()) && /^\s*[A-Za-z][\w+.-]*:/.test(v));
}

// A JSX attribute value: plain "…" when safe, otherwise a JS string expression.
const needsExpr = (v) => /["&{}<>\\\n\r]/.test(v);

// Text inside an element: JSX can't hold raw { } < > and decodes entities.
function jsxText(text) {
  const t = text.replace(/\s+/g, ' ').trim();
  if (!t) return null;
  return /[{}<>&]/.test(t) ? { expr: JSON.stringify(t) } : { text: t };
}

// Same-length blanking keeps line/column positions valid for error reports.
const blank = (m) => m.replace(/[^\n]/g, ' ');

// DOMParser's parsererror text differs per engine; pull line/column when present.
function parseErrorInfo(pe) {
  const text = pe.textContent
    .replace(/Below is a rendering of the page up to the first error\.?/i, '')
    .replace(/\{[^}\s]*\}/g, '') // Chromium prints names as {namespace}local
    .replace(/\s+/g, ' ')
    .trim();
  let m = text.match(/line (\d+) at column (\d+):\s*(.*)$/i); // Chromium / WebKit
  if (m) {
    const tags = m[3].match(/^Unexpected closing tag: (\S+) != (\S+?)\.?$/);
    return {
      line: +m[1],
      col: +m[2],
      msg: tags ? `Found </${tags[1]}> while <${tags[2]}> is still open` : m[3],
    };
  }
  m = text.match(/Line Number (\d+), Column (\d+):\s*(.*)$/i); // Firefox
  if (m) return { line: +m[1], col: +m[2], msg: m[3] };
  m = text.match(/^XML Parsing Error:\s*([^\n]*?)(?:\s*Location:.*)?$/i);
  return { line: 0, col: 0, msg: m ? m[1] : text };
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

// Token helpers. Each output line is a list of [class, text] pairs so the
// plain text and the highlighted HTML always come from the same source.
const T = {
  kw: (s) => ['json-bool', s],
  tag: (s) => ['sj-tag', s],
  attr: (s) => ['json-key', s],
  str: (s) => ['json-string', s],
  expr: (s) => ['json-number', s],
  p: (s) => ['json-punct', s],
  c: (s) => ['sj-comment', s],
  t: (s) => ['', s],
};

// Convert the parsed <svg> into JSX lines. Collects notes about anything dropped.
function svgToJsx(svgEl, opts, notes) {
  const lines = [];
  const line = (depth, ...toks) => lines.push([T.t('  '.repeat(depth)), ...toks]);

  function attrTokens(el, isRoot) {
    const list = [];
    if (isRoot && opts.wrap) list.push([T.attr('ref'), T.p('={'), T.expr('ref'), T.p('}')]);
    for (const { name, value } of el.attributes) {
      const prefix = name.includes(':') ? name.split(':')[0] : '';
      if (STRIP_ATTRS.has(name) || name.startsWith('xmlns:')) continue;
      if (prefix && EDITOR_NS.test(prefix)) {
        notes.editor.add(name);
        continue;
      }
      if (/^on/i.test(name)) {
        notes.handlers.add(name);
        continue;
      }
      if (URL_ATTR.test(name) && !safeUrl(value)) {
        notes.urls.add(name);
        continue;
      }
      const jsxName = jsxAttrName(name);
      if (jsxName === 'style') {
        const entries = styleEntries(value, notes.styles);
        if (!entries.length) continue;
        const toks = [T.attr('style'), T.p('={{ ')];
        entries.forEach(([k, v], i) => {
          if (i) toks.push(T.p(', '));
          toks.push(T.attr(k), T.p(': '), v.startsWith("'") ? T.str(v) : T.expr(v));
        });
        toks.push(T.p(' }}'));
        list.push(toks);
      } else if (needsExpr(value)) {
        list.push([T.attr(jsxName), T.p('={'), T.str(JSON.stringify(value)), T.p('}')]);
      } else {
        list.push([T.attr(jsxName), T.p('="'), T.str(value), T.p('"')]);
      }
    }
    if (isRoot && opts.wrap && opts.spread) list.push([T.expr('{...props}')]);
    return list;
  }

  function walk(node, depth, isRoot) {
    if (node.nodeType === 3 || node.nodeType === 4) {
      const t = jsxText(node.textContent);
      if (t) line(depth, t.expr ? T.expr(`{${t.expr}}`) : T.t(t.text));
      return;
    }
    if (node.nodeType === 8) {
      if (opts.removeComments) return;
      const txt = node.textContent.trim().replace(/\*\//g, '* /');
      line(depth, T.c(`{/* ${txt} */}`));
      return;
    }
    if (node.nodeType !== 1) return;
    const tagName = node.tagName;
    const prefix = tagName.includes(':') ? tagName.split(':')[0] : '';
    if (prefix && EDITOR_NS.test(prefix)) {
      notes.editor.add(`<${tagName}>`);
      return;
    }
    const local = node.localName.toLowerCase();
    if (local === 'script') {
      notes.scripts++;
      return;
    }
    // <foreignObject> can carry arbitrary HTML; animations can retarget href
    // to a value that never passes through the URL check above.
    if (local === 'foreignobject') {
      notes.dropped.add('<foreignObject>');
      return;
    }
    if (ANIM_TAGS.has(local) && animatesUrl(node)) {
      notes.dropped.add(`<${tagName}> on ${node.getAttribute('attributeName')}`);
      return;
    }
    if (local === 'metadata') {
      notes.metadata++;
      return;
    }

    const attrs = attrTokens(node, isRoot);
    // <style> keeps its CSS verbatim inside a template literal.
    if (tagName === 'style') {
      const css = node.textContent
        .trim()
        .replace(/\\/g, '\\\\')
        .replace(/`/g, '\\`')
        .replace(/\$\{/g, '\\${');
      line(depth, T.p('<'), T.tag('style'), T.p('>'), T.p('{'), T.str('`'));
      for (const l of css.split('\n')) line(depth + 1, T.str(l.trim()));
      line(depth, T.str('`'), T.p('}'), T.p('</'), T.tag('style'), T.p('>'));
      return;
    }
    const children = [...node.childNodes].filter((n) => {
      if ((n.nodeType === 3 || n.nodeType === 4) && !n.textContent.trim()) return false;
      if (n.nodeType === 8 && opts.removeComments) return false;
      return n.nodeType === 1 || n.nodeType === 3 || n.nodeType === 4 || n.nodeType === 8;
    });
    const close = children.length ? [T.p('>')] : [T.p(' />')];
    if (attrs.length >= 2) {
      line(depth, T.p('<'), T.tag(tagName));
      for (const a of attrs) line(depth + 1, ...a);
      line(depth, ...(children.length ? [T.p('>')] : [T.p('/>')]));
    } else {
      line(
        depth,
        T.p('<'),
        T.tag(tagName),
        ...(attrs.length ? [T.t(' '), ...attrs[0]] : []),
        ...close,
      );
    }
    if (!children.length) return;
    // Single short text child stays on one line: <title>Bell</title>
    const only =
      children.length === 1 && children[0].nodeType !== 1 && children[0].nodeType !== 8
        ? jsxText(children[0].textContent)
        : null;
    if (only && attrs.length < 2 && (only.text || only.expr).length < 60) {
      const last = lines[lines.length - 1];
      last.push(
        only.expr ? T.expr(`{${only.expr}}`) : T.t(only.text),
        T.p('</'),
        T.tag(tagName),
        T.p('>'),
      );
      return;
    }
    for (const child of children) walk(child, depth + 1, false);
    line(depth, T.p('</'), T.tag(tagName), T.p('>'));
  }

  walk(svgEl, 0, true);
  if (!opts.wrap) return lines;
  const name = opts.componentName;
  const indent = (l) => [T.t('    '), ...l];
  return [
    [
      T.kw('import'),
      T.t(' '),
      T.p('{ '),
      T.t('forwardRef'),
      T.p(' }'),
      T.t(' '),
      T.kw('from'),
      T.t(' '),
      T.str("'react'"),
      T.p(';'),
    ],
    [
      T.kw('import'),
      T.t(' '),
      T.kw('type'),
      T.t(' '),
      T.p('{ '),
      T.t('SVGProps'),
      T.p(' }'),
      T.t(' '),
      T.kw('from'),
      T.t(' '),
      T.str("'react'"),
      T.p(';'),
    ],
    [],
    [
      T.kw('export const'),
      T.t(' '),
      T.tag(name),
      T.t(' '),
      T.p('='),
      T.t(' forwardRef'),
      T.p('<'),
      T.expr('SVGSVGElement'),
      T.p(', '),
      T.expr('SVGProps<SVGSVGElement>'),
      T.p('>('),
    ],
    [
      T.t('  '),
      T.p('('),
      T.t('props'),
      T.p(', '),
      T.t('ref'),
      T.p(')'),
      T.t(' '),
      T.p('=>'),
      T.t(' '),
      T.p('('),
    ],
    ...lines.map(indent),
    [T.t('  '), T.p(')')],
    [T.p(');')],
    [],
    [
      T.tag(name),
      T.p('.'),
      T.t('displayName'),
      T.t(' '),
      T.p('='),
      T.t(' '),
      T.str(`'${name}'`),
      T.p(';'),
    ],
  ];
}

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const lineText = (toks) => toks.map((t) => t[1]).join('');
function linesHtml(lines) {
  const pad = String(lines.length).length;
  return lines
    .map(
      (toks, i) =>
        `<span class="line-num">${String(i + 1).padStart(pad)}</span>${toks.map(([c, s]) => (c ? `<span class="${c}">${esc(s)}</span>` : esc(s))).join('')}`,
    )
    .join('\n');
}

const enc = new TextEncoder();
const byteLen = (s) => enc.encode(s).length;
const plural = (n, w) => `${n.toLocaleString()} ${w}${n === 1 ? '' : 's'}`;
function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 2 : 1)} kB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}
const list = (set) => {
  const a = [...set];
  return a.length > 3 ? `${a.slice(0, 3).join(', ')} and ${a.length - 3} more` : a.join(', ');
};

// ── 5. Render ───────────────────────────────────────────────────────
const show = (el, on) => el.classList.toggle('hidden', !on);

function renderOptions() {
  els.wrap.checked = state.wrap;
  els.spread.checked = state.spread;
  els.comments.checked = state.removeComments;
  els.svgo.checked = state.svgo;
  if (document.activeElement !== els.name) els.name.value = state.name;
  show(els.nameWrap, state.wrap);
  show(els.spreadWrap, state.wrap);
  els.outTitle.textContent = state.wrap ? 'Component' : 'JSX';
  els.dlExt.textContent = state.wrap ? '.tsx' : '.jsx';
  document
    .querySelectorAll('[data-view]')
    .forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === state.view)));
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
  const parts = [`Ln ${before.split('\n').length}, Col ${caret - before.lastIndexOf('\n')}`];
  if (v) parts.push(plural(v.split('\n').length, 'line'), formatBytes(byteLen(v)));
  els.inMeta.textContent = parts.join(' · ');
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
}

function fail(badge, where, msg, src, loc) {
  state.result = null;
  setBadge('error', badge);
  renderOutput();
  showError(where, msg, src, loc);
}

function ensureSvgo() {
  if (optimize) return Promise.resolve(optimize);
  if (!svgoLoading) {
    svgoLoading = import('svgo/browser').then((mod) => (optimize = mod.optimize));
    svgoLoading.catch(() => {
      svgoLoading = null;
    });
  }
  return svgoLoading;
}

let runId = 0;
function run() {
  const id = ++runId;
  const src = els.input.value;
  show(els.clear, src.length > 0);
  updateInputMeta();
  show(els.error, false);
  show(els.warn, false);
  show(els.loader, false);
  if (!src.trim()) {
    state.result = null;
    setBadge(null);
    renderOutput();
    return;
  }

  // XML declaration and doctype are blanked (not removed) so positions hold.
  let svgSrc = src
    .replace(/<\?xml[\s\S]*?\?>/g, blank)
    .replace(/<!DOCTYPE[^>[]*(\[[\s\S]*?\])?\s*>/gi, blank);

  // Parse the original first, so syntax errors point at the user's input.
  const doc0 = new DOMParser().parseFromString(svgSrc, 'image/svg+xml');
  const pe = doc0.querySelector('parsererror');
  if (pe) {
    const info = parseErrorInfo(pe);
    const loc = info.line ? { line: info.line, col: info.col || 1 } : null;
    const msg = (info.msg || 'The markup is not well-formed XML').replace(/^./, (c) =>
      c.toUpperCase(),
    );
    fail(
      'Invalid SVG',
      loc ? `Not valid SVG — line ${loc.line}, column ${loc.col}` : 'Not valid SVG',
      msg + (/[.!?]$/.test(msg) ? '' : '.'),
      src,
      loc,
    );
    return;
  }
  if (doc0.documentElement.localName !== 'svg') {
    const el = doc0.querySelector('svg');
    if (!el) {
      fail(
        'No <svg>',
        'No <svg> element found',
        `The input parsed as XML, but its root is <${doc0.documentElement.tagName}> and there is no <svg> inside it.`,
        src,
        null,
      );
      return;
    }
  }

  if (state.svgo) {
    if (!optimize) {
      show(els.loader, true);
      show(els.empty, false);
      ensureSvgo()
        .then(() => {
          if (id === runId) run();
        })
        .catch((err) => {
          if (id !== runId) return;
          show(els.loader, false);
          showError(
            'Could not load SVGO',
            `${err?.message || err} — check your connection, or turn off Optimize.`,
            '',
            null,
          );
        });
      return;
    }
    try {
      svgSrc = optimize(svgSrc, { multipass: true }).data;
    } catch (err) {
      const reason = String(err?.reason || err?.message || err)
        .split('\n')[0]
        .replace(/^<\w+>:\d+:\d+:\s*/, '');
      fail(
        'SVGO error',
        'SVGO could not optimize this SVG',
        `${reason} — turn off Optimize to convert it as is.`,
        src,
        null,
      );
      return;
    }
  }

  const doc = state.svgo ? new DOMParser().parseFromString(svgSrc, 'image/svg+xml') : doc0;
  const svgEl =
    doc.documentElement.localName === 'svg' ? doc.documentElement : doc.querySelector('svg');
  const notes = {
    editor: new Set(),
    handlers: new Set(),
    urls: new Set(),
    styles: new Set(),
    dropped: new Set(),
    scripts: 0,
    metadata: 0,
  };
  const opts = {
    wrap: state.wrap,
    spread: state.spread,
    removeComments: state.removeComments,
    componentName: componentName(state.name),
  };
  const lines = svgToJsx(svgEl, opts, notes);
  const text = lines.map(lineText).join('\n');
  state.result = {
    lines,
    text,
    svg: svgSrc,
    inBytes: byteLen(src),
    elements: svgEl.querySelectorAll('*').length + 1,
    opts,
    notes,
  };
  setBadge('done', 'Valid SVG');
  renderOutput();
}

function renderWarnings() {
  const { notes, opts } = state.result;
  const out = [];
  if (notes.handlers.size)
    out.push(
      `Removed event handlers (${list(notes.handlers)}) — React needs functions there, not strings; wire them up in the component.`,
    );
  if (notes.urls.size)
    out.push(
      `Removed ${list(notes.urls)} with an unsafe target (javascript:, data: or another non-web scheme) — only http(s), mailto, relative paths and #fragments are kept.`,
    );
  if (notes.styles.size)
    out.push(`Dropped style declarations with invalid property names (${list(notes.styles)}).`);
  if (notes.dropped.size)
    out.push(
      `Removed ${list(notes.dropped)} — they can load or swap in content that can't be checked safely.`,
    );
  if (notes.scripts)
    out.push(`Removed ${plural(notes.scripts, '<script> element')} — scripts don't run from JSX.`);
  if (notes.editor.size)
    out.push(
      `Removed editor data (${list(notes.editor)}) — React would warn about these unknown namespaced names.`,
    );
  if (opts.wrap && opts.componentName !== state.name.trim())
    out.push(
      `Component name “${state.name.trim() || '(empty)'}” isn't a valid component name, so “${opts.componentName}” is used.`,
    );
  els.warn.replaceChildren(
    ...out.map((t) => Object.assign(document.createElement('p'), { textContent: t })),
  );
  show(els.warn, out.length > 0);
}

function setPreview(svg) {
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = null;
  show(els.previewMsg, false);
  show(els.previewImg, !!svg);
  if (!svg) {
    els.previewImg.removeAttribute('src');
    return;
  }
  const withNs = /<svg\b[^>]*\sxmlns\s*=/.test(svg)
    ? svg
    : svg.replace(/<svg\b/, '<svg xmlns="http://www.w3.org/2000/svg"');
  // <img> renders SVG in secure static mode: scripts and external loads never run.
  previewUrl = URL.createObjectURL(new Blob([withNs], { type: 'image/svg+xml' }));
  els.previewImg.onerror = () => {
    show(els.previewImg, false);
    show(els.previewMsg, true);
  };
  els.previewImg.src = previewUrl;
}

function renderOutput() {
  const r = state.result;
  show(els.outActions, !!r);
  show(els.output, !!r && state.view === 'code');
  show(els.preview, !!r && state.view === 'preview');
  show(els.empty, !r && els.loader.classList.contains('hidden'));
  if (!r) {
    els.output.replaceChildren();
    els.outMeta.replaceChildren();
    setPreview(null);
    return;
  }
  renderWarnings();
  if (state.view === 'code') els.output.innerHTML = linesHtml(r.lines);
  else els.output.replaceChildren();
  if (state.view === 'preview') setPreview(r.svg);
  const outBytes = byteLen(r.text);
  els.outMeta.replaceChildren(
    ...[
      plural(r.lines.length, 'line'),
      plural(r.elements, 'element'),
      formatBytes(outBytes),
      state.svgo ? `SVGO ${formatBytes(r.inBytes)} → ${formatBytes(byteLen(r.svg))}` : '',
    ]
      .filter(Boolean)
      .map((t) => Object.assign(document.createElement('span'), { textContent: t })),
  );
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
const schedule = (ms = 200) => {
  clearTimeout(timer);
  timer = setTimeout(run, ms);
};
els.input.addEventListener('input', () => schedule(els.input.value.length > 500000 ? 500 : 200));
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
  setInput(SAMPLE, 'bell');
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
      `It's ${formatBytes(file.size)} — files over 20 MB are too big to convert in the browser.`,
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

let dragDepth = 0;
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
document.addEventListener('dragenter', (e) => {
  if (!hasFiles(e)) return;
  dragDepth++;
  els.inEditor.classList.add('sj-drop');
});
document.addEventListener('dragleave', (e) => {
  if (!hasFiles(e)) return;
  if (--dragDepth <= 0) {
    dragDepth = 0;
    els.inEditor.classList.remove('sj-drop');
  }
});
document.addEventListener('dragover', (e) => {
  if (hasFiles(e)) e.preventDefault();
});
document.addEventListener('drop', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  els.inEditor.classList.remove('sj-drop');
  loadFile(e.dataTransfer.files[0]);
});

function setOption(key, value) {
  state[key] = value;
  savePrefs();
  renderOptions();
  run();
}
els.wrap.addEventListener('change', () => setOption('wrap', els.wrap.checked));
els.spread.addEventListener('change', () => setOption('spread', els.spread.checked));
els.comments.addEventListener('change', () => setOption('removeComments', els.comments.checked));
els.svgo.addEventListener('change', () => setOption('svgo', els.svgo.checked));
els.name.addEventListener('input', () => {
  state.name = els.name.value;
  savePrefs();
  renderOptions();
  schedule(200);
});
els.name.addEventListener('blur', () => {
  if (!els.name.value.trim()) {
    state.name = DEFAULTS.name;
    savePrefs();
    renderOptions();
    run();
  }
});
els.reset.addEventListener('click', () => {
  for (const k of ['wrap', 'name', 'spread', 'removeComments', 'svgo']) state[k] = DEFAULTS[k];
  savePrefs();
  els.name.value = state.name;
  renderOptions();
  run();
});
document.querySelectorAll('[data-view]').forEach((b) =>
  b.addEventListener('click', () => {
    if (state.view === b.dataset.view) return;
    state.view = b.dataset.view;
    savePrefs();
    renderOptions();
    renderOutput();
  }),
);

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
    await navigator.clipboard.writeText(state.result.text);
    flash(els.copy);
  } catch {
    flash(els.copy, 'Copy failed');
  }
}
els.copy.addEventListener('click', copyOutput);
els.download.addEventListener('click', () => {
  const r = state.result;
  if (!r) return;
  const name = r.opts.wrap
    ? `${r.opts.componentName}.tsx`
    : `${state.fileStem || 'svg-to-jsx'}.jsx`;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([`${r.text}\n`], { type: 'text/plain' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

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
run();
