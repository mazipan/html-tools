# UI Conventions

## Syntax highlighting in code snippets

Pages that need syntax-highlighted `<pre>` code blocks (contributor docs, design system, etc.) use **Shiki** (`@shikijs/core` + `@shikijs/engine-javascript`) via the **sibling-module pattern** — the highlighting logic must live in a separate `src/<slug>.js` file because Parcel won't resolve bare-specifier npm imports from inline `<script type="module">` blocks.

**Step-by-step:**

1. Create `src/<slug>.js` with Shiki initialization. Eager-import only the languages/themes your page actually needs; add a `fetchLang`/`fetchTheme` switch with dynamic `import()` if the page supports user-selectable options (like snippet-to-image). For a static page that only needs `html` + `javascript`:

```js
import { createHighlighterCore } from '@shikijs/core';
import { createJavaScriptRegexEngine } from '@shikijs/engine-javascript';
import langHtml from '@shikijs/langs/html';
import langJs from '@shikijs/langs/javascript';
import themeGithubDark from '@shikijs/themes/github-dark';

(async () => {
  const hl = await createHighlighterCore({
    themes: [themeGithubDark], langs: [langHtml, langJs],
    engine: createJavaScriptRegexEngine(),
  });
  document.querySelectorAll('pre').forEach(pre => {
    const code = pre.textContent;
    if (!code.trim()) return;
    const lang = code.trimStart().startsWith('<') ? 'html' : 'javascript';
    try {
      const rendered = hl.codeToHtml(code, { lang, theme: 'github-dark' });
      const tmp = document.createElement('div');
      tmp.innerHTML = rendered;
      const inner = tmp.querySelector('code');
      if (inner) pre.innerHTML = inner.innerHTML; // keeps existing <pre> classes
    } catch {}
  });
})();
```

2. Reference it in the HTML page **before** any regular `<script>` that modifies the DOM:

```html
<script type="module" src="<slug>.js"></script>
<script>/* existing inline JS */</script>
```

3. Import from `@shikijs/core` (not `shiki/core`) — Parcel's resolver doesn't follow Shiki's conditional export map under the `unwasm` condition.

4. `pre.textContent` after `innerHTML` replacement still returns the plain code text (the browser concatenates text nodes, ignoring `<span>` tags), so copy-to-clipboard logic that reads `pre.textContent` continues to work unmodified.

## Hide unusable buttons, don't grey them out

If a button would do nothing when clicked, **remove it from the DOM** (toggle a `hidden` class) rather than rendering it `disabled`. A greyed-out button still occupies space and invites the user to wonder *why* — that's confusing in tools where the available actions vary with state.

Apply this rule to:

- **Batch-only affordances** when only one file is loaded — "Save all (zip)", "Apply to all files", etc. With a single file they're literal no-ops; hide them entirely. Show them only once `items.length >= 2`. Toggle a parent-container class (e.g. `is-batch`) so grid layouts can reclaim the column the button left behind, instead of leaving an empty gutter.
- **Suggestion / smart-fill triggers** when no file would actually change — e.g. the MP3 Tag Editor's "Smart fill all" button hides itself when zero files have a fillable filename match. Same for the toggles that gate it: hide a "Include uncertain guesses" switch when there are no uncertain matches to toggle in or out.
- **Context actions** that depend on a piece of state — e.g. "Remove" on a thumbnail when the slot is already empty, "Undo" when the stack is empty.

Exception: **transient disabled states during async work** (e.g. a Save button while a `writer.addTag()` runs, an Apply button mid-encode) should stay visible and use `disabled` plus a status string ("Writing…"). Those are *in-progress*, not *unusable* — the user is waiting for that exact button to come back, so removing it would feel like the page broke.

## Page layout (every tool page)

This section covers the page *frame*. The tool *body* (archetypes, section order, states, behaviour) is in `.ai/TOOL_ANATOMY.md`.

Every tool page uses the same frame — copy `src/_tool-template.html`, don't hand-roll it:

- **Width tiers** — pick one and set it as `maxWidth` in `tools.json`; the same `max-w-[…]` goes on the breadcrumb `<nav>`, `<main>` and `<footer>` (the generated FAQ / More-tools sections read `maxWidth`, default `1200px`):
  - `900px` — single-column utilities with one input and one result (UUID, SemVer, JWT, Pomodoro, timestamp).
  - `1200px` — **default**: two-pane converters/editors, file-queue tools (JSON, text, image, PDF tools).
  - `1400px` — canvas / gallery / big-preview tools with a side panel of controls (gradients, waves, OG builder, watermark, signature).
  Don't invent other widths (`800px`, `1000px`, `1100px` were all retired).
- **Site header**: `<header class="border-b border-gray-800 px-6 py-4">` → `<nav aria-label="Breadcrumb" class="max-w-[W] mx-auto flex items-center gap-3">`; the current-page span is `<span class="text-gray-400 text-sm flex items-center gap-1.5" aria-current="page"><svg class="icon" …><use href="#lu-SVGICON"/></svg> Tool Name</span>`. `command-palette.js` appends the "Search tools ⌘K" button to this nav automatically.
- **Main**: `<main class="max-w-[W] mx-auto w-full flex-1 py-8 px-6">` → `<header class="mb-7">` with the `<h1 class="text-3xl font-bold text-white flex items-center gap-3">` (icon in `.icon-tile.icon-tile-lg`) and a `<p class="mt-1.5 text-sm text-gray-500">` subtitle.
- **Sprites**: include **both** `_partials/icons.html` and `_partials/icons-lucide.html` at the top of `<body>` on every page.
- **Only one `<h1>`** — demo / preview content that shows headings must use styled `<p>`s, not real `<h1>`s (rendered user content such as Markdown Preview output is the exception).

