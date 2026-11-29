import type { CustomModeConfig, PromptSlotConfig, SlotConfig } from "./types.js";
import { resolveModeRuntime } from "./modes.js";
import { normalizeLangCode, resolveLanguageName } from "./languages.js";

export const DEFAULT_KILL_LIST: readonly string[] = [
  "delve",
  "tapestry",
  "seamless",
  "seamlessly",
  "robust",
  "enhance",
  "streamline",
  "comprehensive",
  "in summary",
  "game-changer",
  "revolutionize",
  "unleash",
  "thrilled to announce",
  "pivotal",
  "holistic",
  "multifaceted",
];

const CODE_SHIELD =
  "[CODE & SYMBOL SHIELD]: Preserve all inline code (`foo()`), file paths, CLI flags, UUIDs, and (...) placeholders 100% verbatim in every output. Never translate, rephrase, expand, or fabricate code tokens or file paths.";

export function interpolatePromptVariables(
  template: string,
  vars: {
    sourceLang: string;
    targetLang: string;
    explainLang?: string;
  }
): string {
  if (!template || typeof template !== "string") return template;
  const sourceCode = normalizeLangCode(vars.sourceLang);
  const targetCode = normalizeLangCode(vars.targetLang);
  const explainCode = normalizeLangCode(vars.explainLang || sourceCode);
  return template
    .replace(/\$\{sourceLang\}/g, resolveLanguageName(sourceCode))
    .replace(/\$\{targetLang\}/g, resolveLanguageName(targetCode))
    .replace(/\$\{explainLang\}/g, resolveLanguageName(explainCode))
    .replace(/\$\{sourceLangCode\}/g, sourceCode)
    .replace(/\$\{targetLangCode\}/g, targetCode)
    .replace(/\$\{explainLangCode\}/g, explainCode);
}

export function compileKillListInstruction(killList?: string[], globalKillList?: string[]): string {
  const base = globalKillList !== undefined ? globalKillList : DEFAULT_KILL_LIST;
  const merged = Array.from(
    new Set([...base, ...(killList || [])].map((w) => w.trim().toLowerCase()).filter(Boolean))
  );
  if (merged.length === 0) return "";
  return `\n\n[KILL LIST - FORBIDDEN AI BUZZWORDS - ZERO TOLERANCE]:
Strictly forbid any of these cliche, artificial, or corporate filler words/phrases:
${merged.map((w) => `"${w}"`).join(", ")}.
Use plain, grounded developer language instead.`;
}

function instructionFor(slot: SlotConfig, targetName: string, explainName: string): string {
  if (slot.instruction?.trim()) return slot.instruction;
  if (slot.role === "vocab") {
    return `Extract 2-4 high-value ${targetName} collocations or technical idioms with concise ${explainName} glosses.`;
  }
  return `Express the message in an authentic ${slot.label || "target"} register in ${targetName}.`;
}

function normalizeSlots(
  slots: SlotConfig[] | undefined,
  fallback: PromptSlotConfig[]
): SlotConfig[] {
  const declared = Array.isArray(slots) ? slots.filter((s) => s && s.id) : [];
  const source = declared.length > 0 ? declared : fallback;
  const enabled = source.filter((s) => s.enabled !== false && s.role !== "source");
  return enabled.length > 0 ? enabled : fallback.filter((s) => s.role !== "source");
}

function jsonSchema(slots: SlotConfig[]): string {
  return `Strict JSON format:\n{\n${slots.map((s) => `  "${s.id}": "..."`).join(",\n")}\n}`;
}

function contextBlock(context?: string): string {
  if (!context || !context.trim()) return "";
  return `\n\n[CONVERSATION & PROJECT CONTEXT - USE FOR PRONOUN RESOLUTION]:
"""
${context.trim().slice(0, 600)}
"""
Resolve anaphoric references ("this function", "here", "as discussed") from this context. Never invent unmentioned files, requirements, or dependencies.`;
}

function rulesBlock(rules?: string[], targetName = ""): string {
  const clean = (rules || []).map((r) => r.trim()).filter(Boolean);
  if (clean.length === 0) return "";
  return `\n\n[USER SPECIFIED RULES - MANDATORY]:\n${clean.map((r, i) => `(${i + 1}) ${r}`).join("\n")}${
    targetName ? `\nApply every rule while writing ${targetName}.` : ""
  }`;
}

