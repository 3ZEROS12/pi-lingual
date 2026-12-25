import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { appendHistory, type HistoryRecord } from "../src/history.js";
import { PREVIEW_FILE_PREFIX, previewDir, renderPreviewHtml, writePreviewSnapshot } from "../src/preview.js";
import { createCommandHandlers } from "../src/commands.js";
import { createHudManager } from "../src/hud.js";
import { LingualSessionController } from "../src/fsm.js";
import { getDefaultFactoryModes } from "../src/modes.js";
import type { ExtensionState } from "../src/types.js";

function tempDir(prefix = "lingual-preview-"): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function record(overrides: Partial<Extract<HistoryRecord, { kind: "prompt" }>> = {}): HistoryRecord {
  return {
    kind: "prompt",
    ts: "2026-12-24T08:13:49.391Z",
    original: "run.ts 我刚好像点错了，搞了一个什么 amend commit？",
    transformed: "I may have accidentally triggered an amend commit while working on run.ts.",
    spoken: "I think I just fat-fingered something in run.ts.",
    spokenMeaning: "我好像在 run.ts 那边手滑点错了。",
    written: "I may have accidentally triggered an amend commit while working on run.ts.",
    writtenMeaning: "我在处理 run.ts 时可能误触发了 amend commit。",
    vocab: "fat-finger (手滑/误操作) · amend commit (修正提交)",
    mode: "companion",
    modeName: "Companion",
    sourceLang: "zh",
    targetLang: "en",
    cwd: "/Users/doer/dev/mini-pi",
    ...overrides,
  };
}

test("renderPreviewHtml embeds records and cannot be broken out of the data script", () => {
  const hostile = record({ original: "</script><script>alert('x')</script> & <b>bold</b>" });
  const html = renderPreviewHtml([hostile], { now: new Date("2026-12-25T00:00:00.000Z") });
  assert.ok(html.startsWith("<!doctype html>"));
  assert.ok(html.includes("lingual archive"));
  assert.ok(html.includes("2026-12-25T00:00:00.000Z"));
  assert.ok(html.includes("\\u003c/script\\u003e"));
  assert.ok(!html.includes("</script><script>alert('x')"));
  assert.ok(!html.includes("<b>bold</b>"));
  assert.ok(html.includes("fat-finger"));
});

test("renderPreviewHtml renders transform slots and empty history states", () => {
  const direct = record({
    original: "改一下范围",
    transformed: "Adjust the range.",
    spoken: undefined,
    spokenMeaning: undefined,
    written: undefined,
    writtenMeaning: undefined,
    vocab: undefined,
    mode: "direct",
    modeName: "Direct",
    slots: [{ id: "direct", label: "Spec", content: "Adjust the range." }],
  });
  const html = renderPreviewHtml([direct]);
  assert.ok(html.includes('"slots":[{"id":"direct"'));
  assert.ok(html.includes("Adjust the range."));
  assert.ok(renderPreviewHtml([]).includes('"records":[]'));
  assert.ok(renderPreviewHtml([]).includes("还没有记录"));
});

test("writePreviewSnapshot writes a new snapshot and deletes older snapshots only", () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, `${PREVIEW_FILE_PREFIX}old.html`), "old", "utf8");
  fs.writeFileSync(path.join(dir, "keep.txt"), "keep", "utf8");

  const first = writePreviewSnapshot([record()], { dir, now: new Date("2026-12-25T01:00:00.000Z") });
  assert.ok(first?.file.endsWith(".html"));
  assert.equal(path.basename(first!.file).startsWith(PREVIEW_FILE_PREFIX), true);
  assert.equal(fs.existsSync(first!.file), true);
  assert.equal(fs.existsSync(path.join(dir, `${PREVIEW_FILE_PREFIX}old.html`)), false);
  assert.equal(fs.existsSync(path.join(dir, "keep.txt")), true);
  assert.deepEqual(first!.removed, [`${PREVIEW_FILE_PREFIX}old.html`]);

  const second = writePreviewSnapshot([record({ original: "second" })], { dir, now: new Date("2026-12-25T01:00:01.000Z") });
  assert.ok(second?.file !== first?.file);
  assert.equal(fs.existsSync(second!.file), true);
  assert.equal(fs.existsSync(first!.file), false);
  const snapshots = fs.readdirSync(dir).filter((name) => name.startsWith(PREVIEW_FILE_PREFIX) && name.endsWith(".html"));
  assert.deepEqual(snapshots, [path.basename(second!.file)]);
  assert.ok(fs.readFileSync(second!.file, "utf8").includes("second"));
});

