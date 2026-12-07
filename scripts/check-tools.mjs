#!/usr/bin/env bun
// Static convention checker for tool pages — see .ai/TOOL_ANATOMY.md ("Checker").
//
//   bun run check:tools                 # every public tool
//   bun run check:tools json-formatter  # just these slugs
//   bun run check:tools --strict        # exit 1 if anything is found (for CI)
//   bun run check:tools --summary       # one line per tool with its finding count
//
// It checks the mechanical rules only (hand-rolled controls, hardcoded accent
// colours, un-themed inline CSS, emoji buttons, alert(), unlabeled icon
// buttons, h1 count, width tier, file-input order). Passing it is the floor,
// not the bar — the Definition of done in TOOL_ANATOMY.md still applies.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const src = resolve(root, 'src');
const args = process.argv.slice(2);
const strict = args.includes('--strict');
const summary = args.includes('--summary');
const only = new Set(args.filter((a) => !a.startsWith('--')));

const tools = JSON.parse(readFileSync(resolve(src, 'tools.json'), 'utf8')).tools.filter(
  (t) => !t.internal && (only.size === 0 || only.has(t.slug)),
);

// Tailwind colour utilities that styles.css remaps to the accent are tolerated.
const css = readFileSync(resolve(src, 'styles.css'), 'utf8');
const remapped = new Set(
  [
    ...css.matchAll(/\.((?:[a-z-]+\\:)*(?:bg|text|border|ring)-(?:blue|indigo|sky)-[\w\\/.-]+)/g),
  ].map((m) => m[1].replace(/\\/g, '')),
);

const CONTROL_CLASSES =
  /^(btn|btn-icon|seg|pill|pill-sm|tab-btn|chip|toggle-btn|swatch|color-btn|cmdk-[\w-]+)$/;
// Whole class tokens — a regex \b would match `btn` inside `pos-btn`.
const hasClass = (cls, re) => cls.split(/\s+/).some((c) => re.test(c));
const ACCENT_HEX =
  /#(?:3b82f6|2563eb|1d4ed8|60a5fa|93c5fd|6366f1|818cf8|4f46e5|4338ca|0ea5e9|38bdf8)\b/gi;
const ACCENT_TW =
  /(?<![\w-])((?:[a-z-]+:)*(?:bg|text|border|ring|from|to|via|accent|outline|fill|stroke)-(?:blue|indigo|sky)-\d{2,3}(?:\/\d+)?)(?![\w-])/g;
const EMOJI = /^\s*(?:<[^>]+>\s*)*\p{Extended_Pictographic}/u;

// ── Comment / string masking ────────────────────────────────────────────
// Rules must not fire on text inside comments (a commented-out <button>, a
// note mentioning alert()), so we blank them out before scanning. Masking
// replaces characters with spaces and keeps newlines, so every index and
// line number still points at the original source.
const blank = (str) => str.replace(/[^\n]/g, ' ');

// Mask JS comments (and, with strings=true, the contents of string and
// template literals) in a chunk of JavaScript. A small scanner rather than a
// regex so `//` inside 'https://…' or a regex literal isn't taken for a comment.
function maskJs(code, { strings = false } = {}) {
  let out = '';
  let i = 0;
  let prev = ''; // last significant char, to tell a regex literal from division
  const regexAfter = /[(,=:[!&|?{};+\-*%<>~^]|^$/;
  while (i < code.length) {
    const c = code[i];
    const d = code[i + 1];
    if (c === '/' && d === '/') {
      const end = code.indexOf('\n', i);
      const stop = end === -1 ? code.length : end;
      out += blank(code.slice(i, stop));
      i = stop;
    } else if (c === '/' && d === '*') {
      const end = code.indexOf('*/', i + 2);
      const stop = end === -1 ? code.length : end + 2;
      out += blank(code.slice(i, stop));
      i = stop;
    } else if (c === '"' || c === "'" || c === '`') {
      let j = i + 1;
      while (j < code.length && code[j] !== c) {
        if (code[j] === '\\') j++;
        else if (c !== '`' && code[j] === '\n') break; // unterminated
        j++;
      }
      out += strings
        ? c + blank(code.slice(i + 1, j)) + (j < code.length ? code[j] : '')
        : code.slice(i, j + 1);
      i = j + 1;
      prev = c;
    } else if (c === '/' && regexAfter.test(prev)) {
      // regex literal: copy through to the closing slash (respecting classes)
      let j = i + 1;
      let cls = false;
      while (j < code.length && code[j] !== '\n') {
        if (code[j] === '\\') j++;
        else if (code[j] === '[') cls = true;
        else if (code[j] === ']') cls = false;
        else if (code[j] === '/' && !cls) break;
        j++;
      }
      out += code.slice(i, j + 1);
      i = j + 1;
      prev = '/';
    } else {
      out += c;
      if (!/\s/.test(c)) prev = /[\w$)\]]/.test(c) ? 'w' : c;
      i++;
    }
  }
  return out.slice(0, code.length);
}

