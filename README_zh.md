# pi-lingual

Pi Coding Agent 的双语伴学插件、提示词改写器，以及一套可声明的模式引擎。

Pi 本来就接受任何语言的提示词。真正吃亏的是另外两件事：你敲下的语言会把它的语域带进后面生成的代码、注释、提交信息和回复里；以及 agent 开始动手前的几秒钟完全是空耗。`pi-lingual` 用一个引擎覆盖三类用途。

1. **实时双语伴学** —— 编辑器上方显示这句话在目标语言里的两种说法：口语版、书面版，以及值得记下的搭配。提示词原样交给 agent，卡片是本地浮层、不进入对话，所以不花 token。
2. **提示词改写** —— 在 agent 读到之前，把草稿改写成目标语言。代码块、shell 命令、文件路径、堆栈行会被识别出来并原样贴回。
3. **写作模式** —— 同一份草稿也可以编译成结构化规格、Conventional Commit、同级语气的 PR 评论，或一条短技术帖；产物要么发给 agent，要么直接进剪贴板，编辑器内容保持不动。

![pi-lingual 编辑器上方的双语卡片](assets/demo-animated.svg)

[![npm version](https://img.shields.io/npm/v/pi-lingual?color=blue)](https://www.npmjs.com/package/pi-lingual)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

[English](./README.md) | **简体中文**

## 语言方向不是写死的

三个语言各管一件事，互相独立：

| 参数 | 作用 |
| :--- | :--- |
| `sourceLang` | 你输入的语言，可以按字符集自动识别 |
| `targetLang` | agent 应该收到的语言，也是卡片展示的目标语言 |
| `explainLang` | 释义和讲解用的语言，通常就是你的母语 |

任何 ISO 代码都能用。其中九种有内置的界面名称（`zh`、`tw`、`ja`、`ko`、`es`、`fr`、`de`、`ru`、`en`），未收录的代码会原样交给模型。

```text
/lingual lang ja en    # 用日语写作，顺便学英语
/lingual lang zh ja    # 用中文写作，学日语
/lingual lang en de    # 用英文笔记写德语邮件
/lang es en            # 短别名，效果相同
/lingual lang list     # 查看内置语言名
```

`explainLang` 默认跟随源语言，所以中文用户看 `ja ⇄ en` 的卡片，释义仍然是中文。自定义模式可以各自固定语言对，同一个会话里一个模式做 `zh → ja`，另一个做 `en → de`，互不干扰。

## 两种核心模式

| 模式 | agent 收到的输入 | 编辑器上方 |
| :--- | :--- | :--- |
| `companion` | 你的原文，一个字符都不改 | 树形卡片：口语、书面、词汇 |
| `direct` | 改写成 `targetLang` 的提示词 | 两行预览卡片 |

`companion` 把两种语域并排放在一起：同一个意思在站会和 RFC 里分别怎么说，这份对照比译文与原句的差别更有用。

- **Spoken** —— Slack、站会、配对编程里的真实说法，带短语动词和口语搭配。
- **Written** —— RFC、PR 描述、架构评审里该用的句子。
- **Vocab** —— 值得记下的搭配，用 `explainLang` 以 `词 (释义)` 成对呈现。

`direct` 面向"我只想把话说明白"的日子：把草稿改写成目标语言的祈使句，再交给 agent。当 `targetLang` 为 `en`、源语言是中日韩俄阿这类非拉丁文字，而你的草稿本身已经以英文祈使动词开头时，它直接放行、不调模型，所以没有额外延迟。

## 安装

```bash
pi install npm:pi-lingual
```

首次启动不需要配置：插件读取系统语言，在内存里设定语言方向，不写磁盘。等你真正使用 `/lingual`、`/lang` 等命令时，才会生成 `~/.pi/agent/lingual.json`。

## 预设

四个预设把常见任务固化成一份模式配置，用 `/lingual loadout <id>` 应用。

| 预设 | 产出 | 目标 |
| :--- | :--- | :--- |
| `spec` | 目标、约束、边界情况、禁改范围四段式规格 | 发给 agent |
| `commit` | Conventional Commits，首行不超过 72 字符 | 剪贴板 |
| `oss` | 同级语气的 issue / PR 评论，去掉自责和客套 | 剪贴板 |
| `yap` | 280 字符以内的技术帖，不带 emoji | 剪贴板 |

目标是剪贴板的预设不会改动编辑器内容：结果直接复制，拿去贴到浏览器、GitHub 或 X。

## 命令与快捷键

```text
/lingual                # 选择器：0 关闭，1 companion，2 direct，其它为自定义模式
/lingual 2              # 直接切到 direct
/lingual loadout spec   # 应用预设并激活
/lingual model          # 交互式模型选择器
/lingual reasoning low  # 翻译的思考强度
/lingual reply on       # 要求 agent 用你的源语言回复
/lingual mode ...       # 新建、编辑、复制、列出、删除模式
/lingual status         # 当前模式、语言方向、模型、强度、锁定状态
```

命令参数支持 Tab 补全：模式 id、预设 id、语言代码、推理等级都能补。

| 按键 | 行为 |
| :--- | :--- |
| `alt+c` | 复制当前卡片（没有则复制上一张）到剪贴板 |
| `alt+r` | 原地改写编辑器草稿，不发送 |

`alt+r` 有三个边界：`/` 或 `!` 开头的草稿会被跳过；模型运行的几秒里你继续打字，改写结果会被放弃而不会覆盖你的输入；当前模式目标是剪贴板时，它只复制，不动编辑器原文。

## 模式即数据

上面所有行为都是 `~/.pi/agent/lingual.json` 里的一个声明式对象。用 `/lingual mode new|edit|clone|add|rm|toggle|reset` 管理，`mode edit` 会保留你没有改动的字段。

```json
{
  "id": "review",
  "name": "评审意见",
  "description": "把草稿改写成简短的评审评论。",
  "prompt": "把草稿改写成简短的评审评论，先指出风险再给建议。",
  "delivery": "clipboard",
  "includeGitDiff": true,
  "avoid": ["nitpick", "obviously"],
  "vocab": false
}
```

| 字段 | 作用 |
| :--- | :--- |
| `delivery` | `hud` 只出卡片、提示词原样发送；`editor` 结果落回编辑器；`clipboard` 复制结果 |
| `prompt` | 单输出模式的一条指令 |
| `slots` | 或者写 N 个命名槽，角色为 `rewrite`、`translation`、`vocab`、`custom`，各自独立成字段 |
| `systemPrompt` + `rules` | 配合 `flow: "custom"`，换成你自己的编译提示词 |
| `inputLang` / `outputLang` / `explainLang` | 当 `flow` 为 `"custom"` 时固定这个模式的语言，与当前会话方向无关 |
| `includeGitDiff` / `contextAware` | 把当前 diff 和上一轮对话注入上下文 |
| `avoid` / `killList` | 这个模式的禁词，与全局禁词合并 |
| `reasoning` | 这个模式的思考强度 |
| `vocab` | 保留或去掉词汇槽 |

旧配置里的 `flow`、`action`、`hud`、`target`、`slots` 仍然能读入。`/lingual lock` 锁定当前模式后，切换模式和加载预设都会被拦下，但 `status`、`mode edit`、`unlock` 仍然可用。

## 模型与推理强度

翻译不该占用你最强的模型。默认策略 `fast` 从当前会话的 provider 里挑最便宜、最轻量的 chat 模型，并遵循 `--models` 的限定范围。

```text
/lingual model                 # 选择器：fast、session、或任意可用模型
/lingual model session         # 跟随当前会话模型
/lingual model anthropic/...   # 固定某个 provider/id
```

| 强度 | 适用场景 |
| :--- | :--- |
| `off`（默认） | 翻译与改写的最快路径 |
| `minimal` / `low` | 轻量结构归纳；`spec` 预设固定 `low` |
| `medium` / `high` | 需要重构语句时使用，代价是延迟 |

`/lingual reasoning <level>` 会同时更新全局强度和当前模式的显式强度，所以之后执行 `/lingual loadout` 不会悄悄把你的选择冲掉。

## 配置与边界

- 配置在 `~/.pi/agent/lingual.json`；外部改动会在下一次输入时热加载，不需要重启会话。
- 冷启动零写入：全新安装只在内存里保留检测到的语言方向，直到你主动改动才会落盘。
- `companion` 不产生上下文开销：agent 只看得到你的原文，卡片留在本地。
- `/lingual 0` 关掉徽标和卡片，之后不再发起任何请求。
- 卡片宽度按 Unicode UAX #11 计算，中日韩字符与 emoji 在窄分屏里也能对齐；卡片不画闭合边框，任意宽度下换行都稳定。
- 树形卡片最多 9 行、预览卡片最多 2 行，超出部分在语义边界处截断，不会留下半个括号。
- `/lingual reply on` 只对改写类模式生效；`companion` 始终原样发送，源语言是英文时该提示不起作用。

## 和"翻译插件"的区别

机器翻译优化的是字面对应，工程写作优化的是语域。`这个方案过度设计了` 写成 `This is over-engineered`，在 PR 里像是在指责；写成 `The proposed approach introduces unnecessary complexity`，才是评审语气。`pi-lingual` 把这两种语域放在你真正使用的语言对里对照展示，用的还是你本来就要等待的那几秒。而当任务跟语言无关时，同一个引擎会把草稿压成规格、提交信息或评论。

MIT © [Jason Song](https://github.com/3ZEROS12)
