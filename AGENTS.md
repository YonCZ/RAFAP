# AGENTS.md

RAFAP is a local REST and MCP bridge for the open Figma file. TypeScript ESM, npm, vitest, esbuild. Node >= 20, non-interactive throughout.

## Commands

| Task | Command |
| --- | --- |
| Install dependencies and build the plugin | `npm run setup` |
| Full gate: types, boundaries, plugin bundle, tests | `npm run verify` |
| Typecheck bridge and plugin | `npm run check` |
| Bundle `plugin/code.js` | `npm run build:plugin` |
| Start the bridge | `npm run start` |
| Reopen the plugin in Figma (macOS) | `npm run plugin:reload` |

CI runs `npm run verify`. Run the same command before handing back work; it must end with one quiet OK line.

## Layout

| Path | Holds | Boundary |
| --- | --- | --- |
| `bridge-server.ts` | Entrypoint: wiring and startup | May import `lib/` and `server/` |
| `server/` | Layered request and MCP slices | Higher layer imports lower, never equal or reverse |
| `lib/` | Pure helpers shared by the bridge | Never imports `server/`, `plugin/`, or the entrypoint |
| `plugin/` | Figma plugin source, `ui.html`, bundle | Never imports `lib/`, `server/`, or the entrypoint |
| `tests/` | Vitest suites mirroring `lib/` units | Never imported by production code |
| `scripts/` | Setup, reload, boundary checker | Runs from the repo root |

`server/` order, low to high: `config` (0) → `store` (1) → `queue` (2) → `pull` (3) → `queries` (4) → `http` (5) → `mcp` (6). Put shared logic in the lowest layer that needs it. `npm run check:boundaries` enforces this order, rejects cycles, and names the file, import, and fix.

## Invariants

- Never edit generated `plugin/code.js`; run `npm run build:plugin`.
- Keep `/// <reference types="@figma/plugin-typings" />` in `plugin/lib/rest-mapping.ts`.
- Write zero code comments; names and structure carry the meaning.
- Parameterize ports and storage with `BRIDGE_HOST`, `BRIDGE_PORT`, `RAFAP_STORE_DIR`.
