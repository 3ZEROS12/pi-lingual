import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { CustomModeConfig, ExtensionState, LingualConfig, ModeDelivery, ModeHud } from "./types.js";
import type { HudManager } from "./hud.js";
import { createModelCompleter, type PiSettingsSnapshot } from "./completer.js";
import { MODE_OPS } from "./completions.js";
import { normalizeActiveModeId } from "./config.js";
import { generateModeDraft } from "./engine.js";
import {
  addCustomMode,
  getDefaultFactoryModes,
  getPresetLoadout,
  parseEditableModeInput,
  removeCustomMode,
  toEditableModeView,
  toggleCustomMode,
} from "./modes.js";
import { hasInteractiveSelect, pickModeIdInteractive, pickModeManagerAction } from "./pickers.js";

const DIALOG = { blockedKind: "question" } as const;
const DELIVERIES: ModeDelivery[] = ["hud", "editor", "clipboard"];

export interface ModeCommandDeps {
  state: ExtensionState;
  hud: HudManager;
  getSettings?: () => PiSettingsSnapshot | undefined;
  persist: (patch: Partial<LingualConfig>) => void;
  notify: (ctx: ExtensionContext, message: string, type?: "info" | "warning" | "error") => void;
  showModePicker: (ctx: ExtensionContext) => Promise<void>;
}

export function createModeCommandHandler(deps: ModeCommandDeps) {
  const { state, hud, persist, notify, showModePicker } = deps;

  const rebindModes = (modes: CustomModeConfig[], ctx: ExtensionContext): void => {
    state.modes = modes;
    state.activeModeId = normalizeActiveModeId({ mode: state.mode, activeModeId: state.activeModeId }, state.modes);
    state.mode = state.activeModeId;
    persist({});
    hud.updateFooter(ctx);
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
      const hudVariant: ModeHud = fourth === "preview" || fourth === "none" ? fourth : "tree";
      mode = { id, name, flow: "translate", action: third, hud: hudVariant, target: fifth === "clipboard" ? "clipboard" : "agent" };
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
    if (parts.length === 0 && hasInteractiveSelect(ctx)) {
      const chosen = await pickModeManagerAction(state, ctx);
      if (!chosen) return;
      if (chosen === "switch") return showModePicker(ctx);
      if (chosen === "edit") {
        const pickedId = await pickModeIdInteractive(state, ctx, "Select mode to edit");
        return pickedId ? editMode(pickedId, ctx) : undefined;
      }
      if (chosen === "clone") {
        const srcId = await pickModeIdInteractive(state, ctx, "Select mode or preset to clone", true);
        if (!srcId) return;
        const customId = typeof ctx.ui.input === "function"
          ? ((await ctx.ui.input("New mode id (optional)", `${srcId}-custom`, DIALOG)) || "").trim()
          : "";
        return cloneMode(customId ? `${srcId} ${customId}` : srcId, ctx);
      }
      return manageModes(chosen, ctx);
    }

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
    if (op === "clone") {
      if (!rest[0] && hasInteractiveSelect(ctx)) {
        const srcId = await pickModeIdInteractive(state, ctx, "Select mode or preset to clone", true);
        if (srcId) return cloneMode(srcId, ctx);
        return;
      }
      return cloneMode(rest.join(" "), ctx);
    }
    if (op === "rm" || op === "remove" || op === "toggle") {
      let targetId: string | undefined = rest[0];
      if (!targetId && hasInteractiveSelect(ctx)) {
        targetId = (await pickModeIdInteractive(state, ctx, `Select mode to ${op}`)) || undefined;
        if (!targetId) return;
      }
      if (!targetId) return notify(ctx, `[lingual] usage: /lingual mode ${op} <id>`, "warning");
      if (op === "toggle") {
        state.modes = toggleCustomMode(state.modes, targetId);
        persist({});
        return notify(ctx, `[lingual] mode toggled: ${targetId}`);
      }
      rebindModes(removeCustomMode(state.modes, targetId), ctx);
      return notify(ctx, `[lingual] mode removed: ${targetId}`);
    }
    notify(ctx, `[lingual] unknown mode command "${op}". try ${MODE_OPS.join(", ")}`, "warning");
  };

  return manageModes;
}
