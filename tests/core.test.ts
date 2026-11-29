import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getHudLabels, normalizeLangCode, resolveLanguageName, SUPPORTED_LANG_CODES } from "../src/languages.js";
import {
  PRESET_LOADOUTS,
  addCustomMode,
  buildStreamingResult,
  getDefaultFactoryModes,
  getPresetLoadout,
  parseEditableModeInput,
  parsePartialJsonFields,
  pickPrimaryContent,
  removeCustomMode,
  resolveDeliveryDefaults,
  resolveModeRuntime,
  toEditableModeView,
  toggleCustomMode,
  updateCustomMode,
} from "../src/modes.js";
import {
  DEFAULT_KILL_LIST,
  buildModeGeneratorPrompt,
  buildSystemPrompt,
  compileKillListInstruction,
  compileModeSystemPrompt,
  interpolatePromptVariables,
} from "../src/prompts.js";
import {
  getPiAgentDir,
  isTestEnvironment,
  loadUserLingualConfig,
  normalizeActiveModeId,
  normalizeLingualModeInput,
  normalizeSelectedModel,
  resolveModesFromConfig,
  saveUserLingualConfig,
} from "../src/config.js";
import { LingualLruCache } from "../src/cache.js";
import type { CustomModeConfig } from "../src/types.js";

const customMode = (id: string, overrides: Partial<CustomModeConfig> = {}): CustomModeConfig => ({
  id,
  name: id,
  flow: "translate",
  action: "transform",
  hud: "preview",
  ...overrides,
});

test("languages: normalizes aliases and resolves English display names", () => {
  assert.equal(normalizeLangCode("CN"), "zh");
  assert.equal(normalizeLangCode("zh_CN"), "zh");
  assert.equal(normalizeLangCode("jp"), "ja");
  assert.equal(normalizeLangCode("zh-tw"), "tw");
  assert.equal(normalizeLangCode(""), "en");
  assert.equal(normalizeLangCode("xx-YY"), "xx");
  assert.equal(resolveLanguageName("cn"), "Chinese (Simplified)");
  assert.equal(resolveLanguageName("tw"), "Chinese (Traditional)");
  assert.equal(resolveLanguageName("zzz"), "ZZZ");
  assert.ok(SUPPORTED_LANG_CODES.includes("ja"));
});

test("languages: HUD labels stay English chrome while the title tracks the pair", () => {
  assert.deepEqual(getHudLabels("zh", "en"), {
    hudTitle: "zh ⇄ en",
    spoken: "Spoken",
    written: "Written",
    vocab: "Vocab",
    original: "Original",
    loading: "Translating...",
  });
  assert.equal(getHudLabels().hudTitle, "en ⇄ ja");
  assert.equal(getHudLabels("en", "en").spoken, "Spoken");
});

test("modes: factory companion and direct modes carry distinct action, HUD, and slots", () => {
  const modes = getDefaultFactoryModes("zh");
  assert.deepEqual(modes.map((m) => m.id), ["companion", "direct"]);

  const companion = modes.find((m) => m.id === "companion");
  const direct = modes.find((m) => m.id === "direct");
  assert.ok(companion && direct);
  assert.equal(companion.action, "pass-through");
  assert.equal(companion.hud, "tree");
  assert.equal(direct.action, "transform");
  assert.equal(direct.hud, "preview");
  assert.ok(companion.slots?.some((s) => s.id === "spoken" && s.role === "translation"));
  assert.ok(direct.slots?.some((s) => s.id === "direct" && s.role === "rewrite"));
  assert.match(String(direct.slots?.[0]?.instruction), /\$\{targetLang\}/);
  assert.match(String(direct.slots?.[0]?.instruction), /\$\{sourceLang\}/);
});

