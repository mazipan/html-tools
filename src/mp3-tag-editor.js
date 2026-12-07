// Deep-import the pre-built UMD bundle. The package's `browser` field in
// package.json points to a `dist/jsmediatags.js` file that isn't shipped with
// the npm package — only the minified version is. Importing the min file
// directly bypasses the broken field while still using a clean ESM specifier.

import { ID3Writer } from 'browser-id3-writer';
import jsmediatags from 'jsmediatags/dist/jsmediatags.min.js';

// image-utils.js is loaded as a classic script before this module (COMMON_BUGS).
const { formatBytes, buildStoreZip } = window;

// ── 1. Constants & defaults ─────────────────────────────────────────────────
const PREFS_KEY = 'mp3-tag-editor:prefs';
const DEFAULTS = { pattern: 'overwrite', includeLow: false };
const PATTERNS = ['overwrite', 'tagged', 'artist-title'];
const MAX_FILES = 100;
const WARN_MB = 50;
const REJECT_MB = 200;

// ── 2. State ────────────────────────────────────────────────────────────────
// Per-file:
// {
//   id, file, name,
//   parsed: { title, artist, album, year, genre, trackN, trackTotal, comment, art },  // immutable, never overwritten
//   pending: { ...same shape... },  // mutable working copy; saved on Save
//   smartFill: { suggestions: { artist?, title?, track? }, confidence: 'normal'|'low' } | null,
//   suggestionState: 'pending' | 'applied' | 'dismissed',
//   sizeBytes,
//   tagFormat: 'ID3 v2.3' | 'ID3v1 only' | 'no tags' | 'parsing…' | ...,
//   warnings: string[],
//   edited: boolean,
//   saveState: '' | 'writing' | 'saved' | 'error', saveError: string,
// }
const prefs = { ...DEFAULTS, ...loadPrefs() };
if (!PATTERNS.includes(prefs.pattern)) prefs.pattern = DEFAULTS.pattern;
prefs.includeLow = !!prefs.includeLow;
const items = [];
let selectedId = null;
let nextId = 1;
let busy = false; // a save is running
let cancelRequested = false;

// Last applied suggestion for undo (per-file, transient — replaced on next apply)
let lastUndo = null; // { id, prev: <copy of pending> }

function loadPrefs() {
  try {
    const p = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
    return p && typeof p === 'object' ? p : {};
  } catch {
    return {};
  }
}
function savePrefs() {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {}
}

// ── 3. Elements ─────────────────────────────────────────────────────────────
const $ = (id) => document.getElementById(id);
const dropZone = $('drop-zone');
const dropEmpty = $('drop-empty');
const dropCompact = $('drop-compact');
const fileInput = $('file-input');
const errorBar = $('error-bar');
const warnBar = $('warn-bar');
const appPanel = $('app-panel');
const work = $('work');
const queueSection = $('queue-section');
const summaryEl = $('summary');
const smartFillAllBtn = $('smart-fill-all-btn');
const smartFillAllCount = $('smart-fill-all-count');
const lowConfWrap = $('low-conf-wrap');
const includeLowConf = $('include-low-conf');
const filenamePattern = $('filename-pattern');
const resetBtn = $('reset-btn');
const filesList = $('files-list');
const fileCountEl = $('file-count');
const clearBtn = $('clear-btn');
const editorName = $('editor-name');
const editorBadge = $('editor-badge');
const editorEmpty = $('editor-empty');
const editorForm = $('editor-form');
const sugRow = $('sug-row');
const sugItems = $('sug-items');
const sugConfTag = $('sug-conf-tag');
const sugApplyAll = $('sug-apply-all');
const sugDismiss = $('sug-dismiss');
const sugApplied = $('sug-applied');
const sugUndo = $('sug-undo');
const fTitle = $('f-title');
const fArtist = $('f-artist');
const fAlbum = $('f-album');
const fYear = $('f-year');
const fGenre = $('f-genre');
const fTrack = $('f-track');
const fTrackTotal = $('f-track-total');
const fComment = $('f-comment');
const artImg = $('art-img');
const artEmpty = $('art-empty');
const artInfo = $('art-info');
const artReplace = $('art-replace');
const artRemove = $('art-remove');
const artInput = $('art-input');
const saveBtn = $('save-btn');
const saveAllBtn = $('save-all-btn');
const cancelBtn = $('cancel-btn');
const statusEl = $('status');

// ── Helpers ─────────────────────────────────────────────────────────────────
// Tiny DOM builder: h('span', { class: 'x', text: 'y' }, child…). Text goes in
// via textContent, so file names and tag values are never parsed as HTML.
function h(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children) if (c != null && c !== false) node.append(c);
  return node;
}
function icon(href) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(ns, 'use');
  use.setAttribute('href', href);
  svg.append(use);
  return svg;
}
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

// Errors stay until the next action clears them (no auto-hide).
function showError(msg) {
  errorBar.textContent = msg;
  errorBar.classList.toggle('hidden', !msg);
}
function hideError() {
  showError('');
}
function showWarn(msg) {
  warnBar.textContent = msg;
  warnBar.classList.toggle('hidden', !msg);
}
let statusTimer = 0;
function flashStatus(msg, ms = 3000) {
  statusEl.textContent = msg;
  clearTimeout(statusTimer);
  if (msg && ms) statusTimer = setTimeout(() => (statusEl.textContent = ''), ms);
}

// ── jsmediatags Promise wrapper ─────────────────────────────────────────────
function readTagsAsync(file) {
  return new Promise((resolve) => {
    new jsmediatags.Reader(file).read({
      onSuccess: resolve,
      // Resolve (not reject) on error too — we treat "no tags" as a valid state
      // and surface the lack of tags in the parsed result.
      onError: (err) => resolve({ __error: err }),
    });
  });
}

