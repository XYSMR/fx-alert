// node --test site/tests/*.test.js
// 新版面・訪客版（layout2.js）的純函式
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const v = require("../layout2.js");

const DAY = 24 * 3600 * 1000;
const NOW = Date.parse("2026-12-03T10:30:00+08:00");

// ---------- daily/ 解碼 ----------

test("decodeDaily：和 Python compact_daily 對得上（dd 是相差天數、v 是匯率×10000）", () => {
  const obj = { code: "JPY", start: "2025-11-16", dd: [1, 1, 3], v: [2051, 2050, 2049] };
  assert.deepEqual(v.decodeDaily(obj), [
    ["2025-11-17", "0.2051"],
    ["2025-11-18", "0.2050"],
    ["2025-11-21", "0.2049"],
  ]);
});

test("decodeDaily：格式不對時回傳空陣列，不丟錯", () => {
  assert.deepEqual(v.decodeDaily(null), []);
  assert.deepEqual(v.decodeDaily({ start: "2025-11-16" }), []);
});

// ---------- 常用排序 ----------

test("byPopularity：popular_rank 小的在前，沒有排名的照牌告順序排在後面", () => {
  const list = [
    { code: "ZAR", sort_order: 1 },
    { code: "USD", popular_rank: 3, sort_order: 0 },
    { code: "JPY", popular_rank: 1, sort_order: 5 },
    { code: "SEK", sort_order: 0 },
  ];
  assert.deepEqual(v.byPopularity(list).map((c) => c.code), ["JPY", "USD", "SEK", "ZAR"]);
  assert.equal(list[0].code, "ZAR", "不改原本的陣列");
});

test("listRows：收起時跳過常用幣別卡的 4 種，從第 5 個常用幣別開始列 6 種", () => {
  const codes = ["JPY", "KRW", "USD", "EUR", "CNY", "HKD", "THB", "SGD", "GBP", "AUD", "CAD", "CHF",
    "NZD", "MYR", "IDR", "PHP", "MOP", "VND"];
  const list = codes.map((code, i) => ({ code, popular_rank: i + 1 })).reverse();
  assert.deepEqual(v.kpiCodes(list), ["JPY", "KRW", "USD", "EUR"]);
  assert.deepEqual(v.listRows(list, false).map((c) => c.code), ["CNY", "HKD", "THB", "SGD", "GBP", "AUD"]);
});

test("listRows：展開時 18 種全列、照常用排序，包含卡片上的幣別", () => {
  const list = Array.from({ length: 18 }, (_, i) => ({ code: `C${i}`, popular_rank: 18 - i }));
  const rows = v.listRows(list, true).map((c) => c.code);
  assert.equal(rows.length, 18);
  assert.deepEqual(rows.slice(0, 4), v.kpiCodes(list));
  assert.equal(rows[0], "C17");
});

