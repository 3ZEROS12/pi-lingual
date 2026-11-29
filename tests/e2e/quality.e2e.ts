import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { e2eEnabled, isPiAvailable, runModel } from "./lib/driver.js";
import {
  assertNoKillListWords,
  assertStartsImperative,
  assertNoChineseResidue,
  calculateJaccardSimilarity,
} from "./lib/asserts.js";
import { compileModeSystemPrompt, getDefaultFactoryModes, getPresetLoadout, repairAndParseJsonObject } from "../../src/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const promptsData = JSON.parse(
  fs.readFileSync(path.join(__dirname, "fixtures", "prompts.json"), "utf8")
) as Record<string, string[]>;

test("L1: Direct rewrite quality (real model execution)", async (t) => {
  if (!e2eEnabled || !isPiAvailable()) {
    t.skip("PI_LINGUAL_E2E !== '1' or pi CLI is unavailable");
    return;
  }

  const modes = getDefaultFactoryModes("zh", "zh");
  const directMode = modes.find((m) => m.id === "direct");
  assert.ok(directMode);

  const sysPrompt = compileModeSystemPrompt(directMode, {
    sourceLang: "zh",
    targetLang: "en",
    explainLang: "zh",
  });

  const input = promptsData.logical_spec_zh[0];
  const { out, status } = runModel(sysPrompt, input, { label: "L1: Direct Rewrite" });

  assert.equal(status, 0, `pi execution failed: ${out}`);
  assert.ok(out.length > 0 && out.length <= 1200, "Length budget check");

  const parsed = repairAndParseJsonObject(out) || {};
  const specText = parsed.direct || parsed.prompt || parsed.spec || out;

  assertStartsImperative(specText);
  assertNoKillListWords(specText);
  assertNoChineseResidue(specText);
});

test("L2: Spec Compiler loadout quality (real model execution)", async (t) => {
  if (!e2eEnabled || !isPiAvailable()) {
    t.skip("PI_LINGUAL_E2E !== '1' or pi CLI is unavailable");
    return;
  }

  const specMode = getPresetLoadout("spec", "zh", "zh");
  assert.ok(specMode);

  const sysPrompt = compileModeSystemPrompt(specMode, {
    sourceLang: "zh",
    targetLang: "en",
    explainLang: "zh",
  });

  const input = promptsData.spec_zh[0];
  const { out, status } = runModel(sysPrompt, input, { label: "L2: Spec Compiler" });

  assert.equal(status, 0, `pi execution failed: ${out}`);
  const parsed = repairAndParseJsonObject(out) || {};
  const specText = parsed.spec || parsed.prompt || out;

  // The spec preset mandates explicit Objective/Constraints/Edge Cases sections, so the imperative
  // verb lives in the Objective line rather than at the literal start of the document.
  for (const section of ["Objective", "Constraints", "Edge Case"]) {
    assert.match(specText, new RegExp(section, "i"), `spec must include a ${section} section: ${specText}`);
  }
  const lines: string[] = specText.split(/\r?\n/);
  const objectiveIndex = lines.findIndex((line: string) => /^\s*[-*#]*\s*objective\b/i.test(line));
  let objective = "";
  if (objectiveIndex >= 0) {
    const inline = lines[objectiveIndex].replace(/^\s*[-*#]*\s*objective\s*[:：-]?\s*/i, "").trim();
    objective = inline || lines.slice(objectiveIndex + 1).find((line: string) => line.trim()) || "";
  }
  assertStartsImperative(objective || specText);
  assertNoKillListWords(specText);
  assertNoChineseResidue(specText);
});

test("L3: Companion card duality quality (real model execution)", async (t) => {
  if (!e2eEnabled || !isPiAvailable()) {
    t.skip("PI_LINGUAL_E2E !== '1' or pi CLI is unavailable");
    return;
  }

  const modes = getDefaultFactoryModes("zh", "zh");
  const companionMode = modes.find((m) => m.id === "companion");
  assert.ok(companionMode);

  const sysPrompt = compileModeSystemPrompt(companionMode, {
    sourceLang: "zh",
    targetLang: "en",
    explainLang: "zh",
  });

  const input = promptsData.companion_zh[0];
  const { out, status } = runModel(sysPrompt, input, { label: "L3: Companion Duality" });

  assert.equal(status, 0);
  const parsed = repairAndParseJsonObject(out) || {};

  if (parsed.spoken && parsed.written) {
    const similarity = calculateJaccardSimilarity(parsed.spoken, parsed.written);
    console.log(`\n[L3 Companion Duality] Measured Jaccard similarity: ${similarity.toFixed(4)}`);
    assert.ok(
      similarity <= 0.6,
      `Spoken and written registers must be differentiated (similarity: ${similarity} > 0.6)`
    );
  }
});
