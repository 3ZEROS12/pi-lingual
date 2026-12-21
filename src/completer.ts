import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { loadUserLingualConfig } from "./config.js";

export interface PiSettingsSnapshot { defaultModel?: string; defaultProvider?: string; }

export interface ModelResolution {
  model: any;
  strategy: "fast" | "session" | "pinned";
  label: string;
  missingReason?: string;
}

export interface SelectableModelEntry {
  id: string; provider: string; modelId: string; name: string;
  costHint: string; sameProvider: boolean; isAnchor: boolean;
}

export interface ModelCompleterOptions {
  reasoning?: string; selectedModel?: string;
  getSelectedModel?: () => string | undefined;
  getSettings?: () => PiSettingsSnapshot | undefined;
  onModelMissing?: (reason: string) => void;
}

type ContextSource = ExtensionContext | (() => ExtensionContext | undefined);
type CompleterFn = (
  systemPrompt: string,
  userText: string,
  signal?: AbortSignal,
  callOpts?: { reasoning?: string; onDelta?: (fullText: string) => void }
) => Promise<string>;

const DEFAULT_SELECTION = "fast";
const LIGHTWEIGHT_HINT = /flash|mini|haiku|nano|lite|micro|fast|small/i;

function isChatModel(model: any): boolean {
  return Boolean(model && typeof model.id === "string" && (!model.type || model.type === "chat"));
}

function getAvailable(ctx: ExtensionContext | undefined): any[] {
  try {
    return (ctx?.modelRegistry?.getAvailable?.() || []).filter(isChatModel);
  } catch {
    return [];
  }
}

function modelId(model: any): string {
  return typeof model?.id === "string" ? model.id : "";
}

function modelLabel(model: any): string | undefined {
  const id = modelId(model);
  return id ? (model?.provider ? `${model.provider}/${id}` : id) : undefined;
}

function isSameModel(a: any, b: any): boolean {
  return Boolean(a && b && modelId(a) && modelId(a) === modelId(b) && (a.provider || "") === (b.provider || ""));
}

/** Magic formula: rank by input price plus three times output price, `Infinity` when unknown. */
function costScore(model: any): number {
  const input = typeof model?.cost?.input === "number" ? model.cost.input : Number.POSITIVE_INFINITY;
  const output = typeof model?.cost?.output === "number" ? model.cost.output : Number.POSITIVE_INFINITY;
  return input + output * 3;
}

function formatCost(model: any): string {
  const one = (value: unknown): string =>
    typeof value === "number" && Number.isFinite(value) ? `$${value.toFixed(2)}` : "$?";
  return `${one(model?.cost?.input)}/${one(model?.cost?.output)}`;
}

function isLightweight(model: any): boolean {
  return LIGHTWEIGHT_HINT.test(`${modelId(model)} ${model?.name || ""}`);
}

function compareModels(a: any, b: any): number {
  const costA = costScore(a);
  const costB = costScore(b);
  if (costA !== costB) return costA < costB ? -1 : 1;
  const lightA = isLightweight(a) ? 0 : 1;
  const lightB = isLightweight(b) ? 0 : 1;
  if (lightA !== lightB) return lightA - lightB;
  return modelId(a).localeCompare(modelId(b));
}

function resolveAnchorModel(ctx: ExtensionContext, available: any[], settings?: PiSettingsSnapshot): any {
  if (ctx.model) return ctx.model;
  const wantedModel = settings?.defaultModel?.toLowerCase();
  if (!wantedModel) return undefined;
  const wantedProvider = settings?.defaultProvider?.toLowerCase();
  return available.find((model) => {
    const id = modelId(model).toLowerCase();
    if (!id) return false;
    if (wantedProvider && (model.provider || "").toLowerCase() !== wantedProvider) return false;
    return id === wantedModel || `${(model.provider || "").toLowerCase()}/${id}` === wantedModel;
  });
}

function candidatePool(ctx: ExtensionContext, available: any[]): any[] {
  const scoped = ctx.scopedModels;
  if (!scoped || scoped.length === 0) return available;
  const keys = new Set<string>();
  for (const entry of scoped) {
    const model = (entry as any)?.model ?? entry;
    const id = modelId(model);
    if (!id) continue;
    keys.add(id);
    if (model.provider) keys.add(`${model.provider}/${id}`);
  }
  return available.filter((model) => {
    const id = modelId(model);
    return keys.has(id) || (Boolean(model.provider) && keys.has(`${model.provider}/${id}`));
  });
}

/**
 * Picks the cheapest same-provider sibling of the anchor. Never crosses providers, and never
 * swaps an anchor whose cost is unknown for another unknown-cost sibling unless the sibling is
 * an unmistakably lightweight model and the anchor is not.
 */
