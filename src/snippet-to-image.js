// ──────────────────────────────────────────────────────────────
//  Code Snippet to Image — canvas-driven snippet → PNG card
//  Tokenization: Shiki + @shikijs/engine-javascript (no WASM).
//  Render: a single drawAll(ctx) used for the dpr-scaled preview
//  and for the 1× export canvas, so PNG = preview pixel-for-pixel.
//  All processing runs locally; nothing leaves the browser.
//
//  Lives as a sibling module (not an inline <script type="module">)
//  because Parcel only follows the import graph and emits hashed
//  code-split chunks for *external* module entries — inline modules
//  ship with bare specifiers unresolved.
// ──────────────────────────────────────────────────────────────

// Importing from `@shikijs/core` (not `shiki/core`) sidesteps shiki's
// conditional-export map — Parcel 2's resolver doesn't pick up the
// "default" branch under the `unwasm` condition, so the shorter path
// resolves cleanly.
import { createHighlighterCore } from '@shikijs/core';
import { createJavaScriptRegexEngine } from '@shikijs/engine-javascript';
// Eager imports for the default lang + theme so first paint doesn't
// wait on a network round trip. Every other lang/theme is dynamic.
import langTypescript from '@shikijs/langs/typescript';
import themeGithubDark from '@shikijs/themes/github-dark';

// ── Curated lang + theme registry ────────────────────────────
// Switch statements (not template-string imports) so Parcel can
// statically resolve every code-split chunk at build time.
const LANGS = [
  ['typescript', 'TypeScript'],
  ['javascript', 'JavaScript'],
  ['tsx', 'TSX'],
  ['jsx', 'JSX'],
  ['html', 'HTML'],
  ['css', 'CSS'],
  ['json', 'JSON'],
  ['yaml', 'YAML'],
  ['markdown', 'Markdown'],
  ['python', 'Python'],
  ['go', 'Go'],
  ['rust', 'Rust'],
  ['ruby', 'Ruby'],
  ['java', 'Java'],
  ['shellscript', 'Shell'],
  ['sql', 'SQL'],
];
const THEMES = [
  ['github-dark', 'GitHub Dark'],
  ['github-light', 'GitHub Light'],
  ['dracula', 'Dracula'],
  ['nord', 'Nord'],
  ['monokai', 'Monokai'],
  ['one-dark-pro', 'One Dark Pro'],
  ['vitesse-dark', 'Vitesse Dark'],
  ['vitesse-light', 'Vitesse Light'],
];

async function fetchLang(name) {
  switch (name) {
    case 'typescript':
      return (await import('@shikijs/langs/typescript')).default;
    case 'javascript':
      return (await import('@shikijs/langs/javascript')).default;
    case 'tsx':
      return (await import('@shikijs/langs/tsx')).default;
    case 'jsx':
      return (await import('@shikijs/langs/jsx')).default;
    case 'html':
      return (await import('@shikijs/langs/html')).default;
    case 'css':
      return (await import('@shikijs/langs/css')).default;
    case 'json':
      return (await import('@shikijs/langs/json')).default;
    case 'yaml':
      return (await import('@shikijs/langs/yaml')).default;
    case 'markdown':
      return (await import('@shikijs/langs/markdown')).default;
    case 'python':
      return (await import('@shikijs/langs/python')).default;
    case 'go':
      return (await import('@shikijs/langs/go')).default;
    case 'rust':
      return (await import('@shikijs/langs/rust')).default;
    case 'ruby':
      return (await import('@shikijs/langs/ruby')).default;
    case 'java':
      return (await import('@shikijs/langs/java')).default;
    case 'shellscript':
      return (await import('@shikijs/langs/shellscript')).default;
    case 'sql':
      return (await import('@shikijs/langs/sql')).default;
    default:
      return null;
  }
}
async function fetchTheme(name) {
  switch (name) {
    case 'github-dark':
      return (await import('@shikijs/themes/github-dark')).default;
    case 'github-light':
      return (await import('@shikijs/themes/github-light')).default;
    case 'dracula':
      return (await import('@shikijs/themes/dracula')).default;
    case 'nord':
      return (await import('@shikijs/themes/nord')).default;
    case 'monokai':
      return (await import('@shikijs/themes/monokai')).default;
    case 'one-dark-pro':
      return (await import('@shikijs/themes/one-dark-pro')).default;
    case 'vitesse-dark':
      return (await import('@shikijs/themes/vitesse-dark')).default;
    case 'vitesse-light':
      return (await import('@shikijs/themes/vitesse-light')).default;
    default:
      return null;
  }
}