// ── Filename smart-fill ─────────────────────────────────────────────────────
const NOISE_PATTERNS = [
  /\(official\s+(music\s+)?video\)/i,
  /\(official\s+audio\)/i,
  /\(official\)/i,
  /\(lyrics?\)/i,
  /\[lyrics?\]/i,
  /\(hq\)/i,
  /\(hd\)/i,
  /\(audio\)/i,
  /\(visualizer\)/i,
  /\(music\s+video\)/i,
];

function stripNoise(s) {
  let out = s;
  for (const re of NOISE_PATTERNS) out = out.replace(re, '');
  return out.replace(/\s+/g, ' ').trim();
}

// Title-case only if the input is all lowercase / underscored. Preserves
// uppercase letters that already exist (so "DJ Shadow" and "iPhone" stay).
function smartCase(s) {
  if (!s) return s;
  const hasUpper = /[A-Z]/.test(s);
  if (hasUpper) return s.trim();
  return s
    .replace(/[_\s]+/g, ' ')
    .trim()
    .split(' ')
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w))
    .join(' ');
}

function pad2(n) {
  const s = String(n);
  return s.length < 2 ? `0${s}` : s;
}

// Parse a filename (stem only — no extension) into possible Artist/Title/Track.
// Returns { suggestions: { artist?, title?, track? }, confidence: 'normal' | 'low' } or null.
function inferFromFilename(filename) {
  const dot = filename.lastIndexOf('.');
  let stem = dot > 0 ? filename.slice(0, dot) : filename;
  stem = stem.trim();
  if (!stem) return null;

  // Strip leading track number forms: "01 ", "01.", "01_", "01-", "01 - ", "01. ", etc.
  // Capture the number for later use.
  const trackRe = /^(\d{1,3})[._\s-]+(.+)$/;
  const trackMatch = stem.match(trackRe);
  let leadingTrack = null;
  let body = stem;
  if (trackMatch) {
    leadingTrack = pad2(parseInt(trackMatch[1], 10));
    body = trackMatch[2].trim();
  }

  // Pattern 1 / 2: a leading track number was found
  if (leadingTrack !== null) {
    // 1: NN - Artist - Title  (body itself contains " - ")
    const dashIdx = body.indexOf(' - ');
    if (dashIdx >= 0) {
      const artist = smartCase(stripNoise(body.slice(0, dashIdx)));
      const title = smartCase(stripNoise(body.slice(dashIdx + 3)));
      if (artist && title) {
        return { suggestions: { artist, title, track: leadingTrack }, confidence: 'normal' };
      }
    }
    // 2: NN - Title
    const title = smartCase(stripNoise(body));
    if (title) {
      return { suggestions: { title, track: leadingTrack }, confidence: 'normal' };
    }
    return null;
  }

  // Pattern 3: Artist - NN - Title (e.g. "Daft Punk - 04 - Da Funk")
  const m3 = stem.match(/^(.+?)\s-\s(\d{1,3})\s-\s(.+)$/);
  if (m3) {
    return {
      suggestions: {
        artist: smartCase(stripNoise(m3[1])),
        title: smartCase(stripNoise(m3[3])),
        track: pad2(parseInt(m3[2], 10)),
      },
      confidence: 'normal',
    };
  }

  // Pattern 4: Artist - Title (first " - " split)
  const dashIdx = stem.indexOf(' - ');
  if (dashIdx >= 0) {
    const artist = smartCase(stripNoise(stem.slice(0, dashIdx)));
    const title = smartCase(stripNoise(stem.slice(dashIdx + 3)));
    if (artist && title) {
      return { suggestions: { artist, title }, confidence: 'normal' };
    }
  }

  // Pattern 5: underscore-only filename (no spaces, no dashes) — split on middle "_"
  if (!/\s|-/.test(stem) && stem.includes('_')) {
    const parts = stem.split('_').filter(Boolean);
    if (parts.length >= 2) {
      const mid = Math.ceil(parts.length / 2);
      const a = parts.slice(0, mid).join(' ');
      const t = parts.slice(mid).join(' ');
      return {
        suggestions: { artist: smartCase(a), title: smartCase(t) },
        confidence: 'low',
      };
    }
  }

  // Pattern 6: title only (no recognizable separator)
  const onlyTitle = smartCase(stripNoise(stem));
  if (onlyTitle) {
    return { suggestions: { title: onlyTitle }, confidence: 'normal' };
  }
  return null;
}

// Strip any keys that already have a value in `pending` (we never overwrite).
function filterSuggestions(suggestions, pending) {
  const out = {};
  for (const k of ['artist', 'title', 'track']) {
    if (!suggestions[k]) continue;
    const pendingKey = k === 'track' ? 'trackN' : k;
    if (pending[pendingKey] && String(pending[pendingKey]).trim() !== '') continue;
    out[k] = suggestions[k];
  }
  return out;
}

