// node --test site/tests/*.test.js
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const a = require("../account.js");
const app = require("../app.js");

test("quick targets use valid quote ticks, with no duplicate or misleading low-rate options", () => {
  assert.deepEqual(a.quickTargets("0.2119"), ["0.2108", "0.2098", "0.2077"]);
  assert.deepEqual(a.quickTargets("0.0015"), []);
  assert.deepEqual(a.quickTargets("0.0050"), ["0.0049"]);
  assert.deepEqual(a.quickTargets("0.00015"), []);
  assert.deepEqual(a.quickTargets("0"), []);
  assert.deepEqual(a.quickTargets(null), []);
  assert.ok(a.quickTargets("33.3673").every((value) => !a.validateTarget(value).error));
});

const M = (s) => a.parseDec(s);

// ---------- 小數 ----------

test("parseDec / formatDec 用整數算，沒有浮點誤差", () => {
  assert.equal(M("0.205"), 205000n);
  assert.equal(M("0.000001"), 1n);
  assert.equal(M("12"), 12000000n);
  for (const bad of ["", "abc", "0.1234567", "-1", "1e-3", "0,205", ".5"]) assert.equal(M(bad), null, bad);
  assert.equal(a.formatDec(205000n), "0.205");
  assert.equal(a.formatDec(2000000n), "2");
  assert.equal(a.formatDec(206000n, 4), "0.2060");
  assert.equal(a.formatDec(M("0.1") + M("0.2")), "0.3");
});

test("decimalsOf 依銀行報價的位數，沒有就當 4 位", () => {
  assert.equal(a.decimalsOf("0.2120"), 4);
  assert.equal(a.decimalsOf("0.0263"), 4);
  assert.equal(a.decimalsOf("0.21"), 2);
  assert.equal(a.decimalsOf(null), 4);
});

// ---------- 回升門檻 ----------

test("沒填回升門檻 = 目標價的 0.5%，四捨五入到報價單位 0.0001、至少 0.0001（和資料庫、Python 一樣）", () => {
  assert.equal(a.autoBuffer(M("0.205")), M("0.001")); // 0.001025 → 0.0010
  assert.equal(a.autoBuffer(M("0.21")), M("0.0011")); // 0.00105 → 0.0011（四捨五入）
  assert.equal(a.autoBuffer(M("0.025")), M("0.0001")); // 0.000125 → 0.0001
  assert.equal(a.autoBuffer(M("0.0015")), M("0.0001")); // 越南盾：0.0000075 → 至少 0.0001
  assert.equal(a.autoBuffer(M("0.0021")), M("0.0001")); // 印尼盾
  assert.equal(a.autoBuffer(M("32.5")), M("0.1625")); // 美元
});

test("越南盾、印尼盾：回升價格、顯示的價格都是牌告的 4 位小數（不會出現 0.0015075）", () => {
  for (const [target, rate] of [["0.0015", "0.0015"], ["0.0021", "0.0021"], ["0.0010", "0.0010"]]) {
    const t = M(target);
    for (const text of [a.rearmQuote(t, null, 4), a.formatPrice(t + a.autoBuffer(t))]) {
      assert.match(text, /^\d+\.\d{4}$/, text);
    }
    const [card] = a.personalCurrencies(
      [{ code: "VND", name: "越南盾", rate }],
      [{ currency: "VND", target, buffer: null, enabled: true, state: "armed" }],
      { email_enabled: true },
    );
    assert.match(card.target, /^\d+\.\d{4}$/);
    assert.match(card.rearm_above, /^\d+\.\d{4}$/);
  }
  assert.equal(a.rearmQuote(M("0.0015"), null, 4), "0.0017"); // 回升門檻 0.0016，要 > 0.0016
  assert.equal(a.formatPrice(M("0.001507")), "0.0015");
  assert.equal(a.formatPrice(M("0.00215")), "0.0022");
});

test("進階設定的白話說明：報價位數 + 比門檻大的最小報價", () => {
  // 排程的規則是「匯率 > 目標 + 門檻」，0.2060 剛好等於門檻不算，所以是 0.2061
  assert.equal(a.rearmText(M("0.205"), M("0.001"), 4), "匯率回升到 0.2061 以上，才會再提醒你");
  assert.equal(a.rearmText(M("0.205"), null, 4), "匯率回升到 0.2061 以上，才會再提醒你"); // 0.206025
  assert.equal(a.rearmText(M("0.025"), M("0.0002"), 4), "匯率回升到 0.0253 以上，才會再提醒你");
  assert.equal(a.rearmQuote(M("0.2"), M("0"), 4), "0.2001");
});

