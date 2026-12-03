// node --test site/tests/*.test.js
// store.js：登入後讀寫資料的共用模組（新版面 PR 3-0）。
// 抽出來之前這些查詢寫在 account.js、trips.js；這裡逐一確認送出的查詢（資料表、欄位、條件、排序）和以前一樣。
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const s = require("../store.js");

/** 假的 Supabase client：記下每個查詢的呼叫鏈，回傳 results[table] 或 { data: null, error: null } */
function fakeClient(results = {}) {
  const calls = [];
  const client = {
    calls,
    from(table) {
      const chain = [["from", table]];
      calls.push(chain);
      const q = {
        then(ok, bad) {
          const r = typeof results[table] === "function" ? results[table](chain) : results[table];
          return Promise.resolve(r ?? { data: null, error: null }).then(ok, bad);
        },
      };
      for (const m of ["select", "insert", "update", "delete", "eq", "order", "limit", "maybeSingle"]) {
        q[m] = (...args) => {
          chain.push([m, ...args.map((a) => (a && typeof a === "object" ? { ...a } : a))]);
          return q;
        };
      }
      return q;
    },
  };
  return client;
}

// ---------- 12 個寫入：和抽出來之前的查詢一樣 ----------

const WRITES = [
  ["1 Email 開關", (c) => s.setEmailEnabled(c, "u1", false),
    [["from", "profiles"], ["update", { email_enabled: false }], ["eq", "user_id", "u1"]]],
  ["2 通知時段", (c) => s.setNotifyWindow(c, "u1", "09:00", "21:00"),
    [["from", "profiles"], ["update", { notify_start: "09:00", notify_end: "21:00" }], ["eq", "user_id", "u1"]]],
  ["3 新增提醒", (c) => s.insertRule(c, "JPY", "0.205"),
    [["from", "alert_rules"], ["insert", { currency: "JPY", target: "0.205" }]]],
  ["4 修改提醒", (c) => s.updateRule(c, 7, { target: "0.2", buffer: null, enabled: true }),
    [["from", "alert_rules"], ["update", { target: "0.2", buffer: null, enabled: true }], ["eq", "id", 7]]],
  ["5 刪除提醒", (c) => s.deleteRule(c, 7),
    [["from", "alert_rules"], ["delete"], ["eq", "id", 7]]],
  ["6 A10 事件", (c) => s.recordExperimentEvent(c, "alert_saved", "quick_target"),
    [["from", "experiment_events"], ["insert", { event: "alert_saved", flag: "quick_target" }]]],
  ["8 建立旅程", (c) => s.createTrip(c, { currency: "KRW", departure: "2027-01-17", amount: "300000", name: null }),
    [["from", "trips"], ["insert", { currency: "KRW", departure: "2027-01-17", amount: "300000", name: null }]]],
  ["9 記錄換匯", (c) => s.addExchange(c, { tripId: 3, amount: "150000", rate: null, exchangedOn: "2026-12-03" }),
    [["from", "trip_exchanges"], ["insert", { trip_id: 3, amount: "150000", rate: null, exchanged_on: "2026-12-03" }]]],
  ["10 刪除換匯", (c) => s.deleteExchange(c, 9),
    [["from", "trip_exchanges"], ["delete"], ["eq", "id", 9]]],
  ["11 修改旅程", (c) => s.updateTrip(c, 3, { amount: "200000", name: "釜山" }),
    [["from", "trips"], ["update", { amount: "200000", name: "釜山" }], ["eq", "id", 3]]],
  ["12 刪除旅程", (c) => s.deleteTrip(c, 3),
    [["from", "trips"], ["delete"], ["eq", "id", 3]]],
];

for (const [name, run, expected] of WRITES) {
  test(`寫入 ${name}：查詢和以前一樣`, async () => {
    const c = fakeClient();
    await run(c);
    assert.equal(c.calls.length, 1);
    assert.deepEqual(c.calls[0], expected);
  });
}

test("寫入：把 Supabase 的 { error } 原樣傳回，畫面自己決定怎麼顯示", async () => {
  const err = { code: "42501", message: "denied" };
  const c = fakeClient({ alert_rules: { data: null, error: err } });
  assert.deepEqual(await s.deleteRule(c, 1), { data: null, error: err });
});

test("6 A10 事件：盡力而為——失敗、丟錯、沒有 client 都回 false，不重試", async () => {
  assert.equal(await s.recordExperimentEvent(fakeClient(), "exposed", "trip_plan"), true);
  const failed = fakeClient({ experiment_events: { error: { message: "x" } } });
  assert.equal(await s.recordExperimentEvent(failed, "exposed", "trip_plan"), false);
  assert.equal(failed.calls.length, 1, "不重試");
  const throws = fakeClient({ experiment_events: () => { throw new Error("network"); } });
  assert.equal(await s.recordExperimentEvent(throws, "exposed", "trip_plan"), false);
  assert.equal(await s.recordExperimentEvent(null, "exposed", "trip_plan"), false);
});

test("7 刪除帳號：POST delete-account，帶 apikey、登入 token、確認文字", async () => {
  let seen;
  const fetchImpl = async (url, init) => {
    seen = { url, init };
    return { status: 200, json: async () => ({}) };
  };
  const r = await s.deleteAccount({ url: "https://x.supabase.co", key: "pk", accessToken: "tok", confirm: "刪除" }, fetchImpl);
  assert.deepEqual(r, { status: 200, error: null });
  assert.equal(seen.url, "https://x.supabase.co/functions/v1/delete-account");
  assert.equal(seen.init.method, "POST");
  assert.deepEqual(seen.init.headers, { "Content-Type": "application/json", apikey: "pk", Authorization: "Bearer tok" });
  assert.equal(seen.init.body, JSON.stringify({ confirm: "刪除" }));
});

