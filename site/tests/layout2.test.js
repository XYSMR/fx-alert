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

test("listRows：展開時列卡片以外的 14 種、照常用排序；收起的 6 種就是展開的前 6 種（順序一致）", () => {
  const list = Array.from({ length: 18 }, (_, i) => ({ code: `C${i}`, popular_rank: 18 - i }));
  const open = v.listRows(list, true).map((c) => c.code);
  const closed = v.listRows(list, false).map((c) => c.code);
  assert.equal(open.length, 14);
  for (const code of v.kpiCodes(list)) assert.ok(!open.includes(code), `${code} 在卡片上，不重複列`);
  assert.deepEqual(closed, open.slice(0, 6), "展開只往下多出幾列，上面的列不動");
  assert.equal(open[0], "C13");
});

test("看其他 N 種：N 是卡片以外、收起時沒列出的幣別數", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "layout2.js"), "utf8");
  assert.ok(src.includes("`看其他 ${total - LIST_COLLAPSED} 種幣別 ▾`"));
  assert.ok(src.includes("const total = listRows(currencies(), true).length;"));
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

test("seriesForRange：7 天用每 30 分鐘的牌告（history），只留區間內的點", () => {
  const history = [
    [new Date(NOW - 8 * DAY).toISOString(), "0.2000"],
    [new Date(NOW - 5 * DAY).toISOString(), "0.2100"],
    [new Date(NOW - 2 * DAY).toISOString(), "0.2090"],
  ];
  assert.equal(v.seriesForRange("7d", { history }, NOW).length, 2);
});

test("RANGES：7 天用牌告，30 天以上用每日收盤價（決定：30 天以上看收盤價）", () => {
  assert.deepEqual(v.RANGES.map((r) => [r.key, r.source]),
    [["7d", "history"], ["30d", "daily"], ["90d", "daily"], ["1y", "daily"]]);
});

test("seriesForRange：30 天用收盤價＋現價", () => {
  const daily = [["2026-10-30", "0.2000"], ["2026-11-04", "0.2050"], ["2026-12-02", "0.2089"]];
  const pts = v.seriesForRange("30d", { daily, rate: "0.2091", rateAt: "2026-12-03T10:30:00+08:00" }, NOW);
  assert.deepEqual(pts.map((p) => p.v), [0.205, 0.2089, 0.2091]);
});

test("insertGaps：牌告相隔超過 3 小時、收盤價相隔超過 4 天就斷開；週末（3 天）不斷", () => {
  const H = 3600 * 1000;
  const hist = [{ t: 0, v: 1 }, { t: 0.5 * H, v: 2 }, { t: 4 * H, v: 3 }];
  const g = v.insertGaps(hist, v.GAP_MS.history);
  assert.deepEqual(g.map((p) => p.v), [1, 2, null, 3]);
  const day = (iso) => ({ t: Date.parse(`${iso}T16:00:00+08:00`), v: 1 });
  const weekend = [day("2026-11-06"), day("2026-11-09")]; // 週五 → 週一
  assert.equal(v.insertGaps(weekend, v.GAP_MS.daily).length, 2);
  const missing = [day("2026-11-06"), day("2026-11-12")]; // 漏了好幾個營業日
  assert.deepEqual(v.insertGaps(missing, v.GAP_MS.daily).map((p) => p.v), [1, null, 1]);
});

test("rangeChangePct：第一點到最後一點，略過斷開的空值；點不夠時 null", () => {
  assert.equal(v.rangeChangePct([{ v: 0.2 }, { v: null }, { v: 0.21 }]).toFixed(2), "5.00");
  assert.equal(v.rangeChangePct([{ v: 0.2 }]), null);
});

test("全部幣別的 30 天變動和走勢圖標題用同一份資料、同一個函式", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "layout2.js"), "utf8");
  assert.ok(src.includes('rangeChangePct(seriesForRange("30d"'), "列表從收盤價算");
  assert.ok(!src.includes("formatChange(c.change_pct)"), "不再用 data.json 的 change_pct（那是牌告算的）");
  assert.ok(src.includes("rangeChangePct(points)"), "標題也用 rangeChangePct");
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
  assert.equal(m.rateLine, "↓ 1 日圓約需 0.2091 元台幣");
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

// ---------- 登入版（新版面 PR 3a） ----------

