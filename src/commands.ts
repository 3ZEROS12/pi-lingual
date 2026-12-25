import path from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { ExtensionState, LingualConfig, ReasoningEffort } from "./types.js";
import type { LingualSessionController } from "./fsm.js";
import type { HudManager } from "./hud.js";
import { addCustomMode, getPresetLoadout, listPresetLoadouts, pickPrimaryContent } from "./modes.js";
import { formatLanguageList, normalizeLangCode, resolveLanguageName } from "./languages.js";
import { getPiAgentDir, loadUserLingualConfig, normalizeLingualModeInput, normalizeSelectedModel, saveUserLingualConfig } from "./config.js";
import { formatModePickerLines, type ModePickerOption } from "./layout/card.js";
import { copyToClipboard } from "./context.js";
import { listSelectableModels, resolveTargetModelDetails, type PiSettingsSnapshot } from "./completer.js";
import { createLingualArgumentCompleter, REASONING_LEVELS } from "./completions.js";
import { createModeCommandHandler } from "./mode-commands.js";
import { readHistory } from "./history.js";
import { openPreviewFile, writePreviewSnapshot } from "./preview.js";
import {
  hasInteractiveSelect,
  pickDefaultModeInteractive,
  pickLangPairInteractive,
  pickLoadoutInteractive,
  pickReasoningInteractive,
  pickReplyInteractive,
  pickSettingsHubAction,
} from "./pickers.js";

export { createLingualArgumentCompleter };

export interface CommandDeps { state: ExtensionState; session: LingualSessionController; hud: HudManager; getSettings?: () => PiSettingsSnapshot | undefined; clearPendingTimers?: () => void; openPreview?: (file: string) => boolean | Promise<boolean> }

export interface CommandHandlers {
  masterCommandHandler: (args: string | undefined, ctx: ExtensionContext) => Promise<void>;
  switchLangHandler: (args: string | undefined, ctx: ExtensionContext) => Promise<void>;
  copyLastHandler: (args: string | undefined, ctx: ExtensionContext) => Promise<void>;
}

const DIALOG = { blockedKind: "question" } as const;

function notify(ctx: ExtensionContext, message: string, type: "info" | "warning" | "error" = "info"): void {
  try { ctx.ui.notify(message, type); } catch {}
}