// ── Tag parse → normalized state ────────────────────────────────────────────
function normalizeParsed(rawTag) {
  const out = {
    title: '',
    artist: '',
    album: '',
    year: '',
    genre: '',
    trackN: '',
    trackTotal: '',
    comment: '',
    art: null, // { mime, bytes: Uint8Array, dataUrl } | null
  };
  const tags = rawTag?.tags || {};

  out.title = String(tags.title ?? '').trim();
  out.artist = String(tags.artist ?? '').trim();
  out.album = String(tags.album ?? '').trim();
  out.year = String(tags.year ?? '').trim();
  // Genre may come as "(17)Rock" form (ID3v1 numeric reference) — strip the leading "(n)"
  const rawGenre = String(tags.genre ?? '').trim();
  out.genre = rawGenre.replace(/^\(\d+\)/, '').trim();

  // Track may be "5" or "5/12" — split.
  const rawTrack = String(tags.track ?? '').trim();
  if (rawTrack) {
    const tm = rawTrack.match(/^(\d+)(?:\s*\/\s*(\d+))?$/);
    if (tm) {
      out.trackN = tm[1];
      out.trackTotal = tm[2] || '';
    } else {
      out.trackN = rawTrack;
    }
  }

  // Comment: jsmediatags returns a string for ID3v1 or { text, ... } for ID3v2
  if (tags.comment) {
    if (typeof tags.comment === 'string') out.comment = tags.comment.trim();
    else if (typeof tags.comment === 'object') out.comment = String(tags.comment.text ?? '').trim();
  }

  // APIC picture: { format, type, description, data: number[] }
  if (tags.picture?.data) {
    const mime = tags.picture.format || 'image/jpeg';
    const bytes = new Uint8Array(tags.picture.data);
    out.art = { mime, bytes, dataUrl: bytesToDataUrl(bytes, mime) };
  }

  return out;
}

function bytesToDataUrl(bytes, mime) {
  // Use chunked btoa to avoid stack overflow on large images
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  return `data:${mime || 'image/jpeg'};base64,${btoa(bin)}`;
}

function describeTagFormat(rawTag) {
  if (!rawTag || rawTag.__error) return 'no tags';
  const t = rawTag.type;
  if (t === 'ID3v2') {
    const v = rawTag.version ? `v${rawTag.version.split('.').slice(0, 2).join('.')}` : 'v2';
    return `ID3 ${v}`;
  }
  if (t === 'ID3v1') return 'ID3v1 only';
  if (t === 'ID3') return 'ID3';
  return t || 'tagged';
}

// ── Save (write tags) ───────────────────────────────────────────────────────
async function writeTagsForItem(item) {
  const buf = await item.file.arrayBuffer();
  const writer = new ID3Writer(buf);
  const p = item.pending;
  if (p.title) writer.setFrame('TIT2', p.title);
  if (p.artist) writer.setFrame('TPE1', [p.artist]);
  if (p.album) writer.setFrame('TALB', p.album);
  if (p.year) {
    const y = parseInt(p.year, 10);
    if (!Number.isNaN(y)) writer.setFrame('TYER', y);
  }
  if (p.genre) writer.setFrame('TCON', [p.genre]);
  if (p.trackN) {
    const tStr = p.trackTotal ? `${p.trackN}/${p.trackTotal}` : String(p.trackN);
    writer.setFrame('TRCK', tStr);
  }
  if (p.comment) {
    writer.setFrame('COMM', { language: 'eng', description: '', text: p.comment });
  }
  if (p.art?.bytes && p.art.bytes.byteLength > 0) {
    try {
      writer.setFrame('APIC', {
        type: 3, // Cover (front)
        data: p.art.bytes.buffer.slice(
          p.art.bytes.byteOffset,
          p.art.bytes.byteOffset + p.art.bytes.byteLength,
        ),
        description: '',
      });
    } catch (err) {
      item.warnings.push(`Album art could not be embedded: ${err.message || err}`);
    }
  }
  writer.addTag();
  return writer.getBlob(); // audio/mpeg blob
}

// ── Add a file ──────────────────────────────────────────────────────────────
async function addFile(file) {
  const sizeBytes = file.size;
  const id = String(nextId++);
  const item = {
    id,
    file,
    name: file.name,
    parsed: null,
    pending: null,
    smartFill: null,
    suggestionState: 'pending',
    sizeBytes,
    tagFormat: 'parsing…',
    warnings: [],
    edited: false,
    saveState: '',
    saveError: '',
  };
  items.push(item);
  renderCard(item);
  updateView();

  // Parse tags asynchronously
  const rawTag = await readTagsAsync(file);
  if (!items.includes(item)) return; // removed while parsing
  item.parsed = normalizeParsed(rawTag);
  item.pending = { ...item.parsed, art: item.parsed.art };
  item.tagFormat = describeTagFormat(rawTag);

  // Always compute smart-fill suggestions from the filename — the chip row
  // hides itself when there's nothing left to fill (filterSuggestions skips
  // any field that already has a value, so existing tags are still safe).
  const inferred = inferFromFilename(item.name);
  if (inferred) {
    const filtered = filterSuggestions(inferred.suggestions, item.pending);
    if (Object.keys(filtered).length > 0) {
      item.smartFill = { suggestions: filtered, confidence: inferred.confidence };
    }
  }

  renderCard(item);
  if (item.id === selectedId) bindEditor(item);
  updateToolbarState();
}

// ── File-card rendering ─────────────────────────────────────────────────────
function tagBadge(item) {
  if (item.tagFormat === 'parsing…') return ['badge-working', 'parsing…'];
  if (item.tagFormat === 'no tags' || item.tagFormat === 'ID3v1 only')
    return ['badge-warn', item.tagFormat];
  return ['badge-done', item.tagFormat];
}