// ---------- 輸入檢查 ----------

test("validateTarget", () => {
  assert.deepEqual(a.validateTarget(" 0.2050 "), { micros: 205000n, value: "0.205" });
  assert.match(a.validateTarget("0").error, /大於 0/);
  assert.match(a.validateTarget("abc").error, /請輸入數字/);
  assert.match(a.validateTarget("0.1234567").error, /最多 4 位小數/);
  assert.match(a.validateTarget("0.20505").error, /兆豐牌告只到小數第 4 位/);
  assert.match(a.validateTarget("0.00155").error, /最多 4 位小數/); // 越南盾
  assert.deepEqual(a.validateTarget("0.0015"), { micros: 1500n, value: "0.0015" });
  assert.match(a.validateTarget("1000").error, /太大/);
});

test("validateBuffer：空白 = 自動；最多目標價的 10%", () => {
  assert.deepEqual(a.validateBuffer("", M("0.205")), { micros: null, value: null });
  assert.deepEqual(a.validateBuffer("0.002", M("0.205")), { micros: 2000n, value: "0.002" });
  assert.deepEqual(a.validateBuffer("0.0205", M("0.205")), { micros: 20500n, value: "0.0205" });
  assert.match(a.validateBuffer("0.0206", M("0.205")).error, /10%（0.0205）/);
  assert.match(a.validateBuffer("x", M("0.205")).error, /請輸入數字/);
});

test("validateBuffer：至少一個報價單位 0.0001、最多 4 位小數", () => {
  assert.match(a.validateBuffer("0", M("0.205")).error, /至少 0.0001/);
  assert.match(a.validateBuffer("0.00005", M("0.0015")).error, /至少 0.0001/);
  assert.match(a.validateBuffer("0.00105", M("0.205")).error, /最多 4 位小數/);
  // 越南盾目標 0.0010：10% 只有 0.0001，仍可設一個報價單位，但不能更多
  assert.deepEqual(a.validateBuffer("0.0001", M("0.001")), { micros: 100n, value: "0.0001" });
  assert.match(a.validateBuffer("0.0002", M("0.001")).error, /10%（0.0001）/);
});

test("目標價和現價差超過 30% 要再確認（防止打錯小數點）", () => {
  assert.equal(a.farFromRateMessage("0.205", "0.2120"), null);
  assert.equal(a.farFromRateMessage("0.15", "0.2120"), null); // 差 29%
  assert.match(a.farFromRateMessage("0.0205", "0.2120"), /差了 90%。確定沒有打錯小數點嗎？/);
  assert.match(a.farFromRateMessage("2.05", "0.2120"), /差了 867%/);
  assert.equal(a.farFromRateMessage("0.0205", null), null); // 沒有現價就不擋
});

test("新增提醒的幣別選單只列出還沒設定過的", () => {
  const all = [{ code: "JPY", name: "日圓" }, { code: "KRW", name: "韓元" }];
  assert.deepEqual(a.availableCurrencies(all, []).map((c) => c.code), ["JPY", "KRW"]);
  assert.deepEqual(a.availableCurrencies(all, [{ currency: "JPY" }]), [{ code: "KRW", name: "韓元" }]);
  assert.deepEqual(a.availableCurrencies(all, [{ currency: "JPY" }, { currency: "KRW" }]), []);
});

// ---------- 卡片資料 ----------

const PUBLIC = [
  { code: "JPY", name: "日圓", rate: "0.2120", rate_at: "2026-11-09T10:05:00+08:00", history: [] },
  { code: "KRW", name: "韓元", rate: "0.0241", rate_at: "2026-11-09T10:05:00+08:00", history: [] },
];
const RULE = {
  id: 1, currency: "JPY", target: "0.205000", buffer: null, effective_buffer: "0.001025",
  enabled: true, state: "armed", state_changed_at: "2026-11-09T09:07:00+08:00",
};