export function createCommandHandlers(deps: CommandDeps): CommandHandlers {
  const { state, session, hud } = deps;

  const persist = (patch: Partial<LingualConfig>): void => {
    state.configured = true;
    saveUserLingualConfig({
      mode: state.mode, activeModeId: state.activeModeId, modes: state.modes, sourceLang: state.sourceLang,
      targetLang: state.targetLang, explainLang: state.explainLang, selectedModel: state.selectedModel,
      reasoning: state.reasoning, modeLocked: state.modeLocked, replyInSourceLang: state.replyInSourceLang,
      configured: true, ...patch,
    });
  };

  const resolvedModel = (ctx: ExtensionContext, value = state.selectedModel) =>
    resolveTargetModelDetails(ctx, value, deps.getSettings?.());

  const applyMode = (modeId: string, ctx: ExtensionContext): void => {
    state.mode = modeId;
    state.activeModeId = modeId;
    persist({});
    hud.updateFooter(ctx);
    if (modeId === "off") {
      deps.clearPendingTimers?.();
      session.abortActive();
      session.clearPagination();
      try { ctx.ui.setWidget("lingual_hud", undefined); } catch {}
      return;
    }
    hud.refreshActiveView(ctx);
  };

  const blockedByModeLock = (targetId: string, ctx: ExtensionContext): boolean => {
    if (!state.modeLocked || targetId === state.mode) return false;
    notify(ctx, "[lingual] mode is locked (run /lingual unlock to change)", "warning");
    return true;
  };

  const resolveModeArg = (raw: string): string | null => {
    const value = raw.trim();
    if (!value) return null;
    const lowered = value.toLowerCase();
    if (lowered === "off" || lowered === "0") return "off";
    const aliased = normalizeLingualModeInput(lowered);
    if (aliased) return aliased;
    const index = Number(value);
    const enabled = state.modes.filter((m) => m.enabled !== false);
    if (Number.isInteger(index) && index > 0 && index <= enabled.length) return enabled[index - 1].id;
    return state.modes.find((m) => m.id.toLowerCase() === lowered)?.id
      || state.modes.find((m) => m.name.toLowerCase() === lowered)?.id || null;
  };

  const showModePicker = async (ctx: ExtensionContext): Promise<void> => {
    const options: ModePickerOption[] = [
      { index: 0, id: "off", name: "Off", active: state.mode === "off" },
      ...state.modes.filter((m) => m.enabled !== false).map((mode, i) => ({
        index: i + 1, id: mode.id, name: mode.name, description: mode.description, active: state.mode === mode.id })),
    ];
    if (hasInteractiveSelect(ctx) && typeof ctx.ui.select === "function") {
      const modeLabels = options.map((o) => `${o.index}. ${o.name}${o.active ? " ●" : ""}`);
      const langAction = `⚙ Language pair (${state.sourceLang} ⇄ ${state.targetLang})...`;
      const loadoutAction = "⚙ Preset loadout (spec, commit, oss, yap)...";
      const modelAction = `⚙ Translation model (${state.selectedModel})...`;
      const settingsAction = "⚙ Settings & help (reasoning, reply, modes, lock)...";
      const picked = await ctx.ui.select(
        `Lingual (${state.sourceLang} ⇄ ${state.targetLang} · ${state.mode})`,
        [...modeLabels, langAction, loadoutAction, modelAction, settingsAction],
        DIALOG
      );
      if (!picked) return;
      if (picked === langAction) return switchLang("", ctx);
      if (picked === loadoutAction) return manageLoadouts("", ctx);
      if (picked === modelAction) return chooseModel(ctx);
      if (picked === settingsAction) {
        const next = await pickSettingsHubAction(state, ctx);
        if (!next) return;
        if (next === "modes") return manageModes("", ctx);
        if (next === "reasoning") return setReasoning("", ctx);
        if (next === "reply") return setReply("", ctx);
        if (next === "default") return setDefaultMode("", ctx);
        if (next === "lock") return setLock(!state.modeLocked, ctx);
        if (next === "status") return showStatus(ctx);
        return showHelp(ctx);
      }
      const match = options[modeLabels.indexOf(picked)] || options.find((o) => picked.includes(o.name));
      if (match) {
        if (blockedByModeLock(match.id, ctx)) return;
        applyMode(match.id, ctx);
      }
      return;
    }
    notify(ctx, formatModePickerLines(options, `${state.sourceLang} ⇄ ${state.targetLang}`).join("\n"));
  };

  const setModeHandler = (args: string, ctx: ExtensionContext): void => {
    const modeId = resolveModeArg(args);
    if (!modeId) return notify(ctx, `[lingual] unknown mode "${args.trim()}". run /lingual for the picker`, "warning");
    if (blockedByModeLock(modeId, ctx)) return;
    applyMode(modeId, ctx);
  };

  const manageModes = createModeCommandHandler({
    state,
    hud,
    getSettings: deps.getSettings,
    persist,
    notify,
    showModePicker,
  });

  const manageLoadouts = async (args: string, ctx: ExtensionContext): Promise<void> => {
    const raw = args.trim().toLowerCase();
    if (!raw && hasInteractiveSelect(ctx)) {
      const picked = await pickLoadoutInteractive(state, ctx);
      if (picked) return manageLoadouts(picked, ctx);
      return;
    }
    if (!raw || raw === "list") {
      const lines = listPresetLoadouts().map((l) => `  ${l.id} · ${l.name} — ${l.description}`);
      return notify(ctx, ["[lingual] loadouts:", ...lines, "apply: /lingual loadout <id>"].join("\n"));
    }
    const loadout = getPresetLoadout(raw, state.sourceLang, state.explainLang);
    if (!loadout) return notify(ctx, `[lingual] unknown loadout "${raw}". try: ${listPresetLoadouts().map((l) => l.id).join(", ")}`, "warning");
    if (blockedByModeLock(loadout.id, ctx)) return;
    state.modes = addCustomMode(state.modes.filter((m) => m.id !== loadout.id), loadout);
    applyMode(loadout.id, ctx);
    notify(ctx, `[lingual] loadout applied: ${loadout.name}`);
  };

  const switchLang = async (args: string, ctx: ExtensionContext): Promise<void> => {
    const parts = args.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) {
      if (hasInteractiveSelect(ctx)) {
        const picked = await pickLangPairInteractive(state, ctx);
        if (!picked) return;
        if (picked.kind === "swap") return switchLang("swap", ctx);
        if (picked.sourceLang && picked.targetLang) return switchLang(`${picked.sourceLang} ${picked.targetLang}`, ctx);
        return;
      }
      return notify(ctx, `[lingual] languages: ${state.sourceLang} ⇄ ${state.targetLang} (use /lingual lang <src> <target> or /lingual lang swap)`);
    }
    if (parts[0].toLowerCase() === "list") {
      return notify(ctx, `[lingual] languages (${state.sourceLang} ⇄ ${state.targetLang}): ${formatLanguageList()}\n  tip: run /lingual lang for interactive picker, /lingual lang swap, or ask the agent`);
    }
    if (parts[0].toLowerCase() === "swap") {
      const nextSource = state.targetLang;
      state.targetLang = state.sourceLang;
      state.sourceLang = nextSource;
    } else if (parts.length >= 2) {
      state.sourceLang = normalizeLangCode(parts[0]);
      state.targetLang = normalizeLangCode(parts[1]);
    } else {
      state.sourceLang = normalizeLangCode(parts[0]);
      if (state.targetLang === state.sourceLang) state.targetLang = state.sourceLang === "en" ? "zh" : "en";
    }
    state.explainLang = state.sourceLang === "zh" || state.sourceLang === "tw" ? "zh" : state.sourceLang;
    persist({});
    hud.updateFooter(ctx);
    hud.refreshActiveView(ctx);
    notify(ctx, `[lingual] languages: ${resolveLanguageName(state.sourceLang)} ⇄ ${resolveLanguageName(state.targetLang)}`);
  };

  const setModelValue = (value: string, ctx: ExtensionContext): void => {
    state.selectedModel = normalizeSelectedModel(value);
    persist({});
    notify(ctx, `[lingual] translation model: ${state.selectedModel} -> ${resolvedModel(ctx).label}`);
  };

  const chooseModel = async (ctx: ExtensionContext): Promise<void> => {
    const items: Array<{ label: string; value: string }> = [
      { label: `fast · Same-provider lightweight (${resolvedModel(ctx, "fast").label})`, value: "fast" },
      { label: "session · Follow active chat model", value: "session" },
      ...listSelectableModels(ctx, deps.getSettings?.()).map((entry) => ({
        label: `${state.selectedModel === entry.id ? "● " : ""}${entry.id} · ${entry.costHint}`, value: entry.id,
      })),
    ];
    if (hasInteractiveSelect(ctx) && typeof ctx.ui.select === "function") {
      const picked = await ctx.ui.select("Lingual translation model", items.map((i) => i.label), DIALOG);
      const match = picked ? items.find((i) => i.label === picked) : undefined;
      if (match) setModelValue(match.value, ctx);
      return;
    }
    notify(ctx, [`[lingual] model: ${state.selectedModel} -> ${resolvedModel(ctx).label}`, ...items.map((i) => `  ${i.label}`)].join("\n"));
  };

  const setReasoning = async (args: string, ctx: ExtensionContext): Promise<void> => {
    let value = args.trim().toLowerCase() as ReasoningEffort;
    if (!value) {
      if (hasInteractiveSelect(ctx)) {
        const picked = await pickReasoningInteractive(state, ctx);
        if (!picked) return;
        value = picked;
      } else {
        return notify(ctx, `[lingual] reasoning: ${state.reasoning} (${REASONING_LEVELS.join("|")})`);
      }
    }
    if (!REASONING_LEVELS.includes(value)) return notify(ctx, `[lingual] usage: /lingual reasoning ${REASONING_LEVELS.join("|")}`, "warning");
    state.reasoning = value;
    state.modes = state.modes.map((m) =>
      m.id === state.activeModeId && m.reasoning !== undefined ? { ...m, reasoning: value } : m
    );
    persist({});
    notify(ctx, `[lingual] reasoning effort: ${value}`);
  };

  const setReply = async (args: string, ctx: ExtensionContext): Promise<void> => {
    let value = args.trim().toLowerCase();
    if (!value) {
      if (hasInteractiveSelect(ctx)) {
        const picked = await pickReplyInteractive(state, ctx);
        if (!picked) return;
        value = picked;
      } else {
        return notify(ctx, `[lingual] reply in source language: ${state.replyInSourceLang ? "on" : "off"}`);
      }
    }
    const next = value === "toggle" ? !state.replyInSourceLang : value === "on" ? true : value === "off" ? false : undefined;
    if (next === undefined) return notify(ctx, "[lingual] usage: /lingual reply [on|off|toggle]", "warning");
    state.replyInSourceLang = next;
    persist({});
    notify(ctx, `[lingual] reply in source language: ${next ? "on" : "off"}`);
  };

  const setDefaultMode = async (args: string, ctx: ExtensionContext): Promise<void> => {
    let value = args.trim();
    if (!value) {
      if (hasInteractiveSelect(ctx)) {
        const picked = await pickDefaultModeInteractive(state, ctx);
        if (!picked) return;
        value = picked;
      } else {
        return notify(ctx, `[lingual] default mode: ${loadUserLingualConfig().defaultMode || "companion"}`);
      }
    }
    const modeId = resolveModeArg(value);
    if (!modeId) return notify(ctx, `[lingual] unknown mode "${value}"`, "warning");
    persist({ defaultMode: modeId });
    notify(ctx, `[lingual] default mode: ${modeId}`);
  };

  const setLock = (locked: boolean, ctx: ExtensionContext): void => {
    state.modeLocked = locked;
    persist({});
    notify(ctx, `[lingual] mode ${locked ? "locked" : "unlocked"}`);
  };

  const showStatus = (ctx: ExtensionContext): void => {
    const rt = hud.activeRuntime();
    notify(ctx, [
      `[lingual] status · mode ${rt.name} (${rt.id})`,
      `  pair: ${state.sourceLang} ⇄ ${state.targetLang}`,
      `  model: ${state.selectedModel} -> ${resolvedModel(ctx).label}`,
      `  reasoning: ${state.reasoning} · replyInSourceLang: ${state.replyInSourceLang ? "on" : "off"}`,
      `  route: ${rt.action} · hud: ${rt.hud} · target: ${rt.target}`,
      `  modes: ${state.modes.filter((m) => m.enabled !== false).length}/${state.modes.length} · ${state.modeLocked ? "locked" : "unlocked"}`,
      `  config: ${path.join(getPiAgentDir(), "lingual.json")}`,
    ].join("\n"));
  };

  const copyLast = async (args: string, ctx: ExtensionContext): Promise<void> => {
    const result = session.getActiveResult() || session.getLastResult();
    if (!result) return notify(ctx, "[lingual] no active card to copy", "warning");
    const slots = (result.slots || []).filter((s) => s.role !== "source" && s.content.trim());
    const index = Number(args.trim());
    let chosen = Number.isInteger(index) && index >= 1 ? slots[index - 1]?.content : undefined;
    chosen ??= pickPrimaryContent(result, hud.activeRuntime());
    chosen ??= slots[0]?.content || result.spoken || result.written || "";
    if (!chosen || !chosen.trim()) return notify(ctx, "[lingual] no active card to copy", "warning");
    const copied = copyToClipboard(chosen);
    notify(ctx, copied ? "[lingual] copied card to clipboard" : "[lingual] clipboard utility unavailable", copied ? "info" : "warning");
  };

  const showLast = (ctx: ExtensionContext): void => {
    if (session.getReadyPages().length > 0) return hud.renderActiveCard(ctx);
    const result = session.getLastResult();
    if (!result) return notify(ctx, "[lingual] no previous card", "warning");
    hud.renderHudWidget(ctx, result, hud.activeRuntime());
  };

  const showPreview = async (ctx: ExtensionContext): Promise<void> => {
    const records = readHistory();
    const written = writePreviewSnapshot(records);
    if (!written) {
      notify(ctx, "[lingual] preview: could not write archive snapshot", "warning");
      return;
    }
    let opened = false;
    try {
      opened = typeof deps.openPreview === "function" ? await deps.openPreview(written.file) : await openPreviewFile(written.file);
    } catch {
      opened = false;
    }
    notify(
      ctx,
      opened
        ? `[lingual] preview: ${records.length} records -> ${written.file}`
        : `[lingual] preview: ${records.length} records -> ${written.file} (open the file manually)`,
      opened ? "info" : "warning"
    );
  };

  const showHelp = (ctx: ExtensionContext): void => {
    notify(ctx, [
      `[lingual] ${state.sourceLang} ⇄ ${state.targetLang} · mode: ${state.mode}`,
      "  /lingual · picker     /lingual 0|1|2|<id> · switch mode",
      "  mode [list|new|edit|clone|add|rm|toggle|reset]   loadout [list|<id>]",
      "  lang [list|swap|<code>|<src> <target>]   model [<id>|fast|session]",
      "  reasoning [off|minimal|low|medium|high]   reply [on|off|toggle]",
      "  default [<mode>] · lock · unlock · status · preview · copy · last · help",
      "  preview: write all archived translations to a local HTML snapshot and open it",
      "  tips: bare subcommands open pickers · Tab completes args · ask agent via lingual_config",
      "  keys: alt+c copy · alt+r rewrite editor",
    ].join("\n"));
  };

  const actions: Record<string, (rest: string, ctx: ExtensionContext) => Promise<void> | void> = {
    mode: manageModes, loadout: manageLoadouts, lang: switchLang,
    model: (rest, ctx) => (rest ? setModelValue(rest, ctx) : chooseModel(ctx)),
    reasoning: setReasoning, reply: setReply, default: setDefaultMode,
    lock: (_rest, ctx) => setLock(true, ctx), unlock: (_rest, ctx) => setLock(false, ctx),
    status: (_rest, ctx) => showStatus(ctx), preview: (_rest, ctx) => showPreview(ctx), copy: copyLast,
    last: (_rest, ctx) => showLast(ctx), help: (_rest, ctx) => showHelp(ctx),
  };
  const aliases: Record<string, string> = { modes: "mode", preset: "loadout", language: "lang", effort: "reasoning", "?": "help" };

  const masterCommandHandler = async (args: string | undefined, ctx: ExtensionContext): Promise<void> => {
    const trimmed = (args || "").trim();
    if (!trimmed) return showModePicker(ctx);
    const space = trimmed.indexOf(" ");
    const sub = (space === -1 ? trimmed : trimmed.slice(0, space)).toLowerCase();
    const action = actions[aliases[sub] || sub];
    if (action) return action(space === -1 ? "" : trimmed.slice(space + 1).trim(), ctx);
    return setModeHandler(trimmed, ctx);
  };

  return {
    masterCommandHandler,
    switchLangHandler: async (args, ctx) => switchLang(args || "", ctx),
    copyLastHandler: async (args, ctx) => copyLast(args || "", ctx),
  };
}
