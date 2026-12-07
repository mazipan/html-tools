// Video to GIF — sibling module (imports gifenc via a bare specifier).
//
// Pipeline: a hidden "capture" <video> (same object URL as the preview) is
// seeked frame by frame (currentTime + await 'seeked'), each frame is drawn
// centre-cropped and scaled onto a canvas, then indexed and written with
// gifenc.
//
// Palette strategy: by default ONE global palette is quantized from up to 8
// frames sampled evenly across the clip, then every frame is mapped onto it.
// That is faster than quantizing every frame (quantize is the expensive step)
// and avoids the colour flicker per-frame palettes cause on static areas.
// "Per-frame palette" quantizes each frame on its own — better for clips with
// hard scene changes, slower, slightly bigger. gifenc has no dithering, so the
// optional Floyd–Steinberg ditherer below maps pixels itself.

import { applyPalette, GIFEncoder, quantize } from 'gifenc';

// ── 1. Constants & defaults ──────────────────────────────────────────────
const PREFS_KEY = 'video-to-gif:prefs';
const DEFAULTS = {
  fps: 10,
  width: '480',
  widthCustom: 400,
  crop: 'none',
  speed: 1,
  colors: 256,
  loop: 'forever',
  loopN: 3,
  dither: false,
  perFrame: false,
};
const CHOICES = {
  fps: [5, 10, 15, 20, 25],
  width: ['240', '320', '480', '640', 'original', 'custom'],
  crop: ['none', '1', '1.7777778', '1.3333333'],
  speed: [0.5, 1, 1.5, 2],
  colors: [256, 128, 64, 32],
  loop: ['forever', 'once', 'n'],
};
const MAX_CLIP = 30; // seconds
const PALETTE_SAMPLES = 8;

function loadPrefs() {
  try {
    const p = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
    if (!p || typeof p !== 'object') return {};
    // Drop anything that isn't a valid choice so a stale value can't break plan().
    for (const [k, list] of Object.entries(CHOICES))
      if (k in p && !list.includes(p[k])) delete p[k];
    return p;
  } catch {
    return {};
  }
}
function savePrefs() {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(state.opts));
  } catch {}
}

// ── 3. Elements ──────────────────────────────────────────────────────────
const $ = (id) => document.getElementById(id);
const dropZone = $('drop-zone');
const fileInput = $('file-input');
const errorBar = $('error-bar');
const warnBar = $('warn-bar');
const workspace = $('workspace');
const inInfo = $('in-info');
const outInfo = $('out-info');
const preview = $('preview');
const timeline = $('timeline');
const tlSel = $('tl-sel');
const tlPlayhead = $('tl-playhead');
const hStart = $('h-start');
const hEnd = $('h-end');
const startInput = $('start-input');
const endInput = $('end-input');
const clipLen = $('clip-len');
const capWarn = $('cap-warn');
const widthCustom = $('width-custom');
const loopN = $('loop-n');
const optDither = $('opt-dither');
const optPerFrame = $('opt-perframe');
const makeBtn = $('make-btn');
const cancelBtn = $('cancel-btn');
const progressWrap = $('progress-wrap');
const progressLabel = $('progress-label');
const progressCount = $('progress-count');
const progressBar = $('progress-bar');
const progressFill = $('progress-fill');
const resultSec = $('result');
const resultImg = $('result-img');
const resultStats = $('result-stats');
const downloadBtn = $('download-btn');
const resetBtn = $('reset-btn');
const sampleBtn = $('sample-btn');

// ── 2. State ─────────────────────────────────────────────────────────────
const state = {
  file: null,
  url: null,
  capture: null, // hidden <video> used for frame grabs
  duration: 0,
  vw: 0,
  vh: 0,
  start: 0,
  end: 0,
  opts: { ...DEFAULTS, ...loadPrefs() },
  encoding: false,
  cancel: false,
  resultUrl: null,
  resultBlob: null,
  loadToken: 0,
};