test("選中不只靠顏色：卡片 aria-pressed、列的按鈕 aria-current，鍵盤焦點有深色外框", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "layout2.js"), "utf8");
  assert.ok(src.includes('"aria-pressed"'));
  assert.ok(src.includes('"aria-current"'));
  const css = fs.readFileSync(path.join(__dirname, "..", "v2.css"), "utf8");
  assert.match(css, /\.v2-kpi:focus-visible[^{]*\{\s*outline: 3px solid var\(--text\)/);
  assert.match(css, /\.v2-row-main:focus-visible \{ outline: 3px solid var\(--text\)/);
  assert.match(css, /\.v2-row\.is-current \{[^}]*box-shadow: inset 4px 0 0/);
});

test("initialCode：網址 #代碼 → 上次選的 → 最常用的", () => {
  const list = [{ code: "USD", popular_rank: 2 }, { code: "JPY", popular_rank: 1 }];
  assert.equal(v.initialCode(list, "#usd", "JPY"), "USD");
  assert.equal(v.initialCode(list, "", "USD"), "USD");
  assert.equal(v.initialCode(list, "#XXX", "YYY"), "JPY");
  assert.equal(v.initialCode([], "", null), null);
});

// ---------- 常用幣別卡：較前一營業日（決定 9） ----------

test("dayChangeText：▲▼ 只表示方向，寫「較前一營業日」，不寫「今天」", () => {
  assert.equal(v.dayChangeText(0.13), "▲ 0.1% 較前一營業日");
  assert.equal(v.dayChangeText(-2.98), "▼ 3.0% 較前一營業日");
  assert.equal(v.dayChangeText(0.05), "▲ 0.05% 較前一營業日");
  assert.equal(v.dayChangeText(0), "— 持平・較前一營業日");
  assert.equal(v.dayChangeText(null), "— 較前一營業日");
  for (const p of [1.2, -1.2, 0, null]) assert.ok(!v.dayChangeText(p).includes("今天"));
});

test("sparkPoints：寬 80、高 28，最高點在上、最低點在下；資料不足時空字串", () => {
  const pts = v.sparkPoints(["1", "3", "2"]).split(" ").map((p) => p.split(",").map(Number));
  assert.equal(pts.length, 3);
  assert.deepEqual(pts[0], [0, 26]);
  assert.deepEqual(pts[1], [40, 2]);
  assert.equal(pts[2][0], 80);
  assert.equal(v.sparkPoints(["1"]), "");
  assert.equal(v.sparkPoints(["2", "2"]), "0.0,14.0 80.0,14.0", "沒有變動時畫在中間");
});

// ---------- 走勢圖 ----------

test("seriesForRange：7 天、30 天用 history，只留區間內的點", () => {
  const history = [
    [new Date(NOW - 40 * DAY).toISOString(), "0.2000"],
    [new Date(NOW - 20 * DAY).toISOString(), "0.2100"],
    [new Date(NOW - 2 * DAY).toISOString(), "0.2090"],
  ];
  assert.equal(v.seriesForRange("30d", { history }, NOW).length, 2);
  assert.equal(v.seriesForRange("7d", { history }, NOW).length, 1);
});

test("seriesForRange：90 天、1 年用每日收盤價，今天還沒收盤時補上現價", () => {
  const daily = [["2025-12-02", "0.1990"], ["2026-09-01", "0.2050"], ["2026-12-02", "0.2089"]];
  const now = { daily, rate: "0.2091", rateAt: "2026-12-03T10:30:00+08:00" };
  const y = v.seriesForRange("1y", now, NOW);
  assert.deepEqual(y.map((p) => p.v), [0.205, 0.2089, 0.2091], "一年前那天不算");
  assert.deepEqual(v.seriesForRange("90d", now, NOW).map((p) => p.v), [0.2089, 0.2091]);
  // 現價是昨天收盤（已經在 daily 裡）時不重複
  const dup = v.seriesForRange("90d", { daily, rate: "0.2089", rateAt: "2026-12-02T16:05:00+08:00" }, NOW);
  assert.equal(dup.length, 1);
});

test("rangeSummary：「近 30 天 −1.4%・最高・最低」；點不夠時說資料不足", () => {
  const pts = [{ t: 1, v: 0.2124 }, { t: 2, v: 0.2082 }, { t: 3, v: 0.2094 }];
  assert.equal(v.rangeSummary(pts, "30d"), "近 30 天 −1.4%・最高 0.2124・最低 0.2082");
  assert.equal(v.rangeSummary([pts[0]], "1y"), "近 1 年資料不足");
});

test("RANGES：四個期間，預設 30 天", () => {
  assert.deepEqual(v.RANGES.map((r) => r.tab), ["7 天", "30 天", "90 天", "1 年"]);
});

// ---------- 頁首、試算 ----------

test("statusView：拿掉符號和括號裡的「多久以前」", () => {
  assert.deepEqual(v.statusView({ tone: "ok", text: "✓ 資料正常・12/03 10:34 更新（剛剛）" }),
    { tone: "ok", text: "資料正常・12/03 10:34 更新" });
  assert.deepEqual(v.statusView({ tone: "bad", text: "✕ 檢查失敗（3 小時前）" }),
    { tone: "error", text: "檢查失敗" });
  assert.equal(v.statusView(null).tone, "idle");
});

test("converterModel：台幣 ÷ 匯率，千分位；沒有資料時給說明", () => {
  const m = v.converterModel(10000, { rate: "0.2091", name: "日圓" });
  assert.equal(m.amount, "47,824");
  assert.equal(m.rateLine, "↓ 匯率 0.2091");
  assert.ok(v.converterModel(10000, null).error);
  assert.ok(v.converterModel(null, { rate: "0.2091", name: "日圓" }).error);
});

// ---------- 用語（決定 8）、免責說明 ----------

const FORBIDDEN = ["建議", "應該", "最佳", "推薦", "划算", "賺", "虧", "會漲", "會跌", "預測", "預估",
  "投資", "時機", "趁", "必", "保證會", "穩", "撿便宜", "抄底", "該換"];

test("layout2.js 沒有像投資建議的用語，並附上「僅供參考」", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "layout2.js"), "utf8");
  for (const w of FORBIDDEN) assert.ok(!src.includes(w), `出現「${w}」`);
  assert.ok(v.DISCLAIMER.includes("僅供參考"));
  assert.ok(v.HERO.text.includes("出發前的提醒日"));
});

test("layout2.js 不用 innerHTML，也不寫死顏色（顏色從 CSS 變數讀）", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "layout2.js"), "utf8");
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML/.test(src));
  assert.ok(!/#[0-9a-fA-F]{3,6}\b/.test(src.replace(/location\.hash|#v2|#\S+代碼|#JPY|#usd/g, "")));
});

test("首頁：新版容器在、layout2.js 在 app.js 之前（才收得到 fx:data）", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  assert.ok(html.includes('<main class="v2" id="v2"'));
  assert.ok(html.indexOf('src="layout2.js"') < html.indexOf('src="app.js"'));
  assert.ok(html.indexOf('src="layout.js"') < html.indexOf('src="layout2.js"'));
});