test("modes: preset loadouts expose transform action, HUD, vocab slots, and curated kill lists", () => {
  assert.deepEqual(Object.keys(PRESET_LOADOUTS).sort(), ["commit", "oss", "spec", "yap"]);
  for (const [id, definition] of Object.entries(PRESET_LOADOUTS)) {
    assert.equal(definition.id, id);
    const mode = definition.loadout("en", "en");
    assert.equal(mode.id, id);
    assert.equal(mode.action, "transform");
    assert.equal(mode.enabled, true);
    assert.ok(mode.slots && mode.slots.length >= 2);
    assert.ok(mode.slots.some((s) => s.role === "vocab"));
    assert.ok((mode.killList?.length ?? 0) > 0);
  }

  const spec = PRESET_LOADOUTS.spec.loadout();
  assert.ok(spec.killList?.includes("delve"));
  const commit = PRESET_LOADOUTS.commit.loadout();
  assert.equal(commit.target, "clipboard");
  assert.equal(commit.contextAware, true);
  const yap = PRESET_LOADOUTS.yap.loadout();
  assert.ok(yap.killList?.includes("Excited to announce"));
  assert.equal(yap.hud, "tree");
});

test("modes: getPresetLoadout resolves factories, presets case-insensitively, and rejects unknown ids", () => {
  const companion = getPresetLoadout("companion");
  assert.ok(companion);
  assert.equal(companion.id, "companion");
  assert.equal(companion.enabled, true);
  assert.equal(companion.action, "pass-through");

  const direct = getPresetLoadout(" DIRECT ");
  assert.ok(direct);
  assert.equal(direct.id, "direct");
  assert.equal(direct.action, "transform");

  assert.equal(getPresetLoadout("SPEC")?.id, "spec");
  assert.equal(getPresetLoadout("nope"), null);
  assert.equal(getPresetLoadout(""), null);
});

test("modes: custom mode CRUD merges duplicates, removes, toggles, and protects ids on update", () => {
  const added = addCustomMode([customMode("alpha", { name: "Alpha" })], customMode("beta", { name: "Beta" }));
  assert.deepEqual(added.map((m) => m.id), ["alpha", "beta"]);

  const merged = addCustomMode(added, customMode("alpha", { name: "Alpha v2", killList: ["seamless"] }));
  assert.equal(merged.length, 2);
  assert.equal(merged[0].name, "Alpha v2");
  assert.deepEqual(merged[0].killList, ["seamless"]);
  assert.equal(merged[0].flow, "translate");

  assert.deepEqual(removeCustomMode(merged, "alpha").map((m) => m.id), ["beta"]);

  const toggledOff = toggleCustomMode(merged, "beta");
  assert.equal(toggledOff.find((m) => m.id === "beta")?.enabled, false);
  const toggledOn = toggleCustomMode(toggledOff, "beta");
  assert.equal(toggledOn.find((m) => m.id === "beta")?.enabled, true);

  const updated = updateCustomMode(merged, "beta", { id: "hijack", name: "Beta v2", hud: "none" });
  const betaAfter = updated.find((m) => m.id === "beta");
  assert.ok(betaAfter);
  assert.equal(betaAfter.name, "Beta v2");
  assert.equal(betaAfter.hud, "none");
  assert.equal(updated.some((m) => m.id === "hijack"), false);
});

test("modes: resolveModeRuntime normalizes flow, languages, kill lists, and slot roles", () => {
  const custom = customMode("coach", {
    flow: "custom",
    inputLang: "zh",
    outputLang: "ja",
    explainLang: "en",
    target: "clipboard",
    hud: "tree",
    killList: ["seamless", " synergy "],
    rules: ["Be terse.", ""],
    slots: [
      { id: "source", label: "Source", role: "source", instruction: "", enabled: true },
      { id: "answer", label: "Answer", instruction: "Answer in ${targetLang}.", enabled: true },
      { id: "off", label: "Off", role: "custom", instruction: "", enabled: false },
    ],
  });
  const runtime = resolveModeRuntime(custom, {
    sourceLang: "en",
    targetLang: "en",
    explainLang: "fr",
    globalKillList: ["delve", "seamless"],
  });
  assert.equal(runtime.flow, "custom");
  assert.equal(runtime.inputLang, "zh");
  assert.equal(runtime.outputLang, "ja");
  assert.equal(runtime.explainLang, "en");
  assert.equal(runtime.target, "clipboard");
  assert.equal(runtime.hud, "tree");
  assert.deepEqual(runtime.killList, ["delve", "seamless", "synergy"]);
  assert.deepEqual(runtime.slots.map((s) => s.id), ["source", "answer"]);
  assert.equal(runtime.slots[1].role, "rewrite");
  assert.deepEqual(runtime.rules, ["Be terse."]);

  const passThrough = resolveModeRuntime(
    customMode("plain", { action: "pass-through", hud: "tree", slots: undefined }),
    { sourceLang: "zh", targetLang: "en" }
  );
  assert.deepEqual(passThrough.slots.map((s) => s.id), ["source", "spoken", "written", "vocab"]);
  assert.deepEqual(passThrough.slots.map((s) => s.role), ["source", "translation", "translation", "vocab"]);
  assert.equal(passThrough.inputLang, "zh");
  assert.equal(passThrough.outputLang, "en");
  assert.equal(passThrough.explainLang, "zh");
  assert.equal(passThrough.target, "agent");

  const transform = resolveModeRuntime(customMode("compiler", { slots: undefined }), {
    sourceLang: "en",
    targetLang: "ja",
  });
  assert.deepEqual(transform.slots.map((s) => s.id), ["direct", "vocab"]);
});

