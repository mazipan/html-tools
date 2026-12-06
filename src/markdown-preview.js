import { marked } from 'marked';

(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);

  // ── 1. Constants & defaults ─────────────────────────────────
  const PREFS_KEY = 'markdown-preview:prefs';
  const DEFAULTS = { view: 'preview', breaks: false, sync: true };
  const SAMPLE = `# Markdown Preview

Welcome to the **Markdown Preview** tool. Edit on the left, see the result here instantly.

## Features

- **Bold** and _italic_ text
- ~~Strikethrough~~
- Inline \`code\` and fenced code blocks
- Tables, task lists, and blockquotes (GitHub Flavored Markdown)

## Code example

\`\`\`javascript
function greet(name) {
  return \`Hello, \${name}!\`;
}
console.log(greet('World'));
\`\`\`

## Table

| Language   | Stars | Typed |
|------------|------:|-------|
| TypeScript | ⭐⭐⭐  | Yes   |
| Python     | ⭐⭐⭐  | Optional |
| Go         | ⭐⭐   | Yes   |

## Task list

- [x] Write Markdown
- [x] See live preview
- [ ] Share with friends

## Blockquote

> "Any fool can write code that a computer can understand.
> Good programmers write code that humans can understand."
> — Martin Fowler

---

Links like [mazipan.space](https://mazipan.space) open in a new tab.
`;

  // Sanitizer allowlist. Raw HTML inside Markdown is rendered, but only these
  // elements and attributes survive; everything else is dropped or unwrapped.
  const ALLOWED_TAGS = new Set(
    'a abbr b bdi bdo blockquote br caption center cite code col colgroup dd del details dfn div dl dt em figcaption figure h1 h2 h3 h4 h5 h6 hr i img input ins kbd li mark ol p pre q rp rt ruby s samp small span strong sub summary sup table tbody td tfoot th thead time tr tt u ul var wbr'.split(
      ' ',
    ),
  );
  // Removed with their content (and reported).
  const DROP_TAGS = new Set(
    'script style iframe frame frameset object embed applet form textarea select button option link meta base svg math template noscript audio video canvas portal dialog'.split(
      ' ',
    ),
  );
  const GLOBAL_ATTRS = new Set(['title', 'lang', 'dir']);
  const TAG_ATTRS = {
    a: ['href'],
    img: ['src', 'alt', 'width', 'height'],
    td: ['colspan', 'rowspan', 'align'],
    th: ['colspan', 'rowspan', 'align', 'scope'],
    ol: ['start', 'reversed', 'type'],
    li: ['value'],
    input: ['type', 'checked'],
    code: ['class'],
    details: ['open'],
    col: ['span'],
    colgroup: ['span'],
    time: ['datetime'],
    abbr: [],
    q: ['cite'],
    blockquote: ['cite'],
  };
  const SAFE_URL = /^(?:https?:|mailto:|tel:|#|\/|\.\.?\/|[^:]*$)/i;
  const SAFE_IMG = /^(?:https?:|\/|\.\.?\/|data:image\/(?:png|jpe?g|gif|webp|avif);|[^:]*$)/i;

  // ── 2. State ────────────────────────────────────────────────
  const state = { ...DEFAULTS, ...loadPrefs(), stem: '', html: '' };

  // ── 3. Elements ─────────────────────────────────────────────
  const els = {
    editor: $('editor'),
    file: $('file'),
    inEditor: $('in-editor'),
    inMeta: $('in-meta'),
    inActions: $('in-actions'),
    breaks: $('opt-breaks'),
    sync: $('opt-sync'),
    empty: $('empty'),
    warn: $('warn'),
    preview: $('preview'),
    html: $('html'),
    outActions: $('out-actions'),
    outMeta: $('out-meta'),
    outNote: $('out-note'),
    copyMd: $('btn-copy-md'),
    copyHtml: $('btn-copy-html'),
  };

  // ── 4. Pure logic ───────────────────────────────────────────
  function loadPrefs() {
    try {
      const p = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
      return p && typeof p === 'object' ? p : {};
    } catch {
      return {};
    }
  }
  function savePrefs() {
    const { view, breaks, sync } = state;
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify({ view, breaks, sync }));
    } catch {}
  }

  function toHtml(md, breaks) {
    return marked.parse(md, { gfm: true, breaks, async: false });
  }

  // Parse into an inert document (no scripts run, nothing loads) and keep
  // only allowlisted elements / attributes. Returns the fragment's nodes and
  // a report of what was removed.
  function sanitize(html) {
    const doc = new DOMParser().parseFromString(`<!doctype html><body>${html}`, 'text/html');
    const report = { tags: new Map(), handlers: 0, urls: 0, styles: 0 };
    const walk = (parent) => {
      for (const node of [...parent.childNodes]) {
        if (node.nodeType === Node.COMMENT_NODE) {
          node.remove();
          continue;
        }
        if (node.nodeType !== Node.ELEMENT_NODE) continue;
        const tag = node.localName;
        if (
          DROP_TAGS.has(tag) ||
          (tag === 'input' && (node.getAttribute('type') || '').toLowerCase() !== 'checkbox')
        ) {
          report.tags.set(tag, (report.tags.get(tag) || 0) + 1);
          node.remove();
          continue;
        }
        walk(node);
        if (!ALLOWED_TAGS.has(tag)) {
          node.replaceWith(...node.childNodes);
          continue;
        }
        const allowed = TAG_ATTRS[tag] || [];
        for (const { name, value } of [...node.attributes]) {
          if (name.startsWith('on')) {
            report.handlers++;
            node.removeAttribute(name);
            continue;
          }
          if (name === 'style' || name === 'class') {
            if (name === 'class' && tag === 'code' && /^language-[\w+#.-]+$/.test(value)) continue;
            report.styles++;
            node.removeAttribute(name);
            continue;
          }
          if (!GLOBAL_ATTRS.has(name) && !allowed.includes(name)) {
            node.removeAttribute(name);
            continue;
          }
          if (name === 'href' || name === 'cite' || name === 'src') {
            const v = value.replace(/[\u0000- \u007f]/g, '');
            if (!(name === 'src' ? SAFE_IMG : SAFE_URL).test(v)) {
              report.urls++;
              node.removeAttribute(name);
            }
          }
        }
        if (
          tag === 'a' &&
          node.hasAttribute('href') &&
          !node.getAttribute('href').startsWith('#')
        ) {
          node.setAttribute('target', '_blank');
          node.setAttribute('rel', 'noopener noreferrer');
        }
        if (tag === 'img') {
          node.setAttribute('loading', 'lazy');
          node.setAttribute('referrerpolicy', 'no-referrer');
        }
        if (tag === 'input') node.setAttribute('disabled', '');
      }
    };
    walk(doc.body);
    return { nodes: [...doc.body.childNodes], report };
  }

  function warnings(report) {
    const notes = [];
    if (report.tags.size) {
      const list = [...report.tags].map(([t, n]) => `${n} <${t}>`).join(', ');
      notes.push(
        `Removed ${list} from the preview — embedded scripts, frames, forms and media never run here. Copy HTML keeps them.`,
      );
    }
    if (report.handlers)
      notes.push(
        `Removed ${plural(report.handlers, 'inline event handler')} (on… attributes) from the preview.`,
      );
    if (report.urls)
      notes.push(
        `Removed ${plural(report.urls, 'unsafe link')} (javascript:, data: or other non-web URLs) from the preview.`,
      );
    if (report.styles)
      notes.push(
        `Ignored ${plural(report.styles, 'style or class attribute')} in raw HTML — the preview uses its own styles.`,
      );
    return notes;
  }

  function formatBytes(n) {
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} kB`;
    return `${(n / 1024 / 1024).toFixed(2)} MB`;
  }
  const byteLen = (s) => new TextEncoder().encode(s).length;
  const plural = (n, w) => `${n.toLocaleString()} ${w}${n === 1 ? '' : 's'}`;
  const countWords = (s) => (s.trim() ? s.trim().split(/\s+/).length : 0);

  // ── 5. Render ───────────────────────────────────────────────
  function show(el, on) {
    el.classList.toggle('hidden', !on);
  }

  function renderOptions() {
    els.breaks.checked = !!state.breaks;
    els.sync.checked = !!state.sync;
    document
      .querySelectorAll('[data-view]')
      .forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === state.view)));
  }

  function updateMeta() {
    const v = els.editor.value;
    const caret = els.editor.selectionStart ?? 0;
    const before = v.slice(0, caret);
    const parts = [`Ln ${before.split('\n').length}, Col ${caret - before.lastIndexOf('\n')}`];
    if (v)
      parts.push(
        plural(countWords(v), 'word'),
        plural(v.split('\n').length, 'line'),
        formatBytes(byteLen(v)),
      );
    els.inMeta.textContent = parts.join(' · ');
  }

  function render() {
    const md = els.editor.value;
    const has = md.trim().length > 0;
    show(els.inActions, md.length > 0);
    updateMeta();
    show(els.empty, !has);
    show(els.outActions, has);
    show(els.outNote, has && state.view === 'preview');
    if (!has) {
      state.html = '';
      els.preview.replaceChildren();
      els.html.textContent = '';
      els.outMeta.textContent = '';
      show(els.preview, false);
      show(els.html, false);
      show(els.warn, false);
      return;
    }
    state.html = toHtml(md, state.breaks);
    const { nodes, report } = sanitize(state.html);
    els.preview.replaceChildren(...nodes);
    els.html.textContent = state.html;
    show(els.preview, state.view === 'preview');
    show(els.html, state.view === 'html');
    const notes = warnings(report);
    els.warn.replaceChildren(
      ...notes.map((t) => {
        const p = document.createElement('p');
        p.textContent = t;
        return p;
      }),
    );
    show(els.warn, notes.length > 0);
    renderStats();
  }

  function renderStats() {
    const p = els.preview;
    const n = (sel) => p.querySelectorAll(sel).length;
    const parts = [plural(n('h1,h2,h3,h4,h5,h6'), 'heading'), plural(n('a[href]'), 'link')];
    if (n('img')) parts.push(plural(n('img'), 'image'));
    if (n('table')) parts.push(plural(n('table'), 'table'));
    parts.push(formatBytes(byteLen(state.html)));
    els.outMeta.replaceChildren(
      ...parts.map((t) => {
        const s = document.createElement('span');
        s.textContent = t;
        return s;
      }),
    );
  }

  // ── 6. Events ───────────────────────────────────────────────
  let timer;
  els.editor.addEventListener('input', () => {
    if (!els.editor.value) state.stem = '';
    clearTimeout(timer);
    timer = setTimeout(render, els.editor.value.length > 2e5 ? 350 : 150);
  });
  ['keyup', 'click', 'select'].forEach((ev) => els.editor.addEventListener(ev, updateMeta));
  els.editor.addEventListener('keydown', (e) => {
    if (e.key === 'Tab' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      document.execCommand('insertText', false, '  ');
    }
  });

  function setInput(text, stem = '') {
    state.stem = stem;
    els.editor.value = text;
    els.editor.scrollTop = 0;
    els.editor.setSelectionRange(0, 0);
    els.preview.scrollTop = 0;
    render();
  }
  function loadSample() {
    setInput(SAMPLE);
    els.editor.focus();
  }
  $('btn-sample').addEventListener('click', loadSample);
  $('btn-sample-2').addEventListener('click', loadSample);
  $('btn-open').addEventListener('click', () => els.file.click());
  $('btn-clear').addEventListener('click', () => {
    setInput('');
    els.editor.focus();
  });

  async function loadFile(file) {
    if (!file) return;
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
    els.inEditor.classList.add('mp-drop');
  });
  document.addEventListener('dragleave', (e) => {
    if (!hasFiles(e)) return;
    if (--dragDepth <= 0) {
      dragDepth = 0;
      els.inEditor.classList.remove('mp-drop');
    }
  });
  document.addEventListener('dragover', (e) => {
    if (hasFiles(e)) e.preventDefault();
  });
  document.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    els.inEditor.classList.remove('mp-drop');
    loadFile(e.dataTransfer.files[0]);
  });

  // Options
  els.breaks.addEventListener('change', () => {
    state.breaks = els.breaks.checked;
    savePrefs();
    render();
  });
  els.sync.addEventListener('change', () => {
    state.sync = els.sync.checked;
    savePrefs();
  });
  document.querySelectorAll('[data-view]').forEach((b) =>
    b.addEventListener('click', () => {
      if (state.view === b.dataset.view) return;
      state.view = b.dataset.view;
      savePrefs();
      renderOptions();
      render();
    }),
  );

  // Proportional scroll sync between the editor and whichever output view is shown.
  let syncing = false;
  const outScroller = () => (state.view === 'html' ? els.html : els.preview);
  const syncFrom = (src, dst) => {
    if (!state.sync || syncing) return;
    const max = src.scrollHeight - src.clientHeight;
    if (max <= 0) return;
    syncing = true;
    dst.scrollTop = (src.scrollTop / max) * (dst.scrollHeight - dst.clientHeight);
    requestAnimationFrame(() => {
      syncing = false;
    });
  };
  els.editor.addEventListener('scroll', () => syncFrom(els.editor, outScroller()));
  els.preview.addEventListener('scroll', () => syncFrom(els.preview, els.editor));
  els.html.addEventListener('scroll', () => syncFrom(els.html, els.editor));

  // Output actions
  function flash(btn, text = '✓ Copied!') {
    const orig = btn.innerHTML;
    btn.textContent = text;
    setTimeout(() => {
      btn.innerHTML = orig;
    }, 1500);
  }
  function flashIcon(btn, ok) {
    const orig = btn.innerHTML;
    btn.innerHTML = ok ? '<span aria-hidden="true">✓</span>' : '<span aria-hidden="true">!</span>';
    btn.setAttribute('aria-label', ok ? 'Copied' : 'Copy failed');
    setTimeout(() => {
      btn.innerHTML = orig;
      btn.setAttribute('aria-label', 'Copy Markdown');
    }, 1500);
  }
  function download(text, name, type) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  els.copyMd.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(els.editor.value);
      flashIcon(els.copyMd, true);
    } catch {
      flashIcon(els.copyMd, false);
    }
  });
  els.copyHtml.addEventListener('click', async () => {
    if (!state.html) return;
    try {
      await navigator.clipboard.writeText(state.html);
      flash(els.copyHtml);
    } catch {
      flash(els.copyHtml, 'Copy failed');
    }
  });
  $('btn-download-md').addEventListener('click', () => {
    download(els.editor.value, `${state.stem || 'markdown-preview'}.md`, 'text/markdown');
  });
  $('btn-download-html').addEventListener('click', () => {
    if (!state.html) return;
    const title = (
      els.preview.querySelector('h1')?.textContent ||
      state.stem ||
      'Markdown'
    ).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
    const doc = `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>${title}</title>\n</head>\n<body>\n${state.html}</body>\n</html>\n`;
    download(doc, `${state.stem || 'markdown-preview'}.html`, 'text/html');
  });

  // ── 7. Init ─────────────────────────────────────────────────
  renderOptions();
  render();
})();
