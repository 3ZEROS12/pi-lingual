import { test } from "node:test";
import assert from "node:assert/strict";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  createCommandHandlers,
  createLingualArgumentCompleter,
  type CommandHandlers,
} from "../src/commands.js";
import { createLingualAutocompleteProvider } from "../src/completions.js";
import { createHudManager, type HudManager } from "../src/hud.js";
import { LingualSessionController } from "../src/fsm.js";
import { getDefaultFactoryModes } from "../src/modes.js";
import type { ExtensionState, LingualResult } from "../src/types.js";

interface Notification {
  msg: string;
  level: string;
}

interface StatusOp {
  key: string;
  value: string | undefined;
}

interface WidgetOp {
  key: string;
  content: string[] | undefined;
  opts: { placement?: "aboveEditor" | "belowEditor" } | undefined;
}

interface EditorCall {
  title: string;
  prefill: string | undefined;
}

interface InputCall {
  title: string;
  placeholder: string | undefined;
}

interface ModelEntry {
  id: string;
  provider: string;
  name: string;
  cost: { input: number; output: number };
  reasoning?: boolean;
}

interface MockUi {
  notify(msg: string, level?: "info" | "warning" | "error"): void;
  setStatus(key: string, value: string | undefined): void;
  setWidget(key: string, content: string[] | undefined, options?: { placement?: "aboveEditor" | "belowEditor" }): void;
  select?(title: string, options: string[]): Promise<string | undefined>;
  editor?(title: string, prefill?: string): Promise<string | undefined>;
  input?(title: string, placeholder?: string): Promise<string | undefined>;
  theme: { fg(color: string, text: string): string };
}

interface MockCtx {
  hasUI: boolean;
  mode: string;
  cwd: string;
  ui: MockUi;
  model: ModelEntry;
  scopedModels: Array<{ model: ModelEntry }>;
  modelRegistry: {
    getAvailable(): ModelEntry[];
    streamSimple(): { result(): Promise<{ content: Array<{ type: string; text: string }> }> };
  };
  getSettings?: () => { defaultModel?: string; defaultProvider?: string };
  sessionManager: { getEntries(): unknown[] };
}

interface Harness {
  ctx: ExtensionContext;
  state: ExtensionState;
  session: LingualSessionController;
  hud: HudManager;
  handlers: CommandHandlers;
  notifications: Notification[];
  statuses: StatusOp[];
  widgets: WidgetOp[];
  selected: string[];
  editorCalls: EditorCall[];
  inputCalls: InputCall[];
  readonly modelCalls: number;
}

const DEFAULT_MODELS: ModelEntry[] = [
  { id: "mock-flagship", provider: "mock", name: "Flagship", cost: { input: 3, output: 15 }, reasoning: true },
  { id: "mock-fast", provider: "mock", name: "Fast", cost: { input: 0.1, output: 0.4 } },
  { id: "peer-large", provider: "peer", name: "Peer Large", cost: { input: 1, output: 4 } },
];

function makeState(overrides: Partial<ExtensionState> = {}): ExtensionState {
  return {
    mode: "companion",
    activeModeId: "companion",
    modeLocked: false,
    sourceLang: "en",
    targetLang: "ja",
    explainLang: "en",
    selectedModel: "fast",
    reasoning: "low",
    replyInSourceLang: false,
    modes: getDefaultFactoryModes("en", "en"),
    configured: true,
    ...overrides,
  };
}

interface HarnessOptions {
  select?: (title: string, options: string[]) => Promise<string | undefined>;
  editor?: (title: string, prefill: string | undefined) => Promise<string | undefined> | string | undefined;
  input?: (title: string, placeholder: string | undefined) => Promise<string | undefined> | string | undefined;
  responses?: string[];
  models?: ModelEntry[];
  hasUI?: boolean;
  state?: Partial<ExtensionState>;
  getSettings?: () => { defaultModel?: string; defaultProvider?: string };
}

function createHarness(options: HarnessOptions = {}): Harness {
  const state = makeState(options.state);
  const session = new LingualSessionController();
  const hud = createHudManager(state, session);
  const getSettings = options.getSettings ?? (() => ({ defaultModel: "mock-flagship", defaultProvider: "mock" }));
  const handlers = createCommandHandlers({ state, session, hud, getSettings });

  const notifications: Notification[] = [];
  const statuses: StatusOp[] = [];
  const widgets: WidgetOp[] = [];
  const selected: string[] = [];
  const editorCalls: EditorCall[] = [];
  const inputCalls: InputCall[] = [];
  const responses = [...(options.responses ?? [])];
  const models = options.models ?? DEFAULT_MODELS;
  let modelCalls = 0;

  const ui: MockUi = {
    notify(msg, level = "info") {
      notifications.push({ msg, level });
    },
    setStatus(key, value) {
      statuses.push({ key, value });
    },
    setWidget(key, content, opts) {
      widgets.push({ key, content, opts });
    },
    theme: { fg: (_color, text) => text },
  };
  if (options.select) {
    ui.select = async (title, labels) => {
      selected.push(...labels);
      return options.select!(title, labels);
    };
  }
  if (options.editor) {
    ui.editor = async (title, prefill) => {
      editorCalls.push({ title, prefill });
      return options.editor!(title, prefill);
    };
  }
  if (options.input) {
    ui.input = async (title, placeholder) => {
      inputCalls.push({ title, placeholder });
      return options.input!(title, placeholder);
    };
  }

  const mock: MockCtx = {
    hasUI: options.hasUI ?? true,
    mode: "rpc",
    cwd: process.cwd(),
    ui,
    model: models[0],
    scopedModels: [],
    modelRegistry: {
      getAvailable: () => models,
      streamSimple: () => {
        modelCalls++;
        const text = responses.shift() ?? "{}";
        return { result: async () => ({ content: [{ type: "text", text }] }) };
      },
    },
    getSettings,
    sessionManager: { getEntries: () => [] },
  };
  // Intentional unchecked cast: the handlers only touch these members of ExtensionContext.
  const ctx = mock as unknown as ExtensionContext;

  return {
    ctx,
    state,
    session,
    hud,
    handlers,
    notifications,
    statuses,
    widgets,
    selected,
    editorCalls,
    inputCalls,
    get modelCalls() {
      return modelCalls;
    },
  };
}