// Mask comments in a whole source file: JS files directly; HTML files get
// <!-- --> comments masked outside <script>, JS comments inside <script>
// (JSON-LD and other non-JS script types are left alone) and /* */ inside <style>.
function maskComments(text, isJs, opts) {
  if (isJs) return maskJs(text, opts);
  const parts = [];
  const re =
    /(<script\b([^>]*)>)([\s\S]*?)(<\/script>)|(<style\b[^>]*>)([\s\S]*?)(<\/style>)|<!--[\s\S]*?-->/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    parts.push(text.slice(last, m.index));
    if (m[1]) {
      const type = (m[2].match(/type\s*=\s*["']?([^"'\s>]+)/i) || [])[1] || '';
      const isScriptJs = !type || /^(module|text\/javascript|application\/javascript)$/i.test(type);
      parts.push(m[1] + (isScriptJs ? maskJs(m[3], opts) : m[3]) + m[4]);
    } else if (m[5]) {
      parts.push(m[5] + m[6].replace(/\/\*[\s\S]*?\*\//g, blank) + m[7]);
    } else {
      parts.push(blank(m[0]));
    }
    last = m.index + m[0].length;
  }
  parts.push(text.slice(last));
  return parts.join('');
}

function lineOf(text, index) {
  let n = 1;
  for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
}

function attr(tag, name) {
  const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i'));
  return m ? (m[2] ?? m[3]) : null;
}

function check(tool) {
  const file = resolve(src, `${tool.slug}.html`);
  const html = readFileSync(file, 'utf8');
  const jsPath = resolve(src, `${tool.slug}.js`);
  const sources = [[`${tool.slug}.html`, html]];
  if (existsSync(jsPath)) sources.push([`${tool.slug}.js`, readFileSync(jsPath, 'utf8')]);
  const out = [];
  const add = (where, text, idx, rule, detail) => {
    // Opt-out for deliberate exceptions: data-check-ignore="rule[,rule]" on the
    // flagged element (or a <style data-check-ignore=…> for CSS rules).
    const tagStart = text.lastIndexOf('<', idx + 1);
    const tag = text.slice(tagStart, text.indexOf('>', tagStart) + 1);
    const ignore = attr(tag, 'data-check-ignore');
    if (
      ignore &&
      ignore
        .split(',')
        .map((r) => r.trim())
        .includes(rule)
    )
      return;
    out.push({ file: where, line: lineOf(text, idx), rule, detail });
  };

  for (const [name, text] of sources) {
    // Skip generated JSON-LD / FAQ / more-tools regions, then blank out
    // comments (HTML, JS, CSS) so nothing in a comment is flagged.
    const isJs = name.endsWith('.js');
    const ungenerated = text.replace(
      /<!-- BEGIN:(json-ld|faq|more-tools)[\s\S]*?<!-- END:\1 -->/g,
      (m) => ' '.repeat(m.length),
    );
    const scan = maskComments(ungenerated, isJs);
    // Same, with string/template-literal contents blanked too: for rules about
    // *code* (alert() calls), where a mention inside sample text is content.
    const code = maskComments(ungenerated, isJs, { strings: true });

    for (const m of scan.matchAll(/<button\b[^>]*>/g)) {
      const cls = attr(m[0], 'class') || '';
      if (!hasClass(cls, CONTROL_CLASSES))
        add(name, text, m.index, 'raw-control', `<button> without a shared class (class="${cls}")`);
      if (
        hasClass(cls, /^btn-icon$/) &&
        !attr(m[0], 'aria-label') &&
        !attr(m[0], 'title') &&
        !attr(m[0], 'aria-labelledby')
      )
        add(name, text, m.index, 'icon-button-label', '.btn-icon without aria-label/title');
      if (hasClass(cls, /^btn$/)) {
        const body = scan.slice(m.index + m[0].length, scan.indexOf('</button>', m.index));
        if (EMOJI.test(body))
          add(
            name,
            text,
            m.index,
            'emoji-button',
            `emoji on a .btn: "${body.trim().slice(0, 24)}"`,
          );
      }
    }
    for (const m of scan.matchAll(/<select\b[^>]*>/g))
      if (!hasClass(attr(m[0], 'class') || '', /^select$/))
        add(name, text, m.index, 'raw-control', '<select> without .select');
    for (const m of scan.matchAll(/<input\b[^>]*>/g)) {
      const type = (attr(m[0], 'type') || 'text').toLowerCase();
      const cls = attr(m[0], 'class') || '';
      if (
        ['text', 'number', 'search', 'url', 'email', 'tel'].includes(type) &&
        !hasClass(cls, /^(input|num-input|cmdk-input|sr-only)$/)
      )
        add(name, text, m.index, 'raw-control', `<input type=${type}> without .input/.num-input`);
    }
    for (const m of scan.matchAll(/<textarea\b[^>]*>/g)) {
      const cls = attr(m[0], 'class') || '';
      if (!hasClass(cls, /^(textarea|sr-only)$/))
        add(name, text, m.index, 'raw-control', '<textarea> without .textarea');
    }
    // Accent hex only counts in CSS contexts (<style> blocks, style= attributes);
    // hex in JS data (gradient presets, palettes, syntax themes) is content.
    for (const ctx of scan.matchAll(/<style\b[^>]*>[\s\S]*?<\/style>|\sstyle="[^"]*"/g))
      for (const m of ctx[0].matchAll(ACCENT_HEX))
        add(
          name,
          text,
          ctx.index + m.index,
          'hardcoded-accent',
          `${m[0]} — use var(--accent)/var(--accent-h)`,
        );
    // Tailwind accent utilities: markup outside <script>, plus class strings JS
    // writes into the DOM. Class-like strings in JS data (e.g. gradient presets
    // offered as copyable Tailwind) are content, not chrome.
    const markup = isJs
      ? ''
      : scan.replace(/<script\b[\s\S]*?<\/script>/g, (m) => ' '.repeat(m.length));
    const ctxs = [
      [0, markup],
      ...[...scan.matchAll(/class(?:Name)?\s*=\s*(["'`])[^"'`]*\1/g)]
        .filter(
          (c) =>
            isJs ||
            (/<script/.test(scan.slice(0, c.index)) && !markup.slice(c.index, c.index + 1).trim()),
        )
        .map((c) => [c.index, c[0]]),
    ];
    const seen = new Set();
    for (const [base, ctx] of ctxs)
      for (const m of ctx.matchAll(ACCENT_TW)) {
        const at = base + m.index;
        if (remapped.has(m[1]) || seen.has(at)) continue;
        seen.add(at);
        add(
          name,
          text,
          at,
          'hardcoded-accent',
          `${m[1]} — use the accent tokens or a shared class`,
        );
      }
    for (const m of code.matchAll(/(?<![\w.$])alert\s*\(/g))
      add(name, text, m.index, 'alert', 'alert() — show an .error-bar instead');
  }

  // Inline <style>: hex/rgb chrome colours without tokens or a light override.
  const style = html.match(/<style\b[^>]*>([\s\S]*?)<\/style>/);
  const styleCss = style ? style[1].replace(/\/\*[\s\S]*?\*\//g, blank) : '';
  if (style && !/data-theme=["']?light/.test(styleCss)) {
    const lines = styleCss
      .split('\n')
      .filter(
        (l) =>
          /(color|background|border|fill|stroke|shadow|outline)\s*:/.test(l) &&
          /#[0-9a-f]{3,8}\b|rgba?\(/i.test(l) &&
          !/var\(--/.test(l),
      );
    if (lines.length)
      add(
        `${tool.slug}.html`,
        html,
        style.index,
        'unthemed-css',
        `${lines.length} hex/rgb colour rule(s) in <style> with no tokens and no light override`,
      );
  }

  // Exactly one <h1> outside generated content (markdown-preview renders user headings).
  const htmlScan = maskComments(html, false);
  const h1 = (htmlScan.match(/<h1\b/g) || []).length;
  if (h1 !== 1 && tool.slug !== 'markdown-preview')
    add(`${tool.slug}.html`, html, 0, 'h1', `${h1} <h1> elements (want 1)`);

  // Width tier matches tools.json on nav / main / footer.
  const want = tool.maxWidth || '1200px';
  for (const tag of ['nav', 'main', 'footer']) {
    const m = htmlScan.match(new RegExp(`<${tag}\\b[^>]*max-w-\\[(\\d+px)\\]`));
    if (m && m[1] !== want)
      add(
        `${tool.slug}.html`,
        html,
        m.index,
        'width-tier',
        `<${tag}> is ${m[1]}, tools.json says ${want}`,
      );
  }

  // First file input needs a precise accept (homepage handoff targets it).
  const fileInput = htmlScan.match(/<input\b[^>]*type="file"[^>]*>/);
  if (fileInput && !attr(fileInput[0], 'accept'))
    add(
      `${tool.slug}.html`,
      html,
      fileInput.index,
      'file-input',
      'first <input type=file> has no accept= (handoff matches on it)',
    );

  return out;
}

let total = 0;
for (const tool of tools) {
  const found = check(tool);
  total += found.length;
  if (summary) {
    if (found.length) console.log(`${String(found.length).padStart(3)}  ${tool.slug}`);
    continue;
  }
  for (const f of found) console.log(`src/${f.file}:${f.line}  ${f.rule}  ${f.detail}`);
}
console.log(`\n${total} finding(s) across ${tools.length} tool(s).`);
if (strict && total) process.exit(1);