// ── Curated gradient palette (subset of gradients.html) ──────
// angle 90 = horizontal left→right; 0 = top→bottom (canvas convention).
const GRADIENTS = [
  { name: 'Midnight', angle: 90, stops: ['#1e3a8a', '#0f172a'] },
  { name: 'Charcoal', angle: 90, stops: ['#374151', '#030712'] },
  { name: 'Plum', angle: 90, stops: ['#7e22ce', '#1e1b4b'] },
  { name: 'Forest', angle: 90, stops: ['#065f46', '#042f2e'] },
  { name: 'Wine', angle: 90, stops: ['#831843', '#18181b'] },
  { name: 'Ocean', angle: 90, stops: ['#06b6d4', '#1e40af'] },
  { name: 'Twilight', angle: 90, stops: ['#1e40af', '#7c3aed'] },
  { name: 'Aurora', angle: 90, stops: ['#10b981', '#3b82f6'] },
  { name: 'Cosmic', angle: 90, stops: ['#7c3aed', '#ec4899'] },
  { name: 'Copper', angle: 90, stops: ['#7c2d12', '#f59e0b'] },
  { name: 'Sunset', angle: 90, stops: ['#f97316', '#db2777'] },
  { name: 'Volcano', angle: 90, stops: ['#7f1d1d', '#f59e0b'] },
  { name: 'Hyper', angle: 90, stops: ['#ec4899', '#ef4444', '#facc15'] },
  { name: 'Cherry', angle: 90, stops: ['#f43f5e', '#b91c1c'] },
  { name: 'Tangerine', angle: 90, stops: ['#f97316', '#fde047'] },
  { name: 'Lime', angle: 90, stops: ['#84cc16', '#059669'] },
  { name: 'Pacific', angle: 90, stops: ['#0ea5e9', '#22d3ee'] },
  { name: 'Sky', angle: 90, stops: ['#bae6fd', '#38bdf8'] },
  { name: 'Sakura', angle: 90, stops: ['#fb7185', '#f9a8d4'] },
  { name: 'Cream', angle: 90, stops: ['#fed7aa', '#fef3c7'] },
];

// ── State ────────────────────────────────────────────────────
const SAMPLE = `// Fetch JSON and render results.
// Press "Random sample" to swap in another language.
type User = { id: number; name: string; email: string };

async function fetchUsers(): Promise<User[]> {
  const res = await fetch('/api/users');
  if (!res.ok) throw new Error(\`HTTP \${res.status}\`);
  return res.json();
}

fetchUsers()
  .then(users => users.filter(u => u.email.endsWith('@example.com')))
  .then(console.log);
`;

// Options persisted under PREFS_KEY. Code, language and title are content
// (they travel with the snippet), so they are not remembered.
const PREFS_KEY = 'snippet-to-image:prefs';
const DEFAULTS = {
  theme: 'github-dark',
  chrome: 'dots', // 'none' | 'dots' | 'title'
  radius: 12,
  shadow: true,
  shadowIntensity: 55,
  bgMode: 'gradient', // 'gradient' | 'solid' | 'transparent'
  bgGradient: 10, // Sunset (orange → pink) — index into GRADIENTS
  bgSolid: '#0b1220',
  padOuter: 14,
  padInner: 14,
  fontSize: 14,
  lineHeight: 1.5,
  fontFamily: 'ibm-plex-mono', // key into FONT_STACK
  lineNumbers: false,
  widthPreset: 'auto', // 'auto' | '1600' | '1080'
};
// Allowed values per option; anything else in storage falls back to the default.
const PREF_CHECK = {
  theme: (v) => THEMES.some(([k]) => k === v),
  chrome: (v) => ['none', 'dots', 'title'].includes(v),
  radius: (v) => [0, 8, 12, 16].includes(v),
  shadow: (v) => typeof v === 'boolean',
  shadowIntensity: (v) => Number.isFinite(v) && v >= 0 && v <= 100,
  bgMode: (v) => ['gradient', 'solid', 'transparent'].includes(v),
  bgGradient: (v) => Number.isInteger(v) && v >= 0 && v < GRADIENTS.length,
  bgSolid: (v) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v),
  padOuter: (v) => Number.isFinite(v) && v >= 0 && v <= 120,
  padInner: (v) => Number.isFinite(v) && v >= 8 && v <= 48,
  fontSize: (v) => Number.isFinite(v) && v >= 12 && v <= 22,
  lineHeight: (v) => [1, 1.2, 1.35, 1.5, 1.7, 1.9].includes(v),
  fontFamily: (v) => ['ibm-plex-mono', 'jetbrains-mono', 'fira-code'].includes(v),
  lineNumbers: (v) => typeof v === 'boolean',
  widthPreset: (v) => ['auto', '1600', '1080'].includes(v),
};
function loadPrefs() {
  try {
    const p = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
    const out = {};
    for (const [k, ok] of Object.entries(PREF_CHECK)) if (k in p && ok(p[k])) out[k] = p[k];
    return out;
  } catch {
    return {};
  }
}
function savePrefs() {
  const out = {};
  for (const k of Object.keys(DEFAULTS)) out[k] = state[k];
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(out));
  } catch {
    /* storage full / disabled — options just won't persist */
  }
}

const state = {
  ...DEFAULTS,
  ...loadPrefs(),
  code: SAMPLE,
  lang: 'typescript',
  filename: 'example.ts',
};

