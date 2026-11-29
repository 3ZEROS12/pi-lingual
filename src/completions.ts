import type { ExtensionState, ReasoningEffort } from "./types.js";
import { listPresetLoadouts } from "./modes.js";
import { resolveLanguageName, SUPPORTED_LANG_CODES } from "./languages.js";

export interface CompletionItem {
  value: string;
  label: string;
  description?: string;
}

export const REASONING_LEVELS: ReasoningEffort[] = ["off", "minimal", "low", "medium", "high"];
export const MODE_OPS = ["list", "new", "edit", "clone", "add", "rm", "toggle", "reset"];

const SUBCOMMAND_HINTS: Record<string, string> = {
  mode: "custom modes: new, edit, clone, list, add, rm, toggle, reset",
  loadout: "apply a preset loadout",
  lang: "language pair",
  model: "translation model",
  reasoning: "thinking effort",
  reply: "reply in source language",
  default: "default mode for new sessions",
  lock: "lock current mode",
  unlock: "unlock current mode",
  status: "show settings",
  copy: "copy current card",
  last: "redraw last card",
  help: "usage",
};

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
    const pool = current
      ? items.filter((i) => `${i.value} ${i.label}`.toLowerCase().includes(current.toLowerCase()))
      : items;
    return pool.length > 0 ? pool : null;
  };
  const langItems = (head: string[], codes: readonly string[]) =>
    codes.map((code) => ({ value: join(head, code), label: code, description: resolveLanguageName(code) }));

  return (prefix: string): CompletionItem[] | null => {
    const text = prefix || "";
    const trailing = /\s$/.test(text);
    const head = text.trim() ? text.trim().split(/\s+/) : [];
    const current = trailing || head.length === 0 ? "" : head.pop()!;

    if (surface === "lang") {
      if (head.length === 0) {
        return collect(
          [...langItems([], SUPPORTED_LANG_CODES), { value: "list", label: "list", description: "all supported languages" }],
          current
        );
      }
      return head.length === 1 ? collect(langItems(head, SUPPORTED_LANG_CODES.filter((c) => c !== head[0])), current) : null;
    }

    if (head.length === 0) {
      return collect(
        [
          ...Object.entries(SUBCOMMAND_HINTS).map(([value, description]) => ({ value, label: value, description })),
          ...enabledModes().map((m) => ({ value: m.id, label: m.id, description: m.name })),
        ],
        current
      );
    }

    const [first, second] = head;
    if (first === "mode" && head.length === 1) {
      return collect(MODE_OPS.map((op) => ({ value: join(head, op), label: op })), current);
    }
    if (first === "mode" && head.length === 2 && ["rm", "remove", "toggle", "edit", "clone"].includes(second)) {
      return collect(enabledModes().map((m) => ({ value: join(head, m.id), label: m.id, description: m.name })), current);
    }
    if (first === "mode") return null;

    if (first === "loadout" || first === "preset") {
      if (head.length !== 1) return null;
      return collect(
        [
          ...listPresetLoadouts().map((l) => ({ value: join(head, l.id), label: l.id, description: l.name })),
          { value: join(head, "list"), label: "list" },
        ],
        current
      );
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
    if (first === "reasoning" || first === "effort") {
      return collect(REASONING_LEVELS.map((value) => ({ value: join(head, value), label: value })), current);
    }
    if (first === "reply") {
      return collect(["on", "off", "toggle"].map((value) => ({ value: join(head, value), label: value })), current);
    }
    return first === "default"
      ? collect(enabledModes().map((m) => ({ value: join(head, m.id), label: m.id, description: m.name })), current)
      : null;
  };
}
