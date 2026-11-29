import type { CustomModeConfig, LingualConfig, LingualResult, ModeDelivery, PromptCandidate, ReasoningEffort, SlotConfig, SlotResult, TranslationPayload } from "./types.js";
import { formatTerminalAnnotation } from "./layout/card.js";
import { getHudLabels, resolveLanguageName } from "./languages.js";
import { ensureCodeTokensPreserved } from "./sanitizer.js";
import { isNonEnglish, shouldShieldBypass } from "./shield.js";
import { LingualLruCache, globalLingualCache } from "./cache.js";
import { buildSystemPrompt, buildModeGeneratorPrompt, compileModeSystemPrompt } from "./prompts.js";
import { loadUserLingualConfig } from "./config.js";
import { resolveModeRuntime } from "./modes.js";

export { compileModeSystemPrompt };

export const DEFAULT_CONFIG: LingualConfig = {
  endpoint: process.env.LINGUAL_ENDPOINT || "", apiKey: process.env.LINGUAL_API_KEY || "",
  model: process.env.LINGUAL_MODEL || "", selectedModel: "fast", mode: "direct", sourceLang: "en", targetLang: "ja", temperature: 0.2, timeoutMs: 30000,
};

export const MAX_TRANSLATION_CHARS = 2500;
export const MAX_TRANSLATION_LINES = 30;
export const BLOCKED_JSON_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export function toCleanString(val: unknown): string {
  if (typeof val === "string") return val.trim();
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  if (Array.isArray(val)) return val.map(toCleanString).filter(Boolean).join(" · ");
  return "";
}

function extractBalancedJsonObject(input: string): string | null {
  const start = input.indexOf("{");
  if (start === -1) return null;
  let depth = 0, inString = false, escaped = false;
  for (let i = start; i < input.length; i++) {
    const ch = input[i];
    if (inString) {
      if (escaped) { escaped = false; continue; }
      if (ch === "\\") { escaped = true; continue; }
      if (ch === "\"") inString = false;
      continue;
    }
    if (ch === "\"") { inString = true; continue; }
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return input.slice(start, i + 1);
    }
  }
  return null;
}

export function repairAndParseJsonObject(raw: string): Record<string, any> | null {
  try {
    if (!raw || typeof raw !== "string" || raw.length > 32_768) return null;
    const stripped = raw.replace(/<(?:think|thought)>[\s\S]*?<\/(?:think|thought)>/gi, "").trim();
    const tryParse = (candidate: string): Record<string, any> | null => {
      try {
        const first = candidate.indexOf("{"), last = candidate.lastIndexOf("}");
        if (first === -1 || last <= first) return null;
        const jsonSubstr = candidate.slice(first, last + 1);
        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(jsonSubstr);
        } catch {
          const repaired = jsonSubstr
            .replace(/,\s*([}\]])/g, "$1")
            .replace(/("[a-zA-Z0-9_-]+"\s*:\s*")([\s\S]*?)("(?=\s*,\s*"|\s*\}))/g, (_m, prefix, content, suffix) =>
              prefix + content.replace(/(?<!\\)"/g, '\\"') + suffix
            );
          parsed = JSON.parse(repaired);
        }
        return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
      } catch {
        return null;
      }
    };
    const outerFence = stripped.match(/```(?:json|jsonc)?\s*([\s\S]*)\s*```/i);
    const innerFence = stripped.match(/```(?:json|jsonc)?\s*([\s\S]*?)\s*```/i);
    const balanced = extractBalancedJsonObject(stripped);
    return (
      (outerFence ? tryParse(outerFence[1].trim()) : null) ||
      (innerFence ? tryParse(innerFence[1].trim()) : null) ||
      (balanced ? tryParse(balanced) : null) ||
      tryParse(stripped)
    );
  } catch {
    return null;
  }
}