function renderCard(item) {
  const old = document.getElementById(`card-${item.id}`);
  const focused = old?.contains(document.activeElement)
    ? document.activeElement.dataset.action
    : null;
  const [tagCls, tagText] = tagBadge(item);
  const badges = [h('span', { class: `badge ${tagCls}`, text: tagText })];
  if (item.saveState === 'writing')
    badges.push(h('span', { class: 'badge badge-working', text: 'writing…' }));
  else if (item.saveState === 'saved')
    badges.push(h('span', { class: 'badge badge-done', text: 'saved' }));
  else if (item.saveState === 'error')
    badges.push(h('span', { class: 'badge badge-error', text: 'failed' }));
  if (item.edited) badges.push(h('span', { class: 'badge badge-working', text: 'edited' }));
  if (item.smartFill && item.suggestionState === 'pending') {
    const count = Object.keys(
      filterSuggestions(item.smartFill.suggestions, item.pending || {}),
    ).length;
    if (count) {
      const low = item.smartFill.confidence === 'low';
      badges.push(
        h('span', {
          class: `badge ${low ? 'badge-warn' : 'badge-working'}`,
          title: low ? 'Low-confidence guess from the filename' : 'Suggested from the filename',
          text: `${count} suggested`,
        }),
      );
    }
  }
  if (item.warnings.length)
    badges.push(
      h('span', { class: 'badge badge-warn', title: item.warnings.join('; '), text: 'warning' }),
    );

  const art = item.pending?.art || item.parsed?.art;
  const card = h(
    'li',
    {
      id: `card-${item.id}`,
      class: `file-card file-row mp3-card${item.id === selectedId ? ' is-selected' : ''}`,
    },
    h(
      'div',
      { class: 'thumb-box mp3-thumb' },
      art ? h('img', { src: art.dataUrl, alt: '' }) : icon('#lu-music'),
    ),
    h(
      'div',
      { class: 'file-row-main' },
      h('button', {
        type: 'button',
        class: 'mp3-pick file-name',
        'data-action': 'select',
        'aria-current': item.id === selectedId ? 'true' : null,
        title: item.name,
        text: item.name,
      }),
      h(
        'div',
        { class: 'file-row-line' },
        h('span', { class: 'mp3-size', text: formatBytes(item.sizeBytes) }),
        ...badges,
      ),
      item.saveError
        ? h('div', { class: 'inline-error', role: 'alert', text: item.saveError })
        : null,
    ),
    h(
      'div',
      { class: 'file-row-actions' },
      item.pending
        ? h(
            'button',
            {
              type: 'button',
              class: 'btn-icon ghost btn-icon-sm',
              'data-action': 'download',
              'aria-label': `Save ${outputFilename(item)}`,
              title: `Save ${outputFilename(item)}`,
            },
            icon('#icon-download'),
          )
        : null,
      h(
        'button',
        {
          type: 'button',
          class: 'btn-icon ghost btn-icon-sm',
          'data-action': 'remove',
          'aria-label': `Remove ${item.name}`,
          title: 'Remove',
        },
        icon('#icon-x'),
      ),
    ),
  );
  card.dataset.id = item.id;
  if (old) old.replaceWith(card);
  else filesList.append(card);
  if (focused) card.querySelector(`[data-action="${focused}"]`)?.focus();
}

function renderAllCards() {
  for (const it of items) renderCard(it);
}

function renderSummary() {
  const total = items.reduce((a, i) => a + i.sizeBytes, 0);
  const edited = items.filter((i) => i.edited).length;
  fileCountEl.textContent = items.length ? `(${items.length})` : '';
  summaryEl.textContent = `${formatBytes(total)}${edited ? ` · ${edited} edited` : ''}`;
}

function removeFile(id) {
  const idx = items.findIndex((it) => it.id === id);
  if (idx < 0) return;
  items.splice(idx, 1);
  document.getElementById(`card-${id}`)?.remove();
  if (lastUndo?.id === id) lastUndo = null;
  if (selectedId === id) {
    selectedId = null;
    if (items.length > 0) selectFile(items[Math.min(idx, items.length - 1)].id);
    else bindEditor(null);
  }
  updateView();
  updateToolbarState();
}

function selectFile(id, focus = false) {
  const item = items.find((it) => it.id === id);
  if (!item) return;
  selectedId = id;
  for (const it of items) {
    const card = document.getElementById(`card-${it.id}`);
    if (!card) continue;
    card.classList.toggle('is-selected', it.id === id);
    const pick = card.querySelector('[data-action="select"]');
    if (it.id === id) pick?.setAttribute('aria-current', 'true');
    else pick?.removeAttribute('aria-current');
  }
  if (focus) document.querySelector(`#card-${id} [data-action="select"]`)?.focus();
  bindEditor(item);
}

// ── Editor binding ──────────────────────────────────────────────────────────
let bindingActive = false; // suppress input listeners during programmatic fills

function renderEditorHead(item) {
  editorName.textContent = item ? item.name : '';
  editorName.title = item ? item.name : '';
  editorBadge.classList.toggle('hidden', !item);
  if (item) {
    const [cls, text] = tagBadge(item);
    editorBadge.className = `badge ${cls}`;
    editorBadge.textContent = text;
  }
}

function bindEditor(item) {
  renderEditorHead(item);
  editorEmpty.classList.toggle('hidden', !!item);
  editorForm.classList.toggle('hidden', !item);
  renderActions();
  if (!item) return;

  bindingActive = true;
  const p = item.pending || {};
  fTitle.value = p.title || '';
  fArtist.value = p.artist || '';
  fAlbum.value = p.album || '';
  fYear.value = p.year || '';
  fGenre.value = p.genre || '';
  fTrack.value = p.trackN || '';
  fTrackTotal.value = p.trackTotal || '';
  fComment.value = p.comment || '';
  setArt(p.art || null);
  bindingActive = false;
  // Fields stay read-only until the tag has been parsed.
  for (const el of editorForm.querySelectorAll('input, textarea, button'))
    el.disabled = !item.pending;

  if (!item.pending) {
    sugRow.classList.add('hidden');
    sugApplied.classList.add('hidden');
    return;
  }
  renderSuggestionRow(item);
}

