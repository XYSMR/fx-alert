// node --test site/tests/*.test.js
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const l = require("../layout.js");

function memoryStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
  };
}

test("decideLayout：登入照 flag；訪客照這台裝置的紀錄", () => {
  assert.equal(l.decideLayout({ loggedIn: true, flagOn: true, remembered: false }), "v2");
  assert.equal(l.decideLayout({ loggedIn: true, flagOn: false, remembered: true }), "v1", "登入時 flag 優先");
  assert.equal(l.decideLayout({ loggedIn: false, flagOn: false, remembered: true }), "v2");
  assert.equal(l.decideLayout({ loggedIn: false, flagOn: true, remembered: false }), "v1");
});

test("readRemembered／writeRemembered：記住、忘掉；讀寫失敗不出錯", () => {
  const s = memoryStorage();
  assert.equal(l.readRemembered(s), false);
  l.writeRemembered(s, true);
  assert.equal(s.getItem(l.STORAGE_KEY), "v2");
  assert.equal(l.readRemembered(s), true);
  l.writeRemembered(s, false);
  assert.equal(l.readRemembered(s), false);
  const broken = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); } };
  assert.equal(l.readRemembered(broken), false);
  assert.doesNotThrow(() => l.writeRemembered(broken, true));
});

test("effectiveLayout：新版的畫面還沒載入時一律用舊版（不會出現空白頁）", () => {
  assert.equal(l.effectiveLayout("v2", false), "v1");
  assert.equal(l.effectiveLayout("v2", true), "v2");
  assert.equal(l.effectiveLayout("v1", true), "v1");
});

/** 在假的瀏覽器裡跑 layout.js，回傳 <html> 的 data-layout 和收到的事件 */
function browser({ remembered = false, search = "" } = {}) {
  const attrs = {};
  const listeners = {};
  const events = [];
  const storage = memoryStorage();
  if (remembered) storage.setItem(l.STORAGE_KEY, "v2");
  const document = {
    documentElement: { getAttribute: (k) => attrs[k] ?? null, setAttribute: (k, v) => { attrs[k] = v; } },
    addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); },
    dispatchEvent: (e) => { events.push(e); (listeners[e.type] || []).forEach((fn) => fn(e)); },
  };
  class CustomEvent { constructor(type, init) { this.type = type; this.detail = init && init.detail; } }
  const sandbox = { document, localStorage: storage, CustomEvent, URLSearchParams, location: { search } };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../layout.js"), "utf8"), sandbox);
  const flags = (loggedIn, newLayout) =>
    document.dispatchEvent(new CustomEvent("fx:flags", { detail: { loggedIn, flags: { new_layout: newLayout } } }));
  return { sandbox, attrs, events, storage, flags };
}

test("瀏覽器：沒有新版畫面時，就算 flag 開啟也維持舊版", () => {
  const b = browser();
  assert.equal(b.attrs["data-layout"], "v1");
  b.flags(true, true);
  assert.equal(b.attrs["data-layout"], "v1");
  assert.equal(b.storage.getItem(l.STORAGE_KEY), "v2", "但已經記住這台裝置");
});

test("瀏覽器：登入且 flag 開 → 新版；登出後訪客畫面也是新版；之後登入 flag 關 → 回舊版並忘掉", () => {
  const b = browser();
  assert.equal(b.sandbox.FxLayout.register({}), "v1", "訪客、沒記住：舊版");
  b.flags(true, true);
  assert.equal(b.attrs["data-layout"], "v2");
  b.flags(false, false); // 登出
  assert.equal(b.attrs["data-layout"], "v2");
  b.flags(true, false); // kill switch 或換成沒開的帳號
  assert.equal(b.attrs["data-layout"], "v1");
  assert.equal(b.storage.getItem(l.STORAGE_KEY), null);
  b.flags(false, false);
  assert.equal(b.attrs["data-layout"], "v1");
});

test("瀏覽器：這台裝置之前記住了 → 一打開（還沒登入）就是新版", () => {
  const b = browser({ remembered: true });
  assert.equal(b.sandbox.FxLayout.register({}), "v2");
  assert.equal(b.sandbox.FxLayout.current(), "v2");
  assert.ok(b.events.some((e) => e.type === "fx:layout" && e.detail.layout === "v2"));
});

test("瀏覽器裡只往全域放 FxLayout", () => {
  const b = browser();
  assert.deepEqual(Object.keys(b.sandbox).filter((k) => !["document", "localStorage", "CustomEvent", "URLSearchParams", "location", "window"].includes(k)),
    ["FxLayout"]);
  assert.deepEqual(Object.keys(b.sandbox.FxLayout).sort(), ["current", "register"]);
});