// ── 4. Helpers ───────────────────────────────────────────────────────────
function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}
function fmtTime(t) {
  if (!Number.isFinite(t)) return '—';
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s.toFixed(2).padStart(5, '0')}`;
}
const round2 = (x) => Math.round(x * 100) / 100;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const tick = () => new Promise((r) => setTimeout(r, 0));

function showError(msg) {
  errorBar.textContent = msg;
  errorBar.classList.toggle('hidden', !msg);
}
function showWarn(msg) {
  warnBar.textContent = msg;
  warnBar.classList.toggle('hidden', !msg);
}
// One "KEY value" item for a .stats-line strip (text only — file names are untrusted).
function stat(k, v, cls) {
  const span = document.createElement('span');
  const key = document.createElement('span');
  key.className = 'stats-key';
  key.textContent = k;
  const val = document.createElement(cls ? 'span' : 'b');
  if (cls) val.className = cls;
  val.textContent = v;
  span.append(key, val);
  return span;
}
function deltaPct(after, before) {
  const pct = ((after - before) / before) * 100;
  const text = `${pct > 0 ? '+' : ''}${Math.abs(pct) >= 10 ? Math.round(pct) : pct.toFixed(1)}% vs video`;
  const cls = Math.abs(pct) < 0.5 ? 'delta-neutral' : pct < 0 ? 'delta-good' : 'delta-bad';
  return stat('', text, cls);
}
function setBtnLabel(btn, text) {
  btn.querySelector('span').textContent = text;
}

// ── Loading ──────────────────────────────────────────────────────────────
function waitEvent(el, ok, fail = 'error', timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      cleanup();
      reject(new Error('timeout'));
    }, timeoutMs);
    const onOk = () => {
      cleanup();
      resolve();
    };
    const onFail = () => {
      cleanup();
      reject(new Error('decode'));
    };
    function cleanup() {
      clearTimeout(t);
      el.removeEventListener(ok, onOk);
      el.removeEventListener(fail, onFail);
    }
    el.addEventListener(ok, onOk);
    el.addEventListener(fail, onFail);
  });
}

// MediaRecorder WebM files often report duration = Infinity until the
// element has seeked to the end once.
async function resolveDuration(v) {
  if (Number.isFinite(v.duration) && v.duration > 0) return v.duration;
  const p = new Promise((resolve) => {
    const onChange = () => {
      if (Number.isFinite(v.duration)) {
        v.removeEventListener('durationchange', onChange);
        resolve(v.duration);
      }
    };
    v.addEventListener('durationchange', onChange);
    setTimeout(() => {
      v.removeEventListener('durationchange', onChange);
      resolve(Number.isFinite(v.duration) ? v.duration : 0);
    }, 5000);
  });
  v.currentTime = 1e7;
  const d = await p;
  v.currentTime = 0;
  return d;
}

function makeVideo(url) {
  const v = document.createElement('video');
  v.muted = true;
  v.playsInline = true;
  v.preload = 'auto';
  v.src = url;
  return v;
}

async function loadFile(file) {
  if (!file) return;
  if (state.encoding) {
    state.cancel = true;
  }
  const token = ++state.loadToken;
  showError('');
  resetResult();

  const isVideo =
    (file.type || '').startsWith('video/') || /\.(mp4|webm|mov|m4v|ogv|mkv)$/i.test(file.name);
  if (!isVideo) {
    showError(`“${file.name}” doesn't look like a video file. Pick an MP4, WebM, MOV, M4V or OGV.`);
    return;
  }

  if (state.url) URL.revokeObjectURL(state.url);
  const url = URL.createObjectURL(file);
  state.url = url;
  state.file = file;

  const capture = makeVideo(url);
  preview.src = url;
  try {
    await Promise.all([waitEvent(capture, 'loadeddata'), waitEvent(preview, 'loadedmetadata')]);
    if (token !== state.loadToken) return;
    if (!capture.videoWidth || !capture.videoHeight) throw new Error('novideo');
    const d = await resolveDuration(capture);
    if (token !== state.loadToken) return;
    if (!d) throw new Error('noduration');
    state.duration = d;
    // Give the preview element the same treatment so its scrubber works.
    if (!Number.isFinite(preview.duration)) resolveDuration(preview);
  } catch (err) {
    if (token !== state.loadToken) return;
    const why =
      err.message === 'novideo'
        ? 'it has no video track'
        : err.message === 'noduration'
          ? "its duration can't be determined"
          : "this browser can't decode it (unsupported codec or a damaged file)";
    showError(
      `Couldn't open “${file.name}”: ${why}. Try re-exporting it as H.264 MP4 or VP9 WebM, or open the page in another browser.`,
    );
    state.file = null;
    state.capture = null;
    renderLayout();
    preview.removeAttribute('src');
    preview.load();
    return;
  }

  state.capture = capture;
  state.vw = capture.videoWidth;
  state.vh = capture.videoHeight;
  state.start = 0;
  state.end = round2(Math.min(state.duration, 5));

  inInfo.replaceChildren(
    stat('In', fmtTime(state.duration)),
    stat('Size', `${state.vw}×${state.vh}`),
    stat('File', formatBytes(file.size)),
  );
  $('tl-dur').textContent = fmtTime(state.duration);
  for (const h of [hStart, hEnd]) h.setAttribute('aria-valuemax', state.duration.toFixed(2));
  startInput.max = endInput.max = state.duration.toFixed(2);
  capWarn.classList.add('hidden');
  renderLayout();
  renderRange();
  scheduleSummary();
}