test("modes: parsePartialJsonFields unescapes streamed values and blocks prototype keys", () => {
  const partial = parsePartialJsonFields('```json\n{"spoken": "hello\\nworld", "written": "a\\"b", "tail');
  assert.deepEqual(partial, { spoken: "hello\nworld", written: 'a"b' });

  const blocked = parsePartialJsonFields(
    '{"__proto__": "polluted", "constructor": "x", "prototype": "y", "safe": "ok"}'
  );
  assert.deepEqual(blocked, { safe: "ok" });
  assert.equal(Object.hasOwn(Object.prototype, "polluted"), false);
  assert.deepEqual(parsePartialJsonFields(""), {});
});

test("modes: buildStreamingResult and pickPrimaryContent surface live slot output", () => {
  const runtime = resolveModeRuntime(
    customMode("stream", { action: "pass-through", hud: "tree", slots: undefined }),
    { sourceLang: "zh", targetLang: "en" }
  );
  const partial = parsePartialJsonFields(
    '{"spoken": "Let us go.", "written": "Proceed.", "vocab": "go (走)", "spoken_meaning": "走吧"}'
  );
  const result = buildStreamingResult("走吧", partial, runtime);
  assert.ok(result);
  assert.equal(result.spoken, "Let us go.");
  assert.equal(result.written, "Proceed.");
  assert.equal(result.vocab, "go (走)");
  assert.equal(result.nativeSpoken, "走吧");
  assert.equal(result.modeId, "stream");
  assert.deepEqual(result.slots?.map((s) => [s.id, s.role]), [
    ["source", "source"],
    ["spoken", "translation"],
    ["written", "translation"],
    ["vocab", "vocab"],
  ]);
  assert.equal(result.slots?.[0].content, "走吧");
  assert.equal(buildStreamingResult("走吧", {}, runtime), null);

  const specRuntime = resolveModeRuntime(
    customMode("spec", { slots: [{ id: "spec", label: "Spec", role: "rewrite", instruction: "x" }] }),
    { sourceLang: "en", targetLang: "ja" }
  );
  assert.equal(buildStreamingResult("do it", { unrelated: "value" }, specRuntime), null);
  assert.equal(
    pickPrimaryContent({ original: "do it", slots: [{ id: "spec", label: "Spec", content: "  Do it.  " }] }, specRuntime),
    "Do it."
  );
  assert.equal(pickPrimaryContent({ original: "do it", spoken: "Spoken fallback" }, specRuntime), "Spoken fallback");
});

test("prompts: buildSystemPrompt compiles registers, JSON schema, code shield, and kill list", () => {
  const prompt = buildSystemPrompt("en", "ja", undefined, { killList: ["Seamless"] });
  assert.match(prompt, /elite bilingual developer language coach/);
  assert.match(prompt, /from native English into authentic Japanese/);
  assert.match(prompt, /"spoken" \(Spoken\)/);
  assert.match(prompt, /"written" \(Written\)/);
  assert.match(prompt, /"vocab" \(Vocab\)/);
  assert.match(prompt, /CODE & SYMBOL SHIELD/);
  assert.match(prompt, /"seamless"/);
  assert.match(prompt, /Strict JSON format/);
  assert.ok(DEFAULT_KILL_LIST.includes("delve"));
});

