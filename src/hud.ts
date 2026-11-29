import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { CustomModeConfig, ExtensionState, LingualResult } from "./types.js";
import type { LingualSessionController } from "./fsm.js";
import { getPresetLoadout, resolveModeRuntime, runtimeLanguagePair, type ModeRuntime } from "./modes.js";
import { getHudLabels } from "./languages.js";
import { formatLoadingMessage, renderCardLayout } from "./layout/card.js";
import { getEffectiveMaxCols } from "./layout/width.js";
import { loadUserLingualConfig, normalizeActiveModeId } from "./config.js";
import { hasActiveUI } from "./context.js";

export interface HudManager {
  activeRuntime: () => ModeRuntime;
  runtimeForMode: (mode: CustomModeConfig) => ModeRuntime;
  updateFooter: (ctx: ExtensionContext | null | undefined) => void;
  renderHudWidget: (
    ctx: ExtensionContext,
    result: LingualResult,
    rt: ModeRuntime,
    extras?: { pageTag?: string; isLong?: boolean; isStreaming?: boolean }
  ) => void;
  renderActiveCard: (ctx: ExtensionContext) => void;
  refreshActiveView: (ctx: ExtensionContext) => void;
}

interface HudThemeDecorators {
  accent: (s: string) => string;
  muted: (s: string) => string;
  dim: (s: string) => string;
  text: (s: string) => string;
}

interface HudWidgetTheme {
  fg: (color: "accent" | "muted" | "dim" | "text", text: string) => string;
}

const ANSI_DECORATORS: HudThemeDecorators = {
  accent: (s) => `\x1b[36m${s}\x1b[39m`,
  muted: (s) => `\x1b[90m${s}\x1b[39m`,
  dim: (s) => `\x1b[2m${s}\x1b[22m`,
  text: (s) => s,
};

/** Raw ANSI decorators, upgraded to live theme tokens when the host UI exposes a theme. */
function makeAnsiDecorators(ctx: ExtensionContext | null | undefined): HudThemeDecorators {
  try {
    const theme = ctx?.ui?.theme;
    if (theme && typeof theme.fg === "function") {
      return {
        accent: (s) => theme.fg("accent", s),
        muted: (s) => theme.fg("muted", s),
        dim: (s) => theme.fg("dim", s),
        text: (s) => theme.fg("text", s),
      };
    }
  } catch {
    // Stale context during session replacement or teardown.
  }
  return ANSI_DECORATORS;
}

/** Renders a single status line in the HUD widget (loading, warnings, confirmations). */
export function renderStatusCard(ctx: ExtensionContext, label: string, text: string): void {
  if (!hasActiveUI(ctx)) return;
  try {
    const line = formatLoadingMessage(text, label, getEffectiveMaxCols());
    ctx.ui.setWidget("lingual_hud", line ? [line] : undefined, { placement: "aboveEditor" });
  } catch {
    // Stale context during session replacement or teardown.
  }
}