function clearAll() {
  state.cancel = true;
  state.loadToken++;
  if (state.url) URL.revokeObjectURL(state.url);
  state.url = null;
  state.file = null;
  state.capture = null;
  preview.pause();
  preview.removeAttribute('src');
  preview.load();
  resetResult();
  showError('');
  showWarn('');
  renderLayout();
  fileInput.value = '';
  fileInput.focus();
}

// Empty ↔ loaded: big drop zone + sample, or a one-line drop zone + workspace.
function renderLayout() {
  const loaded = !!state.capture;
  workspace.classList.toggle('hidden', !loaded);
  dropZone.classList.toggle('compact', loaded);
  $('drop-full').classList.toggle('hidden', loaded);
  $('drop-compact').classList.toggle('hidden', !loaded);
  $('sample-row').classList.toggle('hidden', loaded || !canRecordSample);
  const name = loaded ? state.file.name : '';
  $('drop-name').textContent = name;
  $('clip-name').textContent = name;
  $('clip-name').title = name;
}

// ── Input: file picker (the drop zone is its <label>), drop anywhere, sample
fileInput.addEventListener('change', () => {
  const f = fileInput.files?.[0];
  if (f) loadFile(f);
  fileInput.value = '';
});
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
  const f = e.dataTransfer.files[0];
  if (f) loadFile(f);
});

// "Try a sample": record a 3 s canvas animation with MediaRecorder, so no
// video file ships with the page. Hidden where recording isn't available.
const canRecordSample =
  typeof MediaRecorder !== 'undefined' &&
  typeof HTMLCanvasElement.prototype.captureStream === 'function' &&
  ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].some((t) =>
    MediaRecorder.isTypeSupported(t),
  );
async function recordSample() {
  const W = 640;
  const H = 360;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d');
  const mime = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((t) =>
    MediaRecorder.isTypeSupported(t),
  );
  const stream = c.captureStream(30);
  const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 2_500_000 });
  const chunks = [];
  rec.ondataavailable = (e) => {
    if (e.data.size) chunks.push(e.data);
  };
  const stopped = new Promise((r) => {
    rec.onstop = r;
  });
  const DUR = 3000;
  let t0 = 0;
  const draw = (now) => {
    if (!t0) t0 = now;
    const t = (now - t0) / 1000;
    const grad = g.createLinearGradient(0, 0, W, H);
    grad.addColorStop(0, `hsl(${(t * 60) % 360} 80% 55%)`);
    grad.addColorStop(1, `hsl(${(t * 60 + 140) % 360} 80% 45%)`);
    g.fillStyle = grad;
    g.fillRect(0, 0, W, H);
    for (let i = 0; i < 5; i++) {
      const x = W / 2 + Math.cos(t * 2 + i * 1.26) * (120 + i * 18);
      const y = H / 2 + Math.sin(t * 3 + i * 1.26) * 90;
      g.beginPath();
      g.arc(x, y, 26 - i * 3, 0, Math.PI * 2);
      g.fillStyle = `hsl(${i * 72} 90% 85%)`;
      g.fill();
    }
    g.fillStyle = '#fff';
    g.font = 'bold 44px system-ui, sans-serif';
    g.textAlign = 'center';
    g.fillText(`${t.toFixed(1)} s`, W / 2, H - 36);
    if (now - t0 < DUR) requestAnimationFrame(draw);
    else rec.stop();
  };
  rec.start(250);
  requestAnimationFrame(draw);
  await stopped;
  for (const tr of stream.getTracks()) tr.stop();
  return new File(chunks, 'sample-clip.webm', { type: 'video/webm' });
}
sampleBtn.addEventListener('click', async () => {
  if (sampleBtn.disabled) return;
  sampleBtn.disabled = true;
  setBtnLabel(sampleBtn, 'Recording…');
  try {
    await loadFile(await recordSample());
  } catch (err) {
    showError(
      `Couldn't record the sample clip: ${err?.message || err}. Drop a video of your own instead.`,
    );
  } finally {
    sampleBtn.disabled = false;
    setBtnLabel(sampleBtn, 'Try a sample');
  }
});
$('clear-btn').addEventListener('click', clearAll);

