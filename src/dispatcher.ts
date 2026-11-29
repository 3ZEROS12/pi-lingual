import type { ExtensionContext, InputEvent, InputEventResult } from "@earendil-works/pi-coding-agent";
import type {
  CustomModeConfig, ExtensionState, LingualConfig, LingualResult, PromptCandidate, ReasoningEffort, SlotResult,
} from "./types.js";
import type { LingualSessionController } from "./fsm.js";
import type { HudManager } from "./hud.js";
import {
  executeModeRunner, formatNativeReplyGuardHint, isDynamicLongInput, shouldInjectNativeReplyGuard,
  shouldTriggerTranslation, translateCore,
} from "./engine.js";
import {
  buildStreamingResult, getPresetLoadout, parsePartialJsonFields, pickPrimaryContent, primarySlot, type ModeRuntime,
} from "./modes.js";
import {
  hasExternalConfigUpdate, loadUserLingualConfig, normalizeActiveModeId, saveUserLingualConfig,
} from "./config.js";
import { sanitizePromptForTranslation, type SanitizedPromptResult } from "./sanitizer.js";
import { detectScriptLanguage, isImperativeEngineeringPrompt, isTargetLanguageOnly } from "./shield.js";
import {
  captureGitContextSnapshot, copyToClipboard, extractRecentContextAnchor, hasActiveUI, safeClearWidget,
} from "./context.js";
import { createModelCompleter, type PiSettingsSnapshot } from "./completer.js";
import { renderStatusCard } from "./hud.js";
import { formatLoadingMessage } from "./layout/card.js";

type Completer = NonNullable<LingualConfig["complete"]>;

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

type TransformDeps = Omit<InputDispatcherDeps, "onBeforeInput" | "setPolishTimer">;

interface ModeTransformRequest {
  prompt: string;
  mode: CustomModeConfig;
  rt: ModeRuntime;
  reasoning: ReasoningEffort;
  globalKillList?: string[];
  signal: AbortSignal;
  completer: Completer;
  onPartial?: (partial: string) => void;
}

interface ModeTransformOutput {
  candidates: PromptCandidate[];
  result: LingualResult;
}

function notify(ctx: ExtensionContext, message: string, type: "info" | "warning" | "error" = "info"): void {
  try {
    ctx.ui.notify(message, type);
  } catch {
    // UI may be gone during teardown.
  }
}

function warningOnce(): (ctx: ExtensionContext, message: string) => void {
  let shown = false;
  return (ctx, message) => {
    if (shown) return;
    shown = true;
    notify(ctx, `[lingual] ${message}`, "warning");
  };
}

function graftSanitizedAttachments(text: string, sanitized: SanitizedPromptResult): string {
  return sanitized.rawPayload ? `${text}\n\n${sanitized.rawPayload}` : text;
}

const oneLine = (text: string): string => text.replace(/\s*\r?\n\s*/g, " ↵ ");

function pickDispatchText(candidates: PromptCandidate[], rt: ModeRuntime): string {
  const dispatchSlot = primarySlot(rt);
  return (
    (dispatchSlot && candidates.find((c) => c.id.toLowerCase() === dispatchSlot.id.toLowerCase())?.content) ||
    candidates.find((c) => c.id !== "source" && c.id !== "vocab")?.content ||
    candidates[0]?.content ||
    ""
  );
}

