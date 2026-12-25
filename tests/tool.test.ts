import { test } from "node:test";
import assert from "node:assert/strict";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { createHudManager } from "../src/hud.js";
import { LingualSessionController } from "../src/fsm.js";
import { getDefaultFactoryModes } from "../src/modes.js";
import { registerLingualConfigTool } from "../src/tool.js";
import type { ExtensionState } from "../src/types.js";

interface RegisteredToolMock {
  name: string;
  label: string;
  description: string;
  promptSnippet?: string;
  promptGuidelines?: string[];
  parameters: Record<string, unknown>;
  renderCall?: (args: Record<string, unknown>, theme: { fg(c: string, t: string): string; bold(t: string): string }) => { render(w: number): string[] };
  renderResult?: (result: { content: Array<{ type: string; text?: string }>; isError?: boolean }, opts: unknown, theme: { fg(c: string, t: string): string }) => { render(w: number): string[] };
  execute(
    id: string,
    params: Record<string, unknown>,
    signal: AbortSignal | undefined,
    onUpdate: unknown,
    ctx: ExtensionContext
  ): Promise<{ content: Array<{ type: string; text: string }>; details: Record<string, unknown>; isError?: boolean }>;
}

function makeToolHarness() {
  const state: ExtensionState = {
    mode: "companion",
    activeModeId: "companion",
    modeLocked: false,
    sourceLang: "en",
    targetLang: "ja",
    explainLang: "en",
    selectedModel: "fast",
    reasoning: "off",
    replyInSourceLang: false,
    modes: getDefaultFactoryModes("en", "en"),
    configured: false,
  };
  const session = new LingualSessionController();
  const hud = createHudManager(state, session);
  const statuses: Array<{ key: string; value: string | undefined }> = [];
  const widgets: Array<{ key: string; content: unknown }> = [];
  const tools: Record<string, RegisteredToolMock> = {};
  let timersCleared = 0;

  const pi = {
    registerTool(def: RegisteredToolMock) {
      tools[def.name] = def;
    },
  } as unknown as ExtensionAPI;

  registerLingualConfigTool(pi, {
    state,
    session,
    hud,
    clearPendingTimers: () => {
      timersCleared++;
    },
  });

  const ctx = {
    hasUI: true,
    cwd: process.cwd(),
    model: { id: "mock-flagship", provider: "mock", name: "Flagship", cost: { input: 3, output: 15 } },
    scopedModels: [],
    modelRegistry: {
      getAvailable: () => [
        { id: "mock-flagship", provider: "mock", name: "Flagship", cost: { input: 3, output: 15 } },
        { id: "mock-fast", provider: "mock", name: "Fast", cost: { input: 0.1, output: 0.4 } },
      ],
    },
    ui: {
      setStatus(key: string, value: string | undefined) {
        statuses.push({ key, value });
      },
      setWidget(key: string, content: unknown) {
        widgets.push({ key, content });
      },
      notify() {},
      theme: { fg: (_c: string, t: string) => t },
    },
  } as unknown as ExtensionContext;

  return { tool: tools.lingual_config, state, statuses, widgets, ctx, getTimersCleared: () => timersCleared };
}

