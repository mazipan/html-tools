import { dump, loadAll } from 'js-yaml';

(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);

  // ── 1. Constants & defaults ─────────────────────────────────
  const PREFS_KEY = 'yaml-formatter:prefs';
  const DEFAULTS = {
    indent: 2,
    quotes: 'single',
    width: '80',
    sort: false,
    flow: false,
    refs: false,
  };
  const QUOTES = ['single', 'double', 'always-single', 'always-double'];
  const WIDTHS = ['60', '80', '100', '120', '-1'];
  const FLOW_MAX = 60;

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
  released: 2024-06-01
  regions: [sg, id, my, th]
`;

  // ── 2. State ────────────────────────────────────────────────
  const state = { ...DEFAULTS, ...loadPrefs(), fileStem: '', result: null };

  // ── 3. Elements ─────────────────────────────────────────────
  const els = {
    input: $('input'),
    file: $('file'),
    inEditor: $('in-editor'),
    inMeta: $('in-meta'),
    inBadge: $('in-badge'),
    clear: $('btn-clear'),
    quotes: $('quotes'),
    width: $('line-width'),
    sort: $('sort-keys'),
    flow: $('flow-arrays'),
    refs: $('keep-refs'),
    reset: $('btn-reset'),
    outActions: $('out-actions'),
    empty: $('empty'),
    error: $('error'),
    errorWhere: $('error-where'),
    errorMsg: $('error-msg'),
    errorSnippet: $('error-snippet'),
    goto: $('btn-goto'),
    warn: $('warn'),
    output: $('output'),
    outMeta: $('out-meta'),
    copy: $('btn-copy'),
    download: $('btn-download'),
  };

  // ── 4. Pure logic ───────────────────────────────────────────
  function loadPrefs() {
    try {
      const p = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') || {};
      const out = {};
      if (p.indent === 2 || p.indent === 4) out.indent = p.indent;
      if (QUOTES.includes(p.quotes)) out.quotes = p.quotes;
      if (WIDTHS.includes(p.width)) out.width = p.width;
      for (const k of ['sort', 'flow', 'refs']) if (typeof p[k] === 'boolean') out[k] = p[k];
      return out;
    } catch {
      return {};
    }
  }
  function savePrefs() {
    const { indent, quotes, width, sort, flow, refs } = state;
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify({ indent, quotes, width, sort, flow, refs }));
    } catch {}
  }
  const isDefault = () => Object.keys(DEFAULTS).every((k) => state[k] === DEFAULTS[k]);

  function dumpOptions(opts) {
    return {
      indent: opts.indent,
      sortKeys: opts.sort,
      lineWidth: Number(opts.width),
      noRefs: !opts.refs,
      quotingType: opts.quotes.endsWith('double') ? '"' : "'",
      forceQuotes: opts.quotes.startsWith('always'),
    };
  }

  // Values js-yaml can't emit the way we want are swapped for unique placeholder
  // strings before dumping, then each placeholder is replaced by its final text:
  //  · short scalar-only arrays → flow style ([a, b, c]) when "Short arrays inline" is on
  //    (js-yaml only offers a depth-based flowLevel);
  //  · timestamps → their original shape: a date-only value stays 2024-06-01 instead of
  //    becoming 2024-06-01T00:00:00.000Z.
  const isScalar = (v) => v === null || ['string', 'number', 'boolean'].includes(typeof v);

  function dateText(d) {
    const iso = d.toISOString();
    return iso.endsWith('T00:00:00.000Z') ? iso.slice(0, 10) : iso.replace('.000Z', 'Z');
  }

  function swapValues(value, ctx, seen = new Map()) {
    if (value instanceof Date) {
      if (Number.isNaN(value.getTime())) return value;
      ctx.table.push(dateText(value));
      return `__yf${ctx.nonce}_${ctx.table.length - 1}__`;
    }
    if (Array.isArray(value) && ctx.flow && value.length && value.every(isScalar)) {
      const flow = dump(value, { ...ctx.opts, flowLevel: 0, lineWidth: -1 }).trim();
      if (flow.length <= FLOW_MAX && !flow.includes('\n')) {
        ctx.table.push(flow);
        return `__yf${ctx.nonce}_${ctx.table.length - 1}__`;
      }
    }
    if (!value || typeof value !== 'object' || ArrayBuffer.isView(value)) return value;
    // Keep shared references shared so "Anchors for repeats" still sees them.
    if (seen.has(value)) return seen.get(value);
    const out = Array.isArray(value) ? [] : {};
    seen.set(value, out);
    for (const k of Object.keys(value)) out[k] = swapValues(value[k], ctx, seen);
    return out;
  }

  function dumpDoc(doc, opts) {
    const ctx = {
      table: [],
      nonce: Math.random().toString(36).slice(2, 8),
      flow: state.flow,
      opts,
    };
    const swapped = swapValues(doc, ctx);
    let text = dump(swapped, opts);
    if (ctx.table.length) {
      // Placeholders may come back quoted when "Always quote" is on — drop those quotes too.
      const re = new RegExp(`(['"]?)__yf${ctx.nonce}_(\\d+)__\\1`, 'g');
      text = text.replace(re, (_, _q, i) => ctx.table[Number(i)]);
    }
    return text;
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

  // One pass over the source lines (outside quotes) for things the re-emit loses:
  // comments, aliases, merge keys and integers beyond 2^53.
  function scanSource(src) {
    const found = { comments: 0, aliases: 0, merges: 0, lossy: [] };
    for (const line of src.split('\n')) {
      let q = '';
      let code = '';
      for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (q) {
          if (c === q) q = '';
          continue;
        }
        if ((c === '"' || c === "'") && (i === 0 || /[\s:[{,-]/.test(line[i - 1]))) q = c;
        else if (c === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
          found.comments++;
          break;
        } else code += c;
      }
      if (/^\s*(?:-\s+)?<<\s*:/.test(code)) found.merges++;
      found.aliases += (code.match(/(?:^|[\s,[{:-])\*[^\s,[\]{}]+/g) || []).length;
      for (const m of code.matchAll(/(?:^|[\s:[,{-])(-?\d{16,})(?=\s*$|\s*[,\]}])/g)) {
        if (
          found.lossy.length < 3 &&
          !Number.isSafeInteger(Number(m[1])) &&
          BigInt(m[1]) !== BigInt(Number(m[1]))
        )
          found.lossy.push(m[1]);
      }
    }
    return found;
  }

  function lineColToPos(text, line, col) {
    const lines = text.split('\n');
    let pos = 0;
    for (let i = 0; i < line - 1 && i < lines.length; i++) pos += lines[i].length + 1;
    return Math.min(text.length, pos + col - 1);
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
      if (n === line) out.push(`  ${' '.repeat(width)} │ ${' '.repeat(Math.max(0, col - 1))}^`);
    }
    return out.join('\n');
  }

  function formatBytes(n) {
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} kB`;
    return `${(n / 1024 / 1024).toFixed(2)} MB`;
  }
  const byteLen = (s) => new TextEncoder().encode(s).length;
  const plural = (n, w) => `${n.toLocaleString()} ${w}${n === 1 ? '' : 's'}`;

  // ── Syntax highlight (input is escaped; output is trusted markup) ──
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const tag = (cls, s) => `<span class="${cls}">${esc(s)}</span>`;
  const YAML_NUM =
    /^[-+]?(?:\d[\d_]*(?:\.\d*)?(?:[eE][-+]?\d+)?|\.\d+(?:[eE][-+]?\d+)?|0x[\da-fA-F_]+|0o[0-7_]+|\.inf|\.Inf|\.INF|\.nan|\.NaN|\.NAN)$/;
  function scalarClass(word) {
    if (/^(?:true|false|True|False|TRUE|FALSE)$/.test(word)) return 'json-bool';
    if (/^(?:null|Null|NULL|~)$/.test(word)) return 'json-null';
    if (YAML_NUM.test(word)) return 'json-number';
    return 'json-string';
  }

  // One YAML line → markup. `st` carries flow depth and block-scalar state across lines.
  function highlightLine(line, st) {
    const indent = line.match(/^[ \t]*/)[0].length;
    if (st.block >= 0) {
      if (!line.trim() || indent > st.block) return tag('json-string', line);
      st.block = -1;
    }
    if (/^(?:---|\.\.\.)(?:\s|$)/.test(line))
      return tag('json-punct', line.slice(0, 3)) + highlightRest(line.slice(3), st, indent);
    let out = esc(line.slice(0, indent));
    let i = indent;
    while (line[i] === '-' && (i + 1 === line.length || line[i + 1] === ' ')) {
      out += tag('json-punct', '-');
      i++;
      while (line[i] === ' ') {
        out += ' ';
        i++;
      }
    }
    return out + highlightRest(line.slice(i), st, indent);
  }

  function highlightRest(s, st, indent) {
    let out = '';
    let i = 0;
    const n = s.length;
    while (i < n) {
      const c = s[i];
      if (c === ' ' || c === '\t') {
        out += c;
        i++;
        continue;
      }
      if (c === '#' && (i === 0 || /\s/.test(s[i - 1]))) {
        out += tag('yf-comment', s.slice(i));
        break;
      }
      if (c === '"' || c === "'") {
        let j = i + 1;
        while (j < n) {
          if (c === '"' && s[j] === '\\') {
            j += 2;
            continue;
          }
          if (s[j] === c) {
            if (c === "'" && s[j + 1] === "'") {
              j += 2;
              continue;
            }
            j++;
            break;
          }
          j++;
        }
        const isKey = /^\s*:(?:\s|$)/.test(s.slice(j)) || (st.flow > 0 && /^\s*:/.test(s.slice(j)));
        out += tag(isKey ? 'json-key' : 'json-string', s.slice(i, j));
        i = j;
        continue;
      }
      if ((c === '&' || c === '*') && /[^\s,[\]{}]/.test(s[i + 1] || '')) {
        let j = i + 1;
        while (j < n && !/[\s,[\]{}]/.test(s[j])) j++;
        out += tag('yf-anchor', s.slice(i, j));
        i = j;
        continue;
      }
      if (c === '!') {
        let j = i + 1;
        while (j < n && !/\s/.test(s[j])) j++;
        out += tag('yf-tag', s.slice(i, j));
        i = j;
        continue;
      }
      if ('[{'.includes(c)) {
        st.flow++;
        out += tag('json-punct', c);
        i++;
        continue;
      }
      if (']}'.includes(c)) {
        st.flow = Math.max(0, st.flow - 1);
        out += tag('json-punct', c);
        i++;
        continue;
      }
      if (c === ',' && st.flow > 0) {
        out += tag('json-punct', c);
        i++;
        continue;
      }
      if (c === ':' && (i + 1 === n || /\s/.test(s[i + 1]) || st.flow > 0)) {
        out += tag('json-punct', c);
        i++;
        continue;
      }
      if ((c === '|' || c === '>') && /^[|>][-+0-9]*\s*(?:#.*)?$/.test(s.slice(i))) {
        st.block = indent;
        const m = s.slice(i).match(/^[|>][-+0-9]*/)[0];
        out += tag('json-punct', m);
        i += m.length;
        continue;
      }
      if (c === '-' && s[i + 1] === ' ' && st.flow === 0) {
        out += tag('json-punct', '-');
        i++;
        continue;
      }
      // Plain scalar: runs to ": ", " #", end of line, or a flow indicator.
      let j = i;
      while (j < n) {
        const d = s[j];
        if (
          d === ':' &&
          (j + 1 === n || /\s/.test(s[j + 1]) || (st.flow > 0 && ',[]{}'.includes(s[j + 1])))
        )
          break;
        if (d === '#' && /\s/.test(s[j - 1])) break;
        if (st.flow > 0 && ',[]{}'.includes(d)) break;
        j++;
      }
      const word = s.slice(i, j).replace(/\s+$/, '');
      const trail = s.slice(i + word.length, j);
      out += tag(s[j] === ':' ? 'json-key' : scalarClass(word), word) + trail;
      i = j;
    }
    return out;
  }

  function highlightYaml(yaml) {
    const st = { flow: 0, block: -1 };
    const lines = yaml.split('\n');
    const pad = String(lines.length).length;
    return lines
      .map(
        (l, i) =>
          `<span class="line-num">${String(i + 1).padStart(pad)}</span>${highlightLine(l, st)}`,
      )
      .join('\n');
  }

  // ── 5. Render ───────────────────────────────────────────────
  const show = (el, on) => el.classList.toggle('hidden', !on);
  const setPressed = (btn, on) => {
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-pressed', String(on));
  };

  function renderOptions() {
    document
      .querySelectorAll('[data-indent]')
      .forEach((b) => setPressed(b, Number(b.dataset.indent) === state.indent));
    els.quotes.value = state.quotes;
    els.width.value = state.width;
    els.sort.checked = state.sort;
    els.flow.checked = state.flow;
    els.refs.checked = state.refs;
    show(els.reset, !isDefault());
  }

  function run() {
    const src = els.input.value;
    show(els.clear, src.length > 0);
    updateInputMeta();
    show(els.error, false);
    show(els.warn, false);
    if (!src.trim()) {
      state.result = null;
      setBadge(null);
      renderOutput();
      return;
    }
    const t0 = performance.now();
    let text;
    let docs;
    try {
      docs = loadAll(src);
      const opts = dumpOptions(state);
      const parts = docs.map((d) =>
        d === undefined ? '' : fixDashes(dumpDoc(d, opts), opts.indent),
      );
      text = (parts.length > 1 ? parts.map((p) => `---\n${p}`).join('') : parts[0] || '').replace(
        /\n$/,
        '',
      );
    } catch (err) {
      state.result = null;
      setBadge('error', 'Invalid YAML');
      renderOutput();
      renderError(err, src);
      return;
    }
    state.result = {
      text,
      docs: docs.length,
      scan: scanSource(src),
      inBytes: byteLen(src),
      ms: Math.max(1, Math.round(performance.now() - t0)),
    };
    setBadge('done', docs.length > 1 ? `Valid YAML · ${docs.length} docs` : 'Valid YAML');
    renderOutput();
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

  function renderError(err, src) {
    const mark = err && err.mark;
    const reason = String((err && (err.reason || err.message)) || err).split('\n')[0];
    if (mark) {
      const line = mark.line + 1;
      const col = mark.column + 1;
      const pos =
        typeof mark.position === 'number'
          ? Math.min(mark.position, src.length)
          : lineColToPos(src, line, col);
      els.errorWhere.textContent = `Invalid YAML — line ${line}, column ${col}`;
      els.errorSnippet.textContent = snippet(src, line, col);
      els.goto.onclick = () => revealInInput(pos);
    } else {
      els.errorWhere.textContent = 'Invalid YAML';
    }
    els.errorMsg.textContent =
      reason.charAt(0).toUpperCase() + reason.slice(1) + (/[.!?]$/.test(reason) ? '' : '.');
    show(els.errorSnippet, !!mark);
    show(els.goto, !!mark);
    show(els.error, true);
    show(els.empty, false);
  }

  function renderWarnings() {
    const { scan } = state.result;
    const notes = [];
    if (scan.comments)
      notes.push(
        `${plural(scan.comments, 'comment')} ${scan.comments === 1 ? 'is' : 'are'} not kept — YAML comments aren't part of the data, so they're lost on re-emit.`,
      );
    if (scan.merges)
      notes.push(
        `${plural(scan.merges, 'merge key')} (<<) ${scan.merges === 1 ? 'is' : 'are'} expanded into the mappings that use ${scan.merges === 1 ? 'it' : 'them'}.`,
      );
    if (scan.aliases && !state.refs)
      notes.push(
        `${scan.aliases.toLocaleString()} ${scan.aliases === 1 ? 'alias (*name) is expanded into a copy' : 'aliases (*name) are expanded into copies'} — turn on Anchors for repeats to keep references.`,
      );
    else if (scan.aliases)
      notes.push("Anchors are renamed (&ref_0, &ref_1, …) — the original names aren't kept.");
    if (scan.lossy.length)
      notes.push(
        `Integers beyond 2^53 lose precision: ${scan.lossy[0]} becomes ${Number(scan.lossy[0])}. Quote them to keep every digit.`,
      );
    els.warn.replaceChildren(
      ...notes.map((t) => Object.assign(document.createElement('p'), { textContent: t })),
    );
    show(els.warn, notes.length > 0);
  }

  function renderOutput() {
    const r = state.result;
    show(els.outActions, !!r);
    show(els.output, !!r);
    show(els.empty, !r && els.error.classList.contains('hidden'));
    if (!r) {
      els.output.replaceChildren();
      els.outMeta.replaceChildren();
      return;
    }
    renderWarnings();
    els.output.innerHTML = highlightYaml(r.text);
    const out = byteLen(r.text);
    const delta = r.inBytes ? Math.round(((out - r.inBytes) / r.inBytes) * 100) : 0;
    els.outMeta.replaceChildren();
    const add = (text, cls) => {
      const s = document.createElement('span');
      s.textContent = text;
      if (cls) s.className = cls;
      els.outMeta.append(s);
    };
    add(plural(r.docs, 'document'));
    add(plural(r.text.split('\n').length, 'line'));
    add(formatBytes(out));
    if (delta)
      add(
        `${delta > 0 ? '+' : '−'}${Math.abs(delta)}%`,
        delta < 0 ? 'delta-good' : 'delta-neutral',
      );
    add(`${r.ms} ms`);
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

  // ── 6. Events ───────────────────────────────────────────────
  let timer;
  els.input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(run, els.input.value.length > 200000 ? 500 : 200);
  });
  ['keyup', 'click', 'select'].forEach((ev) => els.input.addEventListener(ev, updateInputMeta));
  els.input.addEventListener('keydown', (e) => {
    if (e.key === 'Tab' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      // YAML forbids tabs for indentation — insert spaces (one Indent step) instead.
      e.preventDefault();
      document.execCommand('insertText', false, ' '.repeat(state.indent));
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
    els.inEditor.classList.add('yf-drop');
  });
  document.addEventListener('dragleave', (e) => {
    if (!hasFiles(e)) return;
    if (--dragDepth <= 0) {
      dragDepth = 0;
      els.inEditor.classList.remove('yf-drop');
    }
  });
  document.addEventListener('dragover', (e) => {
    if (hasFiles(e)) e.preventDefault();
  });
  document.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    els.inEditor.classList.remove('yf-drop');
    loadFile(e.dataTransfer.files[0]);
  });

  // Options
  const setOpt = (key, value) => {
    state[key] = value;
    savePrefs();
    renderOptions();
    run();
  };
  document
    .querySelectorAll('[data-indent]')
    .forEach((b) => b.addEventListener('click', () => setOpt('indent', Number(b.dataset.indent))));
  els.quotes.addEventListener('change', () => setOpt('quotes', els.quotes.value));
  els.width.addEventListener('change', () => setOpt('width', els.width.value));
  els.sort.addEventListener('change', () => setOpt('sort', els.sort.checked));
  els.flow.addEventListener('change', () => setOpt('flow', els.flow.checked));
  els.refs.addEventListener('change', () => setOpt('refs', els.refs.checked));
  els.reset.addEventListener('click', () => {
    Object.assign(state, DEFAULTS);
    savePrefs();
    renderOptions();
    run();
    els.quotes.focus();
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
      await navigator.clipboard.writeText(state.result.text);
      flash(els.copy);
    } catch {
      flash(els.copy, 'Copy failed');
    }
  }
  els.copy.addEventListener('click', copyOutput);
  els.download.addEventListener('click', () => {
    if (!state.result) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(
      new Blob([`${state.result.text}\n`], { type: 'application/yaml' }),
    );
    a.download = `${state.fileStem || 'yaml-formatter'}.yaml`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });

  // Ctrl/⌘+Enter: re-run now (skip the debounce) and copy the result.
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      clearTimeout(timer);
      run();
      copyOutput();
    }
  });

  // ── 7. Init ─────────────────────────────────────────────────
  renderOptions();
  run();
})();
