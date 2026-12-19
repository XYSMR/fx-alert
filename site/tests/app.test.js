// 前端純函式的單元測試。執行：node --test site/tests/app.test.js
// 只用 Node 內建的 node:test，不需要 npm install。
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const app = require("../app.js");
const fs = require("node:fs");
const path = require("node:path");

const HOURS = { weekdays_only: true, start: "09:00", end: "16:30", first_check: "09:05" };
const tw = (s) => new Date(`${s}+08:00`); // 台灣時間 → Date，跟電腦時區無關
const card = (over) => ({
  code: "JPY", name: "日圓", rate: "0.2119", rate_at: "2026-11-09T16:10:12+08:00",
  target: "0.205", rearm_above: "0.206", distance_pct: 3.256,
  status: "waiting", status_since: "2026-11-09T15:46:16+08:00", ...over,
});

// ---------- 網址參數 ----------

test("dataUrl 只接受站內 .json 檔名", () => {
  assert.equal(app.dataUrl(""), "data.json");
  assert.equal(app.dataUrl("?data=samples/rebound.json"), "samples/rebound.json");
  assert.equal(app.dataUrl("?data=https://evil.example/x.json"), "data.json");
  assert.equal(app.dataUrl("?data=../secret.json"), "data.json");
});

test("previewPublic：?public=1 才模擬沒登入的公開頁面", () => {
  assert.equal(app.previewPublic("?data=samples/new.json&public=1"), true);
  assert.equal(app.previewPublic("?public=0"), false);
  assert.equal(app.previewPublic(""), false);
});

test("previewNow：?now= 指定台灣時間，格式不對就忽略", () => {
  assert.equal(app.previewNow("?now=2026-11-14T12:00").toISOString(), "2026-11-14T04:00:00.000Z");
  assert.equal(app.previewNow("?now=tomorrow"), null);
  assert.equal(app.previewNow(""), null);
});

// ---------- 時間 ----------

test("formatTime / formatDate 一律台灣時間", () => {
  assert.equal(app.formatTime("2026-11-09T16:10:12+08:00"), "11/09 16:10");
  assert.equal(app.formatTime("2026-11-09T01:07:00Z"), "11/09 09:07");
  assert.equal(app.formatTime(null), "—");
  assert.equal(app.formatDate("2026-10-14T09:05:00+08:00"), "10/14");
});

test("timeAgo", () => {
  const now = tw("2026-11-09T16:30:00");
  assert.equal(app.timeAgo("2026-11-09T16:29:40+08:00", now), "剛剛");
  assert.equal(app.timeAgo("2026-11-09T16:25:00+08:00", now), "5 分鐘前");
  assert.equal(app.timeAgo("2026-11-09T13:30:00+08:00", now), "3 小時前");
});

// ---------- 1. 還要跌多少 ----------

test("formatPct：小數 1 位四捨五入，不到 0.1% 另外寫", () => {
  assert.equal(app.formatPct(3.256), "3.3%");   // (0.2119−0.205)/0.2119
  assert.equal(app.formatPct(3.25), "3.3%");    // 剛好 .x5 也要進位
  assert.equal(app.formatPct(3.37), "3.4%");
  assert.equal(app.formatPct(4.943), "4.9%");
  assert.equal(app.formatPct(0.1), "0.1%");
  assert.equal(app.formatPct(0.099), "不到 0.1%");
  assert.equal(app.formatPct(0.001), "不到 0.1%");
});

// ---------- 2. 換算 ----------

test("unitHint：換算單位依匯率大小自動決定", () => {
  assert.equal(app.unitHint("33.1400", "美元"), "1 美元 ≈ 33.14 台幣");
  assert.equal(app.unitHint("1.0380", "泰銖"), "1 泰銖 ≈ 1.04 台幣");
  assert.equal(app.unitHint("0.2107", "日圓"), "100 日圓 ≈ 21.07 台幣・1 台幣 ≈ 4.75 日圓");
  assert.equal(app.unitHint("0.5840", "菲律賓比索"), "100 菲律賓比索 ≈ 58.40 台幣・1 台幣 ≈ 1.71 菲律賓比索");
  assert.equal(app.unitHint("0.0264", "韓元"), "1,000 韓元 ≈ 26.40 台幣");
  assert.equal(app.unitHint("0.0015", "越南盾"), "10,000 越南盾 ≈ 15.00 台幣");
  assert.equal(app.unitHint("0.0021", "印尼盾"), "10,000 印尼盾 ≈ 21.00 台幣");
  assert.equal(app.unitHint(null, "日圓"), "");
  assert.equal(app.unitHint("0", "日圓"), "");
});

// ---------- 3. 卡片用語（四種狀況） ----------

test("cardView：等待中", () => {
  const v = app.cardView(card());
  assert.equal(v.badge, "等待中");
  assert.equal(v.message, "還要再跌 3.3% 才會通知你");
  assert.ok(v.details.includes("匯率跌到 0.205 或更低時，會寄一封 Email 給你"));
  assert.ok(v.details.includes("從 11/09 15:46 開始等待"));
});

test("cardView：等待中但距離不到 0.1%", () => {
  assert.equal(app.cardView(card({ rate: "0.2051", distance_pct: 0.049 })).message, "還要再跌 不到 0.1% 才會通知你");
});

test("cardView：已低於目標、已寄信", () => {
  const v = app.cardView(card({ rate: "0.2049", distance_pct: -0.049, status: "triggered" }));
  assert.equal(v.badge, "已到價");
  assert.equal(v.tone, "good");
  assert.equal(v.message, "✓ 已低於目標，Email 已寄出");
});

