import { test } from "node:test";
import assert from "node:assert/strict";
import {
  getEffectiveMaxCols,
  getVisualWidth,
  truncateVisual,
  wrapVisualText,
} from "../src/layout/width.js";
import {
  extractVocabPhrases,
  formatModePickerLines,
  formatTerminalAnnotation,
  formatVocabItemsAtomic,
  renderCardLayout,
  spotlightPhrases,
  type ModePickerOption,
} from "../src/layout/card.js";
import { getHudLabels } from "../src/languages.js";
import type { LingualResult } from "../src/types.js";

const LABELS = getHudLabels("zh", "en");

const RICH_CARD: LingualResult = {
  original:
    "这是一个非常漫长且复杂的系统重构需求说明，包含了状态机与终端排版以及多语言国际化支持的深度技术架构探讨。",
  spoken:
    "We are tackling a deeply intricate architecture overhaul covering state machines, terminal layouts, and comprehensive i18n support across all core modules.",
  written:
    "Initiating a comprehensive structural refactoring encompassing finite state machine orchestration, deterministic terminal box models, and multi-lingual globalization across decoupled subsystems.",
  vocab: "state machine (状态机) · box model (盒模型) · orchestration (编排) · decoupling (解耦)",
};

/** Pin a wide terminal so requested maxCols is the sole width authority. */
function withTerminalColumns<T>(cols: number, fn: () => T): T {
  const descriptor = Object.getOwnPropertyDescriptor(process.stdout, "columns");
  Object.defineProperty(process.stdout, "columns", { value: cols, configurable: true, writable: true });
  try {
    return fn();
  } finally {
    if (descriptor) Object.defineProperty(process.stdout, "columns", descriptor);
    else Reflect.deleteProperty(process.stdout, "columns");
  }
}

function assertWithinWidth(lines: string[], maxCols: number, context: string): void {
  for (const line of lines) {
    assert.ok(
      getVisualWidth(line) <= maxCols,
      `${context}: line width ${getVisualWidth(line)} exceeds ${maxCols}: ${JSON.stringify(line)}`
    );
  }
}

test("layout: getVisualWidth measures UAX #11 cells for ASCII, CJK, emoji, ANSI, and zero-width marks", () => {
  assert.equal(getVisualWidth(""), 0);
  assert.equal(getVisualWidth("plain ascii"), 11);
  assert.equal(getVisualWidth("中文"), 4);
  assert.equal(getVisualWidth("こんにちは"), 10);
  assert.equal(getVisualWidth("한국어"), 6);

  // Emoji are double-width, and ZWJ sequences collapse to a single glyph.
  assert.equal(getVisualWidth("😀"), 2);
  assert.equal(getVisualWidth("👨‍👩‍👧‍👦"), 2);
  assert.equal(getVisualWidth("❤\ufe0f"), 2);

  // ANSI SGR sequences are stripped before measurement.
  assert.equal(getVisualWidth("\x1b[31mred\x1b[0m"), 3);
  assert.equal(getVisualWidth("\x1b[38;2;120;120;120m[Vocab]\x1b[0m"), 7);

  // Combining acute accent adds no cells.
  assert.equal(getVisualWidth("e\u0301"), 1);
  assert.equal(getVisualWidth("cafe\u0301"), 4);
});

test("layout: wrapVisualText keeps tokens within budget and honors Kinsoku Shori for CJK and ANSI text", () => {
  const english = wrapVisualText("the quick brown fox jumps over the lazy dog", 12);
  assert.ok(english.length > 1);
  assertWithinWidth(english, 12, "english");
  assert.equal(english.join(" "), "the quick brown fox jumps over the lazy dog");
  for (const line of english) assert.ok(!line.startsWith(" "), `leading space in ${JSON.stringify(line)}`);

  const cjk = wrapVisualText("这是一个测试文本，这里有很长的句子，并且标点符号不应该出现在行首。", 8);
  assert.ok(cjk.length > 1);
  // Kinsoku pulls at most one wide character up to keep punctuation off the line start.
  assertWithinWidth(cjk, 10, "cjk");
  const forbiddenLineStart = [",", "，", "。", "！", "？", "；", "、", ")", "）", "】"];
  for (let i = 1; i < cjk.length; i++) {
    assert.ok(
      !forbiddenLineStart.includes(cjk[i][0]),
      `Kinsoku violation: line ${i} starts with ${JSON.stringify(cjk[i][0])}`
    );
  }

  const ansi = wrapVisualText("\x1b[32malpha beta gamma delta\x1b[0m", 10);
  assert.ok(ansi.length > 1);
  assertWithinWidth(ansi, 10, "ansi");
  const ansiPlain = ansi.map((line) => line.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, ""));
  assert.equal(ansiPlain.join("").replace(/\s+/g, ""), "alphabetagammadelta");
  for (const word of ["alpha", "beta", "gamma", "delta"]) {
    assert.ok(ansiPlain.some((line) => line.includes(word)), `lost word "${word}" during ANSI wrap`);
  }

  // A single URL-like token longer than the budget is hard-split per code point.
  const longToken = wrapVisualText("abcdefghijklmnopqrstuvwxyz", 4);
  assert.deepEqual(longToken, ["abcd", "efgh", "ijkl", "mnop", "qrst", "uvwx", "yz"]);
  assertWithinWidth(longToken, 4, "long-token");

  assert.deepEqual(wrapVisualText("hello", 0), ["hello"]);
  assert.deepEqual(wrapVisualText("", 10), [""]);
});