test("writePreviewSnapshot avoids filename collisions within the same millisecond", () => {
  const dir = tempDir();
  const now = new Date("2026-12-25T01:00:00.000Z");
  const first = writePreviewSnapshot([], { dir, now });
  const second = writePreviewSnapshot([], { dir, now });
  assert.ok(first && second);
  assert.notEqual(first.file, second.file);
  assert.ok(second.file.endsWith("-2.html"));
  assert.equal(fs.existsSync(first.file), false);
  assert.equal(fs.existsSync(second.file), true);
});

test("previewDir expands a leading tilde and honours the env override", () => {
  assert.equal(previewDir({ dir: "~/dev/preview-test" }), path.join(os.homedir(), "dev/preview-test"));
  const prev = process.env.PI_LINGUAL_PREVIEW_DIR;
  process.env.PI_LINGUAL_PREVIEW_DIR = "~/env-preview";
  try {
    assert.equal(previewDir(), path.join(os.homedir(), "env-preview"));
  } finally {
    if (prev === undefined) delete process.env.PI_LINGUAL_PREVIEW_DIR;
    else process.env.PI_LINGUAL_PREVIEW_DIR = prev;
  }
});

test("/lingual preview writes the snapshot, opens it and reports the record count", async () => {
  const historyDir = tempDir("lingual-history-");
  const previewOut = tempDir("lingual-preview-out-");
  appendHistory(record(), { dir: historyDir });
  appendHistory(record({ ts: "2026-12-25T00:00:00.000Z", original: "second" }), { dir: historyDir });

  const prevHistory = process.env.PI_LINGUAL_HISTORY_DIR;
  const prevPreview = process.env.PI_LINGUAL_PREVIEW_DIR;
  process.env.PI_LINGUAL_HISTORY_DIR = historyDir;
  process.env.PI_LINGUAL_PREVIEW_DIR = previewOut;
  try {
    const state: ExtensionState = {
      mode: "companion",
      activeModeId: "companion",
      modeLocked: false,
      sourceLang: "zh",
      targetLang: "en",
      explainLang: "zh",
      selectedModel: "fast",
      reasoning: "off",
      replyInSourceLang: false,
      modes: getDefaultFactoryModes("zh", "zh"),
      configured: true,
    };
    const session = new LingualSessionController();
    const hud = createHudManager(state, session);
    const notifications: string[] = [];
    const opened: string[] = [];
    const handlers = createCommandHandlers({
      state,
      session,
      hud,
      openPreview: (file) => {
        opened.push(file);
        return true;
      },
    });
    const ctx = {
      hasUI: true,
      cwd: "/tmp",
      ui: { notify: (msg: string) => notifications.push(msg) },
    } as unknown as ExtensionContext;

    await handlers.masterCommandHandler("preview", ctx);
    assert.equal(opened.length, 1);
    assert.equal(fs.existsSync(opened[0]), true);
    assert.equal(opened[0].startsWith(previewOut), true);
    assert.ok(notifications.some((msg) => msg.includes("preview: 2 records") && msg.includes(opened[0])));
    const html = fs.readFileSync(opened[0], "utf8");
    assert.ok(html.includes("fat-finger"));
    assert.ok(html.includes("second"));
  } finally {
    if (prevHistory === undefined) delete process.env.PI_LINGUAL_HISTORY_DIR;
    else process.env.PI_LINGUAL_HISTORY_DIR = prevHistory;
    if (prevPreview === undefined) delete process.env.PI_LINGUAL_PREVIEW_DIR;
    else process.env.PI_LINGUAL_PREVIEW_DIR = prevPreview;
  }
});