test("cardView：已通知過，但回升到目標和門檻之間 → 不能說「已低於目標」", () => {
  const v = app.cardView(card({ rate: "0.2055", distance_pct: 0.243, status: "triggered" }));
  assert.equal(v.badge, "已通知");
  assert.equal(v.tone, "info");
  assert.equal(v.message, "已通知過・目前 0.2055 高於目標，回升超過 0.206 才會重新開始等待");
  assert.doesNotMatch(v.message, /已低於目標/);
});

test("cardView：剛好等於回升門檻，還是「之間」那一種", () => {
  assert.match(app.cardView(card({ rate: "0.2060", status: "triggered" })).message, /回升超過 0\.206/);
});

test("cardView：已通知過，匯率已超過門檻（等下次檢查）", () => {
  const v = app.cardView(card({ rate: "0.2070", status: "triggered" }));
  assert.equal(v.message, "已通知過・匯率已回升，下次檢查時會重新開始等待");
});

test("cardView：等待中但已達目標（還沒輪到檢查）", () => {
  const v = app.cardView(card({ rate: "0.2050", distance_pct: 0 }));
  assert.equal(v.message, "已達到目標，下次檢查時會寄 Email 給你");
});

test("卡片和詳細資訊不出現專有名詞", () => {
  const all = [
    card(), card({ rate: "0.2049", status: "triggered" }), card({ rate: "0.2055", status: "triggered" }),
    card({ rate: "0.2070", status: "triggered" }), card({ rate: null, distance_pct: null }),
  ].flatMap((c) => { const v = app.cardView(c); return [v.badge, v.message, ...v.details]; }).join(" ");
  for (const word of ["buffer", "上膛", "rearm", "armed", "triggered", "現金賣出"]) {
    assert.ok(!all.includes(word), `出現了「${word}」`);
  }
});

// ---------- 4. 頂端狀態列 ----------

test("inCheckHours：從第一次檢查 09:05 到 16:30，平日", () => {
  assert.equal(app.inCheckHours(HOURS, tw("2026-11-09T09:04:00")), false);
  assert.equal(app.inCheckHours(HOURS, tw("2026-11-09T09:05:00")), true);
  assert.equal(app.inCheckHours(HOURS, tw("2026-11-09T16:30:00")), true);
  assert.equal(app.inCheckHours(HOURS, tw("2026-11-09T16:31:00")), false);
  assert.equal(app.inCheckHours(HOURS, tw("2026-11-14T12:00:00")), false); // 週六
});

test("nextCheck：今天、明天、週一", () => {
  assert.equal(app.nextCheck(HOURS, tw("2026-11-09T08:30:00")), "今天 09:05");   // 週一早上
  assert.equal(app.nextCheck(HOURS, tw("2026-11-09T20:00:00")), "明天 09:05");   // 週一晚上
  assert.equal(app.nextCheck(HOURS, tw("2026-11-13T20:00:00")), "週一 09:05");   // 週五晚上
  assert.equal(app.nextCheck(HOURS, tw("2026-11-14T12:00:00")), "週一 09:05");   // 週六
  assert.equal(app.nextCheck(HOURS, tw("2026-11-15T12:00:00")), "明天 09:05");   // 週日 → 明天就是週一
});

test("isStale：只有檢查時段內、超過 2 小時沒更新才算", () => {
  const lc = (at) => ({ at, ok: true, errors: 0 });
  assert.equal(app.isStale(lc("2026-11-09T13:37:00+08:00"), HOURS, tw("2026-11-09T14:00:00")), false);
  assert.equal(app.isStale(lc("2026-11-09T11:37:00+08:00"), HOURS, tw("2026-11-09T14:00:00")), true);
  assert.equal(app.isStale(lc("2026-11-06T16:07:00+08:00"), HOURS, tw("2026-11-09T09:30:00")), false);
  assert.equal(app.isStale(lc("2026-11-06T16:07:00+08:00"), HOURS, tw("2026-11-09T11:30:00")), true);
  assert.equal(app.isStale(lc("2026-11-06T16:07:00+08:00"), HOURS, tw("2026-11-07T12:00:00")), false);
  assert.equal(app.isStale(lc("2026-11-09T16:07:00+08:00"), HOURS, tw("2026-11-09T22:00:00")), false);
});

test("statusLine：正常 / 過期 / 失敗 / 非檢查時段 / 沒資料", () => {
  const data = (lc) => ({ last_check: lc, business_hours: HOURS });
  const ok = { at: "2026-11-09T13:37:00+08:00", ok: true, errors: 0 };

  let s = app.statusLine(data(ok), tw("2026-11-09T14:00:00"));
  assert.equal(s.tone, "ok");
  assert.equal(s.text, "✓ 資料正常・11/09 13:37 更新（23 分鐘前）");

  s = app.statusLine(data({ ...ok, at: "2026-11-09T10:07:00+08:00" }), tw("2026-11-09T14:00:00"));
  assert.equal(s.tone, "warn");
  assert.equal(s.text, "⚠ 資料可能過期・最後更新 11/09 10:07（3 小時前）");
  assert.equal(s.link, true);

  s = app.statusLine(data({ ...ok, ok: false, errors: 1 }), tw("2026-11-09T14:00:00"));
  assert.equal(s.tone, "bad");
  assert.equal(s.text, "✕ 最近一次更新失敗・11/09 13:37");

  // 週五晚上：最後更新是 16:07，不能說過期，要說下次什麼時候更新
  s = app.statusLine(data({ ...ok, at: "2026-11-13T16:07:00+08:00" }), tw("2026-11-13T21:00:00"));
  assert.equal(s.tone, "idle");
  assert.equal(s.text, "目前非檢查時段，下次更新：週一 09:05・最後更新 11/13 16:07");
  assert.doesNotMatch(s.text, /過期/);

  // 週一早上 09:00，還沒到第一次檢查
  s = app.statusLine(data({ ...ok, at: "2026-11-13T16:07:00+08:00" }), tw("2026-11-16T09:00:00"));
  assert.equal(s.text, "目前非檢查時段，下次更新：今天 09:05・最後更新 11/13 16:07");

  assert.equal(app.statusLine(data(null), tw("2026-11-09T14:00:00")).tone, "idle");
});