test("personalCurrencies：只有設定過的幣別有目標，用語和介面改版一致", () => {
  const [jpy, krw] = a.personalCurrencies(PUBLIC, [RULE], { email_enabled: true });
  assert.equal(jpy.target, "0.2050"); // 顯示到牌告的 4 位小數（不是 0.205000）
  assert.equal(jpy.rearm_above, "0.2060"); // 自動門檻 0.0010（不是 0.206025）
  assert.equal(jpy.distance_pct, 3.302);
  assert.equal(jpy.status, "waiting");
  assert.equal(krw.target, undefined);
  const v = app.cardView(jpy);
  assert.equal(v.message, "還要再跌 3.3% 才會通知你");
});

test("personalCurrencies：已通知、停用、Email 關閉", () => {
  const trig = a.personalCurrencies(PUBLIC, [{ ...RULE, state: "triggered" }], { email_enabled: true })[0];
  assert.equal(trig.status, "triggered");
  const off = a.personalCurrencies(PUBLIC, [{ ...RULE, enabled: false }], { email_enabled: true })[0];
  assert.equal(app.cardView(off).badge, "已停用");
  const mute = a.personalCurrencies(PUBLIC, [RULE], { email_enabled: false })[0];
  assert.equal(app.cardView(mute).badge, "通知已關閉");
  assert.equal(a.ruleStatusText(RULE, { email_enabled: false }), "Email 通知已關閉");
  assert.equal(a.ruleStatusText({ ...RULE, state: "triggered" }, { email_enabled: true }),
    "已通知，等匯率回升後重新開始");
});

test("錯誤訊息不顯示技術細節", () => {
  assert.equal(a.errorMessage({ code: "23505", message: "duplicate key ..." }), "這個幣別已經有提醒了");
  assert.match(a.errorMessage({ code: "23514" }), /數值不符合規則/);
  assert.equal(a.errorMessage({ code: "XX000", message: "internal" }), "儲存失敗，請稍後再試");
  assert.equal(a.errorMessage(null), "儲存失敗，請稍後再試");
});

// ---------- 刪除帳號 ----------

// 和 Edge Function 的測試讀同一份案例，保證前後端比對規則一致
const CASES = require("../../supabase/functions/delete-account/confirm_cases.json");

test("確認文字：和 Edge Function 共用同一份案例", () => {
  assert.equal(a.CONFIRM_TEXT, CASES.text);
  assert.ok(CASES.cases.length >= 10);
  for (const c of CASES.cases) {
    assert.equal(a.isConfirmed(c.input), c.ok, JSON.stringify(c.input));
  }
  assert.equal(a.normalizeConfirm(42), "");
  assert.equal(a.isConfirmed(undefined), false);
});

test("刪除失敗的提示：登入太久要重新登入", () => {
  assert.equal(a.deleteErrorMessage("reauth_required"), "為了安全，請重新登入後再刪除");
  assert.equal(a.deleteErrorMessage("confirm_mismatch"), "請輸入「刪除我的帳號」");
  assert.equal(a.deleteErrorMessage("not_logged_in"), "登入已失效，請重新登入");
  assert.equal(a.deleteErrorMessage(null), "刪除失敗，請稍後再試");
});

// ---------- 另一台裝置刪除了帳號 ----------

test("isAccountGone：讀不到自己的 profile、或寫入時外鍵錯誤，代表帳號已不存在", () => {
  assert.equal(a.isAccountGone({ data: null, error: null }), true); // RLS 下只看得到自己 → 空的
  assert.equal(a.isAccountGone({ data: { email_enabled: true }, error: null }), false);
  assert.equal(a.isAccountGone({ data: null, error: { code: "23503" } }), true); // 新增規則時
  assert.equal(a.isAccountGone({ data: null, error: { code: "08006" } }), false); // 網路問題不算
  assert.equal(a.isAccountGone(null), false);
  assert.equal(a.errorMessage({ code: "23503" }), "帳號已不存在，請重新登入");
});

// ---------- 我的提醒首頁、任何幣別都能設定 ----------

const SAMPLE = app.publicCurrencies(require("../samples/waiting.json").currencies);

test("addOptions：常用 → 其他，已設定的幣別不列；預設選正在看的幣別", () => {
  const groups = a.addOptions(SAMPLE, [{ currency: "JPY" }, { currency: "VND" }]);
  assert.deepEqual(groups.map((g) => g.label), ["常用", "其他"]);
  assert.deepEqual(groups[0].options.map((o) => o.code), ["KRW", "USD", "EUR", "CNY", "HKD", "THB", "SGD"]);
  const all = groups.flatMap((g) => g.options.map((o) => o.code));
  assert.equal(all.length, 16); // 18 種扣掉已設定的 2 種：任何幣別都能設定
  assert.ok(!all.includes("JPY") && !all.includes("VND"));
  assert.equal(groups[1].options[0].label, "英鎊 GBP");
  assert.equal(a.defaultAddCode(groups, "IDR"), "IDR");
  assert.equal(a.defaultAddCode(groups, "JPY"), "KRW"); // 正在看的已經設定過 → 第一個
  assert.equal(a.defaultAddCode([], "JPY"), null);
});