function lastNotification(harness: Harness): Notification {
  const item = harness.notifications[harness.notifications.length - 1];
  assert.ok(item, "expected at least one notification");
  return item;
}

function completionValues(
  complete: (prefix: string) => Array<{ value: string; label: string }> | null,
  prefix: string
): string[] {
  return (complete(prefix) ?? []).map((item) => item.value);
}

test("commands: /lingual 1|companion, 2|direct, 0|off switch modes and footer status", async () => {
  const h = createHarness();
  const { handlers, state, ctx } = h;

  await handlers.masterCommandHandler("1", ctx);
  assert.equal(state.mode, "companion");
  assert.equal(state.activeModeId, "companion");
  assert.ok(String(h.statuses.at(-1)?.value).includes("en ⇄ ja · Companion"));

  await handlers.masterCommandHandler("direct", ctx);
  assert.equal(state.mode, "direct");
  assert.ok(String(h.statuses.at(-1)?.value).includes("en ⇄ ja · Direct"));

  await handlers.masterCommandHandler("2", ctx);
  assert.equal(state.mode, "direct");
  h.notifications.length = 0;
  await handlers.masterCommandHandler("off", ctx);
  assert.equal(state.mode, "off");
  assert.equal(state.activeModeId, "off");
  assert.equal(h.statuses.at(-1)?.value, undefined, "off must clear the footer status");
  assert.equal(h.widgets.at(-1)?.key, "lingual_hud");
  assert.equal(h.widgets.at(-1)?.content, undefined, "off must clear the HUD widget");

  await handlers.masterCommandHandler("0", ctx);
  assert.equal(state.mode, "off");
});

test("commands: numeric index and custom mode id resolve against the enabled mode list", async () => {
  const h = createHarness();
  const { handlers, state, ctx } = h;

  await handlers.masterCommandHandler("mode add review Review transform tree", ctx);
  await handlers.masterCommandHandler("3", ctx);
  assert.equal(state.mode, "review");

  await handlers.masterCommandHandler("REVIEW", ctx);
  assert.equal(state.mode, "review");

  await handlers.masterCommandHandler("2", ctx);
  assert.equal(state.mode, "direct");

  await handlers.masterCommandHandler("mode toggle review", ctx);
  await handlers.masterCommandHandler("3", ctx);
  assert.equal(state.mode, "direct", "disabled modes must drop out of index resolution");
});

test("commands: mode picker hub uses ctx.ui.select for modes and quick settings", async () => {
  const picked: Array<{ title: string; labels: string[] }> = [];
  const h = createHarness({
    select: async (title, labels) => {
      picked.push({ title, labels });
      if (labels.some((l) => l.startsWith("2."))) return labels.find((label) => label.startsWith("2."));
      return undefined;
    },
  });
  const { handlers, state, ctx } = h;

  await handlers.masterCommandHandler("", ctx);
  assert.equal(picked.length, 1);
  assert.ok(picked[0].title.startsWith("Lingual (en ⇄ ja · companion)"), picked[0].title);
  assert.deepEqual(picked[0].labels.slice(0, 3), ["0. Off", "1. Companion ●", "2. Direct"]);
  assert.ok(picked[0].labels.some((l) => l.includes("Language pair")));
  assert.ok(picked[0].labels.some((l) => l.includes("Settings & help")));
  assert.equal(state.mode, "direct");

  const hubNav = createHarness({
    select: async (_title, labels) => {
      if (labels.some((l) => l.startsWith("⚙ Language pair"))) return labels.find((l) => l.startsWith("⚙ Language pair"));
      if (labels.some((l) => l.startsWith("⇄ Swap"))) return labels.find((l) => l.startsWith("⇄ Swap"));
      return undefined;
    },
  });
  await hubNav.handlers.masterCommandHandler("", hubNav.ctx);
  assert.equal(hubNav.state.sourceLang, "ja");
  assert.equal(hubNav.state.targetLang, "en");

  const cancelled = createHarness({ select: async () => undefined });
  await cancelled.handlers.masterCommandHandler(undefined, cancelled.ctx);
  assert.equal(cancelled.state.mode, "companion", "cancelling the picker keeps the current mode");
});

test("commands: mode picker falls back to a notification list without select UI", async () => {
  const h = createHarness({ hasUI: false });
  const { handlers, state, ctx } = h;

  await handlers.masterCommandHandler("", ctx);
  const { msg } = lastNotification(h);
  assert.ok(msg.includes("[lingual · en ⇄ ja]"), msg);
  assert.ok(msg.includes("[0] Off"));
  assert.ok(msg.includes("▸ [1] Companion"));
  assert.equal(state.mode, "companion");
});