// ---------- 5. 走勢圖 ----------

test("yRange：一定包含目標價（就算匯率離目標很遠）", () => {
  const r = app.yRange(["0.2160", "0.2120", "0.2119"], "0.205");
  assert.ok(r.min < 0.205 && r.max > 0.216);
  const k = app.yRange(["0.0263"], "0.0250"); // 只有一個點
  assert.ok(k.min < 0.025 && k.max > 0.0263);
  const below = app.yRange(["0.2049", "0.2045"], "0.205"); // 目標在所有匯率之上
  assert.ok(below.max > 0.205 && below.min < 0.2045);
});

test("yRange：範圍對齊整齊的刻度間距", () => {
  const r = app.yRange(["0.2165", "0.2049", "0.2055"], "0.205");
  assert.deepEqual(r, { min: 0.202, max: 0.218, step: 0.002 }); // 下限含現價 0.2055 的 −1%
  const isMultiple = (n, step) => Math.abs(n / step - Math.round(n / step)) < 1e-6;
  for (const k of [app.yRange(["0.0263", "0.0268"], "0.0250"), app.yRange(["0.2119"], "0.205")]) {
    assert.ok(isMultiple(k.min, k.step) && isMultiple(k.max, k.step), JSON.stringify(k));
  }
});

test("markerIndexes：現在、最高、最低", () => {
  const h = [["t1", "0.2100"], ["t2", "0.2165"], ["t3", "0.2089"], ["t4", "0.2119"]];
  const m = app.markerIndexes(h, { rate: "0.2165", at: "t2" }, { rate: "0.2089", at: "t3" });
  assert.deepEqual(m, { current: 3, high: 1, low: 2 });
  assert.deepEqual(app.markerIndexes(h, null, null), { current: 3, high: -1, low: -1 });
});

test("chartSummary", () => {
  const c = card({
    history: [["2026-10-14T09:05:00+08:00", "0.2165"], ["2026-11-09T16:10:12+08:00", "0.2119"]],
    high: { rate: "0.2165", at: "2026-10-14T09:05:00+08:00" },
    low: { rate: "0.2119", at: "2026-11-09T16:10:12+08:00" },
  });
  assert.equal(app.chartSummary(c), "日圓近 30 天：最高 0.2165（10/14）、最低 0.2119（11/09），現在 0.2119，你的目標 0.205，期間變動 −2.1%。");
  assert.equal(app.chartSummary(card({ history: [] })), "日圓近 30 天還沒有走勢資料。");
  // 資料不滿 30 天
  const win = app.historyWindow(PARTIAL);
  assert.match(app.chartSummary(c, win), /^日圓 11\/09 以來：/);
  assert.equal(app.chartSummary(card({ history: [] }), win), "日圓 11/09 以來還沒有走勢資料。");
});

const PARTIAL = { history_days: 30, history_since: "2026-11-09T09:05:00+08:00", generated_at: "2026-11-10T18:12:00+08:00" };

test("yRange：小波動至少顯示現價上下 1%，0.3% 的變動不會看起來像暴跌", () => {
  const rates = ["0.2114", "0.2107", "0.2116", "0.2110"]; // 最高最低只差約 0.4%
  const r = app.yRange(rates, undefined);
  assert.ok(r.min <= 0.2110 * 0.99 && r.max >= 0.2110 * 1.01, JSON.stringify(r));
  // 變動佔整個 Y 軸的比例不到三分之一
  assert.ok((0.2116 - 0.2107) / (r.max - r.min) < 1 / 3);
  // 可以指定現價（例如卡片上的最新匯率）
  const k = app.yRange(["0.0263", "0.0264"], undefined, "0.0263");
  assert.ok(k.min <= 0.0263 * 0.99 && k.max >= 0.0263 * 1.01);
  // 大波動時照資料範圍，不受 1% 影響
  const big = app.yRange(["0.2300", "0.2050"], undefined);
  assert.ok(big.min <= 0.2050 * 0.99 && big.max >= 0.2300);
});

test("formatChange / periodChange：期間變動百分比", () => {
  assert.equal(app.formatChange(-1.94), "−1.9%");
  assert.equal(app.formatChange(0.3), "+0.3%");
  assert.equal(app.formatChange(0.047), "+0.05%");
  assert.equal(app.formatChange(0), "0.00%");
  assert.equal(app.formatChange(NaN), "—");
  const h = [["2026-11-09T09:05:00+08:00", "0.2114"], ["2026-11-10T18:07:00+08:00", "0.2107"]];
  const ch = app.periodChange(h, "11/09 以來");
  assert.equal(ch.text, "11/09 以來變動 −0.3%（0.2114 → 0.2107）");
  assert.equal(app.periodChange(h).text.startsWith("近 30 天變動"), true);
  assert.equal(app.periodChange([h[0]]), null); // 只有一個點不算變動
  assert.equal(app.periodChange([]), null);
});

