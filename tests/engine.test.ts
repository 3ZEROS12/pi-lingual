import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  executeModeRunner,
  generateModeDraft,
  isDynamicLongInput,
  parseLlmResponse,
  repairAndParseJsonObject,
  shouldInjectNativeReplyGuard,
  shouldTriggerTranslation,
  stripLingualAnnotation,
  translateCore,
} from "../src/engine.js";
import { createModelCompleter, listSelectableModels, resolveTargetModelDetails } from "../src/completer.js";
import { globalLingualCache } from "../src/cache.js";
import { getPresetLoadout } from "../src/modes.js";
import type { CustomModeConfig } from "../src/types.js";

type StreamingCompleter = (
  systemPrompt: string,
  userText: string,
  signal?: AbortSignal,
  opts?: { reasoning?: string; onDelta?: (fullText: string) => void }
) => Promise<string>;

interface FakeModel {
  id: string;
  provider: string;
  name?: string;
  type?: string;
  cost?: { input?: number; output?: number };
  reasoning?: boolean;
  thinkingLevelMap?: Record<string, string | null>;
}

const fakeModel = (provider: string, id: string, overrides: Partial<FakeModel> = {}): FakeModel => ({
  provider,
  id,
  type: "chat",
  ...overrides,
});

const makeContext = (options: {
  models?: FakeModel[];
  model?: FakeModel;
  scopedModels?: Array<{ model: FakeModel }>;
} = {}): ExtensionContext => {
  const models = options.models ?? [];
  return {
    modelRegistry: {
      getAvailable: () => models,
      streamSimple: () => ({ result: async () => ({ content: [] }) }),
    },
    model: options.model,
    scopedModels: options.scopedModels ?? [],
  } as unknown as ExtensionContext;
};

const streamingContext = (
  models: FakeModel[],
  model: FakeModel | undefined,
  onStream: (target: FakeModel, requestOptions: Record<string, any>) => void
): ExtensionContext =>
  ({
    modelRegistry: {
      getAvailable: () => models,
      streamSimple: (target: FakeModel, _params: unknown, requestOptions: Record<string, any>) => {
        onStream(target, requestOptions);
        return {
          result: async () => ({
            content: [{ type: "text", text: JSON.stringify({ spoken: "ok", written: "ok" }) }],
          }),
        };
      },
    },
    model,
    scopedModels: [],
  }) as unknown as ExtensionContext;

beforeEach(() => globalLingualCache.clear());

test("engine: repairAndParseJsonObject recovers unescaped quotes, trailing commas, and fenced chatter", () => {
  const malformed = `{"spoken": "Let's "refactor" the codebase.", "written": "Initiate.", "vocab": "refactor (重构)",}`;
  assert.deepEqual(repairAndParseJsonObject(malformed), {
    spoken: `Let's "refactor" the codebase.`,
    written: "Initiate.",
    vocab: "refactor (重构)",
  });

  const fenced =
    'Here is the payload:\n```json\n{\n  "id": "pr-review",\n  "action": "Include a ```suggestion block.",\n  "enabled": true\n}\n```\nTrailing {braces}.';
  assert.deepEqual(repairAndParseJsonObject(fenced), {
    id: "pr-review",
    action: "Include a ```suggestion block.",
    enabled: true,
  });

  assert.deepEqual(repairAndParseJsonObject("<think>thinking {not json}</think>\n```json\n{\"a\":1}\n```"), { a: 1 });
  assert.deepEqual(repairAndParseJsonObject('{"a": 1, "b": [1,2,], "c": {"d": 3,},}'), { a: 1, b: [1, 2], c: { d: 3 } });
});

test("engine: repairAndParseJsonObject rejects oversized, non-object, and non-JSON payloads", () => {
  assert.equal(repairAndParseJsonObject('{"a":"' + "x".repeat(33_000) + '"}'), null);
  assert.equal(repairAndParseJsonObject("[1,2,3]"), null);
  assert.equal(repairAndParseJsonObject("no json here"), null);
  assert.equal(repairAndParseJsonObject(""), null);
});

test("engine: parsed JSON cannot pollute object prototypes", () => {
  const parsed = repairAndParseJsonObject(
    '{"__proto__": {"polluted": true}, "constructor": "x", "prototype": "y", "ok": "v"}'
  );
  assert.ok(parsed);
  assert.equal(parsed.ok, "v");
  assert.equal(Object.getPrototypeOf(parsed), Object.prototype);
  assert.equal(Object.hasOwn(Object.prototype, "polluted"), false);

  assert.deepEqual(
    parseLlmResponse('{"__proto__": "evil", "constructor": "bad", "prototype": "p", "ok": "fine"}')?.slots,
    [{ id: "ok", label: "ok", content: "fine", role: undefined }]
  );
});

