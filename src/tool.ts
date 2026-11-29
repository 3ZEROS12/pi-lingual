import fs from "node:fs";
import path from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { TSchema } from "typebox";
import type { CustomModeConfig, ExtensionState, LingualConfig, ReasoningEffort } from "./types.js";
import type { LingualSessionController } from "./fsm.js";
import type { HudManager } from "./hud.js";
import type { PiSettingsSnapshot } from "./completer.js";
import { listSelectableModels, resolveTargetModelDetails } from "./completer.js";
import { REASONING_LEVELS } from "./completions.js";
import {
  getPiAgentDir,
  hasExternalConfigUpdate,
  loadUserLingualConfig,
  normalizeActiveModeId,
  normalizeLingualModeInput,
  normalizeSelectedModel,
  saveUserLingualConfig,
} from "./config.js";
import { copyToClipboard, hasActiveUI, safeClearWidget } from "./context.js";
import { LANGUAGES, normalizeLangCode, resolveLanguageName, SUPPORTED_LANG_CODES } from "./languages.js";
import { truncateVisual } from "./layout/width.js";
import {
  addCustomMode,
  getDefaultFactoryModes,
  getPresetLoadout,
  listPresetLoadouts,
  parseEditableModeInput,
  removeCustomMode,
  toggleCustomMode,
} from "./modes.js";

export interface LingualToolDeps {
  state: ExtensionState;
  session: LingualSessionController;
  hud: HudManager;
  getSettings?: () => PiSettingsSnapshot | undefined;
  clearPendingTimers?: () => void;
}

interface LingualToolParams {
  action: "status" | "set" | "loadout" | "upsert_mode" | "remove_mode" | "toggle_mode" | "reset_modes" | "list_options";
  sourceLang?: string;
  targetLang?: string;
  explainLang?: string;
  swapLangs?: boolean;
  mode?: string;
  defaultMode?: string;
  selectedModel?: string;
  reasoning?: ReasoningEffort;
  replyInSourceLang?: boolean;
  modeLocked?: boolean;
  globalKillList?: string[];
  loadoutId?: string;
  modeId?: string;
  activate?: boolean;
  modeConfig?: Record<string, unknown>;
}

const STRING_ARRAY = { type: "array", items: { type: "string" } };
const LANG_SCHEMA = { type: "string" };

const LINGUAL_CONFIG_SCHEMA = {
  type: "object",
  properties: {
    action: {
      type: "string",
      enum: ["status", "set", "loadout", "upsert_mode", "remove_mode", "toggle_mode", "reset_modes", "list_options"],
      description: "Configuration operation to run.",
    },
    sourceLang: { ...LANG_SCHEMA, description: "Source language ISO code or name (e.g. zh, en, ja, ko)." },
    targetLang: { ...LANG_SCHEMA, description: "Target language ISO code or name (e.g. en, ja, zh)." },
    explainLang: { ...LANG_SCHEMA, description: "Explanation/gloss language code (defaults to sourceLang)." },
    swapLangs: { type: "boolean", description: "Swap sourceLang and targetLang cleanly when true." },
    mode: { type: "string", description: "Active mode id (off, companion, direct, preset id, or custom id)." },
    defaultMode: { type: "string", description: "Startup default mode for new sessions." },
    selectedModel: { type: "string", description: "Translation model: fast, session, or <provider/modelId>." },
    reasoning: { type: "string", enum: REASONING_LEVELS, description: "Thinking effort for translation calls." },
    replyInSourceLang: { type: "boolean", description: "Append source-language reply hint during rewrite/transform modes." },
    modeLocked: { type: "boolean", description: "Pin active mode against accidental changes." },
    globalKillList: { ...STRING_ARRAY, description: "Phrases banned globally across rewrite modes." },
    loadoutId: { type: "string", description: "Preset loadout id: spec, commit, oss, yap, companion, direct." },
    modeId: { type: "string", description: "Target custom mode id for remove_mode, toggle_mode, or fallback id." },
    activate: { type: "boolean", description: "Whether upsert_mode activates the saved mode (default true)." },
    modeConfig: {
      type: "object",
      description: "Declarative mode definition (id, name, prompt, delivery: hud|editor|clipboard, includeGitDiff, avoid, vocab, etc.).",
      additionalProperties: true,
    },
  },
  required: ["action"],
  additionalProperties: false,
} as unknown as TSchema;