const tripLib = require("../trips.js");
const cal = tripLib.makeCalendar(null);

test("monthDay、tripTitle：「1/17」、「釜山之旅・韓元」，沒取名只有幣別", () => {
  assert.equal(v.monthDay("2027-01-17"), "1/17");
  assert.equal(v.tripTitle({ name: "釜山之旅" }, "韓元"), "釜山之旅・韓元");
  assert.equal(v.tripTitle({ name: null }, "韓元"), "韓元");
});

const TRIP = { id: 1, currency: "KRW", departure: "2027-01-17", amount: "300000.00", name: "釜山之旅",
  created_at: "2026-11-20T10:00:00+08:00", exchanged: "150000.00" };

test("tripCardModel：設計稿 8:105 的旅程卡（出發日、已換、比例、還剩約多少台幣、下一封提醒）", () => {
  const m = v.tripCardModel(TRIP, { today: "2026-12-03", cal, currency: { name: "韓元", rate: "0.0264" }, lib: tripLib });
  assert.equal(m.title, "釜山之旅・韓元");
  assert.equal(m.sub, "1/17 出發・距離出發 45 天");
  assert.equal(m.exchanged, "150,000");
  assert.equal(m.amountLine, "/ 300,000 韓元已換");
  assert.equal(m.pct, 50);
  assert.equal(m.pctText, "50%");
  assert.equal(m.remainingLine, "還剩約 3,960 台幣（現價 0.0264）");
  const sch = tripLib.schedule("2027-01-17", cal);
  assert.equal(m.next, [
    `${v.monthDay(sch.nearOn)} 可以考慮分批換的提醒`,
    `${v.monthDay(sch.finalOn)} 最後換匯提醒`,
    `${v.monthDay(sch.lastCall)} 出發前提醒`,
  ].join("・"));
});

test("tripCardModel：已過的提醒日不列、今天的標「（今天）」；換完或出發後沒有下一封提醒", () => {
  const sch = tripLib.schedule("2027-01-17", cal);
  const today = v.tripCardModel(TRIP, { today: sch.finalOn, cal, currency: { name: "韓元", rate: "0.0264" }, lib: tripLib });
  assert.ok(today.next.startsWith(`${v.monthDay(sch.finalOn)}（今天） 最後換匯提醒`));
  assert.ok(!today.next.includes("分批"));
  const done = v.tripCardModel({ ...TRIP, exchanged: "300000.00" }, { today: "2026-12-03", cal, currency: { name: "韓元", rate: "0.0264" }, lib: tripLib });
  assert.equal(done.next, null);
  assert.equal(done.remainingLine, "已經換完");
  const gone = v.tripCardModel(TRIP, { today: "2027-01-20", cal, currency: { name: "韓元", rate: "0.0264" }, lib: tripLib });
  assert.equal(gone.sub, "1/17 出發・已出發");
  assert.equal(gone.next, null);
});

test("tripCardModel：沒有現價時改說還剩多少外幣", () => {
  const m = v.tripCardModel(TRIP, { today: "2026-12-03", cal, currency: { name: "韓元", rate: null }, lib: tripLib });
  assert.equal(m.remainingLine, "還剩 150,000 韓元");
});

test("targetOf：只算啟用中的提醒", () => {
  const rules = [{ currency: "JPY", target: "0.2050", enabled: true }, { currency: "USD", target: "30", enabled: false }];
  assert.equal(v.targetOf(rules, "JPY"), 0.205);
  assert.equal(v.targetOf(rules, "USD"), null);
  assert.equal(v.targetOf(rules, "EUR"), null);
  assert.equal(v.targetOf(undefined, "JPY"), null);
});

test("targetLine：設計稿的數字；現價已在目標以下時只說事實；沒有目標或金額時不顯示", () => {
  assert.equal(v.targetLine(10000, "0.2090", 0.205, "日圓"), "等到你的目標 0.2050：約 48,780 日圓（多約 933 日圓）");
  assert.equal(v.targetLine(10000, "0.2084", 0.21, "日圓"), "你的目標 0.2100：約 47,619 日圓（現價已在目標以下）");
  assert.equal(v.targetLine(10000, "0.2084", null, "日圓"), null);
  assert.equal(v.targetLine(null, "0.2084", 0.205, "日圓"), null);
  assert.equal(v.formatTarget(30, "33.2900"), "30.0000");
});