test("engine: parseLlmResponse extracts registers, native meanings, vocab, and aliases", () => {
  const noisy = `Here is the requested output:
<thought>Analyzing user requirements...</thought>
\`\`\`json
{
  "spoken": "Totally on board with that.",
  "spoken_meaning": "完全赞同",
  "written": "Acknowledged. Let's proceed.",
  "written_meaning": "确认赞同",
  "vocab": "on board with (赞成) · dive in (立刻着手)"
}
\`\`\`
Hope this helps!`;
  const parsed = parseLlmResponse(noisy);
  assert.ok(parsed);
  assert.equal(parsed.spoken, "Totally on board with that.");
  assert.equal(parsed.written, "Acknowledged. Let's proceed.");
  assert.equal(parsed.nativeSpoken, "完全赞同");
  assert.equal(parsed.nativeWritten, "确认赞同");
  assert.equal(parsed.vocab, "on board with (赞成) · dive in (立刻着手)");
  assert.deepEqual(parsed.slots?.map((s) => [s.id, s.role]), [
    ["spoken", "translation"],
    ["written", "translation"],
    ["vocab", "vocab"],
  ]);

  const aliased = parseLlmResponse('{"casual":"hey","slot2":"respectfully","spoken_meaning":"哦","summary":"sum"}');
  assert.ok(aliased);
  assert.equal(aliased.spoken, "hey");
  assert.equal(aliased.written, "respectfully");
  assert.equal(aliased.nativeSpoken, "哦");
  assert.equal(aliased.slots?.some((s) => s.id === "summary"), false);
  assert.equal(aliased.slots?.some((s) => s.id === "spoken_meaning"), false);

  assert.equal(parseLlmResponse('{"spoken":"","vocab":""}'), null);
  assert.equal(parseLlmResponse("definitely not json"), null);
});

test("engine: stripLingualAnnotation recovers the source line and keeps the annotation tree", () => {
  const annotated =
    "  · [Original] 认同，开始吧\n  ┌ [Spoken] Totally on board.\n  └ [Vocab] on board with · dive in";
  assert.deepEqual(stripLingualAnnotation(annotated), {
    original: "认同，开始吧",
    annotation: "┌ [Spoken] Totally on board.\n└ [Vocab] on board with · dive in",
  });
  assert.deepEqual(stripLingualAnnotation("plain text"), { original: "plain text", annotation: "" });
  assert.deepEqual(stripLingualAnnotation(""), { original: "", annotation: "" });
});

test("engine: shouldTriggerTranslation respects language direction and hard input guards", () => {
  assert.equal(shouldTriggerTranslation("帮我优化这段代码", { sourceLang: "zh" }), true);
  assert.equal(shouldTriggerTranslation("メモリリークを直したい", { sourceLang: "ja" }), true);
  assert.equal(shouldTriggerTranslation('git commit -m "fix: bug"', { sourceLang: "zh" }), false);
  assert.equal(shouldTriggerTranslation("Could you review this pull request?", { sourceLang: "zh" }), false);
  assert.equal(shouldTriggerTranslation("Could you review this pull request?", { sourceLang: "en" }), true);
  assert.equal(shouldTriggerTranslation("hello", { sourceLang: "en" }), false);

  const long = "word ".repeat(600).trim();
  assert.equal(shouldTriggerTranslation(long, { sourceLang: "en" }), false);
  const manyLines = Array.from({ length: 31 }, (_, i) => `line ${i} typing here`).join("\n");
  assert.equal(shouldTriggerTranslation(manyLines, { sourceLang: "en" }), false);
  assert.equal(shouldTriggerTranslation("# Heading\nplease fix", { sourceLang: "en" }), false);
  assert.equal(shouldTriggerTranslation("---\nplease fix", { sourceLang: "en" }), false);
  assert.equal(shouldTriggerTranslation("```ts\nconst a = 1;\n```", { sourceLang: "en" }), false);
  assert.equal(shouldTriggerTranslation("   ", { sourceLang: "en" }), false);
});

test("engine: isDynamicLongInput uses denser CJK thresholds than Latin text", () => {
  assert.equal(isDynamicLongInput("测".repeat(44), "zh"), false);
  assert.equal(isDynamicLongInput("测".repeat(45), "zh"), true);
  assert.equal(isDynamicLongInput("测".repeat(28) + "。。", "zh"), true);
  assert.equal(isDynamicLongInput("a".repeat(84), "en"), false);
  assert.equal(isDynamicLongInput("a".repeat(85), "en"), true);
  assert.equal(isDynamicLongInput("Refactor the pipeline. Add rate limits. Update docs now.", "en"), true);
  assert.equal(isDynamicLongInput("今天开会讨论重构方案", "zh"), false);
  assert.equal(isDynamicLongInput("  ", "zh"), false);
});