test("7 刪除帳號：回傳錯誤代碼；連不上時 status 0；回應不是 JSON 時 error 為 null", async () => {
  const reply = (status, body) => async () => ({ status, json: async () => body });
  assert.deepEqual(await s.deleteAccount({}, reply(401, { error: "reauth_required" })), { status: 401, error: "reauth_required" });
  assert.deepEqual(await s.deleteAccount({}, async () => { throw new Error("offline"); }), { status: 0, error: null });
  const notJson = async () => ({ status: 500, json: async () => { throw new Error("html"); } });
  assert.deepEqual(await s.deleteAccount({}, notJson), { status: 500, error: null });
});

// ---------- 讀取 ----------

test("loadMine：三個查詢和以前一樣", async () => {
  const c = fakeClient({
    profiles: { data: { email_enabled: true }, error: null },
    alert_rules: { data: [{ id: 1 }], error: null },
    notifications: { data: [{ currency: "JPY" }], error: null },
  });
  const mine = await s.loadMine(c);
  assert.deepEqual(c.calls, [
    [["from", "profiles"], ["select", "email_enabled,notify_start,notify_end"], ["maybeSingle"]],
    [["from", "alert_rules"], ["select", "id,currency,target,buffer,effective_buffer,enabled,state,state_changed_at"],
      ["order", "currency"]],
    [["from", "notifications"], ["select", "sent_at,currency,rate,target"], ["order", "sent_at", { ascending: false }],
      ["limit", 20]],
  ]);
  assert.deepEqual(mine, {
    profile: { data: { email_enabled: true }, error: null },
    rules: [{ id: 1 }], notifications: [{ currency: "JPY" }], windowSupported: true,
  });
});

test("loadMine：通知時段欄位不存在（42703）時只讀 email_enabled、windowSupported = false", async () => {
  let n = 0;
  const c = fakeClient({
    profiles: () => (++n === 1 ? { data: null, error: { code: "42703" } } : { data: { email_enabled: false }, error: null }),
    alert_rules: { data: null, error: null },
    notifications: { data: null, error: null },
  });
  const mine = await s.loadMine(c);
  assert.deepEqual(c.calls[3], [["from", "profiles"], ["select", "email_enabled"], ["maybeSingle"]]);
  assert.equal(mine.windowSupported, false);
  assert.deepEqual(mine.profile.data, { email_enabled: false });
  assert.deepEqual(mine.rules, []);
  assert.deepEqual(mine.notifications, []);
});

test("loadMine：任何一個查詢失敗就丟出那個錯誤", async () => {
  const err = { code: "500" };
  const c = fakeClient({ notifications: { data: null, error: err } });
  await assert.rejects(s.loadMine(c), (e) => e === err);
});

test("loadTrips：三個查詢和以前一樣，失敗時丟出錯誤", async () => {
  const c = fakeClient({
    trip_progress: { data: [{ id: 1 }], error: null },
    trip_exchanges: { data: [], error: null },
    trip_notifications: { data: null, error: null },
  });
  assert.deepEqual(await s.loadTrips(c), { trips: [{ id: 1 }], exchanges: [], notices: [] });
  assert.deepEqual(c.calls, [
    [["from", "trip_progress"], ["select", "id,currency,departure,amount,name,created_at,exchanged,remaining,exchange_count"],
      ["order", "departure"]],
    [["from", "trip_exchanges"], ["select", "id,trip_id,amount,rate,exchanged_on"],
      ["order", "exchanged_on", { ascending: false }]],
    [["from", "trip_notifications"], ["select", "trip_id,kind,sent_on,sent_at,rate,rank,window_days"],
      ["order", "sent_at", { ascending: false }], ["limit", 100]],
  ]);
  const err = { code: "42P01" };
  await assert.rejects(s.loadTrips(fakeClient({ trip_exchanges: { data: null, error: err } })), (e) => e === err);
});

// ---------- 舊版真的改成呼叫這裡 ----------

const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");

test("account.js、trips.js 不再自己送查詢（全部經過 store.js）", () => {
  for (const f of ["account.js", "trips.js"]) {
    const src = read(f);
    assert.ok(!/\.from\(/.test(src), `${f} 還有 .from(`);
    assert.ok(!/\bfetch\(/.test(src), `${f} 還有 fetch(`);
  }
  const used = new Set([...(read("account.js") + read("trips.js")).matchAll(/FxStore\.(\w+)/g)].map((m) => m[1]));
  assert.deepEqual([...used].sort(), Object.keys(s).sort(), "每個函式都有舊版在用");
});

test("瀏覽器裡只往全域放 FxStore，而且不能被改掉", () => {
  const sandbox = {};
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  const before = new Set(Object.keys(sandbox));
  vm.runInContext(read("store.js"), sandbox);
  assert.deepEqual(Object.keys(sandbox).filter((k) => !before.has(k)), ["FxStore"]);
  assert.ok(Object.isFrozen(sandbox.FxStore));
});

test("首頁：store.js 在 trips.js、account.js、layout2.js 之前載入", () => {
  const html = read("index.html");
  const at = (f) => html.indexOf(`src="${f}"`);
  assert.ok(at("store.js") > 0);
  for (const f of ["trips.js", "account.js", "layout2.js"]) assert.ok(at("store.js") < at(f), f);
});

test("store.js 不碰畫面、不跳確認視窗、不寫提示文字", () => {
  const src = read("store.js");
  for (const w of ["document.", "confirm(", "alert(", "textContent", "innerHTML"]) {
    assert.ok(!src.includes(w), w);
  }
});
