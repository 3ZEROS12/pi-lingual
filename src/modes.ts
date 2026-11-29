import type {
  CustomModeConfig,
  LingualResult,
  ModeAction,
  ModeDelivery,
  ModeFlow,
  ModeHud,
  ModeTarget,
  PromptSlotConfig,
  ReasoningEffort,
  SlotResult,
  SlotRole,
} from "./types.js";
import {
  getDefaultCompanionSlots,
  getDefaultDirectSlots,
  getDefaultFactoryModes,
  getPresetLoadout,
  listPresetLoadouts,
  makeSlot,
  MODE_DELIVERY_DEFAULTS,
  PRESET_LOADOUTS,
  VOCAB_INSTRUCTION,
  type LoadoutDefinition,
} from "./presets.js";

export {
  getDefaultCompanionSlots,
  getDefaultDirectSlots,
  getDefaultFactoryModes,
  getPresetLoadout,
  listPresetLoadouts,
  MODE_DELIVERY_DEFAULTS,
  PRESET_LOADOUTS,
  type LoadoutDefinition,
};

export type HudVariant = "tree" | "preview" | "none";

export interface ModeRuntime {
  id: string;
  name: string;
  flow: ModeFlow;
  action: ModeAction;
  hud: HudVariant;
  target: ModeTarget;
  inputLang: string;
  outputLang: string;
  explainLang: string;
  reasoning?: ReasoningEffort;
  contextAware?: boolean;
  systemPrompt?: string;
  rules: string[];
  killList: string[];
  slots: PromptSlotConfig[];
  raw: CustomModeConfig;
}

const BLOCKED_KEYS: Record<string, boolean> = { ["__proto__"]: true, constructor: true, prototype: true };
const DELIVERIES: Record<string, ModeDelivery> = { hud: "hud", editor: "editor", clipboard: "clipboard" };
const REASONING_LEVELS: Record<string, ReasoningEffort> = { off: "off", minimal: "minimal", low: "low", medium: "medium", high: "high" };
const SLOT_ROLES: Record<string, SlotRole> = { source: "source", rewrite: "rewrite", translation: "translation", vocab: "vocab", custom: "custom" };
const slot = makeSlot;
const text = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value.trim() : undefined);
const textList = (value: unknown): string[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const list = value.filter((v): v is string => typeof v === "string" && Boolean(v.trim())).map((v) => v.trim());
  return list.length > 0 ? list : undefined;
};

function withModeDefaults(mode: CustomModeConfig): CustomModeConfig {
  const { action, hud, target } = resolveDeliveryDefaults(mode);
  const flow: ModeFlow = mode.flow ?? (mode.delivery === "editor" || mode.delivery === "clipboard" ? "rewrite" : "translate");
  return { ...mode, flow, action, hud, target };
}

export function addCustomMode(modes: CustomModeConfig[], newMode: CustomModeConfig): CustomModeConfig[] {
  const next = withModeDefaults(newMode);
  return modes.some((m) => m.id === next.id)
    ? modes.map((m) => (m.id === next.id ? { ...m, ...next } : m))
    : [...modes, next];
}

export function removeCustomMode(modes: CustomModeConfig[], modeId: string): CustomModeConfig[] {
  return modes.filter((m) => m.id !== modeId);
}

export function toggleCustomMode(modes: CustomModeConfig[], modeId: string): CustomModeConfig[] {
  return modes.map((m) => (m.id === modeId ? { ...m, enabled: m.enabled === false } : m));
}

export function updateCustomMode(modes: CustomModeConfig[], modeId: string, patch: Partial<CustomModeConfig>): CustomModeConfig[] {
  return modes.map((m) => (m.id === modeId ? { ...m, ...patch, id: m.id } : m));
}

export function normalizeHudVariant(hud?: ModeHud | string): HudVariant {
  if (hud === "none") return "none";
  if (hud === "preview") return "preview";
  return "tree";
}

