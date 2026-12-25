import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type {
  CustomModeConfig,
  ExtensionState,
  LingualConfig,
  LingualResult,
  PromptCandidate,
  ReasoningEffort,
  SlotResult,
} from "./types.js";
import type { LingualSessionController } from "./fsm.js";
import type { HudManager } from "./hud.js";
import {
  executeModeRunner,
  formatNativeReplyGuardHint,
  isDynamicLongInput,
  shouldInjectNativeReplyGuard,
} from "./engine.js";
import { getPresetLoadout, primarySlot, type ModeRuntime } from "./modes.js";
import { loadUserLingualConfig, normalizeActiveModeId } from "./config.js";
import { sanitizePromptForTranslation, type SanitizedPromptResult } from "./sanitizer.js";
import {
  captureGitContextSnapshot,
  copyToClipboard,
  extractRecentContextAnchor,
  hasActiveUI,
  safeClearWidget,
} from "./context.js";
import { createModelCompleter, type PiSettingsSnapshot } from "./completer.js";
import { renderStatusCard } from "./hud.js";
import { recordPromptTranslation } from "./history.js";

export type Completer = NonNullable<LingualConfig["complete"]>;

export interface InputDispatcherDeps {
  state: ExtensionState;
  session: LingualSessionController;
  hud: HudManager;
  getLastContext: () => ExtensionContext | null;
  setLastContext: (ctx: ExtensionContext) => void;
  clearPendingTimers: () => void;
  setPolishTimer: (timer: NodeJS.Timeout | undefined) => void;
  onBeforeInput: (rawText: string, ctx: ExtensionContext) => void;
  getSettings?: () => PiSettingsSnapshot | undefined;
}

export type TransformDeps = Omit<InputDispatcherDeps, "onBeforeInput" | "setPolishTimer">;

export interface ModeTransformRequest {
  prompt: string;
  mode: CustomModeConfig;
  rt: ModeRuntime;
  reasoning: ReasoningEffort;
  globalKillList?: string[];
  signal: AbortSignal;
  completer: Completer;
  onPartial?: (partial: string) => void;
}

export interface ModeTransformOutput {
  candidates: PromptCandidate[];
  result: LingualResult;
}

export function notify(ctx: ExtensionContext, message: string, type: "info" | "warning" | "error" = "info"): void {
  try {
    ctx.ui.notify(message, type);
  } catch {
    // UI may be gone during teardown.
  }
}

export function warningOnce(): (ctx: ExtensionContext, message: string) => void {
  let shown = false;
  return (ctx, message) => {
    if (shown) return;
    shown = true;
    notify(ctx, `[lingual] ${message}`, "warning");
  };
}

export function graftSanitizedAttachments(text: string, sanitized: SanitizedPromptResult): string {
  return sanitized.rawPayload ? `${text}\n\n${sanitized.rawPayload}` : text;
}

export const oneLine = (text: string): string => text.replace(/\s*\r?\n\s*/g, " ↵ ");

export function pickDispatchText(candidates: PromptCandidate[], rt: ModeRuntime): string {
  const dispatchSlot = primarySlot(rt);
  return (
    (dispatchSlot && candidates.find((c) => c.id.toLowerCase() === dispatchSlot.id.toLowerCase())?.content) ||
    candidates.find((c) => c.id !== "source" && c.id !== "vocab")?.content ||
    candidates[0]?.content ||
    ""
  );
}

/** Archives one completed transform run with its mode-specific rewrite slots. */
export function archiveTransformPrompt(input: {
  prompt: string;
  mode: { id: string; name: string };
  rt: ModeRuntime;
  candidates: PromptCandidate[];
  result: LingualResult;
  cwd?: string;
}): void {
  const { prompt, mode, rt, candidates, result, cwd } = input;
  const slots = rt.slots
    .filter((slot) => slot.role !== "vocab" && slot.role !== "source")
    .map((slot) => candidates.find((candidate) => candidate.id === slot.id))
    .filter((candidate): candidate is PromptCandidate => Boolean(candidate && candidate.content.trim()))
    .map((candidate) => ({ id: candidate.id, label: candidate.label, content: candidate.content }));
  recordPromptTranslation({
    original: prompt,
    transformed: pickDispatchText(candidates, rt),
    mode: mode.id,
    modeName: mode.name,
    ...(slots.length > 0 ? { slots } : {}),
    vocab: result.vocab,
    sourceLang: rt.inputLang,
    targetLang: rt.outputLang,
    cwd,
  });
}

/** Runs one mode against the model and shapes candidates into a renderable card result. */
export async function runModeTransform(
  ctx: ExtensionContext,
  req: ModeTransformRequest
): Promise<ModeTransformOutput | null> {
  const { prompt, mode, rt } = req;
  let recentContext = "";
  if (mode.id === "commit" || rt.contextAware || mode.contextAware) {
    recentContext = captureGitContextSnapshot(ctx.cwd || process.cwd());
  }
  const anchor = mode.id === "direct" || rt.contextAware || mode.contextAware ? extractRecentContextAnchor(ctx) : "";
  if (anchor) {
    recentContext = recentContext ? `${recentContext}\n[LAST AGENT SUMMARY]: ${anchor}` : `[LAST AGENT SUMMARY]: ${anchor}`;
  }
  const modeToRun: CustomModeConfig = {
    ...rt.raw,
    flow: rt.flow,
    action: rt.action,
    hud: rt.hud,
    target: rt.target,
    slots: rt.slots,
    killList: rt.killList,
  };
  const candidates = await executeModeRunner(prompt, modeToRun, {
    sourceLang: rt.inputLang,
    targetLang: rt.outputLang,
    explainLang: rt.explainLang,
    reasoning: req.reasoning,
    globalKillList: req.globalKillList,
    extraContext: recentContext,
    complete: req.completer,
    signal: req.signal,
    onPartial: req.onPartial,
  });
  if (candidates.length === 0) return null;

  const vocab = candidates.find((c) => c.id === "vocab")?.content || candidates.find((c) => c.vocab)?.vocab;
  const slotResults: SlotResult[] = candidates.map((c) => ({
    id: c.id,
    label: c.label,
    role: c.id === "vocab" ? "vocab" : "translation",
    content: oneLine(c.content),
  }));
  const spoken = candidates.find((c) => c.id === "spoken") || candidates[0];
  const written = candidates.find((c) => c.id === "written") || candidates[1];
  const result: LingualResult = {
    original: oneLine(prompt),
    spoken: spoken ? oneLine(spoken.content) : "",
    written: written ? oneLine(written.content) : "",
    vocab,
    slots: slotResults,
    modeId: mode.id,
    modeName: mode.name,
  };
  return { candidates, result };
}

