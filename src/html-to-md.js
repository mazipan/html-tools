// HTML to Markdown — sibling module (bare-specifier import of turndown).
// turndown's package.json `browser` field maps to lib/turndown.browser.es.js,
// which uses the native DOMParser and never pulls in @mixmark-io/domino.
import TurndownService from 'turndown';

const $ = (id) => document.getElementById(id);
const inputEl = $('input');
const outputEl = $('output');
const fileInput = $('file-input');
const warnBar = $('warn-bar');
const errorBar = $('error-bar');
const btnSample = $('btn-sample');
const btnOpen = $('btn-open');
const btnClear = $('btn-clear');
const btnCopy = $('btn-copy');
const btnDownload = $('btn-download');
const optGfm = $('opt-gfm');
const optKeep = $('opt-keep-html');

const STORE_KEY = 'html-to-md:opts';
const DEFAULTS = {
  headingStyle: 'atx',
  bulletListMarker: '-',
  fence: '```',
  emDelimiter: '_',
  gfm: true,
  keepHtml: false,
};

let opts = { ...DEFAULTS };
try {
  const saved = JSON.parse(localStorage.getItem(STORE_KEY) || '{}');
  for (const k of Object.keys(DEFAULTS)) {
    if (typeof saved[k] === typeof DEFAULTS[k]) opts[k] = saved[k];
  }
} catch {
  opts = { ...DEFAULTS };
}
let downloadName = 'converted.md';

const SAMPLE = `<article>
  <h1>Release notes</h1>
  <p>Version <strong>2.4</strong> ships a <em>faster</em> parser, a <del>legacy</del> cleanup,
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
  <script>alert('scripts are stripped, never run')</script>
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

function buildService() {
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

// ---------------------------------------------------------------------------
// Conversion

function showWarn(msg) {
  warnBar.textContent = msg;
  warnBar.classList.toggle('hidden', !msg);
}
function showError(msg) {
  errorBar.textContent = msg;
  errorBar.classList.toggle('hidden', !msg);
}

function countLines(s) {
  return s ? s.split('\n').length : 0;
}

function updateStats() {
  const i = inputEl.value;
  const o = outputEl.value;
  $('stat-in-chars').textContent = i.length.toLocaleString();
  $('stat-in-lines').textContent = countLines(i).toLocaleString();
  $('stat-out-chars').textContent = o.length.toLocaleString();
  $('stat-out-lines').textContent = countLines(o).toLocaleString();
  $('stat-out-words').textContent = (o.trim() ? o.trim().split(/\s+/).length : 0).toLocaleString();
  const hasIn = i.length > 0;
  const hasOut = o.length > 0;
  btnClear.classList.toggle('hidden', !hasIn);
  btnCopy.classList.toggle('hidden', !hasOut);
  btnDownload.classList.toggle('hidden', !hasOut);
}

function convert() {
  const html = inputEl.value;
  showError('');
  if (!html.trim()) {
    outputEl.value = '';
    showWarn('');
    updateStats();
    return;
  }
  try {
    const { body, removed, handlers, badUrls } = parseSafely(html);
    const md = buildService().turndown(body);
    outputEl.value = md;

    const notes = [];
    const tags = Object.entries(removed);
    if (tags.length) {
      notes.push(`Stripped ${tags.map(([t, n]) => `${n} <${t}>`).join(', ')}`);
    }
    if (handlers) notes.push(`${handlers} inline event handler${handlers === 1 ? '' : 's'}`);
    if (badUrls) notes.push(`${badUrls} javascript:/data: URL${badUrls === 1 ? '' : 's'}`);
    if (notes.length) {
      let msg = notes.join(', ');
      if (!tags.length) msg = `Removed ${msg}`;
      showWarn(`${msg} — active content is never executed or converted.`);
    } else {
      showWarn('');
    }
    if (!md.trim() && /<[a-z!]/i.test(html)) {
      showError(
        'No convertible content found — the HTML may be malformed, or contain only stripped elements.',
      );
    }
  } catch (err) {
    outputEl.value = '';
    showWarn('');
    showError(`Could not convert this HTML: ${err?.message || err}`);
  }
  updateStats();
}

let timer = 0;
function scheduleConvert() {
  clearTimeout(timer);
  timer = setTimeout(convert, 150);
}

// ---------------------------------------------------------------------------
// Options UI

function saveOpts() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(opts));
  } catch {
    /* storage unavailable — options just won't persist */
  }
}

function syncOptionUI() {
  for (const group of document.querySelectorAll('[data-opt]')) {
    const key = group.dataset.opt;
    for (const btn of group.querySelectorAll('button')) {
      const on = btn.dataset.val === opts[key];
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-pressed', String(on));
    }
  }
  optGfm.checked = opts.gfm;
  optKeep.checked = opts.keepHtml;
}

for (const group of document.querySelectorAll('[data-opt]')) {
  group.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-val]');
    if (!btn) return;
    opts[group.dataset.opt] = btn.dataset.val;
    saveOpts();
    syncOptionUI();
    convert();
  });
}
optGfm.addEventListener('change', () => {
  opts.gfm = optGfm.checked;
  saveOpts();
  convert();
});
optKeep.addEventListener('change', () => {
  opts.keepHtml = optKeep.checked;
  saveOpts();
  convert();
});

// ---------------------------------------------------------------------------
// Input: typing, rich paste, file open / drop

inputEl.addEventListener('input', scheduleConvert);

// Copying from a web page puts rendered HTML on the clipboard as text/html.
// Use it — unless the plain text already looks like HTML source (e.g. copied
// from a code editor, which also offers syntax-highlighted text/html).
inputEl.addEventListener('paste', (e) => {
  const dt = e.clipboardData;
  if (!dt || !dt.types.includes('text/html')) return;
  const plain = dt.getData('text/plain') || '';
  if (/^\s*</.test(plain) && />\s*$/.test(plain)) return;
  let html = dt.getData('text/html');
  if (!html) return;
  const frag = html.match(/<!--StartFragment-->([\s\S]*?)<!--EndFragment-->/);
  if (frag) html = frag[1];
  else if (/<body[\s>]/i.test(html)) {
    html = new DOMParser().parseFromString(html, 'text/html').body.innerHTML;
  }
  e.preventDefault();
  inputEl.setRangeText(html.trim(), inputEl.selectionStart, inputEl.selectionEnd, 'end');
  convert();
});

function loadFile(file) {
  if (!file) return;
  if (file.size > 10 * 1024 * 1024) {
    showError('That file is larger than 10 MB — paste a smaller excerpt instead.');
    return;
  }
  file.text().then((text) => {
    inputEl.value = text;
    downloadName = `${file.name.replace(/\.(x?html?)$/i, '') || 'converted'}.md`;
    convert();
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
  downloadName = 'converted.md';
  convert();
});

btnClear.addEventListener('click', () => {
  inputEl.value = '';
  downloadName = 'converted.md';
  convert();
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
    label.textContent = 'Copy Markdown';
  }, 1500);
});

btnDownload.addEventListener('click', () => {
  const text = outputEl.value.endsWith('\n') ? outputEl.value : `${outputEl.value}\n`;
  const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = downloadName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

// ---------------------------------------------------------------------------
// Init

syncOptionUI();
inputEl.value = SAMPLE;
convert();