test("commands: /lingual mode list|add|rm|toggle|reset", async () => {
  const h = createHarness();
  const { handlers, state, ctx } = h;

  await handlers.masterCommandHandler("mode list", ctx);
  assert.ok(lastNotification(h).msg.includes("modes:"));
  assert.ok(lastNotification(h).msg.includes("companion · Companion · translate/pass-through/tree/agent · on"));

  await handlers.masterCommandHandler("mode add review Review transform preview", ctx);
  assert.equal(lastNotification(h).msg, "[lingual] mode added: review (Review)");
  const review = state.modes.find((mode) => mode.id === "review");
  assert.ok(review);
  assert.equal(review.flow, "translate");
  assert.equal(review.action, "transform");
  assert.equal(review.hud, "preview");

  await handlers.masterCommandHandler("mode add polish Polish editor Translate rough notes into release prose", ctx);
  assert.equal(lastNotification(h).msg, "[lingual] mode added: polish (Polish)");
  const polish = state.modes.find((mode) => mode.id === "polish");
  assert.ok(polish);
  assert.equal(polish.delivery, "editor");
  assert.equal(polish.prompt, "Translate rough notes into release prose");
  assert.equal(polish.flow, "rewrite");
  assert.equal(polish.action, "transform");
  assert.equal(polish.hud, "preview");
  assert.equal(polish.target, "agent");

  await handlers.masterCommandHandler("review", ctx);
  await handlers.masterCommandHandler("mode toggle review", ctx);
  assert.equal(state.modes.find((mode) => mode.id === "review")?.enabled, false);
  assert.equal(lastNotification(h).msg, "[lingual] mode toggled: review");

  await handlers.masterCommandHandler("mode rm review", ctx);
  assert.equal(state.modes.some((mode) => mode.id === "review"), false);
  assert.equal(state.mode, "companion", "removing the active mode must fall back");
  assert.equal(lastNotification(h).msg, "[lingual] mode removed: review");

  await handlers.masterCommandHandler("mode reset", ctx);
  assert.deepEqual(
    state.modes.map((mode) => mode.id),
    ["companion", "direct"]
  );
  assert.equal(lastNotification(h).msg, "[lingual] modes reset to factory defaults");

  await handlers.masterCommandHandler("mode bogus", ctx);
  assert.equal(lastNotification(h).level, "warning");
  assert.ok(lastNotification(h).msg.includes("unknown mode command"));
});

test("commands: /lingual mode new drafts, edits, and saves a custom mode", async () => {
  const draft = JSON.stringify({
    id: "email-polisher",
    name: "Email Polisher",
    description: "Turn rough notes into polite emails.",
    prompt: "Rewrite rough notes into polite English emails.",
    delivery: "clipboard",
    vocab: false,
  });
  const h = createHarness({
    responses: [draft],
    editor: (_title, prefill) => {
      const view = JSON.parse(prefill || "{}") as Record<string, unknown>;
      return JSON.stringify({
        ...view,
        name: "Polite Email",
        prompt: "Rewrite rough notes into polite English emails with a clear subject.",
      });
    },
  });
  const { handlers, state, ctx } = h;

  await handlers.masterCommandHandler(
    "mode new Rewrite rough notes into polite English emails, copy to clipboard",
    ctx
  );

  assert.equal(h.editorCalls.length, 1);
  assert.ok(h.editorCalls[0].title.includes("Review & save custom mode"));
  assert.equal(h.modelCalls, 1, "mode new must ask the model for a draft");
  assert.equal(state.mode, "email-polisher");
  assert.equal(state.activeModeId, "email-polisher");
  const mode = state.modes.find((item) => item.id === "email-polisher");
  assert.ok(mode);
  assert.equal(mode.name, "Polite Email");
  assert.equal(mode.description, "Turn rough notes into polite emails.");
  assert.equal(mode.prompt, "Rewrite rough notes into polite English emails with a clear subject.");
  assert.equal(mode.delivery, "clipboard");
  assert.equal(mode.target, "clipboard");
  assert.equal(mode.action, "transform");
  assert.equal(lastNotification(h).msg, "[lingual] mode saved: Polite Email (email-polisher)");
});

test("commands: /lingual mode new cancels without mutating state when the editor is dismissed", async () => {
  const draft = JSON.stringify({
    id: "email-polisher",
    name: "Email Polisher",
    prompt: "Rewrite rough notes into polite English emails.",
  });
  const h = createHarness({ responses: [draft], editor: () => "" });
  const { handlers, state, ctx } = h;
  const before = state.modes.map((mode) => mode.id);

  await handlers.masterCommandHandler("mode new Rewrite rough notes into polite English emails", ctx);

  assert.equal(h.editorCalls.length, 1);
  assert.equal(lastNotification(h).msg, "[lingual] mode creation cancelled");
  assert.deepEqual(
    state.modes.map((mode) => mode.id),
    before
  );
  assert.equal(state.mode, "companion");
});

test("commands: /lingual mode new prompts for a description when none is supplied", async () => {
  const draft = JSON.stringify({
    id: "release-notes",
    name: "Release Notes",
    prompt: "Turn merged commits into release notes.",
    delivery: "clipboard",
  });
  const h = createHarness({
    responses: [draft],
    input: () => "Turn merged commits into release notes",
    editor: (_title, prefill) => prefill,
  });
  const { handlers, state, ctx } = h;

  await handlers.masterCommandHandler("mode new", ctx);

  assert.equal(h.inputCalls.length, 1);
  assert.ok(h.inputCalls[0].title.includes("Describe custom mode"));
  assert.equal(h.modelCalls, 1);
  assert.equal(state.mode, "release-notes");
  assert.ok(state.modes.some((mode) => mode.id === "release-notes"));
  assert.ok(lastNotification(h).msg.includes("mode saved: Release Notes (release-notes)"));
});