function defaultTranslationSlots(targetName: string, explainName: string): PromptSlotConfig[] {
  return [
    {
      id: "spoken",
      label: "Spoken",
      role: "translation",
      instruction: `Natural, idiomatic spoken ${targetName} for real-time team collaboration and peer discussions.`,
    },
    {
      id: "written",
      label: "Written",
      role: "translation",
      instruction: `Clear, precise, well-structured written ${targetName} for technical documentation, proposals, and reviews. Active and professional.`,
    },
    {
      id: "vocab",
      label: "Vocab",
      role: "vocab",
      instruction: `Extract 2-4 high-value ${targetName} collocations or technical idioms with concise ${explainName} glosses.`,
    },
  ];
}

function buildTranslationPrompt(
  sourceLang: string,
  targetLang: string,
  slots: SlotConfig[] | undefined,
  options: { explainLang?: string; killList?: string[]; globalKillList?: string[] } | undefined,
  context?: string,
  rules?: string[]
): string {
  const sourceCode = normalizeLangCode(sourceLang);
  const targetCode = normalizeLangCode(targetLang);
  const explainName = resolveLanguageName(options?.explainLang || sourceCode);
  const targetName = resolveLanguageName(targetCode);
  const sourceName = resolveLanguageName(sourceCode);
  const vars = { sourceLang: sourceCode, targetLang: targetCode, explainLang: options?.explainLang || sourceCode };
  const effective = normalizeSlots(slots, defaultTranslationSlots(targetName, explainName));
  const tasks = effective.map(
    (slot, idx) => `${idx + 1}. "${slot.id}" (${slot.label}): ${interpolatePromptVariables(instructionFor(slot, targetName, explainName), vars)}`
  );

  return `You are an elite bilingual developer language coach and senior software architect.
Translate the user's message from native ${sourceName} into authentic ${targetName}, producing every requested register:
${tasks.join("\n")}

[QUALITY GUARDRAILS]:
- Full semantic fidelity: translate every clause and detail. Never summarize or drop requirements.
- Keep each register's tone distinct: spoken stays conversational, written stays precise.
- If the input is a long paragraph, condense to its core intent (max two sentences per slot) without dropping requirements.
- ${CODE_SHIELD}${rulesBlock(rules)}${contextBlock(context)}${compileKillListInstruction(options?.killList, options?.globalKillList)}

${jsonSchema(effective)}
Output valid JSON ONLY. Never output markdown fences, backticks, or explanations.`;
}

function buildCompilerPrompt(
  sourceLang: string,
  targetLang: string,
  slots: SlotConfig[] | undefined,
  options: { explainLang?: string; killList?: string[]; globalKillList?: string[] } | undefined,
  context?: string,
  rules?: string[],
  extra?: { systemPrompt?: string; explainLang?: string }
): string {
  const sourceCode = normalizeLangCode(sourceLang);
  const targetCode = normalizeLangCode(targetLang);
  const sourceName = resolveLanguageName(sourceCode);
  const targetName = resolveLanguageName(targetCode);
  const explainName = resolveLanguageName(options?.explainLang || extra?.explainLang || sourceCode);
  const vars = { sourceLang: sourceCode, targetLang: targetCode, explainLang: options?.explainLang || sourceCode };
  const effective = normalizeSlots(
    slots,
    [
      {
        id: "direct",
        label: "Spec",
        role: "rewrite",
        instruction: `Rewrite the raw thought into a high-signal engineering instruction in ${targetName}.`,
      },
      {
        id: "vocab",
        label: "Vocab",
        role: "vocab",
        instruction: `Extract 2-3 high-value ${targetName} technical expressions with concise ${explainName} glosses.`,
      },
    ]
  );
  const tasks = effective.map(
    (slot, idx) => `${idx + 1}. "${slot.id}" (${slot.label}): ${interpolatePromptVariables(instructionFor(slot, targetName, explainName), vars)}`
  );

  return `You are an elite AI coding intent compiler and prompt architect.
The user writes in ${sourceName}; every output slot must be written in ${targetName}.
Compile the raw, colloquial, or fragmented input into a high-signal engineering prompt for an AI coding agent:
1. Open with an active imperative engineering verb (Inspect, Implement, Refactor, Fix, Trace). Drop conversational filler and AI cliches.
2. Isolate the core objective and smallest working change.
3. Formalize implied caution into explicit negative constraints ("keep the diff minimal", "leave unrelated files untouched", "do not add dependencies").
4. Resolve pronouns and anaphora from the provided context only; never invent files, libraries, or requirements.
5. Add a falsifiable completion check when it fits ("run existing tests to confirm zero regressions").
6. ${CODE_SHIELD}

Requested slots:
${tasks.join("\n")}${extra?.systemPrompt?.trim() ? `\n\n[MODE SYSTEM PROMPT]:\n${interpolatePromptVariables(extra.systemPrompt.trim(), vars)}` : ""}${rulesBlock(rules)}${contextBlock(context)}${compileKillListInstruction(options?.killList, options?.globalKillList)}

${jsonSchema(effective)}
Output valid JSON ONLY. Never output markdown fences or explanations.`;
}

