import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import type {
  ExtensionContext,
  InputEvent,
  InputEventResult,
  SessionStartEvent,
} from "@earendil-works/pi-coding-agent";
import { getEffectiveMaxCols, getVisualWidth } from "../src/layout/width.js";

// Keep every disk probe inside a temp agent dir: never touch the real ~/.pi/agent.
const agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-lingual-extension-test-"));
process.env.PI_CODING_AGENT_DIR = agentDir;

after(() => {
  fs.rmSync(agentDir, { recursive: true, force: true });
  delete process.env.PI_CODING_AGENT_DIR;
});

type Handler = (...args: never[]) => unknown;

interface CompletionItem {
  value: string;
  label: string;
  description?: string;
}

interface CommandMock {
  description?: string;
  handler: (args: string | undefined, ctx: ExtensionContext) => Promise<void>;
  getArgumentCompletions?: (prefix: string) => CompletionItem[] | null;
}

interface ShortcutMock {
  description?: string;
  handler: (ctx: ExtensionContext) => Promise<void> | void;
}

interface MockPi {
  commands: Record<string, CommandMock>;
  shortcuts: Record<string, ShortcutMock>;
  events: Record<string, Handler[]>;
  getSettings?(): { defaultModel?: string; defaultProvider?: string };
  on(event: string, handler: Handler): () => void;
  registerCommand(name: string, definition: CommandMock): void;
  registerShortcut(shortcut: string, definition: ShortcutMock): void;
}

interface MockModel {
  id: string;
  provider: string;
  name: string;
  cost: { input: number; output: number };
  reasoning?: boolean;
}

interface WidgetTheme {
  fg(color: string, text: string): string;
}

interface WidgetComponent {
  render(width: number): readonly string[] | string[];
  invalidate(): void;
}

type WidgetFactory = (tui: unknown, theme: WidgetTheme) => WidgetComponent;
type WidgetContent = string[] | WidgetFactory | undefined;

interface WidgetOp {
  key: string;
  content: WidgetContent;
  opts?: { placement?: string };
  lines?: string[];
}

interface WidgetRenderAudit {
  width80: string[];
  width40: string[];
  afterInvalidate: string[];
  themed80: string[];
}

interface MockUi {
  setStatus(key: string, value: string | undefined): void;
  setWidget(key: string, content: WidgetContent, options?: { placement?: "aboveEditor" | "belowEditor" }): void;
  notify(message: string, level?: "info" | "warning" | "error"): void;
  getEditorText?(): string;
  setEditorText?(text: string): void;
  theme: { fg(color: string, text: string): string };
}

interface MockCtx {
  hasUI: boolean;
  mode: string;
  cwd: string;
  model: MockModel;
  scopedModels: Array<{ model: MockModel }>;
  modelRegistry: {
    getAvailable(): MockModel[];
    streamSimple(): { result(): Promise<{ content: Array<{ type: string; text: string }> }> };
  };
  getSettings?: () => { defaultModel?: string; defaultProvider?: string };
  getEditorText?: () => string;
  setEditorText?: (text: string) => void;
  sessionManager: { getEntries(): unknown[] };
  ui: MockUi;
}

interface TestCtx {
  ctx: ExtensionContext;
  statuses: Array<{ key: string; value: string | undefined }>;
  widgets: WidgetOp[];
  renders: WidgetRenderAudit[];
  notifications: Array<{ message: string; level?: string }>;
  editorWrites: string[];
  cardReady: Promise<string[]>;
  readonly modelCalls: number;
}

const DEFAULT_MODELS: MockModel[] = [
  { id: "mock-flagship", provider: "mock", name: "Flagship", cost: { input: 3, output: 15 }, reasoning: true },
  { id: "mock-fast", provider: "mock", name: "Fast", cost: { input: 0.1, output: 0.4 } },
  { id: "peer-large", provider: "peer", name: "Peer Large", cost: { input: 1, output: 4 } },
];

/**
 * Fresh extension module instance per test so module-level state never leaks.
 * A query suffix is the only way to re-evaluate an ESM module; a static import
 * would share one singleton registry and one mutable extension state.
 */
let instance = 0;
async function loadExtension(): Promise<(pi: unknown) => void> {
  const module = (await import(`../src/extension.js?fresh=${++instance}`)) as {
    default: (pi: unknown) => void;
  };
  return module.default;
}

function makePi(): MockPi {
  const commands: Record<string, CommandMock> = {};
  const shortcuts: Record<string, ShortcutMock> = {};
  const events: Record<string, Handler[]> = {};
  return {
    commands,
    shortcuts,
    events,
    getSettings: () => ({ defaultModel: "mock-flagship", defaultProvider: "mock" }),
    on(event, handler) {
      (events[event] ||= []).push(handler);
      return () => {};
    },
    registerCommand(name, definition) {
      commands[name] = definition;
    },
    registerShortcut(shortcut, definition) {
      shortcuts[shortcut] = definition;
    },
  };
}

function widgetTheme(styled: boolean): WidgetTheme {
  return { fg: (_color, text) => (styled ? `\x1b[35m${text}\x1b[39m` : text) };
}

interface CtxOptions {
  mode?: string;
  editorText?: string;
  models?: MockModel[];
}