const FONT_STACK = {
  'ibm-plex-mono': `'IBM Plex Mono', ui-monospace, monospace`,
  'jetbrains-mono': `'JetBrains Mono', ui-monospace, monospace`,
  'fira-code': `'Fira Code', ui-monospace, monospace`,
};
// Google Fonts URL for non-default fonts; loaded lazily on selection.
const FONT_HREF = {
  'jetbrains-mono':
    'https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;700&display=swap',
  'fira-code': 'https://fonts.googleapis.com/css2?family=Fira+Code:wght@400;700&display=swap',
};
const loadedFontLinks = new Set();
async function ensureFont(key) {
  const stack = FONT_STACK[key];
  if (!stack) return;
  const family = stack.match(/'([^']+)'/)?.[1] ?? 'monospace';
  const href = FONT_HREF[key];
  // Wait for the stylesheet to actually parse — without this,
  // document.fonts.load resolves immediately against an unknown family
  // and canvas keeps rendering the monospace fallback.
  if (href && !loadedFontLinks.has(href)) {
    loadedFontLinks.add(href);
    await new Promise((resolve) => {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = href;
      link.onload = () => resolve();
      link.onerror = () => resolve();
      document.head.appendChild(link);
    });
  }
  try {
    await Promise.all([
      document.fonts.load(`${state.fontSize}px '${family}'`),
      document.fonts.load(`bold ${state.fontSize}px '${family}'`),
      document.fonts.load(`italic ${state.fontSize}px '${family}'`),
    ]);
  } catch {
    /* fonts.load throws on garbage; let the canvas fall back */
  }
}

// ── Highlighter ──────────────────────────────────────────────
let highlighter = null;
const loadedLangs = new Set(['typescript']);
const loadedThemes = new Set(['github-dark']);

async function initHighlighter() {
  highlighter = await createHighlighterCore({
    engine: createJavaScriptRegexEngine(),
    langs: [langTypescript],
    themes: [themeGithubDark],
  });
}

async function ensureLang(name) {
  if (loadedLangs.has(name)) return;
  const lang = await fetchLang(name);
  if (!lang) return;
  await highlighter.loadLanguage(lang);
  loadedLangs.add(name);
}
async function ensureTheme(name) {
  if (loadedThemes.has(name)) return;
  const theme = await fetchTheme(name);
  if (!theme) return;
  await highlighter.loadTheme(theme);
  loadedThemes.add(name);
}

// ── Canvas + render pipeline ─────────────────────────────────
const canvas = document.getElementById('snip-canvas');
const ctx = canvas.getContext('2d');
const canvasWrap = document.getElementById('canvas-wrap');
const loadingOverlay = document.getElementById('loading-overlay');
const sizeReadout = document.getElementById('size-readout');

let tokenized = null;

// The canvas lays text out on a fixed character grid, so a literal tab
// would draw as zero / one column. Expand tabs to 2-column stops first.
function expandTabs(text) {
  if (!text.includes('\t')) return text;
  return text
    .split('\n')
    .map((line) => {
      let out = '';
      for (const ch of line) out += ch === '\t' ? ' '.repeat(2 - (out.length % 2)) : ch;
      return out;
    })
    .join('\n');
}

function tokenize() {
  if (!highlighter) return null;
  try {
    const out = highlighter.codeToTokens(expandTabs(state.code), {
      lang: state.lang,
      theme: state.theme,
    });
    return out;
  } catch (err) {
    console.warn('[snippet-to-image] tokenize failed', err);
    return null;
  }
}

function composeFont(size, familyKey, fontStyleFlag) {
  const stack = FONT_STACK[familyKey] || FONT_STACK['ibm-plex-mono'];
  // Shiki's fontStyle bitmask: 1=italic, 2=bold, 4=underline (we ignore underline).
  const italic = fontStyleFlag & 1 ? 'italic ' : '';
  const bold = fontStyleFlag & 2 ? 'bold ' : '';
  return `${italic}${bold}${size}px ${stack}`;
}

function colorOr(value, fallback) {
  return value && typeof value === 'string' ? value : fallback;
}