test("historyWindow：資料不滿 30 天時標示從哪天開始累積", () => {
  assert.deepEqual(app.historyWindow(PARTIAL), {
    partial: true, label: "11/09 以來", note: "資料從 11/09 開始累積，還不滿 30 天",
  });
  const full = app.historyWindow({ ...PARTIAL, history_since: "2026-10-05T09:05:00+08:00" });
  assert.deepEqual(full, { partial: false, label: "近 30 天", note: null });
  // 舊版 data.json 沒有這兩個欄位、或還沒有資料 → 照舊「近 30 天」
  assert.equal(app.historyWindow({ generated_at: PARTIAL.generated_at }).partial, false);
  assert.equal(app.historyWindow({ ...PARTIAL, history_since: null }).partial, false);
  assert.equal(app.historyWindow(null).label, "近 30 天");
});

test("timeTicks：依實際時間排列，刻度對齊台灣時間，不重複日期", () => {
  const t = (s) => Date.parse(`${s}+08:00`);
  // 兩天的資料：每 6 小時一個刻度，午夜寫日期、其他寫時間
  const short = app.timeTicks(t("2026-11-09T09:05:00"), t("2026-11-10T18:07:00"), 7);
  assert.equal(short.hours, 6);
  assert.deepEqual(short.ticks.map((x) => app.tickLabel(x, short.hours)),
    ["12:00", "18:00", "11/10", "06:00", "12:00", "18:00"]);
  // 30 天的資料：每個刻度是不同的日期
  const long = app.timeTicks(t("2026-10-12T09:05:00"), t("2026-11-09T16:10:00"), 7);
  const labels = long.ticks.map((x) => app.tickLabel(x, long.hours));
  assert.ok(long.ticks.length <= 7 && long.ticks.length >= 2);
  assert.equal(new Set(labels).size, labels.length);
  for (const x of long.ticks) assert.equal(app.formatTime(new Date(x).toISOString()).endsWith("00:00"), true);
  // 手機上刻度比較少
  assert.ok(app.timeTicks(t("2026-10-12T09:05:00"), t("2026-11-09T16:10:00"), 4).ticks.length <= 4);
});

test("走勢點的位置跟實際時間成正比：8 分鐘和 8 小時的間隔不一樣寬", () => {
  const data = require("../samples/new.json");
  const hist = app.decodeHistory(require(`../samples/${data.currencies[0].history_url}`));
  const xs = hist.map(([at]) => Date.parse(at));
  const gaps = xs.slice(1).map((x, i) => x - xs[i]);
  assert.ok(Math.min(...gaps) <= 8 * 60 * 1000);       // 範例裡有手動執行（相隔幾分鐘）
  assert.ok(Math.max(...gaps) >= 8 * 3600 * 1000);     // 也有隔一整晚
  assert.equal(app.historyWindow(data).partial, true);  // 範例資料從 11/09 開始
});

// ---------- 6. 換匯試算 ----------

test("parseAmount：接受千分位，拒絕不合理的輸入", () => {
  assert.equal(app.parseAmount("10,000"), 10000);
  assert.equal(app.parseAmount(" 5000 "), 5000);
  assert.equal(app.parseAmount("1234.5"), 1234.5);
  for (const bad of ["", "abc", "0", "-100", "1e5", "200000000", null]) {
    assert.equal(app.parseAmount(bad), null, `「${bad}」應該不合法`);
  }
});

test("converterView：還沒到目標 → 等到目標價可以多拿", () => {
  const v = app.converterView(10000, "0.2119", "0.205", "日圓");
  assert.equal(v.nowAmount, 47192);      // 10000 / 0.2119
  assert.equal(v.targetAmount, 48780);   // 10000 / 0.205
  assert.equal(v.nowLine, "約 47,192 日圓");
  assert.equal(v.verdict, "等到目標價再換，可以多拿約 1,588 日圓");
});

test("converterView：已經比目標划算 → 現在換比較多", () => {
  const v = app.converterView(10000, "0.2049", "0.205", "日圓");
  assert.ok(v.diff < 0);
  assert.equal(v.verdict, "現在的匯率已經比目標價划算，現在換可以多拿約 24 日圓"); // 48,804 − 48,780
});

test("converterView：韓元、沒有匯率、沒輸入金額", () => {
  assert.equal(app.converterView(10000, "0.0263", "0.0250", "韓元").nowLine, "約 380,228 韓元");
  assert.equal(app.converterView(10000, null, "0.205", "日圓").error, "還沒有匯率資料，暫時無法試算");
  assert.equal(app.converterView(null, "0.2119", "0.205", "日圓").error, "請輸入台幣金額（例如 10000）");
});

// ---------- 登入開關（多人版） ----------

const URL_ = "https://hvfgxplwjpnxizhlatjn.supabase.co";
const KEY_ = "sb_publishable_AbCdEf0123456789";

test("開關關閉（或沒有 config.js）時：不載入 supabase-js、不顯示登入、目標價照舊來自 data.json", () => {
  const off = { auth: null, loadSupabase: false, showLogin: false, targetsFromDataJson: true };
  assert.deepEqual(app.bootPlan(undefined), off); // config.js 不存在
  assert.deepEqual(app.bootPlan({ authEnabled: false }), off);
  // 就算有人在關閉的設定裡塞了網址和金鑰，也不會用
  assert.deepEqual(app.bootPlan({ authEnabled: false, supabaseUrl: URL_, supabaseKey: KEY_ }), off);
  assert.deepEqual(app.bootPlan({ authEnabled: "true", supabaseUrl: URL_, supabaseKey: KEY_ }), off);
});

test("開關開啟但設定不合法時也維持關閉（例如誤放 secret key）", () => {
  for (const cfg of [
    { authEnabled: true, supabaseUrl: URL_ },
    { authEnabled: true, supabaseUrl: URL_, supabaseKey: "sb_secret_AbCdEf0123456789" },
    { authEnabled: true, supabaseUrl: "https://evil.example.com", supabaseKey: KEY_ },
  ]) {
    assert.equal(app.bootPlan(cfg).loadSupabase, false, JSON.stringify(cfg));
  }
});

