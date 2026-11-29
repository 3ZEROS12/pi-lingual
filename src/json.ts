import type { SlotResult, TranslationPayload } from "./types.js";

export const MAX_TRANSLATION_CHARS = 2500;
export const MAX_TRANSLATION_LINES = 30;
export const BLOCKED_JSON_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export function toCleanString(val: unknown): string {
  if (typeof val === "string") return val.trim();
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  if (Array.isArray(val)) return val.map(toCleanString).filter(Boolean).join(" · ");
  return "";
}

function extractBalancedJsonObject(input: string): string | null {
  const start = input.indexOf("{");
  if (start === -1) return null;
  let depth = 0, inString = false, escaped = false;
  for (let i = start; i < input.length; i++) {
    const ch = input[i];
    if (inString) {
      if (escaped) { escaped = false; continue; }
      if (ch === "\\") { escaped = true; continue; }
      if (ch === "\"") inString = false;
      continue;
    }
    if (ch === "\"") { inString = true; continue; }
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return input.slice(start, i + 1);
    }
  }
  return null;
}

export function repairAndParseJsonObject(raw: string): Record<string, any> | null {
  try {
    if (!raw || typeof raw !== "string" || raw.length > 32_768) return null;
    const stripped = raw.replace(/<(?:think|thought)>[\s\S]*?<\/(?:think|thought)>/gi, "").trim();
    const tryParse = (candidate: string): Record<string, any> | null => {
      try {
        const first = candidate.indexOf("{"), last = candidate.lastIndexOf("}");
        if (first === -1 || last <= first) return null;
        const jsonSubstr = candidate.slice(first, last + 1);
        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(jsonSubstr);
        } catch {
          const repaired = jsonSubstr
            .replace(/,\s*([}\]])/g, "$1")
            .replace(/("[a-zA-Z0-9_-]+"\s*:\s*")([\s\S]*?)("(?=\s*,\s*"|\s*\}))/g, (_m, prefix, content, suffix) =>
              prefix + content.replace(/(?<!\\)"/g, '\\"') + suffix
            );
          parsed = JSON.parse(repaired);
        }
        return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
      } catch {
        return null;
      }
    };
    const outerFence = stripped.match(/```(?:json|jsonc)?\s*([\s\S]*)\s*```/i);
    const innerFence = stripped.match(/```(?:json|jsonc)?\s*([\s\S]*?)\s*```/i);
    const balanced = extractBalancedJsonObject(stripped);
    return (
      (outerFence ? tryParse(outerFence[1].trim()) : null) ||
      (innerFence ? tryParse(innerFence[1].trim()) : null) ||
      (balanced ? tryParse(balanced) : null) ||
      tryParse(stripped)
    );
  } catch {
    return null;
  }
}

export function parseLlmResponse(raw: string): TranslationPayload | null {
  const parsed = repairAndParseJsonObject(raw);
  if (!parsed) return null;
  const spoken = toCleanString(parsed.spoken ?? parsed.casual ?? parsed.slot1);
  const written = toCleanString(parsed.written ?? parsed.academic ?? parsed.slot2);
  const vocab = toCleanString(parsed.vocab);
  const slots: SlotResult[] = [];
  for (const [key, value] of Object.entries(parsed)) {
    if (BLOCKED_JSON_KEYS.has(key) || key.endsWith("_meaning") || key === "summary") continue;
    const content = toCleanString(value);
    if (!content) continue;
    const role = key === "vocab" ? "vocab" : key === "spoken" || key === "written" ? "translation" : undefined;
    slots.push({ id: key, label: key, content, role });
  }
  if (!spoken && !written && !vocab && slots.length === 0) return null;
  return {
    spoken: spoken || undefined, written: written || undefined,
    nativeSpoken: toCleanString(parsed.spoken_meaning ?? parsed.spokenMeaning) || undefined,
    nativeWritten: toCleanString(parsed.written_meaning ?? parsed.writtenMeaning) || undefined,
    vocab: vocab || undefined, slots: slots.length > 0 ? slots : undefined,
  };
}

export function stripLingualAnnotation(annotatedText: string): { original: string; annotation: string } {
  if (!annotatedText) return { original: "", annotation: "" };
  const original: string[] = [];
  const annotation: string[] = [];
  for (const line of annotatedText.split("\n")) {
    const match = line.match(/\[([^\]]+)\]\s*(.*)$/);
    if (!match) continue;
    if (/^(?:original|source)$/i.test(match[1].trim())) original.push(match[2].trim());
    else annotation.push(line.trim());
  }
  if (original.length === 0) return { original: annotatedText.trim(), annotation: "" };
  return { original: original.join("\n").trim(), annotation: annotation.join("\n").trim() };
}
