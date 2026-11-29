// Sandboxed boot fixture: runs the built extension inside an isolated agent dir and
// reports the real cold-boot lifecycle (status badge, widget ops, disk state) as JSON
// on stdout. Spawned by tests/e2e/coldboot.e2e.ts and tests/extension.test.ts.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const argv = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const i = a.indexOf("=");
    return [a.slice(2, i), a.slice(i + 1)];
  })
);

const lang = argv.lang || "en";
const variant = argv.variant || "fresh";
const cols = Number(argv.cols || 80);
const root = argv.root;
const home = process.env.SANDBOX_HOME;

const errors = [];
process.on("uncaughtException", (e) => errors.push(`uncaught: ${e.message}`));
process.on("unhandledRejection", (e) => errors.push(`unhandled: ${String(e && e.message)}`));

delete process.env.NODE_TEST_CONTEXT;
delete process.env.npm_lifecycle_event;
delete process.env.NODE_ENV;
process.env.HOME = home;
process.env.USERPROFILE = home;
Object.defineProperty(process.stdout, "columns", { value: cols, configurable: true, writable: true });

const agentDir = path.join(home, ".pi", "agent");
fs.mkdirSync(agentDir, { recursive: true });
process.env.PI_CODING_AGENT_DIR = agentDir;
const cfgFile = path.join(agentDir, "lingual.json");

// Pre-0.8 config: legacy `mode: "english"` alias, the removed `slots` array, and the retired
// `compact` toggle. `compact: true` must be ignored so the boot stays on the normal tree lane.
const LEGACY_CONFIG = {
  sourceLang: lang === "tw" ? "tw" : lang,
  targetLang: "en",
  explainLang: lang === "tw" ? "tw" : lang,
  mode: "english",
  compact: true,
  slots: [
    { id: "source", label: "原文", role: "source", enabled: true },
    { id: "spoken", label: "口语", role: "translation", instruction: "Spoken flow.", enabled: true },
    { id: "written", label: "写作", role: "translation", instruction: "Written prose.", enabled: true },
    { id: "vocab", label: "重点", role: "vocab", instruction: "Extract terms.", enabled: true },
  ],
};

if (variant === "legacy") {
  fs.writeFileSync(cfgFile, JSON.stringify(LEGACY_CONFIG, null, 2), "utf8");
} else if (variant === "corrupt") {
  fs.writeFileSync(cfgFile, "<<< not json at all >>>", "utf8");
}

const widgetOps = [];
let inputPrompted = false;
let lastStatusVal = null;

const pi = {
  handlers: {},
  on(event, handler) {
    (this.handlers[event] ||= []).push(handler);
  },
  registerCommand() {},
  registerShortcut() {},
  getSettings: () => ({}),
};

const makeCtx = () => ({
  hasUI: true,
  mode: "tui",
  cwd: root,
  model: { id: "mock", provider: "mock" },
  modelRegistry: { getAvailable: () => [] },
  sessionManager: { getEntries: () => [] },
  ui: {
    setStatus(_key, val) {
      lastStatusVal = val;
    },
    setWidget(key, content, opts) {
      widgetOps.push({ key, content: content === undefined ? null : content, opts });
    },
    notify() {},
    input: async (_prompt, def) => {
      inputPrompted = true;
      return def;
    },
    theme: { fg: (_c, t) => t },
  },
});

const fire = async (event, ctx, payload) => {
  for (const handler of pi.handlers[event] || []) {
    try {
      await handler(payload, ctx);
    } catch (e) {
      errors.push(`${event}: ${e && e.message}`);
    }
  }
};

const extension = await import(pathToFileURL(path.join(root, "dist/extension.js")).href);
extension.default(pi);

const reason = argv.reason || "startup";

await fire("session_start", makeCtx(), { type: "session_start", reason });

const hudOps = widgetOps.filter((o) => o.key === "lingual_hud");
const cardOps = hudOps.filter((o) => Array.isArray(o.content));

let configAfter = null;
if (fs.existsSync(cfgFile)) {
  try {
    configAfter = JSON.parse(fs.readFileSync(cfgFile, "utf8"));
  } catch (e) {
    configAfter = { __unreadable: String(e.message) };
  }
}

await fire("session_shutdown", makeCtx(), { type: "session_shutdown" });

console.log(
  JSON.stringify({
    lang,
    variant,
    cols,
    statusAfterStart: lastStatusVal,
    hudCardLines: cardOps.length,
    hudCardKeys: cardOps.map((o) => o.opts?.placement ?? null),
    hudClearOps: hudOps.filter((o) => o.content === null).length,
    inputPrompted,
    configAfter,
    errors,
  })
);
