import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { CustomModeConfig, ExtensionState, LingualConfig, ModeDelivery, ModeHud, ReasoningEffort } from "./types.js";
import type { LingualSessionController } from "./fsm.js";
import type { HudManager } from "./hud.js";
import { addCustomMode, getDefaultFactoryModes, getPresetLoadout, listPresetLoadouts, parseEditableModeInput, pickPrimaryContent, removeCustomMode, toEditableModeView, toggleCustomMode } from "./modes.js";
import { formatLanguageList, normalizeLangCode, resolveLanguageName, SUPPORTED_LANG_CODES } from "./languages.js";
import { loadUserLingualConfig, normalizeActiveModeId, normalizeLingualModeInput, normalizeSelectedModel, saveUserLingualConfig } from "./config.js";
import { formatModePickerLines, type ModePickerOption } from "./layout/card.js";
import { copyToClipboard } from "./context.js";
import { createModelCompleter, listSelectableModels, resolveTargetModelDetails, type PiSettingsSnapshot } from "./completer.js";
import { generateModeDraft } from "./engine.js";

export interface CommandDeps { state: ExtensionState; session: LingualSessionController; hud: HudManager; getSettings?: () => PiSettingsSnapshot | undefined; clearPendingTimers?: () => void }

export interface CommandHandlers {
  masterCommandHandler: (args: string | undefined, ctx: ExtensionContext) => Promise<void>;
  switchLangHandler: (args: string | undefined, ctx: ExtensionContext) => Promise<void>;
  copyLastHandler: (args: string | undefined, ctx: ExtensionContext) => Promise<void>;
}

interface CompletionItem { value: string; label: string; description?: string }

const REASONING_LEVELS: ReasoningEffort[] = ["off", "minimal", "low", "medium", "high"];
const DIALOG = { blockedKind: "question" } as const;
const MODE_OPS = ["list", "new", "edit", "clone", "add", "rm", "toggle", "reset"];
const DELIVERIES: ModeDelivery[] = ["hud", "editor", "clipboard"];
const SUBCOMMAND_HINTS: Record<string, string> = {
  mode: "custom modes: new, edit, clone, list, add, rm, toggle, reset",
  loadout: "apply a preset loadout", lang: "language pair", model: "translation model",
  reasoning: "thinking effort", reply: "reply in source language", default: "default mode for new sessions",
  lock: "lock current mode", unlock: "unlock current mode", status: "show settings",
  copy: "copy current card", last: "redraw last card", help: "usage",
};

function notify(ctx: ExtensionContext, message: string, type: "info" | "warning" | "error" = "info"): void {
  try { ctx.ui.notify(message, type); } catch {}
}