export function resolveDeliveryDefaults(mode: CustomModeConfig): { action: ModeAction; hud: HudVariant; target: ModeTarget } {
  const base = mode.delivery ? MODE_DELIVERY_DEFAULTS[mode.delivery] : undefined;
  return {
    action: mode.action ?? base?.action ?? "transform",
    hud: normalizeHudVariant(mode.hud ?? base?.hud),
    target: mode.target ?? base?.target ?? "agent",
  };
}

function promptSlots(mode: CustomModeConfig, action: ModeAction): PromptSlotConfig[] {
  const passThrough = action === "pass-through";
  const slots = [slot(passThrough ? "translation" : "rewrite", passThrough ? "Translation" : "Rewrite", passThrough ? "translation" : "rewrite", String(mode.prompt).trim())];
  if (mode.vocab !== false) slots.push(slot("vocab", "Vocab", "vocab", VOCAB_INSTRUCTION));
  return slots;
}

export function resolveModeRuntime(
  mode: CustomModeConfig,
  opts: { sourceLang: string; targetLang: string; explainLang?: string; globalKillList?: string[] }
): ModeRuntime {
  const sourceLang = opts.sourceLang || "en";
  const targetLang = opts.targetLang || "en";
  const { action, hud, target } = resolveDeliveryDefaults(mode);
  const flow: ModeFlow = mode.flow === "custom" ? "custom" : mode.flow === "rewrite" ? "rewrite"
    : mode.delivery === "editor" || mode.delivery === "clipboard" ? "rewrite" : "translate";
  const declared = Array.isArray(mode.slots) ? mode.slots.filter((s) => s && s.id) : [];
  const source = declared.length > 0 ? declared
    : mode.prompt?.trim() ? promptSlots(mode, action)
    : action === "pass-through" ? getDefaultCompanionSlots(sourceLang) : getDefaultDirectSlots(sourceLang);
  const slots = source.filter((s) => s.enabled !== false).map<PromptSlotConfig>((s) => ({
    ...s,
    role: s.role || (action === "pass-through" ? "translation" : "rewrite"),
    instruction: s.instruction || "",
    enabled: true,
  }));
  const killList = Array.from(new Set(
    [...(opts.globalKillList || []), ...(mode.killList || []), ...(mode.avoid || [])].map((w) => w.trim()).filter(Boolean)
  ));
  return {
    id: mode.id,
    name: mode.name || mode.id,
    flow,
    action,
    hud,
    target,
    inputLang: flow === "custom" ? mode.inputLang || sourceLang : sourceLang,
    outputLang: flow === "custom" ? mode.outputLang || targetLang : targetLang,
    explainLang: mode.explainLang || opts.explainLang || sourceLang,
    reasoning: mode.reasoning,
    contextAware: Boolean(mode.contextAware ?? mode.includeGitDiff),
    systemPrompt: mode.systemPrompt,
    rules: Array.isArray(mode.rules) ? mode.rules.filter(Boolean) : [],
    killList,
    slots,
    raw: mode,
  };
}

export function runtimeLanguagePair(rt: ModeRuntime, fallbackPair: string): string {
  return rt.flow === "custom" ? `${rt.inputLang} ⇄ ${rt.outputLang}` : fallbackPair;
}

export function primarySlot(rt: ModeRuntime): PromptSlotConfig | undefined {
  return rt.slots.find((s) => s.role !== "vocab" && s.role !== "source") || rt.slots.find((s) => s.role !== "source") || rt.slots[0];
}

export function toEditableModeView(mode: CustomModeConfig): Record<string, unknown> {
  const { action, hud, target } = resolveDeliveryDefaults(mode);
  const declared = (Array.isArray(mode.slots) ? mode.slots : []).filter((s) => s && s.id);
  const primary = declared.filter((s) => s.role !== "vocab" && s.role !== "source");
  const hasVocab = declared.some((s) => s.role === "vocab");
  const prompt = mode.prompt?.trim() || (primary.length === 1 ? primary[0].instruction.trim() : "");
  const shared = {
    id: mode.id,
    name: mode.name,
    description: mode.description || "",
    includeGitDiff: Boolean(mode.includeGitDiff ?? mode.contextAware),
    avoid: mode.avoid ?? mode.killList ?? [],
  };
  if (primary.length <= 1 && prompt) {
    return {
      ...shared,
      prompt,
      delivery: mode.delivery ?? (target === "clipboard" ? "clipboard" : hud === "preview" ? "editor" : "hud"),
      vocab: mode.vocab ?? (declared.length === 0 ? true : hasVocab),
      ...(mode.reasoning ? { reasoning: mode.reasoning } : {}),
    };
  }
  return {
    ...shared,
    flow: mode.flow ?? "translate",
    action,
    hud,
    target,
    reasoning: mode.reasoning,
    vocab: mode.vocab ?? hasVocab,
    slots: mode.slots ?? [],
  };
}