// ── Range (start / end) ──────────────────────────────────────────────────
function setRange(start, end, moved) {
  const d = state.duration;
  start = clamp(round2(start), 0, d);
  end = clamp(round2(end), 0, d);
  const minLen = Math.min(0.1, d);
  if (moved === 'start') {
    if (start > end - minLen) start = Math.max(0, end - minLen);
  } else if (end < start + minLen) end = Math.min(d, start + minLen);
  let capped = false;
  if (end - start > MAX_CLIP) {
    capped = true;
    if (moved === 'start') end = round2(start + MAX_CLIP);
    else start = round2(end - MAX_CLIP);
  }
  capWarn.classList.toggle('hidden', !capped);
  state.start = start;
  state.end = end;
  renderRange();
  scheduleSummary();
}

function pct(t) {
  return state.duration ? (t / state.duration) * 100 : 0;
}

function renderRange() {
  const { start, end } = state;
  hStart.style.left = `${pct(start)}%`;
  hEnd.style.left = `${pct(end)}%`;
  tlSel.style.left = `${pct(start)}%`;
  tlSel.style.width = `${pct(end) - pct(start)}%`;
  hStart.setAttribute('aria-valuenow', start.toFixed(2));
  hStart.setAttribute('aria-valuetext', fmtTime(start));
  hEnd.setAttribute('aria-valuenow', end.toFixed(2));
  hEnd.setAttribute('aria-valuetext', fmtTime(end));
  if (document.activeElement !== startInput) startInput.value = start.toFixed(2);
  if (document.activeElement !== endInput) endInput.value = end.toFixed(2);
  clipLen.textContent = `${(end - start).toFixed(2)} s`;
  renderPlayhead();
}

function renderPlayhead() {
  tlPlayhead.style.left = `${pct(preview.currentTime || 0)}%`;
}
preview.addEventListener('timeupdate', renderPlayhead);
preview.addEventListener('seeked', renderPlayhead);

function timeFromPointer(e) {
  const r = timeline.getBoundingClientRect();
  return clamp((e.clientX - r.left) / r.width, 0, 1) * state.duration;
}

let drag = null;
timeline.addEventListener('pointerdown', (e) => {
  if (!state.duration) return;
  e.preventDefault();
  let which;
  if (e.target === hStart) which = 'start';
  else if (e.target === hEnd) which = 'end';
  else {
    const t = timeFromPointer(e);
    which = Math.abs(t - state.start) <= Math.abs(t - state.end) ? 'start' : 'end';
    if (t > state.end) which = 'end';
    if (t < state.start) which = 'start';
  }
  drag = which;
  timeline.setPointerCapture(e.pointerId);
  (which === 'start' ? hStart : hEnd).focus({ preventScroll: true });
  moveDrag(e);
});
timeline.addEventListener('pointermove', (e) => {
  if (drag) moveDrag(e);
});
const endDrag = () => {
  drag = null;
};
timeline.addEventListener('pointerup', endDrag);
timeline.addEventListener('pointercancel', endDrag);

function moveDrag(e) {
  const t = timeFromPointer(e);
  if (drag === 'start') setRange(t, state.end, 'start');
  else setRange(state.start, t, 'end');
  seekPreview(drag === 'start' ? state.start : state.end);
}

function seekPreview(t) {
  if (!preview.paused) preview.pause();
  stopClipPlayback();
  preview.currentTime = Math.min(t, Math.max(0, state.duration - 0.001));
}

for (const [h, which] of [
  [hStart, 'start'],
  [hEnd, 'end'],
]) {
  h.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 1 : 0.1;
    let delta = 0;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') delta = -step;
    else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') delta = step;
    else if (e.key === 'Home') delta = -Infinity;
    else if (e.key === 'End') delta = Infinity;
    else return;
    e.preventDefault();
    const cur = which === 'start' ? state.start : state.end;
    const t = clamp(cur + delta, 0, state.duration);
    if (which === 'start') setRange(t, state.end, 'start');
    else setRange(state.start, t, 'end');
    seekPreview(which === 'start' ? state.start : state.end);
  });
}