/** Runs one mode against the model and shapes candidates into a renderable card result. */
async function runModeTransform(ctx: ExtensionContext, req: ModeTransformRequest): Promise<ModeTransformOutput | null> {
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
    ...rt.raw, flow: rt.flow, action: rt.action, hud: rt.hud, target: rt.target, slots: rt.slots, killList: rt.killList,
  };
  const candidates = await executeModeRunner(prompt, modeToRun, {
    sourceLang: rt.inputLang, targetLang: rt.outputLang, explainLang: rt.explainLang, reasoning: req.reasoning,
    globalKillList: req.globalKillList, extraContext: recentContext, complete: req.completer,
    signal: req.signal, onPartial: req.onPartial,
  });
  if (candidates.length === 0) return null;

  const vocab = candidates.find((c) => c.id === "vocab")?.content || candidates.find((c) => c.vocab)?.vocab;
  const slotResults: SlotResult[] = candidates.map((c) => ({
    id: c.id, label: c.label, role: c.id === "vocab" ? "vocab" : "translation", content: oneLine(c.content),
  }));
  const spoken = candidates.find((c) => c.id === "spoken") || candidates[0];
  const written = candidates.find((c) => c.id === "written") || candidates[1];
  const result: LingualResult = {
    original: oneLine(prompt), spoken: spoken ? oneLine(spoken.content) : "",
    written: written ? oneLine(written.content) : "", vocab, slots: slotResults,
    modeId: mode.id, modeName: mode.name,
  };
  return { candidates, result };
}