test("登入版的文字沒有不該用的字，旅程區塊附上「僅供參考，不保證未來匯率走勢」", () => {
  for (const text of [v.TRIP_NOTE, v.ADD_TRIP_TEXT, ...v.TRIP_STEP_LABELS,
    v.targetLine(10000, "0.2090", 0.205, "日圓"), v.targetLine(10000, "0.2084", 0.21, "日圓")]) {
    for (const w of FORBIDDEN) assert.ok(!text.includes(w), `${text} 出現「${w}」`);
  }
  assert.ok(v.TRIP_NOTE.includes("僅供參考，不保證未來匯率走勢"));
});

test("旅程的讀寫都經過 store.js，提醒日期和驗證用 trips.js 的同一份 lib；刪除不跳瀏覽器視窗", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "layout2.js"), "utf8");
  assert.ok(!/\.from\(/.test(src), "不自己送查詢");
  for (const f of ["loadTrips", "createTrip", "addExchange", "deleteExchange", "updateTrip", "deleteTrip"]) {
    assert.ok(src.includes(`FxStore.${f}(`), f);
  }
  assert.ok(!/\b(confirm|alert)\(/.test(src), "刪除在原地確認");
  assert.ok(src.includes('record("trip_created", "trip_plan")'), "A10：建立旅程成功時記錄");
});

// ---------- 我的到價提醒（新版面 PR 3b） ----------

test("distanceText：決定 8「距離目標 1.9%」，現價已在目標以下時只說事實", () => {
  assert.equal(v.distanceText("0.2090", "0.2050"), "距離目標 1.9%"); // 設計稿 8:145
  assert.equal(v.distanceText("0.0264", "0.0255"), "距離目標 3.4%");
  assert.equal(v.distanceText("33.2900", "33.2600"), "距離目標 0.09%");
  assert.equal(v.distanceText("0.2084", "0.3000"), "已在目標以下");
  assert.equal(v.distanceText(null, "0.2"), "");
  assert.ok(!v.distanceText("0.2090", "0.2050").includes("跌"), "不說「還要再跌」");
});

test("ruleStatus：Email 關閉 > 停用 > 已通知 > 已到價 > 等待中；只有已到價用橘色", () => {
  const r = { target: "0.2050", enabled: true, state: "waiting" };
  assert.deepEqual(v.ruleStatus(r, "0.2090", { email_enabled: true }), { text: "等待中", tone: "muted" });
  assert.deepEqual(v.ruleStatus(r, "0.2040", null), { text: "已到價", tone: "reached" });
  assert.equal(v.ruleStatus({ ...r, state: "triggered" }, "0.2040", null).text, "已通知");
  assert.equal(v.ruleStatus({ ...r, enabled: false }, "0.2040", null).text, "已停用");
  assert.equal(v.ruleStatus({ ...r, enabled: false }, "0.2040", { email_enabled: false }).text, "Email 已關閉");
});

test("ruleRowModel：設計稿 8:145 的一列（名稱、現在、目標、距離、狀態）", () => {
  const m = v.ruleRowModel({ currency: "JPY", target: "0.205", enabled: true, state: "waiting" },
    { name: "日圓", rate: "0.2090" }, { email_enabled: true });
  assert.deepEqual(m, { code: "JPY", name: "日圓 JPY", now: "現在 0.2090", target: "目標 0.2050",
    distance: "距離目標 1.9%", status: { text: "等待中", tone: "muted" } });
  assert.equal(v.ruleRowModel({ currency: "VND", target: "0.0014" }, { name: "越南盾", rate: null }, null).now, "現在沒有報價");
});

test("sortRulesByPopularity：和常用幣別同樣的順序", () => {
  const cur = [{ code: "USD", popular_rank: 3 }, { code: "JPY", popular_rank: 1 }, { code: "ZAR", sort_order: 1 }];
  const rules = [{ currency: "ZAR" }, { currency: "USD" }, { currency: "JPY" }];
  assert.deepEqual(v.sortRulesByPopularity(rules, cur).map((r) => r.currency), ["JPY", "USD", "ZAR"]);
});