function onNumInput(which) {
  const v = Number.parseFloat((which === 'start' ? startInput : endInput).value);
  if (!Number.isFinite(v)) return;
  if (which === 'start') setRange(v, state.end, 'start');
  else setRange(state.start, v, 'end');
}
startInput.addEventListener('change', () => {
  onNumInput('start');
  startInput.value = state.start.toFixed(2);
});
endInput.addEventListener('change', () => {
  onNumInput('end');
  endInput.value = state.end.toFixed(2);
});
$('start-now').addEventListener('click', () => setRange(preview.currentTime, state.end, 'start'));
$('end-now').addEventListener('click', () => setRange(state.start, preview.currentTime, 'end'));

// Play just the selected range in the preview, then stop at the end handle.
let clipRaf = 0;
function stopClipPlayback() {
  if (clipRaf) cancelAnimationFrame(clipRaf);
  clipRaf = 0;
}
$('play-clip').addEventListener('click', async () => {
  stopClipPlayback();
  preview.currentTime = state.start;
  try {
    await preview.play();
  } catch {
    return;
  }
  const watch = () => {
    renderPlayhead();
    if (preview.paused) {
      clipRaf = 0;
      return;
    }
    if (preview.currentTime >= state.end) {
      preview.pause();
      preview.currentTime = state.end;
      clipRaf = 0;
      return;
    }
    clipRaf = requestAnimationFrame(watch);
  };
  clipRaf = requestAnimationFrame(watch);
});

// ── Options ──────────────────────────────────────────────────────────────
function renderOptions() {
  const o = state.opts;
  for (const group of document.querySelectorAll('[data-group]')) {
    const cur = String(o[group.dataset.group]);
    for (const b of group.querySelectorAll('button[data-v]')) {
      const on = b.dataset.v === cur;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    }
  }
  widthCustom.classList.toggle('hidden', o.width !== 'custom');
  loopN.classList.toggle('hidden', o.loop !== 'n');
  if (document.activeElement !== widthCustom) widthCustom.value = String(o.widthCustom);
  if (document.activeElement !== loopN) loopN.value = String(o.loopN);
  optDither.checked = !!o.dither;
  optPerFrame.checked = !!o.perFrame;
  resetBtn.classList.toggle(
    'hidden',
    Object.keys(DEFAULTS).every((k) => o[k] === DEFAULTS[k]),
  );
}
function onOptionsChange() {
  savePrefs();
  renderOptions();
  scheduleSummary();
}
for (const group of document.querySelectorAll('[data-group]')) {
  const key = group.dataset.group;
  group.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-v]');
    if (!btn) return;
    const v = btn.dataset.v;
    state.opts[key] = key === 'fps' || key === 'colors' || key === 'speed' ? Number(v) : v;
    onOptionsChange();
    if (key === 'width' && v === 'custom') widthCustom.focus();
    if (key === 'loop' && v === 'n') loopN.focus();
  });
}
widthCustom.addEventListener('input', () => {
  const v = Math.round(Number(widthCustom.value));
  if (Number.isFinite(v) && v > 0) state.opts.widthCustom = v;
  onOptionsChange();
});
loopN.addEventListener('input', () => {
  const v = Math.round(Number(loopN.value));
  if (Number.isFinite(v) && v > 0) state.opts.loopN = v;
  onOptionsChange();
});
optDither.addEventListener('change', () => {
  state.opts.dither = optDither.checked;
  onOptionsChange();
});
optPerFrame.addEventListener('change', () => {
  state.opts.perFrame = optPerFrame.checked;
  onOptionsChange();
});
resetBtn.addEventListener('click', () => {
  Object.assign(state.opts, DEFAULTS);
  onOptionsChange();
  resetBtn.closest('aside').querySelector('button[data-v]')?.focus();
});

// Derived output geometry + timing from the current options.
function plan() {
  const { vw, vh, start, end, opts } = state;
  // Centre crop of the source
  let sx = 0;
  let sy = 0;
  let sw = vw;
  let sh = vh;
  if (opts.crop !== 'none') {
    const ar = Number(opts.crop);
    if (vw / vh > ar) {
      sw = Math.round(vh * ar);
      sx = Math.round((vw - sw) / 2);
    } else {
      sh = Math.round(vw / ar);
      sy = Math.round((vh - sh) / 2);
    }
  }
  let w;
  if (opts.width === 'original') w = sw;
  else if (opts.width === 'custom') w = clamp(Math.round(Number(opts.widthCustom) || 0), 16, 1920);
  else w = Number(opts.width);
  w = Math.max(16, Math.min(w, 1920));
  const h = Math.max(1, Math.round((w * sh) / sw));

  const fps = opts.fps;
  const speed = opts.speed;
  const clip = Math.max(0, end - start);
  // Output plays at `fps`; speed changes how far apart we sample the source.
  const step = speed / fps;
  const frames = Math.max(1, Math.floor(clip / step + 1e-6));
  const times = [];
  for (let i = 0; i < frames; i++) times.push(start + i * step);
  const period = 1000 / fps; // ms per output frame
  let loopVal = 0; // forever
  if (opts.loop === 'once') loopVal = -1;
  else if (opts.loop === 'n') {
    const n = clamp(Math.round(Number(opts.loopN) || 2), 2, 100);
    loopVal = n - 1; // NETSCAPE loop count = extra repeats after the first play
  }
  return { sx, sy, sw, sh, w, h, times, period, loopVal, outDur: (frames * period) / 1000 };
}