test("layout: truncateVisual clamps to maxVisualCols and closes delimiters atomically", () => {
  assert.equal(truncateVisual("short", 10), "short");
  assert.equal(truncateVisual("a\nb\tc", 20), "a b c");
  assert.equal(truncateVisual("overflow", 0), "");
  assert.equal(truncateVisual("overflow", 2), "..");

  const cjk = "落霞与孤鹜齐飞秋水共长天一色";
  for (const cols of [4, 7, 10, 15, 20]) {
    const out = truncateVisual(cjk, cols);
    assert.ok(getVisualWidth(out) <= cols, `cjk truncation overflow at ${cols}: ${out}`);
    assert.ok(out.endsWith("..."));
  }

  const colored = truncateVisual("\x1b[31mthis is a very long red sentence\x1b[0m", 20);
  assert.ok(getVisualWidth(colored) <= 20);
  assert.ok(colored.endsWith("\x1b[0m..."), `must reset ANSI before ellipsis: ${JSON.stringify(colored)}`);

  const balanced = truncateVisual(" (some instruction here that overflows) ", 18);
  assert.ok(getVisualWidth(balanced) <= 18);
  assert.ok(balanced.endsWith(")..."), `must close the parenthesis before ellipsis: ${JSON.stringify(balanced)}`);
  assert.equal((balanced.match(/\(/g) || []).length, (balanced.match(/\)/g) || []).length);

  const splicedParen = truncateVisual("ab (cdefghij", 9);
  assert.ok(splicedParen.endsWith(")..."));
  assert.equal((splicedParen.match(/\(/g) || []).length, (splicedParen.match(/\)/g) || []).length);

  const cjkBracket = truncateVisual("【重要模式说明】长文本超宽截断测试 ", 16);
  assert.ok(getVisualWidth(cjkBracket) <= 16);
  assert.ok(cjkBracket.includes("】"), `CJK bracket must be closed: ${cjkBracket}`);
  assert.ok(cjkBracket.endsWith("..."));

  // Truncated output never leaves an unclosed "(" behind.
  const probes: Array<[string, number]> = [
    ["(((abcdefghij", 6],
    ["((((((x y z long long", 8],
    ["ab(cd(ef(gh long long text", 12],
    ["call foo(bar, baz, qux) now and later", 14],
    ["混合(嵌套(括号(测试 long text here))) done", 18],
    ["{ key: value, other: thing, third: more }", 11],
  ];
  for (const [source, cols] of probes) {
    const out = truncateVisual(source, cols);
    assert.ok(getVisualWidth(out) <= cols, `overflow at ${cols}: ${out}`);
    assert.ok(!out.endsWith("("), `dangling open paren: ${JSON.stringify(out)}`);
    assert.ok(
      (out.match(/\(/g) || []).length <= (out.match(/\)/g) || []).length,
      `unclosed "(" left behind: ${JSON.stringify(out)}`
    );
  }
});