function pickFastModel(ctx: ExtensionContext, available: any[], anchor: any): { model: any; missingReason?: string } {
  const pool = candidatePool(ctx, available);
  if (pool.length === 0) {
    return anchor ? { model: anchor } : { model: undefined, missingReason: "No chat models are available" };
  }
  if (!anchor) return { model: [...pool].sort(compareModels)[0] };
  const sameProvider = pool.filter((model) => (model.provider || "") === (anchor.provider || ""));
  if (sameProvider.length === 0) return { model: anchor };

  const best = [...sameProvider].sort(compareModels)[0];
  const anchorCost = costScore(anchor);
  const bestCost = costScore(best);
  const cheaper = bestCost < anchorCost;
  const equalCostLightweight = bestCost === anchorCost && !isLightweight(anchor) && isLightweight(best);
  return { model: !isSameModel(best, anchor) && (cheaper || equalCostLightweight) ? best : anchor };
}

/**
 * Resolves the target model plus the strategy that produced it. "fast" (the default) keeps the
 * session anchor's provider and only downgrades to a strictly cheaper / lightweight sibling,
 * "session" follows the live conversation model, and an explicit id is pinned verbatim.
 */
export function resolveTargetModelDetails(
  ctx: ExtensionContext,
  selectedModel = DEFAULT_SELECTION,
  settings?: PiSettingsSnapshot
): ModelResolution {
  const requested = !selectedModel || selectedModel === "auto" ? DEFAULT_SELECTION : selectedModel;
  if (!ctx) {
    return { model: undefined, strategy: requested === "session" ? "session" : "fast", label: requested, missingReason: "No Pi session context is available" };
  }

  const available = getAvailable(ctx);
  const anchor = resolveAnchorModel(ctx, available, settings);

  if (requested === "session" || requested === "follow") {
    const model = ctx.model || anchor;
    return { model, strategy: "session", label: modelLabel(model) || "session" };
  }

  if (requested !== DEFAULT_SELECTION) {
    const lower = requested.toLowerCase();
    const found =
      available.find((model) => modelLabel(model) === requested) ||
      available.find((model) => modelId(model) === requested) ||
      available.find(
        (model) =>
          `${(model.provider || "").toLowerCase()}/${modelId(model).toLowerCase()}`.includes(lower) ||
          modelId(model).toLowerCase().includes(lower)
      );
    if (found) return { model: found, strategy: "pinned", label: modelLabel(found) || requested };
    if (available.length === 0 && ctx.model) return { model: ctx.model, strategy: "pinned", label: requested };
    return { model: undefined, strategy: "pinned", label: requested, missingReason: `Model '${requested}' is not available` };
  }

  const fast = pickFastModel(ctx, available, anchor);
  if (!fast.model) {
    return { model: undefined, strategy: "fast", label: "fast", missingReason: fast.missingReason || "No chat models are available" };
  }
  return { model: fast.model, strategy: "fast", label: modelLabel(fast.model) || "fast" };
}

export function resolveTargetModel(
  ctx: ExtensionContext,
  selectedModel = DEFAULT_SELECTION,
  settings?: PiSettingsSnapshot
): any {
  return resolveTargetModelDetails(ctx, selectedModel, settings).model;
}

/** Flat, UI-ready catalogue of available chat models for `/lingual model`. */
export function listSelectableModels(ctx: ExtensionContext, settings?: PiSettingsSnapshot): SelectableModelEntry[] {
  const available = getAvailable(ctx);
  const anchor = resolveAnchorModel(ctx, available, settings);
  const anchorProvider = (anchor?.provider || "").toLowerCase();
  const sorted = [...available].sort((a, b) => {
    const aSame = Boolean(anchorProvider) && (a.provider || "").toLowerCase() === anchorProvider;
    const bSame = Boolean(anchorProvider) && (b.provider || "").toLowerCase() === anchorProvider;
    if (aSame !== bSame) return aSame ? -1 : 1;
    return compareModels(a, b);
  });
  return sorted.map<SelectableModelEntry>((model) => {
    const provider = model.provider || "";
    const id = modelId(model);
    return {
      id: provider ? `${provider}/${id}` : id,
      provider,
      modelId: id,
      name: typeof model.name === "string" && model.name ? model.name : id,
      costHint: formatCost(model),
      sameProvider: Boolean(anchorProvider) && provider.toLowerCase() === anchorProvider,
      isAnchor: isSameModel(anchor, model),
    };
  });
}

/**
 * Maps a requested effort onto the target model's declared thinking-level support.
 * "off" is omitted from the request: Pi providers treat a missing reasoning option as off, while
 * passing the literal "off" turns Anthropic thinking on and can yield an empty max_tokens.
 */
function capabilityReasoning(model: unknown, effort: string): string | undefined {
  if (!model || typeof model !== "object") return undefined;
  const candidate = model as { reasoning?: unknown; thinkingLevelMap?: Record<string, string | null | undefined> };
  if (!candidate.reasoning) return undefined;
  const map = candidate.thinkingLevelMap;
  if (effort === "off") {
    if (map?.off !== null) return undefined;
    return map?.minimal !== null ? "minimal" : undefined;
  }
  return map?.[effort] === null ? undefined : effort;
}