export function parseLlmResponse(raw: string): TranslationPayload | null {
  const parsed = repairAndParseJsonObject(raw);
  if (!parsed) return null;
  const spoken = toCleanString(parsed.spoken ?? parsed.casual ?? parsed.slot1);
  const written = toCleanString(parsed.written ?? parsed.academic ?? parsed.slot2);
  const vocab = toCleanString(parsed.vocab);
  const slots: SlotResult[] = [];
  for (const [key, value] of Object.entries(parsed)) {
    if (BLOCKED_JSON_KEYS.has(key) || key.endsWith("_meaning") || key === "summary") continue;
    const content = toCleanString(value);
    if (!content) continue;
    const role = key === "vocab" ? "vocab" : key === "spoken" || key === "written" ? "translation" : undefined;
    slots.push({ id: key, label: key, content, role });
  }
  if (!spoken && !written && !vocab && slots.length === 0) return null;
  return {
    spoken: spoken || undefined, written: written || undefined,
    nativeSpoken: toCleanString(parsed.spoken_meaning ?? parsed.spokenMeaning) || undefined,
    nativeWritten: toCleanString(parsed.written_meaning ?? parsed.writtenMeaning) || undefined,
    vocab: vocab || undefined, slots: slots.length > 0 ? slots : undefined,
  };
}

export function stripLingualAnnotation(annotatedText: string): { original: string; annotation: string } {
  if (!annotatedText) return { original: "", annotation: "" };
  const original: string[] = [];
  const annotation: string[] = [];
  for (const line of annotatedText.split("\n")) {
    const match = line.match(/\[([^\]]+)\]\s*(.*)$/);
    if (!match) continue;
    if (/^(?:original|source)$/i.test(match[1].trim())) original.push(match[2].trim());
    else annotation.push(line.trim());
  }
  if (original.length === 0) return { original: annotatedText.trim(), annotation: "" };
  return { original: original.join("\n").trim(), annotation: annotation.join("\n").trim() };
}

export function shouldTriggerTranslation(text: string, config?: Partial<LingualConfig>): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > MAX_TRANSLATION_CHARS) return false;
  if (trimmed.split(/\r?\n/).length > MAX_TRANSLATION_LINES) return false;
  if (/^#{1,6}\s/.test(trimmed) || trimmed.startsWith("---") || trimmed.startsWith("```")) return false;
  if (shouldShieldBypass(trimmed)) return false;
  const sourceLang = (config?.sourceLang || "en").toLowerCase().split("-")[0];
  if (["zh", "tw", "ja", "ko", "ru", "ar"].includes(sourceLang)) return isNonEnglish(trimmed);
  if (isNonEnglish(trimmed)) return true;
  return trimmed.split(/\s+/).length >= 2 && /[a-zA-Z]{2,}/.test(trimmed);
}

export function isDynamicLongInput(text: string, sourceLang = "en"): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  const norm = (sourceLang || "en").toLowerCase().split("-")[0];
  const isCjk = ["zh", "tw", "ja", "ko"].includes(norm) || /[\u3040-\u30ff\uac00-\ud7af\u4e00-\u9fff]/.test(trimmed);
  if (isCjk) {
    if (trimmed.length >= 45) return true;
    if ((trimmed.match(/[。！？；\n]/g) || []).length >= 2 && trimmed.length >= 30) return true;
  } else {
    if (trimmed.length >= 85) return true;
    if ((trimmed.match(/[.!?](\s+|$)|[\n;]/g) || []).length >= 2 && trimmed.length >= 50) return true;
  }
  return trimmed.length >= 85;
}

export function shouldInjectNativeReplyGuard(sourceLang?: string, targetLang?: string, replyInSourceLang?: boolean): boolean {
  if (!replyInSourceLang) return false;
  const source = (sourceLang || "en").toLowerCase().split("-")[0], target = (targetLang || "en").toLowerCase().split("-")[0];
  return source !== "en" && source !== target;
}

export function formatNativeReplyGuardHint(sourceLang?: string): string { return `\n\n(Please reply and explain in ${resolveLanguageName(sourceLang)}.)`; }