test("layout: renderCardLayout keeps normal tree/preview geometry at 30-80 cols and never collapses into a capsule", () => {
  withTerminalColumns(200, () => {
    for (const cols of [30, 40, 80]) {
      const effective = getEffectiveMaxCols(cols);
      const tree = renderCardLayout(RICH_CARD, LABELS, { maxCols: cols, maxLines: 9 });
      assert.ok(tree.length > 1, `tree at ${cols} cols must stay a multi-line tree: ${JSON.stringify(tree)}`);
      assert.ok(tree.length <= 9, `tree at ${cols} cols produced ${tree.length} lines`);
      assertWithinWidth(tree, effective, `tree@${cols}`);
      assert.ok(tree.some((line) => /[┌├└]/.test(line)), `tree at ${cols} cols must keep its rails`);
      assert.ok(
        !tree.some((line) => line.startsWith("⇄ [")),
        `tree at ${cols} cols collapsed into the retired capsule: ${JSON.stringify(tree)}`
      );

      const preview = renderCardLayout(RICH_CARD, LABELS, {
        maxCols: cols,
        maxLines: 2,
        variant: "preview",
      });
      assert.ok(preview.length > 0, `preview at ${cols} cols must render the primary branch`);
      assert.ok(preview.length <= 2, `preview at ${cols} cols produced ${preview.length} lines`);
      assertWithinWidth(preview, effective, `preview@${cols}`);
      assert.ok(
        !preview.some((line) => line.startsWith("⇄ [")),
        `preview at ${cols} cols collapsed into the retired capsule: ${JSON.stringify(preview)}`
      );
    }

    const tree80 = renderCardLayout(RICH_CARD, LABELS, { maxCols: 80, maxLines: 9 });
    assert.ok(tree80.some((line) => line.includes("[Spoken]")));
    assert.ok(tree80.some((line) => line.includes("[Written]")));
    assert.ok(tree80.some((line) => line.includes("[Vocab]")));

    assert.deepEqual(renderCardLayout(RICH_CARD, LABELS, { maxCols: 80, variant: "none" }), []);
  });
});

test("layout: renderCardLayout stays width-bounded at ultra-narrow physical widths", () => {
  withTerminalColumns(200, () => {
    for (const cols of [20, 24, 29]) {
      const tree = renderCardLayout(RICH_CARD, LABELS, { maxCols: cols, maxLines: 9 });
      assert.ok(tree.length > 0, `ultra-narrow tree at ${cols} cols must render something`);
      assert.ok(tree.length <= 9, `ultra-narrow tree at ${cols} cols produced ${tree.length} lines`);
      assertWithinWidth(tree, cols, `ultra-narrow tree@${cols}`);

      const preview = renderCardLayout(RICH_CARD, LABELS, {
        maxCols: cols,
        maxLines: 2,
        variant: "preview",
      });
      assert.ok(preview.length <= 2, `ultra-narrow preview at ${cols} cols produced ${preview.length} lines`);
      assertWithinWidth(preview, cols, `ultra-narrow preview@${cols}`);
      assert.ok(
        !preview.some((line) => line.startsWith("⇄ [")),
        `ultra-narrow preview at ${cols} cols collapsed into the retired capsule`
      );
    }
  });
});

test("layout: renderCardLayout clamps vocab atomically without splitting parenthetical glosses", () => {
  const vocab = "trigger (触发) · compression (压缩) · threshold (临界值)";
  const keepTwo = formatVocabItemsAtomic(vocab, 35);
  assert.ok(keepTwo.includes("trigger (触发)"));
  assert.ok(keepTwo.includes("compression (压缩)"));
  assert.ok(!keepTwo.includes("threshold"));
  assert.equal((keepTwo.match(/\(/g) || []).length, (keepTwo.match(/\)/g) || []).length);

  const ellipsis = formatVocabItemsAtomic(vocab, 30);
  assert.ok(ellipsis.includes("trigger (触发)"));
  assert.ok(ellipsis.endsWith("· ..."), `expected atomic overflow marker: ${ellipsis}`);
  assert.equal((ellipsis.match(/\(/g) || []).length, (ellipsis.match(/\)/g) || []).length);

  withTerminalColumns(200, () => {
    const card: LingualResult = {
      original: "",
      spoken: "This feels a bit over-engineered; stick with the standard library.",
      written: "The proposed approach introduces unnecessary complexity.",
      vocab: "over-engineered (过度工程化) · be better off (更合适) · stick with (沿用) · native (原生的)",
    };
    for (const cols of [40, 60]) {
      const lines = renderCardLayout(card, LABELS, { maxCols: cols, maxLines: 9 });
      for (const line of lines) {
        assert.equal(
          (line.match(/\(/g) || []).length,
          (line.match(/\)/g) || []).length,
          `vocab gloss was split across the clamp boundary: ${line}`
        );
      }
    }
  });
});

test("layout: renderCardLayout marks streaming state with an open rail", () => {
  withTerminalColumns(200, () => {
    const card: LingualResult = {
      original: "",
      spoken: "Check all current plugins.",
      written: "Inspect the active extension inventory.",
      vocab: "inspect (审查) · inventory (清单)",
    };
    const still = renderCardLayout(card, LABELS, { maxCols: 80 });
    const streaming = renderCardLayout(card, LABELS, { maxCols: 80, isStreaming: true });

    const vocabLine = (lines: string[]): string => lines.find((line) => line.includes("[Vocab]")) || "";
    assert.ok(vocabLine(still).startsWith("  └"), `settled card must close the rail: ${vocabLine(still)}`);
    assert.ok(vocabLine(streaming).startsWith("  ├"), `streaming card must keep the rail open: ${vocabLine(streaming)}`);
  });
});