export function createHudManager(state: ExtensionState, session: LingualSessionController): HudManager {
  const runtimeForMode = (mode: CustomModeConfig): ModeRuntime =>
    resolveModeRuntime(mode, {
      sourceLang: state.sourceLang,
      targetLang: state.targetLang,
      explainLang: state.explainLang,
      globalKillList: loadUserLingualConfig().globalKillList,
    });

  const fallbackMode = (): CustomModeConfig =>
    getPresetLoadout("companion", state.sourceLang, state.explainLang) || {
      id: "companion",
      name: "Companion",
      flow: "translate",
      action: "pass-through",
      hud: "tree",
    };

  const activeRuntime = (): ModeRuntime => {
    const id = normalizeActiveModeId({ mode: state.mode, activeModeId: state.activeModeId }, state.modes);
    const mode = state.modes.find((m) => m.id === id) || state.modes[0] || fallbackMode();
    return runtimeForMode(mode);
  };

  const updateFooter = (ctx: ExtensionContext | null | undefined): void => {
    if (!hasActiveUI(ctx)) return;
    try {
      if (state.mode === "off") {
        ctx.ui.setStatus("lingual", undefined);
        return;
      }
      const rt = activeRuntime();
      const pair = runtimeLanguagePair(rt, `${state.sourceLang} ⇄ ${state.targetLang}`);
      ctx.ui.setStatus("lingual", ctx.ui.theme.fg("accent", `${pair} · ${rt.name}`));
    } catch {
      // Stale context during session replacement or teardown.
    }
  };

  const renderHudWidget = (
    ctx: ExtensionContext,
    result: LingualResult,
    rt: ModeRuntime,
    extras?: { pageTag?: string; isLong?: boolean; isStreaming?: boolean }
  ): void => {
    if (!hasActiveUI(ctx)) return;
    if (rt.hud === "none") {
      try {
        ctx.ui.setWidget("lingual_hud", undefined);
      } catch {
        // Stale context during session replacement or teardown.
      }
      return;
    }
    const labels = getHudLabels(state.sourceLang, state.targetLang);
    const variant = rt.hud === "preview" ? "preview" : "tree";
    const layout = {
      maxLines: variant === "preview" ? 2 : 9,
      variant,
      slots: rt.slots,
      pageTag: extras?.pageTag || "",
      isLong: extras?.isLong,
      isStreaming: extras?.isStreaming,
    } as const;

    if (ctx.mode !== "tui") {
      try {
        const lines = renderCardLayout(result, labels, {
          ...layout,
          maxCols: getEffectiveMaxCols(),
          themeDecorators: makeAnsiDecorators(ctx),
        });
        ctx.ui.setWidget("lingual_hud", lines.length > 0 ? lines : undefined, { placement: "aboveEditor" });
      } catch {
        // Stale context during session replacement or teardown.
      }
      return;
    }

    try {
      ctx.ui.setWidget(
        "lingual_hud",
        (_tui: unknown, theme: HudWidgetTheme) => {
          let cachedWidth = -1;
          let cachedLines: string[] = [];
          return {
            render(width: number): readonly string[] {
              const available = Number.isFinite(width) && width > 0 ? Math.floor(width) : getEffectiveMaxCols();
              const cols = Math.max(20, available - 2);
              if (cols === cachedWidth) return cachedLines;
              const decorators: HudThemeDecorators = theme?.fg
                ? {
                    accent: (s) => theme.fg("accent", s),
                    muted: (s) => theme.fg("muted", s),
                    dim: (s) => theme.fg("dim", s),
                    text: (s) => theme.fg("text", s),
                  }
                : makeAnsiDecorators(ctx);
              cachedLines = renderCardLayout(result, labels, {
                ...layout,
                maxCols: cols,
                themeDecorators: decorators,
              });
              cachedWidth = cols;
              return cachedLines;
            },
            invalidate(): void {
              cachedWidth = -1;
              cachedLines = [];
            },
          };
        },
        { placement: "aboveEditor" }
      );
    } catch {
      // Stale context during session replacement or teardown.
    }
  };

  const renderActiveCard = (ctx: ExtensionContext): void => {
    if (!hasActiveUI(ctx)) return;
    try {
      if (session.getReadyPages().length === 0) return;
      const snapshot = session.getPaginationSnapshot();
      const result = session.getActiveResult();
      if (!result) return;
      const pageTag =
        snapshot.readyCount > 1
          ? ctx.ui.theme.fg("muted", ` [${snapshot.pageIndex + 1}/${snapshot.readyCount} ⌥.]`)
          : "";
      renderHudWidget(ctx, result, activeRuntime(), { pageTag });
    } catch {
      // Stale context during session replacement or teardown.
    }
  };

  const refreshActiveView = (ctx: ExtensionContext): void => {
    if (!hasActiveUI(ctx)) return;
    if (session.getReadyPages().length > 0) {
      renderActiveCard(ctx);
    } else if (session.getLastResult()) {
      renderHudWidget(ctx, session.getLastResult()!, activeRuntime());
    }
  };

  return { activeRuntime, runtimeForMode, updateFooter, renderHudWidget, renderActiveCard, refreshActiveView };
}
