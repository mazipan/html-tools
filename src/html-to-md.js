// HTML to Markdown — sibling module (bare-specifier import of turndown).
// turndown's package.json `browser` field maps to lib/turndown.browser.es.js,
// which uses the native DOMParser and never pulls in @mixmark-io/domino.
import TurndownService from 'turndown';

const $ = (id) => document.getElementById(id);

// ── 1. Constants & defaults ─────────────────────────────────────────
const PREFS_KEY = 'html-to-md:prefs';
const OLD_PREFS_KEY = 'html-to-md:opts'; // read once as a fallback
const DEFAULTS = {
  headingStyle: 'atx',
  bulletListMarker: '-',
  fence: '```',
  emDelimiter: '_',
  gfm: true,
  keepHtml: false,
};
const MAX_FILE = 10 * 1024 * 1024;

const SAMPLE = `<article>
  <h1>Release notes</h1>
  <p onclick="steal()">Version <strong>2.4</strong> ships a <em>faster</em> parser, a <del>legacy</del> cleanup,
     and <a href="https://example.com/docs" title="Docs">updated docs</a>. Press <kbd>Ctrl</kbd>+<kbd>K</kbd> to search.</p>

  <h2>Highlights</h2>
  <ul>
    <li>Inline <code>code</code> spans and fenced blocks</li>
    <li>Nested lists
      <ol>
        <li>First step</li>
        <li>Second step</li>
      </ol>
    </li>
  </ul>

  <h2>Checklist</h2>
  <ul>
    <li><input type="checkbox" checked disabled> Write the changelog</li>
    <li><input type="checkbox" disabled> Tag the release</li>
  </ul>

  <blockquote><p>Simplicity is prerequisite for reliability. — Edsger Dijkstra</p></blockquote>

  <pre><code class="language-js">function greet(name) {
  return \`Hello, \${name}!\`;
}</code></pre>

  <table>
    <thead>
      <tr><th>Feature</th><th align="center">Status</th><th style="text-align:right">Size</th></tr>
    </thead>
    <tbody>
      <tr><td>Parser</td><td align="center">Done</td><td style="text-align:right">12 KB</td></tr>
      <tr><td>Tables | GFM</td><td align="center">Beta</td><td style="text-align:right">4 KB</td></tr>
    </tbody>
  </table>

  <hr>
  <p><img src="https://example.com/logo.png" alt="Logo"><br>Line break above.</p>
  <script>document.title = 'scripts are stripped, never run'</script>
</article>`;

// ---------------------------------------------------------------------------
// Sanitizing parse — DOMParser builds an inert document: scripts don't run,
// images/iframes don't load. We strip active content before conversion.

const STRIP_SELECTOR =
  'script, style, noscript, template, iframe, frame, frameset, object, embed, applet, link, meta, base, title';
const URL_ATTRS = ['href', 'src', 'action', 'formaction', 'xlink:href'];

function parseSafely(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const removed = {};
  for (const el of doc.querySelectorAll(STRIP_SELECTOR)) {
    const tag = el.nodeName.toLowerCase();
    removed[tag] = (removed[tag] || 0) + 1;
    el.remove();
  }
  let handlers = 0;
  let badUrls = 0;
  for (const el of doc.body.querySelectorAll('*')) {
    for (const attr of [...el.attributes]) {
      const name = attr.name.toLowerCase();
      if (name.startsWith('on')) {
        el.removeAttribute(attr.name);
        handlers++;
      } else if (URL_ATTRS.includes(name)) {
        const v = attr.value.replace(/[\s\u0000-\u001f]/g, '').toLowerCase();
        if (
          v.startsWith('javascript:') ||
          v.startsWith('vbscript:') ||
          v.startsWith('data:text/html')
        ) {
          el.removeAttribute(attr.name);
          badUrls++;
        }
      }
    }
  }
  return { body: doc.body, removed, handlers, badUrls };
}

// ---------------------------------------------------------------------------
// Turndown service + custom rules