test("開關開啟：載入 supabase-js、顯示登入，目標價改從 Supabase 讀", () => {
  assert.deepEqual(app.bootPlan({ authEnabled: true, supabaseUrl: URL_, supabaseKey: KEY_ }), {
    auth: { url: URL_, key: KEY_ },
    loadSupabase: true,
    showLogin: true,
    targetsFromDataJson: false,
  });
});

test("publicCurrencies：沒登入時拿掉所有個人設定，只留行情", () => {
  const [c] = app.publicCurrencies([card({ history: [], high: null, low: null })]);
  for (const k of ["target", "buffer", "rearm_above", "distance_pct", "status", "status_since"]) {
    assert.equal(k in c, false, k);
  }
  assert.equal(c.rate, "0.2119");
});

test("沒有目標價：卡片只顯示行情，試算只有「現在換」，走勢摘要不提目標", () => {
  const [c] = app.publicCurrencies([card({ history: [] })]);
  const v = app.cardView(c);
  assert.equal(v.badge, null);
  assert.equal(v.message, null);
  const conv = app.converterView(10000, "0.2119", undefined, "日圓");
  assert.equal(conv.nowLine, "約 47,192 日圓");
  assert.equal(conv.targetLine, null);
  assert.equal(conv.targetHint, null); // 沒有提示 → 「等到目標價」整行隱藏
  // 多人版沒登入：那一行改顯示提示，不會只有標題沒有數字
  const pub = app.converterView(10000, "0.2119", undefined, "日圓", "登入後可以比較目標價");
  assert.equal(pub.targetLine, null);
  assert.equal(pub.targetHint, "登入後可以比較目標價");
  // 有目標價時不顯示提示
  assert.equal(app.converterView(10000, "0.2119", "0.205", "日圓", "登入後可以比較目標價").targetHint, null);
  assert.doesNotMatch(app.chartSummary({ ...c, history: [["t", "0.2119"]] }), /目標/);
  const r = app.yRange([0.21, 0.212], undefined);
  assert.ok(r.min <= 0.21 && r.max >= 0.212);
});

// ---------- 選幣別、拆檔 ----------

const SAMPLE = require("../samples/waiting.json");

test("範例資料：全部 18 種幣別，走勢拆到另外的檔案", () => {
  assert.equal(SAMPLE.currencies.length, 18);
  for (const c of SAMPLE.currencies) {
    assert.equal(c.history, undefined);
    assert.match(c.history_url, /^waiting\/[A-Z]{3}\.json$/);
    assert.match(c.rate, /^\d+\.\d{4}$/); // 價格都是牌告的 4 位小數
  }
  assert.deepEqual(SAMPLE.unsupported.map((u) => u.code), ["ZAR", "SEK"]);
});

test("currencyGroups：我的提醒 → 常用 → 其他（牌告順序）", () => {
  const groups = app.currencyGroups(SAMPLE.currencies);
  assert.deepEqual(groups.map((g) => g.label), ["我的提醒", "常用", "其他"]);
  // 範例的日圓、韓元有目標價（config.yaml）
  assert.deepEqual(groups[0].options.map((o) => o.value), ["JPY", "KRW"]);
  assert.deepEqual(groups[1].options.map((o) => o.value), ["USD", "EUR", "CNY", "HKD", "THB", "SGD"]);
  assert.equal(groups[2].options[0].value, "GBP");
  assert.equal(groups[0].options[0].label, "日圓 JPY");
  assert.equal(groups.flatMap((g) => g.options).length, 18);
  // 沒登入（沒有目標價）：沒有「我的提醒」，常用的第一個是日圓
  const pub = app.currencyGroups(app.publicCurrencies(SAMPLE.currencies));
  assert.deepEqual(pub.map((g) => g.label), ["常用", "其他"]);
  assert.deepEqual(pub[0].options.slice(0, 3).map((o) => o.value), ["JPY", "KRW", "USD"]);
});

test("pickCurrency：網址 #代碼 → 上次看的 → 第一個", () => {
  const list = app.publicCurrencies(SAMPLE.currencies);
  assert.equal(app.pickCurrency(list, "#VND", "USD"), "VND");
  assert.equal(app.pickCurrency(list, "#vnd", null), "VND");
  assert.equal(app.pickCurrency(list, "#ZAR", "USD"), "USD"); // 不支援的幣別 → 退回上次看的
  assert.equal(app.pickCurrency(list, "", "XXX"), "JPY");
  assert.equal(app.pickCurrency([], "", null), null);
});

test("decodeHistory：還原成 [時間, 4 位小數]，和 Python 的壓縮格式互通", () => {
  assert.equal(app.taipeiIso(Date.parse("2026-11-09T01:05:00Z")), "2026-11-09T09:05:00+08:00");
  const hist = app.decodeHistory({
    code: "VND", start: "2026-11-09T09:05:00+08:00", dt: [0, 487, 85913], v: [15, 16, 15],
  });
  assert.deepEqual(hist, [
    ["2026-11-09T09:05:00+08:00", "0.0015"],
    ["2026-11-09T09:13:07+08:00", "0.0016"],
    ["2026-11-10T09:05:00+08:00", "0.0015"],
  ]);
  assert.deepEqual(app.decodeHistory({ code: "KRW", start: null, dt: [], v: [] }), []);
  assert.deepEqual(app.decodeHistory(null), []);
  // 範例檔：最高、最低都是走勢裡真的出現過的點（markerIndexes 找得到）
  const jpy = SAMPLE.currencies.find((c) => c.code === "JPY");
  const h = app.decodeHistory(require(`../samples/${jpy.history_url}`));
  const m = app.markerIndexes(h, jpy.high, jpy.low);
  assert.equal(h[m.high][1], jpy.high.rate);
  assert.equal(h[m.low][1], jpy.low.rate);
  assert.equal(h[h.length - 1][1], jpy.rate);
});