test("到價提醒的讀寫經過 store.js、驗證用 account.js 的 lib；差太多和刪除都在原地確認；A10 和舊版一樣", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "layout2.js"), "utf8");
  for (const f of ["insertRule", "updateRule", "deleteRule"]) assert.ok(src.includes(`FxStore.${f}(`), f);
  for (const f of ["validateTarget", "validateBuffer", "farFromRateMessage", "quickTargets", "rearmText", "errorMessage"]) {
    assert.ok(src.includes(`lib.${f}(`) || src.includes(`ruleLib().${f}(`), f);
  }
  assert.ok(!/\b(confirm|alert)\(/.test(src), "不跳瀏覽器視窗");
  assert.ok(src.includes('record("quick_target_clicked", "quick_target")'));
  assert.ok(src.includes('record("alert_saved", "quick_target")'));
  // 快速選項每個表單只記第一次；quick_target 關閉時不顯示
  assert.ok(/if \(!recorded\) \{\s*recorded = true;/.test(src));
  assert.ok(src.includes('isOn("quick_target") === true'));
});

// ---------- 最近的通知、通知設定、刪除帳號（新版面 PR 3c） ----------

const acct = require("../account.js");
const alib = { formatDec: acct.formatDec, parseDec: acct.parseDec, decimalsOf: acct.decimalsOf,
  windowLabel: acct.windowLabel, notifyWindow: acct.notifyWindow };

test("noticeTime：台灣時間「12/02 10:05」", () => {
  assert.equal(v.noticeTime("2026-12-02T02:05:00Z"), "12/02 10:05");
  assert.equal(v.noticeTime("2026-11-30T15:00:00+00:00"), "11/30 23:00");
});

test("noticeItems：到價和換匯計畫合在一起、新的在前、最多 20 筆（設計稿 8:240 的文字）", () => {
  const items = v.noticeItems({
    rules: [{ sent_at: "2026-11-30T15:00:00Z", currency: "JPY", rate: 0.2101, target: 0.3 }],
    trips: [{ trip_id: 7, kind: "cheap_far", sent_on: "2026-12-02", sent_at: "2026-12-02T02:05:00Z" }],
    tripList: [{ id: 7, currency: "KRW" }],
    currencies: [{ code: "JPY", name: "日圓", rate: "0.2084" }, { code: "KRW", name: "韓元", rate: "0.0269" }],
    kindLabels: tripLib.KIND_LABELS,
    lib: alib,
  });
  assert.deepEqual(items.map((n) => `${n.when} ${n.what} ${n.detail}`), [
    "12/02 10:05 換匯計畫・韓元 近 30 天相對低的價格",
    "11/30 23:00 日圓到價 0.2101（目標 0.3）",
  ]);
  const many = Array.from({ length: 30 }, (_, i) => ({ sent_at: new Date(Date.UTC(2026, 10, 1 + i)).toISOString(),
    currency: "JPY", rate: 0.21, target: 0.2 }));
  const out = v.noticeItems({ rules: many, currencies: [], lib: alib });
  assert.equal(out.length, v.NOTICE_MAX);
  assert.equal(out[0].when.slice(0, 5), "11/30");
  assert.equal(v.NOTICE_COLLAPSED, 5);
});

test("noticeItems：旅程已刪除時寫「換匯計畫・旅程」；沒有 sent_at 時只顯示日期", () => {
  const [n] = v.noticeItems({ trips: [{ trip_id: 9, kind: "final", sent_on: "2026-12-01" }], tripList: [],
    currencies: [], kindLabels: tripLib.KIND_LABELS, lib: alib });
  assert.equal(`${n.when} ${n.what} ${n.detail}`, "12/1 換匯計畫・旅程 最後換匯提醒");
});

test("settingsSummary：設計稿 8:246 的三列；web_push 沒開時不列推播", () => {
  const p = { email_enabled: true, notify_start: "08:00:00", notify_end: "22:00:00" };
  assert.deepEqual(v.settingsSummary(p, false, alib),
    [["Email", "開啟"], ["通知時段", "08:00–22:00（台灣時間）"], ["推播", "這台裝置未開啟"]]);
  assert.deepEqual(v.settingsSummary({ ...p, email_enabled: false }, true, alib)[0], ["Email", "已關閉"]);
  assert.equal(v.settingsSummary(p, true, alib)[2][1], "這台裝置已開啟");
  assert.equal(v.settingsSummary(p, null, alib).length, 2);
});

