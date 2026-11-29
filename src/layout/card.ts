/**
 * Tree / preview card rendering for the Lingual HUD.
 *
 * Every renderer is width-aware (UAX #11 cells), ANSI-safe, and clamps the
 * card to a hard line budget so the `aboveEditor` widget never pushes the
 * editor off screen.
 */

import type { HudLabels, LingualResult, SlotConfig } from "../types.js";
import type { HudVariant } from "../modes.js";
import { getEffectiveMaxCols, getVisualWidth, truncateVisual, wrapVisualText } from "./width.js";

export interface CardLayoutOptions {
  maxCols?: number;
  maxLines?: number;
  variant?: HudVariant;
  isLong?: boolean;
  isStreaming?: boolean;
  slots?: SlotConfig[];
  pageTag?: string;
  themeDecorators?: {
    muted: (s: string) => string;
    accent: (s: string) => string;
    dim: (s: string) => string;
  };
}

export interface ModePickerOption {
  index: number;
  id: string;
  name: string;
  description?: string;
  active: boolean;
}

interface Decorators {
  muted: (s: string) => string;
  accent: (s: string) => string;
  dim: (s: string) => string;
}

interface CardBranch {
  id: string;
  label: string;
  role: string;
  content: string;
}

const DEFAULT_LABELS: HudLabels = {
  hudTitle: "lingual", spoken: "Spoken", written: "Written",
  vocab: "Vocab", original: "Original", loading: "Loading",
};

function resolveDecorators(opts?: CardLayoutOptions): Decorators {
  const d = opts?.themeDecorators;
  return { muted: d?.muted || ((s: string) => s), accent: d?.accent || ((s: string) => s), dim: d?.dim || ((s: string) => s) };
}

export function extractVocabPhrases(vocab?: string): string[] {
  if (!vocab || !vocab.trim()) return [];
  const phrases: string[] = [];
  for (const raw of vocab.split(/\s*(?:·|•|,)\s*/)) {
    const clean = raw.replace(/\s*(?:\(.*?\)|（.*?）)\s*$/, "").trim();
    if (clean.length >= 2 && !phrases.includes(clean)) phrases.push(clean);
  }
  return phrases.sort((a, b) => b.length - a.length);
}

export function spotlightPhrases(text: string, phrases: string[]): string {
  if (!text || phrases.length === 0) return text;
  const sorted = [...new Set(phrases.filter(Boolean))].sort((a, b) => b.length - a.length);
  if (sorted.length === 0) return text;
  const alts = sorted.map((phrase) => {
    const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const start = /^[a-zA-Z0-9]/.test(phrase) ? "(?<=\\b|^)" : "";
    const end = /[a-zA-Z0-9]$/.test(phrase) ? "(?=\\b|$)" : "";
    return `${start}${escaped}${end}`;
  });
  return text.replace(new RegExp(`(?:${alts.join("|")})`, "gi"), (m) => `\x1b[4m${m}\x1b[24m`);
}

export function wrapVocabItemsAtomic(vocab: string, availW: number): string[] {
  if (!vocab || !vocab.trim()) return [];
  const items = vocab.split(/\s*(?:·|•)\s*/).map((s) => s.trim()).filter(Boolean);
  if (items.length <= 1) return wrapVisualText(vocab, availW);
  const lines: string[] = [];
  let current = "";
  for (const item of items) {
    const itemW = getVisualWidth(item);
    if (itemW > availW) {
      if (current) lines.push(current);
      current = "";
      lines.push(truncateVisual(item, availW));
    } else if (!current) current = item;
    else if (getVisualWidth(current) + 3 + itemW <= availW) current += ` · ${item}`;
    else {
      lines.push(current);
      current = item;
    }
  }
  if (current) lines.push(current);
  return lines;
}

export function formatVocabItemsAtomic(vocab: string, availW: number, prefix = ""): string {
  if (!vocab || !vocab.trim()) return prefix.trimEnd();
  const items = vocab.split(/\s*(?:·|•)\s*/).map((s) => s.trim()).filter(Boolean);
  const budget = Math.max(10, availW - getVisualWidth(prefix));
  const kept: string[] = [];
  let width = 0;
  for (const item of items) {
    const itemW = getVisualWidth(item);
    const sepW = kept.length > 0 ? 3 : 0;
    if (width + sepW + itemW <= budget) {
      kept.push(item);
      width += sepW + itemW;
    } else if (kept.length === 0) return prefix + truncateVisual(item, budget);
    else return width + 5 <= budget ? `${prefix}${kept.join(" · ")} · ...` : prefix + kept.join(" · ");
  }
  return prefix + kept.join(" · ");
}

