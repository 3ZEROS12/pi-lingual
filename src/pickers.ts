import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { ExtensionState, ReasoningEffort } from "./types.js";
import { REASONING_LEVELS } from "./completions.js";
import { loadUserLingualConfig } from "./config.js";
import { resolveLanguageName, SUPPORTED_LANG_CODES } from "./languages.js";
import { listPresetLoadouts } from "./modes.js";

const DIALOG = { blockedKind: "question" } as const;

export function hasInteractiveSelect(ctx: ExtensionContext): boolean {
  return Boolean(ctx.hasUI && typeof ctx.ui?.select === "function");
}

function leadingToken(choice: string): string {
  return choice.split(/\s+·\s+/)[0]?.trim() || "";
}

export interface LangPairChoice {
  kind: "swap" | "pair";
  sourceLang?: string;
  targetLang?: string;
}

export async function pickLangPairInteractive(
  state: ExtensionState,
  ctx: ExtensionContext
): Promise<LangPairChoice | null> {
  if (!hasInteractiveSelect(ctx) || typeof ctx.ui.select !== "function") return null;

  const swapLabel = `⇄ Swap (${state.targetLang} ⇄ ${state.sourceLang})`;
  const customLabel = "Custom ISO code...";
  const srcOptions = [
    swapLabel,
    ...SUPPORTED_LANG_CODES.map(
      (code) => `${code} · ${resolveLanguageName(code)}${code === state.sourceLang ? " ●" : ""}`
    ),
    ...(typeof ctx.ui.input === "function" ? [customLabel] : []),
  ];

  const pickedSrc = await ctx.ui.select(
    `Lingual source language (${state.sourceLang} ⇄ ${state.targetLang})`,
    srcOptions,
    DIALOG
  );
  if (!pickedSrc) return null;
  if (pickedSrc === swapLabel) return { kind: "swap" };

  let sourceLang = leadingToken(pickedSrc);
  if (pickedSrc === customLabel && typeof ctx.ui.input === "function") {
    const raw = await ctx.ui.input("Source language code (ISO)", "e.g. zh, en, ja, ko, es, pt", DIALOG);
    sourceLang = (raw || "").trim();
  }
  if (!sourceLang) return null;

  const targetOptions = [
    ...SUPPORTED_LANG_CODES.filter((code) => code !== sourceLang).map(
      (code) => `${code} · ${resolveLanguageName(code)}${code === state.targetLang ? " ●" : ""}`
    ),
    ...(typeof ctx.ui.input === "function" ? [customLabel] : []),
  ];
  const pickedTarget = await ctx.ui.select(
    `Lingual target language (${resolveLanguageName(sourceLang)} -> ?)`,
    targetOptions,
    DIALOG
  );
  if (!pickedTarget) return null;

  let targetLang = leadingToken(pickedTarget);
  if (pickedTarget === customLabel && typeof ctx.ui.input === "function") {
    const raw = await ctx.ui.input("Target language code (ISO)", "e.g. en, ja, zh, fr, de", DIALOG);
    targetLang = (raw || "").trim();
  }
  if (!targetLang) return null;
  return { kind: "pair", sourceLang, targetLang };
}

export async function pickLoadoutInteractive(
  state: ExtensionState,
  ctx: ExtensionContext
): Promise<string | null> {
  if (!hasInteractiveSelect(ctx) || typeof ctx.ui.select !== "function") return null;
  const items = [
    ...listPresetLoadouts().map((l) => ({
      id: l.id,
      label: `${l.id} · ${l.name} — ${l.description}${state.mode === l.id ? " ●" : ""}`,
    })),
    { id: "companion", label: `companion · Companion — pass-through + bilingual tree${state.mode === "companion" ? " ●" : ""}` },
    { id: "direct", label: `direct · Direct — technical rewrite + dispatch${state.mode === "direct" ? " ●" : ""}` },
  ];
  const picked = await ctx.ui.select("Lingual preset loadout", items.map((i) => i.label), DIALOG);
  return picked ? items.find((i) => i.label === picked)?.id || leadingToken(picked) : null;
}

export async function pickReasoningInteractive(
  state: ExtensionState,
  ctx: ExtensionContext
): Promise<ReasoningEffort | null> {
  if (!hasInteractiveSelect(ctx) || typeof ctx.ui.select !== "function") return null;
  const labels = REASONING_LEVELS.map((level) => `${level}${state.reasoning === level ? " ●" : ""}`);
  const picked = await ctx.ui.select("Lingual reasoning effort", labels, DIALOG);
  if (!picked) return null;
  return picked.replace(/\s*●$/, "").trim() as ReasoningEffort;
}

