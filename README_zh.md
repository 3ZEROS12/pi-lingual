# pi-lingual

面向 Pi Coding Agent 的双语伴学扩展、提示词改写器，以及可声明模式引擎。

1. **实时双语伴学** —— 在编辑器上方用本地卡片展示口语版、书面版与高频搭配；原文无损直达 agent，不占对话上下文。
2. **提示词改写** —— 发送前将草稿转成精准目标语言指令，并识别代码块、Shell 命令、文件路径与堆栈后原样拼回。
3. **写作预设** —— 把零散想法整理为工程规格、Conventional Commit、PR 评论或短技术帖，投递给 agent 或直接进剪贴板。

![pi-lingual 编辑器上方的双语卡片](assets/demo-animated.svg)

[![npm version](https://img.shields.io/npm/v/pi-lingual?color=blue)](https://www.npmjs.com/package/pi-lingual)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

[English](./README.md) | **简体中文**

## 安装

```bash
pi install npm:pi-lingual
```

冷启动零写盘：首次加载按系统语言在内存初始化，修改设置后写入 `~/.pi/agent/lingual.json`。

## 语言方向与核心模式

`sourceLang`（输入语种，支持自动识别）、`targetLang`（发送与展示语种）与 `explainLang`（释义语种，默认跟源语种）互相独立，支持任意 ISO 代码（内置 `zh`、`tw`、`ja`、`ko`、`es`、`fr`、`de`、`ru`、`en`）。

| 模式 | agent 收到的内容 | 编辑器上方卡片 |
| :--- | :--- | :--- |
| `companion` | 原文不动，一字不改 | 树形卡片：口语、书面、词汇 |
| `direct` | 改写成 `targetLang` 工程指令 | 两行预览卡片 |

## 预设与常用命令

使用 `/lingual loadout <id>` 切换常用写作预设：

| 预设 | 产出内容 | 投递目标 |
| :--- | :--- | :--- |
| `spec` | 目标、约束、边界情况、禁改范围 | agent |
| `commit` | Conventional Commits（首行 `<= 72` 字符） | 剪贴板 |
| `oss` | 客观同级的 issue / PR 回复 | 剪贴板 |
| `yap` | 280 字内高密度技术短帖（无 emoji） | 剪贴板 |

```text
/lingual                  # 交互总控菜单（0 关闭，1 companion，2 direct，语言、预设、模型与设置）
/lingual lang             # 交互式源/目标语言两步选择或一键互换（/lingual lang ja en、swap）
/lingual loadout          # 交互式预设选择器（spec | commit | oss | yap）
/lingual model            # 选择 fast（默认同家最轻量模型）、session 或指定模型
/lingual reasoning        # 交互选择或 off（默认）| minimal | low | medium | high
/lingual reply            # 交互选择或 on | off | toggle
/lingual mode             # 模式管理菜单（switch | new | edit | clone | toggle | rm | reset）
/lingual default | status | preview | lock | unlock | copy | last | help
```

每次成功翻译会自动追加到本地 `~/.pi/agent/lingual/history/YYYY-MM.jsonl`（可在 `lingual.json` 中用 `"history": { "enabled": false }` 关闭，或用 `"dir"` 改目录）。`/lingual preview` 会把全部归档写入新的独立 HTML 快照到 `~/.pi/agent/lingual/preview/`，删除上一份快照并用默认浏览器打开——无需本地服务、不联网。

提示：所有子命令不带参数都会打开交互菜单；行内输入参数按 `Tab` 补全；也可以直接在对话里让 agent 帮你配置（内置 `lingual_config` 工具支持直接查看、切换设置或创建自定义模式）。

快捷键：`alt+c` 复制当前或上一张卡片；`alt+r` 原地改写编辑器草稿且不发送（跳过 `/` 或 `!`，模型思考期间若有新输入则放弃覆盖，目标为剪贴板时直接复制）。

## 自定义模式与运行边界

`~/.pi/agent/lingual.json` 里的模式均为声明式 JSON：

```json
{
  "id": "review",
  "name": "评审意见",
  "description": "简短评审评论。",
  "prompt": "把草稿改写成简短的评审评论：先指明风险，再给修改建议。",
  "delivery": "clipboard",
  "includeGitDiff": true,
  "avoid": ["nitpick"],
  "vocab": false
}
```

- 支持字段：`delivery`（`hud` | `editor` | `clipboard`）、`prompt` 或 `slots`、`systemPrompt` + `rules`（`flow: "custom"`）、独立语言字段、`includeGitDiff` / `contextAware`、`avoid` / `killList`、`reasoning`、`vocab`。
- 当源语言为非拉丁字符而草稿本身已是英文祈使句时，`direct` 自动免模型直通。
- 卡片采用 UAX #11 字符宽度计算与无闭合边框换行（树卡 `<= 9` 行、预览 `<= 2` 行）。
- 外部手动改写 `lingual.json` 下一次输入热重载；`/lingual 0` 清理徽标与卡片。
- companion / direct / 自定义模式的成功翻译会自动归档；`/lingual preview` 生成可读的静态 HTML 档案，展示原文、译文、槽位、词汇与模式信息。

## 开发

```bash
npm run check   # 类型检查 + 构建 + 测试
```

MIT © [Jason Song](https://github.com/3ZEROS12)