function drawAll(c, opts = {}) {
  const tk = opts.tokens ?? tokenized;
  if (!tk) return { wCss: 0, hCss: 0 };

  const themeBg = colorOr(tk.bg, '#0b1220');
  const themeFg = colorOr(tk.fg, '#e5e7eb');
  const lines = tk.tokens;

  const fontSize = state.fontSize;
  const lineH = Math.round(fontSize * state.lineHeight);
  const fontKey = state.fontFamily;
  c.font = composeFont(fontSize, fontKey, 0);
  const charW = c.measureText('M').width;
  const longestChars = lines.reduce((max, line) => {
    const len = line.reduce((s, t) => s + t.content.length, 0);
    return Math.max(max, len);
  }, 0);

  const gutterDigits = String(lines.length).length;
  const gutterW = state.lineNumbers ? gutterDigits * charW + 16 : 0;
  const innerPad = state.padInner;
  const outerPad = state.padOuter;

  let chromeH = 0;
  if (state.chrome === 'dots') chromeH = 32;
  else if (state.chrome === 'title') chromeH = 36;

  const codeW = Math.ceil(longestChars * charW);
  const codeH = lines.length * lineH;

  const winInnerW = innerPad + gutterW + codeW + innerPad;
  const winInnerH = chromeH + innerPad + codeH + innerPad;

  let wCss, hCss, winW, winH;
  if (state.widthPreset === 'auto' || state.bgMode === 'transparent') {
    winW = winInnerW;
    winH = winInnerH;
    wCss = winW + outerPad * 2;
    hCss = winH + outerPad * 2;
  } else {
    wCss = Number(state.widthPreset);
    winW = Math.min(winInnerW, wCss - outerPad * 2);
    if (winInnerW > wCss - outerPad * 2) {
      winW = winInnerW;
      wCss = winW + outerPad * 2;
    }
    winH = winInnerH;
    hCss = winH + outerPad * 2;
    // For the square preset, lock the canvas to 1:1 even when the content
    // would only fill part of the height. The window box stays its natural
    // size; winY centers it inside the taller canvas.
    if (state.widthPreset === '1080') {
      hCss = Math.max(hCss, wCss);
    }
  }

  // ── Paint outer background ─────────────────────────────────
  if (state.bgMode === 'gradient') {
    const g = GRADIENTS[state.bgGradient];
    const rad = ((g.angle - 90) * Math.PI) / 180;
    const cx = wCss / 2,
      cy = hCss / 2;
    const dx = (Math.cos(rad) * wCss) / 2;
    const dy = (Math.sin(rad) * hCss) / 2;
    const grad = c.createLinearGradient(cx - dx, cy - dy, cx + dx, cy + dy);
    const n = g.stops.length;
    g.stops.forEach((col, i) => grad.addColorStop(i / (n - 1), col));
    c.fillStyle = grad;
    c.fillRect(0, 0, wCss, hCss);
  } else if (state.bgMode === 'solid') {
    c.fillStyle = state.bgSolid;
    c.fillRect(0, 0, wCss, hCss);
  } else {
    c.clearRect(0, 0, wCss, hCss);
  }

  // ── Window box ─────────────────────────────────────────────
  const winX = (wCss - winW) / 2;
  const winY = (hCss - winH) / 2;
  const radius = Number(state.radius);

  c.save();
  if (state.shadow) {
    const k = state.shadowIntensity / 100;
    c.shadowColor = `rgba(0, 0, 0, ${0.15 + k * 0.45})`;
    c.shadowBlur = 10 + k * 50;
    c.shadowOffsetY = 6 + k * 16;
  }
  c.fillStyle = themeBg;
  roundRect(c, winX, winY, winW, winH, radius);
  c.fill();
  c.restore();

  // ── Chrome ─────────────────────────────────────────────────
  if (state.chrome === 'dots') {
    const cy0 = winY + 16;
    const cx0 = winX + 20;
    const r = 6;
    const colors = ['#ff5f57', '#febc2e', '#28c840'];
    for (let i = 0; i < 3; i++) {
      c.beginPath();
      c.arc(cx0 + i * 20, cy0, r, 0, Math.PI * 2);
      c.fillStyle = colors[i];
      c.fill();
    }
  } else if (state.chrome === 'title') {
    c.save();
    c.beginPath();
    c.moveTo(winX, winY + chromeH);
    c.lineTo(winX + winW, winY + chromeH);
    c.lineWidth = 1;
    c.strokeStyle = 'rgba(255,255,255,0.06)';
    c.stroke();
    c.font = composeFont(Math.max(11, fontSize - 3), fontKey, 0);
    c.fillStyle = colorOr(tk.fg, '#9ca3af');
    c.globalAlpha = 0.55;
    c.textBaseline = 'middle';
    c.fillText(state.filename || '', winX + 16, winY + chromeH / 2);
    c.globalAlpha = 1;
    c.restore();
  }

  // ── Code body ──────────────────────────────────────────────
  c.textBaseline = 'alphabetic';
  const codeOriginX = winX + innerPad + gutterW;
  const codeOriginY = winY + chromeH + innerPad;
  for (let i = 0; i < lines.length; i++) {
    const lineTokens = lines[i];
    const baselineY = codeOriginY + (i + 1) * lineH - Math.round(lineH * 0.25);

    if (state.lineNumbers) {
      c.font = composeFont(fontSize, fontKey, 0);
      c.fillStyle = themeFg;
      c.globalAlpha = 0.35;
      const num = String(i + 1);
      const gutterTextW = c.measureText(num).width;
      c.fillText(num, winX + innerPad + gutterW - gutterTextW - 8, baselineY);
      c.globalAlpha = 1;
    }

    let x = codeOriginX;
    for (const tok of lineTokens) {
      c.font = composeFont(fontSize, fontKey, tok.fontStyle ?? 0);
      c.fillStyle = colorOr(tok.color, themeFg);
      c.fillText(tok.content, x, baselineY);
      x += tok.content.length * charW;
    }
  }

  return { wCss, hCss };
}

function roundRect(c, x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  c.beginPath();
  c.moveTo(x + rr, y);
  c.lineTo(x + w - rr, y);
  c.quadraticCurveTo(x + w, y, x + w, y + rr);
  c.lineTo(x + w, y + h - rr);
  c.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  c.lineTo(x + rr, y + h);
  c.quadraticCurveTo(x, y + h, x, y + h - rr);
  c.lineTo(x, y + rr);
  c.quadraticCurveTo(x, y, x + rr, y);
  c.closePath();
}