test("overviewRows：牌告順序、變動百分比", () => {
  const rows = app.overviewRows(SAMPLE.currencies);
  assert.equal(rows.length, 18);
  assert.equal(rows[0].code, "USD");
  const jpy = rows.find((r) => r.code === "JPY");
  assert.match(jpy.change, /^[+−]\d+\.\d+%$/);
  assert.equal(app.overviewRows([{ code: "X", name: "X", rate: null, change_pct: null }])[0].change, "—");
  assert.equal(app.overviewRows([{ code: "X", name: "X", rate: "1.0000", change_pct: 0 }])[0].trend, "flat");
});

test("yRange：越南盾、印尼盾這種很小的匯率，刻度不小於 0.0001、不會一整排一樣", () => {
  for (const rate of ["0.0015", "0.0021", "0.0263"]) {
    const r = app.yRange([rate, rate, rate], null, rate);
    assert.ok(r.step >= 0.0001, `${rate} step ${r.step}`);
    const labels = [];
    for (let v = r.min; v <= r.max + 1e-12; v += r.step) labels.push(v.toFixed(4));
    assert.equal(new Set(labels).size, labels.length, `${rate}: ${labels}`);
    assert.ok(r.min < Number(rate) && r.max > Number(rate));
  }
});

// ---------- 登入後的首頁 ----------

test("scheduleText：檢查時段、間隔，並說明兩次檢查之間的到價不會通知", () => {
  const hours = { weekdays_only: true, start: "09:00", end: "16:30", first_check: "09:05", interval_minutes: 30 };
  assert.equal(app.scheduleText(hours),
    "平日 09:05–16:05 每 30 分鐘檢查一次牌告。到價判斷看的是檢查當下的價格：匯率如果在兩次檢查之間短暫跌到目標又回升，不會通知。");
  // 之後改成 24 小時（第 6 個 PR）也能用
  assert.match(app.scheduleText({ weekdays_only: false, start: "00:00", end: "23:59", first_check: "00:05", interval_minutes: 30 }),
    /^每天 00:05–23:35 每 30 分鐘/);
  assert.match(app.scheduleText(null), /^每 30 分鐘檢查一次牌告。/);
});

test("homeRows：只列有目標價的幣別，已到價排最前，其餘依距離由近到遠", () => {
  const base = { rate_at: null, status_since: null, rearm_above: "0.3000", paused: null };
  const rows = app.homeRows([
    { ...base, code: "USD", name: "美元", rate: "33.0000", target: null },
    { ...base, code: "JPY", name: "日圓", rate: "0.2119", target: "0.2000", status: "waiting", distance_pct: 5.6 },
    { ...base, code: "KRW", name: "韓元", rate: "0.0263", target: "0.0260", status: "waiting", distance_pct: 1.1 },
    { ...base, code: "VND", name: "越南盾", rate: "0.0015", target: "0.0015", status: "waiting", distance_pct: 0 },
    { ...base, code: "THB", name: "泰銖", rate: "1.0400", target: "1.0000", status: "waiting", distance_pct: 3.8, paused: "rule" },
  ]);
  assert.deepEqual(rows.map((r) => r.code), ["VND", "KRW", "JPY", "THB"]);
  assert.equal(rows[0].badge, "已到價");
  assert.equal(rows[0].label, "越南盾 VND");
  assert.equal(rows[1].message, "還要再跌 1.1% 才會通知你");
  assert.equal(rows[3].badge, "已停用");
  assert.deepEqual(app.homeRows([{ code: "USD", name: "美元", rate: "33.0000", target: null }]), []);
});

// ---------- 狀態列：Supabase check_status，讀不到就用 data.json 的產生時間 ----------

const CS_HOURS = { weekdays_only: true, start: "09:00", end: "16:30", first_check: "09:05", interval_minutes: 30 };
const CS_DATA = {
  generated_at: "2026-11-16T09:05:40+08:00",
  last_check: { at: "2026-11-16T09:05:30+08:00", ok: true, errors: 0 },
  business_hours: CS_HOURS,
};
const CS_AT = (s) => new Date(s);

test("checkStatusRecord：只接受一列、時間和 ok 都正確的資料", () => {
  assert.deepEqual(app.checkStatusRecord([{ checked_at: "2026-11-16T01:35:00+00:00", ok: true, errors: 0 }]),
    { at: "2026-11-16T01:35:00+00:00", ok: true, errors: 0 });
  assert.equal(app.checkStatusRecord([]), null); // 還沒有任何檢查
  assert.equal(app.checkStatusRecord({ message: "relation does not exist" }), null);
  assert.equal(app.checkStatusRecord([{ checked_at: "壞掉", ok: true }]), null);
  assert.equal(app.checkStatusRecord([{ checked_at: "2026-11-16T01:35:00+00:00" }]), null);
});