function makeCtx(
  responses: string[] = [],
  watchesCard: (content: string[]) => boolean = () => false,
  options: CtxOptions = {}
): TestCtx {
  const statuses: TestCtx["statuses"] = [];
  const widgets: WidgetOp[] = [];
  const renders: WidgetRenderAudit[] = [];
  const notifications: TestCtx["notifications"] = [];
  const editorWrites: string[] = [];
  let editorText = options.editorText ?? "";
  let modelCalls = 0;

  let resolveCard!: (card: string[]) => void;
  const cardReady = new Promise<string[]>((resolve) => {
    resolveCard = resolve;
  });

  const available = options.models ?? DEFAULT_MODELS;
  const ui: MockUi = {
    setStatus(key, value) {
      statuses.push({ key, value });
    },
    setWidget(key, content, widgetOptions) {
      const op: WidgetOp = { key, content, opts: widgetOptions };
      widgets.push(op);
      if (typeof content === "function") {
        const component = content({}, widgetTheme(false));
        const width80 = [...component.render(80)];
        const width40 = [...component.render(40)];
        component.invalidate();
        const afterInvalidate = [...component.render(80)];
        const themed80 = [...content({}, widgetTheme(true)).render(80)];
        renders.push({ width80, width40, afterInvalidate, themed80 });
        op.lines = width80;
        if (key === "lingual_hud" && watchesCard(width80)) resolveCard(width80);
        return;
      }
      if (key === "lingual_hud" && Array.isArray(content) && watchesCard(content)) resolveCard(content);
    },
    notify(message, level) {
      notifications.push({ message, level });
    },
    getEditorText: () => editorText,
    setEditorText: (text) => {
      editorText = text;
      editorWrites.push(text);
    },
    theme: { fg: (_color, text) => text },
  };

  const mock: MockCtx = {
    hasUI: true,
    mode: options.mode ?? "tui",
    cwd: process.cwd(),
    model: available[0],
    scopedModels: [],
    modelRegistry: {
      getAvailable: () => available,
      streamSimple: () => {
        modelCalls++;
        const text = responses.shift() ?? "{}";
        return { result: async () => ({ content: [{ type: "text", text }] }) };
      },
    },
    getSettings: () => ({ defaultModel: "mock-flagship", defaultProvider: "mock" }),
    getEditorText: () => editorText,
    setEditorText: (text) => {
      editorText = text;
      editorWrites.push(text);
    },
    sessionManager: { getEntries: () => [] },
    ui,
  };

  // Intentional unchecked cast: the extension only touches these members of ExtensionContext.
  const ctx = mock as unknown as ExtensionContext;
  return {
    ctx,
    statuses,
    widgets,
    renders,
    notifications,
    editorWrites,
    cardReady,
    get modelCalls() {
      return modelCalls;
    },
  };
}

async function fireInput(
  pi: MockPi,
  ctx: ExtensionContext,
  text: string,
  extra: Partial<InputEvent> = {}
): Promise<InputEventResult> {
  const handler = pi.events.input?.[0];
  assert.ok(handler, "extension must register an input handler");
  // Intentional unchecked cast: rehydrates the mock registry entry to its public event signature.
  const callable = handler as (event: InputEvent, ctx: ExtensionContext) => Promise<InputEventResult>;
  return callable({ type: "input", text, source: "interactive", ...extra }, ctx);
}

async function fireLifecycle(
  pi: MockPi,
  event: string,
  payload: SessionStartEvent | Record<string, unknown>,
  ctx: ExtensionContext
): Promise<unknown> {
  const handler = pi.events[event]?.[0];
  assert.ok(handler, `extension must register a ${event} handler`);
  // Intentional unchecked cast: lifecycle payloads are typed per event in the real API.
  const callable = handler as (event: unknown, ctx: ExtensionContext) => unknown;
  return callable(payload, ctx);
}

async function runCommand(
  pi: MockPi,
  name: string,
  args: string | undefined,
  ctx: ExtensionContext
): Promise<void> {
  const command = pi.commands[name];
  assert.ok(command, `extension must register /${name}`);
  await command.handler(args, ctx);
}

function completionValues(
  complete: ((prefix: string) => CompletionItem[] | null) | undefined,
  prefix: string
): string[] {
  assert.ok(complete, "command must expose getArgumentCompletions");
  return (complete(prefix) ?? []).map((item) => item.value);
}

function lastHudCard(testCtx: TestCtx): string[] | undefined {
  for (let i = testCtx.widgets.length - 1; i >= 0; i--) {
    const widget = testCtx.widgets[i];
    if (widget.key !== "lingual_hud") continue;
    if (Array.isArray(widget.content)) return widget.content;
    return widget.lines;
  }
  return undefined;
}

function lastNotification(testCtx: TestCtx): { message: string; level?: string } {
  const item = testCtx.notifications[testCtx.notifications.length - 1];
  assert.ok(item, "expected at least one notification");
  return item;
}

test("extension: registers single unambiguous /lingual command, shortcuts, events, and completions without before_agent_start", async () => {
  const pi = makePi();
  const factory = await loadExtension();
  factory(pi);

  assert.deepEqual(Object.keys(pi.commands), ["lingual"]);
  assert.ok(pi.commands.lingual.description?.includes("/lingual"));
  assert.ok(pi.commands.lingual.description?.includes("lingual_config"));

  assert.deepEqual(Object.keys(pi.shortcuts).sort(), ["alt+c", "alt+r"]);
  for (const key of ["alt+c", "alt+r"]) {
    assert.equal(typeof pi.shortcuts[key].handler, "function");
  }

  for (const event of ["session_start", "agent_start", "session_shutdown", "input"]) {
    assert.equal(pi.events[event]?.length, 1, `expected exactly one ${event} handler`);
  }
  assert.equal(pi.events.before_agent_start, undefined, "removed before_agent_start hook must stay unregistered");

  const ctx = makeCtx([]);
  await fireLifecycle(pi, "session_start", { reason: "new" }, ctx.ctx);
  await runCommand(pi, "lingual", "mode add alpha Alpha hud Keep the answer short", ctx.ctx);

  const lingual = completionValues(pi.commands.lingual.getArgumentCompletions, "");
  for (const sub of ["mode", "loadout", "lang", "model", "reasoning", "reply"]) {
    assert.ok(lingual.includes(sub), `missing /lingual completion ${sub}: ${lingual.join(", ")}`);
  }
  const modeEdit = completionValues(pi.commands.lingual.getArgumentCompletions, "mode edit ");
  assert.ok(modeEdit.includes("mode edit alpha"), `live mode id missing: ${modeEdit.join(", ")}`);
  const reasoning = completionValues(pi.commands.lingual.getArgumentCompletions, "reasoning ");
  assert.ok(reasoning.includes("reasoning high"));
  const reply = completionValues(pi.commands.lingual.getArgumentCompletions, "reply ");
  assert.ok(reply.includes("reply toggle"));
  const model = completionValues(pi.commands.lingual.getArgumentCompletions, "model ");
  assert.ok(model.includes("model fast"));
  assert.ok(model.includes("model session"));
  const loadout = completionValues(pi.commands.lingual.getArgumentCompletions, "loadout ");
  assert.ok(loadout.includes("loadout spec"));
});

