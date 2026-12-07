# Tool anatomy — how a tool page is built

This is **the** convention for the body of a tool page: which layout to use, what goes where, which states it must handle, and how it behaves. `UI_CONVENTIONS.md` covers the page frame (header, width tiers, icons). `DESIGN_SYSTEM.md` and `src/design-system.html` catalogue the components. When they disagree, this file wins for tool bodies. Fix the other doc.

`bun run check:tools` checks the mechanical parts of this file (see "Checker" at the end). The **Definition of done** checklist at the bottom covers everything else.

---

## 1. Pick an archetype

Every tool is one of four shapes. Pick the one that matches the tool's *main interaction*, then follow its skeleton. Don't invent a fifth layout. If a tool truly doesn't fit, say so in the PR.

| Archetype | When | Body layout | Width tier | Examples |
|---|---|---|---|---|
| **A. Converter** | Text in → text out, live | options `.toolbar` → `.layout-split` of two `.pane`s | 1200px | json-formatter, yaml-formatter, html-to-md, sql-formatter, json-to-ts, text-diff |
| **B. Utility** | One small input → a list of results or a generated value | input `.field`/`.pane` → options → results (cards / `.stats-panel` / rows) | 900px | hash, uuid-generator, timestamp, jwt-decoder, password-generator, case-converter |
| **C. Workbench** | Files in → processed files out (batch or single) | `.drop-zone` → `.layout-sidebar` with the options `.panel` + file queue / preview → `.action-bar` | 1200px | image-*, pdf-*, exif-viewer, mp3-tag-editor, audio-trimmer, video-to-gif |
| **D. Studio** | Design something visually and export it | `.layout-sidebar`: options `.panel` (sticky) + `.stage` preview + `.action-bar` / code output | 1400px | og-image-builder, gradients, waves, box-shadow, qr-code-generator, snippet-to-image, palette-generator |

The width tier goes in `tools.json` → `maxWidth` and on the header nav, `<main>` and `<footer>`.

### Section order (all archetypes)