test("通知設定和刪除帳號：寫入經過 store.js、推播沿用 FxPush.section、刪除用 account.js 的同一個流程", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "layout2.js"), "utf8");
  for (const f of ["setEmailEnabled", "setNotifyWindow"]) assert.ok(src.includes(`FxStore.${f}(`), f);
  assert.ok(src.includes("FxPush.section("));
  assert.ok(src.includes("FxAccount.deleteAccount("));
  assert.ok(src.includes("lib.isConfirmed("), "要輸入確認文字才能刪除");
  assert.ok(src.includes("關閉後不會再寄任何到價通知，也不會檢查你的提醒。確定要關閉嗎？"), "和舊版同一段確認文字");
  const acctSrc = fs.readFileSync(path.join(__dirname, "..", "account.js"), "utf8");
  assert.ok(acctSrc.includes("await runDeleteAccount(input.value)"), "舊版也改用同一個刪除流程");
});

// ---------- 小字精簡（2026-12-03 PM 回饋） ----------

test("試算的說明用 PM 指定的文字，不寫手續費（兆豐台幣買現鈔免手續費）", () => {
  assert.equal(v.DISCLAIMER, "僅供參考，實際依鈔票面額計算");
  assert.ok(!v.DISCLAIMER.includes("手續費"));
});

test("換匯計畫附規定的那句；「以兆豐公告為準」移到頁尾", () => {
  assert.equal(v.TRIP_NOTE, "僅供參考，不保證未來匯率走勢");
  const src = fs.readFileSync(path.join(__dirname, "..", "layout2.js"), "utf8");
  assert.ok(src.includes("匯率資料來源：兆豐銀行（以兆豐公告為準）"));
});

test("通知時段的說明：「時段外不寄，時段開始時再判斷一次」，新版不寫「補寄」", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "layout2.js"), "utf8");
  assert.ok(src.includes('"時段外不寄，時段開始時再判斷一次"'));
  const block = src.slice(src.indexOf("function windowEditor"), src.indexOf("function pushEditor"));
  assert.ok(!block.includes("補寄"), "時段說明不寫補寄");
});

test("不支援的幣別只在展開全部幣別後顯示", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "layout2.js"), "utf8");
  assert.ok(src.includes("unsupported.length && S.expanded"));
});

test("推播的對照表只在新版收起來；push.js（舊版也用）維持原樣", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "layout2.js"), "utf8");
  assert.ok(src.includes("collapseRelation(box)"));
  const push = fs.readFileSync(path.join(__dirname, "..", "push.js"), "utf8");
  assert.ok(push.includes('h("caption", {}, "Email 通知和推播的關係")'), "舊版的表沒有被改");
  assert.ok(!push.includes("<details") && !push.includes('h("details"'), "push.js 沒有改成收起來");
});

// ---------- 每日收盤的斷線：依銀行營業日曆（PM 2026-12-03 選 A） ----------

test("insertDailyGaps：連假（中秋＋教師節、10 月兩天假）不斷；漏了營業日才斷", () => {
  const trips = require("../trips.js");
  const cal = trips.makeCalendar({ off: ["2026-09-25", "2026-09-28", "2026-10-23", "2026-10-26", "2027-02-08", "2027-02-09", "2027-02-10", "2027-02-11", "2027-02-12"], workday: [] });
  const day = (iso, val = 1) => ({ t: Date.parse(`${iso}T16:00:00+08:00`), v: val });
  const gaps = (pts) => v.insertDailyGaps(pts, cal.isBusinessDay).filter((p) => p.v === null).length;
  assert.equal(gaps([day("2026-09-24"), day("2026-09-29")]), 0, "9/24（四）→ 9/29（二）是連假，不斷");
  assert.equal(gaps([day("2026-10-22"), day("2026-10-27")]), 0, "10/22 → 10/27 是連假，不斷");
  assert.equal(gaps([day("2026-11-06"), day("2026-11-09")]), 0, "週末不斷");
  assert.equal(gaps([day("2027-02-05"), day("2027-02-15")]), 0, "過年長假不斷");
  assert.equal(gaps([day("2026-11-10"), day("2026-11-12")]), 1, "漏了 11/11（營業日）要斷");
  assert.equal(gaps([day("2026-09-24"), day("2026-09-30")]), 1, "連假後漏了 9/29 要斷");
  // 今天還沒收盤的現價（盤中時間）也照日期判斷
  const live = { t: Date.parse("2026-12-03T10:30:00+08:00"), v: 2 };
  assert.equal(gaps([day("2026-12-02"), live]), 0);
});