test("index.html：layout.js 在 flags.js 之前載入、有 v2.css", () => {
  const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  const scripts = [...html.matchAll(/<script src="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(scripts.indexOf("layout.js") >= 0 && scripts.indexOf("layout.js") < scripts.indexOf("flags.js"));
  assert.match(html, /<link rel="stylesheet" href="v2\.css">/);
});

// ---------- ?layout=v1：緊急退回舊版（開放計畫 V2） ----------

test("forcedOldLayout：只有 layout=v1 才算；其他值、沒有參數、壞掉的字串都不算", () => {
  assert.equal(l.forcedOldLayout("?layout=v1"), true);
  assert.equal(l.forcedOldLayout("?a=1&layout=v1"), true);
  assert.equal(l.forcedOldLayout("?layout=v2"), false, "沒有強制開新版的網址");
  assert.equal(l.forcedOldLayout("?layout=V1"), false);
  assert.equal(l.forcedOldLayout(""), false);
  assert.equal(l.forcedOldLayout(undefined), false);
});

test("瀏覽器 ?layout=v1：記住新版的裝置也是舊版，並忘掉紀錄", () => {
  const b = browser({ remembered: true, search: "?layout=v1" });
  assert.equal(b.sandbox.FxLayout.register({}), "v1");
  assert.equal(b.storage.getItem(l.STORAGE_KEY), null, "忘掉這台裝置記住的新版");
});

test("瀏覽器 ?layout=v1：這次登入且 flag 開也維持舊版，而且不重新記住新版", () => {
  const b = browser({ search: "?layout=v1" });
  b.sandbox.FxLayout.register({});
  b.flags(true, true);
  assert.equal(b.attrs["data-layout"], "v1");
  assert.equal(b.storage.getItem(l.STORAGE_KEY), null);
});

test("瀏覽器 ?layout=v1 之後，下次打開（沒有參數）照原本的規則", () => {
  const first = browser({ remembered: true, search: "?layout=v1" });
  first.sandbox.FxLayout.register({});
  // 下一次打開：同一台裝置（紀錄已被忘掉），訪客 → 舊版；登入且 flag 開 → 新版
  const next = browser({ remembered: first.storage.getItem(l.STORAGE_KEY) === "v2" });
  assert.equal(next.sandbox.FxLayout.register({}), "v1");
  next.flags(true, true);
  assert.equal(next.attrs["data-layout"], "v2");
});

// ---------- 不先閃出舊版（2026-12-03 PM 回報） ----------

test("effectiveLayout：一打開就記住新版、還在載入時先用新版（讀取中），不閃舊版", () => {
  assert.equal(l.effectiveLayout("v2", false, true), "v2");
  assert.equal(l.effectiveLayout("v1", false, true), "v1");
  assert.equal(l.effectiveLayout("v2", false, false), "v1");
});

test("瀏覽器：記住新版 → 新版畫面還沒載入就先是 v2；整頁載完還沒載入才退回舊版", () => {
  const b = browser({ remembered: true });
  const winListeners = {};
  // browser() 的 sandbox 沒有 window.addEventListener：另外跑一次有 load 事件的版本
  const attrs = {};
  const storage = memoryStorage();
  storage.setItem(l.STORAGE_KEY, "v2");
  const document = {
    documentElement: { getAttribute: (k) => attrs[k] ?? null, setAttribute: (k, v) => { attrs[k] = v; } },
    addEventListener() {}, dispatchEvent() {},
  };
  class CustomEvent { constructor(type, init) { this.type = type; this.detail = init && init.detail; } }
  const sandbox = { document, localStorage: storage, CustomEvent, URLSearchParams, location: { search: "" },
    addEventListener: (type, fn) => { (winListeners[type] ||= []).push(fn); } };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../layout.js"), "utf8"), sandbox);
  assert.equal(attrs["data-layout"], "v2", "一打開就是新版（讀取中），不先閃舊版");
  winListeners.load.forEach((fn) => fn());
  assert.equal(attrs["data-layout"], "v1", "載完新版還沒準備好：退回舊版，不會一直讀取中");
  assert.equal(b.attrs["data-layout"], "v2");
});

test("瀏覽器：沒記住、?layout=v1 時照樣直接舊版", () => {
  assert.equal(browser().attrs["data-layout"], "v1");
  assert.equal(browser({ remembered: true, search: "?layout=v1" }).attrs["data-layout"], "v1");
});

test("瀏覽器：記住新版、新版畫面載入後登入但 flag 關（kill switch）→ 回舊版", () => {
  const b = browser({ remembered: true });
  b.sandbox.FxLayout.register({});
  b.flags(true, false);
  assert.equal(b.attrs["data-layout"], "v1");
});

test("index.html：layout.js 在 <head>、在 v2.css 之後（畫面出來前就決定版面）", () => {
  const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  const head = html.slice(0, html.indexOf("</head>"));
  assert.ok(head.includes('<script src="layout.js"></script>'));
  assert.ok(head.indexOf('href="v2.css"') < head.indexOf('src="layout.js"'));
});

// ---------- V1：data.json 的 public_flags（訪客也用新版） ----------

function dataEvent(b, publicOn) {
  b.sandbox.document.dispatchEvent(new b.sandbox.CustomEvent("fx:data",
    { detail: { data: publicOn === undefined ? {} : { public_flags: { new_layout: publicOn } } } }));
}

test("decideLayout：訪客在公開開關開啟時用新版；登入照 flag", () => {
  assert.equal(l.decideLayout({ loggedIn: false, flagOn: false, remembered: false, publicOn: true }), "v2");
  assert.equal(l.decideLayout({ loggedIn: true, flagOn: false, remembered: false, publicOn: true }), "v1", "登入時 flag 優先（kill switch）");
});

test("V1：訪客（沒記住）收到 public_flags.new_layout = true → 新版，並記在這台裝置；關掉後回舊版", () => {
  const b = browser();
  b.sandbox.FxLayout.register({});
  assert.equal(b.attrs["data-layout"], "v1");
  dataEvent(b, true);
  assert.equal(b.attrs["data-layout"], "v2");
  assert.equal(b.storage.getItem(l.PUBLIC_KEY), "v2", "下次打開在 <head> 就能決定，不閃舊版");
  dataEvent(b, false); // kill switch：下一次產生網站資料後
  assert.equal(b.attrs["data-layout"], "v1");
  assert.equal(b.storage.getItem(l.PUBLIC_KEY), null);
});

test("V1：上次公開開關是開的 → 一打開就是新版（讀取中），不閃舊版", () => {
  const attrs = {};
  const storage = memoryStorage();
  storage.setItem(l.PUBLIC_KEY, "v2");
  const document = {
    documentElement: { getAttribute: (k) => attrs[k] ?? null, setAttribute: (k, v) => { attrs[k] = v; } },
    addEventListener() {}, dispatchEvent() {},
  };
  class CustomEvent { constructor(type, init) { this.type = type; this.detail = init && init.detail; } }
  const sandbox = { document, localStorage: storage, CustomEvent, URLSearchParams, location: { search: "" } };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../layout.js"), "utf8"), sandbox);
  assert.equal(attrs["data-layout"], "v2");
});

test("V1：?layout=v1 時公開開關也不切新版；data.json 沒有 public_flags 當作關閉", () => {
  const forced = browser({ search: "?layout=v1" });
  forced.sandbox.FxLayout.register({});
  dataEvent(forced, true);
  assert.equal(forced.attrs["data-layout"], "v1");
  const b = browser();
  b.sandbox.FxLayout.register({});
  dataEvent(b, undefined);
  assert.equal(b.attrs["data-layout"], "v1");
  dataEvent(b, "true"); // 不是布林 true 不算
  assert.equal(b.attrs["data-layout"], "v1");
});

test("V1：公開開關開、但登入的人 flag 關（kill switch）→ 舊版", () => {
  const b = browser();
  b.sandbox.FxLayout.register({});
  dataEvent(b, true);
  b.flags(true, false);
  assert.equal(b.attrs["data-layout"], "v1");
});

// ---------- V1：部署時標在 index.html 的公開開關（第一次造訪不閃舊版） ----------

function browserMarked({ marked, search = "" }) {
  const attrs = marked ? { "data-layout-public": "v2" } : {};
  const storage = memoryStorage();
  const listeners = {};
  const document = {
    documentElement: { getAttribute: (k) => attrs[k] ?? null, setAttribute: (k, v) => { attrs[k] = v; } },
    addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); },
    dispatchEvent: (e) => { (listeners[e.type] || []).forEach((fn) => fn(e)); },
  };
  class CustomEvent { constructor(type, init) { this.type = type; this.detail = init && init.detail; } }
  const sandbox = { document, localStorage: storage, CustomEvent, URLSearchParams, location: { search } };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../layout.js"), "utf8"), sandbox);
  return { attrs, sandbox, storage };
}