test("commands: /lingual mode edit updates the active mode and rejects malformed JSON without mutating state", async () => {
  let editorReply: (prefill: string | undefined) => string | undefined = (prefill) => {
    const view = JSON.parse(prefill || "{}") as Record<string, unknown>;
    return JSON.stringify({ ...view, name: "Companion Plus" });
  };
  const h = createHarness({ editor: (_title, prefill) => editorReply(prefill) });
  const { handlers, state, ctx } = h;

  await handlers.masterCommandHandler("mode edit", ctx);
  assert.equal(h.editorCalls[0].title, "Edit custom mode (companion)");
  assert.equal(state.modes.find((mode) => mode.id === "companion")?.name, "Companion Plus");
  assert.equal(lastNotification(h).msg, "[lingual] mode saved: Companion Plus (companion)");

  const before = JSON.stringify(state.modes);
  editorReply = () => '{"name":';
  await handlers.masterCommandHandler("mode edit companion", ctx);
  assert.equal(lastNotification(h).level, "error");
  assert.ok(lastNotification(h).msg.includes("mode not saved: Mode JSON is malformed"));
  assert.equal(JSON.stringify(state.modes), before, "malformed JSON must not mutate the mode list");
});

test("commands: /lingual mode clone copies a loadout or mode, activates it, and derives duplicate ids", async () => {
  const h = createHarness();
  const { handlers, state, ctx } = h;

  await handlers.masterCommandHandler("mode clone spec my-spec", ctx);
  assert.equal(state.mode, "my-spec");
  assert.equal(state.activeModeId, "my-spec");
  const cloned = state.modes.find((mode) => mode.id === "my-spec");
  assert.ok(cloned);
  assert.equal(cloned.name, "Spec Compiler");
  assert.equal(cloned.action, "transform");
  assert.equal(cloned.hud, "preview");
  assert.ok((cloned.slots?.length ?? 0) > 0, "clone must carry the source loadout's slots");
  assert.equal(lastNotification(h).msg, "[lingual] mode saved: Spec Compiler (my-spec)");

  await handlers.masterCommandHandler("mode clone spec my-spec", ctx);
  assert.equal(state.mode, "my-spec-2", "duplicate clone ids must be derived");
  assert.ok(state.modes.some((mode) => mode.id === "my-spec-2"));

  await handlers.masterCommandHandler("mode clone my-spec my-copy", ctx);
  assert.equal(state.mode, "my-copy");
  assert.equal(state.modes.find((mode) => mode.id === "my-copy")?.name, "Spec Compiler");
  assert.equal(lastNotification(h).msg, "[lingual] mode saved: Spec Compiler (my-copy)");

  await handlers.masterCommandHandler("mode clone nowhere", ctx);
  assert.equal(lastNotification(h).level, "warning");
  assert.ok(lastNotification(h).msg.includes('unknown mode "nowhere"'));
});

test("commands: /lingual loadout list|spec|commit|oss|yap applies and activates the loadout", async () => {
  const h = createHarness();
  const { handlers, state, ctx } = h;

  await handlers.masterCommandHandler("loadout list", ctx);
  const listMsg = lastNotification(h).msg;
  for (const id of ["spec", "commit", "oss", "yap"]) {
    assert.ok(listMsg.includes(`  ${id} ·`), `loadout list missing ${id}: ${listMsg}`);
  }

  const expected = {
    spec: { action: "transform", hud: "preview", target: "agent", name: "Spec Compiler" },
    commit: { action: "transform", hud: "preview", target: "clipboard", name: "Commit Dehydrator" },
    oss: { action: "transform", hud: "tree", target: "clipboard", name: "OSS Peer Comms" },
    yap: { action: "transform", hud: "tree", target: "clipboard", name: "Indie Shipper" },
  } as const;

  for (const [id, runtime] of Object.entries(expected)) {
    await handlers.masterCommandHandler(`loadout ${id}`, ctx);
    assert.equal(state.mode, id);
    assert.equal(state.activeModeId, id);
    assert.ok(lastNotification(h).msg.includes(`loadout applied: ${runtime.name}`));
    const rt = h.hud.activeRuntime();
    assert.equal(rt.id, id);
    assert.equal(rt.action, runtime.action);
    assert.equal(rt.hud, runtime.hud);
    assert.equal(rt.target, runtime.target);
  }

  await handlers.masterCommandHandler("loadout nope", ctx);
  assert.equal(lastNotification(h).level, "warning");
  assert.ok(lastNotification(h).msg.includes("unknown loadout"));
  assert.ok(lastNotification(h).msg.includes("spec, commit, oss, yap"));
});

test("commands: /lingual lang switches pairs, single codes, lists, and tolerates unknown codes", async () => {
  const h = createHarness();
  const { handlers, state, ctx } = h;

  await handlers.masterCommandHandler("lang zh en", ctx);
  assert.equal(state.sourceLang, "zh");
  assert.equal(state.targetLang, "en");
  assert.equal(state.explainLang, "zh");
  assert.equal(lastNotification(h).msg, "[lingual] languages: Chinese (Simplified) ⇄ English");

  await handlers.switchLangHandler("ja en", ctx);
  assert.equal(state.sourceLang, "ja");
  assert.equal(state.targetLang, "en");
  assert.equal(state.explainLang, "ja");
  assert.equal(lastNotification(h).msg, "[lingual] languages: Japanese ⇄ English");

  await handlers.masterCommandHandler("lang en", ctx);
  assert.equal(state.sourceLang, "en");
  assert.equal(state.targetLang, "zh", "single-code switch flips the target off the source");
  assert.equal(lastNotification(h).msg, "[lingual] languages: English ⇄ Chinese (Simplified)");

  await handlers.masterCommandHandler("lang list", ctx);
  assert.ok(lastNotification(h).msg.includes("en (English)"));
  assert.ok(lastNotification(h).msg.includes("ja (Japanese)"));

  await handlers.masterCommandHandler("lang", ctx);
  assert.ok(lastNotification(h).msg.includes("[lingual] languages: en ⇄ zh"));

  await handlers.masterCommandHandler("lang qq", ctx);
  assert.ok(lastNotification(h).msg.includes("QQ"), "unknown codes resolve to an uppercase label without crashing");
});