test("走勢圖 30 天以上用營業日曆斷線，讀不到日曆才退回 4 天", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "layout2.js"), "utf8");
  assert.ok(src.includes("chartPoints(points, range.source)"));
  assert.ok(src.includes("insertDailyGaps(points, isBusinessDay) : insertGaps(points, GAP_MS[source])"));
});

// ---------- 新增旅程只留一個入口（PM 2026-12-03） ----------

test("新增旅程只有標題右邊的按鈕；沒有旅程時顯示空白狀態（附說明），不再有虛線卡按鈕", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "layout2.js"), "utf8");
  assert.ok(!src.includes('class: "v2-trip-add"'), "虛線卡按鈕已移除");
  assert.equal((src.match(/"＋ 新增旅程"/g) || []).length, 1, "只有一個新增入口");
  assert.ok(src.includes("tripCount > 0 ? null"), "有旅程時不顯示空白狀態");
  assert.ok(src.includes("v2-trip-empty"));
  const css = fs.readFileSync(path.join(__dirname, "..", "v2.css"), "utf8");
  assert.ok(!css.includes(".v2-trip-add"), "舊樣式已刪除");
});

// ---------- 2026-12-03 審查：五項改善 ----------

test("U05：清單標題是「其他幣別」（不含上面 4 張卡片的幣別）", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "layout2.js"), "utf8");
  assert.ok(src.includes('id: "v2-list-title" }, "其他幣別"'));
  assert.ok(!src.includes('id: "v2-list-title" }, "全部幣別"'));
});

test("D01：卡片寫 1 JPY = 0.2088 TWD，走勢圖寫單位和來源，試算寫 1 日圓約需多少台幣", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "layout2.js"), "utf8");
  assert.ok(src.includes("`1 ${c.code} =`") && src.includes('"TWD"'));
  assert.ok(src.includes("`台幣／1 ${c.name}・兆豐銀行現鈔賣出匯率`"));
  assert.equal(v.converterModel(10000, { rate: "0.0013", name: "越南盾" }).rateLine, "↓ 1 越南盾約需 0.0013 元台幣", "小數不截斷");
});

test("D02：Y 軸顯示刻度；手機最多 4 個、桌機最多 6 個；持平時沿用 yRange 的最小範圍", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "layout2.js"), "utf8");
  assert.ok(!src.includes("ticks: { display: false, maxTicksLimit: 5 }"));
  const y = { min: 0.2050, max: 0.2130, step: 0.001 };
  const count = (step) => Math.round((y.max - y.min) / step) + 1;
  assert.ok(count(v.yStep(y, 375)) <= 4);
  assert.ok(count(v.yStep(y, 700)) <= 6);
  assert.equal(v.yStep({ min: 0.2, max: 0.21, step: 0.002 }, 700), 0.002, "本來就不多：照 yRange");
  assert.equal(v.yStep({ min: 1, max: 1, step: 0 }, 700), undefined);
});

test("U01：從清單選幣別 → 捲到走勢圖（尊重減少動態效果）、焦點到標題、可回到原本那一列", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "layout2.js"), "utf8");
  assert.ok(src.includes('class: "v2-row-main", onclick: () => selectFromList(c.code)'));
  assert.ok(src.includes("prefers-reduced-motion: reduce"));
  assert.ok(src.includes('id: "v2-chart-title", tabindex: "-1"'));
  assert.ok(src.includes("if (!chartInView() && title)"), "已經看得到走勢圖就不捲動");
  assert.ok(src.includes("↩ 回到其他幣別"));
  const back = src.slice(src.indexOf("function backToList"), src.indexOf("function backToList") + 600);
  assert.ok(!back.includes("S.expanded"), "回到清單時不改展開狀態");
});

test("A01：按鈕、區間切換、試算欄位、清單連結的可點高度至少 44px（區間 40px＋外框）", () => {
  const css = fs.readFileSync(path.join(__dirname, "..", "v2.css"), "utf8");
  for (const rule of [".v2-btn { min-height: 44px", ".v2-tab { min-height: 40px", ".v2-currency-select { min-height: 44px",
    ".v2-amount { min-height: 44px"]) assert.ok(css.includes(rule), rule);
  assert.match(css, /\.v2-row-action \.v2-link,\s*\.v2-list-more \.v2-link,\s*\.v2-back \.v2-link \{[^}]*min-height: 44px/);
});