test("engine: native reply guard only fires for non-English sources when opted in", () => {
  assert.equal(shouldInjectNativeReplyGuard("zh", "en", true), true);
  assert.equal(shouldInjectNativeReplyGuard("zh", "en", false), false);
  assert.equal(shouldInjectNativeReplyGuard("zh", "zh", true), false);
  assert.equal(shouldInjectNativeReplyGuard("en", "ja", true), false);
  assert.equal(shouldInjectNativeReplyGuard("zh", undefined, true), true);
});

test("engine: translateCore returns parsed registers, merged slots, and annotation", async () => {
  let systemPrompt = "";
  let userText = "";
  const complete: StreamingCompleter = async (system, user) => {
    systemPrompt = system;
    userText = user;
    return JSON.stringify({
      spoken: "Let's start.",
      spoken_meaning: "开始吧",
      written: "Initiate the project.",
      written_meaning: "启动项目",
      vocab: "start (开始)",
    });
  };

  const result = await translateCore("开始这个项目吧", {
    sourceLang: "zh",
    targetLang: "en",
    slots: [
      { id: "source", label: "Source", role: "source", instruction: "", enabled: true },
      { id: "spoken", label: "Spoken", role: "translation", instruction: "", enabled: true },
      { id: "written", label: "Written", role: "translation", instruction: "", enabled: true },
      { id: "vocab", label: "Vocab", role: "vocab", instruction: "", enabled: true },
    ],
    complete,
  });

  assert.ok(result);
  assert.equal(userText, "开始这个项目吧");
  assert.match(systemPrompt, /Chinese \(Simplified\)/);
  assert.match(systemPrompt, /English/);
  assert.equal(result.original, "开始这个项目吧");
  assert.equal(result.spoken, "Let's start.");
  assert.equal(result.written, "Initiate the project.");
  assert.equal(result.vocab, "start (开始)");
  assert.equal(result.nativeSpoken, "开始吧");
  assert.equal(result.nativeWritten, "启动项目");
  assert.equal(result.cached, false);
  assert.deepEqual(result.slots?.map((s) => [s.id, s.content, s.role]), [
    ["source", "开始这个项目吧", "source"],
    ["spoken", "Let's start.", "translation"],
    ["written", "Initiate the project.", "translation"],
    ["vocab", "start (开始)", "vocab"],
  ]);
  assert.ok(result.annotated?.includes("[Original] 开始这个项目吧"));
  assert.ok((result.latencyMs ?? -1) >= 0);
});

test("engine: translateCore caches repeats and isolates cache keys by language and slots", async () => {
  let calls = 0;
  const complete: StreamingCompleter = async () => {
    calls++;
    return JSON.stringify({ spoken: `call ${calls}` });
  };
  const text = "缓存这个句子";

  const first = await translateCore(text, { sourceLang: "zh", targetLang: "en", complete });
  const second = await translateCore(text, { sourceLang: "zh", targetLang: "en", complete });
  assert.equal(calls, 1);
  assert.equal(first?.cached, false);
  assert.equal(second?.cached, true);
  assert.equal(second?.spoken, "call 1");

  const otherTarget = await translateCore(text, { sourceLang: "zh", targetLang: "ja", complete });
  assert.equal(calls, 2);
  assert.equal(otherTarget?.cached, false);

  const otherSlots = await translateCore(text, {
    sourceLang: "zh",
    targetLang: "en",
    complete,
    slots: [{ id: "custom", label: "Custom", role: "rewrite", instruction: "", enabled: true }],
  });
  assert.equal(calls, 3);
  assert.equal(otherSlots?.cached, false);

  const uncached = await translateCore(text, {
    sourceLang: "zh",
    targetLang: "en",
    complete,
    useCache: false,
  });
  assert.equal(calls, 4);
  assert.equal(uncached?.cached, false);
});

test("engine: translateCore forwards streamed partials through onPartial", async () => {
  const partials: string[] = [];
  const complete: StreamingCompleter = async (_system, _user, _signal, opts) => {
    opts?.onDelta?.("Let's ");
    opts?.onDelta?.("Let's start.");
    return JSON.stringify({ spoken: "Let's start.", written: "Initiate." });
  };

  const result = await translateCore("流式这个句子", {
    sourceLang: "zh",
    targetLang: "en",
    complete,
    onPartial: (partial) => partials.push(partial),
  });

  assert.ok(result);
  assert.deepEqual(partials, ["Let's ", "Let's start."]);
});