function renderSuggestionRow(item) {
  // Hide if no suggestion, or if it was applied / dismissed
  if (!item.smartFill || item.suggestionState !== 'pending') {
    sugRow.classList.add('hidden');
    // Show "applied" banner with undo if this item was the last applied
    sugApplied.classList.toggle(
      'hidden',
      !(item.suggestionState === 'applied' && lastUndo?.id === item.id),
    );
    return;
  }

  // Re-filter against current pending (user may have typed)
  const filtered = filterSuggestions(item.smartFill.suggestions, item.pending);
  if (Object.keys(filtered).length === 0) {
    sugRow.classList.add('hidden');
    return;
  }
  sugRow.classList.remove('hidden');
  sugApplied.classList.add('hidden');
  sugRow.classList.toggle('is-low', item.smartFill.confidence === 'low');
  sugConfTag.classList.toggle('hidden', item.smartFill.confidence !== 'low');

  const labels = { artist: 'Artist', title: 'Title', track: 'Track' };
  sugItems.replaceChildren(
    ...Object.entries(filtered).map(([k, v]) =>
      h(
        'div',
        { class: 'mp3-sug-item' },
        h('span', { class: 'mp3-sug-label', text: labels[k] }),
        h('span', { class: 'mp3-sug-value', title: v, text: v }),
        h('button', {
          class: 'btn btn-secondary btn-sm',
          'data-sug-key': k,
          type: 'button',
          'aria-label': `Apply suggested ${labels[k]}: ${v}`,
          text: 'Apply',
        }),
      ),
    ),
  );
}

// Suggestion apply / apply all / dismiss
sugItems.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-sug-key]');
  if (!btn) return;
  const item = currentItem();
  if (!item?.smartFill) return;
  applySuggestion(item, [btn.dataset.sugKey]);
});

sugApplyAll.addEventListener('click', () => {
  const item = currentItem();
  if (!item?.smartFill) return;
  applySuggestion(item, Object.keys(item.smartFill.suggestions));
});

sugDismiss.addEventListener('click', () => {
  const item = currentItem();
  if (!item) return;
  item.suggestionState = 'dismissed';
  sugRow.classList.add('hidden');
  renderCard(item);
  updateToolbarState();
});

sugUndo.addEventListener('click', () => {
  if (!lastUndo) return;
  const item = items.find((it) => it.id === lastUndo.id);
  if (!item) return;
  item.pending = lastUndo.prev;
  item.suggestionState = 'pending';
  item.edited = computeEdited(item);
  lastUndo = null;
  if (selectedId === item.id) bindEditor(item);
  renderCard(item);
  updateToolbarState();
});

let undoTimer = 0;
function applySuggestion(item, keys) {
  if (!item.smartFill) return;
  // Re-filter so we never overwrite a typed value
  const filtered = filterSuggestions(item.smartFill.suggestions, item.pending);
  const toApply = keys.filter((k) => filtered[k] !== undefined);
  if (toApply.length === 0) return;
  // Snapshot for undo (deep-ish copy — art reference is shared, OK)
  const prev = { ...item.pending };
  for (const k of toApply) {
    if (k === 'artist') item.pending.artist = filtered.artist;
    else if (k === 'title') item.pending.title = filtered.title;
    else if (k === 'track' && !item.pending.trackN) item.pending.trackN = filtered.track;
  }
  // If everything applied, collapse the chip row
  const remaining = filterSuggestions(item.smartFill.suggestions, item.pending);
  if (Object.keys(remaining).length === 0) {
    item.suggestionState = 'applied';
    lastUndo = { id: item.id, prev };
    // Auto-clear the undo affordance after 5s
    clearTimeout(undoTimer);
    undoTimer = setTimeout(() => {
      if (lastUndo?.id === item.id) {
        lastUndo = null;
        if (selectedId === item.id) sugApplied.classList.add('hidden');
      }
    }, 5000);
  }
  item.edited = computeEdited(item);
  if (selectedId === item.id) bindEditor(item);
  renderCard(item);
  updateToolbarState();
}

// ── Editor field listeners ──────────────────────────────────────────────────
function bindFieldListener(el, key) {
  el.addEventListener('input', () => {
    if (bindingActive) return;
    const item = currentItem();
    if (!item?.pending) return;
    item.pending[key] = el.value;
    item.edited = computeEdited(item);
    if (item.saveState === 'saved') item.saveState = '';
    // Suggestion may have just been filled in — re-render
    if (item.smartFill && item.suggestionState === 'pending') renderSuggestionRow(item);
    renderCard(item);
    updateToolbarState();
  });
}
bindFieldListener(fTitle, 'title');
bindFieldListener(fArtist, 'artist');
bindFieldListener(fAlbum, 'album');
bindFieldListener(fYear, 'year');
bindFieldListener(fGenre, 'genre');
bindFieldListener(fTrack, 'trackN');
bindFieldListener(fTrackTotal, 'trackTotal');
bindFieldListener(fComment, 'comment');

function computeEdited(item) {
  if (!item.parsed || !item.pending) return false;
  const keys = ['title', 'artist', 'album', 'year', 'genre', 'trackN', 'trackTotal', 'comment'];
  for (const k of keys) {
    if ((item.parsed[k] || '') !== (item.pending[k] || '')) return true;
  }
  // Art comparison: identity (replaced via setArt with a new ref, or null'd via remove)
  if (item.parsed.art !== item.pending.art) return true;
  return false;
}

function currentItem() {
  return items.find((it) => it.id === selectedId);
}