// Two-pass render: measure → resize the real canvas (dpr-scaled) → draw.
const MAX_CANVAS = 16384; // past this, some browsers silently fail to encode
function renderPreview() {
  renderShell();
  if (!tokenized || !hasCode()) return;
  const measureCanvas = document.createElement('canvas');
  const measureCtx = measureCanvas.getContext('2d');
  const { wCss, hCss } = drawAll(measureCtx, { tokens: tokenized });
  if (!wCss || !hCss) return;

  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(wCss * dpr);
  canvas.height = Math.round(hCss * dpr);
  // `aspect-ratio` (paired with `max-width: 100%; height: auto` in CSS) lets the
  // canvas shrink proportionally on narrow viewports — without it a px-valued
  // style.height stays fixed while max-width clamps the width, stretching the
  // image vertically.
  canvas.style.width = wCss + 'px';
  canvas.style.height = '';
  canvas.style.aspectRatio = `${wCss} / ${hCss}`;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.scale(dpr, dpr);
  drawAll(ctx, { tokens: tokenized });

  sizeReadout.textContent = `${wCss} × ${hCss} px`;
  const tooBig = wCss > MAX_CANVAS || hCss > MAX_CANVAS;
  setWarn(
    tooBig
      ? `The image is ${wCss} × ${hCss} px — larger than ${MAX_CANVAS} px on a side, which some browsers can't export. Shorten long lines or lower the font size.`
      : '',
  );
}

// Render to a fresh 1× canvas for export. Returns { canvas, w, h }.
function renderForExport() {
  if (!tokenized || !hasCode()) return null;
  const measureCanvas = document.createElement('canvas');
  const measureCtx = measureCanvas.getContext('2d');
  const { wCss, hCss } = drawAll(measureCtx, { tokens: tokenized });
  if (!wCss || !hCss) return null;
  const out = document.createElement('canvas');
  out.width = wCss;
  out.height = hCss;
  const outCtx = out.getContext('2d');
  drawAll(outCtx, { tokens: tokenized });
  return { canvas: out, w: wCss, h: hCss };
}

// ── Repaint scheduling ───────────────────────────────────────
let rafId = null;
function scheduleRepaint() {
  if (rafId) return;
  rafId = requestAnimationFrame(() => {
    rafId = null;
    renderPreview();
  });
}

let tokenizeTimer = null;
function scheduleRetokenize() {
  if (tokenizeTimer) clearTimeout(tokenizeTimer);
  tokenizeTimer = setTimeout(() => {
    tokenizeTimer = null;
    tokenized = tokenize();
    scheduleRepaint();
  }, 100);
}

let loadSeq = 0;
async function changeLangOrTheme() {
  if (!highlighter) return; // boot will tokenize with the current state
  const seq = ++loadSeq;
  showLoading('Loading grammar');
  try {
    await Promise.all([ensureLang(state.lang), ensureTheme(state.theme)]);
  } catch (err) {
    console.warn('[snippet-to-image] lang/theme load failed', err);
    setError(
      `Couldn't load the ${langLabel(state.lang)} grammar or the ${themeLabel(state.theme)} theme. Check your connection and try again.`,
    );
  }
  if (seq !== loadSeq) return; // a newer switch is in flight
  tokenized = tokenize();
  hideLoading();
  scheduleRepaint();
}

function showLoading(msg) {
  loadingOverlay.querySelector('.loader-msg').textContent = msg;
  loadingOverlay.classList.remove('hidden');
  for (const b of [btnDownload, btnCopy]) b.disabled = true;
}
function hideLoading() {
  loadingOverlay.classList.add('hidden');
  for (const b of [btnDownload, btnCopy]) b.disabled = false;
}

// ── DOM wiring ───────────────────────────────────────────────
const $ = (id) => document.getElementById(id);
const codeInput = $('code-input');
const codeEditor = $('code-editor');
const fileInput = $('file-input');
const langSelect = $('lang-select');
const themeSelect = $('theme-select');
const filenameRow = $('filename-row');
const filenameInput = $('filename-input');
const shadowToggle = $('shadow-toggle');
const shadowRange = $('shadow-range');
const shadowVal = $('shadow-val');
const padOuter = $('pad-outer');
const padOuterVal = $('pad-outer-val');
const padInner = $('pad-inner');
const padInnerVal = $('pad-inner-val');
const fontSize = $('font-size');
const fontSizeVal = $('font-size-val');
const lineHeight = $('line-height');
const fontFamily = $('font-family');
const lineNumbers = $('line-numbers');
const bgSolidColor = $('bg-solid-color');
const bgSolidText = $('bg-solid-text');
const gradGrid = $('bg-grad-panel');
const btnDownload = $('btn-download');
const btnCopy = $('btn-copy');
const errBar = $('err');
const warnBar = $('warn');

const langLabel = (k) => LANGS.find(([v]) => v === k)?.[1] ?? k;
const themeLabel = (k) => THEMES.find(([v]) => v === k)?.[1] ?? k;
const hasCode = () => state.code.trim() !== '';

function setError(msg) {
  errBar.textContent = msg;
  errBar.classList.toggle('hidden', !msg);
}
function setWarn(msg) {
  warnBar.textContent = msg;
  warnBar.classList.toggle('hidden', !msg);
}

// Everything around the canvas that depends on state: empty state,
// hidden actions, editor foot, option visibility.
function renderShell() {
  const has = hasCode();
  $('empty').classList.toggle('hidden', has);
  canvas.classList.toggle('hidden', !has);
  $('actions').classList.toggle('hidden', !has);
  sizeReadout.classList.toggle('hidden', !has);
  $('btn-clear').classList.toggle('hidden', state.code === '');
  canvasWrap.classList.toggle('checker', state.bgMode === 'transparent');
  if (!has) setWarn('');

  const lines = state.code === '' ? 0 : state.code.split('\n').length;
  const longest = state.code.split('\n').reduce((m, l) => Math.max(m, l.length), 0);
  $('code-meta').textContent =
    `${lines} line${lines === 1 ? '' : 's'} · ${state.code.length} chars · longest ${longest}`;
  $('lang-badge').textContent = langLabel(state.lang);
}

