/**
 * Static preview snapshots.
 *
 * `/lingual preview` writes the whole history log into a single HTML file and
 * opens it from disk. No server, no network: the page is one document with
 * plain CSS/JS and the records embedded as JSON.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import type { HistoryRecord } from "./history.js";
import { PREVIEW_TEMPLATE } from "./preview-template.js";
import { getPiAgentDir, isTestEnvironment } from "./config.js";

export const PREVIEW_FILE_PREFIX = "lingual-preview-";

export interface PreviewOptions {
  /** Overrides the output directory; used by tests and PI_LINGUAL_PREVIEW_DIR. */
  dir?: string;
  now?: Date;
}

export interface PreviewSnapshot {
  version: 1;
  generatedAt: string;
  records: HistoryRecord[];
}

export interface PreviewWriteResult {
  file: string;
  removed: string[];
}

function expandHome(dir: string): string {
  const trimmed = dir.trim();
  if (trimmed === "~") return os.homedir();
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) return path.join(os.homedir(), trimmed.slice(2));
  return trimmed;
}

export function previewDir(options: PreviewOptions = {}): string {
  if (options.dir) return expandHome(options.dir);
  const override = process.env.PI_LINGUAL_PREVIEW_DIR;
  if (override && override.trim()) return expandHome(override.trim());
  return path.join(getPiAgentDir(), "lingual", "preview");
}

/**
 * Tests run the real command code; without an explicit directory they must not
 * leave snapshots in the developer's home folder.
 */
function isFixtureRun(options: PreviewOptions): boolean {
  if (options.dir) return false;
  const override = process.env.PI_LINGUAL_PREVIEW_DIR;
  if (override && override.trim()) return false;
  return isTestEnvironment();
}

/** JSON inside a script element must not be able to close the tag or break parsing. */
function serializeSnapshot(snapshot: PreviewSnapshot): string {
  return JSON.stringify(snapshot)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function snapshotStamp(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
    `-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}` +
    `-${String(now.getMilliseconds()).padStart(3, "0")}`
  );
}

export function renderPreviewHtml(records: HistoryRecord[], options: PreviewOptions = {}): string {
  const now = options.now instanceof Date && !Number.isNaN(options.now.getTime()) ? options.now : new Date();
  const snapshot: PreviewSnapshot = {
    version: 1,
    generatedAt: now.toISOString(),
    records: Array.isArray(records) ? records : [],
  };
  return PREVIEW_TEMPLATE.replace("__LINGUAL_PREVIEW_DATA__", () => serializeSnapshot(snapshot));
}

/**
 * Writes a fresh timestamped snapshot, then deletes the previous snapshots.
 * The old file survives if writing the new one throws.
 */
export function writePreviewSnapshot(
  records: HistoryRecord[],
  options: PreviewOptions = {}
): PreviewWriteResult | undefined {
  if (isFixtureRun(options)) return undefined;
  const now = options.now instanceof Date && !Number.isNaN(options.now.getTime()) ? options.now : new Date();
  const dir = previewDir(options);
  fs.mkdirSync(dir, { recursive: true });

  const html = renderPreviewHtml(records, { now });
  const base = `${PREVIEW_FILE_PREFIX}${snapshotStamp(now)}`;
  let file = path.join(dir, `${base}.html`);
  let suffix = 2;
  while (fs.existsSync(file)) {
    file = path.join(dir, `${base}-${suffix}.html`);
    suffix += 1;
  }

  fs.writeFileSync(file, html, "utf8");

  const removed: string[] = [];
  const current = path.basename(file);
  for (const name of fs.readdirSync(dir)) {
    if (name === current) continue;
    if (!name.startsWith(PREVIEW_FILE_PREFIX) || !name.endsWith(".html")) continue;
    try {
      fs.unlinkSync(path.join(dir, name));
      removed.push(name);
    } catch {
      // A snapshot that cannot be removed is harmless; the new one still exists.
    }
  }
  return { file, removed };
}

export function openPreviewFile(file: string): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };
    try {
      let command: string;
      let args: string[];
      if (process.platform === "darwin") {
        command = "open";
        args = [file];
      } else if (process.platform === "win32") {
        command = "cmd";
        args = ["/c", "start", "", file];
      } else {
        command = "xdg-open";
        args = [file];
      }
      const child = spawn(command, args, { detached: true, stdio: "ignore", windowsHide: true });
      child.once("error", () => finish(false));
      child.once("spawn", () => {
        try {
          child.unref();
        } catch {}
        finish(true);
      });
    } catch {
      finish(false);
    }
  });
}