export async function executeLlmCompletion(systemPrompt: string, userText: string, config?: Partial<LingualConfig>): Promise<string> {
  const cfg: LingualConfig = { ...DEFAULT_CONFIG, ...config };
  const emit = (full: string): void => {
    try {
      cfg.onDelta?.(full);
    } catch {}
    try {
      cfg.onPartial?.(full);
    } catch {}
  };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), cfg.timeoutMs ?? 30000);
  const onAbort = () => controller.abort();
  if (cfg.signal) {
    if (cfg.signal.aborted) {
      clearTimeout(timer);
      return "";
    }
    cfg.signal.addEventListener("abort", onAbort, { once: true });
  }

  try {
    if (typeof cfg.complete === "function") {
      const completer = cfg.complete as unknown as (
        system: string,
        user: string,
        signal?: AbortSignal,
        opts?: { reasoning?: string; onDelta?: (full: string) => void }
      ) => Promise<string | null>;
      // Pi's completer understands "off"; raw HTTP OpenAI-compatible servers do not.
      return (await completer(systemPrompt, userText, controller.signal, { reasoning: cfg.reasoning ?? "off", onDelta: emit })) || "";
    }
    if (!cfg.endpoint) return "";
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;
    const body: Record<string, unknown> = {
      model: cfg.model || "gpt-4o-mini",
      messages: [{ role: "system", content: systemPrompt }, { role: "user", content: userText }],
    };
    if (cfg.reasoning && cfg.reasoning !== "off") body.reasoning = cfg.reasoning;
    else body.temperature = cfg.temperature ?? 0.2;
    const response = await fetch(cfg.endpoint, { method: "POST", headers, body: JSON.stringify(body), signal: controller.signal });
    if (!response.ok) return "";
    const json = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> };
    const content = json?.choices?.[0]?.message?.content ?? "";
    if (content) emit(content);
    return content;
  } catch {
    return "";
  } finally {
    clearTimeout(timer);
    if (cfg.signal) cfg.signal.removeEventListener("abort", onAbort);
  }
}

export interface LingualCoreOptions {
  sourceLang?: string; targetLang?: string; explainLang?: string;
  slots?: SlotConfig[]; killList?: string[]; globalKillList?: string[];
  complete?: LingualConfig["complete"]; endpoint?: string; apiKey?: string; model?: string;
  reasoning?: ReasoningEffort; temperature?: number; timeoutMs?: number;
  signal?: AbortSignal; onPartial?: (partial: string) => void; onDelta?: (delta: string) => void;
  useCache?: boolean;
}

function mergeSlotResults(text: string, configured: SlotConfig[] | undefined, payload: TranslationPayload): SlotResult[] | undefined {
  if (!configured || configured.length === 0) return payload.slots;
  const results: SlotResult[] = [];
  for (const slot of configured) {
    if (slot.enabled === false) continue;
    if (slot.role === "source") results.push({ id: slot.id, label: slot.label, content: text, role: "source" });
    else {
      const match = payload.slots?.find((s) => s.id === slot.id);
      if (match?.content) results.push({ id: slot.id, label: slot.label, content: match.content, role: slot.role });
    }
  }
  return results.length > 0 ? results : payload.slots;
}

function signatureHash(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36);
}

export async function translateCore(userPrompt: string, options: LingualCoreOptions = {}): Promise<LingualResult | null> {
  const text = userPrompt.trim();
  if (!text) return null;
  const sourceLang = options.sourceLang || DEFAULT_CONFIG.sourceLang || "en";
  const targetLang = options.targetLang || DEFAULT_CONFIG.targetLang || "ja";
  if (shouldShieldBypass(text)) return { original: text, spoken: text, written: text, sourceLang, targetLang };

  const activeSlots = (options.slots || []).filter((s) => s.enabled !== false);
  const slotSig = activeSlots.map((s) => `${s.id}:${s.instruction || ""}`).join(",");
  const keySig = signatureHash(`${slotSig}|${(options.killList || []).join(",")}|${options.reasoning ?? "off"}`);
  const cacheKey = LingualLruCache.buildKey(text, sourceLang, targetLang, keySig);
  if (options.useCache !== false) {
    const cached = globalLingualCache.get(cacheKey) as LingualResult | undefined;
    if (cached) return { ...cached, cached: true };
  }

  const systemPrompt = buildSystemPrompt(sourceLang, targetLang, options.slots, {
    explainLang: options.explainLang,
    killList: options.killList,
    globalKillList: options.globalKillList,
  });
  const started = Date.now();
  const raw = await executeLlmCompletion(systemPrompt, text, {
    complete: options.complete, endpoint: options.endpoint, apiKey: options.apiKey, model: options.model,
    reasoning: options.reasoning ?? "off", temperature: options.temperature, timeoutMs: options.timeoutMs,
    signal: options.signal, onPartial: options.onPartial, onDelta: options.onDelta,
  });
  if (!raw.trim()) return null;

  const payload = parseLlmResponse(raw);
  if (!payload) return null;
  const result: LingualResult = {
    original: text, sourceLang, targetLang, spoken: payload.spoken, written: payload.written || payload.spoken,
    nativeSpoken: payload.nativeSpoken, nativeWritten: payload.nativeWritten, vocab: payload.vocab,
    slots: mergeSlotResults(text, options.slots, payload), raw, cached: false, latencyMs: Date.now() - started,
  };
  result.annotated = formatTerminalAnnotation(result, getHudLabels(sourceLang, targetLang));
  if (options.useCache !== false && payload.spoken) globalLingualCache.set(cacheKey, result);
  return result;
}