/**
 * `alt+r`: always rewrites the editor draft through a transform mode, even when the passive mode is
 * off or pass-through. Writes the rewritten text back into the editor and reports whether it fired.
 */
export function createEditorRewriter(deps: TransformDeps): (ctx: ExtensionContext) => Promise<boolean> {
  const { state, session, hud, setLastContext, clearPendingTimers, getSettings } = deps;
  const warnOnce = warningOnce();
  return async (ctx: ExtensionContext): Promise<boolean> => {
    if (!hasActiveUI(ctx)) return false;
    setLastContext(ctx);
    const raw = ctx.ui.getEditorText?.() || "";
    if (!raw.trim()) {
      notify(ctx, "[lingual] editor is empty", "warning");
      return false;
    }
    const trimmed = raw.trim();
    if (trimmed.startsWith("/") || trimmed.startsWith("!")) {
      notify(ctx, "[lingual] slash and shell drafts are not rewritten", "warning");
      return false;
    }
    const latestDisk = loadUserLingualConfig();
    const activeModeId = normalizeActiveModeId(
      { mode: state.mode, activeModeId: state.activeModeId || latestDisk.activeModeId },
      state.modes
    );
    let currentMode = state.modes.find((m) => m.id === activeModeId) || state.modes[0];
    if (!currentMode) {
      notify(ctx, "[lingual] no rewrite mode available", "warning");
      return false;
    }
    let rt = hud.runtimeForMode(currentMode);
    if (state.mode === "off" || rt.action === "pass-through") {
      const direct =
        state.modes.find((m) => m.id === "direct") || getPresetLoadout("direct", state.sourceLang, state.explainLang);
      if (direct) {
        currentMode = direct;
        rt = hud.runtimeForMode(direct);
      }
    }
    const sanitized = sanitizePromptForTranslation(raw);
    if (!sanitized.hasNaturalLanguage) {
      notify(ctx, "[lingual] nothing natural-language to rewrite", "warning");
      return false;
    }
    const prompt = sanitized.distilledText;
    clearPendingTimers();
    const { generation, signal } = session.beginRequest();
    const reasoning =
      rt.reasoning && rt.reasoning !== "off" ? rt.reasoning : state.reasoning || latestDisk.reasoning || "off";
    const completer = createModelCompleter(ctx, {
      getSelectedModel: () => state.selectedModel,
      reasoning,
      getSettings,
      onModelMissing: (message) => warnOnce(ctx, message),
    });
    session.initPagination(1);
    const isLong = isDynamicLongInput(prompt, state.sourceLang);
    renderStatusCard(ctx, currentMode.name, "rewriting draft...");
    try {
      const output = await runModeTransform(ctx, {
        prompt,
        mode: currentMode,
        rt,
        reasoning,
        globalKillList: latestDisk.globalKillList,
        signal,
        completer,
      });
      if (!session.isLatest(generation)) return false;
      if (!output) {
        safeClearWidget(ctx);
        notify(ctx, "[lingual] draft rewrite timed out; text unchanged", "warning");
        return false;
      }
      archiveTransformPrompt({
        prompt,
        mode: currentMode,
        rt,
        candidates: output.candidates,
        result: output.result,
        cwd: ctx.cwd || process.cwd(),
      });
      let finalText = graftSanitizedAttachments(pickDispatchText(output.candidates, rt), sanitized);
      if (
        rt.target !== "clipboard" &&
        shouldInjectNativeReplyGuard(state.sourceLang, state.targetLang, state.replyInSourceLang)
      ) {
        finalText += formatNativeReplyGuardHint(state.sourceLang);
      }
      session.setPageResult(0, output.result, generation);
      if (rt.target === "clipboard") {
        const copied = copyToClipboard(finalText);
        hud.renderHudWidget(ctx, output.result, rt, { isLong });
        notify(
          ctx,
          copied ? `[lingual] rewritten draft copied to clipboard (${rt.name})` : "[lingual] clipboard utility unavailable",
          copied ? "info" : "warning"
        );
        return true;
      }
      if ((ctx.ui.getEditorText?.() ?? raw) !== raw) {
        safeClearWidget(ctx);
        notify(ctx, "[lingual] draft changed while rewriting; editor kept unchanged", "warning");
        return false;
      }
      ctx.ui.setEditorText(finalText);
      hud.renderHudWidget(ctx, output.result, rt, { isLong });
      notify(ctx, `[lingual] draft rewritten (${rt.name})`);
      return true;
    } catch {
      safeClearWidget(ctx);
      notify(ctx, "[lingual] draft rewrite error; text unchanged", "warning");
      return false;
    } finally {
      if (session.isLatest(generation)) hud.updateFooter(ctx);
    }
  };
}