test("V1：index.html 標了 data-layout-public=\"v2\" → 第一次造訪（沒有任何紀錄）一開始就是新版", () => {
  assert.equal(browserMarked({ marked: true }).attrs["data-layout"], "v2");
  assert.equal(browserMarked({ marked: false }).attrs["data-layout"], "v1", "沒標記：照舊（等 data.json）");
  assert.equal(browserMarked({ marked: true, search: "?layout=v1" }).attrs["data-layout"], "v1", "?layout=v1 優先");
});

test("V1：標記了但 data.json 說已經關掉（kill switch 後還在快取的 index.html）→ 讀到資料就回舊版", () => {
  const b = browserMarked({ marked: true });
  b.sandbox.FxLayout.register({});
  b.sandbox.document.dispatchEvent(new b.sandbox.CustomEvent("fx:data", { detail: { data: { public_flags: { new_layout: false } } } }));
  assert.equal(b.attrs["data-layout"], "v1");
});

test("hasSessionHint：有 supabase-js 的 sb-<專案>-auth-token 才算；讀不到當作沒有", () => {
  const store = (keys) => ({ length: keys.length, key: (i) => keys[i] ?? null });
  assert.equal(l.hasSessionHint(store(["fx-layout", "sb-hvfgxplwjpnxizhlatjn-auth-token"])), true);
  assert.equal(l.hasSessionHint(store(["fx-layout", "sb-x-auth-token-code-verifier"])), false, "只認登入紀錄本身");
  assert.equal(l.hasSessionHint(store([])), false);
  assert.equal(l.hasSessionHint({ get length() { throw new Error("blocked"); } }), false);
  assert.equal(l.hasSessionHint(memoryStorage()), false, "沒有 length 的物件也不出錯");
});