test("lingual_config tool exposes status, updates settings/languages/locks, and syncs live HUD", async () => {
  const { tool, state, statuses, widgets, ctx, getTimersCleared } = makeToolHarness();
  assert.ok(tool, "extension must register lingual_config tool");
  assert.equal(tool.promptSnippet, undefined);
  assert.equal(tool.promptGuidelines, undefined);

  const initial = await tool.execute("t1", { action: "list_options" }, undefined, undefined, ctx);
  assert.ok(initial.content[0].text.includes("preset loadouts:"));
  assert.equal(initial.details.mode, "companion");

  const updated = await tool.execute(
    "t2",
    {
      action: "set",
      sourceLang: "Chinese",
      targetLang: "English",
      mode: "direct",
      defaultMode: "direct",
      selectedModel: "fast",
      reasoning: "low",
      replyInSourceLang: true,
    },
    undefined,
    undefined,
    ctx
  );
  assert.equal(updated.isError, undefined);
  assert.equal(state.sourceLang, "zh");
  assert.equal(state.targetLang, "en");
  assert.equal(state.explainLang, "zh");
  assert.equal(state.mode, "direct");
  assert.equal(state.reasoning, "low");
  assert.equal(state.replyInSourceLang, true);
  assert.ok(String(statuses.at(-1)?.value).includes("zh ⇄ en · Direct"));

  await tool.execute("t3", { action: "set", swapLangs: true }, undefined, undefined, ctx);
  assert.equal(state.sourceLang, "en");
  assert.equal(state.targetLang, "zh");

  await tool.execute("t4", { action: "set", modeLocked: true }, undefined, undefined, ctx);
  const blocked = await tool.execute("t5", { action: "set", mode: "companion" }, undefined, undefined, ctx);
  assert.equal(blocked.isError, true);
  assert.match(blocked.content[0].text, /locked/);

  const unlocked = await tool.execute(
    "t6",
    { action: "set", modeLocked: false, mode: "off" },
    undefined,
    undefined,
    ctx
  );
  assert.equal(unlocked.isError, undefined);
  assert.equal(state.mode, "off");
  assert.equal(getTimersCleared(), 1);
  assert.equal(widgets.at(-1)?.content, undefined);
  assert.equal(statuses.at(-1)?.value, undefined);

  const theme = { fg: (_c: string, t: string) => t, bold: (t: string) => t };
  const callLine = tool.renderCall?.({ action: "set", sourceLang: "zh", targetLang: "en" }, theme).render(60)[0] || "";
  assert.ok(callLine.includes("lingual_config"));
  const okLine = tool.renderResult?.(updated, {}, theme).render(60)[0] || "";
  assert.ok(okLine.startsWith("✔ "));
});

test("lingual_config tool manages loadouts and custom declarative modes", async () => {
  const { tool, state, ctx } = makeToolHarness();

  const applied = await tool.execute("l1", { action: "loadout", loadoutId: "spec" }, undefined, undefined, ctx);
  assert.equal(applied.isError, undefined);
  assert.equal(state.mode, "spec");

  const saved = await tool.execute(
    "u1",
    {
      action: "upsert_mode",
      modeConfig: {
        id: "pr-note",
        name: "PR Note",
        description: "Crisp English review comment",
        prompt: "Rewrite rough feedback into concise English PR comments.",
        delivery: "clipboard",
        includeGitDiff: true,
        avoid: ["nitpick", "delve"],
        vocab: false,
      },
    },
    undefined,
    undefined,
    ctx
  );
  assert.equal(saved.isError, undefined);
  assert.equal(state.mode, "pr-note");
  const mode = state.modes.find((m) => m.id === "pr-note");
  assert.ok(mode);
  assert.equal(mode.delivery, "clipboard");
  assert.equal(mode.target, "clipboard");

  await tool.execute("tg1", { action: "toggle_mode", modeId: "pr-note" }, undefined, undefined, ctx);
  assert.equal(state.modes.find((m) => m.id === "pr-note")?.enabled, false);
  assert.notEqual(state.mode, "pr-note");

  await tool.execute("rm1", { action: "remove_mode", modeId: "pr-note" }, undefined, undefined, ctx);
  assert.equal(state.modes.some((m) => m.id === "pr-note"), false);

  await tool.execute("rs1", { action: "reset_modes" }, undefined, undefined, ctx);
  assert.deepEqual(
    state.modes.map((m) => m.id),
    ["companion", "direct"]
  );

  const badMode = await tool.execute("err1", { action: "set", mode: "does-not-exist" }, undefined, undefined, ctx);
  assert.equal(badMode.isError, true);
  assert.match(badMode.content[0].text, /unknown mode/i);
});