// ── Album art ───────────────────────────────────────────────────────────────
function setArt(art) {
  if (!art) {
    artImg.removeAttribute('src');
    artImg.classList.add('hidden');
    artEmpty.classList.remove('hidden');
    artInfo.textContent = '';
    artRemove.classList.add('hidden');
    return;
  }
  artImg.src = art.dataUrl || '';
  artImg.classList.remove('hidden');
  artEmpty.classList.add('hidden');
  artInfo.textContent = `${art.mime} · ${formatBytes(art.bytes.byteLength)}`;
  artRemove.classList.remove('hidden');
}

artReplace.addEventListener('click', () => artInput.click());
artInput.addEventListener('change', async () => {
  const f = artInput.files?.[0];
  artInput.value = '';
  if (!f) return;
  const item = currentItem();
  if (!item?.pending) return;
  if (!/^image\/(png|jpeg|webp)$/.test(f.type)) {
    showError(`“${f.name}” can't be used as album art: pick a PNG, JPEG or WebP image.`);
    return;
  }
  hideError();
  const bytes = new Uint8Array(await f.arrayBuffer());
  const mime =
    f.type === 'image/webp' ? 'image/webp' : f.type === 'image/png' ? 'image/png' : 'image/jpeg';
  item.pending.art = { mime, bytes, dataUrl: bytesToDataUrl(bytes, mime) };
  setArt(item.pending.art);
  item.edited = computeEdited(item);
  renderCard(item);
  renderSummary();
});

artRemove.addEventListener('click', () => {
  const item = currentItem();
  if (!item?.pending) return;
  item.pending.art = null;
  setArt(null);
  item.edited = computeEdited(item);
  renderCard(item);
  renderSummary();
  artReplace.focus();
});

// ── Apply-to-all ────────────────────────────────────────────────────────────
const FIELD_LABELS = {
  artist: 'Artist',
  album: 'Album',
  year: 'Year',
  genre: 'Genre',
  art: 'album art',
};
document.querySelectorAll('.apply-all-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const src = currentItem();
    if (!src?.pending || items.length < 2) return;
    const field = btn.dataset.field;
    const value = src.pending[field];
    let touched = 0;
    for (const it of items) {
      if (it.id === src.id || !it.pending) continue;
      // Art shares the reference (writers read bytes independently).
      it.pending[field] = field === 'art' ? value : value || '';
      it.edited = computeEdited(it);
      renderCard(it);
      touched++;
    }
    renderSummary();
    flashStatus(`Applied ${FIELD_LABELS[field]} to ${plural(touched, 'other file')}.`);
    const orig = btn.innerHTML;
    btn.textContent = field === 'art' ? '✓ Applied' : '✓';
    setTimeout(() => {
      btn.innerHTML = orig;
    }, 1500);
  });
});

// Hide batch-only affordances when only one file is loaded. "Apply to all" and
// "Save all (zip)" are no-ops with a single file — showing them adds noise.
// Also flips an `is-batch` class on the editor form so the row grid reclaims
// the 2rem column that would otherwise sit empty.
function refreshBatchAffordances() {
  const isBatch = items.length >= 2;
  editorForm.classList.toggle('is-batch', isBatch);
  work.classList.toggle('is-batch', isBatch);
  queueSection.classList.toggle('hidden', !isBatch);
  for (const b of document.querySelectorAll('.apply-all-btn'))
    b.classList.toggle('hidden', !isBatch);
}

// ── Smart fill all ──────────────────────────────────────────────────────────
// `respectLowConfSwitch=true` (default) honors the "Include uncertain guesses"
// switch; false ignores it (used to detect whether any low-confidence items
// exist at all, so we know whether to show the switch).
function smartFillEligible(item, respectLowConfSwitch = true) {
  if (!item.smartFill || item.suggestionState !== 'pending' || !item.pending) return false;
  if (respectLowConfSwitch && item.smartFill.confidence === 'low' && !prefs.includeLow)
    return false;
  return Object.keys(filterSuggestions(item.smartFill.suggestions, item.pending)).length > 0;
}

function updateToolbarState() {
  const eligible = items.filter((it) => smartFillEligible(it));
  const eligibleIgnoringSwitch = items.filter((it) => smartFillEligible(it, false));
  const hasLowConf = eligibleIgnoringSwitch.some((it) => it.smartFill?.confidence === 'low');

  // Hide the button entirely when nothing would happen on click. Same for the
  // switch — only show it when toggling would actually change the eligible set.
  smartFillAllBtn.classList.toggle('hidden', eligible.length === 0);
  smartFillAllCount.textContent = eligible.length ? `(${eligible.length})` : '';
  lowConfWrap.classList.toggle('hidden', !hasLowConf);

  refreshBatchAffordances();
  renderSummary();
  renderActions();
}

smartFillAllBtn.addEventListener('click', () => {
  const eligible = items.filter((it) => smartFillEligible(it));
  let count = 0;
  for (const item of eligible) {
    const keys = Object.keys(filterSuggestions(item.smartFill.suggestions, item.pending));
    if (!keys.length) continue;
    applySuggestionSilent(item, keys);
    count++;
  }
  // Clear undo (it's per-file, but a bulk action defeats it — keep simple)
  lastUndo = null;
  const cur = currentItem();
  if (cur) bindEditor(cur);
  flashStatus(`Smart-filled ${plural(count, 'file')}.`);
  updateToolbarState();
  if (smartFillAllBtn.classList.contains('hidden')) filenamePattern.focus();
  else smartFillAllBtn.focus();
});

