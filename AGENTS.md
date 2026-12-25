# PI-LINGUAL AGENTS FIRMWARE

## Package
- Entry: `dist/extension.js` (`src/extension.ts`); core exports: `dist/core.js` (`src/core.ts`).
- Config: `~/.pi/agent/lingual.json`, written only by commands or explicit edits.

## Product Surface
- Two core modes plus off: `companion` (pass-through prompt + async bilingual HUD), `direct` (transform prompt, keep code and stack traces untouched), `off` (no widget, no calls).
- Declarative custom modes via `CustomModeConfig` (`prompt`, `delivery`, `includeGitDiff`, `avoid`, `vocab`, `reasoning`, plus legacy `flow`, `action`, `hud`, `target`, `killList`), plus preset loadouts `spec`, `commit`, `oss`, `yap` through `/lingual loadout`.
- Command: single unambiguous `/lingual`; bare subcommands open interactive `select` hub & pickers (`lang`, `mode`, `loadout`, `model`, `reasoning`, `reply`, `default`), `addAutocompleteProvider` enables `Tab` argument completions. No tool, prompt guidelines, or skills are injected into the system prompt; the package must not ship a `skills/` directory or `pi.skills` entry, so agents discover usage by reading the package itself.
- Local archive: successful translations append to `~/.pi/agent/lingual/history/YYYY-MM.jsonl`; `/lingual preview` writes one self-contained HTML snapshot under `~/.pi/agent/lingual/preview/` (no server/network), deletes the previous snapshot, and opens it.
- Shortcuts: `alt+c`, `alt+r`.

## Runtime Invariants
- UI chrome is English. Translation may target any language code, and no text rendered when `sourceLang !== "zh"` may contain Chinese characters (`[\u4e00-\u9fa5]`).
- HUD renders through `ctx.ui.setWidget("lingual_hud", componentFactory, { placement: "aboveEditor" })` in the TUI, so theme and width changes repaint reactively; RPC sessions keep the static line-array path. Cards stay within 9 lines; width math uses Unicode UAX #11 visual cells, never closed box borders.
- Companion mode never injects tokens into the conversation: the original prompt reaches the agent unchanged and the card is local.
- Do not pass `temperature` when a `complete` callback drives a thinking model; omit sampling overrides there.
- Tests isolate all config and state I/O inside temp directories; never touch the real `~/.pi/`.

## Removed On Purpose
No release banner, word lookup, daily journal, phrasebook, repo grounding, tuner skill, or `before_agent_start` prompt surgery. Do not reintroduce them.

## Verification
- `npm run typecheck`
- `npm test`
- `npm run build`
- `node ../../.scripts/fleet.mjs docs pi-lingual`