test("engine: translateCore degrades gracefully on abort, thrown completers, and malformed JSON", async () => {
  let called = false;
  const controller = new AbortController();
  controller.abort();
  const aborted = await translateCore("中止这个句子", {
    sourceLang: "zh",
    targetLang: "en",
    signal: controller.signal,
    complete: async () => {
      called = true;
      return JSON.stringify({ spoken: "never" });
    },
  });
  assert.equal(aborted, null);
  assert.equal(called, false);

  const prose = await translateCore("损坏这个句子", {
    sourceLang: "zh",
    targetLang: "en",
    complete: async () => "Sure! Here is your translation.",
  });
  assert.equal(prose, null);

  const thrown = await translateCore("抛错这个句子", {
    sourceLang: "zh",
    targetLang: "en",
    complete: async () => {
      throw new Error("provider down");
    },
  });
  assert.equal(thrown, null);

  const empty = await translateCore("空响应这个句子", {
    sourceLang: "zh",
    targetLang: "en",
    complete: async () => "",
  });
  assert.equal(empty, null);
});

test("engine: translateCore short-circuits pure CLI input without calling the model", async () => {
  let called = false;
  const result = await translateCore("git status", {
    sourceLang: "zh",
    targetLang: "en",
    complete: async () => {
      called = true;
      return JSON.stringify({ spoken: "nope" });
    },
  });
  assert.ok(result);
  assert.equal(called, false);
  assert.equal(result.spoken, "git status");
  assert.equal(result.written, "git status");
});

test("engine: executeModeRunner compiles the spec prompt and preserves dropped code tokens", async () => {
  const spec = getPresetLoadout("spec");
  assert.ok(spec);
  let systemPrompt = "";
  const complete: StreamingCompleter = async (system) => {
    systemPrompt = system;
    return JSON.stringify({ spec: "Refactor the auth module for performance.", vocab: "memoize (缓存)" });
  };

  const candidates = await executeModeRunner("Refactor `src/auth.ts` to use `useMemo`", spec, { complete });
  assert.equal(candidates.length, 2);
  assert.equal(candidates[0].id, "spec");
  assert.equal(candidates[0].label, "Spec");
  assert.equal(candidates[0].content, "Refactor the auth module for performance. (`src/auth.ts`, `useMemo`)");
  assert.equal(candidates[0].vocab, "memoize (缓存)");
  assert.deepEqual(candidates[1], { id: "vocab", label: "Arch Terms", content: "memoize (缓存)" });
  assert.match(systemPrompt, /structured specification/);
  assert.match(systemPrompt, /Japanese/);
  assert.match(systemPrompt, /"spec" \(Spec\)/);
});

test("engine: executeModeRunner supports custom preset loadouts and caches candidate lists", async () => {
  const commit = getPresetLoadout("commit");
  assert.ok(commit);
  let calls = 0;
  let systemPrompt = "";
  const complete: StreamingCompleter = async (system) => {
    calls++;
    systemPrompt = system;
    return JSON.stringify({ commit: "fix(auth): handle token expiry", vocab: "expiry (过期)" });
  };

  const first = await executeModeRunner("fix login timeout", commit, { complete });
  const second = await executeModeRunner("fix login timeout", commit, { complete });
  assert.equal(calls, 1);
  assert.deepEqual(second, first);
  assert.equal(first[0].id, "commit");
  assert.equal(first[0].label, "Commit");
  assert.equal(first[0].vocab, "expiry (过期)");
  assert.match(systemPrompt, /Conventional Commits/);

  const extra = await executeModeRunner("fix login timeout", commit, {
    complete,
    extraContext: "Auth uses JWT cookies.",
  });
  assert.equal(calls, 2);
  assert.equal(extra[0].id, "commit");
  assert.match(systemPrompt, /Auth uses JWT cookies\./);

  const empty = await executeModeRunner("   ", commit, { complete });
  assert.deepEqual(empty, []);
  assert.equal(calls, 2);
});

test("engine: executeModeRunner falls back to prose output with code tokens restored", async () => {
  const spec = getPresetLoadout("spec");
  assert.ok(spec);
  const candidates = await executeModeRunner("Refactor `a.ts` now", spec, {
    complete: async () => "Implement the refactor now.",
  });
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].id, "spec");
  assert.equal(candidates[0].content, "Implement the refactor now. (`a.ts`)");
});