test("extension: TUI widget factories render at 80/40, invalidate, and honor live theme tokens", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pi = makePi();
  const factory = await loadExtension();
  factory(pi);
  const ctx = makeCtx(
    [
      JSON.stringify({
        spoken: "Check all current plugins.",
        written: "Inspect the active extension inventory.",
        vocab: "inspect (审查) · inventory (清单)",
      }),
    ],
    (content) => content.some((line) => line.includes("[Vocab]"))
  );

  await fireLifecycle(pi, "session_start", { reason: "new" }, ctx.ctx);
  const result = await fireInput(pi, ctx.ctx, "現在のすべてのプラグインを確認してください");
  assert.equal(result.action, "continue");

  t.mock.timers.tick(100);
  const card = await ctx.cardReady;
  assert.ok(card.length > 0);

  const audit = ctx.renders[ctx.renders.length - 1];
  assert.ok(audit, "TUI setWidget must receive a component factory");
  assert.ok(audit.width80.length > 0);
  for (const line of audit.width80) {
    assert.ok(getVisualWidth(line) <= 80, `80-col render overflow: ${JSON.stringify(line)}`);
  }
  for (const line of audit.width40) {
    assert.ok(getVisualWidth(line) <= 40, `40-col render overflow: ${JSON.stringify(line)}`);
  }
  assert.deepEqual(audit.afterInvalidate, audit.width80, "invalidate must force a deterministic re-render");
  assert.ok(
    audit.themed80.some((line) => line.includes("\x1b[35m")),
    "theme-switched render must emit theme ANSI tokens"
  );
  assert.notDeepEqual(audit.themed80, audit.width80, "theme switching must repaint the card");
  assert.deepEqual(lastHudCard(ctx), audit.width80);

  await fireLifecycle(pi, "session_shutdown", {}, ctx.ctx);
  t.mock.timers.reset();
});

test("extension: rpc contexts receive static widget lines instead of a component factory", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pi = makePi();
  const factory = await loadExtension();
  factory(pi);
  const ctx = makeCtx(
    [
      JSON.stringify({
        spoken: "Check all current plugins.",
        written: "Inspect the active extension inventory.",
        vocab: "inspect (审查) · inventory (清单)",
      }),
    ],
    (content) => content.some((line) => line.includes("[Vocab]")),
    { mode: "rpc" }
  );

  await fireLifecycle(pi, "session_start", { reason: "new" }, ctx.ctx);
  await fireInput(pi, ctx.ctx, "現在のすべてのプラグインを確認してください");
  t.mock.timers.tick(100);
  const card = await ctx.cardReady;

  assert.equal(ctx.renders.length, 0, "rpc must never receive a TUI component factory");
  const widget = ctx.widgets[ctx.widgets.length - 1];
  assert.equal(widget.key, "lingual_hud");
  assert.ok(Array.isArray(widget.content), "rpc widgets must be static string arrays");
  assert.deepEqual(widget.content, card);
  const effective = getEffectiveMaxCols();
  for (const line of card) {
    assert.ok(getVisualWidth(line) <= effective, `rpc card overflow at ${effective}: ${JSON.stringify(line)}`);
  }

  await fireLifecycle(pi, "session_shutdown", {}, ctx.ctx);
  t.mock.timers.reset();
});

test("extension: companion pass-through returns continue immediately and paints the tree asynchronously", async (t) => {
  // The dispatcher owns a real 80ms polish timer, so drive it with node:test fake timers.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pi = makePi();
  const factory = await loadExtension();
  factory(pi);
  const ctx = makeCtx(
    [
      JSON.stringify({
        spoken: "Check all current plugins.",
        spoken_meaning: "检查所有当前插件",
        written: "Inspect the active extension inventory.",
        written_meaning: "审查活动扩展清单",
        vocab: "inspect (审查) · inventory (清单)",
      }),
    ],
    (content) => content.some((line) => line.includes("[Vocab]"))
  );

  await fireLifecycle(pi, "session_start", { reason: "new" }, ctx.ctx);
  const result = await fireInput(pi, ctx.ctx, "現在のすべてのプラグインを確認してください");

  assert.equal(result.action, "continue");
  assert.equal(ctx.modelCalls, 0, "companion rendering must be deferred off the input hot path");
  assert.equal(lastHudCard(ctx)?.some((line) => line.includes("[Vocab]")), false);

  t.mock.timers.tick(100);
  const card = await ctx.cardReady;
  assert.ok(card.some((line) => line.includes("┌")), "tree must open a branch");
  assert.ok(card.some((line) => line.includes("├")), "tree must render a middle branch");
  assert.ok(card.some((line) => line.includes("└")), "tree must close the rail");
  assert.ok(card.some((line) => line.includes("Check all current plugins.")));

  await fireLifecycle(pi, "session_shutdown", {}, ctx.ctx);
  t.mock.timers.reset();
});