test("prompts: compileModeSystemPrompt honors presets, custom system prompts, rules, and context", () => {
  const spec = getPresetLoadout("spec");
  assert.ok(spec);
  const specPrompt = compileModeSystemPrompt(spec, { sourceLang: "en", targetLang: "ja" });
  assert.match(specPrompt, /structured specification/);
  assert.match(specPrompt, /Japanese/);
  assert.match(specPrompt, /"spec" \(Spec\)/);

  const companion = getPresetLoadout("companion");
  assert.ok(companion);
  const companionPrompt = compileModeSystemPrompt(companion, { sourceLang: "zh", targetLang: "en" });
  assert.match(companionPrompt, /elite bilingual developer language coach/);
  assert.match(companionPrompt, /native Chinese \(Simplified\) into authentic English/);

  const custom = customMode("coach", {
    flow: "custom",
    systemPrompt: "Speak ${targetLang} with ${sourceLang} engineers.",
    rules: ["Keep answers under 3 sentences."],
    slots: [{ id: "answer", label: "Answer", role: "rewrite", instruction: "Answer in ${targetLang}." }],
  });
  const customPrompt = compileModeSystemPrompt(custom, {
    sourceLang: "en",
    targetLang: "ja",
    extraContext: "Repository uses Typst.",
  });
  assert.match(customPrompt, /Speak Japanese with English engineers\./);
  assert.match(customPrompt, /USER SPECIFIED RULES/);
  assert.match(customPrompt, /Keep answers under 3 sentences\./);
  assert.match(customPrompt, /Repository uses Typst\./);
  assert.match(customPrompt, /"answer": "\.\.\."/);
});

test("prompts: interpolation resolves names/codes and kill lists merge deterministically", () => {
  assert.equal(
    interpolatePromptVariables("${sourceLang} -> ${targetLang} (${targetLangCode}/${explainLang})", {
      sourceLang: "cn",
      targetLang: "ja",
      explainLang: "fr",
    }),
    "Chinese (Simplified) -> Japanese (ja/French)"
  );
  const kill = compileKillListInstruction(["Seamless", "delve"], ["Delve", " synergy "]);
  assert.match(kill, /"delve"/);
  assert.match(kill, /"synergy"/);
  assert.match(kill, /"seamless"/);
  assert.ok(kill.indexOf('"delve"') < kill.indexOf('"synergy"'));
  assert.equal(compileKillListInstruction([], []), "");
});

test("prompts: English-to-Japanese compilation leaks zero Chinese characters", () => {
  const chinese = /[\u4e00-\u9fa5]/;
  const prompts = [buildSystemPrompt("en", "ja")];
  for (const mode of getDefaultFactoryModes("en")) {
    prompts.push(compileModeSystemPrompt(mode, { sourceLang: "en", targetLang: "ja" }));
  }
  for (const id of ["spec", "commit", "oss", "yap"]) {
    const mode = getPresetLoadout(id);
    assert.ok(mode);
    prompts.push(compileModeSystemPrompt(mode, { sourceLang: "en", targetLang: "ja" }));
  }
  for (const prompt of prompts) {
    assert.equal(chinese.test(prompt), false, prompt.slice(0, 80));
    assert.match(prompt, /Japanese/);
  }
});

test("config: normalizeLingualModeInput maps numeric, named, and off aliases", () => {
  for (const raw of ["1", "companion", "original", "learn"]) {
    assert.equal(normalizeLingualModeInput(raw), "companion", raw);
  }
  for (const raw of ["2", "DIRECT", "english", "rewrite"]) {
    assert.equal(normalizeLingualModeInput(raw), "direct", raw);
  }
  for (const raw of ["0", "off", "disable", "stop"]) {
    assert.equal(normalizeLingualModeInput(raw), "off", raw);
  }
  assert.equal(normalizeLingualModeInput("bogus"), null);
  assert.equal(normalizeLingualModeInput(undefined), null);
  assert.equal(normalizeLingualModeInput("  OFF  "), "off");
});

