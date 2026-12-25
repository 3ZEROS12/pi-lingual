import type { ExtensionState, ReasoningEffort } from "./types.js";
import { listPresetLoadouts } from "./modes.js";
import { LANGUAGES, normalizeLangCode, resolveLanguageName, SUPPORTED_LANG_CODES } from "./languages.js";

export interface CompletionItem {
  value: string;
  label: string;
  description?: string;
}

export interface AutocompleteSuggestionResult {
  items: CompletionItem[];
  prefix: string;
}

export interface AutocompleteProviderLike {
  triggerCharacters?: string[];
  getSuggestions(
    lines: string[],
    cursorLine: number,
    cursorCol: number,
    options: { signal: AbortSignal; force?: boolean }
  ): Promise<AutocompleteSuggestionResult | null> | AutocompleteSuggestionResult | null;
  applyCompletion(
    lines: string[],
    cursorLine: number,
    cursorCol: number,
    item: CompletionItem,
    prefix: string
  ): { lines: string[]; cursorLine: number; cursorCol: number };
  shouldTriggerFileCompletion?(lines: string[], cursorLine: number, cursorCol: number): boolean;
}

export const REASONING_LEVELS: ReasoningEffort[] = ["off", "minimal", "low", "medium", "high"];
export const MODE_OPS = ["list", "new", "edit", "clone", "add", "rm", "toggle", "reset"];

const SUBCOMMAND_HINTS: Record<string, string> = {
  lang: "language pair picker or /lingual lang <src> <target> | swap",
  mode: "manage modes (picker, new, edit, clone, toggle, rm, reset)",
  loadout: "pick or apply preset loadout (spec, commit, oss, yap)",
  model: "pick translation model (fast, session, or explicit id)",
  reasoning: "thinking effort (off, minimal, low, medium, high)",
  reply: "ask agent to reply in sourceLang during rewrites (on/off)",
  default: "startup default mode for new sessions",
  lock: "lock current active mode",
  unlock: "unlock active mode",
  status: "show settings and lingual.json path",
  preview: "write all archived translations to a local HTML snapshot",
  copy: "copy current or last card",
  last: "redraw last card",
  help: "commands, shortcuts, and agent config tips",
};

const MODE_OP_HINTS: Record<string, string> = {
  list: "list all configured modes",
  new: "draft a custom mode from description",
  edit: "edit mode JSON in editor",
  clone: "clone a mode or preset loadout",
  add: "quick-add mode from args",
  rm: "remove a custom mode",
  toggle: "enable or disable a mode",
  reset: "restore factory companion & direct defaults",
};

const REASONING_HINTS: Record<ReasoningEffort, string> = {
  off: "lowest latency (recommended default)",
  minimal: "brief thinking budget",
  low: "light reasoning for structured specs",
  medium: "balanced reasoning",
  high: "maximum reasoning budget",
};

const REPLY_HINTS: Record<string, string> = {
  on: "append source-language reply hint on rewrites",
  off: "let agent reply in the dispatched language",
  toggle: "flip source-language reply guard",
};