function persistConfig(state: ExtensionState, patch: Partial<LingualConfig> = {}): void {
  state.configured = true;
  saveUserLingualConfig({
    mode: state.mode,
    activeModeId: state.activeModeId,
    modes: state.modes,
    sourceLang: state.sourceLang,
    targetLang: state.targetLang,
    explainLang: state.explainLang,
    selectedModel: state.selectedModel,
    reasoning: state.reasoning,
    modeLocked: state.modeLocked,
    replyInSourceLang: state.replyInSourceLang,
    configured: true,
    ...patch,
  });
}

function syncFromDiskIfChanged(state: ExtensionState): void {
  if (!hasExternalConfigUpdate()) return;
  const disk = loadUserLingualConfig();
  if (disk.sourceLang) state.sourceLang = disk.sourceLang;
  if (disk.targetLang) state.targetLang = disk.targetLang;
  if (disk.explainLang) state.explainLang = disk.explainLang;
  if (disk.selectedModel) state.selectedModel = disk.selectedModel;
  if (disk.reasoning) state.reasoning = disk.reasoning;
  if (disk.replyInSourceLang !== undefined) state.replyInSourceLang = disk.replyInSourceLang;
  if (disk.modeLocked !== undefined) state.modeLocked = disk.modeLocked;
  if (disk.modes?.length) state.modes = disk.modes;
  const diskMode = disk.activeModeId || disk.mode;
  if (diskMode) {
    state.activeModeId = normalizeActiveModeId({ mode: diskMode, activeModeId: diskMode }, state.modes);
    state.mode = state.activeModeId;
  }
}

function resolveModeInput(state: ExtensionState, raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  const lowered = value.toLowerCase();
  if (lowered === "off" || lowered === "0") return "off";
  const aliased = normalizeLingualModeInput(lowered);
  if (aliased) return aliased;
  const enabled = state.modes.filter((m) => m.enabled !== false);
  const idx = Number(value);
  if (Number.isInteger(idx) && idx > 0 && idx <= enabled.length) return enabled[idx - 1].id;
  return (
    state.modes.find((m) => m.id.toLowerCase() === lowered)?.id ||
    state.modes.find((m) => m.name.toLowerCase() === lowered)?.id ||
    null
  );
}

function syncUiAfterChange(
  deps: LingualToolDeps,
  ctx?: ExtensionContext,
  deactivateOff = false
): void {
  const { state, session, hud, clearPendingTimers } = deps;
  if (state.mode === "off" && deactivateOff) {
    clearPendingTimers?.();
    session.abortActive();
    session.clearPagination();
    if (ctx && hasActiveUI(ctx)) safeClearWidget(ctx);
  }
  if (ctx && hasActiveUI(ctx)) {
    hud.updateFooter(ctx);
    if (state.mode !== "off") hud.refreshActiveView(ctx);
  }
}