function collectBranches(result: LingualResult, labels: HudLabels, slots?: SlotConfig[]): CardBranch[] {
  const branches: CardBranch[] = [];
  const enabled = (slots || []).filter((s) => s.enabled !== false && s.role !== "source");
  if (enabled.length > 0) {
    for (const slot of enabled) {
      const match = result.slots?.find((s) => s.id === slot.id);
      const fallback =
        slot.id === "spoken"
          ? result.spoken
          : slot.id === "written"
            ? result.written
            : slot.id === "vocab" || slot.role === "vocab"
              ? result.vocab
              : undefined;
      const content = (match?.content || fallback || "").trim();
      if (content) branches.push({ id: slot.id, label: slot.label, role: slot.role || "translation", content });
    }
    return branches;
  }
  const spoken = (result.spoken || "").trim();
  const written = (result.written || "").trim();
  const vocab = (result.vocab || "").trim();
  if (spoken) branches.push({ id: "spoken", label: labels.spoken, role: "translation", content: spoken });
  if (written) branches.push({ id: "written", label: labels.written, role: "translation", content: written });
  if (vocab) branches.push({ id: "vocab", label: labels.vocab, role: "vocab", content: vocab });
  return branches;
}

function railChars(index: number, total: number, railOpen: boolean): { branch: string; cont: string } {
  if (total <= 1) return { branch: railOpen ? "├" : "└", cont: railOpen ? "│" : " " };
  if (index === 0) return { branch: "┌", cont: "│" };
  if (index === total - 1) return { branch: railOpen ? "├" : "└", cont: railOpen ? "│" : " " };
  return { branch: "├", cont: "│" };
}

function renderBranchLines(
  branch: CardBranch,
  index: number,
  total: number,
  railOpen: boolean,
  maxCols: number,
  dec: Decorators
): string[] {
  const { branch: branchChar, cont: contChar } = railChars(index, total, railOpen);
  const isVocab = branch.role === "vocab";
  const body = isVocab ? dec.dim : (s: string) => s;
  const rawPrefix = `  ${branchChar} [${branch.label}] `;
  const prefixW = getVisualWidth(rawPrefix);
  const rawCont = `  ${contChar}${" ".repeat(Math.max(1, prefixW - 3))}`;

  if (isVocab && /(?:·|•)/.test(branch.content)) {
    const wrapped = wrapVocabItemsAtomic(branch.content, Math.max(25, maxCols - prefixW));
    if (wrapped.length > 0) {
      return wrapped.map((line, idx) =>
        idx === 0
          ? dec.muted(`  ${branchChar} `) + dec.dim(`[${branch.label}] `) + body(line)
          : dec.muted(rawCont) + body(line)
      );
    }
  }

  const lines = wrapVisualText(branch.content, Math.max(20, maxCols - prefixW));
  if (lines.length === 0) {
    return [dec.muted(`  ${branchChar} `) + dec.accent(`[${branch.label}]`)];
  }
  return lines.map((line, idx) =>
    idx === 0
      ? dec.muted(`  ${branchChar} `) + dec.accent(`[${branch.label}] `) + body(line)
      : dec.muted(rawCont) + body(line)
  );
}

function formatSourceLines(
  result: LingualResult,
  labels: HudLabels,
  maxCols: number,
  dec: Decorators,
  pageTag: string
): string[] {
  const source = (result.original || "").replace(/\s*\r?\n\s*/g, " ↵ ").trim();
  if (!source) return [];
  const label = labels.original || "Original";
  const prefixW = getVisualWidth(`  · [${label}] `);
  const avail = Math.max(20, maxCols - prefixW - getVisualWidth(pageTag));
  const wrapped = wrapVisualText(source, avail);
  return wrapped.map((line, idx) => {
    const tag = idx === wrapped.length - 1 ? pageTag : "";
    return idx === 0
      ? dec.muted("  · [") + dec.dim(label) + dec.muted("] ") + line + tag
      : " ".repeat(prefixW) + dec.dim(line) + tag;
  });
}