test("completer: fast stays inside the anchor provider and only downgrades to cheaper or lightweight siblings", () => {
  const anchor = fakeModel("openai", "gpt-4o", { name: "GPT-4o", cost: { input: 5, output: 15 } });
  const mini = fakeModel("openai", "gpt-4o-mini", { name: "GPT-4o mini", cost: { input: 1, output: 2 } });
  const haiku = fakeModel("anthropic", "claude-haiku", { name: "Claude Haiku", cost: { input: 0.1, output: 0.2 } });

  const fast = resolveTargetModelDetails(makeContext({ models: [anchor, mini, haiku], model: anchor }), "fast");
  assert.equal(fast.strategy, "fast");
  assert.equal(fast.label, "openai/gpt-4o-mini");
  assert.equal(fast.model?.provider, "openai");
  assert.equal(fast.model?.id, "gpt-4o-mini");
  assert.equal(fast.missingReason, undefined);

  const auto = resolveTargetModelDetails(makeContext({ models: [anchor, mini, haiku], model: anchor }), "auto");
  assert.equal(auto.model?.id, "gpt-4o-mini");

  const onlyOtherProvider = resolveTargetModelDetails(makeContext({ models: [anchor, haiku], model: anchor }), "fast");
  assert.equal(onlyOtherProvider.model?.id, "gpt-4o");

  const pricierSibling = fakeModel("openai", "gpt-4o-pro", { cost: { input: 10, output: 30 } });
  const higherCost = resolveTargetModelDetails(makeContext({ models: [anchor, pricierSibling], model: anchor }), "fast");
  assert.equal(higherCost.model?.id, "gpt-4o");

  const unknownAnchor = fakeModel("openai", "gpt-4o");
  const unknownSibling = fakeModel("openai", "gpt-4-turbo");
  const unknown = resolveTargetModelDetails(makeContext({ models: [unknownAnchor, unknownSibling], model: unknownAnchor }), "fast");
  assert.equal(unknown.model?.id, "gpt-4o");

  const standard = fakeModel("openai", "gpt-4o", { cost: { input: 1, output: 1 } });
  const light = fakeModel("openai", "gpt-4o-fast", { cost: { input: 1, output: 1 } });
  const tie = resolveTargetModelDetails(makeContext({ models: [standard, light], model: standard }), "fast");
  assert.equal(tie.model?.id, "gpt-4o-fast");
});

test("completer: fast honors scopedModels, settings anchors, and empty catalogues", () => {
  const anchor = fakeModel("openai", "gpt-4o", { cost: { input: 5, output: 15 } });
  const mini = fakeModel("openai", "gpt-4o-mini", { cost: { input: 1, output: 2 } });
  const old = fakeModel("openai", "gpt-3.5-turbo", { cost: { input: 0.5, output: 0.5 } });

  const scoped = resolveTargetModelDetails(
    makeContext({ models: [anchor, mini, old], model: anchor, scopedModels: [{ model: mini }] }),
    "fast"
  );
  assert.equal(scoped.model?.id, "gpt-4o-mini");

  const byProviderAndId = resolveTargetModelDetails(makeContext({ models: [anchor, mini] }), "fast", {
    defaultProvider: "openai",
    defaultModel: "gpt-4o",
  });
  assert.equal(byProviderAndId.strategy, "fast");
  assert.equal(byProviderAndId.model?.id, "gpt-4o-mini");

  const byQualifiedId = resolveTargetModelDetails(makeContext({ models: [anchor, mini] }), "fast", {
    defaultModel: "openai/gpt-4o",
  });
  assert.equal(byQualifiedId.model?.id, "gpt-4o-mini");

  const noAnchor = resolveTargetModelDetails(makeContext({ models: [old, mini] }), "fast");
  assert.equal(noAnchor.model?.id, "gpt-3.5-turbo");

  const empty = resolveTargetModelDetails(makeContext({ models: [] }), "fast");
  assert.equal(empty.model, undefined);
  assert.match(String(empty.missingReason), /No chat models/);
});