test("config: resolveModesFromConfig falls back to factories and backfills missing slots", () => {
  assert.deepEqual(resolveModesFromConfig({}).map((m) => m.id), ["companion", "direct"]);

  const declared = resolveModesFromConfig({
    sourceLang: "zh",
    modes: [
      customMode("t", { slots: undefined }),
      customMode("p", { action: "pass-through", slots: undefined }),
      customMode("kept", { slots: [{ id: "only", label: "Only", role: "rewrite", instruction: "x" }] }),
    ],
  });
  assert.deepEqual(declared.find((m) => m.id === "t")?.slots?.map((s) => s.id), ["direct", "vocab"]);
  assert.deepEqual(declared.find((m) => m.id === "p")?.slots?.map((s) => s.id), [
    "source",
    "spoken",
    "written",
    "vocab",
  ]);
  assert.deepEqual(declared.find((m) => m.id === "kept")?.slots?.map((s) => s.id), ["only"]);
});

test("config: normalizeActiveModeId resolves aliases, disabled modes, and off", () => {
  assert.equal(normalizeActiveModeId({ mode: "off" }), "off");
  assert.equal(normalizeActiveModeId({ activeModeId: "off" }), "off");
  assert.equal(normalizeActiveModeId({ mode: "2" }), "direct");
  assert.equal(normalizeActiveModeId({ activeModeId: "1" }), "companion");
  assert.equal(normalizeActiveModeId({}), "companion");

  const modes = [customMode("hidden", { enabled: false }), customMode("visible")];
  assert.equal(normalizeActiveModeId({}, modes), "visible");
  assert.equal(normalizeActiveModeId({ activeModeId: "hidden" }, modes), "visible");
  assert.equal(normalizeActiveModeId({ activeModeId: "ghost" }, modes), "visible");
});