function normalizeModeId(raw?: string): string | undefined {
  const id = (raw || "").trim().toLowerCase();
  return /^[a-z0-9][a-z0-9_-]{0,39}$/.test(id) ? id : undefined;
}

function parseSlots(raw: unknown): PromptSlotConfig[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const slots: PromptSlotConfig[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const id = text(rec.id);
    if (!id) continue;
    slots.push({ id, label: text(rec.label) || id, instruction: typeof rec.instruction === "string" ? rec.instruction : "",
      role: typeof rec.role === "string" ? SLOT_ROLES[rec.role] : undefined, enabled: rec.enabled !== false,
      maxLines: typeof rec.maxLines === "number" && Number.isFinite(rec.maxLines) ? rec.maxLines : undefined });
  }
  return slots.length > 0 ? slots : undefined;
}

export function parseEditableModeInput(raw: string, fallbackId?: string, existing?: CustomModeConfig): CustomModeConfig {
  const json = (raw || "").trim().replace(/^```[a-z]*\s*/i, "").replace(/\s*```$/, "");
  if (!json) throw new Error("Mode JSON is empty");
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new Error("Mode JSON is malformed");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Mode JSON must be a single object");
  const rec = parsed as Record<string, unknown>;
  const id = normalizeModeId(text(rec.id) || fallbackId);
  if (!id) throw new Error("Mode id must be 1-40 chars of letters, digits, dashes, or underscores");
  const name = text(rec.name);
  if (!name) throw new Error("Mode name is required");
  const delivery = typeof rec.delivery === "string" ? DELIVERIES[rec.delivery] : undefined;
  const base = delivery ? MODE_DELIVERY_DEFAULTS[delivery] : undefined;
  const existingDefaults = existing ? resolveDeliveryDefaults(existing) : undefined;
  const existingDelivery = existingDefaults
    ? existing?.delivery ?? (existingDefaults.target === "clipboard" ? "clipboard" : existingDefaults.hud === "preview" ? "editor" : "hud")
    : undefined;
  const deliveryChanged = Boolean(existing && delivery && existingDelivery && delivery !== existingDelivery);
  const inherited = deliveryChanged ? undefined : existing;
  const explicitFlow: ModeFlow | undefined =
    rec.flow === "translate" || rec.flow === "custom" || rec.flow === "rewrite" ? rec.flow : undefined;
  const explicitAction: ModeAction | undefined =
    rec.action === "pass-through" ? "pass-through" : rec.action === "transform" ? "transform" : undefined;
  const explicitHud: ModeHud | undefined =
    rec.hud === "tree" ? "tree" : rec.hud === "preview" ? "preview" : rec.hud === "none" ? "none" : undefined;
  const explicitTarget: ModeTarget | undefined =
    rec.target === "clipboard" ? "clipboard" : rec.target === "agent" ? "agent" : undefined;
  const prompt = text(rec.prompt);
  const existingView = existing && existing.slots ? toEditableModeView(existing) : undefined;
  const viewPrompt = existingView && typeof existingView.prompt === "string" ? existingView.prompt : "";
  const flattened = Boolean(viewPrompt) && typeof rec.prompt === "string";
  let slots: PromptSlotConfig[] | undefined;
  if (rec.slots !== undefined) {
    slots = parseSlots(rec.slots);
  } else if (existing?.slots) {
    const promptEdited = flattened && prompt !== viewPrompt;
    const vocabEdited = flattened && typeof rec.vocab === "boolean" && rec.vocab !== Boolean(existingView?.vocab);
    slots = promptEdited || vocabEdited ? undefined : existing.slots;
  }
  const reasoning: ReasoningEffort | undefined =
    rec.reasoning === "" || rec.reasoning === null
      ? undefined
      : typeof rec.reasoning === "string"
        ? REASONING_LEVELS[rec.reasoning] ?? existing?.reasoning
        : existing?.reasoning;
  return {
    id,
    name,
    description: text(rec.description),
    flow: explicitFlow ?? inherited?.flow ?? base?.flow ?? "translate",
    action: explicitAction ?? inherited?.action ?? base?.action ?? "transform",
    hud: explicitHud ?? inherited?.hud ?? base?.hud ?? "tree",
    target: explicitTarget ?? inherited?.target ?? base?.target ?? "agent",
    delivery: delivery ?? inherited?.delivery,
    prompt,
    includeGitDiff: typeof rec.includeGitDiff === "boolean" ? rec.includeGitDiff : undefined,
    avoid: textList(rec.avoid),
    vocab: typeof rec.vocab === "boolean" ? rec.vocab : undefined,
    inputLang: text(rec.inputLang) ?? existing?.inputLang,
    outputLang: text(rec.outputLang) ?? existing?.outputLang,
    explainLang: text(rec.explainLang) ?? existing?.explainLang,
    reasoning,
    contextAware: typeof rec.contextAware === "boolean" ? rec.contextAware : existing?.contextAware,
    systemPrompt: text(rec.systemPrompt) ?? existing?.systemPrompt,
    rules: textList(rec.rules) ?? existing?.rules,
    killList: textList(rec.killList) ?? existing?.killList,
    slots,
    enabled: rec.enabled !== undefined ? rec.enabled !== false : existing ? existing.enabled !== false : true,
  };
}