## Icon & emoji conventions

**SVG icons, not emoji, for every control.** Tool identity icons (page `<h1>`, breadcrumb, homepage cards, category headings) come from the generated Lucide sprite `src/_partials/icons-lucide.html` (`#lu-NAME`, names set via `svgIcon` in `tools.json`). Generic UI icons come from `src/_partials/icons.html` (`#icon-NAME`). Any `#lu-NAME` you reference in `src/**/*.html|js` is added to the Lucide sprite automatically by `bun run generate:icons` (browse names at https://lucide.dev/icons) — so there's no reason to fall back to an emoji. The brand mark lives in `src/logo.svg`.

### Buttons and disclosure summaries

Icon first, then the label: `<button class="btn btn-secondary"><svg class="icon" aria-hidden="true"><use href="#icon-copy"/></svg> Copy</button>`. Use this canonical mapping so the same action looks the same on every page:

| Action | Icon | Action | Icon |
|---|---|---|---|
| Copy | `#icon-copy` | Download / Download all (zip) | `#icon-download` |
| Clear / Remove / Delete | `#icon-trash` | Close / remove row (icon-only) | `#icon-x` |
| Reset | `#icon-rotate-ccw` | Rotate | `#icon-rotate-cw` / `#icon-rotate-ccw` |
| Undo / Redo | `#icon-undo` / `#icon-redo` | Search / Fetch / Decode / Explain | `#icon-search` |
| Load sample | `#lu-file-input` | Upload / Open file | `#lu-upload` (`#lu-folder-open`) |
| Paste | `#lu-clipboard-paste` | Prettify / Apply / Smart fill / Generate magic | `#lu-sparkles` |
| Minify / Compress | `#lu-minimize-2` | Re-encode / Resize / Refresh | `#lu-refresh-cw` |
| Random / Regenerate | `#lu-dices` | Shuffle | `#lu-shuffle` |
| Compare | `#lu-git-compare` | Tree view / Raw view | `#lu-list-tree` / `#lu-file-code` |
| Play / Pause / Skip | `#lu-play` / `#lu-pause` / `#lu-skip-forward` | Build | `#lu-hammer` |
| Match / Replace / Split | `#lu-crosshair` / `#lu-replace` / `#lu-scissors` | Solid / Gradient / Transparent | `#lu-square` / `#lu-blend` / `#lu-square-dashed` |

Disclosure `<summary>`s: cheat sheet / reference → `#lu-book-open`, copy-as-code / raw tags / snippet → `#lu-clipboard-list`, raw data / explain → `#icon-search`, layout / size → `#lu-ruler`, colours / background → `#lu-palette`, image / logo → `#lu-image`, zip contents → `#lu-package`.

**Icon-only buttons** use `.btn-icon` + a variant + `aria-label`/`title` (see `.ai/DESIGN_SYSTEM.md`).

**Changing a label from JS**: a button that contains an icon must be written with `innerHTML`, not `textContent` (which wipes the `<svg>`). The "✓ Copied!" flash pattern saves and restores `innerHTML`:

```js
const orig = btn.innerHTML;
btn.textContent = '✓ Copied!';
setTimeout(() => { btn.innerHTML = orig; }, 1500);
```

### Where emoji are still fine

- **Breadcrumbs and `<h1>`s** lead with the tool's SVG icon (`tools.json` → `svgIcon`, from the Lucide sprite) — the `<h1>` wraps it in `.icon-tile.icon-tile-lg`.
- **Disclosure summaries** use an SVG icon from the table above. FAQ entries are body copy and stay plain.
- **Content chips keep their emoji** — sample/preset chips where the emoji *is* the content category (📧 Email, 🌐 IPv4, 🎨 Hex color, cron presets, UA presets, Lorem dictionaries, QR payload types, OG templates) and position-grid arrow buttons (mark those buttons `data-check-ignore="emoji-button"` so `bun run check:tools` knows it's deliberate). These (📧 Email, 🌐 IPv4, 🎨 Hex color, etc.).
- **Don't strip emojis when refactoring.** Tabs, tiny segmented controls (e.g. `CSS` / `TW`), single-letter pills (regex flags `g i m s u …`), direction buttons whose label is already an arrow (`JSON → CSV`, `A → Z`), and the dynamically-generated `CSS` / `TW` / `PNG` chips in the gradients grid are intentionally text-only — leave them alone.

## Semantic landmarks (every page)

Each page must follow this skeleton so screen readers, search engines, and Lighthouse audits all see the same structure:

```html
<body>
  <header>            <!-- site banner -->
    <nav aria-label="Breadcrumb" class="…">  <!-- tool pages only; index has a hero header here instead -->
      <a href="index.html">HTML Tools</a>
      <span>/</span>
      <span aria-current="page">🛠️ Tool Name</span>
    </nav>
  </header>

  <main class="…">     <!-- exactly one per page; wraps the tool UI + content + FAQ + cross-tool block -->
    <header class="mb-7">
      <h1>🛠️ Tool Name</h1>   <!-- exactly one h1, matches the page topic -->
    </header>
    <!-- tool UI, content sections, FAQ, More tools -->
  </main>

  <footer>…</footer>   <!-- one per page, sibling of <main> -->
</body>
```

Rules:

- Exactly one `<h1>` per page; it should match the page topic, not the site name.
- Heading order must not skip levels: `<h1>` → `<h2>` → `<h3>`. Don't drop directly from `<h2>` to `<h4>`.
- Wrap the page's primary content in `<main>`. The `<header>` and `<footer>` are siblings of `<main>`, not children.
- The breadcrumb in the site banner uses `<nav aria-label="Breadcrumb">`; mark the current page span with `aria-current="page"`.