test("extension: direct transform rewrites text and grafts code blocks and stack traces verbatim", async () => {
  const pi = makePi();
  const factory = await loadExtension();
  factory(pi);
  const ctx = makeCtx([
    JSON.stringify({
      direct: "Rename the function to parse_config and keep behavior identical.",
      vocab: "rename (重命名)",
    }),
    JSON.stringify({
      direct: "Trace the null dereference in the loader.",
      vocab: "dereference (解引用)",
    }),
    JSON.stringify({
      spec: "Restructure the loader into an explicit state machine.",
      vocab: "state machine (状态机)",
    }),
  ]);

  await fireLifecycle(pi, "session_start", { reason: "new" }, ctx.ctx);
  await runCommand(pi, "lingual", "lang zh en", ctx.ctx);
  await runCommand(pi, "lingual", "2", ctx.ctx);
  assert.equal(pi.events.input?.length, 1);

  const codeBlock = "```python\ndef foo(x):\n    return x\n```";
  const images: NonNullable<InputEvent["images"]> = [
    { type: "image", data: "c2NyZWVuc2hvdA==", mimeType: "image/png" },
  ];
  const transformed = await fireInput(pi, ctx.ctx, `把下面的函数重命名成 parse_config：\n${codeBlock}`, {
    images,
  });
  assert.equal(transformed.action, "transform");
  if (transformed.action !== "transform") throw new Error("unreachable");
  assert.ok(
    transformed.text.startsWith("Rename the function to parse_config"),
    `rewrite must lead the prompt: ${transformed.text}`
  );
  assert.ok(transformed.text.includes(codeBlock), "fenced code block must be grafted untouched");
  assert.equal(transformed.images, images, "input images must be forwarded unchanged");

  const stack = await fireInput(
    pi,
    ctx.ctx,
    "这个报错怎么修？\nError: boom\n    at load (loader.js:1:2)"
  );
  assert.equal(stack.action, "transform");
  if (stack.action !== "transform") throw new Error("unreachable");
  assert.ok(stack.text.startsWith("Trace the null dereference"));
  assert.ok(stack.text.includes("at load (loader.js:1:2)"), "stack trace must be grafted untouched");

  await runCommand(pi, "lingual", "loadout spec", ctx.ctx);
  const spec = await fireInput(pi, ctx.ctx, "把这个加载器重构成显式状态机，保持最小改动");
  assert.equal(spec.action, "transform");
  if (spec.action !== "transform") throw new Error("unreachable");
  assert.ok(spec.text.startsWith("Restructure the loader into an explicit state machine."));
  const preview = lastHudCard(ctx);
  assert.ok((preview?.length ?? 0) <= 2, "spec loadout renders the 2-line preview card");

  await fireLifecycle(pi, "session_shutdown", {}, ctx.ctx);
});

test("extension: alt+r rewrites the editor draft in place, grafts code, and updates the HUD", async () => {
  const draft = "please refactor the loader so it keeps working\n```python\ndef foo(x):\n    return x\n```";
  const pi = makePi();
  const factory = await loadExtension();
  factory(pi);
  const ctx = makeCtx(
    [
      JSON.stringify({
        direct: "Rewrite the loader with an explicit state machine.",
        vocab: "state machine (状态机)",
      }),
      JSON.stringify({ direct: "Second rewrite.", vocab: "loader (加载器)" }),
      JSON.stringify({ direct: "Third rewrite.", vocab: "draft (草稿)" }),
    ],
    () => false,
    { editorText: draft }
  );

  await fireLifecycle(pi, "session_start", { reason: "new" }, ctx.ctx);
  await pi.shortcuts["alt+r"].handler(ctx.ctx);

  assert.equal(ctx.modelCalls, 1);
  assert.equal(ctx.editorWrites.length, 1);
  const written = ctx.editorWrites[0];
  assert.ok(written.startsWith("Rewrite the loader with an explicit state machine."), written);
  assert.ok(
    written.includes("```python\ndef foo(x):\n    return x\n```"),
    "editor rewrite must graft the fenced code block untouched"
  );
  assert.equal(lastNotification(ctx).message, "[lingual] draft rewritten (Direct)");

  const card = lastHudCard(ctx);
  assert.ok(card && card.length <= 2, "alt+r must repaint the HUD preview card");
  assert.ok(card?.some((line) => line.includes("[Spec]") || line.includes("Rewrite the loader")));
});

test("extension: alt+r falls back to direct when the active mode is off or pass-through", async () => {
  const pi = makePi();
  const factory = await loadExtension();
  factory(pi);
  const ctx = makeCtx(
    [
      JSON.stringify({ direct: "Off-mode rewrite.", vocab: "off (关闭)" }),
      JSON.stringify({ direct: "Guarded rewrite.", vocab: "guard (守卫)" }),
    ],
    () => false,
    { editorText: "please make the loader easier to follow" }
  );

  await fireLifecycle(pi, "session_start", { reason: "new" }, ctx.ctx);
  await runCommand(pi, "lingual", "0", ctx.ctx);
  await pi.shortcuts["alt+r"].handler(ctx.ctx);
  assert.equal(ctx.modelCalls, 1, "off mode must still rewrite through direct");
  assert.ok(ctx.editorWrites.at(-1)?.startsWith("Off-mode rewrite."));

  await runCommand(pi, "lingual", "reply on", ctx.ctx);
  await runCommand(pi, "lingual", "lang ja en", ctx.ctx);
  ctx.ctx.ui.setEditorText("please rename the loader helper for clarity");
  await pi.shortcuts["alt+r"].handler(ctx.ctx);
  assert.equal(ctx.modelCalls, 2);
  const guarded = ctx.editorWrites.at(-1) ?? "";
  assert.ok(guarded.startsWith("Guarded rewrite."));
  assert.ok(
    guarded.endsWith("\n\n(Please reply and explain in Japanese.)"),
    `replyInSourceLang must append the native-language guard: ${JSON.stringify(guarded)}`
  );
});

test("extension: alt+r skips an empty editor or a pure code draft without calling the model", async () => {
  const pi = makePi();
  const factory = await loadExtension();
  factory(pi);
  const ctx = makeCtx([], () => false, { editorText: "" });

  await fireLifecycle(pi, "session_start", { reason: "new" }, ctx.ctx);
  await pi.shortcuts["alt+r"].handler(ctx.ctx);
  assert.equal(ctx.modelCalls, 0);
  assert.equal(ctx.editorWrites.length, 0);
  assert.equal(lastNotification(ctx).message, "[lingual] editor is empty");

  ctx.ctx.ui.setEditorText("```\nx\n```");
  const writesBeforeCode = ctx.editorWrites.length;
  await pi.shortcuts["alt+r"].handler(ctx.ctx);
  assert.equal(ctx.modelCalls, 0, "pure code must never invoke the rewrite model");
  assert.equal(ctx.editorWrites.length, writesBeforeCode);
  assert.equal(lastNotification(ctx).message, "[lingual] nothing natural-language to rewrite");
});