export async function translatePrompt(userPrompt: string, overrides: Partial<LingualConfig> = {}): Promise<LingualResult | null> {
  const cfg: LingualConfig = { ...DEFAULT_CONFIG, ...loadUserLingualConfig(), ...overrides };
  if (cfg.mode === "off") return null;
  return translateCore(userPrompt, {
    sourceLang: cfg.sourceLang, targetLang: cfg.targetLang, explainLang: cfg.explainLang,
    killList: cfg.killList, globalKillList: cfg.globalKillList,
    complete: cfg.complete, endpoint: cfg.endpoint, apiKey: cfg.apiKey, model: cfg.model,
    reasoning: cfg.reasoning, temperature: cfg.temperature, timeoutMs: cfg.timeoutMs,
    signal: cfg.signal, onPartial: cfg.onPartial, onDelta: cfg.onDelta,
  });
}

function rawFallback(raw: string): string {
  const cleaned = raw
    .replace(/<(?:think|thought)>[\s\S]*?<\/(?:think|thought)>/gi, "")
    .replace(/```(?:json)?/gi, "")
    .trim();
  return cleaned.startsWith("{") ? "" : cleaned;
}

export async function executeModeRunner(
  userPrompt: string,
  mode: CustomModeConfig,
  overrides: Partial<LingualConfig> & { extraContext?: string } = {}
): Promise<PromptCandidate[]> {
  const text = userPrompt.trim();
  if (!text) return [];
  const cfg: LingualConfig = { ...DEFAULT_CONFIG, ...loadUserLingualConfig(), ...overrides };
  const rt = resolveModeRuntime(mode, {
    sourceLang: cfg.sourceLang || "en", targetLang: cfg.targetLang || "en",
    explainLang: cfg.explainLang, globalKillList: cfg.globalKillList,
  });

  const effectiveReasoning = rt.reasoning && rt.reasoning !== "off" ? rt.reasoning : cfg.reasoning ?? "off";
  const slotSig = rt.slots.map((s) => `${s.id}:${s.instruction}`).join(",");
  const keySig = signatureHash(
    `${mode.id}:${effectiveReasoning}|${mode.prompt || ""}|${mode.systemPrompt || ""}|${slotSig}|${overrides.extraContext || ""}`
  );
  const cacheKey = LingualLruCache.buildKey(text, rt.inputLang, rt.outputLang, keySig);
  const cached = globalLingualCache.getCandidates<PromptCandidate>(cacheKey);
  if (cached) return cached;

  const systemPrompt = compileModeSystemPrompt(mode, {
    sourceLang: rt.inputLang, targetLang: rt.outputLang, explainLang: rt.explainLang,
    globalKillList: cfg.globalKillList, extraContext: overrides.extraContext,
  });
  const raw = await executeLlmCompletion(systemPrompt, text, {
    complete: cfg.complete, endpoint: cfg.endpoint, apiKey: cfg.apiKey, model: cfg.model,
    reasoning: effectiveReasoning, temperature: cfg.temperature,
    timeoutMs: cfg.timeoutMs, signal: cfg.signal, onPartial: cfg.onPartial, onDelta: cfg.onDelta,
  });
  if (!raw.trim()) return [];

  const obj = repairAndParseJsonObject(raw);
  const candidates: PromptCandidate[] = [];
  const vocabSlot = rt.slots.find((s) => s.role === "vocab");
  const vocabContent = obj && vocabSlot ? toCleanString(obj[vocabSlot.id]) : "";
  if (obj) {
    for (const slot of rt.slots) {
      if (slot.role === "source") continue;
      let content = toCleanString(obj[slot.id]);
      if (!content && slot.role !== "vocab") content = toCleanString(obj.prompt ?? obj.direct ?? obj.spec ?? obj.spoken ?? obj.written);
      if (!content) continue;
      candidates.push({
        id: slot.id, label: slot.label,
        content: slot.role === "rewrite" ? ensureCodeTokensPreserved(text, content) : content,
        ...(vocabContent && slot.role !== "vocab" ? { vocab: vocabContent } : {}),
      });
    }
  }
  if (candidates.length === 0) {
    const fallback = rawFallback(raw);
    const slot = rt.slots.find((s) => s.role !== "vocab" && s.role !== "source");
    if (fallback && slot) candidates.push({ id: slot.id, label: slot.label, content: ensureCodeTokensPreserved(text, fallback) });
  }
  if (candidates.length > 0) globalLingualCache.setCandidates(cacheKey, candidates);
  return candidates;
}

const MODE_DELIVERIES: readonly ModeDelivery[] = ["hud", "editor", "clipboard"];

function inferModeDelivery(description: string): ModeDelivery {
  const text = (description || "").toLowerCase();
  if (/\b(commit|pr|pull request|email|copy|clipboard|release notes?|changelog)\b/.test(text)) return "clipboard";
  if (/\b(learn|explain|annotation|annotate|grammar|study|vocab|vocabulary|word)\b/.test(text)) return "hud";
  return "editor";
}

function modeSlug(value: string): string {
  const slug = (value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32)
    .replace(/-+$/g, "");
  return slug || "custom-mode";
}

function modeTitle(description: string): string {
  const words = (description || "").trim().split(/\s+/).filter(Boolean).slice(0, 5);
  while (words.length > 1 && /^(?:a|an|the|for|to|of|in|on|with|my|your|our|and|or|that|this)$/i.test(words[words.length - 1])) words.pop();
  const title = words.join(" ").replace(/[.,;:!?]+$/, "");
  return title ? title[0].toUpperCase() + title.slice(1) : "Custom Mode";
}

function modeAvoidList(value: unknown): string[] {
  const items = Array.isArray(value) ? value : typeof value === "string" ? value.split(/[,\n]/) : [];
  return items.map((item) => toCleanString(item)).filter(Boolean).slice(0, 40);
}

/** Normalizes whatever the model returned into the flat declarative mode fields. */
function normalizeModeDraft(parsed: Record<string, any> | null, description: string): CustomModeConfig {
  const name = toCleanString(parsed?.name) || modeTitle(description);
  const declared = toCleanString(parsed?.delivery) as ModeDelivery;
  return {
    id: modeSlug(toCleanString(parsed?.id) || name),
    name,
    description: toCleanString(parsed?.description) || description.trim(),
    prompt: toCleanString(parsed?.prompt ?? parsed?.systemPrompt ?? parsed?.instructions) || description.trim(),
    delivery: MODE_DELIVERIES.includes(declared) ? declared : inferModeDelivery(description),
    includeGitDiff: Boolean(parsed?.includeGitDiff),
    avoid: modeAvoidList(parsed?.avoid),
    vocab: Boolean(parsed?.vocab),
  } as CustomModeConfig;
}

/**
 * Asks the active model for a flat custom-mode definition and always returns an editable draft:
 * a malformed, empty, or unavailable completion degrades to a deterministic description-derived mode.
 */
export async function generateModeDraft(description: string, options: Partial<LingualConfig> = {}): Promise<CustomModeConfig> {
  const text = (description || "").trim();
  const cfg: LingualConfig = { ...DEFAULT_CONFIG, ...loadUserLingualConfig(), ...options };
  if (!text) return normalizeModeDraft(null, "custom mode");
  let raw = "";
  try {
    const systemPrompt = buildModeGeneratorPrompt(text, {
      sourceLang: cfg.sourceLang || "en", targetLang: cfg.targetLang || "en", explainLang: cfg.explainLang,
    });
    raw = await executeLlmCompletion(systemPrompt, text, {
      complete: cfg.complete, endpoint: cfg.endpoint, apiKey: cfg.apiKey, model: cfg.model,
      reasoning: "off", temperature: cfg.temperature, timeoutMs: cfg.timeoutMs, signal: cfg.signal,
    });
  } catch {
    raw = "";
  }
  return normalizeModeDraft(repairAndParseJsonObject(raw), text);
}