test("按鈕念出來的名稱包含畫面上的字：卡片、清單的列不用自訂 aria-label，補充說明放看不到的文字", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "layout2.js"), "utf8");
  assert.ok(!src.includes("顯示走勢和試算`"), "不再用自訂 aria-label 寫「顯示走勢和試算」");
  assert.equal((src.match(/h\("span", \{ class: "visually-hidden" \}, "。顯示走勢和試算"\)/g) || []).length, 2);
  assert.ok(!src.includes('"aria-label": "近 30 天變動讀取中"'), "漲跌幅不用自訂名稱（讀取中念「…」，和畫面一樣）");
  assert.ok(src.includes('h("span", { class: "visually-hidden" }, "近 30 天 ")'));
});

// ---------- 常用幣別卡（PM 2026-12-04） ----------

test("常用幣別卡：沒有迷你走勢線；窄畫面 2×2，不用左右滑和圓點", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "layout2.js"), "utf8");
  assert.ok(!src.includes("v2-kpi-spark") && !src.includes("sparkPoints"), "迷你走勢線已移除");
  assert.ok(!src.includes("v2-kpi-dot") && !src.includes("scrollLeft"), "圓點、左右滑已移除");
  const css = fs.readFileSync(path.join(__dirname, "..", "v2.css"), "utf8");
  assert.ok(!css.includes("scroll-snap") && !css.includes(".v2-kpi-dot") && !css.includes("spark"));
  const narrow = css.slice(css.indexOf("@media (max-width: 900px)"));
  assert.ok(narrow.slice(0, narrow.indexOf("\n}")).includes(".v2-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); }"), "900px 以下 2×2");
});

// ---------- 新版畫好之前的固定內容（LCP，2026-12-04） ----------

test("index.html 的固定頁首、介紹區：文字和 layout2.js 一樣（改文案時兩邊要一起改）", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  const main = html.slice(html.indexOf('<main class="v2" id="v2"'), html.indexOf("</main>", html.indexOf('<main class="v2" id="v2"')));
  for (const text of [v.HERO.title, v.HERO.text, v.HERO.cta, v.HERO.ctaNote, "FX Alert", "兆豐銀行現鈔匯率・出國換匯提醒"]) {
    assert.ok(main.includes(text), `index.html 少了「${text}」`);
  }
  assert.ok(main.includes('<header class="v2-header">') && main.includes('<section class="v2-hero v2-static-guest"'));
  assert.ok(!main.includes("onclick") && !main.includes("<script"), "CSP：不寫頁面裡的程式");
  const css = fs.readFileSync(path.join(__dirname, "..", "v2.css"), "utf8");
  assert.ok(css.includes('html[data-layout="v2"][data-signed-in="true"] .v2-static-guest { display: none; }'));
});

test("介紹區：有登入紀錄但還沒收到 fx:session 時先不畫；收到後才決定", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "layout2.js"), "utf8");
  assert.ok(src.includes("showHero() ? renderHero() : null"));
  assert.ok(src.includes("return !hint || S.sessionKnown;"));
  assert.ok(src.indexOf("S.sessionKnown = true;") < src.indexOf("S.me = detail && detail.loggedIn"));
});

// ---------- 設計審查 issue #88（A12，fanyuzhenfu 12/03） ----------

test("U1：走勢期間是 W3C 分頁按鈕寫法：只有選中的那顆在 Tab 順序裡，方向鍵、Home、End 切換，aria-controls 指到走勢圖", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "layout2.js"), "utf8");
  assert.ok(src.includes('tabindex: r.key === S.range ? "0" : "-1"'));
  assert.ok(src.includes("{ ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: keys.length - 1 }"));
  assert.ok(src.includes('"aria-controls": "v2-chart-box"') && src.includes('class: "v2-chart-box", id: "v2-chart-box"'));
  assert.ok(src.includes("(next + keys.length) % keys.length"), "頭尾循環");
});

test("U2：快速選項的可點高度至少 44px", () => {
  const css = fs.readFileSync(path.join(__dirname, "..", "v2.css"), "utf8");
  assert.ok(css.includes(".v2-quick-btn { min-height: 44px;"));
});
