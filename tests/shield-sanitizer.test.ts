import { test } from "node:test";
import assert from "node:assert/strict";
import { isTargetLanguageOnly, shouldShieldBypass } from "../src/shield.js";
import { ensureCodeTokensPreserved, sanitizePromptForTranslation } from "../src/sanitizer.js";

test("shield: 0ms bypass for pure CLI, code, JSON, fences, URLs, paths, and secrets", () => {
  const bypasses = [
    "git status",
    "npm test -- --watch",
    "cargo build --release",
    "docker ps -a",
    "cd ../other && ls -la",
    "python -m pytest tests/",
    'git commit -m "fix: 🐛 handle nil"',
    'git commit -m "修复登录超时"',
    "const x = 123;",
    "const label = \"テスト\";",
    "import { foo } from './bar';",
    "function test() { return true; }",
    "SELECT * FROM users WHERE id = 1",
    '{"name": "pi-lingual", "version": "0.1.0"}',
    "[1, 2, 3]",
    "```ts\nconsole.log(1);\n```",
    "https://github.com/3ZEROS12/pi-lingual",
    "C:\\Users\\Jason\\.pi\\agent\\sessions\\session.jsonl",
    "/Users/dev/project/src/index.ts",
    "01a1354c-b212-70b2-94f5-1f0f2e4de168",
    "-----BEGIN RSA PRIVATE KEY-----",
    "postgres://dev:hunter2@localhost:5432/app",
    "sk-" + "a".repeat(24),
    "",
    "   ",
  ];
  for (const text of bypasses) {
    assert.equal(shouldShieldBypass(text), true, `should bypass: ${text}`);
  }

  const translatable = [
    "请帮我看看这个 git status 的输出是什么意思？",
    "C:\\path\\file.jsonl 帮我看看这个日志反映出什么问题？",
    "```ts\nconst a = 1;\n```\n为什么这里会报错？",
    "Fix the login timeout bug in auth.ts",
    "a && b",
    "{}",
    "为什么这里会报错？",
  ];
  for (const text of translatable) {
    assert.equal(shouldShieldBypass(text), false, `should translate: ${text}`);
  }
});

test("shield: pin and note prefixes always bypass, even with question marks", () => {
  for (const text of [
    "pin: 明天把Token改Cookie",
    "note: bump the version after release",
    "NOTE: remember this",
    "便签: 检查网关重试 [1/4]",
    "备忘：明天评审",
    "pin: 明天再改？",
  ]) {
    assert.equal(shouldShieldBypass(text), true, `should bypass: ${text}`);
  }
  assert.equal(shouldShieldBypass("note down the pin: 123"), false);
});

test("shield: target-language-only bypass needs a non-Latin source and enough target words", () => {
  assert.equal(isTargetLanguageOnly("Fix the login timeout bug in auth.ts", "zh", "en"), true);
  assert.equal(isTargetLanguageOnly("Fix 这个 auth.ts 的 bug", "zh", "en"), false);
  assert.equal(isTargetLanguageOnly("fix", "zh", "en"), false);
  assert.equal(isTargetLanguageOnly("crea una nueva clase para el usuario", "es", "en"), false);
  assert.equal(isTargetLanguageOnly("erstelle eine neue klasse fuer den benutzer", "de", "en"), false);
  assert.equal(isTargetLanguageOnly("私は日本語でコードを書きます", "zh", "ja"), true);
  assert.equal(isTargetLanguageOnly("在终端里用这个方案", "zh", "ja"), false);
  assert.equal(isTargetLanguageOnly("在终端里用这个方案", "ja", "zh"), true);
  assert.equal(isTargetLanguageOnly("私は在终端里用这个方案", "ja", "zh"), false);
  assert.equal(isTargetLanguageOnly("useMemo を使ってください", "en", "ja"), true);
});

