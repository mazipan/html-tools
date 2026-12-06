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
const STORE_KEY = 'sql-formatter:prefs';

const SAMPLE = `select u.id, u.name, count(o.id) as order_count, sum(o.total) as revenue
from users u left join orders o on o.user_id = u.id and o.status <> 'cancelled'
where u.created_at >= '2024-01-01' and (u.country = 'SG' or u.country = 'ID') -- active markets
group by u.id, u.name having count(o.id) > 2 order by revenue desc limit 20;
update users set last_seen = current_timestamp where id in (select user_id from sessions where expires_at > now());`;

const $ = (id) => document.getElementById(id);
const inputEl = $('input');
const outputEl = $('output');
const dialectEl = $('dialect');
const indentEl = $('indent');
const caseBtns = [...document.querySelectorAll('[data-case]')];

let mode = 'format'; // 'format' | 'minify'
let keywordCase = 'upper';
let timer;

// ── Preferences ──────────────────────────────────────────────────────
try {
  const p = JSON.parse(localStorage.getItem(STORE_KEY) || '{}');
  if (p.dialect && DIALECTS[p.dialect]) dialectEl.value = p.dialect;
  if (['2', '4', 'tab'].includes(p.indent)) indentEl.value = p.indent;
  if (['upper', 'lower', 'capitalize', 'preserve'].includes(p.keywordCase))
    keywordCase = p.keywordCase;
} catch {
  /* ignore corrupt prefs */
}
function savePrefs() {
  try {
    localStorage.setItem(
      STORE_KEY,
      JSON.stringify({ dialect: dialectEl.value, indent: indentEl.value, keywordCase }),
    );
  } catch {
    /* storage unavailable */
  }
}

// ── Formatting ───────────────────────────────────────────────────────
function runFormatter(src, kwCase, indentOpts) {
  return formatDialect(src, {
    dialect: DIALECTS[dialectEl.value],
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
function formatCapitalized(src, indentOpts) {
  const up = runFormatter(src, 'upper', indentOpts);
  const lo = runFormatter(src, 'lower', indentOpts);
  if (up.length !== lo.length) return up;
  return up.replace(/[A-Za-z_][A-Za-z0-9_]*/g, (word, i) => {
    const other = lo.slice(i, i + word.length);
    return other === word ? word : word[0] + other.slice(1);
  });
}

function formatSql(src) {
  const indent = indentEl.value;
  const indentOpts =
    indent === 'tab'
      ? { useTabs: true, tabWidth: 4 }
      : { useTabs: false, tabWidth: Number(indent) };
  return keywordCase === 'capitalize'
    ? formatCapitalized(src, indentOpts)
    : runFormatter(src, keywordCase, indentOpts);
}

// Collapse whitespace and drop comments outside string literals / quoted identifiers.
function minifySql(src) {
  const bs = BACKSLASH_ESCAPES.has(dialectEl.value);
  let out = '';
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
    if (c2 === '--') {
      const e = src.indexOf('\n', i);
      i = e < 0 ? n : e;
      pendingSpace = true;
      continue;
    }
    if (c2 === '/*') {
      const e = src.indexOf('*/', i + 2);
      i = e < 0 ? n : e + 2;
      pendingSpace = true;
      continue;
    }
    if (c === "'" || c === '"' || c === '`' || c === '[') {
      const close = c === '[' ? ']' : c;
      let j = i + 1;
      while (j < n) {
        if (bs && src[j] === '\\' && c !== '`' && c !== '[') {
          j += 2;
          continue;
        }
        if (src[j] === close) {
          if (close !== ']' && src[j + 1] === close) {
            j += 2;
            continue;
          } // doubled quote escape
          break;
        }
        j++;
      }
      emit(src.slice(i, j + 1));
      i = j + 1;
      continue;
    }
    const dollar = c === '$' && /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(src.slice(i));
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
  return out.trim();
}

function run() {
  const src = inputEl.value;
  $('error').classList.add('hidden');
  $('btn-clear').classList.toggle('hidden', !src);
  if (!src.trim()) {
    setOutput('');
    $('status').textContent = '';
    return;
  }
  const t0 = performance.now();
  try {
    const formatted = formatSql(src);
    const out = mode === 'minify' ? minifySql(formatted) : formatted;
    setOutput(out);
    const ms = Math.max(1, Math.round(performance.now() - t0));
    const lines = out ? out.split('\n').length : 0;
    $('status').textContent =
      `${lines.toLocaleString()} line${lines === 1 ? '' : 's'} · ${out.length.toLocaleString()} chars (input ${src.length.toLocaleString()}) · ${ms} ms`;
  } catch (e) {
    setOutput('');
    $('status').textContent = '';
    const msg = String((e && e.message) || e).split('\n')[0];
    $('error').textContent =
      `❌ ${msg}${/parse error/i.test(msg) ? ' — try a different dialect if the query uses vendor-specific syntax.' : ''}`;
    $('error').classList.remove('hidden');
  }
}

function setOutput(text) {
  outputEl.value = text;
  outputEl.classList.toggle('wrap', mode === 'minify');
  $('btn-copy').classList.toggle('hidden', !text);
  $('btn-download').classList.toggle('hidden', !text);
}

function setMode(m) {
  mode = m;
  $('btn-format').className = 'btn ' + (m === 'format' ? 'btn-primary' : 'btn-secondary');
  $('btn-minify').className = 'btn ' + (m === 'minify' ? 'btn-primary' : 'btn-secondary');
  $('out-label').textContent = m === 'format' ? 'Formatted' : 'Minified';
  outputEl.placeholder =
    m === 'format' ? 'Formatted SQL appears here' : 'Minified SQL appears here';
  run();
}

function setCase(c) {
  keywordCase = c;
  caseBtns.forEach((b) => b.classList.toggle('on', b.dataset.case === c));
  savePrefs();
  run();
}

// ── Wiring ───────────────────────────────────────────────────────────
$('btn-format').addEventListener('click', () => setMode('format'));
$('btn-minify').addEventListener('click', () => setMode('minify'));
$('btn-sample').addEventListener('click', () => {
  inputEl.value = SAMPLE;
  run();
});
$('btn-clear').addEventListener('click', () => {
  inputEl.value = '';
  run();
  inputEl.focus();
});
caseBtns.forEach((b) => b.addEventListener('click', () => setCase(b.dataset.case)));
dialectEl.addEventListener('change', () => {
  savePrefs();
  run();
});
indentEl.addEventListener('change', () => {
  savePrefs();
  run();
});
inputEl.addEventListener('input', () => {
  clearTimeout(timer);
  timer = setTimeout(run, 250);
});
inputEl.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    e.preventDefault();
    clearTimeout(timer);
    setMode('format');
  }
  if (e.key === 'Tab' && !e.shiftKey) {
    // insert indentation instead of leaving the editor
    e.preventDefault();
    const ins = indentEl.value === 'tab' ? '\t' : ' '.repeat(Number(indentEl.value));
    inputEl.setRangeText(ins, inputEl.selectionStart, inputEl.selectionEnd, 'end');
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
  a.href = URL.createObjectURL(new Blob([outputEl.value + '\n'], { type: 'application/sql' }));
  a.download = mode === 'minify' ? 'query.min.sql' : 'query.sql';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

caseBtns.forEach((b) => b.classList.toggle('on', b.dataset.case === keywordCase));
run();
