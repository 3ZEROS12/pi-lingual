/**
 * The preview page: one self-contained HTML document with plain CSS and JS.
 * `__LINGUAL_PREVIEW_DATA__` is replaced with the serialized snapshot at write
 * time, so the file opens straight from disk with no server and no network.
 */
export const PREVIEW_TEMPLATE = String.raw`<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>lingual archive</title>
    <style>
      :root {
        --bg: #faf9f7;
        --panel: #ffffff;
        --soft: #f3f0e9;
        --line: #e4e0d8;
        --line-soft: #ebe6dc;
        --text: #1c1b19;
        --text-2: #625c50;
        --muted: #8a8377;
        --code-bg: #efece5;
        --code-line: #e2ddd3;
        --code-text: #5a4a35;
        --accent: #8a5a1e;
        --mark: #f5dcae;
        --spoken: #c58a3a;
        --written: #4a7b6f;
        --radius: 10px;
      }
      @media (prefers-color-scheme: dark) {
        :root {
          --bg: #14161a;
          --panel: #1b1f25;
          --soft: #20252d;
          --line: #2a2f37;
          --line-soft: #262c34;
          --text: #eceef2;
          --text-2: #b7bbc4;
          --muted: #8a909d;
          --code-bg: #232933;
          --code-line: #303845;
          --code-text: #e2c08d;
          --accent: #e0b26a;
          --mark: #5c4626;
          --spoken: #d79a4a;
          --written: #6fb3a4;
        }
      }
      * { box-sizing: border-box; }
      [hidden] { display: none !important; }
      html, body {
        margin: 0;
        background: var(--bg);
        color: var(--text);
        font: 15px/1.7 -apple-system, "SF Pro Text", "PingFang SC", "Hiragino Sans GB", system-ui, sans-serif;
      }
      body { padding-bottom: 56px; }
      .top {
        position: sticky;
        top: 0;
        z-index: 10;
        background: color-mix(in srgb, var(--bg) 92%, transparent);
        backdrop-filter: blur(12px);
        border-bottom: 1px solid var(--line);
      }
      .top-inner {
        max-width: 980px;
        margin: 0 auto;
        padding: 12px 20px 10px;
      }
      .brand-row {
        display: flex;
        align-items: center;
        gap: 10px;
        flex-wrap: wrap;
        margin-bottom: 10px;
      }
      .dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: var(--spoken);
        box-shadow: 0 0 0 3px color-mix(in srgb, var(--spoken) 20%, transparent);
      }
      h1 {
        margin: 0;
        font-size: 15px;
        font-weight: 650;
        letter-spacing: 0.01em;
      }
      .generated {
        color: var(--muted);
        font-size: 12px;
        font-variant-numeric: tabular-nums;
      }
      .controls {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
      }
      .seg {
        display: flex;
        background: var(--soft);
        border: 1px solid var(--line);
        border-radius: 8px;
        padding: 2px;
      }
      .seg button {
        border: 0;
        background: transparent;
        color: var(--muted);
        padding: 4px 10px;
        border-radius: 6px;
        font: inherit;
        font-size: 12.5px;
        cursor: pointer;
      }
      .seg button[aria-selected="true"] {
        background: var(--panel);
        color: var(--text);
        box-shadow: 0 1px 2px rgb(0 0 0 / 0.12);
      }
      input[type="search"] {
        flex: 1 1 180px;
        min-width: 140px;
        background: var(--soft);
        border: 1px solid var(--line);
        color: var(--text);
        border-radius: 8px;
        padding: 6px 10px;
        font: inherit;
        font-size: 13px;
        outline: none;
      }
      input[type="search"]:focus {
        border-color: color-mix(in srgb, var(--spoken) 60%, var(--line));
      }
      .ghost {
        background: transparent;
        border: 1px solid var(--line);
        color: var(--text-2);
        border-radius: 8px;
        padding: 5px 10px;
        font: inherit;
        font-size: 12.5px;
        cursor: pointer;
      }
      .ghost:hover { border-color: var(--muted); }
      main {
        max-width: 980px;
        margin: 0 auto;
        padding: 14px 20px 20px;
      }
      .stats {
        color: var(--muted);
        font-size: 12.5px;
        margin: 0 0 12px;
        font-variant-numeric: tabular-nums;
      }
      .day-head {
        color: var(--muted);
        font-size: 11.5px;
        letter-spacing: 0.05em;
        margin: 20px 0 8px;
        padding-left: 2px;
        font-variant-numeric: tabular-nums;
      }
      .day-head:first-child { margin-top: 4px; }
      .entry {
        background: var(--panel);
        border: 1px solid var(--line);
        border-radius: var(--radius);
        margin-bottom: 8px;
        overflow: hidden;
      }
      .entry-toggle {
        width: 100%;
        text-align: left;
        background: transparent;
        border: 0;
        color: inherit;
        font: inherit;
        padding: 12px 15px 11px;
        cursor: pointer;
        display: block;
      }
      .entry-toggle:hover { background: color-mix(in srgb, var(--soft) 55%, transparent); }
      .entry-toggle:focus-visible {
        outline: 2px solid color-mix(in srgb, var(--spoken) 65%, transparent);
        outline-offset: -2px;
      }
      .entry-head {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
        margin-bottom: 5px;
        color: var(--muted);
        font-size: 11.5px;
        font-variant-numeric: tabular-nums;
      }
      .kind {
        border: 1px solid var(--line);
        border-radius: 4px;
        padding: 0 5px;
        font-size: 10.5px;
        letter-spacing: 0.03em;
        color: var(--muted);
      }
      .kind.prompt { color: var(--written); border-color: color-mix(in srgb, var(--written) 35%, var(--line)); }
      .meta-mode { color: var(--muted); }
      .cwd {
        margin-left: auto;
        max-width: 42%;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        color: var(--muted);
      }
      .chev {
        color: var(--muted);
        font-size: 11px;
        transition: transform 120ms ease;
      }
      .entry.expanded .chev { transform: rotate(180deg); }
      .entry-original, .entry-trans {
        overflow-wrap: anywhere;
        white-space: pre-wrap;
      }
      .entry-original {
        font-size: 14.5px;
        line-height: 1.65;
        color: var(--text);
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
      }
      .entry-trans {
        font-size: 13.5px;
        line-height: 1.6;
        color: var(--text-2);
        margin-top: 3px;
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
      }
      .entry.expanded .entry-original,
      .entry.expanded .entry-trans { display: none; }
      .entry-detail {
        border-top: 1px solid var(--line-soft);
        padding: 14px 15px 15px;
      }
      .prose {
        font-size: 15px;
        line-height: 1.8;
        color: var(--text);
        white-space: pre-wrap;
        overflow-wrap: anywhere;
      }
      code {
        font-family: ui-monospace, "SF Mono", Menlo, monospace;
        font-size: 0.88em;
        background: var(--code-bg);
        border: 1px solid var(--code-line);
        border-radius: 4px;
        padding: 0 4px;
        color: var(--code-text);
      }
      strong { font-weight: 650; }
      mark {
        background: var(--mark);
        color: inherit;
        border-radius: 3px;
        padding: 0 2px;
      }
      .block { margin-bottom: 14px; }
      .block:last-child { margin-bottom: 0; }
      .label {
        color: var(--muted);
        font-size: 11px;
        letter-spacing: 0.06em;
        text-transform: uppercase;
        margin-bottom: 4px;
      }
      .reg {
        border-left: 2px solid var(--line);
        padding-left: 12px;
        margin-bottom: 12px;
      }
      .reg:last-child { margin-bottom: 0; }
      .reg.spoken { border-color: var(--spoken); }
      .reg.written { border-color: var(--written); }
      .reg-tag {
        color: var(--muted);
        font-size: 11px;
        margin-bottom: 2px;
      }
      .reg-en { font-size: 15px; line-height: 1.7; color: var(--text); overflow-wrap: anywhere; white-space: pre-wrap; }
      .reg-meaning { color: var(--muted); font-size: 12.5px; line-height: 1.6; margin-top: 2px; overflow-wrap: anywhere; white-space: pre-wrap; }
      .vocab {
        display: flex;
        flex-wrap: wrap;
        gap: 6px 8px;
        padding-top: 12px;
        border-top: 1px solid var(--line-soft);
      }
      .vocab-item {
        font-size: 12px;
        background: var(--soft);
        border-radius: 5px;
        padding: 2px 7px;
        color: var(--text-2);
      }
      .vocab-item b { color: var(--text); font-weight: 600; }
      .empty {
        max-width: 980px;
        margin: 56px auto;
        padding: 24px;
        text-align: center;
        color: var(--muted);
      }
      .foot {
        max-width: 980px;
        margin: 0 auto;
        padding: 16px 20px 28px;
        color: var(--muted);
        font-size: 12px;
        border-top: 1px solid var(--line);
      }
      @media (max-width: 640px) {
        .top-inner, main, .foot { padding-left: 12px; padding-right: 12px; }
        .cwd { display: none; }
      }
    </style>
  </head>
  <body>
    <header class="top">
      <div class="top-inner">
        <div class="brand-row">
          <span class="dot"></span>
          <h1>lingual archive</h1>
          <span class="generated" id="generated"></span>
        </div>
        <div class="controls">
          <div class="seg" id="ranges" role="tablist" aria-label="时间范围">
            <button type="button" data-range="all" aria-selected="true">全部</button>
            <button type="button" data-range="7d" aria-selected="false">近 7 天</button>
            <button type="button" data-range="today" aria-selected="false">今天</button>
          </div>
          <input id="search" type="search" placeholder="搜索原文、译文或词汇" autocomplete="off" spellcheck="false" />
          <button type="button" class="ghost" id="toggle-all">全部展开</button>
        </div>
      </div>
    </header>

    <main>
      <p class="stats" id="stats"></p>
      <div id="list"></div>
      <div class="empty" id="empty" hidden>还没有记录。成功翻译之后，记录会自动出现在这里。</div>
    </main>

    <footer class="foot">纯本地静态快照，不联网、不需要服务。数据来自 history JSONL。</footer>

    <script id="lingual-data" type="application/json">__LINGUAL_PREVIEW_DATA__</script>
    <script>
      (function () {
        var snapshot = { records: [] };
        try {
          var dataNode = document.getElementById("lingual-data");
          snapshot = JSON.parse(dataNode.textContent || "{}");
        } catch (err) {
          snapshot = { records: [] };
        }
        var allRecords = Array.isArray(snapshot.records) ? snapshot.records.slice() : [];
        allRecords.sort(function (a, b) {
          return (Date.parse(b.ts) || 0) - (Date.parse(a.ts) || 0);
        });
        allRecords.forEach(function (record, index) {
          record.__key = String(index) + ":" + String(record.ts || "");
        });

        var state = { range: "all", query: "", expanded: {} };
        var els = {
          list: document.getElementById("list"),
          stats: document.getElementById("stats"),
          search: document.getElementById("search"),
          ranges: document.getElementById("ranges"),
          toggleAll: document.getElementById("toggle-all"),
          empty: document.getElementById("empty"),
          generated: document.getElementById("generated")
        };
        var BT = String.fromCharCode(96);
        var WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

        function pad(n) { return String(n).padStart(2, "0"); }
        function when(ts) {
          var at = new Date(ts);
          if (isNaN(at.getTime())) return "";
          var now = new Date();
          var hm = pad(at.getHours()) + ":" + pad(at.getMinutes());
          if (at.toDateString() === now.toDateString()) return hm;
          var md = pad(at.getMonth() + 1) + "-" + pad(at.getDate());
          if (at.getFullYear() === now.getFullYear()) return md + " " + hm;
          return at.getFullYear() + "-" + md + " " + hm;
        }
        function dayKey(ts) {
          var at = new Date(ts);
          if (isNaN(at.getTime())) return "";
          return at.getFullYear() + "-" + pad(at.getMonth() + 1) + "-" + pad(at.getDate());
        }
        function dayLabel(key) {
          var at = new Date(key + "T00:00:00");
          if (isNaN(at.getTime())) return key;
          return key + " · " + WEEKDAYS[at.getDay()];
        }
        function cwdName(cwd) {
          var s = String(cwd || "");
          if (!s) return "";
          var parts = s.split(/[\\/]+/).filter(Boolean);
          return parts.length ? parts[parts.length - 1] : s;
        }
        function make(tag, className, text) {
          var node = document.createElement(tag);
          if (className) node.className = className;
          if (text !== undefined && text !== null) node.textContent = text;
          return node;
        }
        function appendHighlighted(parent, text, word) {
          var s = String(text || "");
          var needle = String(word || "").trim().toLowerCase();
          if (!needle) {
            parent.appendChild(document.createTextNode(s));
            return;
          }
          var lower = s.toLowerCase();
          var cursor = 0;
          var at = lower.indexOf(needle);
          if (at < 0) {
            parent.appendChild(document.createTextNode(s));
            return;
          }
          while (at >= 0) {
            if (at > cursor) parent.appendChild(document.createTextNode(s.slice(cursor, at)));
            var mark = document.createElement("mark");
            mark.textContent = s.slice(at, at + needle.length);
            parent.appendChild(mark);
            cursor = at + needle.length;
            at = lower.indexOf(needle, cursor);
          }
          if (cursor < s.length) parent.appendChild(document.createTextNode(s.slice(cursor)));
        }
        function appendInline(parent, text, highlightWord) {
          var s = String(text === undefined || text === null ? "" : text);
          var i = 0;
          while (i < s.length) {
            if (s.charAt(i) === BT) {
              var endCode = s.indexOf(BT, i + 1);
              var nlCode = s.indexOf("\n", i + 1);
              if (endCode > i + 1 && (nlCode === -1 || endCode < nlCode)) {
                var code = document.createElement("code");
                code.textContent = s.slice(i + 1, endCode);
                parent.appendChild(code);
                i = endCode + 1;
                continue;
              }
            }
            if (s.slice(i, i + 2) === "**") {
              var endBold = s.indexOf("**", i + 2);
              var nlBold = s.indexOf("\n", i + 2);
              if (endBold > i + 2 && (nlBold === -1 || endBold < nlBold)) {
                var strong = document.createElement("strong");
                appendInline(strong, s.slice(i + 2, endBold), highlightWord);
                parent.appendChild(strong);
                i = endBold + 2;
                continue;
              }
            }
            var next = s.length;
            var nextCode = s.indexOf(BT, i + 1);
            if (nextCode !== -1 && nextCode < next) next = nextCode;
            var nextBold = s.indexOf("**", i + 2);
            if (nextBold !== -1 && nextBold < next) next = nextBold;
            appendHighlighted(parent, s.slice(i, next), highlightWord);
            i = next;
          }
        }
        function appendBlock(parent, className, text, highlightWord) {
          var node = make("div", className);
          appendInline(node, text, highlightWord);
          parent.appendChild(node);
          return node;
        }
        function registerBlock(label, english, meaning, kind) {
          var block = make("div", "reg " + kind);
          block.appendChild(make("div", "reg-tag", label));
          appendBlock(block, "reg-en", english);
          if (meaning) appendBlock(block, "reg-meaning", meaning);
          return block;
        }
        function appendVocab(parent, vocab) {
          var raw = String(vocab || "").trim();
          if (!raw) return;
          parent.appendChild(make("div", "label", "词汇"));
          var wrap = make("div", "vocab");
          raw.split(/\s*·\s*/).forEach(function (part) {
            var item = String(part || "").trim();
            if (!item) return;
            var chip = make("span", "vocab-item");
            var match = item.match(/^(.*?)\s*\(([^()]*)\)\s*$/);
            if (match) {
              chip.appendChild(make("b", null, match[1].trim()));
              chip.appendChild(document.createTextNode(" " + match[2].trim()));
            } else {
              chip.textContent = item;
            }
            wrap.appendChild(chip);
          });
          parent.appendChild(wrap);
        }
        function primaryTranslation(record) {
          return record.transformed || record.written || record.spoken || "";
        }
        function recordText(record) {
          var slotTexts = Array.isArray(record.slots)
            ? record.slots.map(function (slot) { return (slot.label || "") + "\n" + (slot.content || ""); })
            : [];
          return [
            record.original,
            record.transformed,
            record.spoken,
            record.spokenMeaning,
            record.written,
            record.writtenMeaning,
            record.vocab,
            slotTexts.join("\n"),
            record.mode,
            record.modeName,
            record.cwd
          ].join("\n");
        }
        function rangeStart(range) {
          var start = new Date();
          start.setHours(0, 0, 0, 0);
          if (range === "7d") start.setDate(start.getDate() - 6);
          return start;
        }
        function filteredRecords() {
          var since = state.range === "all" ? 0 : rangeStart(state.range).getTime();
          var query = state.query.trim().toLowerCase();
          return allRecords.filter(function (record) {
            if (since && (Date.parse(record.ts) || 0) < since) return false;
            if (query && recordText(record).toLowerCase().indexOf(query) === -1) return false;
            return true;
          });
        }

        function buildDetail(record) {
          var detail = make("div", "entry-detail");
          var originalBlock = make("div", "block");
          originalBlock.appendChild(make("div", "label", "原文"));
          appendBlock(originalBlock, "prose", record.original || "");
          detail.appendChild(originalBlock);

          var regs = make("div", "block");
          var spoken = String(record.spoken || "");
          var written = String(record.written || "");
          var transformed = String(record.transformed || "");
          var slots = Array.isArray(record.slots) ? record.slots : [];
          var shown = false;
          if (spoken) {
            regs.appendChild(registerBlock("口语版", spoken, record.spokenMeaning, "spoken"));
            shown = true;
          }
          if (written) {
            regs.appendChild(registerBlock("书面版", written, record.writtenMeaning, "written"));
            shown = true;
          }
          if (slots.length > 0) {
            slots.forEach(function (slot) {
              if (!slot || !String(slot.content || "").trim()) return;
              regs.appendChild(registerBlock(String(slot.label || slot.id || "译文"), slot.content, "", "written"));
              shown = true;
            });
          }
          if (!shown && transformed) {
            regs.appendChild(registerBlock("译文", transformed, record.writtenMeaning, "written"));
            shown = true;
          }
          if (shown) detail.appendChild(regs);
          appendVocab(detail, record.vocab);
          return detail;
        }

        function buildEntry(record) {
          var entry = make("article", "entry");
          entry.dataset.key = record.__key;
          var expanded = !!state.expanded[record.__key];
          if (expanded) entry.classList.add("expanded");

          var toggle = make("div", "entry-toggle");
          toggle.setAttribute("role", "button");
          toggle.setAttribute("tabindex", "0");
          toggle.setAttribute("aria-expanded", expanded ? "true" : "false");

          var head = make("div", "entry-head");
          head.appendChild(make("span", "kind prompt", "翻译"));
          head.appendChild(make("span", "time", when(record.ts)));
          var modeLabel = record.modeName || record.mode;
          if (modeLabel) head.appendChild(make("span", "meta-mode", modeLabel));
          if (record.sourceLang && record.targetLang) {
            head.appendChild(make("span", "meta-mode", record.sourceLang + " → " + record.targetLang));
          }
          var cwd = cwdName(record.cwd);
          if (cwd) {
            var cwdEl = make("span", "cwd", cwd);
            cwdEl.title = record.cwd || cwd;
            head.appendChild(cwdEl);
          }
          head.appendChild(make("span", "chev", "▾"));
          toggle.appendChild(head);

          appendBlock(toggle, "entry-original", record.original || "");
          var primary = primaryTranslation(record);
          if (primary) appendBlock(toggle, "entry-trans", primary);
          entry.appendChild(toggle);

          var detail = buildDetail(record);
          if (!expanded) detail.hidden = true;
          entry.appendChild(detail);

          function flip() {
            if (state.expanded[record.__key]) delete state.expanded[record.__key];
            else state.expanded[record.__key] = true;
            render();
          }
          toggle.addEventListener("click", flip);
          toggle.addEventListener("keydown", function (event) {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              flip();
            }
          });
          return entry;
        }

        function render() {
          var records = filteredRecords();
          var stats = records.length + " 条翻译";
          if (records.length !== allRecords.length) stats += "（共 " + allRecords.length + " 条）";
          els.stats.textContent = stats;

          els.list.textContent = "";
          els.empty.hidden = records.length > 0;
          if (records.length === 0) return;

          var currentDay = "";
          records.forEach(function (record) {
            var key = dayKey(record.ts);
            if (key && key !== currentDay) {
              currentDay = key;
              els.list.appendChild(make("div", "day-head", dayLabel(key)));
            }
            els.list.appendChild(buildEntry(record));
          });

          var allExpanded = records.every(function (record) { return !!state.expanded[record.__key]; });
          els.toggleAll.textContent = allExpanded ? "全部折叠" : "全部展开";
        }

        function setSeg(container, attr, value) {
          var buttons = container.querySelectorAll("button");
          for (var i = 0; i < buttons.length; i += 1) {
            var button = buttons[i];
            button.setAttribute("aria-selected", button.getAttribute(attr) === value ? "true" : "false");
          }
        }
        els.ranges.addEventListener("click", function (event) {
          var target = event.target.closest ? event.target.closest("button") : null;
          if (!target) return;
          state.range = target.getAttribute("data-range") || "all";
          setSeg(els.ranges, "data-range", state.range);
          render();
        });
        els.search.addEventListener("input", function () {
          state.query = els.search.value || "";
          render();
        });
        els.toggleAll.addEventListener("click", function () {
          var records = filteredRecords();
          var allExpanded = records.length > 0 && records.every(function (record) {
            return !!state.expanded[record.__key];
          });
          if (allExpanded) {
            records.forEach(function (record) { delete state.expanded[record.__key]; });
          } else {
            records.forEach(function (record) { state.expanded[record.__key] = true; });
          }
          render();
        });

        if (snapshot.generatedAt) {
          var generatedAt = new Date(snapshot.generatedAt);
          if (!isNaN(generatedAt.getTime())) {
            els.generated.textContent = "快照 " + generatedAt.getFullYear() + "-" +
              pad(generatedAt.getMonth() + 1) + "-" + pad(generatedAt.getDate()) + " " +
              pad(generatedAt.getHours()) + ":" + pad(generatedAt.getMinutes());
          }
        }
        render();
      })();
    </script>
  </body>
</html>
`;