test("config: test runs never persist to the host agent directory", () => {
  assert.equal(isTestEnvironment(), true);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lingual-config-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = tmp;
  try {
    assert.equal(getPiAgentDir(), tmp);
    saveUserLingualConfig({ sourceLang: "ja", targetLang: "en" });
    assert.deepEqual(fs.readdirSync(tmp), []);
    assert.equal(fs.existsSync(path.join(tmp, "lingual.json")), false);
    assert.deepEqual(loadUserLingualConfig(), {});
  } finally {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("cache: LRU evicts the least recently used entry and tracks hits/misses", () => {
  const cache = new LingualLruCache<string>(2);
  cache.set("a", "alpha");
  cache.set("b", "beta");
  assert.equal(cache.get("a"), "alpha");
  cache.set("c", "gamma");
  assert.equal(cache.get("b"), undefined);
  assert.equal(cache.get("a"), "alpha");
  assert.equal(cache.get("c"), "gamma");

  const stats = cache.getStats();
  assert.equal(stats.size, 2);
  assert.equal(stats.capacity, 2);
  assert.equal(stats.misses, 1);
  assert.ok(stats.hits >= 3);
});

test("cache: keys encode language pair and slots; oversized entries are refused", () => {
  const cache = new LingualLruCache<string>(3);
  assert.equal(LingualLruCache.buildKey("  hello  ", "zh", "en", "spoken,vocab"), "zh➔en[spoken,vocab]:hello");
  cache.set("k".repeat(300), "value");
  cache.set("big", "x".repeat(3000));
  assert.equal(cache.size, 0);

  cache.setCandidates("ck", [{ id: "spec" }]);
  assert.equal(cache.has("ck"), true);
  assert.deepEqual(cache.getCandidates("ck"), [{ id: "spec" }]);
  assert.equal(cache.getCandidates("missing"), undefined);

  cache.clear();
  assert.deepEqual(cache.getStats(), { hits: 0, misses: 0, size: 0, capacity: 3 });
  assert.equal(cache.has("ck"), false);
});

test("config: normalizeSelectedModel collapses auto/empty to fast and preserves pins", () => {
  assert.equal(normalizeSelectedModel(), "fast");
  assert.equal(normalizeSelectedModel(""), "fast");
  assert.equal(normalizeSelectedModel("   "), "fast");
  assert.equal(normalizeSelectedModel("auto"), "fast");
  assert.equal(normalizeSelectedModel("fast"), "fast");
  assert.equal(normalizeSelectedModel("  fast  "), "fast");
  assert.equal(normalizeSelectedModel("session"), "session");
  assert.equal(normalizeSelectedModel("provider/model"), "provider/model");
  assert.equal(normalizeSelectedModel("  provider/model  "), "provider/model");
});

test("modes: delivery defaults map hud, editor, and clipboard onto action/HUD/target", () => {
  assert.deepEqual(resolveDeliveryDefaults({ id: "h", name: "H", delivery: "hud" }), {
    action: "pass-through",
    hud: "tree",
    target: "agent",
  });
  assert.deepEqual(resolveDeliveryDefaults({ id: "e", name: "E", delivery: "editor" }), {
    action: "transform",
    hud: "preview",
    target: "agent",
  });
  assert.deepEqual(resolveDeliveryDefaults({ id: "c", name: "C", delivery: "clipboard" }), {
    action: "transform",
    hud: "tree",
    target: "clipboard",
  });
  assert.deepEqual(
    resolveDeliveryDefaults({ id: "o", name: "O", delivery: "clipboard", action: "pass-through", hud: "none", target: "agent" }),
    { action: "pass-through", hud: "none", target: "agent" }
  );
  assert.deepEqual(resolveDeliveryDefaults({ id: "n", name: "N" }), {
    action: "transform",
    hud: "tree",
    target: "agent",
  });
});

test("modes: flat prompt modes resolve through delivery, includeGitDiff, avoid, and vocab opt-out", () => {
  const hud = resolveModeRuntime(
    {
      id: "hud",
      name: "Hud",
      delivery: "hud",
      prompt: "Answer in ${targetLang}.",
      includeGitDiff: true,
      avoid: ["seamless"],
      vocab: false,
    },
    { sourceLang: "en", targetLang: "ja", explainLang: "en" }
  );
  assert.equal(hud.flow, "translate");
  assert.equal(hud.action, "pass-through");
  assert.equal(hud.hud, "tree");
  assert.equal(hud.target, "agent");
  assert.equal(hud.contextAware, true);
  assert.deepEqual(hud.killList, ["seamless"]);
  assert.deepEqual(hud.slots, [
    { id: "translation", label: "Translation", role: "translation", instruction: "Answer in ${targetLang}.", enabled: true },
  ]);

  const editor = resolveModeRuntime(
    { id: "editor", name: "Editor", delivery: "editor", prompt: "Rewrite it.", includeGitDiff: false },
    { sourceLang: "en", targetLang: "ja" }
  );
  assert.equal(editor.flow, "rewrite");
  assert.equal(editor.action, "transform");
  assert.equal(editor.hud, "preview");
  assert.equal(editor.target, "agent");
  assert.equal(editor.contextAware, false);
  assert.deepEqual(editor.slots.map((s) => [s.id, s.role]), [
    ["rewrite", "rewrite"],
    ["vocab", "vocab"],
  ]);

  const clipboard = resolveModeRuntime(
    { id: "clip", name: "Clip", delivery: "clipboard", prompt: "Produce commit text.", vocab: false },
    { sourceLang: "en", targetLang: "ja" }
  );
  assert.equal(clipboard.flow, "rewrite");
  assert.equal(clipboard.action, "transform");
  assert.equal(clipboard.hud, "tree");
  assert.equal(clipboard.target, "clipboard");
  assert.deepEqual(clipboard.slots.map((s) => s.id), ["rewrite"]);
});

test("modes: toEditableModeView flattens single-prompt modes and keeps rich slot modes", () => {
  const spec = getPresetLoadout("spec");
  assert.ok(spec);
  const flat = toEditableModeView(spec);
  assert.equal(flat.id, "spec");
  assert.equal(flat.delivery, "editor");
  assert.equal(flat.vocab, true);
  assert.equal(flat.includeGitDiff, false);
  assert.deepEqual(flat.avoid, spec.killList);
  assert.match(String(flat.prompt), /structured specification/);
  assert.equal("slots" in flat, false);

  const yap = getPresetLoadout("yap");
  assert.ok(yap);
  assert.equal(toEditableModeView(yap).delivery, "clipboard");

  const single = toEditableModeView({
    id: "ask",
    name: "Ask",
    delivery: "clipboard",
    prompt: "Answer tersely.",
    vocab: false,
  });
  assert.equal(single.prompt, "Answer tersely.");
  assert.equal(single.delivery, "clipboard");
  assert.equal(single.vocab, false);

  const rich = toEditableModeView(
    customMode("rich", {
      reasoning: "low",
      slots: [
        { id: "a", label: "A", role: "rewrite", instruction: "A." },
        { id: "b", label: "B", role: "rewrite", instruction: "B." },
      ],
    })
  );
  assert.equal(rich.flow, "translate");
  assert.equal(rich.action, "transform");
  assert.equal(rich.hud, "preview");
  assert.equal(rich.target, "agent");
  assert.equal(rich.reasoning, "low");
  assert.equal(rich.vocab, false);
  assert.ok(Array.isArray(rich.slots));
  assert.equal((rich.slots as unknown[]).length, 2);

  const empty = toEditableModeView({ id: "empty", name: "Empty" });
  assert.equal(empty.vocab, false);
  assert.deepEqual(empty.slots, []);
});

test("modes: toEditableModeView keeps reasoning on flattened single-prompt modes", () => {
  const spec = getPresetLoadout("spec");
  assert.ok(spec);
  const flat = toEditableModeView(spec);
  assert.equal("slots" in flat, false);
  assert.equal(flat.reasoning, "low");

  const flatCustom = toEditableModeView(
    customMode("flat-reasoning", {
      delivery: "editor",
      prompt: "Rewrite precisely.",
      reasoning: "medium",
    })
  );
  assert.equal(flatCustom.prompt, "Rewrite precisely.");
  assert.equal(flatCustom.reasoning, "medium");
  assert.equal("slots" in flatCustom, false);
});

test("modes: parseEditableModeInput accepts explicit translate/tree over delivery defaults", () => {
  const parsed = parseEditableModeInput(
    JSON.stringify({
      id: "explicit-route",
      name: "Explicit Route",
      prompt: "Explain it.",
      delivery: "editor",
      flow: "translate",
      hud: "tree",
    })
  );
  assert.equal(parsed.delivery, "editor");
  assert.equal(parsed.flow, "translate", "explicit flow must beat the editor delivery default");
  assert.equal(parsed.hud, "tree", "explicit hud must beat the editor delivery default");
  assert.equal(parsed.action, "transform");
  assert.equal(parsed.target, "agent");
});

test("modes: parseEditableModeInput preserves omitted existing metadata and drops stale flat slots on prompt edits", () => {
  const existing: CustomModeConfig = {
    id: "notes",
    name: "Notes",
    delivery: "editor",
    prompt: "Keep the original tone.",
    reasoning: "low",
    systemPrompt: "SYSTEM: stay terse.",
    rules: ["Never invent files."],
    killList: ["seamless"],
    inputLang: "zh",
    outputLang: "en",
    explainLang: "zh",
    enabled: true,
    slots: [
      { id: "rewrite", label: "Rewrite", role: "rewrite", instruction: "Keep the original tone.", enabled: true },
      { id: "vocab", label: "Vocab", role: "vocab", instruction: "Extract terms.", enabled: true },
    ],
  };
  const unchanged = { id: "notes", name: "Notes", prompt: "Keep the original tone.", delivery: "editor", vocab: true };

  const kept = parseEditableModeInput(JSON.stringify(unchanged), undefined, existing);
  assert.equal(kept.reasoning, "low");
  assert.equal(kept.systemPrompt, "SYSTEM: stay terse.");
  assert.deepEqual(kept.rules, ["Never invent files."]);
  assert.deepEqual(kept.killList, ["seamless"]);
  assert.equal(kept.inputLang, "zh");
  assert.equal(kept.outputLang, "en");
  assert.equal(kept.explainLang, "zh");
  assert.equal(kept.enabled, true);
  assert.deepEqual(kept.slots, existing.slots);

  const edited = parseEditableModeInput(
    JSON.stringify({ ...unchanged, prompt: "Rewrite with a calmer tone." }),
    undefined,
    existing
  );
  assert.equal(edited.prompt, "Rewrite with a calmer tone.");
  assert.equal(edited.slots, undefined, "edited flat prompts must not keep stale slot instructions");
  assert.equal(edited.reasoning, "low");
  assert.equal(edited.systemPrompt, "SYSTEM: stay terse.");
});

test("modes: parseEditableModeInput strips fences, applies delivery defaults, and validates", () => {
  const parsed = parseEditableModeInput(
    '```json\n{"id":"Review","name":"Code Review","prompt":"Review ${targetLang}.","delivery":"clipboard","includeGitDiff":true,"avoid":["hype"," "],"vocab":false,"reasoning":"low"}\n```'
  );
  assert.equal(parsed.id, "review");
  assert.equal(parsed.name, "Code Review");
  assert.equal(parsed.flow, "rewrite");
  assert.equal(parsed.action, "transform");
  assert.equal(parsed.hud, "tree");
  assert.equal(parsed.target, "clipboard");
  assert.equal(parsed.delivery, "clipboard");
  assert.equal(parsed.prompt, "Review ${targetLang}.");
  assert.equal(parsed.includeGitDiff, true);
  assert.deepEqual(parsed.avoid, ["hype"]);
  assert.equal(parsed.vocab, false);
  assert.equal(parsed.reasoning, "low");
  assert.equal(parsed.enabled, true);

  const fallback = parseEditableModeInput('{"id":"","name":"Fallback"}', "fallback-id");
  assert.equal(fallback.id, "fallback-id");

  const badDelivery = parseEditableModeInput('{"id":"x","name":"X","delivery":"email"}');
  assert.equal(badDelivery.delivery, undefined);
  assert.equal(badDelivery.flow, "translate");
  assert.equal(badDelivery.action, "transform");

  assert.throws(() => parseEditableModeInput("   "), /empty/);
  assert.throws(() => parseEditableModeInput("{broken"), /malformed/);
  assert.throws(() => parseEditableModeInput("[1,2]"), /single object/);
  assert.throws(() => parseEditableModeInput('{"name":"No Id"}'), /Mode id/);
  assert.throws(() => parseEditableModeInput('{"id":"bad id!","name":"X"}'), /Mode id/);
  assert.throws(() => parseEditableModeInput('{"id":"ok"}'), /name is required/);
});

test("config: resolveModesFromConfig preserves prompt modes and backfills only empty legacy modes", () => {
  const modes = resolveModesFromConfig({
    sourceLang: "en",
    modes: [
      { id: "prompted", name: "Prompted", prompt: "Answer in ${targetLang}.", delivery: "editor", enabled: true },
      { id: "system", name: "System", systemPrompt: "Be terse.", enabled: true },
      { id: "legacy", name: "Legacy", enabled: true },
      { id: "pass", name: "Pass", action: "pass-through", enabled: true },
    ],
  });
  assert.deepEqual(modes.map((m) => m.id), ["prompted", "system", "legacy", "pass"]);

  assert.equal(modes[0].prompt, "Answer in ${targetLang}.");
  assert.equal(modes[0].slots, undefined);
  assert.equal(modes[0].delivery, "editor");

  assert.equal(modes[1].systemPrompt, "Be terse.");
  assert.equal(modes[1].slots, undefined);

  assert.deepEqual(modes[2].slots?.map((s) => s.id), ["direct", "vocab"]);
  assert.deepEqual(modes[3].slots?.map((s) => s.id), ["source", "spoken", "written", "vocab"]);
});

test("modes: factory and preset reasoning defaults stay off except the spec compiler", () => {
  for (const mode of getDefaultFactoryModes("en")) {
    assert.equal(mode.reasoning, "off", mode.id);
  }
  for (const id of ["companion", "direct", "commit", "oss", "yap"]) {
    assert.equal(getPresetLoadout(id)?.reasoning, "off", id);
  }
  assert.equal(getPresetLoadout("spec")?.reasoning, "low");
});

test("prompts: buildModeGeneratorPrompt emits the flat schema without Chinese leakage", () => {
  const chinese = /[\u4e00-\u9fa5]/;
  const prompt = buildModeGeneratorPrompt("Turn diffs into commit messages", {
    sourceLang: "en",
    targetLang: "ja",
    explainLang: "en",
  });
  assert.match(prompt, /\{"id":"kebab-case-id"/);
  assert.match(prompt, /"delivery":"hud"/);
  assert.match(prompt, /"includeGitDiff":false/);
  assert.match(prompt, /"avoid":\[\]/);
  assert.match(prompt, /"vocab":true/);
  assert.match(prompt, /Japanese/);
  assert.match(prompt, /English/);
  assert.match(prompt, /Turn diffs into commit messages/);
  assert.equal(chinese.test(prompt), false);
});