1. `<header class="mb-7">`: h1 + subtitle (from the template).
2. **Input**: what the user gives the tool (paste area, drop zone, value fields).
3. **Options**: settings that change the result (`.toolbar` strip for Converter/Utility, `.panel` for Workbench/Studio).
4. **Output**: the result (pane, results list, queue, stage).
5. **Actions**: Copy / Download / Export (`.pane-actions` in pane heads, or an `.action-bar` under the output).
6. Secondary content: `.disclosure`s for cheat sheets, raw data and explanations, *after* the main flow.
7. Generated FAQ + More tools (don't touch).

Vertical rhythm: `mb-4` between a toolbar and what it controls, `mb-6` between major sections, `gap-4` inside grids, `gap-6` between a sidebar and its stage. Don't use ad-hoc `mt-7` / `mb-9` values.

### A. Converter skeleton

Reference: **`src/json-formatter.html`** (the pilot). Panes are `.editor`s: the title, view switch and actions live in a bar inside the frame, the body has a fixed height so both panes line up, and a status foot carries caret position, size, validity and stats.

```html
<div class="toolbar mb-4">
  <!-- dense options: .field-label + pills, .select, .num-input, .switch -->
</div>
<div class="layout-split" style="--editor-h: 34rem">
  <section class="editor">
    <div class="editor-bar">
      <label for="input" class="pane-title">Input</label>
      <div class="pane-actions"><!-- Sample, Open, Clear (icon, hidden when empty) --></div>
    </div>
    <div class="editor-body">
      <textarea id="input" class="textarea textarea-code" spellcheck="false"></textarea>
    </div>
    <div class="editor-foot"><span>Ln 1, Col 1 · 12 lines · 1.2 kB</span><span class="badge badge-done">Valid</span></div>
  </section>
  <section class="editor">
    <div class="editor-bar">
      <div class="editor-bar-start">
        <h2 class="pane-title">Output</h2>
        <!-- optional view switch: .segmented > button.seg[aria-pressed] -->
      </div>
      <div class="pane-actions hidden"><!-- Copy, Download — shown once there's output --></div>
    </div>
    <div class="editor-body">
      <div class="empty-state">…what to do + Load sample…</div>
      <div class="error-bar editor-inset hidden" role="alert">…line, column, snippet, "Show in input"…</div>
      <div class="warn-bar editor-inset hidden" role="status"></div>
      <pre id="output" class="code-block hidden"></pre>
    </div>
    <div class="editor-foot"><!-- stats (.stats), delta vs input --></div>
  </section>
</div>
```

The simpler `.pane` + `.pane-head` (title above a framed control) is still fine for small Utility inputs.

### B. Utility skeleton

```html
<section class="mb-6">
  <div class="pane-head"><h2 class="pane-title">Text</h2><div class="pane-actions">…</div></div>
  <textarea class="textarea" …></textarea>      <!-- or a row of .field inputs -->
</section>
<div class="toolbar mb-4">…options…</div>
<section class="mb-6">
  <div class="pane-head"><h2 class="pane-title">Results</h2><div class="pane-actions">…</div></div>
  <!-- .stats-panel, .card rows, or a big readout + Copy -->
</section>
```

### C. Workbench skeleton

```html
<label class="drop-zone drop-zone-lg" id="drop"> <!-- becomes .compact once files are loaded -->
  <input id="file-input" type="file" accept="image/png,image/jpeg,…" multiple class="sr-only">
  …icon, "Drop files or click to browse", limits…
</label>
<div id="error" class="error-bar hidden mb-4" role="alert"></div>
<div id="workspace" class="layout-sidebar hidden">
  <aside class="panel is-sticky">….field groups…</aside>
  <div class="min-w-0 flex flex-col gap-4">
    <!-- ul.file-queue of .file-card.file-row (batch), a .stage.stage-sm preview (single),
         or a .thumb-grid of pages; progress via .progress > .progress-fill -->
    <div class="action-bar">…Process / Download all (zip)…</div>
  </div>
</div>
```

### D. Studio skeleton

```html
<div class="layout-sidebar">                     <!-- add .sidebar-right if the stage should lead -->
  <aside class="panel is-sticky">….field groups, presets…</aside>
  <div class="min-w-0 flex flex-col gap-4">
    <div class="stage checker" style="--stage-h: 26rem">…canvas / svg…</div>
    <div class="action-bar">…Download PNG (primary) / SVG / Copy…</div>
    <details class="disclosure">…CSS / code output…</details>
  </div>
</div>
```

---

## 2. Components: the one way to do each thing

| Need | Use | Not |
|---|---|---|
| Label a control | `.field` > `.field-label` + control + `.field-hint` | `<span class="text-xs …">` / bespoke `xx-label` classes |
| Row of choices (≤ 6) | `.pill`/`.pill-sm` (`.on`) inside `.field-group` | radio buttons, custom toggles |
| Choices (> 6) | `.select` | a pill wall |
| Mode switch (changes the whole UI) | `.tab-btn` | pills |
| View switch inside a pane bar (Tree \| Code) | `.segmented` > `button.seg[aria-pressed]` | pills, tabs |
| On/off setting | `.switch` | bare checkbox (checkboxes are for multi-select lists) |
| Number | `.num-input` (+ `.range` if scrubbing helps) | `.input type=number` |
| Short text | `.input` (`.input-mono` for code-ish values) | — |
| Big editor / output | `.editor` framing `.textarea.textarea-code` / `pre.code-block` | ad-hoc `h-[500px] p-4 …` textareas |
| Status line (caret, size, validity, stats) | `.editor-foot` | a loose `<p id="status">` under the panes |
| Colour | `.color-btn` | bare `<input type=color>` |
| Files | `.drop-zone` + hidden `input[type=file]` | a bare file input |
| Main action | `.btn.btn-primary` (one per view) | several primaries |
| Other actions | `.btn.btn-secondary` (`.btn-sm` in pane heads) | links styled as buttons |
| Icon-only action | `.btn-icon` + variant + `aria-label` | emoji buttons |
| Grouped options | `.panel` (sidebar) or `.toolbar` (strip) | free-floating controls |
| Preview area | `.stage` (`.checker` for alpha) | bespoke framed divs |
| Nothing loaded yet | `.empty-state` | blank panes, "No data" text |
| Status | `.badge-*` | coloured text |
| Error / warning | `.error-bar` / `.warn-bar` (`role="alert"` on errors) | `alert()`, red text |
| Numbers, sizes | `.stats` (+ `.delta-*`) | — |
| Secondary info | `.disclosure` | always-visible walls of text |
| Explain a term | `.tooltip` | `title=` only |

Icons: SVG only, using the action→icon table in `UI_CONVENTIONS.md`. If a generic primitive is missing, add it to `styles.css` + `design-system.html` + `DESIGN_SYSTEM.md` the first time (see the promotion rule in `DESIGN_SYSTEM.md`).

---

## 3. Styling rules

- **Tokens, not hex.** Tool CSS uses `var(--surface)`, `var(--border)`, `var(--text-muted)`, `var(--accent)` and so on (see "Colors & tokens" in the design system). A rule written with tokens needs **no** light-theme override. Hex is only for *content* colours (a gradient preset, a syntax theme, a QR code), never for chrome.
- **No depth on shared controls.** Don't add `box-shadow`, gradients or `background-image` to shared classes from tool CSS. Depth comes from the site-wide bevel finish (see DESIGN_SYSTEM.md), and local shadows fight it.
- **No hardcoded accent.** Active, selected and focus states use `var(--accent)` / `var(--accent-h)` or a shared class. Never `#3b82f6`, `blue-500`, `indigo-*` or `sky-*` for UI state.
- **Prefix tool-local classes** with a short slug abbreviation (`qr-`, `og-`, `rt-`) so they can't collide with shared classes. Keep the inline `<style>` small. If it grows past ~80 lines, look for primitives you should be using instead.
- **Don't redefine shared classes** inline. Extend with a modifier class, or fix the shared class.
- **Tailwind utilities are for layout glue** (flex, grid, gap, margin, width). Colour utilities only from the remapped gray scale (`text-gray-200…600`, `bg-gray-900/950`, `border-gray-800/700`), which already flip in light mode.
- **Responsive**: no horizontal overflow at 390 px. Split and sidebar layouts stack by themselves. Wide tables and code scroll inside their container, not the page.

---

## 4. State model

Every tool handles these states explicitly. Hidden-until-relevant beats disabled:

| State | What the user sees |
|---|---|
| **Empty** | `.empty-state` in the output/stage, or a sensible default result (generators). A **Load sample** action where input is non-obvious. Output actions (Copy, Download, Clear) hidden. |
| **Working** | For anything > ~150 ms: `.loader` or a progress bar. The action button gets `disabled` plus a "Working…" label while it runs (transient disabling is allowed). Long batch jobs offer **Cancel**. |
| **Result** | Output plus its actions. Show size/count stats where useful. |
| **Error** | `.error-bar` near the input or output, saying *what* is wrong and *where* (line:column, file name). Keep the last good output only if it's labelled stale; otherwise clear it. Never `alert()`. |
| **Warning** | `.warn-bar` for "worked, but…" (lossy conversion, dropped comments, ragged rows). |

---

## 5. Behaviour

- **Live by default.** Converters and utilities recompute on `input`, debounced 150–250 ms for heavy work. Studio previews update live, and export renders at full resolution on demand. Explicit "Run" buttons are only for slow or destructive operations (batch encode, PDF write).
- **Inputs**: paste, type, **drop a file onto the page** (text tools accept dropped text files into the main textarea), and **Open file** where files are natural. A **Clear** action is shown only when there's input.
- **Homepage handoff**: `file-handoff.js` delivers dropped files to the **first** `input[type=file]` whose `accept` matches (it sets `.files` and fires `change`), or, for text files, to the **first visible editable `<textarea>` in `<main>`** (it sets `.value` and fires `input`). So:
  - the main file input comes first in the DOM, with a precise `accept`;
  - its `change` handler is the one real load path;
  - the main textarea's `input` handler drives the tool;
  - a file picker that needs a mode switches into that mode itself.
  If a tool takes files, add its slug to `KINDS` in `src/index.html`.
- **Copy**: `navigator.clipboard.writeText`, then flash `✓ Copied!` on the button for 1.5 s by saving and restoring `innerHTML`. Copying an image writes PNG through `ClipboardItem`.
- **Download**: name the file `<input-stem>[-suffix].<ext>`, or `<slug>.<ext>` when there's no input file. Never `download.bin`. Batches go into a zip via `buildStoreZip` (`image-utils.js`).
- **Persistence**: remember *options* in `localStorage` under `"<slug>:prefs"` as one JSON object. Read it defensively (`try { … } catch {}`, merge over defaults). Don't persist the user's content unless the tool is a document editor (e.g. the invoice generator) and says so. Offer **Reset** when there are more than a few options.
- **Keyboard**: everything reachable by Tab with a visible focus ring. Custom controls answer to Enter/Space (and arrows for sliders and dials). Standard shortcuts when they fit:
  - Ctrl/⌘+Enter runs the main action;
  - Esc closes or cancels;
  - Ctrl/⌘+Z / Shift+Z for undo and redo in editors;
  - Space plays or pauses media.
  Show shortcuts with `.kbd`. Don't hijack shortcuts while focus is in a text field unless they're the field's own (Tab in code editors inserts two spaces).
- **Accessibility**:
  - One `<h1>`. Pane and section titles are `<h2 class="pane-title">`, with no skipped levels. If a pane holds exactly one control, the title may be its `<label class="pane-title" for=…>` instead.
  - Every control has a label: `<label for>`, `aria-label`, or `aria-labelledby` for pill groups. Pill groups get `role="group"`; a single-choice pill sets `aria-pressed`.
  - Errors get `role="alert"`; live counters get `aria-live="polite"`.
  - Icons are `aria-hidden="true"`.
- **Privacy & safety**: all processing stays client-side. Untrusted input is never written with `innerHTML` (use `textContent`, DOM building, or an inert `DOMParser` document). Previews of user SVG/HTML render through `<img src=blob:>` or a sandboxed iframe, never inline.
- **Performance**: large inputs stay responsive. Use Web Workers or chunked loops with yields for heavy work, virtualise long lists, and revoke object URLs you created.

---

## 6. Script structure

The inline script (or sibling module) follows one shape, so any agent can find their way around:

```js
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);

  // 1. Constants & defaults
  const PREFS_KEY = '<slug>:prefs';
  const DEFAULTS = { indent: 2, sort: false };

  // 2. State (single object; the DOM is derived from it)
  const state = { ...DEFAULTS, ...loadPrefs(), input: '' };

  // 3. Elements
  const els = { input: $('input'), output: $('output'), error: $('error') };

  // 4. Pure logic (parse / convert / compute): no DOM access
  function convert(text, opts) { … }

  // 5. Render (state → DOM): show/hide actions, errors, stats here
  function render() { … }

  // 6. Events (input, options, copy, download, keyboard, drop)
  els.input.addEventListener('input', debounce(() => { state.input = els.input.value; render(); }, 150));

  // 7. Init
  render();
})();
```

- Keep pure logic separate from DOM code so it can be tested and reused.
- Reuse the shared helpers (`json-utils.js`, `image-utils.js` as a **classic** script — see COMMON_BUGS) instead of copying them.
- npm imports mean the sibling-module pattern (`src/<slug>.js`). See CONVENTIONS.md.

---

## 7. Patterns from the pilot (json-formatter)

These came out of rebuilding the JSON Formatter. Reuse them; don't re-derive them.

- **Errors point somewhere.** Show *where* (line, column), *what* (the engine's message, cleaned) and the surrounding lines with a caret (`.error-bar` + a small `pre` snippet), plus a **Show in input** button that selects the spot in the textarea. Engines word errors differently and some give no position, so compute the offset yourself (json-formatter's `errorOffset` is a ~50-line strict scanner) instead of regex-parsing messages.
- **Say what you changed.** Lenient input repaired, keys dropped, precision lost: one `.warn-bar` sentence each, naming the thing. The validity badge in the input foot says *Valid* / *Auto-fixed* / *Invalid*.
- **Stats in the foot.** Count, depth and size of the output, plus a `.delta-*` percentage against the input.
- **Big inputs stay instant.** Build a data model once per parse and render from it lazily: tree children are built on first expand, in chunks of 500 with a **Show more** / **Show all** row. Open everything only for small documents (≤ 2,500 nodes), otherwise just the top level. Search walks the model, not the DOM, then reveals the active hit. 20k array elements render in < 1 s.
- **Selection is useful.** Clicking a row selects it and the foot shows its path (`$.items[0].sku`) with **Copy path** / **Copy value**. Trees are keyboard-driven: ↑/↓ move, ←/→ collapse or expand (or go to the parent / first child), Enter toggles.
- **Find is a floating widget** over the output body (top-right, like an IDE), so opening it doesn't change the pane height. Enter / Shift+Enter step through, Esc closes, `n / total` is `aria-live`. Ctrl/⌘+F opens it, but not while the input textarea has focus.
- **Options apply cheaply.** Options that only change serialization (indent, minify) re-serialize the cached value; only options that change meaning (sort, auto-fix) re-parse.
- **Drop anywhere.** Page-level `dragenter`/`drop` loads the file into the input; the input editor gets an accent ring while dragging. Downloads are named after the opened file (`data.min.json`).

## 8. Definition of done (tool PRs)

- [ ] Archetype chosen. The body follows its skeleton and the section order, and the width tier matches `tools.json`.
- [ ] Only shared components for controls, bars, panels, stages and empty states. No hand-rolled buttons, inputs or selects.
- [ ] No hex or hardcoded-accent colours in tool CSS for UI chrome; tokens only. Looks right in **light** and **dark**.
- [ ] Empty, working, result, error and warning states handled. Unusable actions hidden.
- [ ] Options persist under `<slug>:prefs`. Reset exists if there are many options.
- [ ] Copy flashes, downloads are well named, and no `alert()`.
- [ ] Keyboard-operable with visible focus. Labels on every control. One h1 and h2 pane titles.
- [ ] Homepage handoff works (first matching file input / first textarea), and the slug is in `KINDS` if the tool takes files.
- [ ] No horizontal overflow at 390 px. No page errors. Heavy work stays responsive.
- [ ] `bun run check:tools` reports nothing new for the page.
- [ ] TOOLS.md entry is up to date.

## Checker

`bun run check:tools [slug…]` (`scripts/check-tools.mjs`) statically scans tool pages for the mechanical rules above:
- hand-rolled controls;
- hardcoded accent colours;
- hex colours in inline CSS that have no light override and use no tokens;
- emoji on buttons;
- `alert()`;
- icon buttons without labels;
- h1 count;
- width tier mismatches;
- file input order and `accept`.

It prints one line per finding. `--strict` exits non-zero when anything is found. It is a floor, not the bar: the checklist above still needs a human (or agent) look at the page in both themes.