test("extension: off mode, slash/shell/note input, and target-language prompts bypass with zero model calls", async () => {
  const pi = makePi();
  const factory = await loadExtension();
  factory(pi);
  const ctx = makeCtx([]);

  await fireLifecycle(pi, "session_start", { reason: "new" }, ctx.ctx);

  await runCommand(pi, "lingual", "0", ctx.ctx);
  const off = await fireInput(pi, ctx.ctx, "please refactor the loader module");
  assert.equal(off.action, "continue");
  assert.equal(ctx.modelCalls, 0);

  await runCommand(pi, "lingual", "1", ctx.ctx);
  await runCommand(pi, "lingual", "lang zh en", ctx.ctx);

  for (const text of ["/help", "!echo hello", "pin: remember this", "便签：记住这件事"]) {
    const before = Date.now();
    const result = await fireInput(pi, ctx.ctx, text);
    assert.equal(result.action, "continue", `${text} must pass through`);
    assert.ok(Date.now() - before < 500, `${text} bypass took too long`);
  }
  assert.equal(ctx.modelCalls, 0, "bypass paths must never invoke the model");

  const targetOnly = await fireInput(
    pi,
    ctx.ctx,
    "Refactor the authentication service to decouple token rotation from session lookup."
  );
  assert.equal(targetOnly.action, "continue");
  assert.equal(ctx.modelCalls, 0, "target-language input must not translate");
  assert.equal(ctx.statuses.at(-1)?.value, "[en · direct]");
  assert.equal(ctx.widgets.at(-1)?.key, "lingual_hud");
  assert.equal(ctx.widgets.at(-1)?.content, undefined, "bypass must clear the stale HUD card");

  await runCommand(pi, "lingual", "2", ctx.ctx);
  const specOk = await fireInput(pi, ctx.ctx, "Fix the flaky loader test and keep the public API unchanged.");
  assert.equal(specOk.action, "continue");
  assert.equal(ctx.modelCalls, 0, "already-imperative target-language prompt must bypass");
  assert.equal(ctx.statuses.at(-1)?.value, "[en · spec ok]");

  await fireLifecycle(pi, "session_shutdown", {}, ctx.ctx);
});

test("extension: turning off clears the HUD widget and footer status", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pi = makePi();
  const factory = await loadExtension();
  factory(pi);
  const ctx = makeCtx(
    [JSON.stringify({ spoken: "Check all current plugins.", written: "Inspect the extension inventory." })],
    (content) => content.some((line) => line.includes("[Vocab]"))
  );

  await fireLifecycle(pi, "session_start", { reason: "new" }, ctx.ctx);
  const result = await fireInput(pi, ctx.ctx, "現在のすべてのプラグインを確認してください");
  assert.equal(result.action, "continue");
  t.mock.timers.tick(100);
  await ctx.cardReady;
  assert.ok(lastHudCard(ctx), "companion input must paint a HUD card");

  await runCommand(pi, "lingual", "0", ctx.ctx);
  assert.equal(ctx.widgets.at(-1)?.key, "lingual_hud");
  assert.equal(ctx.widgets.at(-1)?.content, undefined);
  assert.equal(ctx.statuses.at(-1)?.key, "lingual");
  assert.equal(ctx.statuses.at(-1)?.value, undefined);

  await fireLifecycle(pi, "session_shutdown", {}, ctx.ctx);
  t.mock.timers.reset();
});

test("extension: two factory instances keep completely isolated state", async () => {
  const pi1 = makePi();
  const pi2 = makePi();
  const factory = await loadExtension();
  factory(pi1);
  factory(pi2);
  const ctx1 = makeCtx([]);
  const ctx2 = makeCtx([]);

  await fireLifecycle(pi1, "session_start", { reason: "new" }, ctx1.ctx);
  await fireLifecycle(pi2, "session_start", { reason: "new" }, ctx2.ctx);

  await runCommand(pi1, "lingual", "mode add alpha Alpha hud Keep the answer short", ctx1.ctx);
  await runCommand(pi1, "lingual", "mode list", ctx1.ctx);
  await runCommand(pi2, "lingual", "mode list", ctx2.ctx);
  assert.ok(lastNotification(ctx1).message.includes("alpha · Alpha"), lastNotification(ctx1).message);
  assert.ok(!lastNotification(ctx2).message.includes("alpha"), lastNotification(ctx2).message);

  await runCommand(pi1, "lingual", "3", ctx1.ctx);
  await runCommand(pi1, "lingual", "status", ctx1.ctx);
  await runCommand(pi2, "lingual", "status", ctx2.ctx);
  assert.ok(lastNotification(ctx1).message.includes("mode Alpha (alpha)"), lastNotification(ctx1).message);
  assert.ok(lastNotification(ctx2).message.includes("mode Companion (companion)"), lastNotification(ctx2).message);

  await runCommand(pi2, "lingual", "0", ctx2.ctx);
  await fireLifecycle(pi1, "agent_start", {}, ctx1.ctx);
  await fireLifecycle(pi2, "agent_start", {}, ctx2.ctx);
  assert.ok(String(ctx1.statuses.at(-1)?.value).includes("Alpha"));
  assert.equal(ctx2.statuses.at(-1)?.value, undefined, "shutting off instance 2 must not touch instance 1");

  await fireLifecycle(pi1, "session_shutdown", {}, ctx1.ctx);
  await fireLifecycle(pi2, "session_shutdown", {}, ctx2.ctx);
});

test("extension: session_shutdown cancels pending polish timers and is idempotent", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pi = makePi();
  const factory = await loadExtension();
  factory(pi);
  const ctx = makeCtx([]);

  await fireLifecycle(pi, "session_start", { reason: "new" }, ctx.ctx);
  const result = await fireInput(pi, ctx.ctx, "現在のすべてのプラグインを確認してください");
  assert.equal(result.action, "continue");
  assert.equal(ctx.modelCalls, 0, "polish timer must still be pending");

  await fireLifecycle(pi, "session_shutdown", {}, ctx.ctx);
  t.mock.timers.tick(500);
  assert.equal(ctx.modelCalls, 0, "shutdown must clear the pending timer before it fires");

  await assert.doesNotReject(async () => {
    await fireLifecycle(pi, "session_shutdown", {}, ctx.ctx);
    await fireLifecycle(pi, "session_shutdown", {}, ctx.ctx);
  });
  t.mock.timers.reset();
});