function streamText(result: any): string {
  if (typeof result === "string") return result.trim();
  const content = result?.content
    ?.filter((c: any) => c?.type === "text" && typeof c.text === "string")
    ?.map((c: any) => c.text)
    ?.join("");
  return typeof content === "string" ? content.trim() : "";
}

/**
 * Host-native model completer: zero-config in-process model execution.
 * Accepts either `(getCtx, defaultOpts)` or the legacy `(ctx, getSelectedModel, defaultOpts)` form.
 */
export function createModelCompleter(
  getCtx: ContextSource,
  getSelectedModel: () => string | undefined,
  defaultOpts?: ModelCompleterOptions
): CompleterFn;
export function createModelCompleter(getCtx: ContextSource, defaultOpts?: ModelCompleterOptions): CompleterFn;
export function createModelCompleter(
  getCtx: ContextSource,
  second?: ModelCompleterOptions | (() => string | undefined),
  third?: ModelCompleterOptions
): CompleterFn {
  const legacySelected = typeof second === "function" ? second : undefined;
  const opts: ModelCompleterOptions = (typeof second === "function" ? third : second) || {};
  return async (systemPrompt, userText, signal, callOpts) => {
    try {
      const ctx = typeof getCtx === "function" ? getCtx() : getCtx;
      if (!ctx?.modelRegistry) return "";

      const diskConfig = loadUserLingualConfig();
      const selected =
        opts.getSelectedModel?.() ??
        legacySelected?.() ??
        opts.selectedModel ??
        diskConfig.selectedModel ??
        DEFAULT_SELECTION;
      const resolution = resolveTargetModelDetails(ctx, selected, opts.getSettings?.());
      if (resolution.missingReason) {
        try {
          opts.onModelMissing?.(resolution.missingReason);
        } catch {}
        return "";
      }
      const targetModel = resolution.model;
      if (!targetModel) return "";

      // Reasoning defaults to "off": translation should not spend thinking tokens.
      const effectiveReasoning = callOpts?.reasoning || opts.reasoning || diskConfig.reasoning || "off";
      // Scale maxTokens by reasoning effort so thinking models never truncate multi-slot JSON.
      const tokenBudget = effectiveReasoning === "high" ? 4096 : effectiveReasoning === "medium" ? 2800 : 2200;
      const diskTimeout = diskConfig.timeoutMs || 15000;
      const callController = new AbortController();
      let abortListener: (() => void) | undefined;
      if (signal) {
        if (signal.aborted) return "";
        abortListener = () => callController.abort();
        signal.addEventListener("abort", abortListener, { once: true });
      }

      const requestOptions: Record<string, any> = { maxTokens: tokenBudget, signal: callController.signal };
      const reasoningOption = capabilityReasoning(targetModel, effectiveReasoning);
      if (reasoningOption) requestOptions.reasoning = reasoningOption;

      const stream = ctx.modelRegistry.streamSimple(
        targetModel,
        {
          systemPrompt,
          messages: [{ role: "user", content: [{ type: "text", text: userText }], timestamp: Date.now() }],
        },
        requestOptions as any
      );

      let timeoutHandle: NodeJS.Timeout | undefined;
      const timeoutPromise = new Promise<null>((_, reject) => {
        timeoutHandle = setTimeout(() => {
          callController.abort();
          try {
            (stream as any)?.abort?.();
          } catch {}
          reject(new Error("Lingual translation timed out"));
        }, diskTimeout);
      });
      const abortPromise = new Promise<null>((_, reject) => {
        const rejectAborted = () => {
          try {
            (stream as any)?.abort?.();
          } catch {}
          reject(new Error("Lingual translation aborted"));
        };
        if (callController.signal.aborted) rejectAborted();
        else callController.signal.addEventListener("abort", rejectAborted, { once: true });
      });

      try {
        if (
          typeof callOpts?.onDelta === "function" &&
          stream &&
          typeof (stream as any)[Symbol.asyncIterator] === "function"
        ) {
          // Progressive path: consume text deltas so the HUD can paint mid-flight.
          const onDelta = callOpts.onDelta;
          let buffer = "";
          const consume = (async () => {
            for await (const ev of stream as any) {
              if (callController.signal.aborted) break;
              if (ev?.type === "text_delta" && typeof ev.delta === "string") buffer += ev.delta;
              else if (ev?.type === "text_end" && !buffer && typeof ev.content === "string") buffer = ev.content;
              else continue;
              try {
                onDelta(buffer);
              } catch {}
            }
            if (!buffer.trim() && typeof (stream as any).result === "function") {
              buffer = streamText(await (stream as any).result()) || buffer;
              if (buffer) {
                try {
                  onDelta(buffer);
                } catch {}
              }
            }
            return buffer;
          })();
          const streamed = await Promise.race([consume, timeoutPromise, abortPromise]);
          return typeof streamed === "string" ? streamed.trim() : "";
        }
        return streamText(await Promise.race([stream.result(), timeoutPromise, abortPromise]));
      } finally {
        clearTimeout(timeoutHandle);
        if (signal && abortListener) signal.removeEventListener("abort", abortListener);
      }
    } catch {
      return "";
    }
  };
}