function unescapeJsonString(value: string): string {
  return value
    .replace(/\\u([0-9a-fA-F]{4})/g, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\n/g, "\n")
    .replace(/\\r/g, "\r")
    .replace(/\\t/g, "\t")
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, "\\");
}

export function parsePartialJsonFields(buffer: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!buffer) return out;
  const cleaned = buffer.replace(/^\s*```(?:json)?/i, "").replace(/```\s*$/, "");
  const re = /"([A-Za-z0-9_-]+)"\s*:\s*"((?:[^"\\]|\\.)*)("?)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(cleaned)) !== null) {
    if (!match[2] || Object.hasOwn(BLOCKED_KEYS, match[1])) continue;
    out[match[1]] = unescapeJsonString(match[2]);
  }
  return out;
}

export function buildStreamingResult(
  original: string,
  partial: Record<string, string>,
  rt: ModeRuntime
): LingualResult | null {
  if (!partial || Object.keys(partial).length === 0) return null;
  const slots: SlotResult[] = [];
  for (const slot of rt.slots) {
    if (slot.role === "source") {
      slots.push({ id: slot.id, label: slot.label, content: original, role: "source" });
      continue;
    }
    const content = (partial[slot.id] || "").trim();
    if (content) slots.push({ id: slot.id, label: slot.label, content, role: slot.role });
  }
  if (slots.length === 0) return null;
  const spoken = (partial.spoken || slots.find((s) => s.role !== "vocab" && s.role !== "source")?.content || "").trim();
  return {
    original,
    modeId: rt.id,
    modeName: rt.name,
    sourceLang: rt.inputLang,
    targetLang: rt.outputLang,
    spoken: spoken || undefined,
    written: (partial.written || "").trim() || undefined,
    nativeSpoken: partial.spoken_meaning || undefined,
    nativeWritten: partial.written_meaning || undefined,
    vocab: (partial.vocab || "").trim() || undefined,
    slots,
  };
}

export function pickPrimaryContent(result: LingualResult, rt: ModeRuntime): string | undefined {
  const slot = primarySlot(rt);
  const match = slot ? result.slots?.find((s) => s.id === slot.id) : undefined;
  return match?.content?.trim() || result.spoken?.trim() || undefined;
}
