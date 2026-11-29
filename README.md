# pi-lingual

Bilingual companion and prompt rewriter for the Pi Coding Agent: a live card showing how your prompt reads in English, a direct technical rewrite mode, and declarative mode presets.

[![npm version](https://img.shields.io/npm/v/pi-lingual?color=blue)](https://www.npmjs.com/package/pi-lingual)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

**English** | [简体中文](./README_zh.md)

## What it does

Pi accepts prompts in any language, but the code, comments, commits, and replies that follow tend to inherit whatever you typed. `pi-lingual` closes that gap in two ways.

`companion` sends your prompt to the agent untouched and renders a bilingual card above the editor while the reply streams: a spoken register for chat and standups, a written register for specs and PRs, and the matched vocabulary. `direct` rewrites the prompt into clean technical English before the agent sees it, with code blocks, shell commands, and stack traces preserved exactly.

| Mode | Prompt the agent receives | Card above the editor |
| :--- | :--- | :--- |
| `companion` | the original text | spoken, written, and vocabulary |
| `direct` | clean technical English | preview |
| `spec` | a structured specification | preview |
| `commit` | a conventional commit | preview |
| `oss` | a maintainer-style reply | tree |
| `yap` | a short high-density post | tree |
| `off` | the original text | none |

The four presets load with one command:

- `spec` turns a brain dump into Objective, Constraints, and Edge cases.
- `commit` produces a conventional commit with a 72-character subject.
- `oss` rewrites blunt feedback into a peer-level issue or PR comment.
- `yap` compresses a milestone into a post under 280 characters, without emoji.

## Visual

![pi-lingual companion card above the editor](assets/demo-animated-en.svg)

## Install & daily usage

```bash
pi install npm:pi-lingual
```

Inside Pi:

```text
/lingual               # mode picker: 1 companion, 2 direct, 0 off
/lingual 2             # switch straight to direct
/lingual loadout spec  # apply a preset mode and activate it
/lingual lang ja en    # set the language pair (or /lang ja en)
/lingual model         # interactive model picker
```

Slash commands complete on Tab. `alt+c` copies the last card to the clipboard. `alt+r` rewrites the current editor draft — or copies it when the active mode targets the clipboard — and never sends, so you can review the text and press Enter yourself. `/lingual last` replays the most recent card.

`/lingual reply on` adds a short hint asking the agent to reply in your source language (a no-op when the source is English); it applies to rewrite and transform modes, while `companion` always sends your prompt unmodified. `/lingual reply off` removes it.

In `direct` mode, when `targetLang` is `en` and you write in a CJK or Cyrillic source language, a prompt that is already imperative English, such as `Fix the retry loop`, passes through untouched, so there is no extra latency once you write in the target language. An English OS defaults to the pair `en ⇄ ja`, so `direct` rewrites into Japanese there instead. In `companion` mode the prompt is never modified at all.

## Models & reasoning

- By default (`fast`), translation picks the cheapest, lightest chat model from your active session provider, honoring `--models` scoping, and runs with thinking turned `off` for low latency.
- `/lingual model` opens an interactive picker. It also accepts a pinned `<provider/id>`, `fast`, or `session`.
- `/lingual reasoning <off|minimal|low|medium|high>` sets translation reasoning. The default is `off`; the `spec` preset defaults to `low`.

## Custom modes

- `/lingual mode new <description>` drafts a custom mode JSON and opens Pi's editor so you can review and save it.
- `/lingual mode edit [id]` edits an existing mode, `/lingual mode clone <src> [new-id]` copies one, and `list`, `rm`, `toggle`, `reset` cover the rest.

A mode is a small declarative object:

```json
{
  "id": "review",
  "name": "Review",
  "prompt": "Rewrite the draft as a terse reviewer comment.",
  "delivery": "clipboard",
  "includeGitDiff": true,
  "avoid": ["nitpick", "obviously"],
  "vocab": false
}
```

`delivery` is `hud` (card only, prompt untouched), `editor` (rewrite lands in the editor), or `clipboard` (result goes to the clipboard). Legacy `flow`, `action`, `hud`, and `slots` fields still load.

## Config & caveats

- Settings live in `~/.pi/agent/lingual.json`. The commands above write it for you; hand-editing matters only when you want custom modes in a dotfiles repo.
- Code blocks, shell commands, paths, and stack traces are detected before translation and grafted back unchanged.
- `companion` adds zero context tokens: the card is a local overlay and never enters the conversation the agent sees.
- `/lingual 0` clears the status badge and the widget and costs nothing.
- HUD width is measured in Unicode UAX #11 cells, so CJK and emoji stay aligned in narrow panes. Cards never draw closed box borders, which keeps wrapping stable at any terminal width.
- Language pairs accept any ISO code. `/lingual lang list` prints the built-in names, and an unknown code is passed through to the model as-is.

MIT © [Jason Song](https://github.com/3ZEROS12)