let summaryTimer = 0;
function scheduleSummary() {
  renderSummary();
  clearTimeout(summaryTimer);
  summaryTimer = setTimeout(estimateSize, 450);
}

let estimateText = '—';
function renderSummary() {
  if (!state.duration) return;
  const p = plan();
  outInfo.replaceChildren(
    stat('Out', `${p.w}×${p.h}`),
    stat('Frames', String(p.times.length)),
    stat('Plays', `${p.outDur.toFixed(2)} s`),
    stat('Est. size', estimateText),
  );
  // Lossy / surprising choices get one sentence each.
  const warns = [];
  if (p.w > p.sw)
    warns.push(
      `The output is wider than the source (${p.sw} px), so frames are upscaled and will look soft.`,
    );
  if (state.opts.colors <= 64 && !state.opts.dither)
    warns.push(
      `${state.opts.colors} colours without dithering can band on gradients — turn on Dithering to smooth them.`,
    );
  showWarn(warns.join(' '));
}

// ── Frame capture ────────────────────────────────────────────────────────
// Serialize all access to the capture <video> (estimate vs. encode).
let captureLock = Promise.resolve();
function withCapture(fn) {
  const run = captureLock.then(fn, fn);
  captureLock = run.catch(() => {});
  return run;
}

function seek(v, t) {
  return new Promise((resolve) => {
    const target = clamp(t, 0, Math.max(0, state.duration - 0.001));
    const done = () => {
      clearTimeout(timer);
      v.removeEventListener('seeked', done);
      resolve();
    };
    const timer = setTimeout(done, 4000);
    v.addEventListener('seeked', done);
    v.currentTime = target;
  });
}

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  return ctx;
}

async function grab(v, ctx, p, t) {
  await seek(v, t);
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, p.w, p.h);
  ctx.drawImage(v, p.sx, p.sy, p.sw, p.sh, 0, 0, p.w, p.h);
  return ctx.getImageData(0, 0, p.w, p.h).data;
}

function samplePalette(frames, colors) {
  const total = frames.reduce((n, f) => n + f.length, 0);
  const all = new Uint8ClampedArray(total);
  let o = 0;
  for (const f of frames) {
    all.set(f, o);
    o += f.length;
  }
  return quantize(all, colors);
}

// Floyd–Steinberg dithering onto a fixed palette. Nearest-colour lookups are
// cached in a 15-bit (5-5-5) table so the brute-force search runs at most
// 32 768 times per palette.
function makeDitherer(palette) {
  const cache = new Int16Array(32768).fill(-1);
  const n = palette.length;
  const pr = new Int32Array(n);
  const pg = new Int32Array(n);
  const pb = new Int32Array(n);
  palette.forEach((c, i) => {
    pr[i] = c[0];
    pg[i] = c[1];
    pb[i] = c[2];
  });
  function nearest(r, g, b) {
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    let idx = cache[key];
    if (idx >= 0) return idx;
    let best = 0;
    let bd = Infinity;
    for (let i = 0; i < n; i++) {
      const dr = r - pr[i];
      const dg = g - pg[i];
      const db = b - pb[i];
      const d = dr * dr + dg * dg + db * db;
      if (d < bd) {
        bd = d;
        best = i;
      }
    }
    cache[key] = best;
    idx = best;
    return idx;
  }
  let buf = null;
  return function dither(data, w, h) {
    const len = w * h;
    if (!buf || buf.length !== len * 3) buf = new Float32Array(len * 3);
    for (let i = 0, j = 0; i < len; i++, j += 4) {
      buf[i * 3] = data[j];
      buf[i * 3 + 1] = data[j + 1];
      buf[i * 3 + 2] = data[j + 2];
    }
    const out = new Uint8Array(len);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const k = i * 3;
        const r = clamp(Math.round(buf[k]), 0, 255);
        const g = clamp(Math.round(buf[k + 1]), 0, 255);
        const b = clamp(Math.round(buf[k + 2]), 0, 255);
        const q = nearest(r, g, b);
        out[i] = q;
        const er = r - pr[q];
        const eg = g - pg[q];
        const eb = b - pb[q];
        const spread = (dx, dy, f) => {
          const xx = x + dx;
          const yy = y + dy;
          if (xx < 0 || xx >= w || yy >= h) return;
          const m = (yy * w + xx) * 3;
          buf[m] += er * f;
          buf[m + 1] += eg * f;
          buf[m + 2] += eb * f;
        };
        spread(1, 0, 7 / 16);
        spread(-1, 1, 3 / 16);
        spread(0, 1, 5 / 16);
        spread(1, 1, 1 / 16);
      }
    }
    return out;
  };
}