export function createInputDispatcher(deps: InputDispatcherDeps) {
  const { state, session, hud, getLastContext, setLastContext, clearPendingTimers, setPolishTimer, onBeforeInput } =
    deps;
  const warnOnce = warningOnce();
  const activeCtx = (ctx: ExtensionContext): ExtensionContext | null =>
    hasActiveUI(ctx) ? ctx : hasActiveUI(getLastContext()) ? getLastContext() : null;
  const clearCard = (ctx: ExtensionContext): void => {
    clearPendingTimers();
    session.abortActive();
    session.clearPagination();
    if (!hasActiveUI(ctx)) return;
    safeClearWidget(ctx);
    hud.updateFooter(ctx);
  };
  const finish = (ctx: ExtensionContext, generation: number): void => {
    if (!session.isLatest(generation)) return;
    const target = activeCtx(ctx);
    if (target) hud.updateFooter(target);
  };
  return async (event: InputEvent, ctx: ExtensionContext): Promise<InputEventResult> => {
    onBeforeInput(event?.text || "", ctx);
    if (event.source === "extension") return { action: "continue" };
    let latestDisk = loadUserLingualConfig();
    if (hasExternalConfigUpdate()) {
      if (latestDisk.sourceLang) state.sourceLang = latestDisk.sourceLang;
      if (latestDisk.targetLang) state.targetLang = latestDisk.targetLang;
      if (latestDisk.explainLang) state.explainLang = latestDisk.explainLang;
      state.selectedModel = latestDisk.selectedModel || "fast";
      state.reasoning = latestDisk.reasoning || "off";
      state.replyInSourceLang = Boolean(latestDisk.replyInSourceLang);
      if (latestDisk.modeLocked !== undefined) state.modeLocked = latestDisk.modeLocked;
      if (latestDisk.modes?.length) state.modes = latestDisk.modes;
      const diskMode = latestDisk.activeModeId || latestDisk.mode;
      if (diskMode) {
        state.activeModeId = normalizeActiveModeId({ mode: diskMode, activeModeId: diskMode }, state.modes);
        state.mode = state.activeModeId;
      }
      if (hasActiveUI(ctx)) hud.updateFooter(ctx);
      latestDisk = loadUserLingualConfig();
    }
    if (state.mode === "off") return { action: "continue" };
    const raw = event.text.trim();
    if (!raw) return { action: "continue" };
    if (!latestDisk.sourceLang && state.sourceLang === "en") {
      const detected = detectScriptLanguage(raw);
      if (detected && detected !== "en") {
        state.sourceLang = detected;
        state.targetLang = "en";
        state.explainLang = detected === "zh" || detected === "tw" ? "zh" : detected;
        saveUserLingualConfig({ sourceLang: state.sourceLang, targetLang: state.targetLang });
        if (hasActiveUI(ctx)) hud.updateFooter(ctx);
      }
    }
    if (raw.startsWith("/") || raw.startsWith("!") || /^(?:pin|note|便签|备忘)\s*[:：]/i.test(raw)) {
      clearPendingTimers();
      session.abortActive();
      if (hasActiveUI(ctx)) hud.updateFooter(ctx);
      return { action: "continue" };
    }
    const sanitized = sanitizePromptForTranslation(raw);
    const promptToTranslate = sanitized.distilledText;
    const activeModeId = normalizeActiveModeId(
      { mode: state.mode, activeModeId: state.activeModeId || latestDisk.activeModeId },
      state.modes
    );
    const currentMode = state.modes.find((m) => m.id === activeModeId) || state.modes[0];
    if (!currentMode) return { action: "continue" };
    const rt = hud.runtimeForMode(currentMode);
    const isTargetInput = isTargetLanguageOnly(promptToTranslate, rt.inputLang, rt.outputLang);
    if (isTargetInput && rt.action === "pass-through") {
      clearPendingTimers();
      session.abortActive();
      session.clearPagination();
      if (hasActiveUI(ctx)) {
        safeClearWidget(ctx);
        ctx.ui.setStatus("lingual", ctx.ui.theme.fg("muted", `[${rt.outputLang} · direct]`));
      }
      return { action: "continue" };
    }
    if (
      isTargetInput &&
      rt.flow === "translate" &&
      isImperativeEngineeringPrompt(promptToTranslate)
    ) {
      clearPendingTimers();
      session.abortActive();
      session.clearPagination();
      if (hasActiveUI(ctx)) {
        safeClearWidget(ctx);
        ctx.ui.setStatus("lingual", ctx.ui.theme.fg("muted", `[${rt.outputLang} · spec ok]`));
      }
      return { action: "continue" };
    }
    const trigger = shouldTriggerTranslation(promptToTranslate, { sourceLang: rt.inputLang, targetLang: rt.outputLang });
    if (!sanitized.hasNaturalLanguage || !trigger) {
      clearCard(ctx);
      return { action: "continue" };
    }
    setLastContext(ctx);
    const { generation, signal } = session.beginRequest();
    const reasoning = rt.reasoning && rt.reasoning !== "off" ? rt.reasoning : state.reasoning || latestDisk.reasoning || "off";
    const completer = createModelCompleter(ctx, {
      getSelectedModel: () => state.selectedModel,
      reasoning,
      getSettings: deps.getSettings,
      onModelMissing: (message) => warnOnce(ctx, message),
    });
    session.initPagination(1);
    if (rt.action === "pass-through") {
      const isLong = isDynamicLongInput(promptToTranslate, state.sourceLang);
      if (hasActiveUI(ctx)) {
        try {
          ctx.ui.setStatus("lingual", ctx.ui.theme.fg("accent", "⇄ [lingual] polishing..."));
        } catch {}
        hud.renderHudWidget(ctx, { original: promptToTranslate }, rt, { isLong });
      }
      let lastPaint = 0;
      const onPartial = (partialText: string): void => {
        const now = Date.now();
        if (now - lastPaint < 90) return;
        lastPaint = now;
        if (!session.isLatest(generation) || signal.aborted) return;
        const target = activeCtx(ctx);
        const streaming = buildStreamingResult(promptToTranslate, parsePartialJsonFields(partialText), rt);
        if (target && streaming) hud.renderHudWidget(target, streaming, rt, { isLong, isStreaming: true });
      };
      clearPendingTimers();
      const timer = setTimeout(() => {
        setPolishTimer(undefined);
        if (!session.isLatest(generation) || signal.aborted) return;
        translateCore(promptToTranslate, {
          sourceLang: rt.inputLang, targetLang: rt.outputLang, explainLang: rt.explainLang, slots: rt.slots,
          killList: rt.killList, globalKillList: latestDisk.globalKillList, reasoning, complete: completer,
          signal, onPartial,
        })
          .then((result) => {
            if (!result || !session.isLatest(generation) || signal.aborted || state.mode === "off") return;
            session.setPageResult(0, result, generation);
            const target = activeCtx(ctx);
            if (!target) return;
            if (rt.target === "clipboard") {
              const chosen = pickPrimaryContent(result, rt);
              if (chosen) copyToClipboard(chosen);
              safeClearWidget(target);
              return;
            }
            hud.renderHudWidget(target, result, rt, { isLong });
          })
          .catch(() => {})
          .finally(() => finish(ctx, generation));
      }, 80);
      setPolishTimer(timer);
      return { action: "continue" };
    }
    const isLong = isDynamicLongInput(promptToTranslate, state.sourceLang);
    let lastTransformPaint = 0;
    const onPartial =
      hasActiveUI(ctx) && rt.hud !== "none"
        ? (partialText: string): void => {
            const now = Date.now();
            if (now - lastTransformPaint < 90) return;
            lastTransformPaint = now;
            if (!session.isLatest(generation) || signal.aborted) return;
            const target = activeCtx(ctx);
            const streaming = buildStreamingResult(promptToTranslate, parsePartialJsonFields(partialText), rt);
            if (target && streaming) hud.renderHudWidget(target, streaming, rt, { isLong, isStreaming: true });
          }
        : undefined;
    if (hasActiveUI(ctx) && rt.hud !== "none") {
      try {
        const loading = formatLoadingMessage("optimizing prompt...", "lingual");
        ctx.ui.setWidget("lingual_hud", [ctx.ui.theme.fg("muted", loading)], { placement: "aboveEditor" });
        ctx.ui.setStatus("lingual", ctx.ui.theme.fg("accent", "[lingual] optimizing..."));
      } catch {}
    } else if (hasActiveUI(ctx)) {
      safeClearWidget(ctx);
    }
    try {
      const output = await runModeTransform(ctx, {
        prompt: promptToTranslate, mode: currentMode, rt, reasoning, globalKillList: latestDisk.globalKillList,
        signal, completer, onPartial,
      });
      if (!session.isLatest(generation) || state.mode === "off") return { action: "continue" };
      if (!output) {
        if (hasActiveUI(ctx)) safeClearWidget(ctx);
        notify(ctx, "[lingual] prompt rewrite timed out; original prompt passed", "warning");
        return { action: "continue" };
      }
      session.setPageResult(0, output.result, generation);
      hud.renderHudWidget(ctx, output.result, rt, { isLong });
      const finalText = graftSanitizedAttachments(pickDispatchText(output.candidates, rt), sanitized);
      if (rt.target === "clipboard") {
        const copied = copyToClipboard(finalText);
        notify(
          ctx,
          copied ? "[lingual] copied to clipboard" : "[lingual] clipboard utility unavailable",
          copied ? "info" : "warning"
        );
        return { action: "handled" };
      }
      if (shouldInjectNativeReplyGuard(state.sourceLang, state.targetLang, state.replyInSourceLang)) {
        return { action: "transform", text: finalText + formatNativeReplyGuardHint(state.sourceLang), images: event.images };
      }
      return { action: "transform", text: finalText, images: event.images };
    } catch {
      if (hasActiveUI(ctx)) safeClearWidget(ctx);
      notify(ctx, "[lingual] prompt rewrite error; original prompt passed", "warning");
      return { action: "continue" };
    } finally {
      finish(ctx, generation);
    }
  };
}

/**
 * `alt+r`: always rewrites the editor draft through a transform mode, even when the passive mode is
 * off or pass-through. Writes the rewritten text back into the editor and reports whether it fired.
 */
export function createEditorRewriter(deps: TransformDeps): (ctx: ExtensionContext) => Promise<boolean> {
  const { state, session, hud, getLastContext, setLastContext, clearPendingTimers, getSettings } = deps;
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
    const reasoning = rt.reasoning && rt.reasoning !== "off" ? rt.reasoning : state.reasoning || latestDisk.reasoning || "off";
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
        prompt, mode: currentMode, rt, reasoning, globalKillList: latestDisk.globalKillList,
        signal, completer,
      });
      if (!session.isLatest(generation)) return false;
      if (!output) {
        safeClearWidget(ctx);
        notify(ctx, "[lingual] draft rewrite timed out; text unchanged", "warning");
        return false;
      }
      let finalText = graftSanitizedAttachments(pickDispatchText(output.candidates, rt), sanitized);
      if (rt.target !== "clipboard" && shouldInjectNativeReplyGuard(state.sourceLang, state.targetLang, state.replyInSourceLang)) {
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