function buildStatusSummary(deps: LingualToolDeps, ctx?: ExtensionContext, includeOptions = false) {
  const { state, hud, getSettings } = deps;
  const configPath = path.join(getPiAgentDir(), "lingual.json");
  const disk = loadUserLingualConfig();
  const rt = hud.activeRuntime();
  const model = ctx ? resolveTargetModelDetails(ctx, state.selectedModel, getSettings?.()).label : state.selectedModel;

  const lines = [
    `pi-lingual config (${fs.existsSync(configPath) ? configPath : `${configPath} (not written yet)`}):`,
    `- mode: ${state.mode} (${rt.name}) · defaultMode: ${disk.defaultMode || "companion"} · locked: ${state.modeLocked}`,
    `- languages: ${state.sourceLang} (${resolveLanguageName(state.sourceLang)}) -> ${state.targetLang} (${resolveLanguageName(state.targetLang)}) · explainLang: ${state.explainLang}`,
    `- model: ${state.selectedModel} -> ${model} · reasoning: ${state.reasoning} · replyInSourceLang: ${state.replyInSourceLang}`,
    `- route: flow=${rt.flow}, action=${rt.action}, hud=${rt.hud}, target=${rt.target}`,
    `- modes (${state.modes.length}): ${state.modes.map((m) => `${m.id}[${m.enabled !== false ? "on" : "off"}]`).join(", ")}`,
  ];

  if (includeOptions) {
    lines.push(
      `- preset loadouts: ${listPresetLoadouts().map((l) => `${l.id} (${l.description})`).join("; ")}`,
      `- built-in languages: ${SUPPORTED_LANG_CODES.map((c) => `${c}=${LANGUAGES[c].englishName}`).join(", ")} (plus any custom ISO code)`,
      `- selectable models: fast, session${ctx ? `, ${listSelectableModels(ctx, getSettings?.()).slice(0, 6).map((m) => m.id).join(", ")}` : ""}`
    );
  }

  return {
    text: lines.join("\n"),
    details: {
      configPath,
      mode: state.mode,
      activeModeId: state.activeModeId,
      defaultMode: disk.defaultMode || "companion",
      modeLocked: state.modeLocked,
      sourceLang: state.sourceLang,
      targetLang: state.targetLang,
      explainLang: state.explainLang,
      selectedModel: state.selectedModel,
      resolvedModel: model,
      reasoning: state.reasoning,
      replyInSourceLang: state.replyInSourceLang,
      modes: state.modes.map((m) => ({
        id: m.id,
        name: m.name,
        enabled: m.enabled !== false,
        delivery: m.delivery,
        flow: m.flow,
        action: m.action,
        hud: m.hud,
        target: m.target,
      })),
    },
  };
}

function errResult(message: string) {
  return { content: [{ type: "text" as const, text: `Error: ${message}` }], isError: true, details: {} };
}

