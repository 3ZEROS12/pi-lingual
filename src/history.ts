/**
 * Append-only local archive of successful translations.
 *
 * One JSON line per translation in monthly files under
 * `~/.pi/agent/lingual/history/`, never rewritten, easy to inspect with `jq`
 * and used by `/lingual preview` to build a static HTML snapshot.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getPiAgentDir, isTestEnvironment, loadUserLingualConfig } from "./config.js";

export interface ArchiveSlot {
  id: string;
  label: string;
  content: string;
}

export interface PromptRecord {
  kind: "prompt";
  ts: string;
  original: string;
  /** Primary translation (companion written/spoken, or the dispatched rewrite). */
  transformed: string;
  mode: string;
  modeName?: string;
  spoken?: string;
  spokenMeaning?: string;
  written?: string;
  writtenMeaning?: string;
  vocab?: string;
  slots?: ArchiveSlot[];
  sourceLang?: string;
  targetLang?: string;
  cwd?: string;
}

export type HistoryRecord = PromptRecord;

export interface HistoryOptions {
  dir?: string;
  enabled?: boolean;
}

export type PromptRecordInput = Omit<PromptRecord, "kind" | "ts">;

function expandHome(dir: string): string {
  const trimmed = dir.trim();
  if (trimmed === "~") return os.homedir();
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return trimmed;
}

function configHistory(): { enabled?: boolean; dir?: string } {
  const raw = (loadUserLingualConfig() as { history?: { enabled?: boolean; dir?: string } }).history;
  return raw && typeof raw === "object" ? raw : {};
}

export function historyDir(options: HistoryOptions = {}): string {
  if (options.dir) return expandHome(options.dir);
  const override = process.env.PI_LINGUAL_HISTORY_DIR;
  if (override && override.trim()) return expandHome(override.trim());
  const configured = configHistory().dir;
  if (typeof configured === "string" && configured.trim()) return expandHome(configured);
  return path.join(getPiAgentDir(), "lingual", "history");
}

export function isHistoryEnabled(options: HistoryOptions = {}): boolean {
  if (options.enabled !== undefined) return options.enabled;
  const raw = configHistory().enabled;
  return raw !== false;
}

/**
 * Tests drive the real dispatcher code; without an explicit directory they must
 * never leave archive files in the developer's home folder.
 */
function isFixtureRun(options: HistoryOptions): boolean {
  if (options.dir) return false;
  const override = process.env.PI_LINGUAL_HISTORY_DIR;
  if (override && override.trim()) return false;
  if (configHistory().dir) return false;
  return isTestEnvironment();
}

function clean(value?: string): string {
  return (value || "").trim();
}

function monthFile(ts: string): string {
  const month = (ts || new Date().toISOString()).slice(0, 7);
  return `${month}.jsonl`;
}

/**
 * One record per successful translation. Empty or non-natural-language prompts
 * and slash/shell drafts are never archived.
 */
export function promptRecord(input: PromptRecordInput, now: Date = new Date()): PromptRecord | undefined {
  const original = clean(input.original);
  if (!original) return undefined;
  if (original.startsWith("/") || original.startsWith("!")) return undefined;

  const transformed = clean(input.transformed) || clean(input.written) || clean(input.spoken);
  if (!transformed) return undefined;

  const record: PromptRecord = {
    kind: "prompt",
    ts: now.toISOString(),
    original,
    transformed,
    mode: clean(input.mode) || "unknown",
  };
  const modeName = clean(input.modeName);
  if (modeName) record.modeName = modeName;
  const spoken = clean(input.spoken);
  if (spoken) record.spoken = spoken;
  const spokenMeaning = clean(input.spokenMeaning);
  if (spokenMeaning) record.spokenMeaning = spokenMeaning;
  const written = clean(input.written);
  if (written) record.written = written;
  const writtenMeaning = clean(input.writtenMeaning);
  if (writtenMeaning) record.writtenMeaning = writtenMeaning;
  const vocab = clean(input.vocab);
  if (vocab) record.vocab = vocab;
  const sourceLang = clean(input.sourceLang);
  if (sourceLang) record.sourceLang = sourceLang;
  const targetLang = clean(input.targetLang);
  if (targetLang) record.targetLang = targetLang;
  const cwd = clean(input.cwd);
  if (cwd) record.cwd = cwd;
  const slots = Array.isArray(input.slots)
    ? input.slots
        .filter((slot) => slot && clean(slot.id) && clean(slot.content))
        .map((slot) => ({ id: clean(slot.id), label: clean(slot.label) || clean(slot.id), content: clean(slot.content) }))
    : [];
  if (slots.length > 0) record.slots = slots;
  return record;
}

export function appendHistory(record: HistoryRecord, options: HistoryOptions = {}): string | undefined {
  if (!isHistoryEnabled(options)) return undefined;
  if (isFixtureRun(options)) return undefined;
  try {
    const dir = historyDir(options);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, monthFile(record.ts));
    fs.appendFileSync(file, `${JSON.stringify(record)}\n`, "utf8");
    return file;
  } catch {
    // Archiving is a side effect; it must never break a translation.
    return undefined;
  }
}

/** Builds and appends one record using the current config + environment. */
export function recordPromptTranslation(
  input: PromptRecordInput,
  options: HistoryOptions = {},
  now: Date = new Date()
): string | undefined {
  const configured = configHistory();
  const enabled = options.enabled ?? configured.enabled !== false;
  const dir = options.dir ?? (typeof configured.dir === "string" && configured.dir.trim() ? configured.dir.trim() : undefined);
  const record = promptRecord(input, now);
  if (!record) return undefined;
  return appendHistory(record, { enabled, ...(dir ? { dir } : {}) });
}

export function readHistory(options: HistoryOptions & { since?: Date } = {}): HistoryRecord[] {
  const dir = historyDir(options);
  let files: string[];
  try {
    files = fs.readdirSync(dir).filter((name) => name.endsWith(".jsonl")).sort();
  } catch {
    return [];
  }

  const sinceMs = options.since ? options.since.getTime() : undefined;
  const records: HistoryRecord[] = [];
  for (const name of files) {
    let raw: string;
    try {
      raw = fs.readFileSync(path.join(dir, name), "utf8");
    } catch {
      continue;
    }
    for (const line of raw.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let parsed: any;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        continue;
      }
      if (!parsed || typeof parsed !== "object" || typeof parsed.ts !== "string") continue;
      if (parsed.kind !== "prompt") continue;
      if (typeof parsed.original !== "string" || typeof parsed.transformed !== "string") continue;
      const at = Date.parse(parsed.ts);
      if (!Number.isFinite(at)) continue;
      if (sinceMs !== undefined && at < sinceMs) continue;
      records.push(parsed as PromptRecord);
    }
  }
  records.sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts));
  return records;
}