function syncControls() {
  langSelect.value = state.lang;
  themeSelect.value = state.theme;
  fontFamily.value = state.fontFamily;
  filenameInput.value = state.filename;
  shadowToggle.checked = state.shadow;
  shadowRange.value = state.shadowIntensity;
  shadowVal.textContent = state.shadowIntensity;
  padOuter.value = state.padOuter;
  padOuterVal.textContent = state.padOuter;
  padInner.value = state.padInner;
  padInnerVal.textContent = state.padInner;
  fontSize.value = state.fontSize;
  fontSizeVal.textContent = state.fontSize;
  lineHeight.value = String(state.lineHeight === 1 ? '1.0' : state.lineHeight);
  lineNumbers.checked = state.lineNumbers;
  bgSolidColor.value = state.bgSolid;
  bgSolidText.value = state.bgSolid;
  $('bg-solid-hex').textContent = state.bgSolid.slice(1).toUpperCase();
  $('bg-solid-btn').style.setProperty('--color-btn-c', state.bgSolid);
  const press = (sel, attr, val) =>
    document
      .querySelectorAll(sel)
      .forEach((b) => b.setAttribute('aria-pressed', String(b.dataset[attr] === String(val))));
  press('[data-chrome]', 'chrome', state.chrome);
  press('[data-radius]', 'radius', state.radius);
  press('[data-width]', 'width', state.widthPreset);
  press('[data-bg]', 'bg', state.bgMode);
  document
    .querySelectorAll('[data-chrome],[data-radius],[data-width],[data-bg]')
    .forEach((b) => b.classList.toggle('on', b.getAttribute('aria-pressed') === 'true'));
  gradGrid
    .querySelectorAll('.sn-grad-tile')
    .forEach((t, i) => t.setAttribute('aria-pressed', String(i === state.bgGradient)));

  // Hide what does nothing in the current mode.
  filenameRow.classList.toggle('hidden', state.chrome !== 'title');
  $('shadow-row').classList.toggle('hidden', !state.shadow);
  gradGrid.classList.toggle('hidden', state.bgMode !== 'gradient');
  $('bg-solid-panel').classList.toggle('hidden', state.bgMode !== 'solid');
  $('bg-none-hint').classList.toggle('hidden', state.bgMode !== 'transparent');
  $('width-field').classList.toggle('hidden', state.bgMode === 'transparent'); // width presets need a background
  $('btn-reset-opts').classList.toggle(
    'hidden',
    Object.keys(DEFAULTS).every((k) => state[k] === DEFAULTS[k]),
  );
}

// Option changed: persist, refresh controls, repaint.
function setOpt(patch) {
  Object.assign(state, patch);
  savePrefs();
  syncControls();
  scheduleRepaint();
}

for (const [val, label] of LANGS) {
  const opt = document.createElement('option');
  opt.value = val;
  opt.textContent = label;
  langSelect.appendChild(opt);
}
for (const [val, label] of THEMES) {
  const opt = document.createElement('option');
  opt.value = val;
  opt.textContent = label;
  themeSelect.appendChild(opt);
}

GRADIENTS.forEach((g, i) => {
  const tile = document.createElement('button');
  tile.type = 'button';
  tile.className = 'sn-grad-tile';
  tile.title = g.name;
  tile.setAttribute('aria-label', `${g.name} gradient`);
  tile.style.background = `linear-gradient(${g.angle}deg, ${g.stops.join(', ')})`;
  tile.addEventListener('click', () => setOpt({ bgGradient: i }));
  gradGrid.appendChild(tile);
});

codeInput.value = state.code;

codeInput.addEventListener('keydown', (e) => {
  if (e.key === 'Tab' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
    e.preventDefault();
    const start = codeInput.selectionStart;
    const end = codeInput.selectionEnd;
    codeInput.setRangeText('  ', start, end, 'end');
    codeInput.dispatchEvent(new Event('input'));
  }
});
codeInput.addEventListener('input', () => {
  state.code = codeInput.value;
  renderShell();
  scheduleRetokenize();
});

const EXT_BY_LANG = {
  typescript: 'ts',
  javascript: 'js',
  tsx: 'tsx',
  jsx: 'jsx',
  html: 'html',
  css: 'css',
  json: 'json',
  yaml: 'yaml',
  markdown: 'md',
  python: 'py',
  go: 'go',
  rust: 'rs',
  ruby: 'rb',
  java: 'java',
  shellscript: 'sh',
  sql: 'sql',
};
const EXT_PATTERN = /^example\.(ts|js|tsx|jsx|html|css|json|yaml|md|py|go|rs|rb|java|sh|sql)$/;
// File extension → language, for opened / dropped files.
const LANG_BY_EXT = {
  ...Object.fromEntries(Object.entries(EXT_BY_LANG).map(([l, e]) => [e, l])),
  mts: 'typescript',
  cts: 'typescript',
  mjs: 'javascript',
  cjs: 'javascript',
  htm: 'html',
  yml: 'yaml',
  markdown: 'markdown',
  bash: 'shellscript',
  zsh: 'shellscript',
};