test("completer: session follows the live model and pinned ids resolve or report misses", () => {
  const anchor = fakeModel("openai", "gpt-4o", { cost: { input: 5, output: 15 } });
  const live = fakeModel("anthropic", "claude-sonnet", { cost: { input: 3, output: 15 } });
  const ctx = makeContext({ models: [anchor, live], model: live });

  const session = resolveTargetModelDetails(ctx, "session");
  assert.equal(session.strategy, "session");
  assert.equal(session.model, live);
  assert.equal(session.label, "anthropic/claude-sonnet");

  const pinnedByLabel = resolveTargetModelDetails(ctx, "openai/gpt-4o");
  assert.equal(pinnedByLabel.strategy, "pinned");
  assert.equal(pinnedByLabel.model, anchor);

  const pinnedById = resolveTargetModelDetails(ctx, "claude-sonnet");
  assert.equal(pinnedById.model, live);

  const missing = resolveTargetModelDetails(ctx, "openai/gpt-5-ghost");
  assert.equal(missing.model, undefined);
  assert.equal(missing.strategy, "pinned");
  assert.match(String(missing.missingReason), /not available/);

  const missingById = resolveTargetModelDetails(ctx, "gpt-9-ghost");
  assert.equal(missingById.model, undefined);
  assert.match(String(missingById.missingReason), /not available/);
});

test("completer: listSelectableModels ranks same-provider models first with formatted costs", () => {
  const anchor = fakeModel("openai", "gpt-4o", { name: "GPT-4o", cost: { input: 5, output: 15 } });
  const mini = fakeModel("openai", "gpt-4o-mini", { name: "GPT-4o mini", cost: { input: 1, output: 2 } });
  const haiku = fakeModel("anthropic", "claude-haiku", { cost: { input: 0.1, output: 0.2 } });

  const entries = listSelectableModels(makeContext({ models: [haiku, anchor, mini], model: anchor }));
  assert.deepEqual(entries.map((entry) => entry.id), ["openai/gpt-4o-mini", "openai/gpt-4o", "anthropic/claude-haiku"]);
  assert.deepEqual(entries.map((entry) => entry.sameProvider), [true, true, false]);
  assert.deepEqual(entries.map((entry) => entry.isAnchor), [false, true, false]);
  assert.equal(entries[0].modelId, "gpt-4o-mini");
  assert.equal(entries[0].name, "GPT-4o mini");
  assert.equal(entries[0].costHint, "$1.00/$2.00");
  assert.equal(entries[1].costHint, "$5.00/$15.00");
  assert.equal(entries[2].costHint, "$0.10/$0.20");

  const unknown = listSelectableModels(makeContext({ models: [fakeModel("local", "mystery")] }));
  assert.equal(unknown.length, 1);
  assert.equal(unknown[0].costHint, "$?/$?");
  assert.equal(unknown[0].name, "mystery");
  assert.equal(unknown[0].sameProvider, false);
  assert.equal(unknown[0].isAnchor, false);
});

test("completer: createModelCompleter defaults reasoning to off and maps thinking capabilities", async () => {
  const defaultModel = fakeModel("openai", "gpt-4o", {
    reasoning: true,
    thinkingLevelMap: { off: "off", minimal: "minimal", low: "low" },
    cost: { input: 5, output: 15 },
  });
  const defaultCalls: Array<Record<string, any>> = [];
  const defaultCompleter = createModelCompleter(
    () => streamingContext([defaultModel], defaultModel, (_target, requestOptions) => defaultCalls.push(requestOptions)),
    { selectedModel: "session" }
  );
  const text = await defaultCompleter("system", "user");
  assert.match(text, /"spoken":"ok"/);
  assert.equal("reasoning" in defaultCalls[0], false);
  assert.equal(defaultCalls[0].maxTokens, 2200);

  const minimalModel = fakeModel("openai", "gpt-4o", {
    reasoning: true,
    thinkingLevelMap: { off: null, minimal: "minimal" },
  });
  const minimalCalls: Array<Record<string, any>> = [];
  await createModelCompleter(
    () => streamingContext([minimalModel], minimalModel, (_target, requestOptions) => minimalCalls.push(requestOptions)),
    { selectedModel: "session" }
  )("system", "user");
  assert.equal(minimalCalls[0].reasoning, "minimal");

  const omittedModel = fakeModel("openai", "gpt-4o", {
    reasoning: true,
    thinkingLevelMap: { off: null, minimal: null },
  });
  const omittedCalls: Array<Record<string, any>> = [];
  await createModelCompleter(
    () => streamingContext([omittedModel], omittedModel, (_target, requestOptions) => omittedCalls.push(requestOptions)),
    { selectedModel: "session" }
  )("system", "user");
  assert.equal("reasoning" in omittedCalls[0], false);

  const plainModel = fakeModel("openai", "gpt-4o");
  const plainCalls: Array<Record<string, any>> = [];
  await createModelCompleter(
    () => streamingContext([plainModel], plainModel, (_target, requestOptions) => plainCalls.push(requestOptions)),
    { selectedModel: "session" }
  )("system", "user");
  assert.equal("reasoning" in plainCalls[0], false);

  const highCalls: Array<Record<string, any>> = [];
  await createModelCompleter(
    () =>
      streamingContext(
        [defaultModel],
        defaultModel,
        (_target, requestOptions) => highCalls.push(requestOptions)
      ),
    { selectedModel: "session", reasoning: "high" }
  )("system", "user");
  assert.equal(highCalls[0].reasoning, "high");
  assert.equal(highCalls[0].maxTokens, 4096);
});