test("commands: /lingual model normalizes auto to fast, follows session, and pins explicit ids", async () => {
  const h = createHarness();
  const { handlers, state, ctx } = h;

  await handlers.masterCommandHandler("model gpt-x", ctx);
  assert.equal(state.selectedModel, "gpt-x");
  assert.equal(lastNotification(h).msg, "[lingual] translation model: gpt-x -> gpt-x");

  await handlers.masterCommandHandler("model auto", ctx);
  assert.equal(state.selectedModel, "fast");
  assert.equal(lastNotification(h).msg, "[lingual] translation model: fast -> mock/mock-fast");

  await handlers.masterCommandHandler("model session", ctx);
  assert.equal(state.selectedModel, "session");
  assert.equal(lastNotification(h).msg, "[lingual] translation model: session -> mock/mock-flagship");

  await handlers.masterCommandHandler("model", ctx);
  const listing = lastNotification(h).msg;
  assert.ok(listing.includes("[lingual] model: session -> mock/mock-flagship"), listing);
  assert.ok(listing.includes("fast · Same-provider lightweight (mock/mock-fast)"), listing);
  assert.ok(listing.includes("session · Follow active chat model"), listing);

  await handlers.masterCommandHandler("model fast", ctx);
  assert.equal(state.selectedModel, "fast");
  assert.equal(lastNotification(h).msg, "[lingual] translation model: fast -> mock/mock-fast");
});

test("commands: /lingual model picker selects fast, session, and a specific model with same-provider sorting", async () => {
  const labelSets: string[][] = [];
  let choose: (labels: string[]) => string | undefined = (labels) =>
    labels.find((label) => label.startsWith("fast ·"));
  const h = createHarness({
    select: async (_title, labels) => {
      labelSets.push([...labels]);
      return choose(labels);
    },
  });
  const { handlers, state, ctx } = h;

  await handlers.masterCommandHandler("model", ctx);
  assert.equal(labelSets.length, 1);
  const labels = labelSets[0];
  assert.ok(labels[0].startsWith("fast · Same-provider lightweight (mock/mock-fast)"), labels[0]);
  assert.ok(labels[1].startsWith("session · Follow active chat model"), labels[1]);
  assert.ok(labels.some((label) => label.includes("mock/mock-fast · $0.10/$0.40")), labels.join("\n"));
  assert.ok(labels.some((label) => label.includes("mock/mock-flagship · $3.00/$15.00")), labels.join("\n"));
  assert.ok(labels.some((label) => label.includes("peer/peer-large · $1.00/$4.00")), labels.join("\n"));
  const fastIdx = labels.findIndex((label) => label.includes("mock/mock-fast ·"));
  const peerIdx = labels.findIndex((label) => label.includes("peer/peer-large ·"));
  assert.ok(fastIdx >= 0 && peerIdx >= 0 && fastIdx < peerIdx, "same-provider models must sort first");
  assert.equal(state.selectedModel, "fast");
  assert.equal(lastNotification(h).msg, "[lingual] translation model: fast -> mock/mock-fast");

  choose = (options) => options.find((label) => label.startsWith("session ·"));
  await handlers.masterCommandHandler("model", ctx);
  assert.equal(state.selectedModel, "session");
  assert.equal(lastNotification(h).msg, "[lingual] translation model: session -> mock/mock-flagship");

  choose = (options) => options.find((label) => label.startsWith("peer/peer-large"));
  await handlers.masterCommandHandler("model", ctx);
  assert.equal(state.selectedModel, "peer/peer-large");
  assert.equal(lastNotification(h).msg, "[lingual] translation model: peer/peer-large -> peer/peer-large");

  choose = () => undefined;
  const before = state.selectedModel;
  await handlers.masterCommandHandler("model", ctx);
  assert.equal(state.selectedModel, before, "dismissing the picker keeps the selected model");
});

test("commands: /lingual reasoning accepts every effort level and rejects invalid values", async () => {
  const h = createHarness();
  const { handlers, state, ctx } = h;

  for (const level of ["off", "minimal", "low", "medium", "high"] as const) {
    await handlers.masterCommandHandler(`reasoning ${level}`, ctx);
    assert.equal(state.reasoning, level);
    assert.equal(lastNotification(h).msg, `[lingual] reasoning effort: ${level}`);
  }

  await handlers.masterCommandHandler("reasoning", ctx);
  assert.ok(lastNotification(h).msg.includes("reasoning: high (off|minimal|low|medium|high)"));

  await handlers.masterCommandHandler("reasoning extreme", ctx);
  assert.equal(state.reasoning, "high", "invalid reasoning must not mutate state");
  assert.equal(lastNotification(h).level, "warning");
  assert.equal(
    lastNotification(h).msg,
    "[lingual] usage: /lingual reasoning off|minimal|low|medium|high"
  );
});

