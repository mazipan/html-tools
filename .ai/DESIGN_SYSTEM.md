# Design System

Shared UI components live in `src/styles.css` (the "Shared components" block at the end) and are catalogued in **`src/design-system.html`** — a contributor reference page reachable at `/design-system.html`. It's marked `"internal": true` in `tools.json` so it's intentionally **not** linked from the index, included in the sitemap, or referenced in the "More tools" cross-link block. Both `scripts/build.mjs` and `scripts/generate-sections.mjs` derive their `INTERNAL_PAGES` set from that flag.

**Tokens first.** `src/styles.css` defines semantic, theme-aware custom properties:
- surfaces: `--bg`, `--surface`, `--surface-2`, `--surface-3`;
- borders: `--border`, `--border-strong`;
- text: `--text-strong`, `--text`, `--text-muted`, `--text-subtle`;
- controls: `--surface-raised` (fill of raised controls: `.btn-secondary`, `.pill`, `.chip`), `--border-hover` (control border on hover);
- status: `--danger`, `--warn`, `--success`, plus the fills behind them `--danger-tint`, `--warn-tint`, `--success-tint` (badges, deltas, error/warn/success bars);
- accent: `--accent`, `--accent-h`, and `--accent-text` (the accent as a text or icon colour: `--accent-h` on dark, `--accent` on light, so it stays readable on white);
- checkerboard: `--checker-a`, `--checker-b` (tiles of `.checker`, `.thumb-box`, `.diff-wrap`);
- type and shape: `--font-mono`, `--radius-sm`, `--radius`, `--radius-lg`, `--shadow-lg` (popovers, floating widgets).

They flip with `data-theme`. Tool-specific CSS must use them instead of hex for UI chrome, so it needs no `html[data-theme="light"]` override. Hex is only for *content* colours such as gradient presets or syntax themes. Every shared class is now written with tokens; the only light overrides left at the end of `styles.css` are things a token can't reach (the `.select` chevron data URI, syntax content colours, the `.cmdk` backdrop and the diff-slider handle). The tooltip bubble is deliberately dark in both themes. New shared components must use tokens too — no new `html[data-theme="light"]` blocks.

Shared-component defaults that a Tailwind utility should be able to override (today: `min-width: 0` on `.field` / `.pane` / `.panel` / `.editor`) live in an `@layer components` block, because unlayered CSS beats Tailwind's `@layer utilities` regardless of specificity. See COMMON_BUGS.md.

**Tool anatomy primitives** (token-based, catalogued under "Tool anatomy" in `design-system.html`):
- `.field` / `.field-label` / `.field-hint` / `.field-group`: label + control stacks;
- `.pane` / `.pane-head` / `.pane-title` / `.pane-actions`: titled input and output columns;
- `.textarea.textarea-code` / `pre.code-block`: editor surfaces sized by `--editor-h`, with `.is-wrap`;
- `.editor` / `.editor-bar` (+ `-start`) / `.editor-body` / `.editor-foot` (+ `-group`) / `.editor-scroll` / `.editor-inset`: the framed IDE-style Converter pane (bar, fixed-height body, status foot);
- `.segmented` > `button.seg[aria-pressed]`: a view switch inside a bar (Tree | Code);
- `.panel` / `hr.panel-divider`: grouped controls and sidebars;
- `.action-bar`: the row of result actions;
- `.empty-state` (+ `-icon` / `-title` / `-hint` / `-actions`);
- `.layout-split`: two panes;
- `.layout-sidebar`: `--sidebar-w`, `.sidebar-right`, `.is-sticky`;
- `.stage`: a preview frame sized by `--stage-h`, plus `.checker` (visible two-tone board from `--checker-a/-b`) or `.checker.checker-strong` (higher contrast, for judging soft alpha edges such as shadows and glows).
- `.stage.stage-sm`: the smaller single-file Workbench preview; `.ratio-box` (`--ratio`, `--ratio-h`) sizes a `.thumb-box` / `.diff-wrap` inside it to the output's aspect ratio;
- `.pane-head-start` (title + `.file-name` on the left of a `.pane-head`) and `.pane-head.is-wrap` (actions wrap to a second line);
- `.drop-zone.drop-zone-lg` + `.drop-zone-title` / `.drop-zone-inline` / `.drop-zone-sample`: the Workbench drop zone (full state, compact one-liner, "Try a sample" row);
- `ul.file-queue` > `.file-card.file-row` (+ `-main` / `-line` / `-actions` / `-compare`, `--file-row-thumb`), `.file-name`, `.thumb-icon`, `.inline-error`: the Workbench batch queue;
- `.thumb-grid` > `.thumb-tile` (`.is-selected`) > `.thumb-check` / `.thumb-face` / `.thumb-cap`, in a `.stage.thumb-grid-stage`: selectable page thumbnails (PDF tools);
- `.stats-line` + `.stats-key`: a wrapping line of labelled figures (`In` / `Out`) under a preview;
- `.progress` > `.progress-fill` (`role="progressbar"`, `.is-indeterminate`, reduced-motion aware): determinate progress for countable work;
- `pre.error-snippet`: the source lines + caret inside an `.error-bar`.