function frameDelay(i, period) {
  // Accumulate in centiseconds so e.g. 15 fps (66.7 ms) doesn't drift.
  const a = Math.round((i * period) / 10);
  const b = Math.round(((i + 1) * period) / 10);
  return Math.max(2, b - a) * 10;
}

// Core encoder. `onProgress(phase, done, total)`; returns Uint8Array or null if cancelled.
async function encode(p, times, { colors, dither, perFrame }, onProgress, isCancelled) {
  const v = state.capture;
  const ctx = makeCanvas(p.w, p.h);
  let palette = null;
  let ditherer = null;

  if (!perFrame) {
    const n = Math.min(PALETTE_SAMPLES, times.length);
    const samples = [];
    for (let i = 0; i < n; i++) {
      if (isCancelled()) return null;
      const t = times[Math.floor(((i + 0.5) * times.length) / n)];
      samples.push((await grab(v, ctx, p, t)).slice());
      onProgress('palette', i + 1, n);
    }
    palette = samplePalette(samples, colors);
    if (dither) ditherer = makeDitherer(palette);
  }

  const gif = GIFEncoder({ initialCapacity: 1 << 20 });
  for (let i = 0; i < times.length; i++) {
    if (isCancelled()) return null;
    const data = await grab(v, ctx, p, times[i]);
    let pal = palette;
    let dith = ditherer;
    if (perFrame) {
      pal = quantize(data, colors);
      dith = dither ? makeDitherer(pal) : null;
    }
    const index = dith ? dith(data, p.w, p.h) : applyPalette(data, pal);
    const fopts = { delay: frameDelay(i, p.period) };
    if (i === 0) {
      fopts.palette = pal;
      fopts.repeat = p.loopVal;
    } else if (perFrame) fopts.palette = pal;
    gif.writeFrame(index, p.w, p.h, fopts);
    onProgress('frames', i + 1, times.length);
    if (i % 2 === 1) await tick();
  }
  gif.finish();
  return gif.bytes();
}

// ── Size estimate (encode 3 sample frames, extrapolate) ──────────────────
let estimateToken = 0;
async function estimateSize() {
  if (!state.capture || state.encoding) return;
  const token = ++estimateToken;
  const p = plan();
  if (p.w * p.h * p.times.length === 0) return;
  estimateText = 'estimating…';
  renderSummary();
  const n = Math.min(3, p.times.length);
  const sampleTimes = [];
  for (let i = 0; i < n; i++)
    sampleTimes.push(p.times[Math.floor(((i + 0.5) * p.times.length) / n)]);
  const cfg = {
    colors: state.opts.colors,
    dither: state.opts.dither,
    perFrame: state.opts.perFrame,
  };
  try {
    const bytes = await withCapture(() =>
      token === estimateToken && !state.encoding
        ? encode(
            { ...p, loopVal: 0 },
            sampleTimes,
            cfg,
            () => {},
            () => token !== estimateToken || state.encoding,
          )
        : null,
    );
    if (!bytes || token !== estimateToken) return;
    const perFrame = (bytes.length - 800) / n; // header + palette overhead is small
    const est = Math.max(bytes.length, 800 + perFrame * p.times.length);
    estimateText = `≈ ${formatBytes(Math.round(est))}`;
    renderSummary();
  } catch {
    if (token === estimateToken) {
      estimateText = '—';
      renderSummary();
    }
  }
}