export function renderCardLayout(
  result: LingualResult,
  labels: HudLabels,
  opts: CardLayoutOptions = {}
): string[] {
  const maxCols = typeof opts.maxCols === "number" ? Math.max(1, Math.floor(opts.maxCols)) : getEffectiveMaxCols();
  const maxLines = Math.max(1, opts.maxLines ?? 9);
  const variant: HudVariant = opts.variant ?? "tree";
  if (variant === "none") return [];
  const dec = resolveDecorators(opts);
  const pageTag = opts.pageTag || "";
  const branches = collectBranches(result, labels, opts.slots);

  if (maxCols < 30) {
    const budget = variant === "preview" ? 2 : maxLines;
    const source = (result.original || "").replace(/\s*\r?\n\s*/g, " ").trim();
    const narrow: string[] = [];
    if (source && variant !== "preview") narrow.push(truncateVisual(source, maxCols));
    for (const branch of branches) {
      if (narrow.length >= budget) break;
      const content = branch.content.replace(/\s*\r?\n\s*/g, " ").trim();
      narrow.push(truncateVisual(`${branch.label}: ${content}`, maxCols));
    }
    if (narrow.length === 0 && source) narrow.push(truncateVisual(source, maxCols));
    return narrow.slice(0, budget).map((line) => dec.muted(line));
  }

  if (variant === "preview") {
    const primary = branches.find((b) => b.role !== "vocab");
    const vocab = branches.find((b) => b.role === "vocab");
    if (!primary && !vocab) return [];
    const lines: string[] = [];
    if (primary) {
      const prefix = `⚡ [${primary.label}] `;
      const budget = Math.max(8, maxCols - getVisualWidth(prefix) - getVisualWidth(pageTag));
      lines.push(dec.accent(prefix) + truncateVisual(primary.content, budget) + pageTag);
    }
    if (vocab) {
      const prefix = "   ↳ ";
      lines.push(dec.muted(prefix) + dec.dim(formatVocabItemsAtomic(vocab.content, maxCols, prefix).slice(prefix.length)));
    }
    return lines.slice(0, 2);
  }

  const sourceLines = formatSourceLines(result, labels, maxCols, dec, pageTag);
  const railOpen = opts.isStreaming === true;
  let lines: string[] = [...sourceLines];
  for (let i = 0; i < branches.length; i++) {
    lines.push(...renderBranchLines(branches[i], i, branches.length, railOpen, maxCols, dec));
  }
  if (lines.length <= maxLines) {
    return lines.map((l) => (getVisualWidth(l) > maxCols ? truncateVisual(l, maxCols) : l));
  }

  const sourceBudget = maxLines >= 5 && branches.length < maxLines - 1 ? Math.min(sourceLines.length, 2) : 1;
  const clampedSource = sourceLines.slice(0, sourceBudget);
  if (sourceLines.length > sourceBudget && clampedSource.length > 0) {
    clampedSource[clampedSource.length - 1] = truncateVisual(clampedSource[clampedSource.length - 1] + "...", maxCols);
  }

  const clamped: string[] = [...clampedSource];
  let remaining = Math.max(1, maxLines - clampedSource.length);
  for (let i = 0; i < branches.length; i++) {
    const rendered = renderBranchLines(branches[i], i, branches.length, railOpen, maxCols, dec);
    const budget = Math.max(1, Math.min(rendered.length, remaining - (branches.length - 1 - i)));
    if (rendered.length <= budget) {
      clamped.push(...rendered);
      remaining -= rendered.length;
    } else {
      const sliced = rendered.slice(0, budget);
      const last = sliced.length - 1;
      sliced[last] = truncateVisual(sliced[last].replace(/[,'"—\-:;]+\s*$/, "") + "...", maxCols);
      clamped.push(...sliced);
      remaining -= sliced.length;
    }
  }
  return clamped.slice(0, maxLines).map((l) => (getVisualWidth(l) > maxCols ? truncateVisual(l, maxCols) : l));
}

export function formatTerminalAnnotation(
  result: LingualResult,
  labels: HudLabels = DEFAULT_LABELS,
  maxCols: number = getEffectiveMaxCols()
): string {
  const dec = resolveDecorators();
  const source = (result.original || "").replace(/\s*\r?\n\s*/g, " ").trim();
  const spoken = (result.spoken || "").trim();
  const written = (result.written || "").trim();
  const vocab = (result.vocab || "").trim();
  const phrases = extractVocabPhrases(vocab);
  const branches: CardBranch[] = [];
  if (spoken) {
    branches.push({ id: "spoken", label: labels.spoken, role: "translation", content: phrases.length ? spotlightPhrases(spoken, phrases) : spoken });
  }
  if (written) {
    branches.push({ id: "written", label: labels.written, role: "translation", content: phrases.length ? spotlightPhrases(written, phrases) : written });
  }
  if (vocab) branches.push({ id: "vocab", label: labels.vocab, role: "vocab", content: vocab });

  const lines: string[] = [];
  if (source) lines.push(truncateVisual(`  · [${labels.original}] ${source}`, maxCols));
  for (let i = 0; i < branches.length; i++) {
    lines.push(...renderBranchLines(branches[i], i, branches.length, false, maxCols, dec));
  }
  return lines.join("\n");
}

export function formatLoadingMessage(
  text: string,
  label?: string,
  maxCols: number = getEffectiveMaxCols()
): string {
  if (maxCols <= 0) return "";
  const clean = text.replace(/[\r\n\t]+/g, " ").trim();
  const full = label ? `  ⋯ [${label}] ${clean}` : clean;
  return getVisualWidth(full) <= maxCols ? full : truncateVisual(full, maxCols);
}

export function formatModePickerLines(
  options: ModePickerOption[],
  currentPair: string,
  maxCols = 78
): string[] {
  const cols = Math.max(20, maxCols);
  const divider = "─".repeat(Math.max(10, Math.min(cols, 76)));
  const lines = [divider, truncateVisual(` [lingual · ${currentPair}]`, cols)];
  for (const opt of options) {
    const tag = opt.id !== String(opt.index) ? ` (${opt.id})` : "";
    lines.push(truncateVisual(`  ${opt.active ? "▸" : " "} [${opt.index}] ${opt.name}${tag}`, cols));
  }
  lines.push(divider);
  return lines;
}