test("completer: createModelCompleter reports a missing pinned model and skips streaming", async () => {
  const target = fakeModel("openai", "gpt-4o", { cost: { input: 5, output: 15 } });
  let streamed = 0;
  const reasons: string[] = [];
  const ctx = streamingContext([target], target, () => {
    streamed++;
  });
  const completer = createModelCompleter(() => ctx, {
    selectedModel: "openai/gpt-9-ghost",
    onModelMissing: (reason) => reasons.push(reason),
  });

  const text = await completer("system", "user");
  assert.equal(text, "");
  assert.equal(streamed, 0);
  assert.equal(reasons.length, 1);
  assert.match(reasons[0], /not available/);
});

test("engine: generateModeDraft parses a flat mode payload from the model", async () => {
  const draft = await generateModeDraft("Turn raw commits into release notes", {
    complete: async () =>
      `\`\`\`json\n${JSON.stringify({
        id: "Release Notes",
        name: "Release Notes",
        description: "Summarize raw commits for users.",
        prompt: "Write release notes in ${targetLang}.",
        delivery: "clipboard",
        includeGitDiff: true,
        avoid: ["seamless", " robust "],
        vocab: false,
      })}\n\`\`\``,
  });
  assert.equal(draft.id, "release-notes");
  assert.equal(draft.name, "Release Notes");
  assert.equal(draft.description, "Summarize raw commits for users.");
  assert.equal(draft.prompt, "Write release notes in ${targetLang}.");
  assert.equal(draft.delivery, "clipboard");
  assert.equal(draft.includeGitDiff, true);
  assert.deepEqual(draft.avoid, ["seamless", "robust"]);
  assert.equal(draft.vocab, false);
});

test("engine: generateModeDraft falls back deterministically when the completer fails", async () => {
  const commit = await generateModeDraft("Draft commit messages from the staged diff", { complete: async () => "" });
  assert.equal(commit.delivery, "clipboard");
  assert.equal(commit.prompt, "Draft commit messages from the staged diff");
  assert.equal(commit.description, "Draft commit messages from the staged diff");
  assert.match(commit.id, /^[a-z0-9][a-z0-9-]*$/);
  assert.deepEqual(commit.avoid, []);
  assert.equal(commit.vocab, false);
  assert.equal(commit.includeGitDiff, false);

  const pr = await generateModeDraft("Write pull request notes for reviewers", { complete: async () => "not json" });
  assert.equal(pr.delivery, "clipboard");

  const email = await generateModeDraft("Rewrite this email for my manager", {
    complete: async () => {
      throw new Error("provider offline");
    },
  });
  assert.equal(email.delivery, "clipboard");

  const learn = await generateModeDraft("Explain grammar and vocabulary in this sentence", {
    complete: async () => "Sure! Here is a mode.",
  });
  assert.equal(learn.delivery, "hud");

  const polish = await generateModeDraft("Polish this paragraph for clarity", { complete: async () => "noise" });
  assert.equal(polish.delivery, "editor");
  const polishAgain = await generateModeDraft("Polish this paragraph for clarity", { complete: async () => "noise" });
  assert.deepEqual(polishAgain, polish);

  let called = false;
  const empty = await generateModeDraft("   ", {
    complete: async () => {
      called = true;
      return "{}";
    },
  });
  assert.equal(called, false);
  assert.equal(empty.id, "custom-mode");
  assert.equal(empty.name, "Custom mode");
  assert.equal(empty.delivery, "editor");
});

test("engine: translateCore requests off reasoning by default and honors overrides", async () => {
  const seen: Array<string | undefined> = [];
  const complete: StreamingCompleter = async (_system, _user, _signal, opts) => {
    seen.push(opts?.reasoning);
    return JSON.stringify({ spoken: "hello" });
  };

  await translateCore("默认推理", { sourceLang: "zh", targetLang: "en", complete, useCache: false });
  await translateCore("覆盖推理", { sourceLang: "zh", targetLang: "en", complete, reasoning: "high", useCache: false });

  assert.deepEqual(seen, ["off", "high"]);
});

