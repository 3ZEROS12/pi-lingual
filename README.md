# pi-lingual

A bilingual companion, a prompt rewriter, and a declarative mode engine for the Pi Coding Agent.

Pi already accepts prompts in any language. Two things still hurt: whatever you type carries its register into the code, comments, commits, and replies that follow, and the seconds before the agent answers are dead time. `pi-lingual` uses one engine to cover three jobs.

1. **Live companion** — a card above the editor shows how the sentence reads in your target language: the spoken register, the written register, and the collocations worth keeping. Your prompt reaches the agent untouched, and the card never enters the conversation, so it costs no tokens.
2. **Prompt rewriting** — the draft is rewritten into the target language before the agent sees it. Code fences, shell commands, file paths, and stack-trace lines are grafted back verbatim.
3. **Writing modes** — the same draft can be compiled into a structured spec, a Conventional Commit, a peer-level PR comment, or a short technical post, delivered to the agent or straight to the clipboard without touching your editor.

![pi-lingual companion card above the editor](assets/demo-animated-en.svg)

[![npm version](https://img.shields.io/npm/v/pi-lingual?color=blue)](https://www.npmjs.com/package/pi-lingual)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

**English** | [简体中文](./README_zh.md)

## Language pairs are not hardcoded

Three languages stay independent:

| Knob | Meaning |
| :--- | :--- |
| `sourceLang` | the language you type in; can be auto-detected from the script |
| `targetLang` | the language the agent should receive, and the register the card shows |
| `explainLang` | the language for glosses and explanations — usually your native one |

Any ISO code works. Nine get built-in chrome names (`zh`, `tw`, `ja`, `ko`, `es`, `fr`, `de`, `ru`, `en`), and an unknown code is handed to the model as-is.

```text
/lingual lang ja en    # learn English while writing Japanese
/lingual lang zh ja    # learn Japanese while writing Chinese
/lingual lang en de    # write German mail from English notes
/lang es en            # same thing through the short alias
/lingual lang list     # built-in names
```

`explainLang` follows the source language by default, so a Chinese speaker reading a `ja ⇄ en` card still gets Chinese glosses. A custom mode can pin its own pair, so one mode can rewrite `zh → ja` while another rewrites `en → de` in the same session.

## Two core modes

| Mode | What the agent receives | Above the editor |
| :--- | :--- | :--- |
| `companion` | your text, unchanged | tree card: spoken, written, vocab |
| `direct` | the draft rewritten into `targetLang` | two-line preview card |

`companion` shows the registers side by side, because the useful contrast is not translation against the original but how a real team says the same thing in a huddle versus in an RFC:

- **Spoken** — what people say in Slack, standups, and pair sessions, with phrasal verbs and casual collocations.
- **Written** — the sentence that belongs in an RFC, a pull request, or an architecture review.
- **Vocab** — the collocations worth keeping, glossed in `explainLang` as `term (gloss)`.

`direct` is for the days you only want the prompt fixed. It rewrites the draft into imperative prose in `targetLang` and hands that to the agent. When `targetLang` is `en`, the source is a non-Latin script (`zh`, `tw`, `ja`, `ko`, `ru`, `ar`), and the draft already opens with an English imperative verb, it passes through without a model call, so there is no extra latency.

## Install

```bash
pi install npm:pi-lingual
```

The first start needs no configuration: the plugin reads the OS locale, seeds the pair in memory, and writes nothing to disk. `~/.pi/agent/lingual.json` appears once you use `/lingual`, `/lang`, or another command.

## Presets

Four presets freeze a common task into a mode; apply one with `/lingual loadout <id>`.

| Preset | Output | Target |
| :--- | :--- | :--- |
| `spec` | Objective, Constraints, Edge Cases, Do Not Touch | the agent |
| `commit` | a Conventional Commit, subject within 72 characters | clipboard |
| `oss` | a peer-level issue or PR comment, without self-deprecation | clipboard |
| `yap` | a technical post under 280 characters, no emoji | clipboard |

Clipboard targets leave your editor text alone: the result is copied, ready for a browser, GitHub, or X.

## Commands and keys

```text
/lingual                # picker: 0 off, 1 companion, 2 direct, or any custom id
/lingual 2              # switch straight to direct
/lingual loadout spec   # apply a preset and activate it
/lingual model          # interactive model picker
/lingual reasoning low  # thinking effort for translation
/lingual reply on       # ask the agent to answer in your source language
/lingual mode ...       # author, edit, clone, list, remove modes
/lingual status         # mode, pair, model, effort, lock state
```

Arguments complete on Tab: mode ids, preset ids, language codes, reasoning levels.

| Key | Behavior |
| :--- | :--- |
| `alt+c` | copy the current card (or the last one) to the clipboard |
| `alt+r` | rewrite the editor draft in place; never sends |

`alt+r` skips drafts that start with `/` or `!`, discards its result if you kept typing while the model ran, and copies instead of overwriting the editor when the active mode targets the clipboard.

## Modes are data

Everything above is one declarative object in `~/.pi/agent/lingual.json`. `/lingual mode new|edit|clone|add|rm|toggle|reset` manages them; `mode edit` keeps the fields you did not touch.

```json
{
  "id": "review",
  "name": "Review",
  "description": "Rewrite a draft as a short reviewer comment.",
  "prompt": "Rewrite the draft as a short reviewer comment; name the risk first, then the suggestion.",
  "delivery": "clipboard",
  "includeGitDiff": true,
  "avoid": ["nitpick", "obviously"],
  "vocab": false
}
```

| Field | Effect |
| :--- | :--- |
| `delivery` | `hud` shows the card and sends the prompt untouched; `editor` writes the result into the editor; `clipboard` copies it |
| `prompt` | one instruction for a single-output mode |
| `slots` | or N named slots with roles `rewrite`, `translation`, `vocab`, `custom`, each emitted as its own field |
| `systemPrompt` + `rules` | bring your own compiler prompt, with `flow: "custom"` |
| `inputLang` / `outputLang` / `explainLang` | pin this mode's languages when `flow` is `"custom"`, independent of the session pair |
| `includeGitDiff` / `contextAware` | inject the current diff and the previous turn as context |
| `avoid` / `killList` | per-mode banned phrases, merged with the global list |
| `reasoning` | this mode's thinking effort |
| `vocab` | keep or drop the vocabulary slot |

Legacy configs using `flow`, `action`, `hud`, `target`, or `slots` still load. `/lingual lock` pins the active mode: switching and preset application are refused, while `status`, `mode edit`, and `unlock` keep working.

## Models and reasoning

Translation should not consume your strongest model. `fast` (the default) picks the cheapest, lightest chat model on the active session provider, honoring `--models` scoping.

```text
/lingual model                 # picker: fast, session, or any available model
/lingual model session         # follow the live chat model
/lingual model anthropic/...   # pin a provider/id
```

| Effort | Where it applies |
| :--- | :--- |
| `off` (default) | fastest path for translation and rewriting |
| `minimal` / `low` | small structure work; `spec` pins `low` |
| `medium` / `high` | heavier restructuring, at the cost of latency |

`/lingual reasoning <level>` updates the global effort and the active mode's explicit level together, so a later `/lingual loadout` cannot silently undo your choice.

## Config and limits

- Settings live in `~/.pi/agent/lingual.json`; external edits are picked up on the next input without restarting the session.
- Cold boot never writes: a fresh install keeps the detected pair in memory until you change something.
- `companion` spends no context: the agent sees your original text, and the card stays local.
- `/lingual 0` clears the badge and the card and stops issuing requests.
- Card width is measured in Unicode UAX #11 cells, so CJK text and emoji stay aligned in a narrow pane. Cards draw no closed borders, which keeps wrapping stable at any terminal width.
- The tree card is capped at 9 lines and the preview at 2; overflow is cut at semantic boundaries, so no line ends with half a parenthesis.
- `/lingual reply on` applies to rewrite and transform modes. `companion` always sends your prompt untouched, and an English source makes the hint a no-op.

## Why not just a translator

Machine translation optimizes literal correspondence; engineering writing optimizes register. `这个方案过度设计了` as `This is over-engineered` reads like an accusation in a pull request, while `The proposed approach introduces unnecessary complexity` reads like a review. `pi-lingual` shows both registers, in the language pair you actually work in, during seconds you were going to spend waiting anyway — and when the task is not language at all, the same engine compiles the draft into a spec, a commit, or a comment.

MIT © [Jason Song](https://github.com/3ZEROS12)