function captureModelRequests(
  testCtx: TestCtx,
  response: Record<string, string> = {}
): { prompts: string[]; reasonings: Array<string | undefined> } {
  const prompts: string[] = [];
  const reasonings: Array<string | undefined> = [];
  const registry = (testCtx.ctx as any).modelRegistry;
  registry.streamSimple = (
    _model: unknown,
    params: { systemPrompt?: string },
    opts?: { reasoning?: string }
  ) => {
    prompts.push(String(params?.systemPrompt || ""));
    reasonings.push(opts?.reasoning);
    return {
      result: async () => ({
        content: [
          {
            type: "text",
            text: JSON.stringify({
              direct: "Rewrite output.",
              spoken: "Spoken.",
              written: "Written.",
              post: "Post output.",
              commit: "fix: output",
              peer_review: "Peer output.",
              vocab: "cache (缓存)",
              ...response,
            }),
          },
        ],
      }),
    };
  };
  return { prompts, reasonings };
}

test("extension: global reasoning applies to companion and direct when the mode pins off", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pi = makePi();
  const factory = await loadExtension();
  factory(pi);
  const ctx = makeCtx([], (content) => content.some((line) => line.includes("Spoken.")));
  const capture = captureModelRequests(ctx);

  await fireLifecycle(pi, "session_start", { reason: "new" }, ctx.ctx);
  await runCommand(pi, "lingual", "model mock-flagship", ctx.ctx);
  await runCommand(pi, "lingual", "reasoning high", ctx.ctx);

  await fireInput(pi, ctx.ctx, "現在のプラグインを確認してください");
  t.mock.timers.tick(100);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(capture.reasonings[0], "high", "companion pins off, so the global effort must apply");

  await runCommand(pi, "lingual", "2", ctx.ctx);
  await fireInput(pi, ctx.ctx, "把缓存层重构一下，保持行为不变");
  assert.equal(capture.reasonings[1], "high", "direct pins off, so the global effort must apply");

  await fireLifecycle(pi, "session_shutdown", {}, ctx.ctx);
  t.mock.timers.reset();
});

test("extension: /lingual reply on appends the native guard to direct transform output", async () => {
  const pi = makePi();
  const factory = await loadExtension();
  factory(pi);
  const ctx = makeCtx([JSON.stringify({ direct: "Refactor the loader." })]);

  await fireLifecycle(pi, "session_start", { reason: "new" }, ctx.ctx);
  await runCommand(pi, "lingual", "lang zh en", ctx.ctx);
  await runCommand(pi, "lingual", "reply on", ctx.ctx);
  await runCommand(pi, "lingual", "2", ctx.ctx);

  const result = await fireInput(pi, ctx.ctx, "把这个加载器重构一下");
  assert.equal(result.action, "transform");
  if (result.action !== "transform") throw new Error("unreachable");
  assert.ok(result.text.startsWith("Refactor the loader."), result.text);
  assert.ok(
    result.text.endsWith("\n\n(Please reply and explain in Chinese (Simplified).)"),
    `state.replyInSourceLang must drive the dispatch guard: ${JSON.stringify(result.text)}`
  );
});

test("extension: alt+r refuses slash and shell drafts without model calls", async () => {
  const pi = makePi();
  const factory = await loadExtension();
  factory(pi);
  const ctx = makeCtx([], () => false, { editorText: "/help" });

  await fireLifecycle(pi, "session_start", { reason: "new" }, ctx.ctx);
  await pi.shortcuts["alt+r"].handler(ctx.ctx);
  assert.equal(ctx.modelCalls, 0, "slash commands must never reach the rewrite model");
  assert.equal(ctx.editorWrites.length, 0);
  assert.equal(lastNotification(ctx).message, "[lingual] slash and shell drafts are not rewritten");

  ctx.ctx.ui.setEditorText("!ls");
  const writesBefore = ctx.editorWrites.length;
  await pi.shortcuts["alt+r"].handler(ctx.ctx);
  assert.equal(ctx.modelCalls, 0, "shell input must never reach the rewrite model");
  assert.equal(ctx.editorWrites.length, writesBefore);
  assert.equal(lastNotification(ctx).message, "[lingual] slash and shell drafts are not rewritten");
});

test("extension: alt+r keeps the editor text when the draft changes during an async rewrite", async () => {
  const pi = makePi();
  const factory = await loadExtension();
  factory(pi);
  const ctx = makeCtx([], () => false, { editorText: "please refactor the loader" });

  await fireLifecycle(pi, "session_start", { reason: "new" }, ctx.ctx);

  let releaseResult!: (value: unknown) => void;
  const resultGate = new Promise<unknown>((resolve) => {
    releaseResult = resolve;
  });
  let notifyInvoked!: () => void;
  const invoked = new Promise<void>((resolve) => {
    notifyInvoked = resolve;
  });
  (ctx.ctx as any).modelRegistry.streamSimple = () => {
    notifyInvoked();
    return { result: () => resultGate };
  };

  const pending = Promise.resolve(pi.shortcuts["alt+r"].handler(ctx.ctx));
  await invoked;
  ctx.ctx.ui.setEditorText("edited while the rewrite was in flight");
  releaseResult({
    content: [{ type: "text", text: JSON.stringify({ direct: "Rewritten output." }) }],
  });
  await pending;

  assert.equal(ctx.editorWrites.includes("Rewritten output."), false, "a changed draft must never be overwritten");
  assert.ok(ctx.editorWrites.includes("edited while the rewrite was in flight"));
  assert.equal(lastNotification(ctx).level, "warning");
  assert.match(lastNotification(ctx).message, /draft changed while rewriting; editor kept unchanged/);
});

