import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import type { CustomModeConfig, LingualConfig, LingualMode, ModeDelivery, PromptSlotConfig, ReasoningEffort, SlotRole } from "./types.js";
import { MODE_DELIVERY_DEFAULTS, getDefaultCompanionSlots, getDefaultDirectSlots, getDefaultFactoryModes } from "./modes.js";
const CONFIG_CACHE_TTL_MS = 2000;
const LEGACY_KEYS = ["lookup", "journal", "journalDir", "slotPreset", "directSlots", "promptSlots", "modifySlots", "lastSeenVersion", "labels", "antigravity", "slots", "compact"];
const MODE_ALIASES: Record<string, LingualMode> = {
  "1": "companion", companion: "companion", original: "companion", learn: "companion",
  "2": "direct", direct: "direct", english: "direct", rewrite: "direct",
  "0": "off", off: "off", disable: "off", stop: "off",
};
const REASONING_LEVELS: Record<string, ReasoningEffort> = { off: "off", minimal: "minimal", low: "low", medium: "medium", high: "high" };
const DELIVERY_LEVELS: Record<string, ModeDelivery> = { hud: "hud", editor: "editor", clipboard: "clipboard" };
const SLOT_ROLES: Record<string, SlotRole> = { source: "source", rewrite: "rewrite", translation: "translation", vocab: "vocab", custom: "custom" };

let cachedUserConfig: Partial<LingualConfig> | null = null;
let lastConfigCheckTime = 0;
let lastKnownConfigMtimeMs = -1;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function asStringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const list = value.filter((v): v is string => typeof v === "string" && Boolean(v.trim())).map((v) => v.trim());
  return list.length > 0 ? list : undefined;
}

function readLingualFileMtimeMs(): number {
  try {
    const file = path.join(getPiAgentDir(), "lingual.json");
    return fs.existsSync(file) ? fs.statSync(file).mtimeMs : 0;
  } catch {
    return 0;
  }
}
export function isTestEnvironment(): boolean {
  return process.env.NODE_ENV === "test" || process.env.NODE_TEST_CONTEXT !== undefined ||
    process.execArgv.some((a) => a.startsWith("--test")) ||
    process.argv.some((a) => a === "--test" || a.startsWith("--test=") || /\.(?:test|spec)\.[cm]?[jt]s$/i.test(a)) ||
    process.env.npm_lifecycle_event === "test";
}

export function getPiAgentDir(): string {
  return process.env.PI_CODING_AGENT_DIR || process.env.PI_CONFIG_DIR || path.join(os.homedir(), ".pi", "agent");
}

export function invalidateUserConfigCache(): void {
  cachedUserConfig = null;
  lastConfigCheckTime = 0;
}

export function markConfigSynced(): void {
  if (!isTestEnvironment()) lastKnownConfigMtimeMs = readLingualFileMtimeMs();
}

export function hasExternalConfigUpdate(): boolean {
  if (isTestEnvironment()) return false;
  const current = readLingualFileMtimeMs();
  if (lastKnownConfigMtimeMs < 0) {
    lastKnownConfigMtimeMs = current;
    return false;
  }
  if (current === lastKnownConfigMtimeMs) return false;
  lastKnownConfigMtimeMs = current;
  invalidateUserConfigCache();
  return true;
}

export function isUserLingualConfigured(): boolean {
  if (isTestEnvironment()) return true;
  const file = path.join(getPiAgentDir(), "lingual.json");
  if (!fs.existsSync(file)) return false;
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    const inner = isRecord(parsed) && isRecord(parsed["pi-lingual"]) ? parsed["pi-lingual"] : parsed;
    return isRecord(inner) && Boolean(inner.configured || (inner.sourceLang && inner.targetLang));
  } catch {
    return false;
  }
}

export function normalizeLingualModeInput(raw?: string): LingualMode | null {
  if (!raw) return null;
  return MODE_ALIASES[raw.trim().toLowerCase()] || null;
}

function sanitizeSlots(raw: unknown): PromptSlotConfig[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const slots: PromptSlotConfig[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const id = asString(item.id);
    if (!id) continue;
    slots.push({
      id,
      label: asString(item.label) || id,
      instruction: typeof item.instruction === "string" ? item.instruction : "",
      role: typeof item.role === "string" ? SLOT_ROLES[item.role] : undefined,
      enabled: item.enabled !== false,
      maxLines: typeof item.maxLines === "number" && Number.isFinite(item.maxLines) ? item.maxLines : undefined,
    });
  }
  return slots.length > 0 ? slots : undefined;
}