test("sanitizer: collapses stack traces while keeping the runtime error summary", () => {
  const nodeStack = `运行 npm test 报错了：
Error: Cannot find module '@earendil-works/pi-ai'
    at Function.Module._resolveFilename (node:internal/modules/cjs/loader:1144:15)
    at Function.Module._load (node:internal/modules/cjs/loader:985:27)
帮我看看是不是依赖漏装了？`;
  const r1 = sanitizePromptForTranslation(nodeStack);
  assert.equal(r1.hasCollapsedContent, true);
  assert.equal(r1.hasNaturalLanguage, true);
  assert.ok(r1.distilledText.includes("[... stack trace ...]"));
  assert.ok(r1.distilledText.includes("Cannot find module"));
  assert.equal(r1.distilledText.includes("loader:1144:15"), false);
  assert.ok(r1.rawPayload?.includes("loader:1144:15"));

  const pyTraceback = `Traceback (most recent call last):
  File "train.py", line 42, in <module>
    loss = model(inputs)
RuntimeError: CUDA out of memory.
这个显存爆了要怎么调参数？`;
  const r2 = sanitizePromptForTranslation(pyTraceback);
  assert.equal(r2.hasNaturalLanguage, true);
  assert.equal(r2.hasCollapsedContent, true);
  assert.ok(r2.distilledText.includes("RuntimeError: CUDA out of memory."));
  assert.equal(r2.distilledText.includes("line 42"), false);
  assert.ok(r2.rawPayload?.includes('File "train.py", line 42'));

  const pureStack = `Error: ENOENT
    at Object.openSync (node:fs:596:3)
    at parseConfig (/app/dist/index.js:42:10)`;
  assert.equal(sanitizePromptForTranslation(pureStack).hasNaturalLanguage, false);

  const pySyntax = `File "app.py", line 42
    print(1
          ^
SyntaxError: '(' was never closed`;
  const r3 = sanitizePromptForTranslation(pySyntax);
  assert.equal(r3.hasNaturalLanguage, false);
  assert.ok(r3.rawPayload?.includes("SyntaxError"));
});

test("sanitizer: collapses code fences into a single placeholder and extracts the raw payload", () => {
  const multiLine = `看下这段代码报错了：
\`\`\`typescript
interface User {
  id: string;
  name: string;
}
function validate(u: User) {
  return u.id.length > 0;
}
\`\`\`
帮我修复一下`;
  const r1 = sanitizePromptForTranslation(multiLine);
  assert.equal(r1.hasCollapsedContent, true);
  assert.ok(r1.distilledText.includes("[code ...]"));
  assert.ok(r1.rawPayload?.includes("interface User"));
  assert.ok(r1.rawPayload?.includes("validate(u: User)"));

  const singleLine = sanitizePromptForTranslation("看下这段代码：\n```ts\nconst a = 1;\n```\n\n帮我改");
  assert.equal(singleLine.hasCollapsedContent, true);
  assert.ok(singleLine.distilledText.includes("[const a = 1;]"));
  assert.equal(singleLine.rawPayload, "```ts\nconst a = 1;\n```");
});