test("commands: mode edit preserves hidden metadata and never switches away from the active mode", async () => {
  const h = createHarness({
    editor: (title, prefill) => {
      const draft = JSON.parse(String(prefill));
      if (title.includes("notes")) draft.prompt = "Rewrite with a calmer tone.";
      return JSON.stringify(draft);
    },
  });
  const { handlers, state, ctx } = h;
  state.modes.push({
    id: "notes",
    name: "Notes",
    delivery: "editor",
    prompt: "Keep the original tone.",
    reasoning: "low",
    systemPrompt: "SYSTEM: stay terse.",
    rules: ["Never invent files."],
    slots: [
      { id: "rewrite", label: "Rewrite", role: "rewrite", instruction: "Keep the original tone.", enabled: true },
      { id: "vocab", label: "Vocab", role: "vocab", instruction: "Extract terms.", enabled: true },
    ],
  });

  await handlers.masterCommandHandler("mode edit direct", ctx);
  assert.equal(h.editorCalls[0]?.title, "Edit custom mode (direct)");
  assert.equal(state.mode, "companion", "editing a non-active mode must not switch the active mode");
  assert.equal(state.activeModeId, "companion");
  const direct = state.modes.find((m) => m.id === "direct");
  assert.ok(direct);
  assert.equal(direct.reasoning, "off", "the flat edit view must carry reasoning back into the saved mode");
  assert.deepEqual(direct.slots?.map((s) => s.id), ["direct", "vocab"], "omitted slots must survive the edit");
  assert.equal(lastNotification(h).msg, "[lingual] mode saved: Direct (direct)");

  await handlers.masterCommandHandler("mode edit notes", ctx);
  const notesPrefill = JSON.parse(String(h.editorCalls[1]?.prefill));
  assert.equal(notesPrefill.reasoning, "low", "flat edit views must expose a pinned reasoning level");
  assert.equal(state.mode, "companion");
  const notes = state.modes.find((m) => m.id === "notes");
  assert.ok(notes);
  assert.equal(notes.prompt, "Rewrite with a calmer tone.");
  assert.equal(notes.reasoning, "low");
  assert.equal(notes.systemPrompt, "SYSTEM: stay terse.");
  assert.deepEqual(notes.rules, ["Never invent files."]);
  assert.equal(notes.slots, undefined, "editing a flat prompt must drop stale slot instructions");
  assert.equal(lastNotification(h).msg, "[lingual] mode saved: Notes (notes)");
});

test("commands: modeLocked blocks active-mode switches but keeps inspection and unlock available", async () => {
  const h = createHarness({ state: { modeLocked: true } });
  const { handlers, state, ctx } = h;

  await handlers.masterCommandHandler("2", ctx);
  assert.equal(state.mode, "companion", "numeric switching must be refused while locked");
  assert.equal(lastNotification(h).level, "warning");
  assert.match(lastNotification(h).msg, /lock/i);

  await handlers.masterCommandHandler("loadout spec", ctx);
  assert.equal(state.mode, "companion", "loadout switching must be refused while locked");
  assert.equal(lastNotification(h).level, "warning");
  assert.match(lastNotification(h).msg, /lock/i);

  await handlers.masterCommandHandler("loadout list", ctx);
  assert.equal(lastNotification(h).level, "info");
  assert.ok(lastNotification(h).msg.includes("[lingual] loadouts:"), lastNotification(h).msg);

  await handlers.masterCommandHandler("status", ctx);
  assert.ok(lastNotification(h).msg.includes("locked"), lastNotification(h).msg);

  await handlers.masterCommandHandler("mode add beta Beta hud Keep answers short", ctx);
  assert.equal(state.mode, "companion", "saving a mode must not switch while locked");
  assert.ok(state.modes.some((m) => m.id === "beta"));

  await handlers.masterCommandHandler("mode clone direct direct-copy", ctx);
  assert.equal(state.mode, "companion", "cloning a mode must not switch while locked");
  assert.ok(state.modes.some((m) => m.id === "direct-copy"));

  await handlers.masterCommandHandler("unlock", ctx);
  assert.equal(state.modeLocked, false);
  await handlers.masterCommandHandler("2", ctx);
  assert.equal(state.mode, "direct");
});

test("commands: /lingual reasoning updates the active spec mode's pinned effort", async () => {
  const h = createHarness();
  const { handlers, state, ctx } = h;

  await handlers.masterCommandHandler("loadout spec", ctx);
  assert.equal(state.mode, "spec");

  await handlers.masterCommandHandler("reasoning off", ctx);
  assert.equal(state.reasoning, "off");
  assert.equal(state.modes.find((m) => m.id === "spec")?.reasoning, "off");

  await handlers.masterCommandHandler("reasoning high", ctx);
  assert.equal(state.reasoning, "high");
  assert.equal(state.modes.find((m) => m.id === "spec")?.reasoning, "high");
  assert.equal(state.modes.find((m) => m.id === "companion")?.reasoning, "off");
});

test("commands: /lingual reply toggles the source-language guard and /lingual status reports settings", async () => {
  const h = createHarness();
  const { handlers, state, ctx } = h;

  await handlers.masterCommandHandler("reply on", ctx);
  assert.equal(state.replyInSourceLang, true);
  assert.equal(lastNotification(h).msg, "[lingual] reply in source language: on");

  await handlers.masterCommandHandler("reply toggle", ctx);
  assert.equal(state.replyInSourceLang, false);
  assert.equal(lastNotification(h).msg, "[lingual] reply in source language: off");

  await handlers.masterCommandHandler("reply off", ctx);
  assert.equal(state.replyInSourceLang, false);
  await handlers.masterCommandHandler("reply toggle", ctx);
  assert.equal(state.replyInSourceLang, true);

  await handlers.masterCommandHandler("reply maybe", ctx);
  assert.equal(state.replyInSourceLang, true, "invalid reply values must not mutate state");
  assert.equal(lastNotification(h).level, "warning");
  assert.equal(lastNotification(h).msg, "[lingual] usage: /lingual reply [on|off|toggle]");

  await handlers.masterCommandHandler("model gpt-x", ctx);
  await handlers.masterCommandHandler("reasoning medium", ctx);
  await handlers.masterCommandHandler("lock", ctx);
  await handlers.masterCommandHandler("status", ctx);
  const status = lastNotification(h).msg;
  assert.ok(status.includes("status · mode Companion (companion)"), status);
  assert.ok(status.includes("pair: en ⇄ ja"), status);
  assert.ok(status.includes("model: gpt-x -> gpt-x"), status);
  assert.ok(status.includes("reasoning: medium · replyInSourceLang: on"), status);
  assert.ok(status.includes("route: pass-through · hud: tree · target: agent"), status);
  assert.ok(status.includes("locked"), status);
  assert.ok(!status.includes("layout:"), "status must not report a capsule/tree layout toggle");

  await handlers.masterCommandHandler("unlock", ctx);
  assert.equal(state.modeLocked, false);
  assert.equal(lastNotification(h).msg, "[lingual] mode unlocked");
});

