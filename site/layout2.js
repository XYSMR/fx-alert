// 新版面（Figma v2）的畫面：訪客版・桌機（新版面 PR 2；設計見 docs/new-layout.md）。
//
// - 只在 <html data-layout="v2"> 時顯示（layout.js 決定）；舊版的畫面和程式完全不動。
// - 資料用 app.js 已經讀到的 data.json（fx:data 事件），計算沿用 app.js 的函式（formatChange、yRange、
//   converterView、parseAmount）；走勢讀 history/（7 天、30 天）和 daily/（90 天、1 年）。
// - 點常用幣別卡、點全部幣別的一列、試算的外幣選單：三者同步切換走勢圖和試算的幣別（決定 4）。
// - 漲跌一律灰色，▲▼ 只表示方向；常用幣別卡比的是「較前一營業日」（決定 9）。
// - 登入版（我的換匯計畫、到價提醒、通知設定）在新版面 PR 3。
"use strict";

(function () {
  const app = typeof module !== "undefined" && module.exports ? require("./app.js") : window;

  const DAY = 24 * 3600 * 1000;
  const KPI_COUNT = 4;
  const LIST_COLLAPSED = 6;
  const CURRENCY_KEY = "fx-alert.currency"; // 和舊版共用：切換版面時記得同一個幣別
  const RANGES = Object.freeze([
    { key: "7d", tab: "7 天", label: "近 7 天", days: 7, source: "history" },
    { key: "30d", tab: "30 天", label: "近 30 天", days: 30, source: "daily" },
    { key: "90d", tab: "90 天", label: "近 90 天", days: 90, source: "daily" },
    { key: "1y", tab: "1 年", label: "近 1 年", days: 365, source: "daily" },
  ]);
  const DEFAULT_RANGE = "30d";
  // 資料來源：7 天用每 30 分鐘的牌告（history/），30 天以上用每個營業日的收盤價（daily/）。
  // 走勢圖、標題下的「變動・最高・最低」、全部幣別的「30 天變動」都從同一份資料、同一個函式算。
  // 沒有資料的期間要斷開，不畫成一條斜線：
  //   牌告：兩筆相隔超過 3 小時（11/14 起 24 小時檢查，正常不會超過 30 分鐘）
  //   收盤價：兩個收盤價相隔超過 4 天（週末是 3 天；連假或我們漏記才會超過）
  const GAP_MS = Object.freeze({ history: 3 * 3600 * 1000, daily: 4 * DAY });
  const HERO = Object.freeze({
    title: "出國換外幣，不用每天盯匯率",
    // 決定 8：用「出發前的提醒日」，用語保持中性
    text: "輸入出發日和要換的金額，價格是近 30 天較低時、出發前的提醒日，寄 Email 或推播提醒你。",
    cta: "建立換匯計畫",
    ctaNote: "免費・用 Google 登入",
  });
  const GUEST_CONVERTER_HINT = "登入並設定目標價後，這裡會顯示「等到目標價可以多換多少」。";
  const DISCLAIMER = "※ 僅供參考。實際金額依銀行鈔票面額與手續費而定。";

  // ---------- 純函式（site/tests/layout2.test.js） ----------

  /** daily/<幣別>.json（compact_daily）→ [["2025-12-04", "0.2085"], ...] */
  function decodeDaily(obj) {
    if (!obj || !obj.start || !Array.isArray(obj.dd) || !Array.isArray(obj.v)) return [];
    const out = [];
    let t = Date.parse(`${obj.start}T00:00:00Z`);
    for (let i = 0; i < obj.dd.length && i < obj.v.length; i += 1) {
      t += obj.dd[i] * DAY;
      out.push([new Date(t).toISOString().slice(0, 10), (obj.v[i] / 10000).toFixed(4)]);
    }
    return out;
  }

  /** 依「常用」排序（popular_rank 小的在前，沒有排名的照兆豐牌告順序排在後面） */
  function byPopularity(list) {
    const rank = (c) => (Number.isFinite(c.popular_rank) ? c.popular_rank : 1000 + (c.sort_order ?? 0));
    return [...list].sort((a, b) => rank(a) - rank(b));
  }

  /** 常用幣別卡的漲跌：灰色 ▲▼ ＋「較前一營業日」（決定 9：不寫「今天」） */
  function dayChangeText(pct) {
    if (!Number.isFinite(pct)) return "— 較前一營業日";
    const digits = Math.abs(pct) < 0.1 ? 2 : 1;
    const text = Math.abs(pct).toFixed(digits);
    if (Number(text) === 0) return "— 持平・較前一營業日";
    return `${pct > 0 ? "▲" : "▼"} ${text}% 較前一營業日`;
  }

  /** 迷你走勢線：值 → SVG polyline 的 points（寬 w、高 h，上下留 pad） */
  function sparkPoints(values, w = 80, h = 28, pad = 2) {
    const v = values.map(Number).filter(Number.isFinite);
    if (v.length < 2) return "";
    const min = Math.min(...v);
    const max = Math.max(...v);
    const span = max - min;
    return v
      .map((x, i) => {
        const px = (i / (v.length - 1)) * w;
        const py = span === 0 ? h / 2 : pad + (1 - (x - min) / span) * (h - pad * 2);
        return `${px.toFixed(1)},${py.toFixed(1)}`;
      })
      .join(" ");
  }

  /** 台灣時間的日期（YYYY-MM-DD） */
  function taipeiDate(ms) {
    return new Date(ms + 8 * 3600 * 1000).toISOString().slice(0, 10);
  }

  /**
   * 走勢圖這個區間要畫的點 [{t, v}]：
   *   7 天、30 天：history（每次檢查的牌告）
   *   90 天、1 年：daily（每個營業日的收盤價），最後補上現價（今天還沒收盤時）
   */
  function seriesForRange(key, { history = [], daily = [], rate = null, rateAt = null }, nowMs) {
    const range = RANGES.find((r) => r.key === key) || RANGES[1];
    const from = nowMs - range.days * DAY;
    if (range.source === "history") {
      return history
        .map(([iso, r]) => ({ t: Date.parse(iso), v: Number(r) }))
        .filter((p) => p.t >= from && Number.isFinite(p.v));
    }
    const fromDate = taipeiDate(from);
    const points = daily
      .filter(([d]) => d >= fromDate)
      .map(([d, r]) => ({ t: Date.parse(`${d}T16:00:00+08:00`), v: Number(r), day: d }));
    if (rate !== null && rateAt) {
      const t = Date.parse(rateAt);
      const last = points[points.length - 1];
      if (!last || taipeiDate(t) > last.day) points.push({ t, v: Number(rate), day: taipeiDate(t) });
    }
    return points.map(({ t, v }) => ({ t, v }));
  }

  /** 相隔超過 maxGapMs 的兩點之間插一個空值（Chart.js spanGaps: false 會在那裡斷開） */
  function insertGaps(points, maxGapMs) {
    const out = [];
    for (let i = 0; i < points.length; i += 1) {
      if (i > 0 && points[i].t - points[i - 1].t > maxGapMs) {
        out.push({ t: (points[i].t + points[i - 1].t) / 2, v: null });
      }
      out.push(points[i]);
    }
    return out;
  }

  /** 這段期間的變動 %：第一點 → 最後一點（走勢圖標題和全部幣別共用） */
  function rangeChangePct(points) {
    const v = points.map((p) => p.v).filter((x) => x !== null && Number.isFinite(x));
    if (v.length < 2) return null;
    return ((v[v.length - 1] - v[0]) / v[0]) * 100;
  }

  /** 走勢圖標題下的一行：「近 30 天 −1.4%・最高 0.2124・最低 0.2082」 */
  function rangeSummary(points, key) {
    const range = RANGES.find((r) => r.key === key) || RANGES[1];
    if (points.length < 2) return `${range.label}資料不足`;
    const values = points.map((p) => p.v);
    const fmt = (n) => n.toFixed(4);
    return `${range.label} ${app.formatChange(rangeChangePct(points))}・最高 ${fmt(Math.max(...values))}・最低 ${fmt(Math.min(...values))}`;
  }

  /** 頁首的資料狀態：app.js statusLine() 的結果 → 精簡文字（拿掉 ✓⚠✕ 和「（5 分鐘前）」） */
  function statusView(s) {
    if (!s) return { tone: "idle", text: "讀取中…" };
    const text = String(s.text || "")
      .replace(/^[✓⚠✕]\s*/, "")
      .replace(/（[^（）]*）$/, "")
      .trim();
    const tone = { ok: "ok", warn: "warn", bad: "error" }[s.tone] || "idle";
    return { tone, text };
  }

  /** 試算：台幣 → 這個幣別約可換到多少（沿用 app.js 的 converterView） */
  function converterModel(twd, c) {
    if (!c) return { error: "還沒有匯率資料，暫時無法試算" };
    const v = app.converterView(twd, c.rate, null, c.name);
    if (v.error) return { error: v.error };
    return { amount: new Intl.NumberFormat("zh-TW").format(v.nowAmount), rateLine: `↓ 匯率 ${c.rate}` };
  }

  /** 常用幣別卡上的幣別（常用排序前 4 種） */
  function kpiCodes(currencies) {
    return byPopularity(currencies).slice(0, KPI_COUNT).map((c) => c.code);
  }

  /**
   * 全部幣別：
   *   收起：跳過常用幣別卡上已有的 4 種，從下一個常用幣別開始列 6 種
   *   展開：全部（含卡片上的），照常用排序，每個幣別都找得到「設定提醒」
   */
  function listRows(currencies, expanded) {
    const sorted = byPopularity(currencies);
    if (expanded) return sorted;
    const onCards = new Set(kpiCodes(currencies));
    return sorted.filter((c) => !onCards.has(c.code)).slice(0, LIST_COLLAPSED);
  }

  /** 一開始選哪個幣別：網址 #JPY → 上次選的 → 最常用的 */
  function initialCode(currencies, hash, saved) {
    const codes = new Set(currencies.map((c) => c.code));
    const fromHash = String(hash || "").replace(/^#/, "").toUpperCase();
    if (codes.has(fromHash)) return fromHash;
    if (codes.has(saved)) return saved;
    return byPopularity(currencies)[0]?.code ?? null;
  }

  // ---------- 純函式：登入版（新版面 PR 3a） ----------

  const TRIP_STEP_LABELS = ["可以考慮分批換的提醒", "最後換匯提醒", "出發前提醒"];
  const TRIP_NOTE = "※ 僅供參考，不保證未來匯率走勢。實際匯率以兆豐銀行公告為準。";
  const ADD_TRIP_TEXT = "輸入出發日和金額，系統依近 30 天價格和距離出發的天數寄提醒";

  /** "2027-01-17" → "1/17" */
  function monthDay(iso) {
    const [, m, d] = String(iso).split("-").map(Number);
    return `${m}/${d}`;
  }

  /** 旅程卡標題：「釜山之旅・韓元」；沒取名就只有幣別名稱 */
  function tripTitle(trip, curName) {
    return trip.name ? `${trip.name}・${curName}` : curName;
  }

  /**
   * 旅程卡要顯示的內容（數字都從 trips.js 的同一套函式算，lib = FxTrips.lib）。
   *   sub：「1/17 出發・距離出發 45 天」
   *   next：還沒到的固定提醒日「12/11 可以考慮分批換的提醒・12/23 最後換匯提醒」
   */
  function tripCardModel(trip, { today, cal, currency, lib }) {
    const curName = currency ? currency.name : trip.currency;
    const p = lib.progress(trip);
    const departed = trip.departure <= today;
    const days = lib.daysBetween(today, trip.departure);
    const sub = departed
      ? `${monthDay(trip.departure)} 出發・已出發`
      : `${monthDay(trip.departure)} 出發・距離出發 ${days} 天`;
    const rate = currency ? currency.rate : null;
    let remainingLine;
    if (p.done) remainingLine = "已經換完";
    else {
      const twd = lib.estimateTwd(p.remaining, rate);
      remainingLine = twd
        ? `還剩約 ${twd} 台幣（現價 ${rate}）`
        : `還剩 ${lib.formatAmount(p.remaining)} ${curName}`;
    }
    let next = null;
    if (!departed && !p.done) {
      const createdOn = String(trip.created_at ?? today).slice(0, 10);
      const steps = lib.milestones(lib.schedule(trip.departure, cal), today, createdOn)
        .map((m, i) => ({ ...m, label: TRIP_STEP_LABELS[i] }))
        .filter((m) => m.state === "next" || m.state === "today");
      next = steps.length
        ? steps.map((m) => `${monthDay(m.date)}${m.state === "today" ? "（今天）" : ""} ${m.label}`).join("・")
        : "固定的提醒日都已經過了";
    }
    return {
      title: tripTitle(trip, curName),
      sub,
      exchanged: lib.formatAmount(p.exchanged),
      amountLine: `/ ${lib.formatAmount(p.amount)} ${curName}已換`,
      pct: p.pct,
      pctText: `${Number.isInteger(p.pct) ? p.pct : p.pct.toFixed(1)}%`,
      remainingLine,
      next,
      departed,
      done: p.done,
    };
  }

  /** 這個幣別的到價提醒目標（只算啟用中的）；沒有回傳 null */
  function targetOf(rules, code) {
    const r = (rules || []).find((x) => x.currency === code && x.enabled !== false);
    if (!r || r.target === null || r.target === undefined) return null;
    const n = Number(r.target);
    return Number.isFinite(n) && n > 0 ? n : null;
  }

  /** 目標價顯示的位數和現價一樣（現價 0.2084 → 目標 0.2050） */
  function formatTarget(target, rate) {
    const decimals = String(rate ?? "").split(".")[1]?.length ?? 4;
    return Number(target).toFixed(Math.max(decimals, 4));
  }

  /**
   * 試算的目標價一行（只描述金額，用語中性）：
   *   目標比現價低：「等到你的目標 0.2050：約 48,780 日圓（多約 933 日圓）」
   *   現價已經在目標以下：「你的目標 0.2100：約 47,619 日圓（現價已在目標以下）」
   */
  function targetLine(twd, rate, target, name) {
    if (target === null || twd === null || !(Number(rate) > 0)) return null;
    const fmt = new Intl.NumberFormat("zh-TW");
    const t = formatTarget(target, rate);
    const atTarget = Math.round(twd / target);
    const now = Math.round(twd / Number(rate));
    if (target < Number(rate)) {
      return `等到你的目標 ${t}：約 ${fmt.format(atTarget)} ${name}（多約 ${fmt.format(atTarget - now)} ${name}）`;
    }
    return `你的目標 ${t}：約 ${fmt.format(atTarget)} ${name}（現價已在目標以下）`;
  }

  // ---------- 瀏覽器 ----------

  const S = {
    data: null,
    base: null,
    nowMs: Date.now(),
    status: null,
    selected: null,
    range: DEFAULT_RANGE,
    expanded: false,
    rendered: false,
    cache: new Map(), // url → 解碼後的資料
    me: { loggedIn: false }, // fx:session（account.js）：登入狀態、email、到價提醒、trip_plan
    trips: null, // { trips, exchanges, notices }；null = 還沒讀
    tripsError: null,
    tripUi: { adding: false, editing: null, recording: null, confirm: null, records: new Set() },
    tripStatus: null, // { text, tone }
    chart: null,
    drawToken: 0,
  };

  const h = (tag, attrs = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === false || v === null || v === undefined) continue;
      if (k === "class") node.className = v;
      else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v === true ? "" : v);
    }
    node.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
    return node;
  };

  const $v2 = () => document.getElementById("v2");
  const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const currencies = () => (S.data ? S.data.currencies.filter((c) => c.rate !== null) : []);
  const byCode = (code) => currencies().find((c) => c.code === code) || null;

  function flag(code) {
    return h("span", { class: "v2-flag" }, h("img", { src: `flags/${code}.svg`, alt: "", width: "36", height: "36" }));
  }

  function login() {
    if (window.FxAccount && window.FxAccount.login) window.FxAccount.login();
  }

  async function loadJson(url) {
    if (!url) return null;
    if (S.cache.has(url)) return S.cache.get(url);
    const res = await fetch(new URL(url, S.base), { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    S.cache.set(url, json);
    return json;
  }

  const historyOf = async (c) => app.decodeHistory(await loadJson(c.history_url));
  const dailyOf = async (c) => decodeDaily(await loadJson(c.daily_url));

  // ----- 頁首 -----

  function renderHeader() {
    const s = statusView(S.status);
    const live = h("span", { class: "v2-live", id: "v2-live", "data-tone": s.tone, role: "status" }, s.text);
    return h("header", { class: "v2-header" },
      h("div", { class: "v2-brand" },
        h("h1", { class: "v2-brand-name" }, "FX Alert"),
        h("p", { class: "v2-sub v2-brand-sub" }, "兆豐銀行現鈔匯率・出國換匯提醒")),
      h("div", { class: "v2-header-right" },
        live,
        S.me.loggedIn
          ? h("span", { class: "v2-who", title: S.me.email }, S.me.email)
          : null,
        S.me.loggedIn
          ? h("button", { type: "button", class: "v2-link", onclick: () => window.FxAccount?.logout() }, "登出")
          : S.data && S.data.auth !== false
            ? h("button", { type: "button", class: "v2-btn", onclick: login }, "用 Google 登入")
            : null));
  }

  function renderHero() {
    return h("section", { class: "v2-hero", "aria-labelledby": "v2-hero-title" },
      h("div", { class: "v2-hero-text" },
        h("h2", { id: "v2-hero-title", class: "v2-hero-title" }, HERO.title),
        h("p", { class: "v2-hero-desc" }, HERO.text)),
      h("div", { class: "v2-hero-cta" },
        h("button", { type: "button", class: "v2-btn v2-btn--white", onclick: login }, HERO.cta),
        h("p", { class: "v2-hero-note" }, HERO.ctaNote)));
  }

  // ----- 常用幣別卡 -----

  function kpiCard(c) {
    const spark = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    spark.setAttribute("class", "v2-kpi-spark");
    spark.setAttribute("viewBox", "0 0 80 28");
    spark.setAttribute("aria-hidden", "true");
    const line = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
    line.setAttribute("fill", "none");
    line.setAttribute("stroke-width", "1.5");
    line.setAttribute("class", "v2-spark-line");
    spark.append(line);
    // 近 30 天的收盤價；讀到之後再畫（失敗就留空，不影響其他內容）
    dailyOf(c).then((daily) => {
      const since = taipeiDate(S.nowMs - 30 * DAY);
      line.setAttribute("points", sparkPoints(daily.filter(([d]) => d >= since).map(([, r]) => r).concat([c.rate])));
    }).catch(() => {});
    return h("button", {
      type: "button",
      class: "v2-card v2-kpi",
      "data-code": c.code,
      "aria-pressed": String(c.code === S.selected),
      "aria-label": `${c.name} ${c.code}：${c.rate}，${dayChangeText(c.day_change_pct)}。顯示走勢和試算`,
      onclick: () => select(c.code),
    },
    h("span", { class: "v2-kpi-top" }, flag(c.code), h("span", { class: "v2-kpi-name" }, `${c.name} ${c.code}`)),
    h("span", { class: "v2-kpi-rate" }, c.rate),
    h("span", { class: "v2-kpi-bottom" }, h("span", { class: "v2-change" }, dayChangeText(c.day_change_pct)), spark));
  }

  function renderKpis() {
    return h("section", { class: "v2-kpis", "aria-label": "常用幣別" },
      ...kpiCodes(currencies()).map(byCode).map(kpiCard));
  }

  // ----- 走勢圖 -----

  function renderChartCard() {
    const tabs = h("div", { class: "v2-tabs", role: "tablist", "aria-label": "走勢期間" },
      ...RANGES.map((r) => h("button", {
        type: "button",
        class: "v2-tab",
        role: "tab",
        "data-range": r.key,
        "aria-selected": String(r.key === S.range),
        onclick: () => {
          S.range = r.key;
          for (const b of tabs.children) b.setAttribute("aria-selected", String(b.dataset.range === r.key));
          drawChart();
        },
      }, r.tab)));
    return h("section", { class: "v2-card v2-chart", "aria-labelledby": "v2-chart-title" },
      h("div", { class: "v2-card-head" },
        h("div", {},
          h("h2", { class: "v2-title", id: "v2-chart-title" }, "走勢"),
          h("p", { class: "v2-sub", id: "v2-chart-summary" }, "讀取中…")),
        tabs),
      h("div", { class: "v2-chart-box" }, h("canvas", { id: "v2-chart-canvas", role: "img", "aria-label": "走勢圖" })));
  }

  async function drawChart() {
    const c = byCode(S.selected);
    const token = ++S.drawToken;
    const title = document.getElementById("v2-chart-title");
    const summary = document.getElementById("v2-chart-summary");
    if (!c || !title) return;
    title.textContent = `${c.name}走勢`;
    const range = RANGES.find((r) => r.key === S.range);
    let points;
    try {
      const raw = range.source === "history"
        ? { history: await historyOf(c) }
        : { daily: await dailyOf(c), rate: c.rate, rateAt: c.rate_at };
      points = seriesForRange(S.range, raw, S.nowMs);
    } catch {
      summary.textContent = "讀不到走勢資料，請重新整理";
      return;
    }
    if (token !== S.drawToken) return; // 期間已經換了
    summary.textContent = rangeSummary(points, S.range);
    const canvas = document.getElementById("v2-chart-canvas");
    if (!window.Chart || !canvas) return;
    const blue = cssVar("--blue");
    const muted = cssVar("--muted");
    const border = cssVar("--border");
    const values = points.map((p) => p.v);
    // 登入後畫自己的目標價（靜態虛線；拖拉調整在 Demo 之後）
    const target = S.me.loggedIn ? targetOf(S.me.rules, c.code) : null;
    const y = values.length ? app.yRange(values, target, values[values.length - 1]) : { min: 0, max: 1 };
    canvas.setAttribute("aria-label", target === null
      ? `${c.name}走勢圖`
      : `${c.name}走勢圖，虛線是你的目標 ${formatTarget(target, c.rate)}`);
    const ctx = canvas.getContext("2d");
    const fill = ctx.createLinearGradient(0, 0, 0, canvas.clientHeight || 230);
    fill.addColorStop(0, cssVar("--blue-bg"));
    fill.addColorStop(1, cssVar("--surface"));
    if (S.chart) S.chart.destroy();
    S.chart = new window.Chart(canvas, {
      type: "line",
      plugins: target === null ? [] : [targetLinePlugin(target, `你的目標 ${formatTarget(target, c.rate)}`)],
      data: {
        datasets: [{
          data: insertGaps(points, GAP_MS[range.source]).map((p) => ({ x: p.t, y: p.v })),
          spanGaps: false,
          borderColor: blue,
          backgroundColor: fill,
          fill: true,
          borderWidth: 2,
          tension: 0.3,
          pointRadius: (ctx2) => (ctx2.dataIndex === ctx2.dataset.data.length - 1 ? 4 : 0),
          pointBackgroundColor: blue,
          pointHoverRadius: 4,
        }],
      },
      options: {
        maintainAspectRatio: false,
        animation: false,
        interaction: { mode: "nearest", axis: "x", intersect: false },
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              title: (items) => app.formatTime(new Date(items[0].parsed.x).toISOString()),
              label: (item) => item.parsed.y.toFixed(4),
            },
          },
        },
        scales: {
          x: {
            type: "linear",
            min: points.length ? points[0].t : undefined,
            max: points.length ? points[points.length - 1].t : undefined,
            grid: { display: false },
            border: { display: false },
            // 頭尾和中間平均 5 個日期（設計稿：11/03、11/10…12/01）
            afterBuildTicks: (axis) => {
              const span = axis.max - axis.min;
              axis.ticks = [0, 1, 2, 3, 4].map((i) => ({ value: axis.min + (span * i) / 4 }));
            },
            ticks: {
              color: muted,
              maxRotation: 0,
              autoSkip: false,
              callback: (v) => taipeiDate(Number(v)).slice(5).replace("-", "/"),
            },
          },
          y: {
            min: y.min,
            max: y.max,
            grid: { color: border },
            border: { display: false },
            ticks: { display: false, maxTicksLimit: 5 },
          },
        },
      },
    });
  }

  // ----- 試算 -----

  function renderConverter() {
    const initial = app.loadAmount ? app.loadAmount() : 10000;
    const input = h("input", {
      id: "v2-twd",
      class: "v2-amount",
      inputmode: "decimal",
      autocomplete: "off",
      "aria-label": "我要付多少台幣",
      value: new Intl.NumberFormat("zh-TW").format(initial),
    });
    const select = h("select", { id: "v2-currency", class: "v2-currency-select", "aria-label": "要換的外幣" },
      ...byPopularity(currencies()).map((c) => h("option", { value: c.code }, c.code)));
    select.value = S.selected;
    select.addEventListener("change", () => select && selectCode(select.value));
    input.addEventListener("input", () => updateConverter());
    input.addEventListener("blur", () => {
      const n = app.parseAmount(input.value);
      if (n !== null) {
        input.value = new Intl.NumberFormat("zh-TW").format(n);
        if (app.saveAmount) app.saveAmount(n);
      }
    });
    return h("section", { class: "v2-card v2-converter", "aria-labelledby": "v2-conv-title" },
      h("h2", { class: "v2-title", id: "v2-conv-title" }, "換匯試算"),
      h("div", { class: "v2-conv-box" },
        h("label", { class: "v2-conv-label", for: "v2-twd" }, "我要付"),
        // 決定 5：台幣固定，不放 ▾
        h("div", { class: "v2-conv-row" }, h("span", { class: "v2-currency-pill" }, "TWD"), input)),
      h("p", { class: "v2-conv-rate", id: "v2-conv-rate" }, ""),
      h("div", { class: "v2-conv-box v2-conv-box--result" },
        h("p", { class: "v2-conv-label" }, "約可換到"),
        h("div", { class: "v2-conv-row" },
          select,
          h("output", { class: "v2-amount", id: "v2-conv-out", for: "v2-twd v2-currency", "aria-live": "polite" }, ""))),
      h("p", { class: S.me.loggedIn ? "v2-conv-target" : "v2-conv-hint", id: "v2-conv-target",
        hidden: S.me.loggedIn ? true : null }, S.me.loggedIn ? "" : GUEST_CONVERTER_HINT),
      h("p", { class: "v2-note" }, DISCLAIMER));
  }

  function updateConverter() {
    const input = document.getElementById("v2-twd");
    const out = document.getElementById("v2-conv-out");
    const rate = document.getElementById("v2-conv-rate");
    if (!input || !out) return;
    const c = byCode(S.selected);
    const twd = app.parseAmount(input.value);
    const m = converterModel(twd, c);
    out.textContent = m.error ? "—" : m.amount;
    rate.textContent = m.error ? m.error : m.rateLine;
    const line = document.getElementById("v2-conv-target");
    if (line && S.me.loggedIn) {
      const text = c && !m.error ? targetLine(twd, c.rate, targetOf(S.me.rules, c.code), c.name) : null;
      line.textContent = text ?? "";
      line.hidden = !text;
    }
  }

  // ----- 全部幣別 -----

  function renderList() {
    const rows = listRows(currencies(), S.expanded).map((c) =>
      h("li", { class: c.code === S.selected ? "v2-row is-current" : "v2-row", "data-code": c.code },
        h("button", { type: "button", class: "v2-row-main", onclick: () => select(c.code),
          "aria-current": c.code === S.selected ? "true" : null,
          "aria-label": `${c.name} ${c.code}：${c.rate}。顯示走勢和試算` },
        flag(c.code),
        h("span", { class: "v2-row-name" }, `${c.name} ${c.code}`),
        h("span", { class: "v2-row-rate" }, c.rate),
        listChange(c)),
        h("span", { class: "v2-row-action" },
          // 登入後的「設定提醒」在新版面 PR 3b（原地新增到價提醒）
          S.me.loggedIn ? null : h("button", { type: "button", class: "v2-link", onclick: login }, "設定提醒"))));
    const total = currencies().length;
    const unsupported = Array.isArray(S.data.unsupported) ? S.data.unsupported : [];
    return h("section", { class: "v2-card v2-list", id: "v2-list", "aria-labelledby": "v2-list-title" },
      h("div", { class: "v2-card-head v2-list-head" },
        h("h2", { class: "v2-title", id: "v2-list-title" }, "全部幣別"),
        h("p", { class: "v2-sub" }, "現金賣出・30 天變動")),
      h("ul", { class: "v2-rows" }, ...rows),
      total > LIST_COLLAPSED
        ? h("p", { class: "v2-list-more" },
          h("button", { type: "button", class: "v2-link", "aria-expanded": String(S.expanded), onclick: () => {
            S.expanded = !S.expanded;
            document.getElementById("v2-list").replaceWith(renderList());
          } }, S.expanded ? "收起 ▴" : `看全部 ${total} 種幣別 ▾`))
        : null,
      unsupported.length
        ? h("p", { class: "v2-note" }, `※ ${unsupported.map((u) => u.name).join("、")}兆豐只提供即期匯率，不支援`)
        : null);
  }

  /**
   * 全部幣別的「30 天變動」：和走勢圖 30 天同一份資料（收盤價＋現價）、同一個函式（rangeChangePct），
   * 讀到之前顯示「…」。
   */
  function listChange(c) {
    const span = h("span", { class: "v2-row-change", "aria-label": "近 30 天變動讀取中" }, "…");
    dailyOf(c).then((daily) => {
      const pct = rangeChangePct(seriesForRange("30d", { daily, rate: c.rate, rateAt: c.rate_at }, S.nowMs));
      span.textContent = app.formatChange(pct);
      span.setAttribute("aria-label", `近 30 天 ${app.formatChange(pct)}`);
    }).catch(() => {
      span.textContent = "—";
      span.setAttribute("aria-label", "近 30 天變動讀不到");
    });
    return span;
  }

  // ----- 頁尾 -----

  function renderFooter() {
    const help = h("p", { class: "v2-note v2-install-help", id: "v2-install-help", hidden: true },
      window.FxPwa && window.FxPwa.installHint && window.FxPwa.installHint() === "ios"
        ? "iPhone／iPad：用 Safari 點「分享」→「加入主畫面」，之後從主畫面的 FX Alert 圖示打開。"
        : "Android 或電腦：在瀏覽器選單裡選「安裝應用程式」或「加到主畫面」。");
    const installed = window.FxPwa && window.FxPwa.installHint && window.FxPwa.installHint() === null;
    return h("footer", { class: "v2-footer" },
      h("div", { class: "v2-footer-links" },
        installed ? null : h("button", { type: "button", class: "v2-link", "aria-controls": "v2-install-help",
          onclick: (e) => {
            help.hidden = !help.hidden;
            e.currentTarget.setAttribute("aria-expanded", String(!help.hidden));
          } }, "加到手機主畫面"),
        S.data.repo_url ? h("a", { class: "v2-link", href: S.data.repo_url, target: "_blank", rel: "noopener" }, "原始碼") : null,
        h("a", { class: "v2-link", href: "privacy.html" }, "隱私說明"),
        h("span", { class: "v2-note" }, "匯率資料來源：兆豐銀行")),
      help);
  }

  // ----- 走勢圖的目標虛線（Chart.js plugin；顏色從 CSS 變數讀） -----

  function targetLinePlugin(target, label) {
    return {
      id: "v2Target",
      afterDatasetsDraw(chart) {
        const { ctx, chartArea, scales } = chart;
        const y = scales.y.getPixelForValue(target);
        if (!(y >= chartArea.top && y <= chartArea.bottom)) return;
        const orange = cssVar("--orange");
        ctx.save();
        ctx.strokeStyle = orange;
        ctx.lineWidth = 1.5;
        ctx.setLineDash([6, 4]);
        ctx.beginPath();
        ctx.moveTo(chartArea.left, y);
        ctx.lineTo(chartArea.right, y);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.font = `700 12px ${getComputedStyle(document.body).fontFamily}`;
        const w = ctx.measureText(label).width + 16;
        const x = chartArea.left + 8;
        const top = y - 26 < chartArea.top ? y + 6 : y - 26;
        ctx.fillStyle = cssVar("--orange-bg");
        ctx.beginPath();
        ctx.roundRect(x, top, w, 20, 6);
        ctx.fill();
        ctx.fillStyle = orange;
        ctx.textBaseline = "middle";
        ctx.fillText(label, x + 8, top + 10);
        ctx.restore();
      },
    };
  }

  // ----- 我的換匯計畫（登入版，新版面 PR 3a） -----
  // 讀寫都經過 store.js（和舊版同一套）；提醒日期、金額、驗證用 trips.js 的 lib（同一份純函式）。
  // 新增、編輯、記錄換匯都在原地展開（決定 7）；刪除也在原地確認，不跳瀏覽器視窗。

  const tripLib = () => (window.FxTrips && window.FxTrips.lib) || null;
  const tripCal = () => {
    const lib = tripLib();
    return lib.makeCalendar(window.FxAccount?.calendar ? window.FxAccount.calendar() : null);
  };

  async function loadTripsData(message = null, tone = "ok") {
    const client = window.FxAccount?.client ? window.FxAccount.client() : null;
    if (!client || !window.FxStore || !tripLib()) return;
    const email = S.me.email;
    try {
      const data = await window.FxStore.loadTrips(client);
      if (S.me.email !== email) return; // 讀到一半換人了
      S.trips = data;
      S.tripsError = null;
    } catch (err) {
      if (S.me.email !== email) return;
      S.trips = { trips: [], exchanges: [], notices: [] };
      S.tripsError = tripLib().tablesMissing(err) ? "missing" : "error";
    }
    if (message) S.tripStatus = { text: message, tone };
    redrawTrips();
  }

  function redrawTrips() {
    const old = document.getElementById("v2-trips");
    if (old) old.replaceWith(renderTripsSection());
  }

  function tripSay(text, tone = "error") {
    S.tripStatus = { text, tone };
    const box = document.getElementById("v2-trips-status");
    if (box) {
      box.textContent = text;
      box.setAttribute("data-tone", tone);
      box.hidden = false;
    }
  }

  /** 寫入一筆：成功就重新讀旅程並顯示訊息，失敗顯示原因（tripErrorMessage，和舊版一樣） */
  async function tripWrite(run, okText, after = () => {}) {
    const client = window.FxAccount?.client ? window.FxAccount.client() : null;
    if (!client) return tripSay("登入已失效，請重新登入");
    const { error } = await run(client);
    if (error) return tripSay(tripLib().tripErrorMessage(error));
    after();
    await loadTripsData(okText, "ok");
  }

  function field(label, input) {
    return h("label", { class: "v2-field" }, h("span", { class: "v2-field-label" }, label), input);
  }

  function currencyOptions() {
    const popular = byPopularity(currencies());
    return popular.map((c) => h("option", { value: c.code }, `${c.name} ${c.code}`));
  }

  function addTripCard(today) {
    const lib = tripLib();
    if (!S.tripUi.adding) {
      return h("button", { type: "button", class: "v2-trip-add", onclick: () => {
        S.tripUi.adding = true;
        redrawTrips();
        document.getElementById("v2-trip-currency")?.focus();
      } },
      h("span", { class: "v2-trip-add-plus", "aria-hidden": "true" }, "＋"),
      h("span", { class: "v2-trip-add-title" }, "新增旅程"),
      h("span", { class: "v2-trip-add-text" }, ADD_TRIP_TEXT));
    }
    const select = h("select", { id: "v2-trip-currency", class: "v2-input" }, ...currencyOptions());
    select.value = S.selected && byCode(S.selected) ? S.selected : select.value;
    const dep = h("input", { type: "date", class: "v2-input", min: lib.addDays(today, 1), max: lib.addDays(today, 365) }); // 不用 required：錯誤統一顯示在區塊的訊息列
    const amount = h("input", { type: "text", inputmode: "decimal", autocomplete: "off", class: "v2-input", placeholder: "例如 50000" });
    const name = h("input", { type: "text", autocomplete: "off", maxlength: "30", class: "v2-input", placeholder: "例如 釜山之旅" });
    const preview = h("div", { class: "v2-note v2-trip-preview", "aria-live": "polite" });
    dep.addEventListener("change", () => {
      const d = lib.validateDeparture(dep.value, today);
      if (d.error) return preview.replaceChildren();
      const [title, ...rest] = lib.previewLines(lib.schedule(d.value, tripCal()), today);
      const note = rest.pop();
      preview.replaceChildren(h("p", {}, title), h("ul", {}, ...rest.map((l) => h("li", {}, l))), h("p", {}, note));
    });
    let saving = false;
    const submit = async (event) => {
      event.preventDefault();
      if (saving) return;
      const d = lib.validateDeparture(dep.value, today);
      if (d.error) return tripSay(d.error);
      const a = lib.validateAmount(amount.value, "外幣金額");
      if (a.error) return tripSay(a.error);
      const n = lib.validateName(name.value);
      if (n.error) return tripSay(n.error);
      saving = true;
      try {
        const currency = select.value;
        await tripWrite(
          (client) => window.FxStore.createTrip(client, { currency, departure: d.value, amount: a.value, name: n.value }),
          `已建立${n.value ?? byCode(currency)?.name ?? currency}的旅程`,
          () => {
            window.FxAccount?.record("trip_created", "trip_plan"); // A10：和舊版一樣只在成功時記錄
            S.tripUi.adding = false;
          });
      } finally {
        saving = false;
      }
    };
    return h("form", { class: "v2-card v2-trip v2-trip-form", id: "v2-trip-add-form", onsubmit: submit, "aria-label": "新增旅程" },
      h("h3", { class: "v2-trip-title" }, "新增旅程"),
      h("div", { class: "v2-form-grid" },
        field("幣別", select), field("出發日", dep), field("需要的外幣金額", amount), field("名稱（可不填）", name)),
      preview,
      h("div", { class: "v2-actions" },
        h("button", { type: "submit", class: "v2-btn" }, "建立"),
        h("button", { type: "button", class: "v2-link", onclick: () => { S.tripUi.adding = false; redrawTrips(); } }, "取消")));
  }

  function confirmBox(key, text, okLabel, run) {
    if (S.tripUi.confirm !== key) return null;
    return h("div", { class: "v2-confirm", role: "alert" },
      h("p", {}, text),
      h("div", { class: "v2-actions" },
        h("button", { type: "button", class: "v2-btn v2-btn--danger", onclick: run }, okLabel),
        h("button", { type: "button", class: "v2-link", onclick: () => { S.tripUi.confirm = null; redrawTrips(); } }, "取消")));
  }

  function tripEditForm(trip) {
    const lib = tripLib();
    const amount = h("input", { type: "text", inputmode: "decimal", autocomplete: "off", class: "v2-input",
      value: lib.formatAmount(lib.amountOf(trip.amount)) });
    const name = h("input", { type: "text", autocomplete: "off", maxlength: "30", class: "v2-input", value: trip.name ?? "" });
    const save = async (event) => {
      event.preventDefault();
      const a = lib.validateAmount(amount.value, "外幣金額");
      if (a.error) return tripSay(a.error);
      const n = lib.validateName(name.value);
      if (n.error) return tripSay(n.error);
      await tripWrite((client) => window.FxStore.updateTrip(client, trip.id, { amount: a.value, name: n.value }),
        "已更新旅程", () => { S.tripUi.editing = null; });
    };
    const key = `trip-${trip.id}`;
    return h("form", { class: "v2-trip-edit", onsubmit: save, "aria-label": "編輯旅程" },
      h("div", { class: "v2-form-grid" }, field("需要的外幣金額", amount), field("名稱", name)),
      h("p", { class: "v2-note" }, "出發日和幣別不能修改（提醒日期是從出發日算的）；要改請刪除後重新建立。"),
      h("div", { class: "v2-actions" },
        h("button", { type: "submit", class: "v2-btn" }, "儲存"),
        h("button", { type: "button", class: "v2-link", onclick: () => { S.tripUi.editing = null; S.tripUi.confirm = null; redrawTrips(); } }, "取消"),
        h("button", { type: "button", class: "v2-link v2-link--danger", onclick: () => { S.tripUi.confirm = key; redrawTrips(); } }, "刪除這趟旅程")),
      confirmBox(key, "確定要刪除這趟旅程嗎？換匯紀錄和提醒紀錄會一起刪除。", "確定刪除",
        () => tripWrite((client) => window.FxStore.deleteTrip(client, trip.id), "已刪除旅程",
          () => { S.tripUi.editing = null; S.tripUi.confirm = null; })));
  }

  function exchangeForm(trip, today) {
    const lib = tripLib();
    const amount = h("input", { type: "text", inputmode: "decimal", autocomplete: "off", class: "v2-input" });
    const rate = h("input", { type: "text", inputmode: "decimal", autocomplete: "off", class: "v2-input", placeholder: "可不填" });
    const on = h("input", { type: "date", class: "v2-input", value: today, max: today });
    const curName = byCode(trip.currency)?.name ?? trip.currency;
    const submit = async (event) => {
      event.preventDefault();
      const a = lib.validateAmount(amount.value, "換了多少");
      if (a.error) return tripSay(a.error);
      const r = lib.validateRate(rate.value);
      if (r.error) return tripSay(r.error);
      await tripWrite(
        (client) => window.FxStore.addExchange(client, { tripId: trip.id, amount: a.value, rate: r.value, exchangedOn: on.value || today }),
        `已記錄換了 ${lib.formatAmount(a.cents)} ${curName}`, () => { S.tripUi.recording = null; });
    };
    return h("form", { class: "v2-trip-exchange", onsubmit: submit, "aria-label": "記錄一筆換匯" },
      h("div", { class: "v2-form-grid" }, field(`這次換了多少${curName}`, amount), field("匯率", rate), field("日期", on)),
      h("div", { class: "v2-actions" },
        h("button", { type: "submit", class: "v2-btn" }, "記錄"),
        h("button", { type: "button", class: "v2-link", onclick: () => { S.tripUi.recording = null; redrawTrips(); } }, "取消")));
  }

  function exchangeRecords(trip, readonly) {
    const lib = tripLib();
    const rows = S.trips.exchanges.filter((x) => x.trip_id === trip.id);
    if (!rows.length) return null;
    const details = h("details", { class: "v2-trip-records", open: S.tripUi.records.has(trip.id) ? true : null },
      h("summary", { class: "v2-link" }, `換匯紀錄（${rows.length} 筆）`),
      h("ul", { class: "v2-records" }, ...rows.map((x) => {
        const key = `x-${x.id}`;
        return h("li", {},
          h("span", {}, monthDay(x.exchanged_on)),
          h("span", {}, lib.formatAmount(lib.amountOf(x.amount))),
          h("span", { class: "v2-note" }, x.rate === null ? "—" : String(x.rate)),
          readonly ? null : h("button", { type: "button", class: "v2-link v2-link--danger",
            "aria-label": `刪除 ${x.exchanged_on} 的換匯紀錄`,
            onclick: () => { S.tripUi.confirm = key; redrawTrips(); } }, "刪除"),
          confirmBox(key, `刪除 ${x.exchanged_on} 換的 ${lib.formatAmount(lib.amountOf(x.amount))}？`, "確定刪除",
            () => tripWrite((client) => window.FxStore.deleteExchange(client, x.id), "已刪除換匯紀錄",
              () => { S.tripUi.confirm = null; })));
      })));
    details.addEventListener("toggle", () => {
      if (details.open) S.tripUi.records.add(trip.id);
      else S.tripUi.records.delete(trip.id);
    });
    return details;
  }

  function tripCard(trip, today, readonly) {
    const lib = tripLib();
    const m = tripCardModel(trip, { today, cal: tripCal(), currency: byCode(trip.currency), lib });
    const editing = S.tripUi.editing === trip.id && !readonly;
    const recording = S.tripUi.recording === trip.id && !readonly && !m.departed;
    return h("article", { class: "v2-card v2-trip", "data-trip": String(trip.id), "aria-labelledby": `v2-trip-${trip.id}` },
      h("div", { class: "v2-trip-head" },
        h("div", {},
          h("h3", { class: "v2-trip-title", id: `v2-trip-${trip.id}` }, m.title),
          h("p", { class: "v2-sub" }, m.sub)),
        readonly || editing ? null : h("button", { type: "button", class: "v2-link",
          "aria-label": `編輯 ${m.title}`, onclick: () => { S.tripUi.editing = trip.id; S.tripUi.confirm = null; redrawTrips(); } }, "編輯")),
      editing ? tripEditForm(trip) : null,
      h("p", { class: "v2-trip-amount" }, h("span", { class: "v2-trip-big" }, m.exchanged), " ", h("span", { class: "v2-sub" }, m.amountLine)),
      h("div", { class: "v2-progress", role: "progressbar", "aria-valuemin": "0", "aria-valuemax": "100",
        "aria-valuenow": String(m.pct), "aria-label": "已換的比例" },
      h("div", { class: "v2-progress-bar", style: `width: ${m.pct}%` })),
      h("div", { class: "v2-trip-meta" }, h("span", { class: "v2-trip-pct" }, m.pctText), h("span", { class: "v2-sub" }, m.remainingLine)),
      m.next ? h("div", { class: "v2-trip-next" }, h("p", { class: "v2-trip-next-label" }, "下一封提醒"), h("p", {}, m.next)) : null,
      recording ? exchangeForm(trip, today) : null,
      readonly || m.departed || recording || m.done ? null : h("div", { class: "v2-actions" },
        h("button", { type: "button", class: "v2-btn", onclick: () => { S.tripUi.recording = trip.id; redrawTrips(); } }, "記錄一筆換匯")),
      exchangeRecords(trip, readonly));
  }

  function renderTripsSection() {
    const lib = tripLib();
    const head = (action) => h("div", { class: "v2-section-head" },
      h("h2", { class: "v2-section-title", id: "v2-trips-title" }, "我的換匯計畫"), action);
    const status = h("p", { class: "v2-status", id: "v2-trips-status", role: "status", "aria-live": "polite",
      "data-tone": S.tripStatus?.tone ?? "ok", hidden: S.tripStatus ? null : true }, S.tripStatus?.text ?? "");
    if (!lib || S.trips === null) {
      return h("section", { class: "v2-trips", id: "v2-trips", "aria-labelledby": "v2-trips-title" },
        head(null), h("p", { class: "v2-sub" }, "讀取中…"));
    }
    if (S.tripsError === "missing") {
      return h("section", { class: "v2-trips", id: "v2-trips", hidden: true });
    }
    const today = lib.taipeiToday();
    const trips = lib.sortTrips(S.trips.trips, today); // 還沒出發的依出發日（最近的在前），已出發的放後面
    const mode = lib.tripMode(S.me.tripPlan !== false, trips.length);
    if (mode === "hidden") return h("section", { class: "v2-trips", id: "v2-trips", hidden: true });
    const readonly = mode === "readonly";
    const full = lib.upcomingCount(S.trips.trips, today) >= lib.MAX_TRIPS;
    const openAdd = () => {
      S.tripUi.adding = true;
      redrawTrips();
      document.getElementById("v2-trip-currency")?.focus();
    };
    return h("section", { class: "v2-trips", id: "v2-trips", "aria-labelledby": "v2-trips-title" },
      head(readonly || full || S.tripUi.adding ? null : h("button", { type: "button", class: "v2-link", onclick: openAdd }, "＋ 新增旅程")),
      readonly ? h("p", { class: "v2-note", role: "status" }, lib.PAUSED_TEXT) : null,
      S.tripsError === "error" ? h("p", { class: "v2-status", "data-tone": "error" }, "讀不到你的旅程，請重新整理頁面") : null,
      status,
      // 設計稿：1 個旅程＋新增卡 → 旅程卡寬、新增卡 330px；其他情況一列兩張一樣寬
      h("div", { class: trips.length === 1 && !readonly && !full && !S.tripUi.adding ? "v2-trip-grid v2-trip-grid--one" : "v2-trip-grid" },
        ...trips.map((t) => tripCard(t, today, readonly)),
        readonly ? null : full
          ? h("p", { class: "v2-trip-full v2-note" }, `最多 ${lib.MAX_TRIPS} 個旅程（出發後或刪除一趟才能再新增）`)
          : addTripCard(today)),
      h("p", { class: "v2-note" }, TRIP_NOTE));
  }

  // ----- 組合、切換幣別 -----

  function render() {
    const root = $v2();
    if (!root || !S.data) return;
    if (!S.selected) {
      let saved = null;
      try { saved = localStorage.getItem(CURRENCY_KEY); } catch { saved = null; }
      S.selected = initialCode(currencies(), location.hash, saved);
    }
    root.replaceChildren(...[
      renderHeader(),
      S.me.loggedIn ? null : renderHero(),
      S.me.loggedIn ? renderTripsSection() : null,
      renderKpis(),
      h("div", { class: "v2-grid" }, renderChartCard(), renderConverter()),
      renderList(),
      renderFooter()].filter((x) => x !== null));
    S.rendered = true;
    updateConverter();
    drawChart();
  }

  /** 登入狀態變了（account.js 的 fx:session）：換人時清掉上一個人的旅程，重畫 */
  function onSession(detail) {
    const before = S.me;
    S.me = detail && detail.loggedIn ? { ...detail, rules: detail.rules || [] } : { loggedIn: false };
    if (!S.me.loggedIn || before.email !== S.me.email) {
      S.trips = null;
      S.tripsError = null;
      S.tripStatus = null;
      S.tripUi = { adding: false, editing: null, recording: null, confirm: null, records: new Set() };
    }
    if (document.documentElement.getAttribute("data-layout") === "v2" && S.data) render();
    if (S.me.loggedIn && S.trips === null) loadTripsData();
  }

  /** 選幣別：同步常用幣別卡、全部幣別、試算選單，重畫走勢和試算 */
  function selectCode(code) {
    if (!byCode(code) || code === S.selected) return;
    S.selected = code;
    try { localStorage.setItem(CURRENCY_KEY, code); } catch { /* 寫不進去沒關係 */ }
    for (const b of document.querySelectorAll(".v2-kpi")) b.setAttribute("aria-pressed", String(b.dataset.code === code));
    for (const li of document.querySelectorAll(".v2-row")) {
      const on = li.dataset.code === code;
      li.classList.toggle("is-current", on);
      const btn = li.querySelector(".v2-row-main");
      if (on) btn.setAttribute("aria-current", "true");
      else btn.removeAttribute("aria-current");
    }
    const sel = document.getElementById("v2-currency");
    if (sel && sel.value !== code) sel.value = code;
    updateConverter();
    drawChart();
  }

  function select(code) {
    selectCode(code);
  }

  function onLayout(e) {
    if (e.detail && e.detail.layout === "v2" && !S.rendered) render();
  }

  const exported = {
    RANGES, GAP_MS, insertGaps, rangeChangePct, HERO, KPI_COUNT, LIST_COLLAPSED, GUEST_CONVERTER_HINT, DISCLAIMER,
    decodeDaily, byPopularity, dayChangeText, sparkPoints, taipeiDate, seriesForRange, rangeSummary,
    statusView, converterModel, kpiCodes, listRows, initialCode,
    TRIP_STEP_LABELS, TRIP_NOTE, ADD_TRIP_TEXT, monthDay, tripTitle, tripCardModel, targetOf, formatTarget, targetLine,
  };
  if (typeof module !== "undefined" && module.exports) {
    module.exports = exported;
  } else {
    document.addEventListener("fx:data", (e) => {
      const d = e.detail;
      S.data = { ...d.data, auth: d.auth };
      S.base = d.base;
      S.nowMs = Date.parse(d.now) || Date.now();
      if (document.documentElement.getAttribute("data-layout") === "v2") render();
    });
    document.addEventListener("fx:status", (e) => {
      S.status = e.detail;
      const live = document.getElementById("v2-live");
      if (live) {
        const s = statusView(S.status);
        live.textContent = s.text;
        live.setAttribute("data-tone", s.tone);
      }
    });
    document.addEventListener("fx:layout", onLayout);
    document.addEventListener("fx:session", (e) => onSession(e.detail));
    if (window.FxLayout) window.FxLayout.register({ render });
  }
})();