test("layout: renderCardLayout preserves the preview page tag inside maxCols", () => {
  withTerminalColumns(200, () => {
    const card: LingualResult = {
      original: "测试超长预览模式分页标签宽度",
      spoken: "Refactor the authentication service to decouple token rotation from session lookup.",
      vocab: "decouple (解耦) · rotation (轮换)",
    };
    const lines = renderCardLayout(card, LABELS, {
      variant: "preview",
      maxCols: 45,
      pageTag: " [1/2 ⌥.]",
    });
    assert.equal(lines.length, 2);
    assert.ok(lines[0].endsWith(" [1/2 ⌥.]"), `preview must keep the page tag: ${lines[0]}`);
    assert.ok(getVisualWidth(lines[0]) <= 45);
  });
});

test("layout: extractVocabPhrases and spotlightPhrases dedupe and underline whole phrases", () => {
  const phrases = extractVocabPhrases("on board with (赞成/支持) · dive in (立刻着手) · board (委员会) · a (x)");
  assert.deepEqual(phrases, ["on board with", "dive in", "board"]);
  assert.deepEqual(extractVocabPhrases("  "), []);
  assert.deepEqual(extractVocabPhrases("AA (x) · AA (y)"), ["AA"]);

  const english = spotlightPhrases(
    "Totally on board with that - let's dive in right away.",
    phrases
  );
  assert.ok(english.includes("\x1b[4mon board with\x1b[24m"), `whole phrase must be underlined: ${english}`);
  assert.ok(english.includes("\x1b[4mdive in\x1b[24m"));
  assert.equal((english.match(/\x1b\[4m/g) || []).length, 2);
  assert.equal((english.match(/\x1b\[24m/g) || []).length, 2);

  const cjk = spotlightPhrases("不要编写生硬的死代码", ["不要编写", "死代码"]);
  assert.ok(cjk.includes("\x1b[4m不要编写\x1b[24m"));
  assert.ok(cjk.includes("\x1b[4m死代码\x1b[24m"));

  // Word-boundary guard: "API" must not underline inside "rapid".
  const bounded = spotlightPhrases("rapid growth; the API is stable.", ["API"]);
  assert.equal((bounded.match(/\x1b\[4m/g) || []).length, 1);
  assert.ok(bounded.includes("rapid growth"));
  assert.ok(bounded.includes("\x1b[4mAPI\x1b[24m"));
  const lower = spotlightPhrases("api first, then API.", ["API"]);
  assert.equal((lower.match(/\x1b\[4m/g) || []).length, 2, "matching is case-insensitive");
});

test("layout: formatTerminalAnnotation spotlights vocab phrases across branches", () => {
  const result: LingualResult = {
    original: "认同，开始吧",
    spoken: "Totally on board with that; dive in.",
    written: "Acknowledged. Let's dive in.",
    vocab: "on board with (赞成) · dive in (开始)",
  };
  const annotation = formatTerminalAnnotation(result, LABELS, 80);
  const lines = annotation.split("\n");
  assert.equal(lines.length, 4);
  assert.ok(lines[0].includes("[Original] 认同，开始吧"));
  assert.ok(lines[1].includes("[Spoken]") && lines[1].includes("\x1b[4mon board with\x1b[24m"));
  assert.ok(lines[2].includes("[Written]") && lines[2].includes("\x1b[4mdive in\x1b[24m"));
  assert.ok(lines[3].includes("[Vocab]"));
  assertWithinWidth(lines, 80, "annotation");
});

test("layout: formatModePickerLines renders index, active marker, and custom id tag within width", () => {
  const options: ModePickerOption[] = [
    { index: 0, id: "off", name: "Off", active: false },
    { index: 1, id: "companion", name: "Companion", active: true },
    { index: 2, id: "direct", name: "Direct", active: false },
    { index: 3, id: "review", name: "Review", description: "PR review comments", active: false },
  ];
  const lines = formatModePickerLines(options, "en ⇄ ja", 40);
  assert.equal(lines.length, 7);
  assert.ok(lines[1].includes("[lingual · en ⇄ ja]"));
  assert.ok(lines[3].includes("▸ [1] Companion (companion)"));
  assert.ok(lines.some((line) => line.includes("[3] Review (review)")));
  assert.equal(lines[0], lines[lines.length - 1]);
  assertWithinWidth(lines, 40, "picker");

  const narrow = formatModePickerLines(options, "en ⇄ ja", 20);
  assertWithinWidth(narrow, 20, "picker-narrow");
});