test("extension: alt+r copies clipboard-target rewrites without touching the editor", async () => {
  const pi = makePi();
  const factory = await loadExtension();
  factory(pi);
  const ctx = makeCtx(
    [JSON.stringify({ post: "Shipped a cache layer that cuts p99.", vocab: "p99 (延迟分位数)" })],
    () => false,
    { editorText: "write a launch note about the cache layer" }
  );

  await fireLifecycle(pi, "session_start", { reason: "new" }, ctx.ctx);
  await runCommand(pi, "lingual", "loadout yap", ctx.ctx);
  const writesBefore = ctx.editorWrites.length;
  await pi.shortcuts["alt+r"].handler(ctx.ctx);

  assert.equal(ctx.modelCalls, 1);
  assert.equal(ctx.editorWrites.length, writesBefore, "clipboard targets must never overwrite the editor");
  assert.equal(lastNotification(ctx).message, "[lingual] rewritten draft copied to clipboard (Indie Shipper)");
});

test("extension: [LAST AGENT SUMMARY] is injected for direct but not for yap, oss, or commit", async () => {
  const pi = makePi();
  const factory = await loadExtension();
  factory(pi);
  const ctx = makeCtx([]);
  const capture = captureModelRequests(ctx);

  await fireLifecycle(pi, "session_start", { reason: "new" }, ctx.ctx);
  (ctx.ctx as any).sessionManager.getEntries = () => [
    {
      type: "message",
      message: { role: "assistant", content: "Updated src/dispatcher.ts to fix the stale generation guard." },
    },
  ];

  await runCommand(pi, "lingual", "2", ctx.ctx);
  const direct = await fireInput(pi, ctx.ctx, "把加载器重构一下");
  assert.equal(direct.action, "transform");
  assert.match(capture.prompts[0], /\[LAST AGENT SUMMARY\]: Updated src\/dispatcher\.ts/);

  for (const id of ["yap", "oss", "commit"]) {
    await runCommand(pi, "lingual", `mode add ${id} ${id.toUpperCase()} transform preview agent`, ctx.ctx);
    await runCommand(pi, "lingual", id, ctx.ctx);
    const result = await fireInput(pi, ctx.ctx, "把加载器重构一下");
    assert.equal(result.action, "transform", `${id} must still dispatch`);
    const prompt = capture.prompts[capture.prompts.length - 1];
    assert.equal(prompt.includes("[LAST AGENT SUMMARY]"), false, `${id} must not receive the recent-context anchor`);
  }

  await fireLifecycle(pi, "session_shutdown", {}, ctx.ctx);
});

test("extension: switching off mid-transform aborts the request and paints no ghost card", async () => {
  const pi = makePi();
  const factory = await loadExtension();
  factory(pi);
  const ctx = makeCtx([]);

  await fireLifecycle(pi, "session_start", { reason: "new" }, ctx.ctx);
  await runCommand(pi, "lingual", "2", ctx.ctx);

  let notifyInvoked!: () => void;
  const invoked = new Promise<void>((resolve) => {
    notifyInvoked = resolve;
  });
  (ctx.ctx as any).modelRegistry.streamSimple = () => {
    notifyInvoked();
    return { result: () => new Promise(() => {}) };
  };

  const pending = fireInput(pi, ctx.ctx, "把这个问题彻底修好并保持接口不变");
  await invoked;
  await runCommand(pi, "lingual", "0", ctx.ctx);
  const offIndex = ctx.widgets.length;
  const result = await pending;

  assert.equal(result.action, "continue", "an aborted transform must pass the original prompt through");
  const ghosts = ctx.widgets
    .slice(offIndex)
    .filter((w) => w.key === "lingual_hud" && (Array.isArray(w.content) || typeof w.content === "function"));
  assert.equal(ghosts.length, 0, "off must never repaint a stale HUD card");
  assert.equal(ctx.statuses.at(-1)?.value, undefined);
});

test("extension: switching off mid-polish clears the pending timer without painting a ghost card", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pi = makePi();
  const factory = await loadExtension();
  factory(pi);
  const ctx = makeCtx([]);

  await fireLifecycle(pi, "session_start", { reason: "new" }, ctx.ctx);
  const result = await fireInput(pi, ctx.ctx, "現在のすべてのプラグインを確認してください");
  assert.equal(result.action, "continue");
  assert.equal(ctx.modelCalls, 0, "polish must still be pending");

  await runCommand(pi, "lingual", "0", ctx.ctx);
  const offIndex = ctx.widgets.length;
  t.mock.timers.tick(500);
  await new Promise<void>((resolve) => setImmediate(resolve));

  assert.equal(ctx.modelCalls, 0, "off must cancel the pending polish before it fires");
  const ghosts = ctx.widgets
    .slice(offIndex)
    .filter((w) => w.key === "lingual_hud" && (Array.isArray(w.content) || typeof w.content === "function"));
  assert.equal(ghosts.length, 0, "off must never repaint a stale HUD card");
  assert.equal(ctx.statuses.at(-1)?.value, undefined);

  await fireLifecycle(pi, "session_shutdown", {}, ctx.ctx);
  t.mock.timers.reset();
});

const EXTENSION_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SANDBOX_BOOT = path.join(EXTENSION_ROOT, "tests", "fixtures", "sandbox_boot.mjs");

interface BootPayload {
  statusAfterStart: string | null;
  errors: string[];
  configAfter: Record<string, unknown> | null;
}

function bootSandbox(home: string, reason: "startup" | "new"): BootPayload {
  const res = spawnSync(
    process.execPath,
    [
      SANDBOX_BOOT,
      "--lang=ja",
      "--variant=fresh",
      `--reason=${reason}`,
      "--cols=80",
      `--root=${EXTENSION_ROOT}`,
    ],
    {
      cwd: EXTENSION_ROOT,
      encoding: "utf8",
      timeout: 30000,
      env: {
        ...process.env,
        SANDBOX_HOME: home,
        HOME: home,
        USERPROFILE: home,
        LC_ALL: "ja_JP.UTF-8",
        LANG: "ja_JP.UTF-8",
      },
    }
  );
  const payload = (res.stdout || "").split("\n").filter((line) => line.startsWith("{")).pop();
  assert.ok(payload, `sandbox boot must produce JSON (status ${res.status}): ${(res.stderr || "").slice(-400)}`);
  return JSON.parse(payload) as BootPayload;
}