export function createCommandHandlers(deps: CommandDeps): CommandHandlers {
  const { state, session, hud } = deps;

  const persist = (patch: Partial<LingualConfig>): void =>
    saveUserLingualConfig({
      mode: state.mode, activeModeId: state.activeModeId, modes: state.modes, sourceLang: state.sourceLang,
      targetLang: state.targetLang, explainLang: state.explainLang, selectedModel: state.selectedModel,
      reasoning: state.reasoning, modeLocked: state.modeLocked, replyInSourceLang: state.replyInSourceLang, ...patch,
    });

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

  const rebindModes = (modes: CustomModeConfig[], ctx: ExtensionContext): void => {
    state.modes = modes;
    state.activeModeId = normalizeActiveModeId({ mode: state.mode, activeModeId: state.activeModeId }, state.modes);
    state.mode = state.activeModeId;
    persist({});
    hud.updateFooter(ctx);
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
    if (ctx.hasUI && typeof ctx.ui.select === "function") {
      const labels = options.map((o) => `${o.index}. ${o.name}${o.active ? " ●" : ""}`);
      const picked = await ctx.ui.select("Lingual mode", labels, DIALOG);
      if (!picked) return;
      const match = options[labels.indexOf(picked)] || options.find((o) => picked.includes(o.name));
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

  const activateSavedMode = (mode: CustomModeConfig, ctx: ExtensionContext): void => {
    state.modes = addCustomMode(state.modes, mode);
    if (state.modeLocked) {
      persist({});
      notify(ctx, `[lingual] mode saved (mode locked on ${state.mode}): ${mode.name} (${mode.id})`);
      return;
    }
    state.activeModeId = mode.id;
    state.mode = mode.id;
    persist({});
    hud.updateFooter(ctx);
    notify(ctx, `[lingual] mode saved: ${mode.name} (${mode.id})`);
  };

  const addMode = (parts: string[], ctx: ExtensionContext): void => {
    const [id, name, third, fourth, fifth] = parts;
    const usage = "[lingual] usage: /lingual mode add <id> <name> <hud|editor|clipboard> [prompt...]";
    if (!id || !name || !third) return notify(ctx, usage, "warning");
    let mode: CustomModeConfig;
    if (DELIVERIES.includes(third as ModeDelivery)) {
      const prompt = parts.slice(3).join(" ").trim();
      mode = { id, name, delivery: third as ModeDelivery, ...(prompt ? { prompt } : {}) };
    } else if (third === "pass-through" || third === "transform") {
      const hud: ModeHud = fourth === "preview" || fourth === "none" ? fourth : "tree";
      mode = { id, name, flow: "translate", action: third, hud, target: fifth === "clipboard" ? "clipboard" : "agent" };
    } else return notify(ctx, usage, "warning");
    state.modes = addCustomMode(state.modes, mode);
    persist({});
    notify(ctx, `[lingual] mode added: ${id} (${name})`);
  };

  const createMode = async (description: string, ctx: ExtensionContext): Promise<void> => {
    let desc = description.trim();
    if (!desc && ctx.hasUI && typeof ctx.ui.input === "function") {
      const prompted = await ctx.ui.input("Describe custom mode", "e.g. Rewrite rough notes into polite English emails, copy to clipboard", DIALOG);
      desc = (prompted || "").trim();
    }
    if (!desc) return notify(ctx, "[lingual] usage: /lingual mode new <description>", "warning");
    try { ctx.ui.setStatus("lingual", ctx.ui.theme.fg("accent", "⋯ [lingual] generating mode draft...")); } catch {}
    const draft = await generateModeDraft(desc, {
      sourceLang: state.sourceLang, targetLang: state.targetLang, explainLang: state.explainLang,
      complete: createModelCompleter(ctx, { getSelectedModel: () => state.selectedModel, reasoning: "off", getSettings: deps.getSettings }),
    });
    let payload = JSON.stringify(draft, null, 2);
    if (ctx.hasUI && typeof ctx.ui.editor === "function") {
      const edited = await ctx.ui.editor("Review & save custom mode (JSON)", payload);
      if (!edited || !edited.trim()) {
        hud.updateFooter(ctx);
        return notify(ctx, "[lingual] mode creation cancelled");
      }
      payload = edited;
    }
    try {
      activateSavedMode(parseEditableModeInput(payload, draft.id), ctx);
    } catch (error) {
      hud.updateFooter(ctx);
      notify(ctx, `[lingual] mode not saved: ${error instanceof Error ? error.message : "invalid JSON"}`, "error");
    }
  };

  const editMode = async (args: string, ctx: ExtensionContext): Promise<void> => {
    if (!ctx.hasUI || typeof ctx.ui.editor !== "function") return notify(ctx, "[lingual] mode editing needs the interactive UI", "warning");
    const requested = args.trim() || (state.mode === "off" ? "" : state.activeModeId);
    const existing = requested ? state.modes.find((m) => m.id === requested) : state.modes[0];
    if (!existing) return notify(ctx, "[lingual] no mode to edit; pass a mode id", "warning");
    const edited = await ctx.ui.editor(`Edit custom mode (${existing.id})`, JSON.stringify(toEditableModeView(existing), null, 2));
    if (!edited || !edited.trim()) return notify(ctx, "[lingual] mode edit cancelled");
    try {
      const parsed = parseEditableModeInput(edited, existing.id, existing);
      state.modes = addCustomMode(state.modes, parsed);
      persist({});
      if (parsed.id === state.activeModeId && state.mode !== "off") {
        hud.updateFooter(ctx);
        hud.refreshActiveView(ctx);
      }
      notify(ctx, `[lingual] mode saved: ${parsed.name} (${parsed.id})`);
    } catch (error) {
      notify(ctx, `[lingual] mode not saved: ${error instanceof Error ? error.message : "invalid JSON"}`, "error");
    }
  };

  const cloneMode = (args: string, ctx: ExtensionContext): void => {
    const parts = args.trim().split(/\s+/).filter(Boolean);
    const srcId = parts[0];
    if (!srcId) return notify(ctx, "[lingual] usage: /lingual mode clone <id> [new-id]", "warning");
    const src = state.modes.find((m) => m.id === srcId) || getPresetLoadout(srcId, state.sourceLang, state.explainLang);
    if (!src) return notify(ctx, `[lingual] unknown mode "${srcId}"`, "warning");
    const base = (parts[1] || `${src.id}-custom`).toLowerCase();
    let newId = base;
    for (let n = 2; state.modes.some((m) => m.id === newId); n++) newId = `${base}-${n}`;
    const name = parts[1] ? src.name : `${src.name} (custom)`;
    activateSavedMode({ ...src, id: newId, name, slots: src.slots?.map((s) => ({ ...s })) }, ctx);
  };

  const manageModes = async (args: string, ctx: ExtensionContext): Promise<void> => {
    const parts = args.trim().split(/\s+/).filter(Boolean);
    const op = (parts[0] || "list").toLowerCase();
    const rest = parts.slice(1);
    if (op === "list") {
      const lines = state.modes.map((m, i) => `  [${i + 1}] ${m.id} · ${m.name} · ${m.delivery ?? `${m.flow ?? "translate"}/${m.action ?? "transform"}/${m.hud ?? "tree"}/${m.target ?? "agent"}`} · ${m.enabled !== false ? "on" : "off"}`);
      return notify(ctx, ["[lingual] modes:", ...lines].join("\n"));
    }
    if (op === "reset") {
      rebindModes(getDefaultFactoryModes(state.sourceLang, state.explainLang), ctx);
      return notify(ctx, "[lingual] modes reset to factory defaults");
    }
    if (op === "add") return addMode(rest, ctx);
    if (op === "new") return createMode(rest.join(" "), ctx);
    if (op === "edit") return editMode(rest.join(" "), ctx);
    if (op === "clone") return cloneMode(rest.join(" "), ctx);
    if (op === "rm" || op === "remove" || op === "toggle") {
      if (!rest[0]) return notify(ctx, `[lingual] usage: /lingual mode ${op} <id>`, "warning");
      if (op === "toggle") {
        state.modes = toggleCustomMode(state.modes, rest[0]);
        persist({});
        return notify(ctx, `[lingual] mode toggled: ${rest[0]}`);
      }
      rebindModes(removeCustomMode(state.modes, rest[0]), ctx);
      return notify(ctx, `[lingual] mode removed: ${rest[0]}`);
    }
    notify(ctx, `[lingual] unknown mode command "${op}". try ${MODE_OPS.join(", ")}`, "warning");
  };

  const manageLoadouts = (args: string, ctx: ExtensionContext): void => {
    const id = args.trim().toLowerCase();
    if (!id || id === "list") {
      const lines = listPresetLoadouts().map((l) => `  ${l.id} · ${l.name} — ${l.description}`);
      return notify(ctx, ["[lingual] loadouts:", ...lines, "apply: /lingual loadout <id>"].join("\n"));
    }
    const loadout = getPresetLoadout(id, state.sourceLang, state.explainLang);
    if (!loadout) return notify(ctx, `[lingual] unknown loadout "${id}". try: ${listPresetLoadouts().map((l) => l.id).join(", ")}`, "warning");
    if (blockedByModeLock(loadout.id, ctx)) return;
    state.modes = addCustomMode(state.modes.filter((m) => m.id !== loadout.id), loadout);
    applyMode(loadout.id, ctx);
    notify(ctx, `[lingual] loadout applied: ${loadout.name}`);
  };

  const switchLang = (args: string, ctx: ExtensionContext): void => {
    const parts = args.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return notify(ctx, `[lingual] languages: ${state.sourceLang} ⇄ ${state.targetLang}`);
    if (parts[0].toLowerCase() === "list") return notify(ctx, formatLanguageList());
    if (parts.length >= 2) {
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
    if (ctx.hasUI && typeof ctx.ui.select === "function") {
      const picked = await ctx.ui.select("Lingual translation model", items.map((i) => i.label), DIALOG);
      const match = picked ? items.find((i) => i.label === picked) : undefined;
      if (match) setModelValue(match.value, ctx);
      return;
    }
    notify(ctx, [`[lingual] model: ${state.selectedModel} -> ${resolvedModel(ctx).label}`,
      ...items.map((i) => `  ${i.label}`)].join("\n"));
  };

  const setReasoning = (args: string, ctx: ExtensionContext): void => {
    const value = args.trim().toLowerCase() as ReasoningEffort;
    if (!value) return notify(ctx, `[lingual] reasoning: ${state.reasoning} (${REASONING_LEVELS.join("|")})`);
    if (!REASONING_LEVELS.includes(value)) return notify(ctx, `[lingual] usage: /lingual reasoning ${REASONING_LEVELS.join("|")}`, "warning");
    state.reasoning = value;
    state.modes = state.modes.map((m) =>
      m.id === state.activeModeId && m.reasoning !== undefined ? { ...m, reasoning: value } : m
    );
    persist({});
    notify(ctx, `[lingual] reasoning effort: ${value}`);
  };

  const setReply = (args: string, ctx: ExtensionContext): void => {
    const value = args.trim().toLowerCase();
    if (!value) return notify(ctx, `[lingual] reply in source language: ${state.replyInSourceLang ? "on" : "off"}`);
    const next = value === "toggle" ? !state.replyInSourceLang : value === "on" ? true : value === "off" ? false : undefined;
    if (next === undefined) return notify(ctx, "[lingual] usage: /lingual reply [on|off|toggle]", "warning");
    state.replyInSourceLang = next;
    persist({});
    notify(ctx, `[lingual] reply in source language: ${next ? "on" : "off"}`);
  };

  const setDefaultMode = (args: string, ctx: ExtensionContext): void => {
    const value = args.trim();
    if (!value) return notify(ctx, `[lingual] default mode: ${loadUserLingualConfig().defaultMode || "companion"}`);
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
      `  ${state.modeLocked ? "locked" : "unlocked"}`,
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

  const showHelp = (ctx: ExtensionContext): void => {
    notify(ctx, [
      `[lingual] ${state.sourceLang} ⇄ ${state.targetLang}`,
      "  /lingual · picker     /lingual 0|1|2|<id> · switch mode",
      "  mode [list|new|edit|clone|add|rm|toggle|reset]   loadout [list|<id>]",
      "  lang [list|<code>|<src> <target>]   model [<id>|fast|session]",
      "  reasoning [off|minimal|low|medium|high]   reply [on|off|toggle]",
      "  default [<mode>] · lock · unlock · status · copy · last · help",
      "  keys: alt+c copy · alt+r rewrite editor",
    ].join("\n"));
  };

  const actions: Record<string, (rest: string, ctx: ExtensionContext) => Promise<void> | void> = {
    mode: (rest, ctx) => (rest ? manageModes(rest, ctx) : showModePicker(ctx)),
    loadout: manageLoadouts, lang: switchLang,
    model: (rest, ctx) => (rest ? setModelValue(rest, ctx) : chooseModel(ctx)),
    reasoning: setReasoning, reply: setReply, default: setDefaultMode,
    lock: (_rest, ctx) => setLock(true, ctx), unlock: (_rest, ctx) => setLock(false, ctx),
    status: (_rest, ctx) => showStatus(ctx), copy: copyLast,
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

/**
 * Argument completions for `/lingual`, `/l`, and `/lang`. Values are whole argument strings because
 * Pi replaces the entire argument prefix on accept.
 */
export function createLingualArgumentCompleter(
  state: ExtensionState,
  surface: "lingual" | "lang" = "lingual"
): (prefix: string) => CompletionItem[] | null {
  const enabledModes = () => state.modes.filter((m) => m.enabled !== false);
  const join = (head: string[], suffix: string): string => [...head, suffix].join(" ");
  const collect = (items: CompletionItem[], current: string): CompletionItem[] | null => {
    const pool = current ? items.filter((i) => `${i.value} ${i.label}`.toLowerCase().includes(current.toLowerCase())) : items;
    return pool.length > 0 ? pool : null;
  };
  const langItems = (head: string[], codes: readonly string[]) => codes.map((code) => ({ value: join(head, code), label: code, description: resolveLanguageName(code) }));
  return (prefix: string): CompletionItem[] | null => {
    const text = prefix || "";
    const trailing = /\s$/.test(text);
    const head = text.trim() ? text.trim().split(/\s+/) : [];
    const current = trailing || head.length === 0 ? "" : head.pop()!;
    if (surface === "lang") {
      if (head.length === 0) return collect([...langItems([], SUPPORTED_LANG_CODES), { value: "list", label: "list", description: "all supported languages" }], current);
      return head.length === 1 ? collect(langItems(head, SUPPORTED_LANG_CODES.filter((c) => c !== head[0])), current) : null;
    }
    if (head.length === 0) {
      return collect([...Object.entries(SUBCOMMAND_HINTS).map(([value, description]) => ({ value, label: value, description })),
        ...enabledModes().map((m) => ({ value: m.id, label: m.id, description: m.name }))], current);
    }
    const [first, second] = head;
    if (first === "mode" && head.length === 1) return collect(MODE_OPS.map((op) => ({ value: join(head, op), label: op })), current);
    if (first === "mode" && head.length === 2 && ["rm", "remove", "toggle", "edit", "clone"].includes(second)) {
      return collect(enabledModes().map((m) => ({ value: join(head, m.id), label: m.id, description: m.name })), current);
    }
    if (first === "mode") return null;
    if (first === "loadout" || first === "preset") {
      if (head.length !== 1) return null;
      return collect([...listPresetLoadouts().map((l) => ({ value: join(head, l.id), label: l.id, description: l.name })),
        { value: join(head, "list"), label: "list" }], current);
    }
    if (first === "lang" || first === "language") {
      const codes = head.length === 2 ? SUPPORTED_LANG_CODES.filter((c) => c !== head[1]) : head.length === 1 ? SUPPORTED_LANG_CODES : [];
      return codes.length > 0 ? collect(langItems(head, codes), current) : null;
    }
    if (head.length !== 1) return null;
    if (first === "model") {
      const values = Array.from(new Set(["fast", "session", "auto", state.selectedModel].filter(Boolean)));
      return collect(values.map((value) => ({ value: join(head, value), label: value })), current);
    }
    if (first === "reasoning" || first === "effort") return collect(REASONING_LEVELS.map((value) => ({ value: join(head, value), label: value })), current);
    if (first === "reply") return collect(["on", "off", "toggle"].map((value) => ({ value: join(head, value), label: value })), current);
    return first === "default" ? collect(enabledModes().map((m) => ({ value: join(head, m.id), label: m.id, description: m.name })), current) : null;
  };
}