test("engine: executeModeRunner uses mode reasoning defaults and override fallbacks", async () => {
  const seen: Array<string | undefined> = [];
  const complete: StreamingCompleter = async (_system, _user, _signal, opts) => {
    seen.push(opts?.reasoning);
    return JSON.stringify({
      spec: "Spec output.",
      commit: "fix: output",
      post: "Post output.",
      answer: "Answer output.",
    });
  };

  const spec = getPresetLoadout("spec");
  const commit = getPresetLoadout("commit");
  const yap = getPresetLoadout("yap");
  assert.ok(spec && commit && yap);

  const custom: CustomModeConfig = {
    id: "custom-reasoning",
    name: "Custom Reasoning",
    flow: "custom",
    systemPrompt: "Be brief.",
    slots: [{ id: "answer", label: "Answer", role: "rewrite", instruction: "Answer." }],
  };

  await executeModeRunner("spec reasoning check", spec, { complete });
  await executeModeRunner("commit reasoning check", commit, { complete });
  await executeModeRunner("yap reasoning check", yap, { complete });
  await executeModeRunner("custom reasoning check", custom, { complete });
  await executeModeRunner("custom reasoning override", custom, { complete, reasoning: "medium" });

  assert.deepEqual(seen, ["low", "off", "off", "off", "medium"]);
});

test("engine: translateCore cache keys include reasoning and slot instructions", async () => {
  let calls = 0;
  const complete: StreamingCompleter = async () => {
    calls++;
    return JSON.stringify({ spoken: `call ${calls}` });
  };
  const text = "缓存推理级别";

  const off = await translateCore(text, { sourceLang: "zh", targetLang: "en", complete });
  assert.equal(calls, 1);
  assert.equal(off?.cached, false);

  const high = await translateCore(text, { sourceLang: "zh", targetLang: "en", complete, reasoning: "high" });
  assert.equal(calls, 2, "a different reasoning level must not reuse the off-reasoning cache entry");
  assert.equal(high?.cached, false);

  const slotA = await translateCore(text, {
    sourceLang: "zh",
    targetLang: "en",
    complete,
    slots: [{ id: "rewrite", label: "Rewrite", role: "rewrite", instruction: "Instruction A.", enabled: true }],
  });
  assert.equal(calls, 3);
  assert.equal(slotA?.cached, false);

  const slotB = await translateCore(text, {
    sourceLang: "zh",
    targetLang: "en",
    complete,
    slots: [{ id: "rewrite", label: "Rewrite", role: "rewrite", instruction: "Instruction B.", enabled: true }],
  });
  assert.equal(calls, 4, "edited slot instructions must invalidate the cached result");
  assert.equal(slotB?.cached, false);
});

test("engine: executeModeRunner cache keys include reasoning and edited mode prompts", async () => {
  let calls = 0;
  const seen: Array<string | undefined> = [];
  const complete: StreamingCompleter = async (_system, _user, _signal, opts) => {
    calls++;
    seen.push(opts?.reasoning);
    return JSON.stringify({ commit: "fix(cache): key reasoning", rewrite: "Rewrite output." });
  };
  const commit = getPresetLoadout("commit");
  assert.ok(commit);

  const commitOff = await executeModeRunner("缓存这个模式", commit, { complete });
  const commitHigh = await executeModeRunner("缓存这个模式", commit, { complete, reasoning: "high" });
  assert.equal(calls, 2, "executeModeRunner must not reuse an off-reasoning cache entry for a high-reasoning run");
  assert.equal(commitHigh[0]?.id, "commit");
  assert.deepEqual(commitOff.map((c) => c.id), ["commit"]);

  const flat: CustomModeConfig = {
    id: "flat-cache",
    name: "Flat Cache",
    delivery: "editor",
    prompt: "First instruction.",
  };
  await executeModeRunner("缓存这个提示", flat, { complete });
  await executeModeRunner("缓存这个提示", { ...flat, prompt: "Second instruction." }, { complete });
  assert.equal(calls, 4, "editing a flat mode prompt must invalidate the cached candidate list");
  assert.deepEqual(seen, ["off", "high", "off", "off"]);
});

test("engine: executeModeRunner lets overrides.reasoning win when the mode pins off", async () => {
  const seen: Array<string | undefined> = [];
  const complete: StreamingCompleter = async (_system, _user, _signal, opts) => {
    seen.push(opts?.reasoning);
    return JSON.stringify({ commit: "fix(reasoning): honor override" });
  };
  const commit = getPresetLoadout("commit");
  assert.ok(commit);
  assert.equal(commit.reasoning, "off");

  await executeModeRunner("覆盖关闭模式", commit, { complete, reasoning: "high" });
  assert.deepEqual(seen, ["high"], "an explicit override must beat a mode pinned to off");
});