test("commands: /lingual default selects the startup mode and help documents the new keys", async () => {
  const h = createHarness();
  const { handlers, ctx } = h;

  await handlers.masterCommandHandler("default direct", ctx);
  assert.equal(lastNotification(h).msg, "[lingual] default mode: direct");
  await handlers.masterCommandHandler("default", ctx);
  assert.equal(lastNotification(h).msg, "[lingual] default mode: companion");
  await handlers.masterCommandHandler("default nope", ctx);
  assert.equal(lastNotification(h).level, "warning");

  await handlers.masterCommandHandler("lock", ctx);
  assert.equal(lastNotification(h).msg, "[lingual] mode locked");

  await handlers.masterCommandHandler("help", ctx);
  const help = lastNotification(h).msg;
  assert.ok(help.includes("/lingual · picker"));
  assert.ok(help.includes("mode [list|new|edit|clone|add|rm|toggle|reset]"));
  assert.ok(help.includes("reasoning [off|minimal|low|medium|high]"));
  assert.ok(help.includes("reply [on|off|toggle]"));
  assert.ok(help.includes("lingual_config"));
  assert.ok(help.includes("keys: alt+c copy · alt+r rewrite editor"));
  await handlers.masterCommandHandler("?", ctx);
  assert.ok(lastNotification(h).msg.includes("/lingual · picker"));
});

test("commands: bare subcommands open interactive selectors for lang, loadout, reasoning, reply, default, and mode", async () => {
  const picks: string[] = [];
  const queue: Array<(labels: string[]) => string | undefined> = [
    (labels) => labels.find((l) => l.startsWith("zh ·")),
    (labels) => labels.find((l) => l.startsWith("en ·")),
    (labels) => labels.find((l) => l.startsWith("⇄ Swap")),
    (labels) => labels.find((l) => l.startsWith("Custom ISO")),
    (labels) => labels.find((l) => l.startsWith("ja ·")),
    (labels) => labels.find((l) => l.startsWith("commit ·")),
    (labels) => labels.find((l) => l.startsWith("medium")),
    (labels) => labels.find((l) => l.startsWith("on ·")),
    (labels) => labels.find((l) => l.startsWith("direct ·")),
    (labels) => labels.find((l) => l.startsWith("toggle ·")),
    (labels) => labels.find((l) => l.startsWith("commit ·")),
  ];
  const inputQueue = ["pt"];
  const h = createHarness({
    select: async (title, labels) => {
      picks.push(title);
      const next = queue.shift();
      return next ? next(labels) : undefined;
    },
    input: async () => inputQueue.shift(),
  });
  const { handlers, state, ctx } = h;

  await handlers.switchLangHandler("", ctx);
  assert.equal(state.sourceLang, "zh");
  assert.equal(state.targetLang, "en");

  await handlers.masterCommandHandler("lang", ctx);
  assert.equal(state.sourceLang, "en");
  assert.equal(state.targetLang, "zh");

  await handlers.switchLangHandler("", ctx);
  assert.equal(state.sourceLang, "pt");
  assert.equal(state.targetLang, "ja");

  await handlers.masterCommandHandler("loadout", ctx);
  assert.equal(state.mode, "commit");

  await handlers.masterCommandHandler("reasoning", ctx);
  assert.equal(state.reasoning, "medium");

  await handlers.masterCommandHandler("reply", ctx);
  assert.equal(state.replyInSourceLang, true);

  await handlers.masterCommandHandler("default", ctx);
  assert.ok(lastNotification(h).msg.includes("[lingual] default mode: direct"));

  await handlers.masterCommandHandler("mode", ctx);
  assert.equal(state.modes.find((m) => m.id === "commit")?.enabled, false);
  assert.ok(picks.some((t) => t.includes("Lingual mode manager")));
  assert.ok(picks.some((t) => t.includes("Lingual preset loadout")));
});

test("commands: /lang swap and /lingual lang swap exchange source and target cleanly", async () => {
  const h = createHarness({ state: { sourceLang: "zh", targetLang: "ja", explainLang: "zh" } });
  await h.handlers.switchLangHandler("swap", h.ctx);
  assert.equal(h.state.sourceLang, "ja");
  assert.equal(h.state.targetLang, "zh");
  assert.equal(h.state.explainLang, "ja");

  await h.handlers.masterCommandHandler("lang swap", h.ctx);
  assert.equal(h.state.sourceLang, "zh");
  assert.equal(h.state.targetLang, "ja");
  assert.equal(h.state.explainLang, "zh");
});