export async function pickReplyInteractive(
  state: ExtensionState,
  ctx: ExtensionContext
): Promise<"on" | "off" | null> {
  if (!hasInteractiveSelect(ctx) || typeof ctx.ui.select !== "function") return null;
  const labels = [
    `on · Ask agent to reply in ${state.sourceLang} during rewrites${state.replyInSourceLang ? " ●" : ""}`,
    `off · Let agent reply in dispatched language${!state.replyInSourceLang ? " ●" : ""}`,
  ];
  const picked = await ctx.ui.select(`Reply in source language (${resolveLanguageName(state.sourceLang)})`, labels, DIALOG);
  return picked ? (leadingToken(picked) as "on" | "off") : null;
}

export async function pickDefaultModeInteractive(
  state: ExtensionState,
  ctx: ExtensionContext
): Promise<string | null> {
  if (!hasInteractiveSelect(ctx) || typeof ctx.ui.select !== "function") return null;
  const currentDefault = loadUserLingualConfig().defaultMode || "companion";
  const items = [
    { id: "off", label: `off · Disabled on new sessions${currentDefault === "off" ? " ●" : ""}` },
    ...state.modes
      .filter((m) => m.enabled !== false)
      .map((m) => ({ id: m.id, label: `${m.id} · ${m.name}${currentDefault === m.id ? " ●" : ""}` })),
  ];
  const picked = await ctx.ui.select("Lingual startup default mode", items.map((i) => i.label), DIALOG);
  return picked ? items.find((i) => i.label === picked)?.id || leadingToken(picked) : null;
}

export async function pickModeIdInteractive(
  state: ExtensionState,
  ctx: ExtensionContext,
  title: string,
  includePresets = false
): Promise<string | null> {
  if (!hasInteractiveSelect(ctx) || typeof ctx.ui.select !== "function") return null;
  const modeIds = new Set(state.modes.map((m) => m.id));
  const items = [
    ...state.modes.map((m) => ({
      id: m.id,
      label: `${m.id} · ${m.name} (${m.enabled !== false ? "on" : "off"})${state.mode === m.id ? " ●" : ""}`,
    })),
    ...(includePresets
      ? listPresetLoadouts()
          .filter((l) => !modeIds.has(l.id))
          .map((l) => ({ id: l.id, label: `${l.id} · ${l.name} (preset)` }))
      : []),
  ];
  const picked = await ctx.ui.select(title, items.map((i) => i.label), DIALOG);
  return picked ? items.find((i) => i.label === picked)?.id || leadingToken(picked) : null;
}

export type ModeManagerAction = "switch" | "new" | "edit" | "clone" | "toggle" | "rm" | "reset";

export async function pickModeManagerAction(
  state: ExtensionState,
  ctx: ExtensionContext
): Promise<ModeManagerAction | null> {
  if (!hasInteractiveSelect(ctx) || typeof ctx.ui.select !== "function") return null;
  const items: Array<{ action: ModeManagerAction; label: string }> = [
    { action: "switch", label: `switch · Pick active mode (current: ${state.mode})` },
    { action: "new", label: "new · Create custom mode from description" },
    { action: "edit", label: "edit · Edit mode JSON in editor" },
    { action: "clone", label: "clone · Clone existing mode or preset" },
    { action: "toggle", label: "toggle · Enable or disable a mode" },
    { action: "rm", label: "rm · Remove a custom mode" },
    { action: "reset", label: "reset · Restore factory companion & direct defaults" },
  ];
  const picked = await ctx.ui.select(`Lingual mode manager (${state.modes.length} modes)`, items.map((i) => i.label), DIALOG);
  return picked ? items.find((i) => i.label === picked)?.action ?? null : null;
}

export type SettingsHubAction = "modes" | "reasoning" | "reply" | "default" | "lock" | "help" | "status";

export async function pickSettingsHubAction(
  state: ExtensionState,
  ctx: ExtensionContext
): Promise<SettingsHubAction | null> {
  if (!hasInteractiveSelect(ctx) || typeof ctx.ui.select !== "function") return null;
  const items: Array<{ action: SettingsHubAction; label: string }> = [
    { action: "modes", label: `modes · Manage modes (${state.modes.length} configured)...` },
    { action: "reasoning", label: `reasoning · Thinking effort (${state.reasoning})...` },
    { action: "reply", label: `reply · Reply in sourceLang (${state.replyInSourceLang ? "on" : "off"})...` },
    { action: "default", label: "default · Startup default mode..." },
    { action: "lock", label: `lock · ${state.modeLocked ? "Unlock active mode" : "Lock active mode"}` },
    { action: "status", label: "status · Show current config & lingual.json path" },
    { action: "help", label: "help · Commands, shortcuts & agent config tips" },
  ];
  const picked = await ctx.ui.select(
    `Lingual settings (${state.sourceLang} ⇄ ${state.targetLang} · ${state.mode})`,
    items.map((i) => i.label),
    DIALOG
  );
  return picked ? items.find((i) => i.label === picked)?.action ?? null : null;
}
