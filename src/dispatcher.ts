import type { ExtensionContext, InputEvent, InputEventResult } from "@earendil-works/pi-coding-agent";
import {
  formatNativeReplyGuardHint, isDynamicLongInput, shouldInjectNativeReplyGuard,
  shouldTriggerTranslation, translateCore,
} from "./engine.js";
import { buildStreamingResult, parsePartialJsonFields, pickPrimaryContent } from "./modes.js";
import { hasExternalConfigUpdate, loadUserLingualConfig, normalizeActiveModeId, saveUserLingualConfig } from "./config.js";
import { sanitizePromptForTranslation } from "./sanitizer.js";
import { detectScriptLanguage, isImperativeEngineeringPrompt, isTargetLanguageOnly } from "./shield.js";
import { copyToClipboard, hasActiveUI, safeClearWidget } from "./context.js";
import { createModelCompleter } from "./completer.js";
import { formatLoadingMessage } from "./layout/card.js";
import {
  archiveTransformPrompt,
  createEditorRewriter,
  graftSanitizedAttachments,
  notify,
  pickDispatchText,
  runModeTransform,
  warningOnce,
  type InputDispatcherDeps,
} from "./rewriter.js";
import { recordPromptTranslation } from "./history.js";

export { createEditorRewriter, type InputDispatcherDeps };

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
            recordPromptTranslation({
              original: promptToTranslate,
              transformed: result.written || result.spoken || "",
              spoken: result.spoken,
              spokenMeaning: result.nativeSpoken,
              written: result.written,
              writtenMeaning: result.nativeWritten,
              vocab: result.vocab,
              mode: currentMode.id,
              modeName: currentMode.name,
              sourceLang: rt.inputLang,
              targetLang: rt.outputLang,
              cwd: ctx.cwd || process.cwd(),
            });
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
      archiveTransformPrompt({
        prompt: promptToTranslate,
        mode: currentMode,
        rt,
        candidates: output.candidates,
        result: output.result,
        cwd: ctx.cwd || process.cwd(),
      });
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
