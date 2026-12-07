// Shared colour maths for the colour tools (color-picker, contrast-checker,
// palette-generator). Classic script — load it with
//   <script src="color-utils.js"></script>
// before the page's own script, then read the helpers off the single global:
//   const { parseColor, toHex, contrastRatio } = window.ColorUtils;
// Destructure inside the page's IIFE, never at the top level of a classic
// script (see .ai/COMMON_BUGS.md). Pure functions only: no DOM access, so the
// file also runs under Node for tests.
//
// A colour is { r, g, b, a }: r/g/b in 0–255 (floats are kept for precision
// until formatting) and a in 0–1. OKLab per Björn Ottosson
// (https://bottosson.github.io/posts/oklab/).
(() => {
  'use strict';

  // ── Small helpers ───────────────────────────────────────────────
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const round = (v, d = 0) => {
    const p = 10 ** d;
    return Math.round(v * p) / p;
  };
  const normHue = (h) => ((h % 360) + 360) % 360;
  const WHITE = Object.freeze({ r: 255, g: 255, b: 255, a: 1 });
  const BLACK = Object.freeze({ r: 0, g: 0, b: 0, a: 1 });

  // ── sRGB transfer function ──────────────────────────────────────
  const srgbToLin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const linToSrgb = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

  // ── HSL / HWB ───────────────────────────────────────────────────
  function rgbToHsl({ r, g, b }) {
    r /= 255;
    g /= 255;
    b /= 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const d = max - min;
    const l = (max + min) / 2;
    let h = 0;
    let s = 0;
    if (d > 1e-9) {
      s = d / (1 - Math.abs(2 * l - 1));
      if (max === r) h = ((g - b) / d) % 6;
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h = normHue(h * 60);
    }
    return { h, s: s * 100, l: l * 100 };
  }

  // h in degrees, s and l in 0–100.
  function hslToRgb(h, s, l, a = 1) {
    s = clamp(s, 0, 100) / 100;
    l = clamp(l, 0, 100) / 100;
    h = normHue(h);
    const k = (n) => (n + h / 30) % 12;
    const f = (n) => l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
    return { r: f(0) * 255, g: f(8) * 255, b: f(4) * 255, a };
  }

  // h in degrees, w and bl (whiteness, blackness) in 0–100.
  function hwbToRgb(h, w, bl, a = 1) {
    w /= 100;
    bl /= 100;
    if (w + bl >= 1) {
      const g = (w / (w + bl)) * 255;
      return { r: g, g, b: g, a };
    }
    const base = hslToRgb(h, 100, 50);
    const f = (v) => (v / 255) * (1 - w - bl) * 255 + w * 255;
    return { r: f(base.r), g: f(base.g), b: f(base.b), a };
  }

  // ── OKLab / OKLCH ───────────────────────────────────────────────
  function rgbToOklab({ r, g, b }) {
    const lr = srgbToLin(r / 255);
    const lg = srgbToLin(g / 255);
    const lb = srgbToLin(b / 255);
    const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
    const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
    const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
    return {
      L: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
      a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
      b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    };
  }

  // OKLab → linear-light sRGB [r, g, b] (unclamped; may leave 0–1).
  function oklabToLin(L, a, b) {
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
    return [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ];
  }

  // Hue is 0 for (near-)greys, so they don't carry a meaningless angle.
  function rgbToOklch(c) {
    const { L, a, b } = rgbToOklab(c);
    const C = Math.hypot(a, b);
    return { L, C, h: C < 1e-4 ? 0 : normHue((Math.atan2(b, a) * 180) / Math.PI) };
  }

  const inGamut = (lin) => lin.every((v) => v >= -1e-5 && v <= 1 + 1e-5);
  const oklchToLin = (L, C, h) => {
    const r = (h * Math.PI) / 180;
    return oklabToLin(L, C * Math.cos(r), C * Math.sin(r));
  };

  // OKLCH → sRGB. Out-of-gamut colours are mapped by reducing chroma
  // (binary search, 24 steps) at constant L and hue — the CSS Color 4
  // approach — then clamped.
  function oklchToRgb(L, C, h, alpha = 1) {
    L = clamp(L, 0, 1);
    C = Math.max(0, C);
    let lin = oklchToLin(L, C, h);
    if (!inGamut(lin)) {
      let lo = 0;
      let hi = C;
      for (let i = 0; i < 24; i++) {
        const mid = (lo + hi) / 2;
        if (inGamut(oklchToLin(L, mid, h))) lo = mid;
        else hi = mid;
      }
      lin = oklchToLin(L, lo, h);
    }
    const [r, g, b] = lin.map((v) => clamp(linToSrgb(clamp(v, 0, 1)), 0, 1) * 255);
    return { r, g, b, a: alpha };
  }

  function oklabToRgb(L, a, b, alpha = 1) {
    return oklchToRgb(L, Math.hypot(a, b), normHue((Math.atan2(b, a) * 180) / Math.PI), alpha);
  }

  // ── Formatting ──────────────────────────────────────────────────
  const hex2 = (v) =>
    Math.round(clamp(v, 0, 255))
      .toString(16)
      .padStart(2, '0');
  // #rrggbb, or #rrggbbaa when withAlpha and the colour is translucent.
  function toHex(c, withAlpha = false) {
    const h = `#${hex2(c.r)}${hex2(c.g)}${hex2(c.b)}`;
    return withAlpha && c.a < 1 ? h + hex2(c.a * 255) : h;
  }
  // Channels rounded and clamped to 8-bit integers (what a pixel holds).
  const rgb8 = (c) => ({
    r: Math.round(clamp(c.r, 0, 255)),
    g: Math.round(clamp(c.g, 0, 255)),
    b: Math.round(clamp(c.b, 0, 255)),
    a: c.a ?? 1,
  });
  // oklch(62.31% 0.188 259.81[ / 0.5])
  function fmtOklch(c) {
    const o = rgbToOklch(c);
    const alpha = c.a < 1 ? ` / ${round(c.a, 3)}` : '';
    return `oklch(${round(o.L * 100, 2)}% ${round(o.C, 4)} ${round(o.h, 2)}${alpha})`;
  }

  // ── Parsing ─────────────────────────────────────────────────────
  // CSS Color 4 named colours (148) as name:rrggbb, plus `transparent`.
  const NAMED_SRC =
    'aliceblue:f0f8ff antiquewhite:faebd7 aqua:00ffff aquamarine:7fffd4 azure:f0ffff beige:f5f5dc bisque:ffe4c4 ' +
    'black:000000 blanchedalmond:ffebcd blue:0000ff blueviolet:8a2be2 brown:a52a2a burlywood:deb887 ' +
    'cadetblue:5f9ea0 chartreuse:7fff00 chocolate:d2691e coral:ff7f50 cornflowerblue:6495ed cornsilk:fff8dc ' +
    'crimson:dc143c cyan:00ffff darkblue:00008b darkcyan:008b8b darkgoldenrod:b8860b darkgray:a9a9a9 ' +
    'darkgreen:006400 darkgrey:a9a9a9 darkkhaki:bdb76b darkmagenta:8b008b darkolivegreen:556b2f darkorange:ff8c00 ' +
    'darkorchid:9932cc darkred:8b0000 darksalmon:e9967a darkseagreen:8fbc8f darkslateblue:483d8b ' +
    'darkslategray:2f4f4f darkslategrey:2f4f4f darkturquoise:00ced1 darkviolet:9400d3 deeppink:ff1493 ' +
    'deepskyblue:00bfff dimgray:696969 dimgrey:696969 dodgerblue:1e90ff firebrick:b22222 floralwhite:fffaf0 ' +
    'forestgreen:228b22 fuchsia:ff00ff gainsboro:dcdcdc ghostwhite:f8f8ff gold:ffd700 goldenrod:daa520 gray:808080 ' +
    'green:008000 greenyellow:adff2f grey:808080 honeydew:f0fff0 hotpink:ff69b4 indianred:cd5c5c indigo:4b0082 ' +
    'ivory:fffff0 khaki:f0e68c lavender:e6e6fa lavenderblush:fff0f5 lawngreen:7cfc00 lemonchiffon:fffacd ' +
    'lightblue:add8e6 lightcoral:f08080 lightcyan:e0ffff lightgoldenrodyellow:fafad2 lightgray:d3d3d3 ' +
    'lightgreen:90ee90 lightgrey:d3d3d3 lightpink:ffb6c1 lightsalmon:ffa07a lightseagreen:20b2aa ' +
    'lightskyblue:87cefa lightslategray:778899 lightslategrey:778899 lightsteelblue:b0c4de lightyellow:ffffe0 ' +
    'lime:00ff00 limegreen:32cd32 linen:faf0e6 magenta:ff00ff maroon:800000 mediumaquamarine:66cdaa ' +
    'mediumblue:0000cd mediumorchid:ba55d3 mediumpurple:9370db mediumseagreen:3cb371 mediumslateblue:7b68ee ' +
    'mediumspringgreen:00fa9a mediumturquoise:48d1cc mediumvioletred:c71585 midnightblue:191970 mintcream:f5fffa ' +
    'mistyrose:ffe4e1 moccasin:ffe4b5 navajowhite:ffdead navy:000080 oldlace:fdf5e6 olive:808000 olivedrab:6b8e23 ' +
    'orange:ffa500 orangered:ff4500 orchid:da70d6 palegoldenrod:eee8aa palegreen:98fb98 paleturquoise:afeeee ' +
    'palevioletred:db7093 papayawhip:ffefd5 peachpuff:ffdab9 peru:cd853f pink:ffc0cb plum:dda0dd powderblue:b0e0e6 ' +
    'purple:800080 rebeccapurple:663399 red:ff0000 rosybrown:bc8f8f royalblue:4169e1 saddlebrown:8b4513 ' +
    'salmon:fa8072 sandybrown:f4a460 seagreen:2e8b57 seashell:fff5ee sienna:a0522d silver:c0c0c0 skyblue:87ceeb ' +
    'slateblue:6a5acd slategray:708090 slategrey:708090 snow:fffafa springgreen:00ff7f steelblue:4682b4 tan:d2b48c ' +
    'teal:008080 thistle:d8bfd8 tomato:ff6347 turquoise:40e0d0 violet:ee82ee wheat:f5deb3 white:ffffff ' +
    'whitesmoke:f5f5f5 yellow:ffff00 yellowgreen:9acd32';
  let named = null;
  function namedColor(name) {
    if (!named) {
      named = new Map();
      for (const pair of NAMED_SRC.split(' ')) {
        const [n, hex] = pair.split(':');
        if (n) named.set(n, hex);
      }
    }
    if (name === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
    const hex = named.get(name);
    return hex ? parseColor(hex) : null;
  }

  // Parse any colour the tools understand: #rgb/#rgba/#rrggbb/#rrggbbaa
  // (with or without '#'), rgb()/rgba(), hsl()/hsla(), hwb(), oklch(),
  // oklab() in comma or space syntax with an optional / alpha, bare
  // "r, g, b" triples, CSS named colours and `transparent`. Case-insensitive,
  // a trailing ';' is ignored. Returns { r, g, b, a } or null.
  function parseColor(input) {
    let s = String(input || '')
      .trim()
      .toLowerCase()
      .replace(/;$/, '');
    if (!s) return null;
    const hexM = s.match(/^#?([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/);
    if (hexM) {
      let h = hexM[1];
      if (h.length <= 4) h = [...h].map((ch) => ch + ch).join('');
      const n = (i) => parseInt(h.slice(i, i + 2), 16);
      return { r: n(0), g: n(2), b: n(4), a: h.length === 8 ? round(n(6) / 255, 3) : 1 };
    }
    if (/^-?[\d.]+%?(\s*,\s*|\s+)-?[\d.]+%?(\s*,\s*|\s+)-?[\d.]+%?$/.test(s)) s = `rgb(${s})`;
    const fn = s.match(/^(rgba?|hsla?|hwb|oklch|oklab)\(\s*(.*?)\s*\)$/);
    if (fn) {
      const name = fn[1];
      const parts = fn[2].split(/\s*\/\s*/);
      const args = parts[0].split(/\s*,\s*|\s+/).filter(Boolean);
      let alphaTok = parts[1];
      if (!alphaTok && args.length === 4) alphaTok = args.pop();
      if (args.length !== 3) return null;
      // A number, or a percentage of `pctMax` (100% = pctMax); `none` is 0.
      // Divide first: 50 * 2.55 is 127.49999…, but 50 / 100 * 255 is 127.5.
      const num = (t, pctMax = 100) => {
        if (t === 'none') return 0;
        const v = parseFloat(t);
        if (!Number.isFinite(v)) return NaN;
        if (!t.endsWith('%') || pctMax === 100) return v;
        return (v / 100) * pctMax;
      };
      // An angle in degrees (deg, turn, grad, rad or unitless).
      const hue = (t) => {
        const v = parseFloat(t);
        if (t.endsWith('turn')) return v * 360;
        if (t.endsWith('grad')) return v * 0.9;
        if (t.endsWith('rad')) return (v * 180) / Math.PI;
        return t === 'none' ? 0 : v;
      };
      const a = alphaTok === undefined ? 1 : clamp(num(alphaTok, 1), 0, 1);
      // OKLab/OKLCH lightness: 0–1 or a percentage; a bare number > 1 is
      // read as a percentage too ("62.8 0.25 29").
      const okL = (t) => {
        const L = num(t, 1);
        return !t.endsWith('%') && L > 1 ? L / 100 : L;
      };
      let out;
      if (name.startsWith('rgb')) {
        const [r, g, b] = args.map((t) => clamp(num(t, 255), 0, 255));
        out = { r, g, b, a };
      } else if (name.startsWith('hsl')) {
        out = hslToRgb(hue(args[0]), num(args[1]), num(args[2]), a);
      } else if (name === 'hwb') {
        out = hwbToRgb(hue(args[0]), num(args[1]), num(args[2]), a);
      } else if (name === 'oklch') {
        out = oklchToRgb(okL(args[0]), num(args[1], 0.4), hue(args[2]), a);
      } else {
        out = oklabToRgb(okL(args[0]), num(args[1], 0.4), num(args[2], 0.4), a);
      }
      return [out.r, out.g, out.b, out.a].every(Number.isFinite) ? out : null;
    }
    if (/^[a-z]+$/.test(s)) return namedColor(s);
    return null;
  }

  // ── WCAG 2.x ────────────────────────────────────────────────────
  // Relative luminance per WCAG 2.2: channel/255 linearised with the 0.04045
  // threshold (2.0/2.1 print 0.03928 — no 8-bit value falls between the two),
  // weighted 0.2126 R + 0.7152 G + 0.0722 B. Alpha is ignored: composite first.
  function relLum(c) {
    return (
      0.2126 * srgbToLin(c.r / 255) + 0.7152 * srgbToLin(c.g / 255) + 0.0722 * srgbToLin(c.b / 255)
    );
  }
  // (L1 + 0.05) / (L2 + 0.05), L1 the lighter. Unrounded: compare thresholds
  // against this value, never against the displayed one.
  function contrastRatio(c1, c2) {
    const a = relLum(c1);
    const b = relLum(c2);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  }
  // Display a ratio with two decimals, truncated (never rounded up) so a
  // failing 4.499 never reads as a passing 4.50. The 1e-9 absorbs float noise
  // such as 4.56 * 100 = 455.99999999999994.
  const formatRatio = (r) => (Math.floor(r * 100 + 1e-9) / 100).toFixed(2);
  // '#000000' or '#ffffff', whichever contrasts more with c (ties → black).
  const bestTextColor = (c) =>
    contrastRatio(c, BLACK) >= contrastRatio(c, WHITE) ? '#000000' : '#ffffff';

  // Source-over compositing of `top` onto an opaque `under`.
  const composite = (top, under) => ({
    r: top.r * top.a + under.r * (1 - top.a),
    g: top.g * top.a + under.g * (1 - top.a),
    b: top.b * top.a + under.b * (1 - top.a),
    a: 1,
  });

  // ── APCA-W3 0.0.98G-4g (https://github.com/Myndex/apca-w3) ──────
  // Lc for text on bg: + dark text on light, − light text on dark.
  function apcaY({ r, g, b }) {
    const y =
      0.2126729 * (r / 255) ** 2.4 + 0.7151522 * (g / 255) ** 2.4 + 0.072175 * (b / 255) ** 2.4;
    return y > 0.022 ? y : y + (0.022 - y) ** 1.414;
  }
  function apcaLc(text, bg) {
    const yt = apcaY(text);
    const yb = apcaY(bg);
    if (Math.abs(yb - yt) < 0.0005) return 0;
    if (yb > yt) {
      const s = (yb ** 0.56 - yt ** 0.57) * 1.14;
      return s < 0.1 ? 0 : (s - 0.027) * 100;
    }
    const s = (yb ** 0.65 - yt ** 0.62) * 1.14;
    return s > -0.1 ? 0 : (s + 0.027) * 100;
  }

  globalThis.ColorUtils = Object.freeze({
    WHITE,
    BLACK,
    clamp,
    round,
    normHue,
    srgbToLin,
    linToSrgb,
    rgbToHsl,
    hslToRgb,
    hwbToRgb,
    rgbToOklab,
    oklabToLin,
    oklabToRgb,
    rgbToOklch,
    oklchToRgb,
    inGamut,
    toHex,
    rgb8,
    fmtOklch,
    parseColor,
    namedColor,
    relLum,
    contrastRatio,
    formatRatio,
    bestTextColor,
    composite,
    apcaLc,
  });
})();
