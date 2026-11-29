import type {
  AgentStartEvent,
  ExtensionAPI,
  ExtensionContext,
  SessionStartEvent,
} from "@earendil-works/pi-coding-agent";
import type { ExtensionState, LingualMode } from "./types.js";
import type { PiSettingsSnapshot } from "./completer.js";
import { getDefaultFactoryModes } from "./modes.js";
import {
  isTestEnvironment,
  isUserLingualConfigured,
  loadUserLingualConfig,
  markConfigSynced,
  normalizeActiveModeId,
  resolveModesFromConfig,
} from "./config.js";
import { normalizeLangCode, SUPPORTED_LANG_CODES } from "./languages.js";
import { LingualSessionController } from "./fsm.js";
import { hasActiveUI, safeClearWidget } from "./context.js";
import { createCommandHandlers, createLingualArgumentCompleter } from "./commands.js";
import { createLingualAutocompleteProvider, type AutocompleteProviderLike } from "./completions.js";
import { createHudManager } from "./hud.js";
import { createEditorRewriter, createInputDispatcher } from "./dispatcher.js";
import { registerLingualConfigTool } from "./tool.js";

export { extractRecentContextAnchor } from "./context.js";

function detectHostLang(): string {
  const raw = process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || "";
  const head = raw.split(/[._-]/)[0]?.toLowerCase() || "";
  const code = normalizeLangCode(head);
  return SUPPORTED_LANG_CODES.includes(code) ? code : "en";
}

export default function (pi: ExtensionAPI) {
  const disk = isTestEnvironment() ? {} : loadUserLingualConfig();
  const sourceLang = disk.sourceLang || (isTestEnvironment() ? "en" : detectHostLang());
  const targetLang = disk.targetLang || (sourceLang === "en" ? "ja" : "en");
  const explainLang = disk.explainLang || (sourceLang === "zh" || sourceLang === "tw" ? "zh" : sourceLang);
  const diskModes = disk.modes?.length ? disk.modes : resolveModesFromConfig(disk);
  const modeList = diskModes.length > 0 ? diskModes : getDefaultFactoryModes(sourceLang, explainLang);
  const initialRawMode = disk.activeModeId || disk.mode || "companion";
  const initialMode = normalizeActiveModeId(
    { mode: initialRawMode, activeModeId: initialRawMode },
    modeList
  ) as LingualMode;

  const state: ExtensionState = {
    mode: initialMode,
    activeModeId: initialMode,
    modeLocked: Boolean(disk.modeLocked),
    sourceLang,
    targetLang,
    explainLang,
    selectedModel: disk.selectedModel || "fast",
    reasoning: disk.reasoning || "off",
    replyInSourceLang: Boolean(disk.replyInSourceLang),
    modes: modeList,
    configured: isUserLingualConfigured(),
  };

  const session = new LingualSessionController();
  const hud = createHudManager(state, session);
  let polishTimer: NodeJS.Timeout | undefined;
  let lastContext: ExtensionContext | null = null;
  let autocompleteRegistered = false;

  const clearPendingTimers = (): void => {
    if (polishTimer) {
      clearTimeout(polishTimer);
      polishTimer = undefined;
    }
  };
  const getSettings = (): PiSettingsSnapshot | undefined => pi.getSettings?.();

  const handlers = createCommandHandlers({ state, session, hud, getSettings, clearPendingTimers });

  pi.on("session_start", async (event: SessionStartEvent, ctx: ExtensionContext) => {
    clearPendingTimers();
    session.abortActive();
    session.reset();
    lastContext = ctx;

    const fresh = loadUserLingualConfig();
    state.sourceLang = fresh.sourceLang || state.sourceLang;
    state.targetLang = fresh.targetLang || state.targetLang;
    state.explainLang =
      fresh.explainLang || (state.sourceLang === "zh" || state.sourceLang === "tw" ? "zh" : state.sourceLang);
    state.selectedModel = fresh.selectedModel || "fast";
    state.reasoning = fresh.reasoning || "off";
    state.modeLocked = Boolean(fresh.modeLocked);
    state.replyInSourceLang = Boolean(fresh.replyInSourceLang);
    state.configured = isUserLingualConfigured();

    const modes = fresh.modes?.length ? fresh.modes : resolveModesFromConfig(fresh);
    state.modes = modes.length > 0 ? modes : getDefaultFactoryModes(state.sourceLang, state.explainLang);

    const isNewSession = event.reason === "new" || event.reason === "startup";
    const rawMode = isNewSession
      ? fresh.defaultMode || (event.reason === "startup" ? fresh.activeModeId || fresh.mode : undefined) || "companion"
      : fresh.activeModeId || fresh.mode || state.mode;
    state.mode = normalizeActiveModeId({ mode: rawMode, activeModeId: rawMode }, state.modes) as LingualMode;
    state.activeModeId = state.mode;
    markConfigSynced();

    if (hasActiveUI(ctx)) {
      if (!autocompleteRegistered && typeof ctx.ui.addAutocompleteProvider === "function") {
        autocompleteRegistered = true;
        ctx.ui.addAutocompleteProvider((current) =>
          createLingualAutocompleteProvider(state, current as AutocompleteProviderLike) as never
        );
      }
      safeClearWidget(ctx);
      hud.updateFooter(ctx);
    }
  });

  pi.on("agent_start", async (_event: AgentStartEvent, ctx: ExtensionContext) => {
    if (state.mode !== "off" && hasActiveUI(ctx)) hud.updateFooter(ctx);
  });

  pi.on("session_shutdown", async () => {
    clearPendingTimers();
    session.abortActive();
    lastContext = null;
  });

  registerLingualConfigTool(pi, { state, session, hud, getSettings, clearPendingTimers });

  pi.registerCommand("lingual", {
    description: "Lingual bilingual companion & rewriter (/lingual for hub, Tab for args, or ask agent via lingual_config)",
    handler: handlers.masterCommandHandler,
    getArgumentCompletions: createLingualArgumentCompleter(state),
  });

  const rewriteEditor = createEditorRewriter({
    state,
    session,
    hud,
    getLastContext: () => lastContext,
    setLastContext: (ctx) => {
      lastContext = ctx;
    },
    clearPendingTimers,
    getSettings,
  });

  if (typeof pi.registerShortcut === "function") {
    pi.registerShortcut("alt+c", {
      description: "Lingual: copy current or last card to clipboard",
      handler: async (ctx) => {
        if (state.mode !== "off") await handlers.copyLastHandler("", ctx);
      },
    });
    pi.registerShortcut("alt+r", {
      description: "Lingual: rewrite editor text in-place",
      handler: async (ctx) => {
        await rewriteEditor(ctx);
      },
    });
  }

  pi.on(
    "input",
    createInputDispatcher({
      state,
      session,
      hud,
      getLastContext: () => lastContext,
      setLastContext: (ctx) => {
        lastContext = ctx;
      },
      clearPendingTimers,
      setPolishTimer: (timer) => {
        polishTimer = timer;
      },
      onBeforeInput: () => {},
      getSettings,
    })
  );
}