function sanitizeModes(raw: unknown): CustomModeConfig[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const modes: CustomModeConfig[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const id = asString(item.id);
    if (!id) continue;
    const delivery = typeof item.delivery === "string" ? DELIVERY_LEVELS[item.delivery] : undefined;
    const base = delivery ? MODE_DELIVERY_DEFAULTS[delivery] : undefined;
    modes.push({
      id,
      name: asString(item.name) || id,
      description: asString(item.description),
      flow: item.flow === "translate" || item.flow === "custom" || item.flow === "rewrite" ? item.flow : base?.flow ?? "translate",
      action: item.action === "pass-through" ? "pass-through" : item.action === "transform" ? "transform" : base?.action ?? "transform",
      hud: item.hud === "tree" || item.hud === "preview" || item.hud === "none" ? item.hud : base?.hud ?? "tree",
      target: item.target === "clipboard" ? "clipboard" : item.target === "agent" ? "agent" : base?.target ?? "agent",
      delivery,
      prompt: asString(item.prompt),
      includeGitDiff: typeof item.includeGitDiff === "boolean" ? item.includeGitDiff : undefined,
      avoid: asStringList(item.avoid),
      vocab: typeof item.vocab === "boolean" ? item.vocab : undefined,
      inputLang: asString(item.inputLang), outputLang: asString(item.outputLang), explainLang: asString(item.explainLang),
      reasoning: typeof item.reasoning === "string" ? REASONING_LEVELS[item.reasoning] : undefined,
      contextAware: typeof item.contextAware === "boolean" ? item.contextAware : undefined,
      systemPrompt: typeof item.systemPrompt === "string" ? item.systemPrompt : undefined,
      rules: asStringList(item.rules), killList: asStringList(item.killList),
      slots: sanitizeSlots(item.slots), enabled: item.enabled !== false,
    });
  }
  return modes.length > 0 ? modes : undefined;
}

export function normalizeSelectedModel(value?: string): string {
  const raw = (value || "").trim();
  return !raw || raw === "auto" || raw === "fast" ? "fast" : raw;
}

function normalizeStoredConfig(target: Record<string, unknown>): Partial<LingualConfig> {
  const cfg: Partial<LingualConfig> = {};
  const set = <K extends keyof LingualConfig>(key: K, value: LingualConfig[K] | undefined) => { if (value !== undefined) cfg[key] = value; };
  for (const key of ["endpoint", "apiKey", "model", "activeModeId", "sourceLang", "targetLang", "explainLang"] as const) {
    set(key, asString(target[key]));
  }
  set("selectedModel", normalizeSelectedModel(asString(target.selectedModel)));
  for (const key of ["modeLocked", "replyInSourceLang", "configured"] as const) {
    set(key, typeof target[key] === "boolean" ? (target[key] as boolean) : undefined);
  }
  set("mode", typeof target.mode === "string" ? normalizeLingualModeInput(target.mode) || target.mode : undefined);
  set("defaultMode", typeof target.defaultMode === "string" ? normalizeLingualModeInput(target.defaultMode) || target.defaultMode : undefined);
  set("reasoning", typeof target.reasoning === "string" ? REASONING_LEVELS[target.reasoning] : undefined);
  set("temperature", typeof target.temperature === "number" && Number.isFinite(target.temperature) ? Math.min(2, Math.max(0, target.temperature)) : undefined);
  set("timeoutMs", typeof target.timeoutMs === "number" && Number.isFinite(target.timeoutMs) ? Math.min(60_000, Math.max(1000, target.timeoutMs)) : undefined);
  set("globalKillList", asStringList(target.globalKillList));
  set("killList", asStringList(target.killList));
  set("modes", sanitizeModes(target.modes));
  if (isRecord(target.history)) {
    const enabled = typeof target.history.enabled === "boolean" ? target.history.enabled : undefined;
    const dir = asString(target.history.dir);
    if (enabled !== undefined || dir) {
      cfg.history = { ...(enabled !== undefined ? { enabled } : {}), ...(dir ? { dir } : {}) };
    }
  }
  return cfg;
}

