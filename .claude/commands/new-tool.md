---
description: Scaffold a new tool following AGENTS.md "Adding a new tool"
argument-hint: <slug> [tool name]
allowed-tools: Bash, Read, Edit, Write, Glob
---

Scaffold a new tool with slug **$ARGUMENTS**. Treat the first whitespace-separated token as the slug; the rest (if any) is the human-readable name. If only a slug is provided, ask the user for the display name, emoji icon, and category before proceeding.

Follow AGENTS.md "Adding a new tool" exactly — this command is a runner for that checklist, not a replacement. Do every step:

1. **Pick the archetype** from `.ai/TOOL_ANATOMY.md`:
   - Converter: text in → text out, two panes.
   - Utility: input → results, 900px.
   - Workbench: files in → files out.
   - Studio: visual design → export.

   Read that file in full, plus one reference tool of the same archetype listed there. Do **not** invent a new skeleton.

2. **Create `src/<slug>.html` from `src/_tool-template.html`**. Replace every `@@PLACEHOLDER@@`, keep the skeleton for your archetype and delete the others. The template already has the correct head partials, breadcrumb (SVG icon, `aria-current`), `<main>` / `<h1>` with `.icon-tile`, script order, generated-region sentinels and footer. Don't rearrange them. Put npm imports in a sibling `src/<slug>.js` (sibling-module pattern).

3. **Register in `src/tools.json`** with `slug`, `name`, `icon` (emoji, used only for the tab favicon), `svgIcon` (Lucide name), `category`, `card`, `description`, 3–5 genuine `faqs` (`{q, a}`) and `maxWidth` (the archetype's tier). Do not set `internal: true` unless the user explicitly asks for a contributor-only page.

4. **Build the body to the anatomy**:
   - shared components only;
   - tokens (`var(--surface)` …) for any tool CSS, never hex;
   - empty / working / result / error states;
   - options persisted under `<slug>:prefs`;
   - homepage handoff: first matching file input, or the first textarea. If the tool takes files, add its slug to `KINDS` in `src/index.html`.

   If a generic primitive is missing, add it with `/add-ds-component` rather than forking it inline.

5. **Homepage card**: don't hand-edit `index.html`. `bun run generate:index` builds the card from `tools.json`.

6. **Run the generators** in order:
   ```bash
   bun run generate:icons      # adds svgIcon + every #lu-NAME used to the sprite
   bun run generate:favicon    # renders src/favicon-<slug>.png
   bun run generate:index      # homepage card, category counts, tool-index.js
   bun run generate:sections   # writes FAQ, More tools, JSON-LD blocks into src/*.html
   bun run generate:readme     # README tools table
   ```
   Both update every tool page that references the new tool — review the diff before continuing.

7. **Update docs**: add a bullet to the "Current tools" list in `.ai/TOOLS.md` (README is generated). Keep wording terse and consistent with neighbours.

8. **Sanity check**: `bun run check:tools <slug>` must report nothing, and `bun run build` must succeed. Run both.

9. **Verify in browser**: start `bun run dev` in the background and load `http://localhost:1234/<slug>.html` to confirm the page renders, the breadcrumb works, the favicon loads, and the FAQ / "More tools" blocks appear. Test the golden path of the tool itself in **dark and light** theme and at 390 px, and go through the Definition of done in `.ai/TOOL_ANATOMY.md`. Type checking is not a substitute — if you can't actually exercise the UI, say so explicitly.

10. **Stop and report**: list the files changed. Don't commit — that's `/ship`'s job.

Emoji conventions matter on this site (action buttons get glyphs: 📋 Copy, ⬇️ Download, 🗑️ Clear, etc.). Re-read the "Emoji conventions" section of AGENTS.md before writing button labels.