test("Supabase 讀不到：狀態列用 data.json 的產生時間，不顯示錯誤也不留白", async () => {
  // 專案暫停／網路錯誤／逾時／404 → 全部回傳 null，不丟例外
  const auth = { url: "https://example.supabase.co", key: "sb_publishable_x" };
  assert.equal(await app.fetchCheckStatus(auth, { fetchFn: async () => { throw new TypeError("Failed to fetch"); } }), null);
  assert.equal(await app.fetchCheckStatus(auth, { fetchFn: async () => ({ ok: false, status: 540, json: async () => ({}) }) }), null);
  assert.equal(await app.fetchCheckStatus(auth, { fetchFn: async () => ({ ok: true, json: async () => { throw new SyntaxError("x"); } }) }), null);
  const hang = (url, opts) => new Promise((_, reject) => opts.signal.addEventListener("abort", () => reject(new Error("aborted"))));
  assert.equal(await app.fetchCheckStatus(auth, { fetchFn: hang, timeoutMs: 20 }), null);
  assert.equal(await app.fetchCheckStatus(null), null); // 單人版：沒有 Supabase 設定

  const lc = app.statusRecord(null, CS_DATA);
  assert.deepEqual(lc, { at: "2026-11-16T09:05:40+08:00", ok: true, errors: 0 });
  const s = app.statusLine({ ...CS_DATA, last_check: lc }, CS_AT("2026-11-16T09:20:00+08:00"));
  assert.equal(s.tone, "ok");
  assert.match(s.text, /^✓ 資料正常・11\/16 09:05 更新/);
  // 一整天都讀不到 Supabase：頂多提醒「可能過期」，不會變成錯誤
  const later = app.statusLine({ ...CS_DATA, last_check: lc }, CS_AT("2026-11-16T14:00:00+08:00"));
  assert.equal(later.tone, "warn");
  assert.ok(later.text.includes("11/16 09:05"));
  // data.json 沒有 last_check（例如第一次部署）也有時間可以顯示
  const noLc = app.statusLine({ ...CS_DATA, last_check: app.statusRecord(null, { ...CS_DATA, last_check: null }) },
    CS_AT("2026-11-16T09:20:00+08:00"));
  assert.notEqual(noLc.text, "");
  assert.ok(noLc.text.includes("09:05"));
});

test("Supabase 讀得到：用比較新的那一份（check_status 每次檢查都更新）", async () => {
  const auth = { url: "https://example.supabase.co", key: "sb_publishable_x" };
  let seen;
  const fetchFn = async (url, opts) => {
    seen = { url, opts };
    return { ok: true, json: async () => [{ checked_at: "2026-11-16T03:35:10+00:00", ok: true, errors: 0 }] };
  };
  const remote = await app.fetchCheckStatus(auth, { fetchFn });
  assert.equal(seen.url, "https://example.supabase.co/rest/v1/check_status?select=*&id=eq.1");
  assert.equal(seen.opts.headers.apikey, "sb_publishable_x");
  assert.equal(app.statusRecord(remote, CS_DATA), remote);
  const s = app.statusLine({ ...CS_DATA, last_check: app.statusRecord(remote, CS_DATA) }, CS_AT("2026-11-16T11:40:00+08:00"));
  assert.match(s.text, /11\/16 11:35 更新/);
  // Supabase 的紀錄比 data.json 的 last_check 舊（例如寫入一直失敗）：用 data.json 的檢查時間
  const old = { at: "2026-11-13T14:10:00+08:00", ok: true, errors: 0 };
  assert.equal(app.statusRecord(old, CS_DATA).at, CS_DATA.last_check.at);
  // 最近一次檢查失敗：照實顯示
  const failed = { at: "2026-11-16T11:35:10+08:00", ok: false, errors: 1 };
  assert.equal(app.statusLine({ ...CS_DATA, last_check: app.statusRecord(failed, CS_DATA) }, CS_AT("2026-11-16T11:40:00+08:00")).tone, "bad");
});

test("剛部署完：狀態列顯示 check_status 的檢查時間，不是 data.json 的產生時間", () => {
  // 正式環境 2026-11-16 實際的值：13:49:05 檢查、13:49:26 部署
  const data = {
    generated_at: "2026-11-16T13:59:26+08:00", // 假設部署拖到下一個 10 分鐘
    last_check: { at: "2026-11-16T13:49:05+08:00", ok: true, errors: 0 },
    business_hours: CS_HOURS,
  };
  const remote = { at: "2026-11-16T05:49:05+00:00", ok: true, errors: 0 };
  assert.equal(app.statusRecord(remote, data), remote);
  const s = app.statusLine({ ...data, last_check: app.statusRecord(remote, data) }, CS_AT("2026-11-16T14:00:00+08:00"));
  assert.match(s.text, /11\/16 13:49 更新/);
  // 下一次檢查牌告沒變（沒有部署）：check_status 比 data.json 新 → 顯示新的檢查時間
  const next = { at: "2026-11-16T06:05:04+00:00", ok: true, errors: 0 };
  assert.match(app.statusLine({ ...data, last_check: app.statusRecord(next, data) }, CS_AT("2026-11-16T14:06:00+08:00")).text,
    /11\/16 14:05 更新/);
  // 讀不到 Supabase：照舊退回 data.json 的產生時間
  assert.equal(app.statusRecord(null, data).at, data.generated_at);
});

test("24 小時檢查：狀態列不會出現「非檢查時段」，半夜也會發現資料過期", () => {
  const h24 = { weekdays_only: false, start: "00:00", end: "23:59", first_check: "00:05", interval_minutes: 30 };
  const lc = (at) => ({ at, ok: true, errors: 0 });
  // 週六凌晨 03:10、上一次 03:05：正常
  const ok = app.statusLine({ last_check: lc("2026-11-21T03:05:20+08:00"), business_hours: h24 }, CS_AT("2026-11-21T03:10:00+08:00"));
  assert.equal(ok.tone, "ok");
  // 00:30、上一次是昨天 21:35（漏了好幾次）：要提醒可能過期（不能因為「剛過 00:00」就放過）
  const stale = app.statusLine({ last_check: lc("2026-11-20T21:35:20+08:00"), business_hours: h24 }, CS_AT("2026-11-21T00:30:00+08:00"));
  assert.equal(stale.tone, "warn");
  // 23:50（最後一次 23:35 之後）：照樣算檢查時段內、資料正常
  assert.equal(app.statusLine({ last_check: lc("2026-11-21T23:35:20+08:00"), business_hours: h24 }, CS_AT("2026-11-21T23:50:00+08:00")).tone, "ok");
  assert.match(app.scheduleText(h24), /^每天 00:05–23:35 每 30 分鐘檢查一次牌告。/);
});