// Generic layout containers are always unwrapped to their content, even when
// "Preserve unknown HTML" is on — otherwise every <div> would survive.
const LAYOUT_TAGS = new Set([
  'DIV',
  'SPAN',
  'SECTION',
  'ARTICLE',
  'MAIN',
  'HEADER',
  'FOOTER',
  'ASIDE',
  'NAV',
  'FIGURE',
  'FIGCAPTION',
  'FONT',
  'CENTER',
  'SMALL',
  'BIG',
  'ADDRESS',
  'FORM',
  'LABEL',
  'HGROUP',
  'BODY',
  'HTML',
  'TBODY',
  'THEAD',
  'TFOOT',
  'O:P',
]);

function longestRun(text, ch) {
  let max = 0;
  let cur = 0;
  for (const c of text) {
    if (c === ch) {
      cur++;
      if (cur > max) max = cur;
    } else cur = 0;
  }
  return max;
}

function detectLang(pre, code) {
  const candidates = [code, pre, pre.parentNode];
  for (const el of candidates) {
    if (!el || el.nodeType !== 1) continue;
    const cls = el.getAttribute('class') || '';
    const m = cls.match(/(?:^|\s)(?:language|lang|highlight-source|highlight)-([\w#+.-]+)/);
    if (m) return m[1];
    const data = el.getAttribute('data-lang') || el.getAttribute('data-language');
    if (data) return data;
  }
  return '';
}

function cellText(service, cell) {
  return service.turndown(cell).replace(/\n+/g, ' ').replace(/\|/g, '\\|').trim();
}

function cellAlign(cell) {
  const a = (cell.getAttribute('align') || cell.style?.textAlign || '').toLowerCase();
  return a === 'left' || a === 'center' || a === 'right' ? a : '';
}

function tableToMarkdown(service, table) {
  // Only direct rows of this table (skip rows of nested tables).
  const rows = [...table.querySelectorAll('tr')].filter((tr) => tr.closest('table') === table);
  if (!rows.length) return '';
  const grid = rows.map((tr) => {
    const out = [];
    for (const cell of tr.children) {
      if (cell.nodeName !== 'TD' && cell.nodeName !== 'TH') continue;
      out.push({ text: cellText(service, cell), align: cellAlign(cell) });
      const span = Math.min(Number.parseInt(cell.getAttribute('colspan') || '1', 10) || 1, 50);
      for (let i = 1; i < span; i++) out.push({ text: '', align: '' });
    }
    return out;
  });
  const cols = Math.max(1, ...grid.map((r) => r.length));
  for (const r of grid) while (r.length < cols) r.push({ text: '', align: '' });

  const aligns = [];
  for (let c = 0; c < cols; c++) {
    aligns.push(grid[0][c].align || grid.find((r) => r[c].align)?.[c].align || '');
  }
  const widths = [];
  for (let c = 0; c < cols; c++) {
    widths.push(Math.max(3, ...grid.map((r) => r[c].text.length)));
  }
  const pad = (text, c) => {
    const w = widths[c];
    if (aligns[c] === 'right') return text.padStart(w);
    if (aligns[c] === 'center') {
      const left = Math.floor((w - text.length) / 2);
      return (' '.repeat(left) + text).padEnd(w);
    }
    return text.padEnd(w);
  };
  const line = (r) => `| ${r.map((cell, c) => pad(cell.text, c)).join(' | ')} |`;
  const sep = `| ${aligns
    .map((a, c) => {
      const w = widths[c];
      if (a === 'center') return `:${'-'.repeat(w - 2)}:`;
      if (a === 'right') return `${'-'.repeat(w - 1)}:`;
      if (a === 'left') return `:${'-'.repeat(w - 1)}`;
      return '-'.repeat(w);
    })
    .join(' | ')} |`;
  const [head, ...body] = grid;
  return [line(head), sep, ...body.map(line)].join('\n');
}

function buildService(opts) {
  const service = new TurndownService({
    headingStyle: opts.headingStyle,
    bulletListMarker: opts.bulletListMarker,
    codeBlockStyle: 'fenced',
    fence: opts.fence,
    emDelimiter: opts.emDelimiter,
    strongDelimiter: '**',
    hr: '---',
    linkStyle: 'inlined',
  });

  // Compact list markers: "- item" / "1. item" instead of turndown's "-   item".
  service.addRule('compactListItem', {
    filter: 'li',
    replacement(content, node, options) {
      let prefix = `${options.bulletListMarker} `;
      const parent = node.parentNode;
      if (parent && parent.nodeName === 'OL') {
        const start = Number.parseInt(parent.getAttribute('start') || '1', 10) || 1;
        const index = Array.prototype.indexOf.call(parent.children, node);
        prefix = `${start + index}. `;
      }
      const isParagraph = /\n$/.test(content);
      let body = content.replace(/^\n+/, '').replace(/\n+$/, '') + (isParagraph ? '\n' : '');
      body = body.replace(/^\[([ x])\]\s+/, '[$1] '); // task marker + text: one space
      body = body.replace(/\n/gm, `\n${' '.repeat(prefix.length)}`);
      return prefix + body + (node.nextSibling ? '\n' : '');
    },
  });

  // Fenced code for every <pre>, with or without an inner <code>, and with
  // language hints from common highlighter class names.
  service.addRule('fencedPre', {
    filter: 'pre',
    replacement(_content, node, options) {
      const code = node.querySelector('code');
      const text = (code || node).textContent.replace(/\n$/, '');
      const lang = detectLang(node, code);
      const ch = options.fence.charAt(0);
      const fence = ch.repeat(Math.max(3, longestRun(text, ch) + 1));
      return `\n\n${fence}${lang}\n${text}\n${fence}\n\n`;
    },
  });

  if (opts.gfm) {
    service.addRule('strikethrough', {
      filter: ['del', 's', 'strike'],
      replacement: (content) => (content.trim() ? `~~${content}~~` : content),
    });
    service.addRule('taskListItem', {
      filter: (node) =>
        node.nodeName === 'INPUT' &&
        (node.getAttribute('type') || '').toLowerCase() === 'checkbox' &&
        !!node.closest('li'),
      replacement: (_content, node) => (node.hasAttribute('checked') ? '[x] ' : '[ ] '),
    });
    service.addRule('table', {
      filter: (node) => node.nodeName === 'TABLE' && node.querySelector('tr') !== null,
      replacement: (_content, node) => {
        const md = tableToMarkdown(service, node);
        return md ? `\n\n${md}\n\n` : '';
      },
    });
  }

  if (opts.keepHtml) {
    // keep() only applies to elements no other rule matched.
    service.keep(
      (node) =>
        !LAYOUT_TAGS.has(node.nodeName) &&
        !(opts.gfm && /^(TR|TH|TD|CAPTION|COLGROUP|COL)$/.test(node.nodeName)),
    );
  }
  return service;
}

// Elements turndown (plus our rules) turns into Markdown. Anything else that
// isn't a layout container is reduced to its text unless "Keep unknown HTML" is on.
const MARKDOWN_TAGS = new Set([
  'P',
  'BR',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'HR',
  'UL',
  'OL',
  'LI',
  'BLOCKQUOTE',
  'PRE',
  'CODE',
  'A',
  'EM',
  'I',
  'STRONG',
  'B',
  'IMG',
]);
const GFM_TAGS = new Set([
  'TABLE',
  'TR',
  'TH',
  'TD',
  'CAPTION',
  'COLGROUP',
  'COL',
  'DEL',
  'S',
  'STRIKE',
  'INPUT',
]);

// ── 2. State ────────────────────────────────────────────────────────
const state = { ...DEFAULTS, ...loadPrefs(), fileStem: '', result: null };

// ── 3. Elements ─────────────────────────────────────────────────────
const els = {
  input: $('input'),
  file: $('file-input'),
  inEditor: $('in-editor'),
  inMeta: $('in-meta'),
  inBadge: $('in-badge'),
  clear: $('btn-clear'),
  gfm: $('opt-gfm'),
  keep: $('opt-keep-html'),
  reset: $('btn-reset'),
  outActions: $('out-actions'),
  empty: $('empty'),
  error: $('error'),
  warn: $('warn'),
  output: $('output'),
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
      const out = {};
      for (const k of Object.keys(DEFAULTS))
        if (typeof saved[k] === typeof DEFAULTS[k]) out[k] = saved[k];
      return out;
    } catch {}
  }
  return {};
}
function savePrefs() {
  const out = {};
  for (const k of Object.keys(DEFAULTS)) out[k] = state[k];
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(out));
  } catch {}
}
const isDefault = () => Object.keys(DEFAULTS).every((k) => state[k] === DEFAULTS[k]);