test("sanitizer: folds diagnostics, diff blocks, long lists, clipboard paths, and UUIDs", () => {
  const diagnostics = sanitizePromptForTranslation(
    `src/app.ts:12:5: error: TS2322 type mismatch
src/app.ts:20:1: error: TS2345 bad argument`
  );
  assert.equal(diagnostics.hasCollapsedContent, true);
  assert.ok(diagnostics.distilledText.includes("TS2322"));
  assert.equal(diagnostics.distilledText.includes("TS2345"), false);
  assert.ok(diagnostics.rawPayload?.includes("TS2345"));

  const ansiLog = "\x1b[31msrc/app.ts:12:5 - error TS2322: Type 'string' is not assignable\x1b[0m";
  const ansi = sanitizePromptForTranslation(ansiLog);
  assert.equal(ansi.hasNaturalLanguage, false);
  assert.equal(ansi.distilledText.includes("\x1b["), false);

  const diff = `diff --git a/src/a.ts b/src/a.ts
index 1234567..89abcde 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,2 +1,3 @@
-const a = 1;
+const a = 2;`;
  const diffOut = sanitizePromptForTranslation(diff);
  assert.ok(diffOut.distilledText.includes("diff --git a/src/a.ts b/src/a.ts"));
  assert.ok(diffOut.distilledText.includes("-const a = 1;"));
  assert.ok(diffOut.distilledText.includes("+const a = 2;"));

  const longList = `背景：
- 第一点很长很长的内容用来测试折叠逻辑是否正常触发
- 第二点继续追加超过一百二十个字符的列表描述信息
- 第三点同样需要保留在原始负载中
- 第四点补充细节
- 第五点总结
应该怎么选？`;
  const longListOut = sanitizePromptForTranslation(longList);
  assert.equal(longListOut.hasCollapsedContent, true);
  assert.ok(longListOut.distilledText.includes("[5 items ...]"));
  assert.ok(longListOut.rawPayload?.includes("第五点"));

  const shortList = `比较一下：
- 方案A：单文件
- 方案B：微内核
选哪个？`;
  const shortListOut = sanitizePromptForTranslation(shortList);
  assert.equal(shortListOut.hasCollapsedContent, false);
  assert.ok(shortListOut.distilledText.includes("- 方案A：单文件"));

  const clipboard = sanitizePromptForTranslation(
    "C:\\Users\\Jason\\AppData\\Local\\Temp\\pi-clipboard-2ad05868.png 还有，这次运行怎么这么慢？"
  );
  assert.equal(clipboard.distilledText, "还有，这次运行怎么这么慢？");
  assert.equal(clipboard.distilledText.includes("pi-clipboard"), false);

  const uuid = sanitizePromptForTranslation(
    "C:\\Users\\Jason\\.pi\\agent\\sessions\\2026-10-13_01a1354c-b212-70b2-94f5-1f0f2e4de168.jsonl ID: 01a1354c-b212-70b2-94f5-1f0f2e4de168 看这个对话问题"
  );
  assert.equal(uuid.distilledText.includes("01a1354c-b212"), false);
  assert.ok(uuid.distilledText.includes("(...)"));
  assert.ok(uuid.rawPayload?.includes("01a1354c-b212"));
  assert.ok(uuid.distilledText.endsWith("看这个对话问题"));

  const paths = sanitizePromptForTranslation("请修改 docs/README.md 里面的说明，顺便看看 src/index.ts");
  assert.ok(paths.distilledText.includes("docs/README.md"));
  assert.ok(paths.distilledText.includes("src/index.ts"));

  const empty = sanitizePromptForTranslation("");
  assert.deepEqual(empty, {
    distilledText: "",
    hasNaturalLanguage: false,
    hasCollapsedContent: false,
    naturalCharsLength: 0,
  });
});

test("sanitizer: ensureCodeTokensPreserved restores dropped backticked tokens and paths", () => {
  assert.equal(
    ensureCodeTokensPreserved("Refactor `src/auth.ts` and `useMemo` now", "Refactor the auth module"),
    "Refactor the auth module (`src/auth.ts`, `useMemo`)"
  );
  assert.equal(
    ensureCodeTokensPreserved("Refactor `src/auth.ts`", "Refactor `src/auth.ts` properly"),
    "Refactor `src/auth.ts` properly"
  );
  assert.equal(ensureCodeTokensPreserved("no tokens here", "fine"), "fine");
  assert.equal(ensureCodeTokensPreserved("`a` `bb` `bb`", "nothing"), "nothing (`bb`)");
  assert.equal(ensureCodeTokensPreserved("```ts\nconst a = 1;\n```", "nothing"), "nothing");
  assert.equal(ensureCodeTokensPreserved("`` `x`", "nothing"), "nothing");
});
