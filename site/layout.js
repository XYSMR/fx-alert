// 新版面（Figma v2）的開關：決定這台裝置用舊版（v1）還是新版（v2）。設計見 docs/new-layout.md。
//
// - 登入時：照 new_layout flag（資料庫判斷，現在只開給 admin）。flag 開啟就記在這台裝置上。
// - 登出（訪客）時：這台裝置之前記住要用新版，或 data.json 的 public_flags.new_layout（V1：new_layout
//   enabled 且 rollout = 100，deploy-pages 產生）是 true，就用新版。
// - 登入後 flag 是關的：忘掉這台裝置的紀錄，回到舊版（kill switch 也會在下次登入時生效）。
// - 新版的畫面（layout2.js）還沒載入時用舊版：不會出現空白頁。
//   例外：這台裝置一打開就記住新版時，先顯示新版的「讀取中…」等它載入，不先閃出舊版
//   （layout.js 在 <head> 載入，畫面出來前就決定）；整頁載完（load）新版仍沒準備好才退回舊版。
// - 網址有 ?layout=v1（緊急退回舊版用，開放計畫的 V2）：這次一律用舊版，並忘掉這台裝置記住的新版。
//   之後再打開時照原本的規則（登入時看 flag）。只能退回舊版，沒有強制開新版的網址。
//
// 結果寫在 <html data-layout="v1|v2">，並發出 fx:layout 事件讓新版重畫。
"use strict";

(function () {
  const STORAGE_KEY = "fx-layout";
  // V1：data.json 的 public_flags.new_layout（對所有人開啟，訪客也用新版）。存在這台裝置，下次一打開就不閃舊版
  const PUBLIC_KEY = "fx-layout-public";
  const V1 = "v1";
  const V2 = "v2";

  /** 要用哪個版面（純函式） */
  function decideLayout({ loggedIn, flagOn, remembered, publicOn = false }) {
    if (loggedIn) return flagOn ? V2 : V1;
    return remembered || publicOn ? V2 : V1;
  }

  /** 上次 data.json 說的公開開關（讀不到當作關閉） */
  function readPublic(storage) {
    try {
      return storage.getItem(PUBLIC_KEY) === V2;
    } catch {
      return false;
    }
  }

  function writePublic(storage, on) {
    try {
      if (on) storage.setItem(PUBLIC_KEY, V2);
      else storage.removeItem(PUBLIC_KEY);
    } catch {
      // 忽略
    }
  }

  /** 網址是不是要求退回舊版（?layout=v1）；其他值、沒有參數都是 false */
  function forcedOldLayout(search) {
    try {
      return new URLSearchParams(String(search || "")).get("layout") === V1;
    } catch {
      return false;
    }
  }

  /** 讀這台裝置的紀錄；無痕模式等讀不到時當作沒有 */
  function readRemembered(storage) {
    try {
      return storage.getItem(STORAGE_KEY) === V2;
    } catch {
      return false;
    }
  }

  /** 登入後依 flag 記住或忘掉；寫不進去沒關係（只是登出後回到舊版） */
  function writeRemembered(storage, on) {
    try {
      if (on) storage.setItem(STORAGE_KEY, V2);
      else storage.removeItem(STORAGE_KEY);
    } catch {
      // 忽略
    }
  }

  /**
   * 這台裝置有沒有登入紀錄（supabase-js 存在 localStorage 的 sb-<專案>-auth-token）。
   * 只當提示：新版畫好之前，有紀錄就不顯示訪客的介紹區（不會先閃介紹區再換成「我的換匯計畫」）。
   * 真正有沒有登入，等 account.js 的 fx:session。讀不到 localStorage 當作沒有。
   */
  function hasSessionHint(storage) {
    try {
      for (let i = 0; i < storage.length; i += 1) {
        if (/^sb-[a-z0-9]+-auth-token$/.test(storage.key(i) || "")) return true;
      }
    } catch {
      // 無痕模式等
    }
    return false;
  }

  /**
   * 實際套用的版面：新版的畫面還沒準備好就用舊版；
   * waiting（一打開就記住新版、頁面還在載入）時先用新版的「讀取中…」，不先閃出舊版。
   */
  function effectiveLayout(wanted, rendererReady, waiting = false) {
    return wanted === V2 && (rendererReady || waiting) ? V2 : V1;
  }

  // ---------- 瀏覽器 ----------

  let wanted = V1;
  let renderer = null;
  let waiting = false;

  function apply(win) {
    const layout = effectiveLayout(wanted, renderer !== null, waiting);
    const root = win.document.documentElement;
    if (root.getAttribute("data-layout") !== layout) root.setAttribute("data-layout", layout);
    win.document.dispatchEvent(new win.CustomEvent("fx:layout", { detail: { layout } }));
    return layout;
  }

  function start(win) {
    const forced = forcedOldLayout(win.location && win.location.search);
    if (hasSessionHint(win.localStorage)) win.document.documentElement.setAttribute("data-signed-in", "true");
    if (forced) writeRemembered(win.localStorage, false); // ?layout=v1：忘掉這台裝置記住的新版
    // V1：部署時標在 index.html 的公開開關（第一次造訪也能在 <head> 就決定），或這台裝置上次讀到的
    const marked = win.document.documentElement.getAttribute("data-layout-public") === V2;
    const state = { loggedIn: false, flagOn: false, publicOn: marked || readPublic(win.localStorage) };
    const decide = () => decideLayout({ ...state, remembered: readRemembered(win.localStorage) });
    wanted = forced ? V1 : decide();
    waiting = wanted === V2;
    apply(win);
    if (waiting && win.addEventListener) {
      // 保險：整頁載完新版還沒準備好（例如 layout2.js 載入失敗）就退回舊版，不會一直停在「讀取中…」
      win.addEventListener("load", () => {
        if (!waiting) return;
        waiting = false;
        apply(win);
      });
    }
    win.document.addEventListener("fx:flags", (event) => {
      if (forced) return; // 這次一律舊版，也不重新記住新版（下次打開才照 flag）
      const { loggedIn, flags } = event.detail || {};
      const flagOn = Boolean(flags && flags.new_layout);
      if (loggedIn) writeRemembered(win.localStorage, flagOn);
      state.loggedIn = Boolean(loggedIn);
      state.flagOn = flagOn;
      wanted = decide();
      apply(win);
    });
    // V1：data.json 的公開開關（訪客）。關掉（kill switch）時，下一次產生網站資料後訪客回到舊版
    win.document.addEventListener("fx:data", (event) => {
      const data = event.detail && event.detail.data;
      const publicOn = Boolean(data && data.public_flags && data.public_flags.new_layout === true);
      writePublic(win.localStorage, publicOn);
      if (forced || publicOn === state.publicOn) return;
      state.publicOn = publicOn;
      wanted = decide();
      if (wanted === V1) waiting = false;
      apply(win);
    });
  }

  const exported = { STORAGE_KEY, PUBLIC_KEY, hasSessionHint, readPublic, writePublic, decideLayout, forcedOldLayout, readRemembered, writeRemembered, effectiveLayout };
  if (typeof module !== "undefined" && module.exports) {
    module.exports = exported;
  } else {
    start(window);
    window.FxLayout = {
      /** 新版的畫面（layout2.js）載入後呼叫，之後才會真的切到新版 */
      register(r) {
        renderer = r;
        waiting = false;
        return apply(window);
      },
      current: () => effectiveLayout(wanted, renderer !== null, waiting),
    };
  }
})();