// ── Create GIF ───────────────────────────────────────────────────────────
function setProgress(phase, done, total) {
  const label = phase === 'palette' ? 'Building palette…' : 'Encoding frames…';
  progressLabel.textContent = label;
  progressCount.textContent = `${done} / ${total}`;
  // Palette sampling is the first ~10% of the bar when it runs.
  const usesPalette = !state.opts.perFrame;
  let f = done / total;
  if (usesPalette) f = phase === 'palette' ? f * 0.1 : 0.1 + f * 0.9;
  progressFill.style.width = `${(f * 100).toFixed(1)}%`;
  progressBar.setAttribute('aria-valuenow', String(Math.round(f * 100)));
}

function resetResult() {
  if (state.resultUrl) URL.revokeObjectURL(state.resultUrl);
  state.resultUrl = null;
  state.resultBlob = null;
  resultImg.removeAttribute('src');
  resultSec.classList.add('hidden');
  downloadBtn.classList.add('hidden');
}

function gifName() {
  const stem = (state.file?.name || '').replace(/\.[^.]+$/, '') || 'video-to-gif';
  return `${stem}.gif`;
}

async function createGif() {
  if (!state.capture || state.encoding) return;
  preview.pause();
  stopClipPlayback();
  const p = plan();
  const cfg = {
    colors: state.opts.colors,
    dither: state.opts.dither,
    perFrame: state.opts.perFrame,
  };
  state.encoding = true;
  state.cancel = false;
  estimateToken++;
  showError('');
  makeBtn.disabled = true;
  setBtnLabel(makeBtn, 'Working…');
  cancelBtn.classList.remove('hidden');
  progressWrap.classList.remove('hidden');
  progressFill.style.width = '0%';
  progressBar.setAttribute('aria-valuenow', '0');
  const t0 = performance.now();
  const file = state.file;
  let bytes = null;
  try {
    bytes = await withCapture(() =>
      encode(p, p.times, cfg, setProgress, () => state.cancel || file !== state.file),
    );
  } catch (err) {
    showError(`Encoding failed: ${err?.message || err}`);
  }
  state.encoding = false;
  makeBtn.disabled = false;
  setBtnLabel(makeBtn, 'Create GIF');
  cancelBtn.classList.add('hidden');
  progressWrap.classList.add('hidden');
  if (!bytes || file !== state.file) return;

  resetResult();
  const blob = new Blob([bytes], { type: 'image/gif' });
  state.resultBlob = blob;
  state.resultUrl = URL.createObjectURL(blob);
  resultImg.src = state.resultUrl;
  const secs = ((performance.now() - t0) / 1000).toFixed(1);
  resultStats.replaceChildren(
    stat('GIF', `${p.w}×${p.h}`),
    stat('Frames', String(p.times.length)),
    stat('Plays', `${p.outDur.toFixed(2)} s`),
    stat('Size', formatBytes(blob.size)),
    deltaPct(blob.size, state.file.size),
    stat('Took', `${secs} s`),
  );
  $('result-name').textContent = gifName();
  estimateText = formatBytes(blob.size);
  renderSummary();
  resultSec.classList.remove('hidden');
  downloadBtn.classList.remove('hidden');
  resultSec.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}
makeBtn.addEventListener('click', createGif);

cancelBtn.addEventListener('click', () => {
  state.cancel = true;
  progressLabel.textContent = 'Cancelling…';
});

downloadBtn.addEventListener('click', () => {
  if (!state.resultBlob) return;
  const a = document.createElement('a');
  a.href = state.resultUrl;
  a.download = gifName();
  document.body.appendChild(a);
  a.click();
  a.remove();
});

// ── Keyboard ─────────────────────────────────────────────────────────────
// Ctrl/⌘+Enter creates the GIF, Esc cancels it, Space plays/pauses the clip —
// never while typing in a field, and not on controls Space already activates.
document.addEventListener('keydown', (e) => {
  if (!state.capture) return;
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    e.preventDefault();
    createGif();
    return;
  }
  if (e.key === 'Escape' && state.encoding) {
    state.cancel = true;
    progressLabel.textContent = 'Cancelling…';
    return;
  }
  if (e.key !== ' ' || e.ctrlKey || e.metaKey || e.altKey) return;
  const t = e.target;
  const tag = (t.tagName || '').toLowerCase();
  if (['input', 'select', 'textarea', 'button', 'a', 'label', 'video', 'summary'].includes(tag))
    return;
  if (t.isContentEditable) return;
  e.preventDefault();
  if (preview.paused) $('play-clip').click();
  else preview.pause();
});

// ── 7. Init ──────────────────────────────────────────────────────────────
renderOptions();
renderLayout();
