# pi-lingual

Pi Coding Agent 的双语助手与提示词改写插件：在编辑器上方实时显示同一句话的英文表达，提供直接改写为技术英文的模式，以及可声明的模式预设。

[![npm version](https://img.shields.io/npm/v/pi-lingual?color=blue)](https://www.npmjs.com/package/pi-lingual)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

[English](./README.md) | **简体中文**

## 它解决什么问题

Pi 可以接受任何语言的提示词，但之后生成的代码、注释、提交信息和回复往往沿用你输入的语言。`pi-lingual` 从两个方向补上这段差距。

`companion` 模式把你的提示词原样交给 agent，同时在编辑器上方渲染一张双语卡片：面向日常沟通的口语写法、面向文档和 PR 的书面写法，以及句中出现的词汇。`direct` 模式会在 agent 读到提示词之前，把它改写成干净的技术英文，代码块、命令和堆栈保持原样。

| 模式 | agent 收到的提示词 | 编辑器上方的卡片 |
| :--- | :--- | :--- |
| `companion` | 原文 | 口语、书面和词汇 |
| `direct` | 干净的技术英文 | 预览 |
| `spec` | 结构化规格 | 预览 |
| `commit` | conventional commit | 预览 |
| `oss` | 维护者语气的回复 | 树形卡片 |
| `yap` | 短小高信息量的帖子 | 树形卡片 |
| `off` | 原文 | 无 |

四个预设可以用一条命令加载：

- `spec` 把粗略想法整理成目标、约束和边界情况。
- `commit` 生成首行不超过 72 字符的 conventional commit。
- `oss` 把直白的反馈改写成同级讨论语气的 issue 或 PR 评论。
- `yap` 把一段进展压缩成 280 字符以内、不带 emoji 的帖子。

## 效果

![pi-lingual 编辑器上方的双语卡片](assets/demo-animated.svg)

## 安装与日常使用

```bash
pi install npm:pi-lingual
```

在 Pi 中：

```text
/lingual               # 模式选择：1 companion，2 direct，0 off
/lingual 2             # 直接切到 direct
/lingual loadout spec  # 应用预设模式并激活
/lingual lang ja en    # 设置语言方向（或 /lang ja en）
/lingual model         # 交互式模型选择器
/lingual reasoning off # 翻译推理强度：off、minimal、low、medium、high
```

命令菜单支持 Tab 补全。`alt+c` 复制上一张卡片到剪贴板。`alt+r` 改写当前编辑器草稿（当前模式的目标是剪贴板时则复制结果），不会直接发送，你可以先审阅再按 Enter。`/lingual last` 可以重放最近一张卡片。

`/lingual reply on` 会在改写类模式的提示词末尾附加一句简短提示，请 agent 用你的源语言回复（源语言为英文时不生效）；`companion` 始终原样发送提示词。`/lingual reply off` 关闭该提示。

`direct` 模式下，当 `targetLang` 为 `en` 且源语言是 CJK 或西里尔字母语言时，已经是祈使句的英文提示词（例如 `Fix the retry loop`）会原样通过，用目标语言写作时没有额外延迟。英文 OS 的默认方向是 `en ⇄ ja`，此时 `direct` 会把英文改写成日文。`companion` 模式不会修改提示词。

## 模型与推理强度

- 默认使用 `fast`：从当前会话的 provider 中挑选最便宜、最轻量的 chat 模型（遵循 `--models` 的限定范围），并关闭 thinking，换取低延迟。
- `/lingual model` 打开交互式选择器，也可以固定为 `<provider/id>`、`fast` 或 `session`。
- `/lingual reasoning <off|minimal|low|medium|high>` 调整翻译推理强度。默认 `off`，`spec` 预设默认 `low`。

## 自定义模式

- `/lingual mode new <描述>` 起草一份自定义模式 JSON，并打开 Pi 的编辑器供你审阅和保存。
- `/lingual mode edit [id]` 编辑已有模式，`/lingual mode clone <src> [new-id]` 复制一份，`list`、`rm`、`toggle`、`reset` 负责其余管理。

一份模式是一个小型声明式对象：

```json
{
  "id": "review",
  "name": "Review",
  "prompt": "把草稿改写成简短的评审意见。",
  "delivery": "clipboard",
  "includeGitDiff": true,
  "avoid": ["nitpick", "obviously"],
  "vocab": false
}
```

`delivery` 取 `hud`（只出卡片，提示词原样发送）、`editor`（改写结果落在编辑器里）或 `clipboard`（结果送到剪贴板）。旧的 `flow`、`action`、`hud`、`slots` 字段仍然可用。

## 配置与注意事项

- 配置位于 `~/.pi/agent/lingual.json`，上面的命令会自动写入。想把自定义模式放进 dotfiles 仓库时，再手动编辑即可。
- 代码块、命令、路径和堆栈会在翻译前识别，并在改写后原样贴回。
- `companion` 不增加对话上下文：卡片是本地浮层，不会进入 agent 看到的对话。
- `/lingual 0` 关闭状态徽标和部件，不产生任何开销。
- HUD 宽度按 Unicode UAX #11 计算，中文和 emoji 在窄分屏中也能对齐。卡片不使用闭合边框，任意终端宽度下换行都保持稳定。
- 语言方向接受任意 ISO 代码。`/lingual lang list` 会列出内置的语言名，未收录的代码会原样交给模型。

MIT © [Jason Song](https://github.com/3ZEROS12)