// Tags in the sanitized body that the current options can't express in Markdown.
function unsupportedTags(body, opts) {
  if (opts.keepHtml) return [];
  const found = new Map();
  for (const el of body.querySelectorAll('*')) {
    const t = el.nodeName;
    if (LAYOUT_TAGS.has(t) || MARKDOWN_TAGS.has(t) || (opts.gfm && GFM_TAGS.has(t))) continue;
    if (t === 'INPUT' && !opts.gfm) {
      found.set('input', (found.get('input') || 0) + 1);
      continue;
    }
    found.set(t.toLowerCase(), (found.get(t.toLowerCase()) || 0) + 1);
  }
  return [...found.keys()];
}

function convert(html, opts) {
  const { body, removed, handlers, badUrls } = parseSafely(html);
  const dropped = unsupportedTags(body, opts);
  const md = buildService(opts).turndown(body);
  const notes = [];
  const tags = Object.entries(removed);
  if (tags.length)
    notes.push(
      `Stripped ${tags.map(([t, n]) => `${n} <${t}>`).join(', ')} — active content is never run or converted.`,
    );
  if (handlers)
    notes.push(
      `Removed ${handlers} inline event handler${handlers === 1 ? '' : 's'} (on…= attributes).`,
    );
  if (badUrls) notes.push(`Removed ${badUrls} javascript:/data: URL${badUrls === 1 ? '' : 's'}.`);
  if (dropped.length) {
    const list =
      dropped
        .slice(0, 6)
        .map((t) => `<${t}>`)
        .join(', ') + (dropped.length > 6 ? ` and ${dropped.length - 6} more` : '');
    const one = dropped.length === 1;
    const gfmFixes = !opts.gfm && dropped.some((t) => GFM_TAGS.has(t.toUpperCase()));
    const hint = gfmFixes
      ? 'turn on GFM for tables and task lists, or Keep unknown HTML to keep the markup'
      : `turn on Keep unknown HTML to keep ${one ? 'it' : 'them'}`;
    notes.push(
      `${list} ${one ? 'has' : 'have'} no Markdown equivalent and ${one ? 'was' : 'were'} reduced to text — ${hint}.`,
    );
  }
  return { md, notes, sanitized: tags.length + handlers + badUrls > 0 };
}