function applySuggestionSilent(item, keys) {
  // Like applySuggestion but doesn't touch UI state for the active item / undo
  if (!item.smartFill) return;
  const filtered = filterSuggestions(item.smartFill.suggestions, item.pending);
  for (const k of keys) {
    if (filtered[k] === undefined) continue;
    if (k === 'artist') item.pending.artist = filtered.artist;
    else if (k === 'title') item.pending.title = filtered.title;
    else if (k === 'track' && !item.pending.trackN) item.pending.trackN = filtered.track;
  }
  const remaining = filterSuggestions(item.smartFill.suggestions, item.pending);
  if (Object.keys(remaining).length === 0) item.suggestionState = 'applied';
  item.edited = computeEdited(item);
  renderCard(item);
}

// ── Options ─────────────────────────────────────────────────────────────────
function renderOptions() {
  filenamePattern.value = prefs.pattern;
  includeLowConf.checked = prefs.includeLow;
  resetBtn.classList.toggle(
    'hidden',
    prefs.pattern === DEFAULTS.pattern && prefs.includeLow === DEFAULTS.includeLow,
  );
}
includeLowConf.addEventListener('change', () => {
  prefs.includeLow = includeLowConf.checked;
  savePrefs();
  renderOptions();
  updateToolbarState();
});
filenamePattern.addEventListener('change', () => {
  prefs.pattern = filenamePattern.value;
  savePrefs();
  renderOptions();
  renderAllCards(); // per-card Save tooltips show the output name
});
resetBtn.addEventListener('click', () => {
  Object.assign(prefs, DEFAULTS);
  savePrefs();
  renderOptions();
  renderAllCards();
  updateToolbarState();
  filenamePattern.focus();
});