export function loadUserLingualConfig(): Partial<LingualConfig> {
  if (isTestEnvironment()) return {};
  const now = Date.now();
  if (cachedUserConfig && now - lastConfigCheckTime < CONFIG_CACHE_TTL_MS) return cachedUserConfig;

  const raw = readExistingConfig(path.join(getPiAgentDir(), "lingual.json"));
  const inner = isRecord(raw["pi-lingual"]) ? raw["pi-lingual"] : raw;
  cachedUserConfig = Object.keys(inner).length > 0 ? normalizeStoredConfig(inner) : {};
  lastConfigCheckTime = now;
  return cachedUserConfig;
}

function readExistingConfig(configFile: string): Record<string, unknown> {
  if (!fs.existsSync(configFile)) return {};
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(configFile, "utf8"));
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function saveUserLingualConfig(patch: Partial<LingualConfig>): void {
  if (isTestEnvironment()) return;
  try {
    const agentDir = getPiAgentDir();
    const configFile = path.join(agentDir, "lingual.json");
    fs.mkdirSync(agentDir, { recursive: true });
    const existing = readExistingConfig(configFile);
    for (const key of LEGACY_KEYS) delete existing[key];

    for (const [key, value] of Object.entries(patch)) {
      const isEmptyArray = Array.isArray(value) && value.length === 0;
      const skipSelectedModel = key === "selectedModel" && (typeof value !== "string" || !value.trim() || value === "auto" || value === "fast");
      if (value === undefined || value === "" || isEmptyArray || value === "auto" || skipSelectedModel || (key === "modeLocked" && value === false)) {
        delete existing[key];
      } else if (key === "selectedModel") {
        existing.selectedModel = normalizeSelectedModel(String(value));
      } else if (key === "mode") {
        const canonical = normalizeLingualModeInput(String(value)) || value;
        existing.mode = canonical;
        if (canonical !== "off" && patch.activeModeId === undefined) existing.activeModeId = canonical;
      } else if (key === "defaultMode") {
        existing.defaultMode = normalizeLingualModeInput(String(value)) || value;
      } else if (key === "activeModeId") {
        const raw = String(value).trim();
        existing.activeModeId = MODE_ALIASES[raw.toLowerCase()] || raw;
      } else if (key === "modes") {
        const modes = sanitizeModes(value);
        if (modes) existing.modes = modes;
        else delete existing.modes;
      } else {
        existing[key] = value;
      }
    }

    const content = JSON.stringify(existing, null, 2);
    const tmpFile = `${configFile}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
    try {
      fs.writeFileSync(tmpFile, content, "utf8");
      try {
        fs.renameSync(tmpFile, configFile);
      } catch {
        try {
          fs.unlinkSync(configFile);
        } catch {}
        fs.renameSync(tmpFile, configFile);
      }
    } catch {
      try {
        fs.writeFileSync(configFile, content, "utf8");
      } catch {}
      try {
        if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
      } catch {}
    }

    invalidateUserConfigCache();
    lastKnownConfigMtimeMs = readLingualFileMtimeMs();
  } catch {}
}

export function resolveModesFromConfig(cfg: Partial<LingualConfig>): CustomModeConfig[] {
  const sourceLang = cfg.sourceLang || "en";
  const declared = Array.isArray(cfg.modes) ? cfg.modes.filter((m) => m && m.id) : [];
  if (declared.length > 0) {
    return declared.map((mode) => {
      if (Array.isArray(mode.slots) && mode.slots.length > 0) return mode;
      if (mode.prompt?.trim() || mode.systemPrompt?.trim()) return mode;
      const slots = mode.action === "pass-through" ? getDefaultCompanionSlots(sourceLang) : getDefaultDirectSlots(sourceLang);
      return { ...mode, slots };
    });
  }
  return getDefaultFactoryModes(sourceLang, cfg.explainLang || sourceLang);
}

export function normalizeActiveModeId(cfg: Partial<LingualConfig>, modes?: CustomModeConfig[]): string {
  if (cfg.mode === "off" || cfg.activeModeId === "off") return "off";
  const list = modes && modes.length > 0 ? modes : resolveModesFromConfig(cfg);
  const enabled = list.filter((m) => m.enabled !== false);
  const requested = cfg.activeModeId || cfg.mode;
  if (!requested) return enabled[0]?.id || "companion";
  const mapped = MODE_ALIASES[String(requested).toLowerCase()] || String(requested);
  const match = enabled.find((m) => m.id === mapped) || enabled.find((m) => m.id === requested);
  return match?.id || enabled[0]?.id || "companion";
}