test("commands: argument completions cover subcommands, mode ops, ids, loadouts, languages, and controls", async () => {
  const h = createHarness();
  await h.handlers.masterCommandHandler("mode add review Review transform tree", h.ctx);

  const complete = createLingualArgumentCompleter(h.state);
  const values = (prefix: string): string[] => completionValues(complete, prefix);

  const subcommands = values("");
  for (const sub of ["mode", "loadout", "lang", "model", "reasoning", "reply", "default", "status", "help"]) {
    assert.ok(subcommands.includes(sub), `missing subcommand ${sub}: ${subcommands.join(", ")}`);
  }
  assert.ok(subcommands.includes("review"), "mode ids must complete at the top level");

  const modeOps = values("mode ");
  for (const op of ["mode list", "mode new", "mode edit", "mode clone", "mode add", "mode rm", "mode toggle", "mode reset"]) {
    assert.ok(modeOps.includes(op), `missing mode op ${op}: ${modeOps.join(", ")}`);
  }
  assert.ok(values("mode edit ").includes("mode edit review"));
  assert.ok(values("mode rm ").includes("mode rm companion"));
  assert.ok(values("mode toggle ").includes("mode toggle direct"));

  const loadouts = values("loadout ");
  for (const id of ["loadout spec", "loadout commit", "loadout oss", "loadout yap", "loadout list"]) {
    assert.ok(loadouts.includes(id), `missing loadout ${id}: ${loadouts.join(", ")}`);
  }

  const models = values("model ");
  for (const value of ["model fast", "model session", "model auto"]) {
    assert.ok(models.includes(value), `missing model completion ${value}: ${models.join(", ")}`);
  }

  const reasoning = values("reasoning ");
  for (const level of ["reasoning off", "reasoning minimal", "reasoning low", "reasoning medium", "reasoning high"]) {
    assert.ok(reasoning.includes(level), `missing reasoning level ${level}`);
  }

  const replies = values("reply ");
  for (const value of ["reply on", "reply off", "reply toggle"]) {
    assert.ok(replies.includes(value), `missing reply completion ${value}`);
  }

  const langs = values("lang ");
  for (const code of ["lang en", "lang zh", "lang ja", "lang swap", "lang list"]) {
    assert.ok(langs.includes(code), `missing language completion ${code}`);
  }
  const zhPairHints = values("lang zh");
  assert.ok(zhPairHints.includes("lang zh en"), `typing valid source code should expand pair hints: ${zhPairHints.join(", ")}`);
  assert.ok(zhPairHints.includes("lang zh ja"));

  const toggledOff = h.state.modes.find((m) => m.id === "review");
  assert.ok(toggledOff);
  await h.handlers.masterCommandHandler("mode toggle review", h.ctx);
  assert.ok(values("mode toggle ").includes("mode toggle review"), "disabled modes must remain completable to re-enable");
  assert.ok(values("mode clone ").includes("mode clone spec"), "presets must complete under mode clone");

  assert.ok(values("default ").includes("default direct"));

  const langSurface = createLingualArgumentCompleter(h.state, "lang");
  const langValues = (prefix: string): string[] => completionValues(langSurface, prefix);
  const firstCodes = langValues("");
  for (const code of ["en", "zh", "ja", "ko", "swap", "list"]) {
    assert.ok(firstCodes.includes(code), `missing /lang code ${code}: ${firstCodes.join(", ")}`);
  }
  assert.ok(langValues("zh").includes("zh en"), "/lang zh should expand direct target pair suggestions");
  const secondCodes = langValues("lang ");
  assert.ok(secondCodes.includes("lang en"));
  assert.ok(secondCodes.includes("lang zh"));

  let delegated = 0;
  const wrapped = createLingualAutocompleteProvider(h.state, {
    getSuggestions() {
      delegated++;
      return null;
    },
    applyCompletion(lines, cursorLine, cursorCol, item, prefix) {
      return { lines, cursorLine, cursorCol, item, prefix } as never;
    },
  });
  const forcedLang = await wrapped.getSuggestions(["/lingual lang "], 0, 14, { signal: new AbortController().signal, force: true });
  assert.equal(delegated, 0, "Tab (force=true) inside /lingual lang must not fall back to file completion");
  assert.ok(forcedLang?.items.some((i) => i.value === "lang zh"));
  assert.equal(forcedLang?.prefix, "lang ");

  await wrapped.getSuggestions(["look at ./"], 0, 10, { signal: new AbortController().signal, force: true });
  assert.equal(delegated, 1, "non-lingual lines must still delegate to host autocomplete");
});

test("commands: copy warns without a card and last re-renders the cached result", async () => {
  const h = createHarness();
  const { handlers, session, ctx } = h;

  await handlers.masterCommandHandler("copy", ctx);
  assert.equal(lastNotification(h).level, "warning");
  assert.equal(lastNotification(h).msg, "[lingual] no active card to copy");

  // Whitespace-only content must never reach the clipboard utility.
  session.setLastResult({ original: "", spoken: "   ", written: "", slots: [{ id: "x", label: "X", content: "  " }] });
  await handlers.copyLastHandler(undefined, ctx);
  assert.equal(lastNotification(h).msg, "[lingual] no active card to copy");

  const result: LingualResult = {
    original: "现在检查所有插件",
    spoken: "Check all current plugins.",
    written: "Inspect the active extension inventory.",
    vocab: "inspect (审查) · inventory (清单)",
  };
  session.setLastResult(result);
  await handlers.masterCommandHandler("last", ctx);
  const widget = h.widgets.at(-1);
  assert.equal(widget?.key, "lingual_hud");
  assert.ok(Array.isArray(widget?.content));
  assert.equal(widget?.opts?.placement, "aboveEditor");
  assert.ok(widget?.content?.some((line) => line.includes("Check all current plugins.")));
  assert.ok((widget?.content?.length ?? 0) <= 9);
});

test("commands: removed features (lookup/journal/digest/news/tuner/select/modify) degrade to an unknown-mode warning", async () => {
  const h = createHarness();
  const { handlers, state, ctx } = h;

  for (const args of ["lookup foo", "journal", "digest", "news", "tuner", "select 2", "modify"]) {
    h.notifications.length = 0;
    await assert.doesNotReject(async () => {
      await handlers.masterCommandHandler(args, ctx);
    }, `${args} must not crash`);
    assert.equal(state.mode, "companion", `${args} must not mutate the active mode`);
    assert.equal(lastNotification(h).level, "warning");
    assert.ok(lastNotification(h).msg.includes("unknown mode"), `${args}: ${lastNotification(h).msg}`);
  }
});