function setLang(lang) {
  state.lang = lang;
  langSelect.value = lang;
  if (EXT_PATTERN.test(state.filename)) {
    state.filename = `example.${EXT_BY_LANG[state.lang] || 'txt'}`;
    filenameInput.value = state.filename;
  }
  renderShell();
  changeLangOrTheme();
}
langSelect.addEventListener('change', () => setLang(langSelect.value));
themeSelect.addEventListener('change', () => {
  state.theme = themeSelect.value;
  savePrefs();
  syncControls();
  changeLangOrTheme();
});

document
  .querySelectorAll('[data-chrome]')
  .forEach((b) => b.addEventListener('click', () => setOpt({ chrome: b.dataset.chrome })));
document
  .querySelectorAll('[data-radius]')
  .forEach((b) => b.addEventListener('click', () => setOpt({ radius: Number(b.dataset.radius) })));
document
  .querySelectorAll('[data-width]')
  .forEach((b) => b.addEventListener('click', () => setOpt({ widthPreset: b.dataset.width })));
document
  .querySelectorAll('[data-bg]')
  .forEach((b) => b.addEventListener('click', () => setOpt({ bgMode: b.dataset.bg })));

filenameInput.addEventListener('input', () => {
  state.filename = filenameInput.value;
  scheduleRepaint();
});
shadowToggle.addEventListener('change', () => setOpt({ shadow: shadowToggle.checked }));
shadowRange.addEventListener('input', () => setOpt({ shadowIntensity: Number(shadowRange.value) }));
padOuter.addEventListener('input', () => setOpt({ padOuter: Number(padOuter.value) }));
padInner.addEventListener('input', () => setOpt({ padInner: Number(padInner.value) }));
fontSize.addEventListener('input', () => setOpt({ fontSize: Number(fontSize.value) }));
lineHeight.addEventListener('change', () => setOpt({ lineHeight: Number(lineHeight.value) }));
lineNumbers.addEventListener('change', () => setOpt({ lineNumbers: lineNumbers.checked }));
fontFamily.addEventListener('change', async () => {
  setOpt({ fontFamily: fontFamily.value });
  await ensureFont(state.fontFamily);
  scheduleRepaint();
});

const expandHex = (v) =>
  (v.length === 4 ? '#' + [...v.slice(1)].map((ch) => ch + ch).join('') : v).toLowerCase();
bgSolidColor.addEventListener('input', () => setOpt({ bgSolid: bgSolidColor.value.toLowerCase() }));
bgSolidText.addEventListener('change', () => {
  const v = bgSolidText.value.trim();
  const hex = v.startsWith('#') ? v : `#${v}`;
  if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(hex)) {
    setError('');
    setOpt({ bgSolid: expandHex(hex) });
  } else {
    setError(`"${v}" isn't a hex colour — use #rgb or #rrggbb, e.g. #0b1220.`);
    bgSolidText.value = state.bgSolid;
  }
});

$('btn-reset-opts').addEventListener('click', async () => {
  const fontChanged = state.fontFamily !== DEFAULTS.fontFamily;
  const themeChanged = state.theme !== DEFAULTS.theme;
  setOpt({ ...DEFAULTS });
  if (fontChanged) await ensureFont(state.fontFamily);
  if (themeChanged) changeLangOrTheme();
  langSelect.focus();
});

const SAMPLES = [
  ['typescript', SAMPLE],
  [
    'python',
    `# Greet by name and print a square root.
import math

def greet(name: str) -> str:
    return f"Hello, {name}!"

print(greet("world"))
print(math.sqrt(2))
`,
  ],
  [
    'rust',
    `// Sum a vector with iterators.
fn main() {
    let xs: Vec<i32> = (1..=10).collect();
    let total: i32 = xs.iter().sum();
    println!("sum = {}", total);
}
`,
  ],
  [
    'css',
    `.btn {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.5rem 1rem;
  border-radius: 0.5rem;
  background: linear-gradient(180deg, #6366f1, #4338ca);
  color: white;
}
`,
  ],
  [
    'json',
    `{
  "name": "html-tools",
  "version": "1.0.0",
  "private": true,
  "scripts": {
    "dev": "parcel 'src/*.html'",
    "build": "parcel build 'src/*.html'"
  }
}
`,
  ],
];

let sampleIdx = -1;
async function loadSample() {
  // Pick a different sample than the one currently loaded so each click
  // visibly changes the preview.
  let next = sampleIdx;
  while (next === sampleIdx) {
    next = Math.floor(Math.random() * SAMPLES.length);
  }
  sampleIdx = next;
  const [lang, src] = SAMPLES[sampleIdx];
  state.code = src;
  codeInput.value = src;
  sourceStem = '';
  state.filename = `example.${EXT_BY_LANG[lang] || 'txt'}`;
  filenameInput.value = state.filename;
  setError('');
  setLang(lang);
}
$('btn-sample').addEventListener('click', loadSample);
$('btn-sample-empty').addEventListener('click', loadSample);

$('btn-clear').addEventListener('click', () => {
  state.code = '';
  codeInput.value = '';
  sourceStem = '';
  setError('');
  codeInput.focus();
  renderShell();
  scheduleRetokenize();
});