function outputFilename(item) {
  const pattern = prefs.pattern;
  const stem = item.name.replace(/\.mp3$/i, '');
  if (pattern === 'tagged') return `${stem}-tagged.mp3`;
  if (pattern === 'artist-title' && item.pending) {
    const artist = (item.pending.artist || '').replace(/[\\/:*?"<>|]/g, '_').trim();
    const title = (item.pending.title || '').replace(/[\\/:*?"<>|]/g, '_').trim();
    if (artist && title) return `${artist} - ${title}.mp3`;
    if (title) return `${title}.mp3`;
  }
  return item.name;
}

// ── Save (single + batch) ───────────────────────────────────────────────────
function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function setBtnLabel(btn, text) {
  btn.querySelector('span').textContent = text;
}

function renderActions() {
  const n = items.length;
  const cur = currentItem();
  saveBtn.disabled = busy || !cur?.pending;
  saveAllBtn.classList.toggle('hidden', n < 2);
  saveAllBtn.disabled = busy;
  clearBtn.disabled = busy;
  setBtnLabel(clearBtn, n > 1 ? 'Clear all' : 'Clear');
  cancelBtn.classList.toggle('hidden', !(busy && n > 1));
}

async function saveItem(item) {
  if (!item?.pending || busy) return;
  busy = true;
  setBtnLabel(saveBtn, 'Writing…');
  item.saveState = 'writing';
  item.saveError = '';
  renderCard(item);
  renderActions();
  try {
    const blob = await writeTagsForItem(item);
    downloadBlob(blob, outputFilename(item));
    item.saveState = 'saved';
    flashStatus(`Saved ${outputFilename(item)}.`);
  } catch (err) {
    item.saveState = 'error';
    item.saveError = `Couldn't write tags: ${err.message || err}`;
  } finally {
    busy = false;
    setBtnLabel(saveBtn, 'Save');
    renderCard(item);
    renderActions();
  }
}

async function saveAll() {
  if (items.length < 2 || busy) return;
  busy = true;
  cancelRequested = false;
  hideError();
  setBtnLabel(saveAllBtn, 'Writing…');
  renderActions();
  const entries = [];
  let failed = 0;
  const todo = items.slice();
  for (const it of todo) {
    it.saveState = '';
    it.saveError = '';
  }
  for (let i = 0; i < todo.length; i++) {
    if (cancelRequested) break;
    const item = todo[i];
    if (!items.includes(item)) continue;
    if (!item.pending) {
      item.saveState = 'error';
      item.saveError = 'Still reading the tag — try again in a moment.';
      failed++;
      renderCard(item);
      continue;
    }
    item.saveState = 'writing';
    renderCard(item);
    statusEl.textContent = `Writing ${i + 1}/${todo.length}…`;
    try {
      const blob = await writeTagsForItem(item);
      entries.push({ name: outputFilename(item), blob });
      item.saveState = 'saved';
    } catch (err) {
      item.saveState = 'error';
      item.saveError = `Couldn't write tags: ${err.message || err}`;
      failed++;
    }
    renderCard(item);
  }
  try {
    if (cancelRequested) {
      for (const it of todo)
        if (it.saveState === 'saved' || it.saveState === 'writing') it.saveState = '';
      renderAllCards();
      flashStatus('Cancelled — nothing was downloaded.');
    } else if (entries.length === 0) {
      showError(
        `No files written: ${plural(failed, 'file')} failed. See the messages on each file.`,
      );
      statusEl.textContent = '';
    } else {
      statusEl.textContent = 'Building zip…';
      // Zip entries need unique names (e.g. two files with the same Artist - Title).
      const seen = new Map();
      for (const e of entries) {
        const n = seen.get(e.name.toLowerCase()) || 0;
        seen.set(e.name.toLowerCase(), n + 1);
        if (n) e.name = e.name.replace(/(\.mp3)?$/i, ` (${n + 1})$1`);
      }
      const zip = await buildStoreZip(entries);
      downloadBlob(zip, 'mp3-tagged.zip');
      flashStatus(
        failed
          ? `Saved ${entries.length} · ${failed} failed`
          : `Saved ${plural(entries.length, 'file')} to mp3-tagged.zip.`,
        5000,
      );
    }
  } catch (err) {
    showError(`Couldn't build the zip: ${err.message || err}`);
    statusEl.textContent = '';
  } finally {
    busy = false;
    setBtnLabel(saveAllBtn, 'Save all (zip)');
    renderActions();
  }
}

saveBtn.addEventListener('click', () => saveItem(currentItem()));
saveAllBtn.addEventListener('click', saveAll);
cancelBtn.addEventListener('click', () => {
  cancelRequested = true;
});

// ── Drop / paste / file input ───────────────────────────────────────────────
async function handleFiles(fileList) {
  hideError();
  const accepted = [];
  const rejected = [];
  const tooBig = [];
  const large = [];
  for (const f of fileList) {
    if (!(/\.mp3$/i.test(f.name) || f.type === 'audio/mpeg' || f.type === 'audio/mp3'))
      rejected.push(f.name);
    else if (f.size > REJECT_MB * 1024 * 1024) tooBig.push(`${f.name} (${formatBytes(f.size)})`);
    else accepted.push(f);
  }
  const room = MAX_FILES - items.length;
  const skipped = accepted.length > room ? accepted.splice(room).length : 0;
  for (const f of accepted) if (f.size > WARN_MB * 1024 * 1024) large.push(f.name);

  const errs = [];
  const list = (a) =>
    `${a.slice(0, 3).join(', ')}${a.length > 3 ? ` and ${a.length - 3} more` : ''}`;
  if (rejected.length) errs.push(`Not an MP3, skipped: ${list(rejected)}.`);
  if (tooBig.length) errs.push(`Over the ${REJECT_MB} MB limit, skipped: ${list(tooBig)}.`);
  if (skipped)
    errs.push(`Only ${MAX_FILES} files at a time — ${plural(skipped, 'file')} not added.`);
  if (errs.length) showError(errs.join(' '));
  if (large.length)
    showWarn(
      `Large file${large.length > 1 ? 's' : ''} (over ${WARN_MB} MB): ${list(large)}. Saving reads the whole file into memory.`,
    );
  if (accepted.length === 0) return;
  // Add every card first, then parse in order so the list fills in at once.
  const pending = [];
  for (const f of accepted) pending.push(addFile(f));
  if (!selectedId && items.length > 0) selectFile(items[0].id);
  await Promise.all(pending);
}

fileInput.addEventListener('change', () => {
  if (fileInput.files?.length) handleFiles([...fileInput.files]);
  fileInput.value = '';
});
// Drop anywhere on the page; the drop zone lights up while dragging.
let dragDepth = 0;
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
window.addEventListener('dragenter', (e) => {
  if (!hasFiles(e)) return;
  dragDepth++;
  dropZone.classList.add('dragover');
});
window.addEventListener('dragleave', (e) => {
  if (!hasFiles(e)) return;
  if (--dragDepth <= 0) {
    dragDepth = 0;
    dropZone.classList.remove('dragover');
  }
});
window.addEventListener('dragover', (e) => {
  if (hasFiles(e)) e.preventDefault();
});
window.addEventListener('drop', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  dropZone.classList.remove('dragover');
  // Images dropped on the album-art box become the cover instead.
  if (e.target.closest?.('.mp3-art') && currentItem()?.pending) {
    const img = [...e.dataTransfer.files].find((f) => /^image\//.test(f.type));
    if (img) {
      const dt = new DataTransfer();
      dt.items.add(img);
      artInput.files = dt.files;
      artInput.dispatchEvent(new Event('change'));
      return;
    }
  }
  handleFiles([...e.dataTransfer.files]);
});
document.addEventListener('paste', (e) => {
  if (!e.clipboardData?.files?.length) return;
  e.preventDefault();
  handleFiles([...e.clipboardData.files]);
});

// Queue: select / save / remove, and ↑/↓ to move between files.
filesList.addEventListener('click', (e) => {
  const card = e.target.closest('li[data-id]');
  if (!card) return;
  const id = card.dataset.id;
  const action = e.target.closest('[data-action]')?.dataset.action;
  if (action === 'remove') {
    const next = card.nextElementSibling || card.previousElementSibling;
    removeFile(id);
    (next?.querySelector('[data-action="select"]') || fileInput).focus();
  } else if (action === 'download') {
    saveItem(items.find((it) => it.id === id));
  } else {
    selectFile(id);
  }
});
filesList.addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  const idx = items.findIndex((it) => it.id === selectedId);
  const next = items[idx + (e.key === 'ArrowDown' ? 1 : -1)];
  if (!next) return;
  e.preventDefault();
  selectFile(next.id, true);
});

function clearAll() {
  if (items.length === 0 || busy) return;
  items.length = 0;
  selectedId = null;
  lastUndo = null;
  filesList.replaceChildren();
  statusEl.textContent = '';
  hideError();
  showWarn('');
  bindEditor(null);
  updateView();
  updateToolbarState();
  fileInput.focus();
}
clearBtn.addEventListener('click', clearAll);

// Ctrl/⌘+Enter saves the selected file; Esc cancels a running Save all.
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && items.length) {
    e.preventDefault();
    saveItem(currentItem());
  } else if (e.key === 'Escape' && busy) {
    cancelRequested = true;
  }
});

function updateView() {
  const loaded = items.length > 0;
  appPanel.classList.toggle('hidden', !loaded);
  dropZone.classList.toggle('compact', loaded);
  dropEmpty.classList.toggle('hidden', loaded);
  dropCompact.classList.toggle('hidden', !loaded);
  renderSummary();
}

// ── 7. Init ─────────────────────────────────────────────────────────────────
renderOptions();
updateView();
updateToolbarState();
