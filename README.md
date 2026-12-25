# pi-lingual

A bilingual companion, prompt rewriter, and declarative mode engine for the Pi Coding Agent.

1. **Live companion** — shows spoken and written registers plus collocations in a local card above the editor. Your prompt reaches the agent untouched, and the card stays out of conversation history.
2. **Prompt rewriting** — translates or restructures your draft before dispatch while grafting code fences, shell commands, paths, and stack traces back verbatim.
3. **Writing modes** — turns a short draft into a spec, Conventional Commit, peer PR reply, or tight post, sent to the agent or copied to the clipboard.

![pi-lingual companion card above the editor](assets/demo-animated-en.svg)

[![npm version](https://img.shields.io/npm/v/pi-lingual?color=blue)](https://www.npmjs.com/package/pi-lingual)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

**English** | [简体中文](./README_zh.md)

## Install

```bash
pi install npm:pi-lingual
```

Fresh installs detect OS locale in memory with zero disk writes until you change a setting in `~/.pi/agent/lingual.json`.

## Language Pairs & Core Modes

`sourceLang` (detected or set), `targetLang` (for the agent/card), and `explainLang` (for glosses, defaulting to source) stay independent across any ISO code (`zh`, `tw`, `ja`, `ko`, `es`, `fr`, `de`, `ru`, `en`, or custom).

| Mode | What the agent receives | Above the editor |
| :--- | :--- | :--- |
| `companion` | original text, unchanged | tree card: spoken, written, vocab |
| `direct` | draft rewritten into `targetLang` | two-line preview card |

## Presets & Commands

Apply presets with `/lingual loadout <id>`:

| Preset | Output | Target |
| :--- | :--- | :--- |
| `spec` | Objective, Constraints, Edge Cases, Do Not Touch | agent |
| `commit` | Conventional Commit (`<= 72` chars subject) | clipboard |
| `oss` | peer-level issue/PR feedback without fluff | clipboard |
| `yap` | concise tech post (`< 280` chars, no emoji) | clipboard |

```text
/lingual                  # hub picker (0 off, 1 companion, 2 direct, languages, loadouts, model, settings)
/lingual lang             # 2-step language pair picker or Swap (/lingual lang ja en, swap, list)
/lingual loadout          # preset picker or /lingual loadout spec|commit|oss|yap
/lingual model            # pick fast (cheapest sibling), session, or explicit model
/lingual reasoning        # picker or off (default) | minimal | low | medium | high
/lingual reply            # picker or on | off | toggle
/lingual mode             # mode manager (switch, new, edit, clone, toggle, rm, reset)
/lingual default | status | preview | lock | unlock | copy | last | help
```

Successful translations are appended locally to `~/.pi/agent/lingual/history/YYYY-MM.jsonl` (disable with `"history": { "enabled": false }` in `lingual.json`, relocate with `"dir"`). `/lingual preview` writes the whole archive into a fresh self-contained HTML snapshot under `~/.pi/agent/lingual/preview/`, deletes the previous snapshot, and opens it in the default browser — no server, no network.

Tip: Bare commands open interactive pickers, `Tab` completes inline arguments, or simply ask the agent in chat — `lingual_config` updates settings and custom modes live.

Keys: `alt+c` copies the current/last card; `alt+r` rewrites the editor draft in place without sending (skips `/` or `!`, keeps draft if you kept typing, copies when targeting clipboard).

## Declarative Modes & Constraints

Every mode in `~/.pi/agent/lingual.json` is declarative JSON:

```json
{
  "id": "review",
  "name": "Review",
  "description": "Short reviewer comment.",
  "prompt": "Rewrite as a short reviewer comment: risk first, then suggestion.",
  "delivery": "clipboard",
  "includeGitDiff": true,
  "avoid": ["nitpick"],
  "vocab": false
}
```

- Core fields: `delivery` (`hud` | `editor` | `clipboard`), `prompt` or `slots`, `systemPrompt` + `rules` (for `flow: "custom"`), `inputLang` / `outputLang` / `explainLang`, `includeGitDiff` / `contextAware`, `avoid` / `killList`, `reasoning`, `vocab`.
- `direct` bypasses models automatically on non-Latin sources whose draft already begins with an English imperative verb.
- Card layout uses UAX #11 display widths and borderless wrapping (`<= 9` tree lines, `<= 2` preview lines).
- External edits to `lingual.json` hot-reload on the next input; `/lingual 0` clears card and badge.
- Successful companion/direct/custom-mode translations are archived locally; `/lingual preview` opens a readable static HTML archive of original text, translations, slots, vocab, and mode metadata.

## Development

```bash
npm run check   # typecheck + build + tests
```

MIT © [Jason Song](https://github.com/3ZEROS12)