export function registerLingualConfigTool(pi: ExtensionAPI, deps: LingualToolDeps): void {
  if (typeof pi.registerTool !== "function") return;
  const { state } = deps;

  pi.registerTool({
    name: "lingual_config",
    label: "Lingual Config",
    description:
      "Inspect or update pi-lingual translation settings, language pairs, preset loadouts, and declarative custom modes in ~/.pi/agent/lingual.json with live HUD sync. Use only when the user asks to inspect, troubleshoot, or configure pi-lingual — never to translate regular messages manually.",
    promptSnippet: "Inspect or update pi-lingual translation settings, language pairs, loadouts, and custom modes",
    promptGuidelines: [
      "Use `lingual_config` when the user asks to configure, switch languages/modes/models, troubleshoot, or create custom modes for pi-lingual.",
      "Do not call `lingual_config` for normal prompts meant for automatic companion or rewrite translation.",
    ],
    parameters: LINGUAL_CONFIG_SCHEMA,
    renderCall(rawArgs, theme) {
      const args = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Partial<LingualToolParams>;
      const target = args.loadoutId || args.modeId || args.mode || (args.sourceLang ? `${args.sourceLang}->${args.targetLang || state.targetLang}` : "");
      const label = theme.fg("toolTitle", theme.bold("lingual_config ")) + theme.fg("accent", String(args.action || "status")) + (target ? ` ${theme.fg("dim", String(target))}` : "");
      return { render: (w: number) => [truncateVisual(label, w)], invalidate: () => {} };
    },
    renderResult(result, _opts, theme) {
      const first = result.content?.[0];
      const text = first && first.type === "text" ? first.text.split("\n")[0] : result.isError ? "Failed" : "Updated";
      const styled = theme.fg(result.isError ? "error" : "success", `${result.isError ? "✗" : "✔"} ${text}`);
      return { render: (w: number) => [truncateVisual(styled, w)], invalidate: () => {} };
    },
    async execute(_toolCallId, params: LingualToolParams, _signal, _onUpdate, ctx) {
      syncFromDiskIfChanged(state);

      if (params.action === "status" || params.action === "list_options") {
        const snapshot = buildStatusSummary(deps, ctx, params.action === "list_options");
        return { content: [{ type: "text", text: snapshot.text }], details: snapshot.details };
      }

      if (params.action === "loadout") {
        const id = (params.loadoutId || "").trim().toLowerCase();
        const loadout = id ? getPresetLoadout(id, state.sourceLang, state.explainLang) : null;
        if (!loadout) {
          return errResult(`unknown loadoutId "${id}". valid presets: ${listPresetLoadouts().map((l) => l.id).join(", ")}, companion, direct`);
        }
        if (state.modeLocked && loadout.id !== state.mode && params.modeLocked !== false) {
          return errResult(`mode is locked on "${state.mode}"; pass modeLocked: false to unlock first`);
        }
        if (params.modeLocked !== undefined) state.modeLocked = params.modeLocked;
        state.modes = addCustomMode(state.modes.filter((m) => m.id !== loadout.id), loadout);
        state.mode = loadout.id;
        state.activeModeId = loadout.id;
        persistConfig(state);
        syncUiAfterChange(deps, ctx, false);
        const snapshot = buildStatusSummary(deps, ctx, false);
        return { content: [{ type: "text", text: `Applied loadout "${loadout.id}" (${loadout.name}).\n${snapshot.text}` }], details: snapshot.details };
      }

      if (params.action === "upsert_mode") {
        if (!params.modeConfig || typeof params.modeConfig !== "object") {
          return errResult("modeConfig object is required for upsert_mode");
        }
        const rawId = typeof params.modeConfig.id === "string" ? params.modeConfig.id.trim().toLowerCase() : params.modeId;
        const existing = rawId ? state.modes.find((m) => m.id === rawId) : undefined;
        let parsed: CustomModeConfig;
        try {
          parsed = parseEditableModeInput(JSON.stringify(params.modeConfig), rawId, existing);
        } catch (error) {
          return errResult(error instanceof Error ? error.message : "invalid modeConfig");
        }
        state.modes = addCustomMode(state.modes, parsed);
        const shouldActivate = params.activate !== false && (!state.modeLocked || parsed.id === state.mode || params.modeLocked === false);
        if (params.modeLocked === false) state.modeLocked = false;
        if (shouldActivate && parsed.enabled !== false) {
          state.activeModeId = parsed.id;
          state.mode = parsed.id;
        }
        persistConfig(state);
        syncUiAfterChange(deps, ctx, false);
        const snapshot = buildStatusSummary(deps, ctx, false);
        return { content: [{ type: "text", text: `Saved mode "${parsed.id}" (${parsed.name}).\n${snapshot.text}` }], details: snapshot.details };
      }

      if (params.action === "remove_mode" || params.action === "toggle_mode") {
        const id = (params.modeId || "").trim().toLowerCase();
        if (!id || !state.modes.some((m) => m.id === id)) {
          return errResult(`unknown modeId "${id}". existing modes: ${state.modes.map((m) => m.id).join(", ")}`);
        }
        state.modes = params.action === "toggle_mode" ? toggleCustomMode(state.modes, id) : removeCustomMode(state.modes, id);
        state.activeModeId = normalizeActiveModeId({ mode: state.mode, activeModeId: state.activeModeId }, state.modes);
        state.mode = state.activeModeId;
        persistConfig(state);
        syncUiAfterChange(deps, ctx, true);
        const snapshot = buildStatusSummary(deps, ctx, false);
        return { content: [{ type: "text", text: `${params.action === "toggle_mode" ? "Toggled" : "Removed"} mode "${id}".\n${snapshot.text}` }], details: snapshot.details };
      }

      if (params.action === "reset_modes") {
        state.modes = getDefaultFactoryModes(state.sourceLang, state.explainLang);
        state.activeModeId = normalizeActiveModeId({ mode: state.mode, activeModeId: state.activeModeId }, state.modes);
        state.mode = state.activeModeId;
        persistConfig(state);
        syncUiAfterChange(deps, ctx, true);
        const snapshot = buildStatusSummary(deps, ctx, false);
        return { content: [{ type: "text", text: `Reset modes to factory defaults.\n${snapshot.text}` }], details: snapshot.details };
      }

      if (params.action === "set") {
        if (params.modeLocked === false) state.modeLocked = false;
        const requestedMode = params.mode !== undefined ? resolveModeInput(state, params.mode) : undefined;
        if (params.mode !== undefined && !requestedMode) {
          return errResult(`unknown mode "${params.mode}". valid modes: off, ${state.modes.filter((m) => m.enabled !== false).map((m) => m.id).join(", ")}`);
        }
        if (requestedMode && state.modeLocked && requestedMode !== state.mode) {
          return errResult(`mode is locked on "${state.mode}"; pass modeLocked: false to unlock`);
        }

        const requestedDefault = params.defaultMode !== undefined ? resolveModeInput(state, params.defaultMode) : undefined;
        if (params.defaultMode !== undefined && !requestedDefault) {
          return errResult(`unknown defaultMode "${params.defaultMode}". valid modes: off, ${state.modes.filter((m) => m.enabled !== false).map((m) => m.id).join(", ")}`);
        }

        if (params.reasoning !== undefined && !REASONING_LEVELS.includes(params.reasoning)) {
          return errResult(`invalid reasoning "${params.reasoning}". valid values: ${REASONING_LEVELS.join(", ")}`);
        }

        if (params.swapLangs) {
          const prevSource = state.sourceLang;
          state.sourceLang = state.targetLang;
          state.targetLang = prevSource;
        }
        if (params.sourceLang) {
          state.sourceLang = normalizeLangCode(params.sourceLang);
          if (!params.targetLang && state.targetLang === state.sourceLang) {
            state.targetLang = state.sourceLang === "en" ? "zh" : "en";
          }
        }
        if (params.targetLang) state.targetLang = normalizeLangCode(params.targetLang);
        if (params.explainLang) {
          state.explainLang = normalizeLangCode(params.explainLang);
        } else if (params.sourceLang || params.swapLangs) {
          state.explainLang = state.sourceLang === "zh" || state.sourceLang === "tw" ? "zh" : state.sourceLang;
        }

        if (requestedMode) {
          state.mode = requestedMode;
          state.activeModeId = requestedMode;
        }
        if (params.selectedModel !== undefined) state.selectedModel = normalizeSelectedModel(params.selectedModel);
        if (params.reasoning !== undefined) {
          state.reasoning = params.reasoning;
          state.modes = state.modes.map((m) =>
            m.id === state.activeModeId && m.reasoning !== undefined ? { ...m, reasoning: params.reasoning } : m
          );
        }
        if (params.replyInSourceLang !== undefined) state.replyInSourceLang = params.replyInSourceLang;
        if (params.modeLocked !== undefined) state.modeLocked = params.modeLocked;

        const patch: Partial<LingualConfig> = {};
        if (requestedDefault) patch.defaultMode = requestedDefault;
        if (params.globalKillList) patch.globalKillList = params.globalKillList.map((s) => s.trim()).filter(Boolean);
        persistConfig(state, patch);
        syncUiAfterChange(deps, ctx, requestedMode === "off");
        const snapshot = buildStatusSummary(deps, ctx, false);
        return { content: [{ type: "text", text: `Updated pi-lingual settings.\n${snapshot.text}` }], details: snapshot.details };
      }

      return errResult(`unsupported action "${String(params.action)}"`);
    },
  });
}

export { copyToClipboard };