function bootWithConfig(config: Record<string, unknown>, reason: "startup" | "new"): BootPayload {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "pi-lingual-boot-"));
  try {
    const agentDir = path.join(home, ".pi", "agent");
    fs.mkdirSync(agentDir, { recursive: true });
    fs.writeFileSync(path.join(agentDir, "lingual.json"), JSON.stringify(config, null, 2), "utf8");
    return bootSandbox(home, reason);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

test("extension: session_start honors persisted startup and new-session defaults", (t) => {
  if (!fs.existsSync(path.join(EXTENSION_ROOT, "dist", "extension.js"))) {
    t.skip("dist/extension.js missing; run npm run build before this test");
    return;
  }

  const persisted = bootWithConfig(
    { sourceLang: "ja", targetLang: "en", mode: "direct", activeModeId: "direct" },
    "startup"
  );
  assert.deepEqual(persisted.errors, []);
  assert.ok(
    persisted.statusAfterStart?.includes("ja ⇄ en · Direct"),
    `startup must honor the persisted mode when defaultMode is unset: ${persisted.statusAfterStart}`
  );

  const defaulted = bootWithConfig(
    { sourceLang: "ja", targetLang: "en", mode: "companion", activeModeId: "companion", defaultMode: "direct" },
    "startup"
  );
  assert.deepEqual(defaulted.errors, []);
  assert.ok(
    defaulted.statusAfterStart?.includes("ja ⇄ en · Direct"),
    `startup must prefer defaultMode over the persisted active mode: ${defaulted.statusAfterStart}`
  );

  const freshNew = bootWithConfig(
    { sourceLang: "ja", targetLang: "en", mode: "direct", activeModeId: "direct" },
    "new"
  );
  assert.deepEqual(freshNew.errors, []);
  assert.ok(
    freshNew.statusAfterStart?.includes("ja ⇄ en · Companion"),
    `new sessions must ignore the saved active mode without defaultMode: ${freshNew.statusAfterStart}`
  );

  const newDefault = bootWithConfig(
    { sourceLang: "ja", targetLang: "en", mode: "companion", activeModeId: "companion", defaultMode: "direct" },
    "new"
  );
  assert.deepEqual(newDefault.errors, []);
  assert.ok(
    newDefault.statusAfterStart?.includes("ja ⇄ en · Direct"),
    `new sessions must honor defaultMode: ${newDefault.statusAfterStart}`
  );
});

test("extension: successful companion and transform translations append to the local archive", async (t) => {
  const archiveDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-lingual-archive-"));
  const previousDir = process.env.PI_LINGUAL_HISTORY_DIR;
  process.env.PI_LINGUAL_HISTORY_DIR = archiveDir;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const pi = makePi();
    const factory = await loadExtension();
    factory(pi);
    const ctx = makeCtx(
      [
        JSON.stringify({
          spoken: "Check all current plugins.",
          spoken_meaning: "检查所有当前插件",
          written: "Inspect the active extension inventory.",
          written_meaning: "审查活动扩展清单",
          vocab: "inspect (审查) · inventory (清单)",
        }),
        JSON.stringify({ direct: "Rename the helper to parse_config.", vocab: "rename (重命名)" }),
        JSON.stringify({ direct: "Make the archive helper asynchronous.", vocab: "asynchronous (异步的)" }),
      ],
      (content) => content.some((line) => line.includes("[Vocab]"))
    );

    await fireLifecycle(pi, "session_start", { reason: "new" }, ctx.ctx);
    await fireInput(pi, ctx.ctx, "アーカイブが正しく保存されるか確認してください");
    t.mock.timers.tick(100);
    await ctx.cardReady;

    await runCommand(pi, "lingual", "lang zh en", ctx.ctx);
    await runCommand(pi, "lingual", "2", ctx.ctx);
    const transformed = await fireInput(pi, ctx.ctx, "把这个helper重命名成 parse_config");
    assert.equal(transformed.action, "transform");

    ctx.ctx.ui.setEditorText("把归档辅助函数改成异步");
    await pi.shortcuts["alt+r"].handler(ctx.ctx);

    const files = fs.readdirSync(archiveDir).filter((name) => name.endsWith(".jsonl"));
    assert.equal(files.length, 1);
    const records = fs
      .readFileSync(path.join(archiveDir, files[0]), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.equal(records.length, 3);
    const companion = records.find((entry) => entry.mode === "companion");
    assert.ok(companion, "companion translation must be archived");
    assert.equal(companion.spoken, "Check all current plugins.");
    assert.equal(companion.written, "Inspect the active extension inventory.");
    assert.equal(companion.spokenMeaning, "检查所有当前插件");
    assert.equal(companion.writtenMeaning, "审查活动扩展清单");
    assert.equal(companion.vocab, "inspect (审查) · inventory (清单)");
    const direct = records.find((entry) => entry.mode === "direct");
    assert.ok(direct, "transform translation must be archived");
    assert.equal(direct.transformed, "Rename the helper to parse_config.");
    assert.deepEqual(direct.slots, [{ id: "direct", label: "Spec", content: "Rename the helper to parse_config." }]);
    assert.equal(direct.vocab, "rename (重命名)");
    const draft = records.find((entry) => entry.transformed === "Make the archive helper asynchronous.");
    assert.ok(draft, "alt+r rewrite must be archived");
    assert.equal(draft.mode, "direct");
  } finally {
    t.mock.timers.reset();
    if (previousDir === undefined) delete process.env.PI_LINGUAL_HISTORY_DIR;
    else process.env.PI_LINGUAL_HISTORY_DIR = previousDir;
    fs.rmSync(archiveDir, { recursive: true, force: true });
  }
});