const MODEL_HINTS: Record<string, string> = {
  fast: "cheapest lightweight model on active provider",
  session: "follow active chat model",
  auto: "alias for fast",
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
  const join = (head: string[], suffix: string): string => (head.length > 0 ? [...head, suffix].join(" ") : suffix);
  const collect = (items: CompletionItem[], current: string): CompletionItem[] | null => {
    const query = current.trim().toLowerCase();
    const pool = query
      ? items.filter((i) => `${i.value} ${i.label} ${i.description || ""}`.toLowerCase().includes(query))
      : items;
    return pool.length > 0 ? pool : null;
  };
  const langItems = (head: string[], codes: readonly string[]): CompletionItem[] =>
    codes.map((code) => ({
      value: join(head, code),
      label: code,
      description: `${resolveLanguageName(code)}${head.length === 0 || (head.length === 1 && surface === "lingual") ? (code === state.sourceLang ? " (current source)" : "") : code === state.targetLang ? " (current target)" : ""}`,
    }));
  const pairExpansions = (head: string[], sourceCode: string): CompletionItem[] =>
    SUPPORTED_LANG_CODES.filter((target) => target !== sourceCode).map((target) => ({
      value: join(head, `${sourceCode} ${target}`),
      label: `${sourceCode} ${target}`,
      description: `${resolveLanguageName(sourceCode)} ⇄ ${resolveLanguageName(target)}`,
    }));

  return (prefix: string): CompletionItem[] | null => {
    const text = prefix || "";
    const trailing = /\s$/.test(text);
    const head = text.trim() ? text.trim().split(/\s+/) : [];
    const current = trailing || head.length === 0 ? "" : head.pop()!;

    if (surface === "lang") {
      if (head.length === 0) {
        const swapDesc = `swap ${state.sourceLang} ⇄ ${state.targetLang} -> ${state.targetLang} ⇄ ${state.sourceLang}`;
        const normCurrent = current ? normalizeLangCode(current) : "";
        const expandedPairs = current && LANGUAGES[normCurrent] ? pairExpansions([], normCurrent) : [];
        return collect(
          [
            ...langItems([], SUPPORTED_LANG_CODES),
            ...expandedPairs,
            { value: "swap", label: "swap", description: swapDesc },
            { value: "list", label: "list", description: "all supported languages" },
          ],
          current
        );
      }
      if (head.length === 1) {
        const excluded = LANGUAGES[normalizeLangCode(head[0])] ? normalizeLangCode(head[0]) : head[0];
        return collect(langItems(head, SUPPORTED_LANG_CODES.filter((c) => c !== excluded)), current);
      }
      return null;
    }

    if (head.length === 0) {
      return collect(
        [
          ...Object.entries(SUBCOMMAND_HINTS).map(([value, description]) => ({ value, label: value, description })),
          ...enabledModes().map((m) => ({
            value: m.id,
            label: m.id,
            description: `${m.name}${m.id === state.mode ? " (active)" : ""}`,
          })),
        ],
        current
      );
    }

    const [first, second] = head;
    if (first === "mode" || first === "modes") {
      if (head.length === 1) {
        return collect(MODE_OPS.map((op) => ({ value: join(head, op), label: op, description: MODE_OP_HINTS[op] })), current);
      }
      if (head.length === 2 && ["rm", "remove", "toggle", "edit"].includes(second)) {
        return collect(
          state.modes.map((m) => ({
            value: join(head, m.id),
            label: m.id,
            description: `${m.name} (${m.enabled !== false ? "on" : "off"})`,
          })),
          current
        );
      }
      if (head.length === 2 && second === "clone") {
        const modeIds = new Set(state.modes.map((m) => m.id));
        const presets = listPresetLoadouts()
          .filter((l) => !modeIds.has(l.id))
          .map((l) => ({ value: join(head, l.id), label: l.id, description: `${l.name} (preset)` }));
        const existing = state.modes.map((m) => ({ value: join(head, m.id), label: m.id, description: m.name }));
        return collect([...existing, ...presets], current);
      }
      return null;
    }

    if (first === "loadout" || first === "preset") {
      if (head.length !== 1) return null;
      return collect(
        [
          ...listPresetLoadouts().map((l) => ({ value: join(head, l.id), label: l.id, description: `${l.name} — ${l.description}` })),
          { value: join(head, "list"), label: "list", description: "show preset loadouts" },
        ],
        current
      );
    }

    if (first === "lang" || first === "language") {
      if (head.length === 1) {
        const normCurrent = current ? normalizeLangCode(current) : "";
        const expandedPairs = current && LANGUAGES[normCurrent] ? pairExpansions(head, normCurrent) : [];
        return collect(
          [
            ...langItems(head, SUPPORTED_LANG_CODES),
            ...expandedPairs,
            { value: join(head, "swap"), label: "swap", description: `swap ${state.sourceLang} ⇄ ${state.targetLang}` },
            { value: join(head, "list"), label: "list", description: "all supported languages" },
          ],
          current
        );
      }
      if (head.length === 2 && head[1] !== "list" && head[1] !== "swap") {
        const firstLang = normalizeLangCode(head[1]);
        return collect(langItems(head, SUPPORTED_LANG_CODES.filter((c) => c !== firstLang)), current);
      }
      return null;
    }

    if (head.length !== 1) return null;
    if (first === "model") {
      const values = Array.from(new Set(["fast", "session", "auto", state.selectedModel].filter(Boolean)));
      return collect(
        values.map((value) => ({ value: join(head, value), label: value, description: MODEL_HINTS[value] || "pinned model" })),
        current
      );
    }
    if (first === "reasoning" || first === "effort") {
      return collect(
        REASONING_LEVELS.map((value) => ({
          value: join(head, value),
          label: value,
          description: `${REASONING_HINTS[value]}${value === state.reasoning ? " (active)" : ""}`,
        })),
        current
      );
    }
    if (first === "reply") {
      return collect(
        ["on", "off", "toggle"].map((value) => ({ value: join(head, value), label: value, description: REPLY_HINTS[value] })),
        current
      );
    }
    return first === "default"
      ? collect(
          [
            { value: join(head, "off"), label: "off", description: "disable by default" },
            ...enabledModes().map((m) => ({ value: join(head, m.id), label: m.id, description: m.name })),
          ],
          current
        )
      : null;
  };
}

/**
 * Wraps Pi's autocomplete provider so Tab (`options.force === true`) also completes
 * arguments inside `/lingual ...`, `/l ...`, and `/lang ...` instead of falling back to file paths.
 */
export function createLingualAutocompleteProvider(
  state: ExtensionState,
  current: AutocompleteProviderLike
): AutocompleteProviderLike {
  const lingualCompleter = createLingualArgumentCompleter(state, "lingual");

  return {
    ...(current.triggerCharacters ? { triggerCharacters: current.triggerCharacters } : {}),
    async getSuggestions(lines, cursorLine, cursorCol, options) {
      if (cursorLine === 0 && options.force) {
        const commandText = (lines[cursorLine] ?? "").slice(0, cursorCol).trimStart();
        if (commandText.startsWith("/")) {
          const spaceIdx = commandText.indexOf(" ");
          if (spaceIdx !== -1 && commandText.slice(1, spaceIdx) === "lingual") {
            const argPrefix = commandText.slice(spaceIdx + 1);
            const items = lingualCompleter(argPrefix);
            if (items && items.length > 0) {
              return { items, prefix: argPrefix };
            }
          }
        }
      }
      return current.getSuggestions(lines, cursorLine, cursorCol, options);
    },
    applyCompletion(lines, cursorLine, cursorCol, item, prefix) {
      return current.applyCompletion(lines, cursorLine, cursorCol, item, prefix);
    },
    ...(current.shouldTriggerFileCompletion
      ? { shouldTriggerFileCompletion: (lines, cursorLine, cursorCol) => current.shouldTriggerFileCompletion!(lines, cursorLine, cursorCol) }
      : {}),
  };
}