function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} kB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}
const byteLen = (s) => new TextEncoder().encode(s).length;
const plural = (n, w) => `${n.toLocaleString()} ${w}${n === 1 ? '' : 's'}`;

// Light Markdown highlighter for the output view (escaped text in, trusted markup out).
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const wrap = (cls, html) => `<span class="${cls}">${html}</span>`;
function highlightInline(line) {
  // Split out `code` spans first so their contents aren't touched.
  return line
    .split(/(`+[^`]*?`+)/)
    .map((part, i) => {
      if (i % 2) return wrap('json-string', esc(part));
      return esc(part)
        .replace(
          /(!?\[)([^\]]*)(\]\()([^)\s]*)((?:\s+"[^"]*")?\))/g,
          (_, a, t, b, u, c) =>
            `${wrap('h2m-muted', a)}${t}${wrap('h2m-muted', b)}${wrap('json-number', u)}${wrap('h2m-muted', c)}`,
        )
        .replace(/(\*\*|~~)(?=\S)(.+?)(?<=\S)\1/g, (m) => wrap('json-key', m));
    })
    .join('');
}
function highlightMarkdown(md) {
  let fence = '';
  const lines = md.split('\n');
  const pad = String(lines.length).length;
  return lines
    .map((line, i) => {
      let html;
      const f = line.match(/^\s*(`{3,}|~{3,})/);
      if (fence) {
        html = wrap(
          f && f[1][0] === fence[0] && f[1].length >= fence.length ? 'h2m-muted' : 'json-string',
          esc(line),
        );
        if (
          f &&
          f[1][0] === fence[0] &&
          f[1].length >= fence.length &&
          !line.trim().slice(f[1].length)
        )
          fence = '';
      } else if (f) {
        fence = f[1];
        html = wrap('h2m-muted', esc(line));
      } else if (/^#{1,6}\s/.test(line)) {
        html = wrap('json-key h2m-head', esc(line));
      } else if (/^(?:=+|-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
        html = wrap('h2m-muted', esc(line));
      } else if (/^\s*\|/.test(line)) {
        html = esc(line).replace(/\|/g, wrap('h2m-muted', '|'));
      } else {
        const m = line.match(/^(\s*(?:>\s*)*(?:[-*+]|\d+\.)?\s*(?:\[[ x]\]\s)?)(.*)$/);
        html = wrap('h2m-muted', esc(m[1])) + highlightInline(m[2]);
      }
      return `<span class="h2m-line"><span class="line-num">${String(i + 1).padStart(pad)}</span>${html || ' '}</span>`;
    })
    .join('');
}

