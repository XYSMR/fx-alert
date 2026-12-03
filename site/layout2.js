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
    { key: "30d", tab: "30 天", label: "近 30 天", days: 30, source: "history" },
    { key: "90d", tab: "90 天", label: "近 90 天", days: 90, source: "daily" },
    { key: "1y", tab: "1 年", label: "近 1 年", days: 365, source: "daily" },
  ]);
  const DEFAULT_RANGE = "30d";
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

  /** 走勢圖標題下的一行：「近 30 天 −1.4%・最高 0.2124・最低 0.2082」 */
  function rangeSummary(points, key) {
    const range = RANGES.find((r) => r.key === key) || RANGES[1];
    if (points.length < 2) return `${range.label}資料不足`;
    const values = points.map((p) => p.v);
    const first = values[0];
    const last = values[values.length - 1];
    const pct = ((last - first) / first) * 100;
    const fmt = (n) => n.toFixed(4);
    return `${range.label} ${app.formatChange(pct)}・最高 ${fmt(Math.max(...values))}・最低 ${fmt(Math.min(...values))}`;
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
        S.data && S.data.auth !== false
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
    const y = values.length ? app.yRange(values, null, values[values.length - 1]) : { min: 0, max: 1 };
    const ctx = canvas.getContext("2d");
    const fill = ctx.createLinearGradient(0, 0, 0, canvas.clientHeight || 230);
    fill.addColorStop(0, cssVar("--blue-bg"));
    fill.addColorStop(1, cssVar("--surface"));
    if (S.chart) S.chart.destroy();
    S.chart = new window.Chart(canvas, {
      type: "line",
      data: {
        datasets: [{
          data: points.map((p) => ({ x: p.t, y: p.v })),
          borderColor: blue,
          backgroundColor: fill,
          fill: true,
          borderWidth: 2,
          tension: 0.3,
          pointRadius: (ctx2) => (ctx2.dataIndex === points.length - 1 ? 4 : 0),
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
      h("p", { class: "v2-conv-hint" }, GUEST_CONVERTER_HINT),
      h("p", { class: "v2-note" }, DISCLAIMER));
  }

  function updateConverter() {
    const input = document.getElementById("v2-twd");
    const out = document.getElementById("v2-conv-out");
    const rate = document.getElementById("v2-conv-rate");
    if (!input || !out) return;
    const m = converterModel(app.parseAmount(input.value), byCode(S.selected));
    out.textContent = m.error ? "—" : m.amount;
    rate.textContent = m.error ? m.error : m.rateLine;
  }

  // ----- 全部幣別 -----

  function renderList() {
    const rows = listRows(currencies(), S.expanded).map((c) =>
      h("li", { class: c.code === S.selected ? "v2-row is-current" : "v2-row", "data-code": c.code },
        h("button", { type: "button", class: "v2-row-main", onclick: () => select(c.code),
          "aria-current": c.code === S.selected ? "true" : null,
          "aria-label": `${c.name} ${c.code}：${c.rate}，近 30 天 ${app.formatChange(c.change_pct)}。顯示走勢和試算` },
        flag(c.code),
        h("span", { class: "v2-row-name" }, `${c.name} ${c.code}`),
        h("span", { class: "v2-row-rate" }, c.rate),
        h("span", { class: "v2-row-change" }, app.formatChange(c.change_pct))),
        h("span", { class: "v2-row-action" },
          h("button", { type: "button", class: "v2-link", onclick: login }, "設定提醒"))));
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

  // ----- 組合、切換幣別 -----

  function render() {
    const root = $v2();
    if (!root || !S.data) return;
    if (!S.selected) {
      let saved = null;
      try { saved = localStorage.getItem(CURRENCY_KEY); } catch { saved = null; }
      S.selected = initialCode(currencies(), location.hash, saved);
    }
    root.replaceChildren(
      renderHeader(),
      renderHero(),
      renderKpis(),
      h("div", { class: "v2-grid" }, renderChartCard(), renderConverter()),
      renderList(),
      renderFooter());
    S.rendered = true;
    updateConverter();
    drawChart();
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
    RANGES, HERO, KPI_COUNT, LIST_COLLAPSED, GUEST_CONVERTER_HINT, DISCLAIMER,
    decodeDaily, byPopularity, dayChangeText, sparkPoints, taipeiDate, seriesForRange, rangeSummary,
    statusView, converterModel, kpiCodes, listRows, initialCode,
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
    if (window.FxLayout) window.FxLayout.register({ render });
  }
})();