test("sortRules：依兆豐牌告順序", () => {
  const rules = [{ currency: "VND" }, { currency: "JPY" }, { currency: "USD" }];
  assert.deepEqual(a.sortRules(rules, SAMPLE).map((r) => r.currency), ["USD", "JPY", "VND"]);
});

test("suggestTarget：比現價低約 2%，對齊 0.0001，至少低一格", () => {
  assert.equal(a.suggestTarget("0.2119"), "0.2076");
  assert.equal(a.suggestTarget("0.0263"), "0.0257");
  assert.equal(a.suggestTarget("0.0015"), "0.0014"); // 越南盾
  assert.equal(a.suggestTarget("0.0021"), "0.0020"); // 印尼盾
  assert.equal(a.suggestTarget("33.1400"), "32.4700"); // ≥ 1 取到小數 2 位
  assert.equal(a.suggestTarget("33.3673"), "32.6900");
  assert.equal(a.suggestTarget("1.0457"), "1.0200");
  assert.equal(a.suggestTarget("0.0001"), null);
  assert.equal(a.suggestTarget(null), null);
  for (const c of SAMPLE) {
    const s = a.suggestTarget(c.rate);
    assert.equal(a.validateTarget(s).error, undefined, `${c.code} ${s}`); // 建議值一定能直接存
  }
});

test("tickHint：越南盾、印尼盾說明一格有多大，其他幣別不顯示", () => {
  assert.equal(a.tickHint("0.0015", "越南盾"),
    "越南盾的牌告只到小數第 4 位，每跳一格（0.0001）約 6.7%，目標價只能設成 0.0013、0.0014、0.0015 這樣的數字。");
  assert.match(a.tickHint("0.0021", "印尼盾"), /約 4\.8%/);
  assert.equal(a.tickHint("0.0263", "韓元"), null);
  assert.equal(a.tickHint("0.2119", "日圓"), null);
  assert.equal(a.tickHint(null, "越南盾"), null);
  // 提示裡的價格都是 4 位小數，不會出現 0.0015075 這種數字
  for (const n of a.tickHint("0.0015", "越南盾").match(/0\.\d+/g)) assert.match(n, /^0\.\d{4}$/);
});

test("越南盾提醒的卡片：目標、回升門檻都是 4 位小數", () => {
  const vnd = SAMPLE.find((c) => c.code === "VND");
  const [card] = a.personalCurrencies([vnd], [{ currency: "VND", target: "0.0014", buffer: null, state: "armed" }], {});
  assert.equal(card.target, "0.0014");
  assert.equal(card.rearm_above, "0.0015");
  assert.ok(!JSON.stringify(card).includes("0.00150"));
});

// ---------- 通知時段（台灣時間） ----------

const TPE = (s) => new Date(`${s}+08:00`);

test("windowOptions：00:00 到 23:30，每 30 分鐘", () => {
  const opts = a.windowOptions();
  assert.equal(opts.length, 48);
  assert.equal(opts[0], "00:00");
  assert.equal(opts[16], "08:00");
  assert.equal(opts[47], "23:30");
});

test("notifyWindow／windowLabel：預設 08:00–22:00，跨午夜、全天", () => {
  assert.deepEqual(a.notifyWindow(null), { start: "08:00", end: "22:00" });
  assert.deepEqual(a.notifyWindow({ email_enabled: true }), { start: "08:00", end: "22:00" }); // 還沒套用 migration
  assert.deepEqual(a.notifyWindow({ notify_start: "22:00:00", notify_end: "07:30:00" }), { start: "22:00", end: "07:30" });
  assert.equal(a.windowLabel({ start: "08:00", end: "22:00" }), "08:00–22:00");
  assert.equal(a.windowLabel({ start: "22:00", end: "07:00" }), "22:00–隔天 07:00");
  assert.equal(a.windowLabel({ start: "00:00", end: "00:00" }), "全天");
});