// ── 5. Render ───────────────────────────────────────────────────────
const show = (el, on) => el.classList.toggle('hidden', !on);

function renderOptions() {
  for (const group of document.querySelectorAll('[data-opt]')) {
    for (const btn of group.querySelectorAll('button')) {
      const on = btn.dataset.val === state[group.dataset.opt];
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-pressed', String(on));
    }
  }
  els.gfm.checked = state.gfm;
  els.keep.checked = state.keepHtml;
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

function showError(msg) {
  els.error.textContent = msg;
  show(els.error, !!msg);
  if (msg) show(els.empty, false);
}

function run() {
  const html = els.input.value;
  show(els.clear, html.length > 0);
  updateInputMeta();
  showError('');
  if (!html.trim()) {
    state.result = null;
    setBadge(null);
    renderOutput();
    return;
  }
  try {
    const r = convert(html, state);
    state.result = r.md.trim() ? { ...r, inBytes: byteLen(html) } : null;
    setBadge(r.sanitized ? 'warn' : null, 'Sanitized');
    renderOutput(r.notes);
    if (!r.md.trim())
      showError(
        'No convertible content found — the HTML may be malformed, or contain only elements that were stripped.',
      );
  } catch (err) {
    state.result = null;
    setBadge('error', 'Failed');
    renderOutput();
    showError(`Could not convert this HTML: ${err?.message || err}`);
  }
}

function renderOutput(notes = []) {
  const r = state.result;
  show(els.outActions, !!r);
  show(els.output, !!r);
  show(els.empty, !r && els.error.classList.contains('hidden'));
  els.warn.replaceChildren(
    ...notes.map((t) => Object.assign(document.createElement('p'), { textContent: t })),
  );
  show(els.warn, notes.length > 0);
  if (!r) {
    els.output.replaceChildren();
    els.outMeta.replaceChildren();
    return;
  }
  els.output.innerHTML = highlightMarkdown(r.md);
  const out = byteLen(r.md);
  const words = r.md.trim().split(/\s+/).length;
  const delta = r.inBytes ? Math.round(((out - r.inBytes) / r.inBytes) * 100) : 0;
  els.outMeta.replaceChildren();
  const add = (text, cls) => {
    const s = document.createElement('span');
    s.textContent = text;
    if (cls) s.className = cls;
    els.outMeta.append(s);
  };
  add(plural(r.md.split('\n').length, 'line'));
  add(plural(words, 'word'));
  add(formatBytes(out));
  if (delta)
    add(`${delta > 0 ? '+' : '−'}${Math.abs(delta)}%`, delta < 0 ? 'delta-good' : 'delta-neutral');
}

// ── 6. Events ───────────────────────────────────────────────────────
let timer = 0;
els.input.addEventListener('input', () => {
  clearTimeout(timer);
  timer = setTimeout(run, els.input.value.length > 500000 ? 400 : 150);
});
['keyup', 'click', 'select'].forEach((ev) => els.input.addEventListener(ev, updateInputMeta));
els.input.addEventListener('keydown', (e) => {
  if (e.key === 'Tab' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
    e.preventDefault();
    document.execCommand('insertText', false, '  ');
  }
});

// Copying from a web page puts rendered HTML on the clipboard as text/html.
// Use it — unless the plain text already looks like HTML source (e.g. copied
// from a code editor, which also offers syntax-highlighted text/html).
els.input.addEventListener('paste', (e) => {
  const dt = e.clipboardData;
  if (!dt || !dt.types.includes('text/html')) return;
  const plain = dt.getData('text/plain') || '';
  if (/^\s*</.test(plain) && />\s*$/.test(plain)) return;
  let html = dt.getData('text/html');
  if (!html) return;
  const frag = html.match(/<!--StartFragment-->([\s\S]*?)<!--EndFragment-->/);
  if (frag) html = frag[1];
  else if (/<body[\s>]/i.test(html))
    html = new DOMParser().parseFromString(html, 'text/html').body.innerHTML;
  e.preventDefault();
  els.input.setRangeText(html.trim(), els.input.selectionStart, els.input.selectionEnd, 'end');
  clearTimeout(timer);
  run();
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
  setInput(SAMPLE);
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
      `“${file.name}” is ${formatBytes(file.size)} — larger than the 10 MB limit. Paste a smaller excerpt instead.`,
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
  els.inEditor.classList.add('h2m-drop');
});
document.addEventListener('dragleave', (e) => {
  if (!hasFiles(e)) return;
  if (--dragDepth <= 0) {
    dragDepth = 0;
    els.inEditor.classList.remove('h2m-drop');
  }
});
document.addEventListener('dragover', (e) => {
  if (hasFiles(e)) e.preventDefault();
});
document.addEventListener('drop', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  els.inEditor.classList.remove('h2m-drop');
  loadFile(e.dataTransfer.files[0]);
});

// Options
for (const group of document.querySelectorAll('[data-opt]')) {
  group.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-val]');
    if (!btn) return;
    state[group.dataset.opt] = btn.dataset.val;
    savePrefs();
    renderOptions();
    run();
  });
}
els.gfm.addEventListener('change', () => {
  state.gfm = els.gfm.checked;
  savePrefs();
  renderOptions();
  run();
});
els.keep.addEventListener('change', () => {
  state.keepHtml = els.keep.checked;
  savePrefs();
  renderOptions();
  run();
});
els.reset.addEventListener('click', () => {
  Object.assign(state, DEFAULTS);
  savePrefs();
  renderOptions();
  run();
});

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
    await navigator.clipboard.writeText(state.result.md);
    flash(els.copy);
  } catch {
    flash(els.copy, 'Copy failed');
  }
}
els.copy.addEventListener('click', copyOutput);
els.download.addEventListener('click', () => {
  if (!state.result) return;
  const md = state.result.md;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(
    new Blob([md.endsWith('\n') ? md : `${md}\n`], { type: 'text/markdown;charset=utf-8' }),
  );
  a.download = `${state.fileStem || 'html-to-md'}.md`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

// Ctrl/⌘+Enter: convert now (skip the debounce) and copy the Markdown.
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