Which archetype uses which is in `.ai/TOOL_ANATOMY.md`.

**Finish: Bevel.** The whole site uses one "shiny bevel" finish. It is one block at the end of `styles.css` (scoped `html:root` so it beats the light-theme overrides; keep it last):
- raised controls (buttons, pills, chips, the pressed `.seg`) get a sheen and a top highlight;
- accent fills (`.btn-primary`, `.pill.on`, `.icon-tile`, a checked `.switch`) are glossy;
- fields, switch tracks, `.segmented`, drop zones and empty states are pressed in;
- surfaces (`.editor`, `.panel`, `.toolbar`, `.card`, `.stage`, `.disclosure`) are lit from above.

It is driven by the `--bevel-*` tokens, which have light and dark values. So **tool CSS never sets `box-shadow` or `background-image` on shared controls**: style the shared class and the finish follows. A new shared component that should look raised or recessed goes into the matching selector list of that block.

When building a new tool:

1. **Reach for the catalogued classes first** — `.btn` / `.btn-primary` / `.btn-secondary` / `.btn-danger` / `.btn-active` / `.btn-sm`, `.btn-icon` (standalone icon-only square button — fixed `2rem × 2rem`, no padding; always pair with a variant: `ghost` subtle outline primary danger — `ghost` derives its colour and hover fill from the surrounding text colour (`currentColor`), so it works on a coloured swatch or inside a status bar without overrides; add `.btn-icon-sm` for `1.5rem` compact size; use SVG icons inside — see "SVG icon sprite" below: `<button class="btn-icon ghost"><svg class="icon" aria-hidden="true"><use href="#icon-rotate-cw"/></svg></button>`), `.tab-btn`, `.pill` / `.pill-sm` / `.pill-sm.is-square` / `.pill.on`, `.chip`, `.icon-tile` / `.icon-tile-sm` / `.icon-tile-lg` (accent-tinted square framing one SVG icon — leads every tool `<h1>`), `.cmdk-*` (the ⌘K command palette — site chrome built by `command-palette.js`; don't reuse for other dialogs), `.kbd` (inline keycap for shortcut hints — `<kbd class="kbd">⌘K</kbd>`), `.angle-dial` (circular drag-to-rotate control — markup: `<div class="angle-dial" role="slider" tabindex="0" aria-label="…" aria-valuemin="-180" aria-valuemax="180" aria-valuenow="0"><svg>…</svg><div class="angle-dial-readout">0°</div></div>`; JS updates `x2`/`cx`/`cy` on the hand/knob elements using `x = cx + R·sin(θ)`, `y = cy − R·cos(θ)` where R = 23; supports arrow-key ±1°/±10° and touch drag — see `image-watermark.html` for the full hook-up), `.badge` (read-only status pill — use `<span>`, not `<button>`; always pair with a semantic variant: `.badge-queued` / `.badge-working` / `.badge-done` / `.badge-warn` / `.badge-error`), `.icon` (SVG icon from the sprite — `1em × 1em`, inherits `color` via `currentColor`; see "SVG icon sprite" below), `.input` / `.input-mono`, `.textarea`, `.num-input`, `.select`, `.switch` (pill toggle — `<label class="switch"><input type="checkbox"><span>Label</span></label>`; use for a single binary state, not multi-select option lists — those stay regular checkboxes), `.range`, `.swatch`, `.drop-zone` (with `.compact` and `.dragover`), `.card` / `.card-lift`, `.file-card`, `.toolbar` (options strip — flex row of `<label>`s wrapping `.select` / `.num-input` / checkbox controls), `.disclosure` (summary content — an `<svg class="icon">` + text, or a wrapping `<span>` — sits on the left, chevron on the right; markup: `<details class="disclosure"><summary>…</summary><div class="disclosure-content"><div class="disclosure-body">…</div></div></details>`), `.tooltip` (markup: `<span class="tooltip" tabindex="0"><span class="tooltip-trigger" aria-hidden="true">i</span><span class="tooltip-text" role="tooltip">…</span></span>` — one or two sentences; the popup is clamped to `min(15rem, 100vw − 2rem)` and is `display: none` while closed so it never widens the page; it centres on the trigger, add `.tooltip-end` when the trigger is near the right edge (popup anchors to the trigger's right edge and grows leftwards) or `.tooltip-start` near the left edge), `.cheat-table`, `.color-btn` (styled `<label>` wrapping `<input type="color">` — shows a larger swatch preview + hex readout as a clickable row; set `--color-btn-c` inline style to sync the swatch; update it and the `.color-btn-hex` text on `input` events — see `image-watermark.html` for the hook-up), `.loader` (pulsing SVG icon + cycling text + wave dots — markup: `<p class="loader hidden" role="status" aria-live="polite"><svg class="loader-icon" …><circle …/><circle … class="loader-pulse-ring"/></svg><span class="loader-msg">Loading</span><span class="loader-dots" aria-hidden="true"><span></span><span></span><span></span></span></p>`; show with `.classList.remove('hidden')`; cycle text with `startLoader(el, msgs)` helper which returns `{ stop() }` — see design-system.html for the full snippet), `.error-bar` / `.warn-bar` (+ `pre.error-snippet` for the caret snippet, `.inline-error` for a one-line error under a field or in a file row; an `.input[aria-invalid="true"]` gets a danger border), `.progress` / `.progress-fill`, `.stats` + `.stats-line` / `.stats-key` + `.delta-good` / `.delta-bad` / `.delta-neutral`, `.thumb-box` / `.thumb-label`, `.diff-wrap` / `.diff-handle` / `.diff-slider` / `.diff-tag`, plus the JSON tree primitives (`.json-key`, `.json-string`, `.json-number`, `.json-bool`, `.json-null`, `.json-punct`, `.tree-row`, `.toggle-btn`, `.tree-children`).
2. **If the pattern doesn't exist yet**, decide whether it's *generic* or *tool-specific*:
   - **Generic primitives** (a toggle switch, a tabs strip, a tooltip, a modal — anything you'd reasonably expect a second tool to want) go into `src/styles.css` and `design-system.html` **the first time you build them**, even if only one tool uses them today. Document on day one rather than later.
   - **Tool-specific shapes** (the regex pattern row, the JSON tree, the wave generator's preview) stay inline. Promote them only once a second tool needs them.

   When in doubt, ask: "would a stranger building a new tool reach for this without hesitation?" If yes, it's generic — catalogue it now.
3. **Don't redefine a catalogued class inline.** If the existing definition doesn't fit, fix it in `styles.css` so every tool benefits — or open an issue to discuss before forking the pattern. In particular: never hardcode `#3b82f6` / `#1e3a8a` for "active" states — use `var(--accent)` / `var(--accent-h)` (or just inherit them via the shared class) so the accent swatch in the tweaks panel actually recolors the page.

Big editors use `.textarea.textarea-code` (and read-only output uses `pre.code-block`). The JSON-family tools still have the older ad-hoc Tailwind textareas (`w-full h-[500px] … p-4 leading-relaxed`); migrate them to `.textarea-code` when you touch them.

## SVG icon sprite

There are two sprites. `src/_partials/icons.html` (below) holds hand-curated UI icons (`#icon-NAME`). `src/_partials/icons-lucide.html` is **generated** by `bun run generate:icons` from the `lucide-static` devDependency (ISC) and holds the tool / category icons named by `svgIcon` in `tools.json`, plus **every `#lu-NAME` referenced anywhere in `src/**/*.html|js`** — the generator scans for them, so using a new Lucide icon is just `<use href="#lu-NAME"/>` + `bun run generate:icons` (names only built at runtime from a string go in `DYNAMIC_ICONS` in `scripts/generate-icons.mjs`). Never edit the Lucide sprite by hand. Every page includes both sprites.

A curated set of stroke-based SVG icons lives in `src/_partials/icons.html` as an inline `<svg style="display:none">` sprite. Include it **once per page** at the top of `<body>`:

```html
<body …>
  <include src="_partials/icons.html"></include>
  …
```

Render any icon using the `.icon` CSS class (sizes to `1em × 1em`, inherits `color` via `stroke="currentColor"`):

```html
<svg class="icon" aria-hidden="true"><use href="#icon-NAME"/></svg>
```

Available icon IDs (all `viewBox="0 0 24 24"`, stroke-based):

| Category | IDs |
|---|---|
| Directional arrows | `icon-arrow-up` `icon-arrow-down` `icon-arrow-left` `icon-arrow-right` |
| Chevrons | `icon-chevron-up` `icon-chevron-down` `icon-chevron-left` `icon-chevron-right` |
| Close | `icon-x` |
| Rotation | `icon-rotate-cw` `icon-rotate-ccw` |
| History | `icon-undo` `icon-redo` |
| Actions | `icon-trash` `icon-copy` `icon-download` `icon-search` |
| Favorites | `icon-star` (outline; set `--icon-fill: currentColor` on an ancestor to fill it) |

Rules:
- **Add new icons to the sprite** — never inline a one-off `<svg>` path in tool markup. If a needed icon isn't in the table, add a `<symbol>` to `src/_partials/icons.html` and document it here.
- **Always include the sprite** in any page that references icon IDs. Referencing `#icon-X` in JS-generated HTML works fine as long as the sprite is in the DOM.
- **Use `aria-hidden="true"`** on the `<svg>` element; rely on the parent button's `title` or `aria-label` for the accessible name. Don't put text inside `.btn-icon` buttons — the icon is the whole content.

## Checker opt-outs

`bun run check:tools` flags hand-rolled controls, hardcoded accents, un-themed inline CSS and emoji buttons. For a *deliberate* exception, put `data-check-ignore="<rule>[,<rule>]"` on the flagged element (or on the `<style>` tag for `unthemed-css`). An example is the position-grid arrow buttons, whose emoji arrows are the content. Keep opt-outs rare and obvious.