// ── Open / drop a file ───────────────────────────────────────
let sourceStem = ''; // stem of the opened file, used to name the PNG
const MAX_FILE = 2 * 1024 * 1024;
async function loadFile(file) {
  if (!file) return;
  if (file.size > MAX_FILE) {
    setError(
      `${file.name} is ${(file.size / 1048576).toFixed(1)} MB — snippets over 2 MB are too big to render as an image.`,
    );
    return;
  }
  let text;
  try {
    text = await file.text();
  } catch {
    setError(`Couldn't read ${file.name}.`);
    return;
  }
  if (text.includes('\u0000')) {
    setError(`${file.name} looks like a binary file, not source code.`);
    return;
  }
  setError('');
  const dot = file.name.lastIndexOf('.');
  const ext = dot > 0 ? file.name.slice(dot + 1).toLowerCase() : '';
  sourceStem = dot > 0 ? file.name.slice(0, dot) : file.name;
  state.code = text.replace(/\r\n?/g, '\n');
  codeInput.value = state.code;
  state.filename = file.name;
  filenameInput.value = state.filename;
  const lang = LANG_BY_EXT[ext];
  if (lang) setLang(lang);
  else {
    renderShell();
    scheduleRetokenize();
  }
}
$('btn-open').addEventListener('click', () => fileInput.click());
// The real load path: also used by the homepage handoff (file-handoff.js).
fileInput.addEventListener('change', () => {
  loadFile(fileInput.files?.[0]);
  fileInput.value = '';
});

let dragDepth = 0;
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
document.addEventListener('dragenter', (e) => {
  if (!hasFiles(e)) return;
  dragDepth++;
  codeEditor.classList.add('sn-drop');
});
document.addEventListener('dragleave', (e) => {
  if (!hasFiles(e)) return;
  if (--dragDepth <= 0) {
    dragDepth = 0;
    codeEditor.classList.remove('sn-drop');
  }
});
document.addEventListener('dragover', (e) => {
  if (hasFiles(e)) e.preventDefault();
});
document.addEventListener('drop', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  codeEditor.classList.remove('sn-drop');
  loadFile(e.dataTransfer.files[0]);
});

// ── Export ───────────────────────────────────────────────────
function exportName() {
  if (sourceStem) return `${sourceStem}.png`;
  const custom = state.chrome === 'title' && state.filename && !EXT_PATTERN.test(state.filename);
  if (custom) {
    const stem = state.filename
      .replace(/\.[^.]+$/, '')
      .replace(/[\\/:*?"<>|]+/g, '-')
      .trim();
    if (stem) return `${stem}.png`;
  }
  return 'snippet-to-image.png';
}

function flash(btn, msg) {
  if (!btn.dataset.orig) btn.dataset.orig = btn.innerHTML;
  btn.textContent = msg;
  clearTimeout(btn._t);
  btn._t = setTimeout(() => {
    btn.innerHTML = btn.dataset.orig;
    delete btn.dataset.orig;
  }, 1500);
}

function toPngBlob() {
  const result = renderForExport();
  if (!result) return Promise.resolve(null);
  return new Promise((resolve) => result.canvas.toBlob(resolve, 'image/png'));
}

async function downloadPNG() {
  const blob = await toPngBlob();
  if (!blob) {
    setError(
      "Couldn't encode the PNG — the image may be too large for this browser. Shorten long lines or lower the font size.",
    );
    return false;
  }
  setError('');
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = exportName();
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  flash(btnDownload, '✓ Downloaded');
  return true;
}
async function copyPNG() {
  if (!window.ClipboardItem || !navigator.clipboard?.write) {
    setWarn("This browser can't copy images to the clipboard — downloaded the PNG instead.");
    return downloadPNG();
  }
  try {
    // Pass the blob as a promise so Safari keeps the user-gesture context.
    await navigator.clipboard.write([
      new ClipboardItem({
        'image/png': toPngBlob().then((b) => b || Promise.reject(new Error('encode failed'))),
      }),
    ]);
    setError('');
    flash(btnCopy, '✓ Copied!');
  } catch (err) {
    console.warn('[snippet-to-image] clipboard write failed', err);
    setWarn('The clipboard was blocked — downloaded the PNG instead.');
    downloadPNG();
  }
}
btnDownload.addEventListener('click', downloadPNG);
btnCopy.addEventListener('click', copyPNG);

// Ctrl/⌘+Enter downloads (works from the editor too — it's not a text shortcut).
document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && hasCode() && !btnDownload.disabled) {
    e.preventDefault();
    downloadPNG();
  }
});

// ── Boot ─────────────────────────────────────────────────────
syncControls();
renderShell();
(async () => {
  try {
    showLoading('Loading highlighter');
    await initHighlighter();
    await Promise.all([
      ensureFont(state.fontFamily),
      ensureLang(state.lang),
      ensureTheme(state.theme),
    ]);
    tokenized = tokenize();
    hideLoading();
    scheduleRepaint();
  } catch (err) {
    console.error('[snippet-to-image] init failed', err);
    loadingOverlay.classList.add('hidden');
    setError("Couldn't load the syntax highlighter. Reload the page to try again.");
  }
})();
