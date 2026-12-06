import {
  formatDialect,
  sql,
  mysql,
  mariadb,
  postgresql,
  sqlite,
  transactsql,
  plsql,
  bigquery,
  snowflake,
  redshift,
} from 'sql-formatter';

(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);

  // ── 1. Constants & defaults ─────────────────────────────────
  const DIALECTS = {
    sql,
    mysql,
    mariadb,
    postgresql,
    sqlite,
    transactsql,
    plsql,
    bigquery,
    snowflake,
    redshift,
  };
  const BACKSLASH_ESCAPES = new Set(['mysql', 'mariadb', 'bigquery']);
  const HASH_COMMENTS = new Set(['mysql', 'mariadb', 'bigquery']);
  const PREFS_KEY = 'sql-formatter:prefs';
  const DEFAULTS = { style: 'format', dialect: 'sql', indent: '2', keywordCase: 'upper' };
  const CASES = ['upper', 'lower', 'capitalize', 'preserve'];

  const SAMPLE = `select u.id, u.name, count(o.id) as order_count, sum(o.total) as revenue
from users u left join orders o on o.user_id = u.id and o.status <> 'cancelled'
where u.created_at >= '2024-01-01' and (u.country = 'SG' or u.country = 'ID') -- active markets
group by u.id, u.name having count(o.id) > 2 order by revenue desc limit 20;
update users set last_seen = current_timestamp where id in (select user_id from sessions where expires_at > now());`;

  // Highlighting only: a broad keyword list shared by the common dialects.
  const KEYWORDS = new Set(
    `add all alter and any as asc between by case cast check column commit constraint create cross current_date
    current_time current_timestamp database default delete desc distinct drop else end except exists false fetch
    for foreign from full grant group having if ilike in index inner insert intersect into is join key left like
    limit natural not null offset on or order outer over partition primary procedure references replace returning
    revoke right rollback row rows select set table then to top transaction trigger true truncate union unique update
    using values view when where window with recursive begin declare exec execute function returns language lateral
    materialized merge matched qualify rank interval int integer bigint smallint varchar char text boolean bool date
    time timestamp numeric decimal float double real serial uuid json jsonb nvarchar bit auto_increment identity
    temporary temp cascade restrict nulls first last range unbounded preceding following current filter within
    collate escape similar any some only share nowait skip locked`
      .split(/\s+/)
      .filter(Boolean),
  );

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
    dialect: $('dialect'),
    indentGroup: $('indent-group'),
    outTitle: $('out-title'),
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
      if (p.style === 'format' || p.style === 'minify') out.style = p.style;
      if (p.dialect && DIALECTS[p.dialect]) out.dialect = p.dialect;
      if (['2', '4', 'tab'].includes(p.indent)) out.indent = p.indent;
      if (CASES.includes(p.keywordCase)) out.keywordCase = p.keywordCase;
      return out;
    } catch {
      return {};
    }
  }
  function savePrefs() {
    const { style, dialect, indent, keywordCase } = state;
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify({ style, dialect, indent, keywordCase }));
    } catch {}
  }

  function runFormatter(src, opts, kwCase, indentOpts) {
    return formatDialect(src, {
      dialect: DIALECTS[opts.dialect],
      keywordCase: kwCase,
      dataTypeCase: kwCase,
      functionCase: kwCase,
      logicalOperatorNewline: 'before',
      ...indentOpts,
    });
  }

  // sql-formatter has no "Capitalize" mode. Format twice (UPPER and lower): the two outputs are
  // identical in layout and differ only where the formatter re-cased a keyword, so any word that
  // differs between them is a keyword — capitalize those, keep everything else as-is.
  function formatCapitalized(src, opts, indentOpts) {
    const up = runFormatter(src, opts, 'upper', indentOpts);
    const lo = runFormatter(src, opts, 'lower', indentOpts);
    if (up.length !== lo.length) return up;
    return up.replace(/[A-Za-z_][A-Za-z0-9_]*/g, (word, i) => {
      const other = lo.slice(i, i + word.length);
      return other === word ? word : word[0] + other.slice(1);
    });
  }

  function formatSql(src, opts) {
    const indentOpts =
      opts.indent === 'tab'
        ? { useTabs: true, tabWidth: 4 }
        : { useTabs: false, tabWidth: Number(opts.indent) };
    return opts.keywordCase === 'capitalize'
      ? formatCapitalized(src, opts, indentOpts)
      : runFormatter(src, opts, opts.keywordCase, indentOpts);
  }

  // Collapse whitespace and drop comments outside string literals / quoted identifiers.
  // Returns the text and how many comments were dropped.
  function minifySql(src, dialect) {
    const bs = BACKSLASH_ESCAPES.has(dialect);
    const hash = HASH_COMMENTS.has(dialect);
    let out = '';
    let comments = 0;
    let pendingSpace = false;
    const emit = (s) => {
      if (pendingSpace && out && !/[(\s,;]$/.test(out) && !/^[),;]/.test(s)) out += ' ';
      pendingSpace = false;
      out += s;
    };
    let i = 0;
    const n = src.length;
    while (i < n) {
      const c = src[i];
      const c2 = src.slice(i, i + 2);
      if (/\s/.test(c)) {
        pendingSpace = true;
        i++;
        continue;
      }
      if (c2 === '--' || (hash && c === '#')) {
        const e = src.indexOf('\n', i);
        i = e < 0 ? n : e;
        pendingSpace = true;
        comments++;
        continue;
      }
      if (c2 === '/*') {
        const e = src.indexOf('*/', i + 2);
        i = e < 0 ? n : e + 2;
        pendingSpace = true;
        comments++;
        continue;
      }
      if (c === "'" || c === '"' || c === '`' || c === '[') {
        const j = quotedEnd(src, i, bs);
        emit(src.slice(i, j));
        i = j;
        continue;
      }
      const dollar = c === '$' && /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(src.slice(i, i + 64));
      if (dollar) {
        // PostgreSQL dollar-quoted body: copy verbatim
        const tag = dollar[0];
        const e = src.indexOf(tag, i + tag.length);
        const end = e < 0 ? n : e + tag.length;
        emit(src.slice(i, end));
        i = end;
        continue;
      }
      emit(c);
      i++;
    }
    return { text: out.trim(), comments };
  }

  // Index just past the quoted run that starts at `i` ('…', "…", `…`, […]).
  function quotedEnd(src, i, bs) {
    const c = src[i];
    const close = c === '[' ? ']' : c;
    let j = i + 1;
    while (j < src.length) {
      if (bs && src[j] === '\\' && c !== '`' && c !== '[') {
        j += 2;
        continue;
      }
      if (src[j] === close) {
        if (close !== ']' && src[j + 1] === close) {
          j += 2;
          continue;
        } // doubled quote escape
        return j + 1;
      }
      j++;
    }
    return src.length;
  }

  // sql-formatter errors read "Parse error: Unexpected "…" at line 3 column 5.\n…" or
  // "Parse error at token: «EOF» at line 1 column 17\n…" — pull out where and what.
  function describeError(err, text, dialect) {
    const msg = String((err && err.message) || err);
    const first = msg.split('\n')[0];
    let line, col, pos;
    const m = first.match(/at line (\d+) column (\d+)/i);
    if (m) {
      line = +m[1];
      col = +m[2];
      const lines = text.split('\n');
      pos = lines.slice(0, line - 1).reduce((s, l) => s + l.length + 1, 0) + col - 1;
      pos = Math.max(0, Math.min(pos, text.length));
    }
    let message;
    if (/«EOF»/.test(first)) {
      message =
        'The query ends too early — look for an unclosed parenthesis, quote or an unfinished clause.';
    } else {
      const tok = first.match(/Unexpected "(.*?)"\s+at line/);
      message = tok
        ? `Unexpected “${tok[1].trim()}”.`
        : first.replace(/^Parse error:?\s*/i, '').replace(/\s*at line \d+ column \d+\.?/, '') ||
          'Could not parse the query.';
      if (
        /^[`[]/.test(tok?.[1] || '') &&
        dialect !== 'mysql' &&
        dialect !== 'mariadb' &&
        dialect !== 'transactsql' &&
        dialect !== 'bigquery'
      ) {
        message +=
          ' Backtick or bracket identifiers need the matching dialect (MySQL / BigQuery for `…`, T-SQL for […]).';
      } else if (dialect === 'sql') {
        message += ' If the query uses vendor-specific syntax, pick its dialect.';
      } else {
        message += ' Check the syntax, or try another dialect.';
      }
    }
    return { line, col, pos, message };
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
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const tag = (cls, s) => `<span class="${cls}">${esc(s)}</span>`;

  // Output highlighter: comments, strings, quoted identifiers, numbers, keywords, function names.
  function highlightSql(src, dialect) {
    const bs = BACKSLASH_ESCAPES.has(dialect);
    const hash = HASH_COMMENTS.has(dialect);
    let out = '';
    let i = 0;
    const n = src.length;
    while (i < n) {
      const c = src[i];
      const c2 = src.slice(i, i + 2);
      if (c2 === '--' || (hash && c === '#')) {
        const e = src.indexOf('\n', i);
        const end = e < 0 ? n : e;
        out += tag('sf-comment', src.slice(i, end));
        i = end;
      } else if (c2 === '/*') {
        const e = src.indexOf('*/', i + 2);
        const end = e < 0 ? n : e + 2;
        out += tag('sf-comment', src.slice(i, end));
        i = end;
      } else if (c === "'") {
        const end = quotedEnd(src, i, bs);
        out += tag('json-string', src.slice(i, end));
        i = end;
      } else if (c === '"' || c === '`' || (c === '[' && dialect === 'transactsql')) {
        const end = quotedEnd(src, i, bs);
        out += esc(src.slice(i, end));
        i = end;
      } else if (/[0-9]/.test(c) && !/[A-Za-z0-9_]/.test(src[i - 1] || '')) {
        const m = /^\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(src.slice(i, i + 64));
        out += tag('json-number', m[0]);
        i += m[0].length;
      } else if (/[A-Za-z_]/.test(c)) {
        const m = /^[A-Za-z_][A-Za-z0-9_$]*/.exec(src.slice(i, i + 256));
        const w = m[0];
        const prev = src[i - 1];
        if (prev !== '.' && KEYWORDS.has(w.toLowerCase()))
          out += tag(/^(true|false|null)$/i.test(w) ? 'json-bool' : 'json-key', w);
        else if (src[i + w.length] === '(' && prev !== '.') out += tag('sf-fn', w);
        else out += esc(w);
        i += w.length;
      } else {
        out += esc(c);
        i++;
      }
    }
    const lines = out.split('\n');
    const pad = String(lines.length).length;
    return lines
      .map((l, k) => `<span class="line-num">${String(k + 1).padStart(pad)}</span>${l}`)
      .join('\n');
  }

  // ── 5. Render ───────────────────────────────────────────────
  const show = (el, on) => el.classList.toggle('hidden', !on);
  function setPressed(btn, on) {
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-pressed', String(on));
  }

  function renderOptions() {
    document
      .querySelectorAll('[data-style]')
      .forEach((b) => setPressed(b, b.dataset.style === state.style));
    document
      .querySelectorAll('[data-indent]')
      .forEach((b) => setPressed(b, b.dataset.indent === state.indent));
    document
      .querySelectorAll('[data-case]')
      .forEach((b) => setPressed(b, b.dataset.case === state.keywordCase));
    els.dialect.value = state.dialect;
    show(els.indentGroup, state.style === 'format');
    const minified = state.style === 'minify';
    els.outTitle.textContent = minified ? 'Minified' : 'Formatted';
    els.output.setAttribute('aria-label', minified ? 'Minified SQL' : 'Formatted SQL');
    els.download.innerHTML = `<svg class="icon" aria-hidden="true"><use href="#icon-download"/></svg> ${minified ? '.min.sql' : '.sql'}`;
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
    try {
      const formatted = formatSql(src, state);
      let text = formatted;
      const notes = [];
      if (state.style === 'minify') {
        const m = minifySql(formatted, state.dialect);
        text = m.text;
        if (m.comments)
          notes.push(
            `Minify removed ${plural(m.comments, 'comment')} — switch to Formatted to keep them.`,
          );
      }
      state.result = {
        text,
        notes,
        inBytes: byteLen(src),
        ms: Math.max(1, Math.round(performance.now() - t0)),
      };
      setBadge('done', 'Parsed');
      renderOutput();
    } catch (err) {
      state.result = null;
      setBadge('error', 'Parse error');
      renderOutput();
      renderError(err, src);
    }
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
    const loc = describeError(err, src, state.dialect);
    els.errorWhere.textContent = loc.line
      ? `Can't parse this SQL — line ${loc.line}, column ${loc.col}`
      : "Can't parse this SQL";
    els.errorMsg.textContent = loc.message;
    if (loc.line) {
      els.errorSnippet.textContent = snippet(src, loc.line, loc.col);
      els.goto.onclick = () => revealInInput(loc.pos);
    }
    show(els.errorSnippet, !!loc.line);
    show(els.goto, loc.pos !== undefined);
    show(els.error, true);
    show(els.empty, false);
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
    els.warn.replaceChildren(
      ...r.notes.map((t) => Object.assign(document.createElement('p'), { textContent: t })),
    );
    show(els.warn, r.notes.length > 0);
    els.output.classList.toggle('is-wrap', state.style === 'minify');
    els.output.innerHTML = highlightSql(r.text, state.dialect);
    renderStats();
  }

  function renderStats() {
    const r = state.result;
    const out = byteLen(r.text);
    const delta = r.inBytes ? Math.round(((out - r.inBytes) / r.inBytes) * 100) : 0;
    els.outMeta.replaceChildren();
    const add = (text, cls) => {
      const s = document.createElement('span');
      s.textContent = text;
      if (cls) s.className = cls;
      els.outMeta.append(s);
    };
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
      // Insert one indent unit (two spaces, four, or a tab — following the Indent option).
      e.preventDefault();
      document.execCommand(
        'insertText',
        false,
        state.indent === 'tab' ? '\t' : ' '.repeat(Number(state.indent)),
      );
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
    els.inEditor.classList.add('sf-drop');
  });
  document.addEventListener('dragleave', (e) => {
    if (!hasFiles(e)) return;
    if (--dragDepth <= 0) {
      dragDepth = 0;
      els.inEditor.classList.remove('sf-drop');
    }
  });
  document.addEventListener('dragover', (e) => {
    if (hasFiles(e)) e.preventDefault();
  });
  document.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    els.inEditor.classList.remove('sf-drop');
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
    .querySelectorAll('[data-style]')
    .forEach((b) => b.addEventListener('click', () => setOpt('style', b.dataset.style)));
  document
    .querySelectorAll('[data-indent]')
    .forEach((b) => b.addEventListener('click', () => setOpt('indent', b.dataset.indent)));
  document
    .querySelectorAll('[data-case]')
    .forEach((b) => b.addEventListener('click', () => setOpt('keywordCase', b.dataset.case)));
  els.dialect.addEventListener('change', () => setOpt('dialect', els.dialect.value));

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
    a.href = URL.createObjectURL(new Blob([`${state.result.text}\n`], { type: 'application/sql' }));
    a.download = `${state.fileStem || 'sql-formatter'}${state.style === 'minify' ? '.min' : ''}.sql`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });

  // Ctrl/⌘+Enter: format now (skip the debounce) and copy the result.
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