test("inWindow：一律用台灣時間判斷（含開始、不含結束），和 Python 一樣", () => {
  const day = { start: "08:00", end: "22:00" };
  const night = { start: "22:00", end: "07:00" };
  assert.equal(a.inWindow(day, TPE("2026-11-16T08:00:00")), true);
  assert.equal(a.inWindow(day, TPE("2026-11-16T07:35:00")), false);
  assert.equal(a.inWindow(day, TPE("2026-11-16T22:00:00")), false);
  assert.equal(a.inWindow(night, TPE("2026-11-16T02:35:00")), true);
  assert.equal(a.inWindow(night, TPE("2026-11-16T12:05:00")), false);
  assert.equal(a.inWindow({ start: "00:00", end: "00:00" }, TPE("2026-11-16T03:05:00")), true);
  // 瀏覽器時區不影響：UTC 23:30 = 台灣 07:30
  assert.equal(a.inWindow(day, new Date("2026-11-15T23:30:00Z")), false);
});

test("時段外到價：卡片說明「不在通知時段，時段開始後再判斷」，並標示台灣時間", () => {
  const jpy = { code: "JPY", name: "日圓", rate: "0.2040" };
  const rule = { currency: "JPY", target: "0.2050", buffer: null, state: "armed", enabled: true };
  const profile = { email_enabled: true, notify_start: "08:00:00", notify_end: "22:00:00" };
  const [night] = a.personalCurrencies([jpy], [rule], profile, TPE("2026-11-16T02:35:00"));
  assert.equal(night.notify_note,
    "已達到目標，但現在不在你的通知時段（台灣時間 08:00–22:00）。08:00 之後的第一次檢查會再判斷一次，那時還在目標以下才寄 Email");
  assert.equal(app.cardView(night).message, night.notify_note);
  assert.equal(app.cardView(night).badge, "已到價");
  // 時段內：照舊「下次檢查時會寄」
  const [noon] = a.personalCurrencies([jpy], [rule], profile, TPE("2026-11-16T12:05:00"));
  assert.equal(noon.notify_note, null);
  assert.equal(app.cardView(noon).message, "已達到目標，下次檢查時會寄 Email 給你");
  // 還沒到價、或已經通知過：不顯示時段說明
  const [far] = a.personalCurrencies([{ ...jpy, rate: "0.2100" }], [rule], profile, TPE("2026-11-16T02:35:00"));
  assert.equal(far.notify_note, null);
  const [sent] = a.personalCurrencies([jpy], [{ ...rule, state: "triggered" }], profile, TPE("2026-11-16T02:35:00"));
  assert.equal(sent.notify_note, null);
});

// ---------- 畫面不出現「null」 ----------

test("children：拿掉 null、undefined、false，其他保留（0、空字串也保留）", () => {
  const el = { tag: "p" };
  assert.deepEqual(a.children(el, null, undefined, false, "文字", 0, ""), [el, "文字", 0, ""]);
  assert.deepEqual(a.children(), []);
});

test("設定頁：可能是 null 的區塊都經過 children()，不會把 null 印成文字（web_push 關閉時推播區塊是 null）", () => {
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "../account.js"), "utf8");
  const body = src.slice(src.indexOf("function renderRules("), src.indexOf("function renderNotifications("));
  assert.match(body, /replaceChildren\(\.\.\.children\(/);
  assert.match(body, /renderPush\(\)/);
  // 其他直接呼叫 replaceChildren 的地方，參數裡不能有「: null」這種可能是 null 的寫法
  const calls = [...src.matchAll(/replaceChildren\(([^;]*?)\);/gs)].map((m) => m[1]);
  for (const args of calls) {
    if (args.startsWith("...children(")) continue;
    assert.doesNotMatch(args, /:\s*null\b|renderPush\(\)/, args.slice(0, 80));
  }
});

test("新版面用的接口：FxAccount 多了 logout、client、calendar、record、refresh；登入狀態變了發 fx:session", () => {
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "../account.js"), "utf8");
  for (const k of ["logout:", "client:", "calendar:", "record:", "refresh:", "lib: Object.freeze("]) assert.ok(src.includes(k), k);
  assert.ok(src.includes('new CustomEvent("fx:session"'));
  // 登出和登入後都會通知；email 只放進事件給畫面用
  assert.equal((src.match(/announceSession\(\);/g) || []).length, 2);
});
