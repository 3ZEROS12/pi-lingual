import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  appendHistory,
  historyDir,
  promptRecord,
  readHistory,
  type PromptRecord,
} from "../src/history.js";

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "lingual-history-"));
}

function record(overrides: Partial<PromptRecord> = {}): PromptRecord {
  return {
    kind: "prompt",
    ts: "2026-12-24T08:13:49.391Z",
    original: "run.ts 我刚好像点错了，搞了一个什么 amend commit？",
    transformed: "I may have accidentally triggered an amend commit while working on run.ts.",
    mode: "companion",
    spoken: "I think I just fat-fingered something in run.ts.",
    spokenMeaning: "我好像在 run.ts 那边手滑点错了。",
    written: "I may have accidentally triggered an amend commit while working on run.ts.",
    writtenMeaning: "我在处理 run.ts 时可能误触发了 amend commit。",
    vocab: "fat-finger (手滑/误操作) · amend commit (修正提交)",
    ...overrides,
  };
}

test("appendHistory writes one JSON line per translation into a monthly file", () => {
  const dir = tempDir();
  const file = appendHistory(record(), { dir });
  assert.ok(file?.endsWith("2026-12.jsonl"));
  appendHistory(
    {
      kind: "prompt",
      ts: "2026-12-24T09:00:00.000Z",
      original: "改一下范围",
      transformed: "Adjust the range.",
      mode: "direct",
      slots: [{ id: "direct", label: "Spec", content: "Adjust the range." }],
    },
    { dir }
  );
  const lines = fs.readFileSync(file!, "utf8").trim().split("\n");
  assert.equal(lines.length, 2);
  assert.equal(JSON.parse(lines[0]).kind, "prompt");
  assert.equal(JSON.parse(lines[1]).mode, "direct");
  assert.deepEqual(JSON.parse(lines[1]).slots, [{ id: "direct", label: "Spec", content: "Adjust the range." }]);
});

test("appendHistory respects enabled:false and skips the default directory in test runs", () => {
  const dir = tempDir();
  assert.equal(appendHistory(record(), { dir, enabled: false }), undefined);
  assert.deepEqual(fs.readdirSync(dir), []);

  const prev = process.env.PI_LINGUAL_HISTORY_DIR;
  delete process.env.PI_LINGUAL_HISTORY_DIR;
  try {
    assert.equal(appendHistory(record()), undefined);
  } finally {
    if (prev !== undefined) process.env.PI_LINGUAL_HISTORY_DIR = prev;
  }
});

test("readHistory returns prompt records chronologically, ignores malformed lines and skips lookups", () => {
  const dir = tempDir();
  appendHistory(record({ ts: "2026-12-01T09:00:00.000Z", original: "old" }), { dir });
  appendHistory(record({ ts: "2026-12-02T09:00:00.000Z", original: "new" }), { dir });
  fs.appendFileSync(
    path.join(dir, "2026-12.jsonl"),
    `${JSON.stringify({ kind: "lookup", ts: "2026-12-02T10:00:00.000Z", text: "clip", result: "夹子" })}\nnot json\n{"kind":"prompt","ts":"bad","original":"x","transformed":"y"}\n`,
    "utf8"
  );
  const all = readHistory({ dir });
  assert.deepEqual(all.map((entry) => entry.original), ["old", "new"]);
  const recent = readHistory({ dir, since: new Date("2026-12-02T00:00:00.000Z") });
  assert.deepEqual(recent.map((entry) => entry.original), ["new"]);
  assert.deepEqual(readHistory({ dir: path.join(os.tmpdir(), "lingual-missing-history-xyz") }), []);
});

test("promptRecord trims fields, keeps mode slots and rejects empty or slash/shell drafts", () => {
  const built = promptRecord(
    {
      original: "  改一下范围  ",
      transformed: "",
      written: "Adjust the range.",
      writtenMeaning: "  调整范围。 ",
      mode: "direct",
      modeName: "Direct",
      slots: [
        { id: "direct", label: "Spec", content: " Adjust the range. " },
        { id: "empty", label: "Empty", content: "   " },
      ],
    },
    new Date("2026-12-25T00:00:00.000Z")
  );
  assert.ok(built);
  assert.equal(built.ts, "2026-12-25T00:00:00.000Z");
  assert.equal(built.original, "改一下范围");
  assert.equal(built.transformed, "Adjust the range.");
  assert.equal(built.writtenMeaning, "调整范围。");
  assert.deepEqual(built.slots, [{ id: "direct", label: "Spec", content: "Adjust the range." }]);
  assert.equal(promptRecord({ original: "/lingual preview", transformed: "x", mode: "direct" }), undefined);
  assert.equal(promptRecord({ original: "!ls", transformed: "x", mode: "direct" }), undefined);
  assert.equal(promptRecord({ original: "hello", transformed: "  ", mode: "direct" }), undefined);
});

test("historyDir expands a leading tilde and honours the env override", () => {
  assert.equal(historyDir({ dir: "~/dev/archive-test" }), path.join(os.homedir(), "dev/archive-test"));
  const prev = process.env.PI_LINGUAL_HISTORY_DIR;
  process.env.PI_LINGUAL_HISTORY_DIR = "~/env-archive";
  try {
    assert.equal(historyDir(), path.join(os.homedir(), "env-archive"));
  } finally {
    if (prev === undefined) delete process.env.PI_LINGUAL_HISTORY_DIR;
    else process.env.PI_LINGUAL_HISTORY_DIR = prev;
  }
});
