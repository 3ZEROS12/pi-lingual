import { test } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { e2eEnabled, isPiAvailable } from "./lib/driver.js";
import { renderCardLayout } from "../../src/layout/card.js";
import { getEffectiveMaxCols, getVisualWidth } from "../../src/layout/width.js";
import type { HudLabels, LingualResult } from "../../src/types.js";

const LABELS: HudLabels = {
  hudTitle: "zh ⇄ en",
  spoken: "Spoken",
  written: "Written",
  vocab: "Vocab",
  original: "Original",
  loading: "Translating...",
};

const CARD: LingualResult = {
  original: "这个分布式锁的续期逻辑写得太绕了，直接用看门狗机制重写算了",
  spoken: "This distributed lock renewal logic is needlessly convoluted; rewrite it with a watchdog.",
  written: "The distributed lock renewal path is overly convoluted. Rewrite it around a watchdog mechanism.",
  vocab: "watchdog (看门狗) · renewal (续期) · convoluted (绕)",
};

test("L6: real terminal visual layout & manual checklist", async (t) => {
  // Check if tmux or headless PTY is available (macOS / Linux)
  const hasTmux = os.platform() !== "win32" && spawnSync("which", ["tmux"]).status === 0;

  if (!hasTmux) {
    // Manual visual QA checklist for Windows/environments without PTY
    console.log("\n[L6 Manual Visual QA Checklist]:");
    console.log("  1. Companion tree card stays at <= 9 lines at 80 cols across all 9 languages.");
    console.log("  2. Preview modes stay at <= 2 lines and keep their page tag inside the terminal width.");
    console.log("  3. Off mode completely clears the status badge and the above-editor card.");
    console.log("  4. Ultra-narrow viewports stay width-bounded without collapsing into a capsule.\n");

    // Static geometry verification as the fallback lane.
    for (const cols of [24, 40, 80]) {
      const effective = getEffectiveMaxCols(cols);
      const tree = renderCardLayout(CARD, LABELS, { maxCols: cols, maxLines: 9 });
      assert.ok(tree.length <= 9, `tree card at ${cols} cols produced ${tree.length} lines`);
      for (const line of tree) {
        assert.ok(getVisualWidth(line) <= effective, `tree line overflow at ${cols} cols: ${line}`);
      }

      const preview = renderCardLayout(CARD, LABELS, { maxCols: cols, maxLines: 2, variant: "preview" });
      assert.ok(preview.length <= 2, `preview card at ${cols} cols produced ${preview.length} lines`);
      for (const line of preview) {
        assert.ok(getVisualWidth(line) <= effective, `preview line overflow at ${cols} cols: ${line}`);
      }
    }
    return;
  }

  if (!e2eEnabled || !isPiAvailable()) {
    t.skip("PI_LINGUAL_E2E !== '1' or pi CLI is unavailable");
    return;
  }

  // Under tmux: test real capture-pane
  const sessionName = `pi-lingual-e2e-${Date.now()}`;
  try {
    spawnSync("tmux", ["new-session", "-d", "-s", sessionName, "-x", "80", "-y", "24", "pi", "-p", "--no-session", "hello"]);
    const capture = spawnSync("tmux", ["capture-pane", "-p", "-t", sessionName], { encoding: "utf8" });
    const screen = capture.stdout || "";
    // Verify no border splitting tears
    assert.ok(!screen.includes("│   │"), "Terminal output must not produce border splitting tears");
  } finally {
    spawnSync("tmux", ["kill-session", "-t", sessionName]);
  }
});