// ---------- PR B：新版面顯示時，舊版只讀資料不畫畫面（2026-12-04） ----------

test("showingNewLayout：只有 <html data-layout=\"v2\"> 才算", () => {
  const root = (v) => ({ getAttribute: (k) => (k === "data-layout" ? v : null) });
  assert.equal(app.showingNewLayout(root("v2")), true);
  assert.equal(app.showingNewLayout(root("v1")), false);
  assert.equal(app.showingNewLayout(root(null)), false, "還沒決定（舊版預設）照常畫");
});

test("renderCurrencies／selectCurrency：新版顯示時先記住資料就返回，切回舊版（fx:layout v1）再補畫", () => {
  const src = fs.readFileSync(path.join(__dirname, "../app.js"), "utf8");
  const render = src.slice(src.indexOf("function renderCurrencies"), src.indexOf("// 切回舊版：補畫"));
  assert.ok(render.indexOf("currentList = currencies;") < render.indexOf("if (showingNewLayout())"), "資料一定先記住");
  assert.ok(render.indexOf("if (showingNewLayout())") < render.indexOf("renderPicker();"));
  const select = src.slice(src.indexOf("function selectCurrency"), src.indexOf("let loggedInNow"));
  assert.ok(select.indexOf("if (showingNewLayout())") < select.indexOf("renderSelected();"));
  assert.match(src, /e\.detail\.layout === "v1" && renderPending\) renderCurrencies\(currentList\)/);
});

test("A10 事件不經過 app.js：app.js 沒有任何事件記錄；登入流程（FxAccount.start）照常啟動", () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
  const appSrc = read("app.js");
  for (const word of ["recordExperimentEvent", "recordEvent", "FxAccount.record", "\"exposed\"",
    "quick_target_clicked", "alert_saved", "trip_created"]) {
    assert.ok(!appSrc.includes(word), `app.js 不應該有 ${word}`);
  }
  // 登入流程不受「新版顯示」影響：start 的呼叫不在 showingNewLayout 的判斷裡
  const boot = appSrc.slice(appSrc.indexOf("renderCurrencies(publicList);"));
  assert.ok(boot.includes("window.FxAccount.start(plan.auth, publicList"));
  assert.ok(!boot.slice(0, boot.indexOf("window.FxAccount.start")).includes("showingNewLayout"));
  // 事件記錄的位置（2026-12-04 確認）：exposed 在 account.js 登入後；其他三個在操作成功時
  const account = read("account.js");
  assert.ok(account.includes('recordEvent("exposed", "trip_plan");') && account.includes('recordEvent("exposed", "quick_target");'));
  assert.ok(account.includes('recordEvent("quick_target_clicked", "quick_target");'));
  assert.ok(account.includes('recordEvent("alert_saved", "quick_target");'));
  assert.ok(read("trips.js").includes('recordEvent?.("trip_created", "trip_plan");'));
  const v2 = read("layout2.js");
  for (const e of ['record("trip_created", "trip_plan")', 'record("quick_target_clicked", "quick_target")',
    'record("alert_saved", "quick_target")']) assert.ok(v2.includes(e), e);
});


// ---------- 兆豐銀行維護中（check_status.maintenance_since） ----------

test("checkStatusRecord：有維護開始時間才帶出來；格式不對就忽略", () => {
  const row = { checked_at: "2026-12-19T16:35:01+00:00", ok: true, errors: 0 };
  assert.deepEqual(app.checkStatusRecord([{ ...row, maintenance_since: "2026-12-19T16:05:01+00:00" }]),
    { at: row.checked_at, ok: true, errors: 0, maintenance_since: "2026-12-19T16:05:01+00:00" });
  assert.deepEqual(app.checkStatusRecord([{ ...row, maintenance_since: null }]), { at: row.checked_at, ok: true, errors: 0 });
  assert.deepEqual(app.checkStatusRecord([{ ...row, maintenance_since: "壞掉" }]), { at: row.checked_at, ok: true, errors: 0 });
});

test("狀態列：兆豐維護中 → 提醒維護和開始時間，不顯示成失敗、不附「查看原因」", () => {
  const data = {
    ...CS_DATA,
    business_hours: { weekdays_only: false, start: "00:00", end: "23:59", first_check: "00:05", interval_minutes: 30 },
  };
  const lc = { at: "2026-12-20T00:35:01+08:00", ok: true, errors: 0, maintenance_since: "2026-12-20T00:05:01+08:00" };
  const s = app.statusLine({ ...data, last_check: lc }, CS_AT("2026-12-20T00:40:00+08:00"));
  assert.equal(s.tone, "warn");
  assert.equal(s.link, false);
  assert.match(s.text, /兆豐銀行系統維護中（12\/20 00:05 起），匯率暫停更新/);
  assert.match(s.text, /銀行恢復後自動繼續$/);
  // 維護超過 12 小時：check 回報錯誤 → 照實顯示失敗
  const failed = { ...lc, ok: false, errors: 1 };
  assert.equal(app.statusLine({ ...data, last_check: failed }, CS_AT("2026-12-20T12:40:00+08:00")).tone, "bad");
  // Supabase 讀不到時，data.json 的 last_check 也帶得出維護狀態
  const fallback = app.statusRecord(null, { ...data, generated_at: "2026-12-20T00:36:00+08:00", last_check: lc });
  assert.equal(fallback.maintenance_since, lc.maintenance_since);
});