export function buildSystemPrompt(
  sourceLang = "en",
  targetLang = "ja",
  slots?: SlotConfig[],
  options?: { explainLang?: string; killList?: string[]; globalKillList?: string[] }
): string {
  return buildTranslationPrompt(sourceLang, targetLang, slots, options, undefined);
}

export function compileModeSystemPrompt(
  mode: CustomModeConfig,
  opts?: {
    sourceLang?: string;
    targetLang?: string;
    explainLang?: string;
    globalKillList?: string[];
    extraContext?: string;
  }
): string {
  const sourceLang = mode.inputLang || opts?.sourceLang || "en";
  const targetLang = mode.outputLang || opts?.targetLang || "en";
  const explainLang = mode.explainLang || opts?.explainLang || sourceLang;
  const rt = resolveModeRuntime(mode, { sourceLang, targetLang, explainLang, globalKillList: opts?.globalKillList });
  const options = { explainLang, killList: rt.killList, globalKillList: opts?.globalKillList };
  const slots = rt.slots;

  if (rt.flow === "custom" && rt.systemPrompt?.trim()) {
    const vars = { sourceLang, targetLang, explainLang };
    const body = interpolatePromptVariables(rt.systemPrompt.trim(), vars);
    const effective = normalizeSlots(
      slots,
      defaultTranslationSlots(resolveLanguageName(targetLang), resolveLanguageName(explainLang))
    );
    return `${body}${rulesBlock(rt.rules)}${contextBlock(opts?.extraContext)}${compileKillListInstruction(
      rt.killList,
      opts?.globalKillList
    )}\n\n${jsonSchema(effective)}\nOutput valid JSON ONLY. Never output markdown fences or explanations.`;
  }

  if (rt.action === "pass-through") {
    return buildTranslationPrompt(
      rt.inputLang,
      rt.outputLang,
      slots,
      options,
      opts?.extraContext,
      rt.rules
    );
  }

  return buildCompilerPrompt(rt.inputLang, rt.outputLang, slots, options, opts?.extraContext, rt.rules, {
    systemPrompt: rt.flow === "custom" ? rt.systemPrompt : undefined,
    explainLang,
  });
}

export function buildModeGeneratorPrompt(
  description: string,
  vars: { sourceLang: string; targetLang: string; explainLang?: string }
): string {
  const sourceCode = normalizeLangCode(vars.sourceLang);
  const targetCode = normalizeLangCode(vars.targetLang);
  const sourceName = resolveLanguageName(sourceCode);
  const targetName = resolveLanguageName(targetCode);
  const explainName = resolveLanguageName(normalizeLangCode(vars.explainLang || sourceCode));
  return `You design custom modes for the Lingual terminal translation extension.
Turn the user's description into ONE mode definition. Output ONLY a single JSON object, no markdown fences, no commentary:
{"id":"kebab-case-id","name":"Short Name","description":"One sentence.","prompt":"Instruction for the model.","delivery":"hud","includeGitDiff":false,"avoid":[],"vocab":true}

Field rules:
- "id": lowercase letters, digits, dashes, or underscores; 1-40 chars.
- "name": short human label under five words.
- "description": one sentence explaining when the mode is used.
- "prompt": clear English instructions describing the transformation or translation output. Write in ${targetName} unless the user asks otherwise; source text is ${sourceName}; glosses may use ${explainName}. Reference languages with the literal placeholders \${sourceLang}, \${targetLang}, and \${explainLang} when context helps.
- "delivery": exactly one of "hud" (keep the editor text and show the result in the HUD card), "editor" (replace the editor text with the result), or "clipboard" (copy the result to the clipboard).
- "includeGitDiff": true only when the mode needs the current git diff as context.
- "avoid": short list of forbidden words or phrases; use [] when none.
- "vocab": true to append a vocabulary slot, false to omit it.

User description:
"""
${description.trim()}
"""`;
}
