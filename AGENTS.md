# Agent Guidelines — HTML Tools

> ⚠️ Before you start, skim [`.ai/COMMON_BUGS.md`](.ai/COMMON_BUGS.md) — it lists non-obvious footguns from project conventions (e.g. `image-utils.js` is a classic script, not an ES module). One read is enough to skip a class of "the button silently does nothing" debugging.

## Project overview

A collection of single-file browser-native utilities built with Parcel + Tailwind CSS v4. Each tool is a self-contained HTML file; all logic runs client-side with no backend.

For the full list of current tools and shared modules, see [`.ai/TOOLS.md`](.ai/TOOLS.md).

## Stack

- **Bundler**: Parcel 2 (`bun run dev` for dev server, `bun run build` for production)
- **CSS**: Tailwind CSS v4 via PostCSS (`styles.css` is the shared stylesheet)
- **No JS framework** — vanilla JS inline in each HTML file
- **No npm packages at runtime** — devDependencies only

## Commands

```bash
bun run dev                 # start dev server (watches all *.html)
bun run build               # production build → dist/
bun run preview             # serve dist/ locally to spot-check the production build
bun run generate:og         # regenerate src/og-image.png from src/og-image.svg
bun run generate:favicon    # regenerate src/favicon*.png from tools.json emojis
bun run generate:index      # rewrite the tool-grid sentinel in src/index.html from src/tools.json
bun run generate:sections   # rewrite FAQ / More tools / JSON-LD blocks in src/*.html from src/tools.json
bun run generate:readme     # rewrite the tools table in README.md from src/tools.json
bun run check:tools         # lint tool pages against .ai/TOOL_ANATOMY.md (add --strict, --summary, or slugs)
```

## How a tool is built

Every tool page follows **[`.ai/TOOL_ANATOMY.md`](.ai/TOOL_ANATOMY.md)**. It covers:
- the four archetypes: Converter, Utility, Workbench, Studio;
- their skeletons and section order;
- the component-per-need table;
- token-only styling;
- empty, working, result and error states;
- behaviour: persistence, handoff, keyboard, copy and download;
- script structure;
- the Definition of done.

Read it before building or changing a tool, and run `bun run check:tools <slug>` before opening a PR.

## Further reading

@.ai/TOOL_ANATOMY.md
@.ai/TOOLS.md
@.ai/CONTRIBUTING.md
@.ai/DESIGN_SYSTEM.md
@.ai/UI_CONVENTIONS.md
@.ai/CONVENTIONS.md
