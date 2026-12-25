export type LingualMode = "companion" | "direct" | "off" | string;
export type ModeAction = "pass-through" | "transform";
export type ModeFlow = "translate" | "custom" | "rewrite";
export type ModeHud = "tree" | "preview" | "none";
export type ModeTarget = "agent" | "clipboard";
export type ModeDelivery = "hud" | "editor" | "clipboard";
export type ReasoningEffort = "off" | "minimal" | "low" | "medium" | "high";
export type SlotRole = "source" | "rewrite" | "translation" | "vocab" | "custom";

export interface PromptSlotConfig {
  id: string;
  label: string;
  instruction: string;
  role?: SlotRole;
  enabled?: boolean;
  maxLines?: number;
}
export type SlotConfig = PromptSlotConfig;

export interface CustomModeConfig {
  id: string;
  name: string;
  description?: string;
  flow?: ModeFlow;
  action?: ModeAction;
  hud?: ModeHud;
  target?: ModeTarget;
  delivery?: ModeDelivery;
  prompt?: string;
  includeGitDiff?: boolean;
  avoid?: string[];
  vocab?: boolean;
  inputLang?: string;
  outputLang?: string;
  explainLang?: string;
  reasoning?: ReasoningEffort;
  contextAware?: boolean;
  systemPrompt?: string;
  rules?: string[];
  killList?: string[];
  slots?: PromptSlotConfig[];
  enabled?: boolean;
}

export interface PromptCandidate {
  id: string;
  label: string;
  content: string;
  style?: string;
  vocab?: string;
  explanation?: string;
}

export interface SlotResult {
  id: string;
  label: string;
  content: string;
  role?: SlotRole;
}

export interface HistoryConfig {
  enabled?: boolean;
  dir?: string;
}

export interface LingualConfig {
  endpoint?: string;
  apiKey?: string;
  model?: string;
  selectedModel?: string;
  mode?: LingualMode;
  defaultMode?: LingualMode;
  modeLocked?: boolean;
  modes?: CustomModeConfig[];
  activeModeId?: string;
  globalKillList?: string[];
  sourceLang?: string;
  targetLang?: string;
  explainLang?: string;
  replyInSourceLang?: boolean;
  temperature?: number;
  reasoning?: ReasoningEffort;
  history?: HistoryConfig;
  timeoutMs?: number;
  killList?: string[];
  configured?: boolean;
  onDelta?: (delta: string) => void;
  onPartial?: (partial: string) => void;
  complete?: (systemPrompt: string, userText: string, signal?: AbortSignal) => Promise<string>;
  signal?: AbortSignal;
}

export interface TranslationPayload {
  spoken?: string;
  written?: string;
  nativeSpoken?: string;
  nativeWritten?: string;
  vocab?: string;
  slots?: SlotResult[];
  extra?: Record<string, string>;
}

export interface LingualResult extends TranslationPayload {
  original: string;
  modeId?: string;
  modeName?: string;
  sourceLang?: string;
  targetLang?: string;
  raw?: string;
  cached?: boolean;
  latencyMs?: number;
  annotated?: string;
}

export interface HudLabels {
  hudTitle: string;
  spoken: string;
  written: string;
  vocab: string;
  original: string;
  loading: string;
}

export interface ExtensionState {
  mode: LingualMode;
  activeModeId: string;
  modeLocked: boolean;
  sourceLang: string;
  targetLang: string;
  explainLang?: string;
  selectedModel: string;
  reasoning: ReasoningEffort;
  replyInSourceLang: boolean;
  modes: CustomModeConfig[];
  configured: boolean;
}
