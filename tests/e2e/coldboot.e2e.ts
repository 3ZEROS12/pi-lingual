import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { e2eEnabled, withSandbox } from "./lib/driver.js";
import { SUPPORTED_LANG_CODES } from "../../src/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../..");
const CHILD = path.join(ROOT, "tests", "fixtures", "sandbox_boot.mjs");

const LOCALES: Record<string, string> = {
  zh: "zh_CN.UTF-8",
  tw: "zh_TW.UTF-8",
  ja: "ja_JP.UTF-8",
  ko: "ko_KR.UTF-8",
  es: "es_ES.UTF-8",
  fr: "fr_FR.UTF-8",
  de: "de_DE.UTF-8",
  ru: "ru_RU.UTF-8",
  en: "en_US.UTF-8",
};

interface BootResult {
  lang: string;
  variant: string;
  cols: number;
  statusAfterStart: string | null;
  hudCardLines: number;
  hudCardKeys: Array<string | null>;
  hudClearOps: number;
  inputPrompted: boolean;
  configAfter: Record<string, unknown> | null;
  errors: string[];
}

function bootInSandbox(lang: string, variant: "fresh" | "legacy" | "corrupt" = "fresh", cols = 80): BootResult {
  return withSandbox((home: string) => {
    const env: Record<string, string | undefined> = {
      ...process.env,
      SANDBOX_HOME: home,
      HOME: home,
      USERPROFILE: home,
      LC_ALL: LOCALES[lang] || "en_US.UTF-8",
      LANG: LOCALES[lang] || "en_US.UTF-8",
    };
    delete env.NODE_TEST_CONTEXT;
    delete env.npm_lifecycle_event;

    const res = spawnSync(
      process.execPath,
      [CHILD, `--lang=${lang}`, `--variant=${variant}`, `--cols=${cols}`, `--root=${ROOT}`],
      { env, encoding: "utf8", timeout: 30000 }
    );

    const payload = (res.stdout || "").split("\n").filter((l) => l.startsWith("{")).pop();
    assert.ok(payload, `[${lang}/${variant}] sandbox boot must produce JSON (exit ${res.status}): ${(res.stderr || "").slice(-400)}`);
    return JSON.parse(payload) as BootResult;
  });
}

test("L7: zero-config cold boot across 9 languages never prompts, never paints a card, and writes nothing", async (t) => {
  if (!e2eEnabled) {
    t.skip("PI_LINGUAL_E2E !== '1' (skipped cold boot real lane)");
    return;
  }

  for (const lang of SUPPORTED_LANG_CODES) {
    const out = bootInSandbox(lang);
    assert.deepEqual(out.errors, [], `[${lang}] cold boot must not encounter errors`);
    assert.equal(out.inputPrompted, false, `[${lang}] cold boot must never prompt for input`);
    assert.equal(out.hudCardLines, 0, `[${lang}] cold boot must not paint a HUD card`);
    assert.ok(out.hudClearOps >= 1, `[${lang}] session_start must clear stale widgets`);

    // "tw" boots through the zh locale head; en defaults to a ja target.
    const expectedSource = lang === "tw" ? "zh" : lang;
    const expectedTarget = expectedSource === "en" ? "ja" : "en";
    assert.ok(
      out.statusAfterStart?.includes(`${expectedSource} ⇄ ${expectedTarget} · Companion`),
      `[${lang}] footer must show the detected pair and native mode name: ${out.statusAfterStart}`
    );
    assert.equal(out.configAfter, null, `[${lang}] cold boot must not create lingual.json`);
  }
});

test("L8: persisted config is honored and never rewritten on boot", async (t) => {
  if (!e2eEnabled) {
    t.skip("PI_LINGUAL_E2E !== '1' (skipped config adherence real lane)");
    return;
  }

  withSandbox((home: string) => {
    const agentDir = path.join(home, ".pi", "agent");
    fs.mkdirSync(agentDir, { recursive: true });
    const cfgFile = path.join(agentDir, "lingual.json");
    const persisted = { sourceLang: "ja", targetLang: "en", mode: "direct", activeModeId: "direct" };
    fs.writeFileSync(cfgFile, JSON.stringify(persisted, null, 2), "utf8");

    const env: Record<string, string | undefined> = {
      ...process.env,
      SANDBOX_HOME: home,
      HOME: home,
      USERPROFILE: home,
      LC_ALL: "ja_JP.UTF-8",
      LANG: "ja_JP.UTF-8",
    };
    delete env.NODE_TEST_CONTEXT;
    delete env.npm_lifecycle_event;

    const res = spawnSync(
      process.execPath,
      [CHILD, `--lang=ja`, `--variant=configured`, `--cols=80`, `--root=${ROOT}`],
      { env, encoding: "utf8", timeout: 30000 }
    );

    const payload = (res.stdout || "").split("\n").filter((l) => l.startsWith("{")).pop();
    assert.ok(payload, `configured boot must produce JSON (exit ${res.status}): ${(res.stderr || "").slice(-400)}`);
    const out = JSON.parse(payload) as BootResult;

    assert.deepEqual(out.errors, []);
    assert.equal(out.hudCardLines, 0);
    assert.ok(
      out.statusAfterStart?.includes("ja ⇄ en · Direct"),
      `status badge must preserve the persisted pair and mode: ${out.statusAfterStart}`
    );
    assert.deepEqual(out.configAfter, persisted, "boot must not rewrite a valid persisted config");
  });
});

test("L9: legacy aliases and corrupt configs degrade without crashing", async (t) => {
  if (!e2eEnabled) {
    t.skip("PI_LINGUAL_E2E !== '1' (skipped config degradation real lane)");
    return;
  }

  const legacy = bootInSandbox("zh", "legacy");
  assert.deepEqual(legacy.errors, [], "legacy config must not crash the extension");
  assert.ok(
    legacy.statusAfterStart?.includes("zh ⇄ en · Direct"),
    `legacy "english" alias must resolve to Direct: ${legacy.statusAfterStart}`
  );

  const corrupt = bootInSandbox("zh", "corrupt");
  assert.deepEqual(corrupt.errors, [], "corrupt config must degrade, never crash");
  assert.ok(
    corrupt.statusAfterStart?.includes("zh ⇄ en · Companion"),
    `corrupt config must fall back to factory defaults: ${corrupt.statusAfterStart}`
  );
  assert.ok(
    corrupt.configAfter && "__unreadable" in corrupt.configAfter,
    "corrupt config must be left untouched for the user to fix"
  );
});
