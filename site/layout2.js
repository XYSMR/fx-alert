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
  // daily 的 4 天只在讀不到銀行營業日曆時使用（平常用 insertDailyGaps 依營業日判斷）
  const GAP_MS = Object.freeze({ history: 3 * 3600 * 1000, daily: 4 * DAY });
  const HERO = Object.freeze({
    title: "出國換外幣，不用每天盯匯率",
    // 決定 8：用「出發前的提醒日」，用語保持中性
    text: "輸入出發日和要換的金額，價格是近 30 天較低時、出發前的提醒日，寄 Email 或推播提醒你。",
    cta: "建立換匯計畫",
    ctaNote: "免費・用 Google 登入",
  });
  const GUEST_CONVERTER_HINT = "登入並設定目標價後，這裡會顯示「等到目標價可以多換多少」。";
  // PM 2026-12-03：兆豐台幣買現鈔免手續費，不寫「手續費」以免誤導
  const DISCLAIMER = "僅供參考，實際依鈔票面額計算";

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

  /**
   * 每日收盤價（daily）的斷線：兩個收盤日之間有「銀行有營業、卻沒有收盤價」的日子才斷開；
   * 週末、國定假日、連假都照常接起來（PM 2026-12-03 選 A：用銀行營業日曆判斷，不用固定天數）。
   * isBusinessDay(iso) 來自 data.json 的 bank_calendar（trips.js 的 makeCalendar，和換匯計畫同一份）。
   */
  function insertDailyGaps(points, isBusinessDay) {
    const out = [];
    for (let i = 0; i < points.length; i += 1) {
      if (i > 0 && missedBusinessDay(taipeiDate(points[i - 1].t), taipeiDate(points[i].t), isBusinessDay)) {
        out.push({ t: (points[i].t + points[i - 1].t) / 2, v: null });
      }
      out.push(points[i]);
    }
    return out;
  }

  /** from、to（不含）之間有沒有營業日 */
  function missedBusinessDay(from, to, isBusinessDay) {
    for (let ms = Date.parse(`${from}T00:00:00Z`) + DAY; ms < Date.parse(`${to}T00:00:00Z`); ms += DAY) {
      if (isBusinessDay(new Date(ms).toISOString().slice(0, 10))) return true;
    }
    return false;
  }

  /** data.json 的 bank_calendar → isBusinessDay；讀不到 trips.js 時回傳 null（退回用固定天數判斷） */
  function chartBusinessDay() {
    const lib = window.FxTrips && window.FxTrips.lib;
    if (!lib || !lib.makeCalendar || !S.data || !S.data.bank_calendar) return null;
    return lib.makeCalendar(S.data.bank_calendar).isBusinessDay;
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

  /** 手機版頁首的短狀態（設計稿 8:307「資料正常・02:05」）：拿掉日期和「更新」 */
  function shortStatusText(text) {
    return String(text || "")
      .replace(/\d{1,2}\/\d{1,2}\s+/, "")
      .replace(/\s*更新$/, "")
      .trim();
  }

  /** 走勢圖 X 軸要幾個日期：窄的圖（手機）3 個，其他 5 個 */
  function tickCount(width) {
    return width > 0 && width < 480 ? 3 : 5;
  }

  /** Y 軸刻度間距：從 yRange 的 step 開始，刻度太多就加倍（手機最多 4 個、桌機最多 6 個） */
  function yStep(y, width) {
    const most = width > 0 && width < 480 ? 4 : 6;
    let step = y.step || (y.max - y.min) / 4;
    if (!(step > 0)) return undefined;
    while ((y.max - y.min) / step + 1 > most) step *= 2;
    return Number(step.toFixed(10));
  }

  /** 試算：台幣 → 這個幣別約可換到多少（沿用 app.js 的 converterView） */
  function converterModel(twd, c) {
    if (!c) return { error: "還沒有匯率資料，暫時無法試算" };
    const v = app.converterView(twd, c.rate, null, c.name);
    if (v.error) return { error: v.error };
    // D01：寫出換算方向和單位（1 外幣要多少台幣），不只一個數字
    return { amount: new Intl.NumberFormat("zh-TW").format(v.nowAmount), rateLine: `↓ 1 ${c.name}約需 ${c.rate} 元台幣` };
  }

  /** 常用幣別卡上的幣別（常用排序前 4 種） */
  function kpiCodes(currencies) {
    return byPopularity(currencies).slice(0, KPI_COUNT).map((c) => c.code);
  }

  /**
   * 全部幣別：收起、展開都跳過常用幣別卡上已有的 4 種，照常用排序（PM 2026-12-03：兩邊順序一致，
   * 展開只會往下多出幾列，上面的列不動）。
   *   收起：前 6 種；展開：其他全部
   * 卡片上的幣別要設提醒：「我的到價提醒」的「＋ 新增提醒」可以選任何幣別。
   */
  function listRows(currencies, expanded) {
    const onCards = new Set(kpiCodes(currencies));
    const others = byPopularity(currencies).filter((c) => !onCards.has(c.code));
    return expanded ? others : others.slice(0, LIST_COLLAPSED);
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
  const TRIP_NOTE = "僅供參考，不保證未來匯率走勢"; // 「實際匯率以兆豐銀行公告為準」移到頁尾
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

  // ---------- 純函式：我的到價提醒（新版面 PR 3b） ----------

  /**
   * 到價提醒一列的狀態標籤（灰色；已到價用橘色，和舊版卡片一樣）：
   *   Email 關閉 → 「Email 已關閉」；停用 → 「已停用」；已寄過、等回升 → 「已通知」；
   *   現價已在目標以下 → 「已到價」；其他 → 「等待中」
   */
  function ruleStatus(rule, rate, profile) {
    if (profile && profile.email_enabled === false) return { text: "Email 已關閉", tone: "muted" };
    if (rule.enabled === false) return { text: "已停用", tone: "muted" };
    if (rule.state === "triggered") return { text: "已通知", tone: "muted" };
    if (rate !== null && rate !== undefined && Number(rate) <= Number(rule.target)) return { text: "已到價", tone: "reached" };
    return { text: "等待中", tone: "muted" };
  }

  /** 決定 8：「距離目標 1.9%」（現價比目標高多少，除以現價）；已在目標以下時「已在目標以下」 */
  function distanceText(rate, target) {
    const r = Number(rate);
    const t = Number(target);
    if (!(r > 0) || !(t > 0)) return "";
    if (r <= t) return "已在目標以下";
    const pct = ((r - t) / r) * 100;
    return `距離目標 ${pct < 0.1 ? pct.toFixed(2) : pct.toFixed(1)}%`;
  }

  /** 到價提醒一列：名稱、現價、目標（位數和報價一樣）、距離、狀態 */
  function ruleRowModel(rule, currency, profile) {
    const rate = currency ? currency.rate : null;
    return {
      code: rule.currency,
      name: currency ? `${currency.name} ${rule.currency}` : rule.currency,
      now: rate ? `現在 ${rate}` : "現在沒有報價",
      target: `目標 ${formatTarget(rule.target, rate)}`,
      distance: rate ? distanceText(rate, rule.target) : "",
      status: ruleStatus(rule, rate, profile),
    };
  }

  /** 到價提醒的順序：和常用幣別一樣（popular_rank），沒有排名的照牌告順序 */
  function sortRulesByPopularity(rules, currencies) {
    const rank = new Map(byPopularity(currencies).map((c, i) => [c.code, i]));
    return [...rules].sort((a, b) => (rank.get(a.currency) ?? 999) - (rank.get(b.currency) ?? 999));
  }

  // ---------- 純函式：最近的通知、通知設定（新版面 PR 3c） ----------

  const NOTICE_COLLAPSED = 5;
  const NOTICE_MAX = 20;

  /** 台灣時間「12/02 10:05」 */
  function noticeTime(iso) {
    const d = new Date(Date.parse(iso) + 8 * 3600 * 1000);
    if (Number.isNaN(d.getTime())) return "";
    const p = (n) => String(n).padStart(2, "0");
    return `${p(d.getUTCMonth() + 1)}/${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
  }

  /**
   * 到價通知（notifications）＋換匯計畫的提醒（trip_notifications）合在一起，新的在前，最多 20 筆。
   *   到價：「日圓到價　0.2101（目標 0.3）」
   *   換匯計畫：「換匯計畫・韓元　近 30 天相對低的價格」（用語和 trips.js 的 KIND_LABELS 同一份）
   */
  function noticeItems({ rules = [], trips = [], tripList = [], currencies = [], kindLabels = {}, lib }) {
    const cur = new Map(currencies.map((c) => [c.code, c]));
    const tripById = new Map(tripList.map((t) => [t.id, t]));
    const items = [];
    for (const n of rules) {
      const c = cur.get(n.currency);
      const name = c ? c.name : n.currency;
      const rate = lib.formatDec(lib.parseDec(String(n.rate)) ?? 0n, lib.decimalsOf(c ? c.rate : null));
      const target = lib.formatDec(lib.parseDec(String(n.target)) ?? 0n);
      items.push({ at: n.sent_at, when: noticeTime(n.sent_at), what: `${name}到價`, detail: `${rate}（目標 ${target}）` });
    }
    for (const n of trips) {
      const trip = tripById.get(n.trip_id);
      const code = trip ? trip.currency : null;
      const name = code ? cur.get(code)?.name ?? code : "旅程";
      const at = n.sent_at ?? `${n.sent_on}T00:00:00+08:00`;
      items.push({ at, when: n.sent_at ? noticeTime(n.sent_at) : monthDay(n.sent_on), what: `換匯計畫・${name}`,
        detail: kindLabels[n.kind] ?? n.kind });
    }
    return items.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, NOTICE_MAX);
  }

  /** 通知設定的摘要三列（設計稿 8:246）；推播 null = web_push 沒開，不顯示那一列 */
  function settingsSummary(profile, pushOn, lib) {
    const rows = [
      ["Email", profile && profile.email_enabled === false ? "已關閉" : "開啟"],
      ["通知時段", `${lib.windowLabel(lib.notifyWindow(profile))}（台灣時間）`],
    ];
    if (pushOn !== null && pushOn !== undefined) rows.push(["推播", pushOn ? "這台裝置已開啟" : "這台裝置未開啟"]);
    return rows;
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
    sessionKnown: false, // 收到 account.js 的 fx:session 了沒（介紹區要不要顯示）
    returnTo: null, // U01：從其他幣別清單選的幣別（「回到其他幣別」用）
    rendered: false,
    cache: new Map(), // url → 解碼後的資料
    me: { loggedIn: false }, // fx:session（account.js）：登入狀態、email、到價提醒、trip_plan
    trips: null, // { trips, exchanges, notices }；null = 還沒讀
    tripsError: null,
    tripUi: { adding: false, editing: null, recording: null, confirm: null, records: new Set() },
    tripStatus: null, // { text, tone }
    ruleUi: { adding: false, addCode: null, draft: null, editing: null, confirm: null, far: null },
    ruleStatus: null, // { text, tone }
    noticeAll: false,
    settingsUi: { open: false, confirm: null },
    settingsStatus: null,
    pushOn: undefined, // 這台裝置的推播：undefined = 還沒讀、null = web_push 沒開
    deleteOpen: false,
    flash: null, // 刪除帳號後的完成訊息（舊版的 notice 在新版面看不到）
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

  /** 走勢圖的點加上斷線：7 天看相隔時間；30 天以上看營業日曆（讀不到日曆才退回 4 天） */
  function chartPoints(points, source) {
    const isBusinessDay = source === "daily" ? chartBusinessDay() : null;
    return isBusinessDay ? insertDailyGaps(points, isBusinessDay) : insertGaps(points, GAP_MS[source]);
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
    // 手機版（CSS）只顯示短的那段；螢幕報讀器只讀完整的（短的 aria-hidden）
    const live = h("span", { class: "v2-live", id: "v2-live", "data-tone": s.tone, role: "status" },
      h("span", { class: "v2-live-full" }, s.text),
      h("span", { class: "v2-live-short", "aria-hidden": "true" }, shortStatusText(s.text)));
    return h("header", { class: "v2-header" },
      h("div", { class: "v2-brand" },
        // 標誌（到價線，icons/logo.svg）；寬高寫死，載入時不會位移
        h("h1", { class: "v2-brand-name" },
          h("img", { class: "v2-brand-logo", src: "icons/logo.svg", alt: "", width: "32", height: "32" }), "FX Alert"),
        h("p", { class: "v2-sub v2-brand-sub" }, "兆豐銀行現鈔匯率・出國換匯提醒")),
      h("div", { class: "v2-header-right" },
        live,
        S.me.loggedIn
          ? h("span", { class: "v2-who", title: S.me.email }, S.me.email)
          : null,
        S.me.loggedIn
          ? h("button", { type: "button", class: "v2-link", onclick: () => window.FxAccount?.logout() }, "登出")
          : S.data && S.data.auth !== false
            ? h("button", { type: "button", class: "v2-btn", onclick: login, "aria-label": "用 Google 登入" },
              h("span", { class: "v2-label-full", "aria-hidden": "true" }, "用 Google 登入"),
              h("span", { class: "v2-label-short", "aria-hidden": "true" }, "登入"))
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

  // 常用幣別卡：幣別、匯率（1 JPY = … TWD）、較前一營業日。
  // 迷你走勢線拿掉了（PM 2026-12-04：畫面擠壓時會跑出卡片；下面就有完整的走勢圖）
  function kpiCard(c) {
    return h("button", {
      type: "button",
      class: "v2-card v2-kpi",
      "data-code": c.code,
      "aria-pressed": String(c.code === S.selected),
      onclick: () => select(c.code),
    },
    h("span", { class: "v2-kpi-top" }, flag(c.code), h("span", { class: "v2-kpi-name" }, `${c.name} ${c.code}`)),
    // D01：1 JPY = 0.2088 TWD（數字照兆豐牌告的小數位數，不截斷）
    h("span", { class: "v2-kpi-rate" },
      h("span", { class: "v2-kpi-unit" }, `1 ${c.code} =`), h("span", { class: "v2-kpi-num" }, c.rate),
      h("span", { class: "v2-kpi-unit" }, "TWD")),
    h("span", { class: "v2-kpi-bottom" }, h("span", { class: "v2-change" }, dayChangeText(c.day_change_pct))),
    // 按鈕的名稱直接用畫面上的字（念出來的和看到的一樣）；按了做什麼放在看不到的補充文字
    h("span", { class: "visually-hidden" }, "。顯示走勢和試算"));
  }

  function renderKpis() {
    const cards = kpiCodes(currencies()).map(byCode).filter(Boolean);
    // 桌機一列 4 張；900px 以下 2×2（手機也是，PM 2026-12-04：不用左右滑和圓點，4 種一次看到）
    return h("section", { class: "v2-kpis", "aria-label": "常用幣別" }, ...cards.map(kpiCard));
  }


  // ----- 走勢圖 -----

  function renderChartCard() {
    // 期間切換：W3C 的分頁按鈕（Tabs）寫法。選中的那顆 tabindex 0、其他 -1（Tab 鍵只停一次）；
    // 左右方向鍵、Home、End 換期間並移動焦點（設計審查 U1，issue #88）
    const pick = (key, focus) => {
      S.range = key;
      for (const b of tabs.children) {
        const on = b.dataset.range === key;
        b.setAttribute("aria-selected", String(on));
        b.tabIndex = on ? 0 : -1;
        if (on && focus) b.focus();
      }
      drawChart();
    };
    const onKey = (event) => {
      const keys = RANGES.map((r) => r.key);
      const at = keys.indexOf(S.range);
      const next = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: keys.length - 1 }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      pick(keys[(next + keys.length) % keys.length], true);
    };
    const tabs = h("div", { class: "v2-tabs", role: "tablist", "aria-label": "走勢期間", onkeydown: onKey },
      ...RANGES.map((r) => h("button", {
        type: "button",
        class: "v2-tab",
        role: "tab",
        "data-range": r.key,
        "aria-selected": String(r.key === S.range),
        "aria-controls": "v2-chart-box",
        tabindex: r.key === S.range ? "0" : "-1",
        onclick: () => pick(r.key, false),
      }, r.tab)));
    return h("section", { class: "v2-card v2-chart", "aria-labelledby": "v2-chart-title" },
      h("div", { class: "v2-card-head" },
        h("div", {},
          // tabindex -1：從清單選幣別後把焦點移到這裡（鍵盤、螢幕閱讀器知道結果在哪）
          h("h2", { class: "v2-title", id: "v2-chart-title", tabindex: "-1" }, "走勢"),
          h("p", { class: "v2-sub", id: "v2-chart-summary" }, "讀取中…")),
        tabs),
      // U01：從其他幣別清單選的才顯示，按了回到剛才那一列（清單維持展開）
      h("p", { class: "v2-back", id: "v2-back-wrap", hidden: true },
        h("button", { type: "button", class: "v2-link", id: "v2-back-list", onclick: backToList }, "↩ 回到其他幣別")),
      // D01：Y 軸的單位和資料來源
      h("p", { class: "v2-chart-unit", id: "v2-chart-unit" }, ""),
      h("div", { class: "v2-chart-box", id: "v2-chart-box" }, h("canvas", { id: "v2-chart-canvas", role: "img", "aria-label": "走勢圖" })));
  }

  async function drawChart() {
    const c = byCode(S.selected);
    const token = ++S.drawToken;
    const title = document.getElementById("v2-chart-title");
    const summary = document.getElementById("v2-chart-summary");
    if (!c || !title) return;
    title.textContent = `${c.name}走勢`;
    const unit = document.getElementById("v2-chart-unit");
    if (unit) unit.textContent = `台幣／1 ${c.name}・兆豐銀行現鈔賣出匯率`;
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
          data: chartPoints(points, range.source).map((p) => ({ x: p.t, y: p.v })),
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
              const n = tickCount(axis.chart.width);
              axis.ticks = [...Array(n).keys()].map((i) => ({ value: axis.min + (span * i) / (n - 1) }));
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
            // D02：顯示價格刻度（4 位小數，和兆豐牌告一樣）。刻度間距沿用 yRange（持平時不會放大成誇張的波動），
            // 手機最多 4 個、桌機最多 6 個
            ticks: {
              color: muted,
              font: { size: 11 },
              stepSize: yStep(y, canvas.clientWidth),
              callback: (v) => Number(v).toFixed(4),
            },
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
        h("button", { type: "button", class: "v2-row-main", onclick: () => selectFromList(c.code),
          "aria-current": c.code === S.selected ? "true" : null },
        flag(c.code),
        // 代碼另外一個 span：手機版名稱一行、代碼一行（設計稿 8:402「美元／USD」），不會從字中間斷開
        h("span", { class: "v2-row-name" }, `${c.name} `, h("span", { class: "v2-row-code" }, c.code)),
        h("span", { class: "v2-row-rate" }, c.rate),
        listChange(c),
        h("span", { class: "visually-hidden" }, "。顯示走勢和試算")),
        h("span", { class: "v2-row-action" },
          // 登入後：已經有提醒就打開那一列的編輯，沒有就在「我的到價提醒」原地新增（PR 3b）
          h("button", { type: "button", class: "v2-link", onclick: () => (S.me.loggedIn ? openRule(c.code) : login()) }, "設定提醒"))));
    const total = listRows(currencies(), true).length; // 卡片以外的幣別數
    const unsupported = Array.isArray(S.data.unsupported) ? S.data.unsupported : [];
    // v2-list--me：登入後每列有「設定提醒」（手機版換到第二行）；訪客的手機版不顯示這一欄（設計稿 8:398）
    return h("section", { class: S.me.loggedIn ? "v2-card v2-list v2-list--me" : "v2-card v2-list", id: "v2-list", "aria-labelledby": "v2-list-title" },
      h("div", { class: "v2-card-head v2-list-head" },
        h("h2", { class: "v2-title", id: "v2-list-title" }, "其他幣別"), // U05：清單不含上面 4 張卡片的幣別
        h("p", { class: "v2-sub" }, "現金賣出・30 天變動")),
      h("ul", { class: "v2-rows" }, ...rows),
      total > LIST_COLLAPSED
        ? h("p", { class: "v2-list-more" },
          h("button", { type: "button", class: "v2-link", "aria-expanded": String(S.expanded), onclick: () => {
            S.expanded = !S.expanded;
            document.getElementById("v2-list").replaceWith(renderList());
          } }, S.expanded ? "收起 ▴" : `看其他 ${total - LIST_COLLAPSED} 種幣別 ▾`))
        : null,
      // 展開之後才顯示（收合時不需要知道）
      unsupported.length && S.expanded
        ? h("p", { class: "v2-note" }, `${unsupported.map((u) => u.name).join("、")}兆豐只提供即期匯率，不支援`)
        : null);
  }

  /**
   * 全部幣別的「30 天變動」：和走勢圖 30 天同一份資料（收盤價＋現價）、同一個函式（rangeChangePct），
   * 讀到之前顯示「…」。
   */
  function listChange(c) {
    // 念出來：「近 30 天 +0.6%」（「近 30 天」是看不到的前綴，數字和畫面上一樣）
    const value = h("span", {}, "…");
    dailyOf(c).then((daily) => {
      const pct = rangeChangePct(seriesForRange("30d", { daily, rate: c.rate, rateAt: c.rate_at }, S.nowMs));
      value.textContent = app.formatChange(pct);
    }).catch(() => {
      value.textContent = "—";
    });
    return h("span", { class: "v2-row-change" }, h("span", { class: "visually-hidden" }, "近 30 天 "), value);
  }


  // ----- 頁尾 -----

  const ANDROID_HELP = "Android 手機或電腦：在瀏覽器選單（Chrome 是右上角的「⋮」）裡選「加到主畫面」或「安裝應用程式」。";

  /** 「加到手機主畫面」的說明：iPhone 只列 iPhone、Android 只列 Android、電腦兩種都列 */
  function installHelpContent() {
    const pwa = window.FxPwa;
    const sections = pwa && pwa.installSections ? pwa.installSections() : ["other", "ios"];
    const steps = pwa && pwa.iosSteps ? pwa.iosSteps() : [];
    const iosBlock = [
      h("p", {}, "iPhone／iPad 加到主畫面："),
      steps.length
        ? h("ol", { class: "v2-install-steps" }, ...steps.map((t) => h("li", {}, t)))
        : h("p", {}, "用 Safari 點「分享」（或先點「⋯」）→「加入主畫面」→「加入」。")];
    return sections.flatMap((k) => (k === "ios" ? iosBlock : [h("p", {}, ANDROID_HELP)]));
  }

  function renderFooter() {
    // 說明在按下按鈕時才產生：pwa.js 最後才載入，頁尾第一次畫出來時 window.FxPwa 可能還不存在
    const help = h("div", { class: "v2-note v2-install-help", id: "v2-install-help", hidden: true });
    const installed = window.FxPwa && window.FxPwa.installHint && window.FxPwa.installHint() === null;
    return h("footer", { class: "v2-footer", id: "v2-footer" },
      h("div", { class: "v2-footer-links" },
        installed ? null : h("button", { type: "button", class: "v2-link", "aria-controls": "v2-install-help",
          onclick: (e) => {
            if (help.hidden) help.replaceChildren(...installHelpContent());
            help.hidden = !help.hidden;
            e.currentTarget.setAttribute("aria-expanded", String(!help.hidden));
          } }, "加到手機主畫面"),
        S.data.repo_url ? h("a", { class: "v2-link", href: S.data.repo_url, target: "_blank", rel: "noopener" }, "原始碼") : null,
        h("a", { class: "v2-link", href: "privacy.html" }, "隱私說明"),
        // 刪除帳號：紅色只用在危險操作（不是漲跌）；原地展開
        S.me.loggedIn && !S.deleteOpen ? h("button", { type: "button", class: "v2-link v2-link--danger", "aria-controls": "v2-delete",
          onclick: () => { S.deleteOpen = true; redrawFooter(); document.querySelector("#v2-delete input")?.focus(); } }, "刪除我的帳號") : null,
        h("span", { class: "v2-note" }, "匯率資料來源：兆豐銀行（以兆豐公告為準）")),
      help,
      S.me.loggedIn && S.deleteOpen ? deleteAccountPanel() : null);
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
    const notices = document.getElementById("v2-notices");
    if (notices) notices.replaceWith(renderNotices()); // 換匯計畫的提醒也列在最近的通知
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

  /**
   * 新增旅程：入口只有標題右邊的「＋ 新增旅程」（PM 2026-12-03：不再放虛線卡，避免同一區塊兩個入口）。
   * 沒按時：沒有旅程就顯示空白狀態（附功能說明），有旅程就不顯示；按了才在這裡展開表單。
   */
  function addTripCard(today, tripCount) {
    const lib = tripLib();
    if (!S.tripUi.adding) {
      return tripCount > 0 ? null : h("div", { class: "v2-card v2-trip-empty" },
        h("p", { class: "v2-trip-empty-title" }, "還沒有旅程"),
        h("p", { class: "v2-note" }, `${ADD_TRIP_TEXT}。按右上角「＋ 新增旅程」開始。`));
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
      h("p", { class: "v2-note" }, "出發日、幣別不能改，要改請刪除後重建"),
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
      // 一列兩張一樣寬；只有一張卡（1 個旅程、或還沒有旅程的空白狀態）時佔滿整列
      h("div", { class: !S.tripUi.adding && trips.length <= 1 ? "v2-trip-grid v2-trip-grid--solo" : "v2-trip-grid" },
        ...trips.map((t) => tripCard(t, today, readonly)),
        readonly ? null : full
          ? h("p", { class: "v2-trip-full v2-note" }, `最多 ${lib.MAX_TRIPS} 個旅程（出發後或刪除一趟才能再新增）`)
          : addTripCard(today, trips.length)),
      h("p", { class: "v2-note" }, TRIP_NOTE));
  }

  // ----- 我的到價提醒（登入版，新版面 PR 3b） -----
  // 讀寫經過 store.js；驗證、快速選項、回升門檻、錯誤訊息用 account.js 的 lib（和舊版同一份）。
  // 新增表單在清單最上方原地展開，編輯是那一列原地變成表單（決定 7）；
  // 「目標價差太多」和刪除都在原地確認，不跳瀏覽器視窗。
  // A10：快速選項每個表單只記第一次點擊（quick_target_clicked），新增成功才記 alert_saved（和舊版一樣）。

  const ruleLib = () => (window.FxAccount && window.FxAccount.lib) || null;
  const quickOn = () => window.FxFlags?.isOn("quick_target") === true;

  function ruleSay(text, tone = "error") {
    S.ruleStatus = { text, tone };
    const box = document.getElementById("v2-rules-status");
    if (box) {
      box.textContent = text;
      box.setAttribute("data-tone", tone);
      box.hidden = false;
    }
  }

  function redrawRules() {
    const old = document.getElementById("v2-rules");
    if (old) old.replaceWith(renderRulesSection());
  }

  /** 寫入成功後讓 account.js 重新讀一次（舊版、卡片、試算的目標都會更新），再顯示訊息 */
  async function ruleWrite(run, okText, after = () => {}) {
    const client = window.FxAccount?.client ? window.FxAccount.client() : null;
    if (!client) return ruleSay("登入已失效，請重新登入");
    const { error } = await run(client);
    if (error) return ruleSay(ruleLib().errorMessage(error));
    after();
    S.ruleStatus = { text: okText, tone: "ok" };
    await window.FxAccount.refresh(); // 會發 fx:session → 重畫
    redrawRules();
  }

  /** 全部幣別的「設定提醒」：已經有提醒就打開那一列的編輯，沒有就打開新增並選好幣別 */
  function openRule(code) {
    const rule = (S.me.rules || []).find((r) => r.currency === code);
    S.ruleUi = { ...S.ruleUi, confirm: null, far: null };
    if (rule) {
      S.ruleUi.editing = rule.id;
      S.ruleUi.adding = false;
    } else {
      S.ruleUi.adding = true;
      S.ruleUi.addCode = code;
      S.ruleUi.editing = null;
    }
    redrawRules();
    const focus = rule ? document.querySelector(`#v2-rules [data-rule="${rule.id}"] input`) : document.getElementById("v2-rule-target");
    document.getElementById("v2-rules")?.scrollIntoView({ behavior: "smooth", block: "start" });
    focus?.focus({ preventScroll: true });
  }

  function ruleConfirm(key, text, okLabel, run, danger = true) {
    if (S.ruleUi.confirm !== key) return null;
    return h("div", { class: "v2-confirm", role: "alert" },
      h("p", {}, text),
      h("div", { class: "v2-actions" },
        h("button", { type: "button", class: danger ? "v2-btn v2-btn--danger" : "v2-btn", onclick: run }, okLabel),
        h("button", { type: "button", class: "v2-link", onclick: () => { S.ruleUi.confirm = null; S.ruleUi.far = null; redrawRules(); } }, "取消")));
  }

  function addRuleForm() {
    const lib = ruleLib();
    const groups = lib.addOptions(currencies(), S.me.rules || []);
    if (!groups.length) {
      return h("p", { class: "v2-note" }, "每個幣別都已經設定提醒了。");
    }
    const select = h("select", { id: "v2-rule-currency", class: "v2-input", "aria-label": "幣別" },
      ...groups.map((g) => h("optgroup", { label: g.label }, ...g.options.map((o) => h("option", { value: o.code }, o.label)))));
    select.value = lib.defaultAddCode(groups, S.ruleUi.addCode || S.selected);
    const target = h("input", { type: "text", inputmode: "decimal", autocomplete: "off", id: "v2-rule-target",
      class: "v2-input", "aria-describedby": "v2-rule-hint", value: S.ruleUi.draft ?? "" });
    const hint = h("p", { class: "v2-note", id: "v2-rule-hint" });
    const quick = h("div", { class: "v2-quick" });
    let prefilled = null;
    let recorded = false; // 每個表單只記第一次點快速選項
    let saving = false;
    const update = () => {
      const code = select.value;
      const c = byCode(code);
      if (target.value === prefilled) target.value = "";
      prefilled = null;
      const suggest = c ? lib.suggestTarget(c.rate) : null;
      target.placeholder = suggest ? `例如 ${suggest}` : "";
      const tick = c ? lib.tickHint(c.rate, c.name) : null;
      hint.textContent = (c && c.rate ? `${c.name}現在 ${c.rate}。匯率跌到你的目標或更低時通知你。` : "") + (tick ? ` ${tick}` : "");
      if (!quickOn()) return quick.replaceChildren();
      const values = c ? lib.quickTargets(c.rate) : [];
      quick.replaceChildren(
        h("span", { class: "v2-note" }, values.length ? "快速填入（按「新增」才會儲存）：" : "目前沒有符合報價精度的快速選項，請自己輸入。"),
        ...values.map((value) => h("button", { type: "button", class: "v2-pill v2-quick-btn", "aria-label": `填入 ${value}`,
          onclick: () => {
            if (saving || !quickOn()) return;
            prefilled = value;
            target.value = value;
            target.focus();
            if (!recorded) {
              recorded = true;
              window.FxAccount?.record("quick_target_clicked", "quick_target");
            }
          } }, value)));
    };
    select.addEventListener("change", update);
    update();
    const save = async (confirmed = false) => {
      if (saving) return;
      const t = lib.validateTarget(target.value);
      if (t.error) return ruleSay(t.error);
      const currency = select.value;
      const c = byCode(currency);
      const far = lib.farFromRateMessage(t.value, c ? c.rate : null);
      if (far && !confirmed) {
        S.ruleUi.far = { code: currency, value: target.value };
        S.ruleUi.confirm = "add-far";
        S.ruleUi.addCode = currency;
        S.ruleUi.draft = target.value;
        return redrawRules();
      }
      saving = true;
      try {
        await ruleWrite((client) => window.FxStore.insertRule(client, currency, t.value), `已新增${c?.name ?? currency}的提醒`, () => {
          window.FxAccount?.record("alert_saved", "quick_target"); // A10：新增成功才記錄
          S.ruleUi = { ...S.ruleUi, adding: false, addCode: null, draft: null, confirm: null, far: null };
        });
      } finally {
        saving = false;
      }
    };
    const far = S.ruleUi.far;
    const farMsg = far ? lib.farFromRateMessage(lib.validateTarget(far.value).value ?? far.value, byCode(far.code)?.rate) : "";
    return h("form", { class: "v2-rule-form", id: "v2-rule-add-form", "aria-label": "新增提醒",
      onsubmit: (e) => { e.preventDefault(); save(false); } },
    h("p", { class: "v2-rule-form-title" }, "＋ 新增提醒"),
    h("div", { class: "v2-form-grid" }, field("幣別", select), field("你的目標", target)),
    hint,
    quick,
    ruleConfirm("add-far", farMsg, "確定新增", () => {
      const keep = S.ruleUi.far;
      S.ruleUi.confirm = null;
      S.ruleUi.far = null;
      select.value = keep.code;
      target.value = keep.value;
      save(true);
    }, false),
    h("div", { class: "v2-actions" },
      h("button", { type: "submit", class: "v2-btn" }, "新增"),
      h("button", { type: "button", class: "v2-link", onclick: () => {
        S.ruleUi = { ...S.ruleUi, adding: false, addCode: null, draft: null, confirm: null, far: null };
        redrawRules();
      } }, "取消")));
  }

  function editRuleForm(rule) {
    const lib = ruleLib();
    const c = byCode(rule.currency);
    const name = c ? c.name : rule.currency;
    const decimals = lib.decimalsOf(c ? c.rate : null);
    const pending = S.ruleUi.far && S.ruleUi.far.id === rule.id ? S.ruleUi.far : null;
    const target = h("input", { type: "text", inputmode: "decimal", autocomplete: "off", class: "v2-input",
      value: pending ? pending.target : lib.formatPrice(lib.parseDec(rule.target)) });
    const buffer = h("input", { type: "text", inputmode: "decimal", autocomplete: "off", class: "v2-input",
      placeholder: "留空 = 目標價的 0.5%",
      value: pending ? pending.buffer : rule.buffer === null ? "" : lib.formatPrice(lib.parseDec(rule.buffer)) });
    const enabled = h("input", { type: "checkbox", checked: pending ? pending.enabled : rule.enabled !== false });
    const rearm = h("p", { class: "v2-note" });
    const updateRearm = () => {
      const t = lib.validateTarget(target.value);
      const b = t.error ? null : lib.validateBuffer(buffer.value, t.micros);
      rearm.textContent = t.error || (b && b.error) ? (t.error || b.error) : lib.rearmText(t.micros, b.micros, decimals);
    };
    target.addEventListener("input", updateRearm);
    buffer.addEventListener("input", updateRearm);
    updateRearm();
    const save = async (confirmed = false) => {
      const t = lib.validateTarget(target.value);
      if (t.error) return ruleSay(t.error);
      const b = lib.validateBuffer(buffer.value, t.micros);
      if (b.error) return ruleSay(b.error);
      if (!confirmed && lib.farFromRateMessage(t.value, c ? c.rate : null)) {
        S.ruleUi.far = { id: rule.id, target: target.value, buffer: buffer.value, enabled: enabled.checked };
        S.ruleUi.confirm = `edit-far-${rule.id}`;
        return redrawRules();
      }
      await ruleWrite((client) => window.FxStore.updateRule(client, rule.id, { target: t.value, buffer: b.value, enabled: enabled.checked }),
        `已儲存${name}的提醒`, () => { S.ruleUi = { ...S.ruleUi, editing: null, confirm: null, far: null }; });
    };
    const farMsg = pending ? lib.farFromRateMessage(lib.validateTarget(pending.target).value ?? pending.target, c ? c.rate : null) : "";
    const tick = c ? lib.tickHint(c.rate, name) : null;
    return h("form", { class: "v2-rule-form v2-rule-edit", "aria-label": `編輯${name}的提醒`,
      onsubmit: (e) => { e.preventDefault(); save(false); } },
    h("div", { class: "v2-form-grid" },
      field("你的目標", target),
      h("label", { class: "v2-check" }, enabled, h("span", {}, "啟用（取消勾選 = 暫停，不寄通知）"))),
    tick ? h("p", { class: "v2-note" }, tick) : null,
    h("details", { class: "v2-advanced" },
      h("summary", { class: "v2-link" }, "進階設定"),
      field("回升門檻", buffer),
      rearm),
    ruleConfirm(`edit-far-${rule.id}`, farMsg, "確定儲存", () => {
      S.ruleUi.confirm = null;
      save(true);
    }, false),
    h("div", { class: "v2-actions" },
      h("button", { type: "submit", class: "v2-btn" }, "儲存"),
      h("button", { type: "button", class: "v2-link", onclick: () => {
        S.ruleUi = { ...S.ruleUi, editing: null, confirm: null, far: null };
        redrawRules();
      } }, "取消"),
      h("button", { type: "button", class: "v2-link v2-link--danger", onclick: () => {
        S.ruleUi.confirm = `del-${rule.id}`;
        redrawRules();
      } }, "刪除")),
    ruleConfirm(`del-${rule.id}`, `確定要刪除${name}的提醒嗎？通知紀錄會保留。`, "確定刪除",
      () => ruleWrite((client) => window.FxStore.deleteRule(client, rule.id), `已刪除${name}的提醒`,
        () => { S.ruleUi = { ...S.ruleUi, editing: null, confirm: null, far: null }; })));
  }

  function ruleRow(rule) {
    const c = byCode(rule.currency);
    const m = ruleRowModel(rule, c, S.me.profile);
    const editing = S.ruleUi.editing === rule.id;
    return h("li", { class: editing ? "v2-rule is-editing" : "v2-rule", "data-rule": String(rule.id), "data-code": rule.currency },
      h("div", { class: "v2-rule-main" },
        flag(rule.currency),
        h("div", { class: "v2-rule-name" }, h("strong", {}, m.name), h("span", { class: "v2-sub" }, m.now)),
        h("span", { class: "v2-rule-target" }, m.target),
        h("span", { class: "v2-rule-distance" }, m.distance),
        h("span", { class: "v2-pill", "data-tone": m.status.tone }, m.status.text),
        editing ? null : h("button", { type: "button", class: "v2-link", "aria-label": `編輯${m.name}的提醒`,
          onclick: () => {
            S.ruleUi = { ...S.ruleUi, editing: rule.id, confirm: null, far: null };
            redrawRules();
          } }, "編輯")),
      editing ? editRuleForm(rule) : null);
  }

  function renderRulesSection() {
    if (!ruleLib()) return h("section", { class: "v2-card v2-rules", id: "v2-rules", hidden: true });
    const rules = sortRulesByPopularity(S.me.rules || [], currencies());
    const status = h("p", { class: "v2-status", id: "v2-rules-status", role: "status", "aria-live": "polite",
      "data-tone": S.ruleStatus?.tone ?? "ok", hidden: S.ruleStatus ? null : true }, S.ruleStatus?.text ?? "");
    const canAdd = ruleLib().addOptions(currencies(), S.me.rules || []).length > 0;
    return h("section", { class: "v2-card v2-rules", id: "v2-rules", "aria-labelledby": "v2-rules-title" },
      h("div", { class: "v2-card-head" },
        h("h2", { class: "v2-title", id: "v2-rules-title" }, "我的到價提醒"),
        S.ruleUi.adding || !canAdd ? null : h("button", { type: "button", class: "v2-link", onclick: () => {
          S.ruleUi = { ...S.ruleUi, adding: true, addCode: null, draft: null, confirm: null, far: null };
          redrawRules();
          document.getElementById("v2-rule-target")?.focus();
        } }, "＋ 新增提醒")),
      status,
      S.ruleUi.adding ? addRuleForm() : null,
      rules.length
        ? h("ul", { class: "v2-rule-list" }, ...rules.map(ruleRow))
        : S.ruleUi.adding ? null : h("p", { class: "v2-note" }, "還沒有到價提醒。按「＋ 新增提醒」設定目標價，匯率跌到目標時通知你。"));
  }

  // ----- 最近的通知、通知設定、刪除帳號（登入版，新版面 PR 3c） -----
  // 寫入經過 store.js（Email、通知時段）；推播沿用 push.js 的 FxPush.section（開啟、關閉、裝置列表都是同一份）；
  // 刪除帳號用 account.js 的同一個流程（FxAccount.deleteAccount）。
  // 「修改」原地展開（決定 6）；關閉 Email 和刪除帳號都在原地確認，不跳瀏覽器視窗。

  function renderNotices() {
    const lib = ruleLib();
    const items = lib ? noticeItems({
      rules: S.me.notifications || [],
      trips: S.trips ? S.trips.notices : [],
      tripList: S.trips ? S.trips.trips : [],
      currencies: S.data ? S.data.currencies : [],
      kindLabels: tripLib()?.KIND_LABELS ?? {},
      lib,
    }) : [];
    const shown = S.noticeAll ? items : items.slice(0, NOTICE_COLLAPSED);
    return h("section", { class: "v2-card v2-notices", id: "v2-notices", "aria-labelledby": "v2-notices-title" },
      h("div", { class: "v2-card-head" },
        h("h2", { class: "v2-title v2-title--small", id: "v2-notices-title" }, "最近的通知"),
        items.length > NOTICE_COLLAPSED
          ? h("button", { type: "button", class: "v2-link", "aria-expanded": String(S.noticeAll), "aria-controls": "v2-notice-list",
            onclick: () => { S.noticeAll = !S.noticeAll; document.getElementById("v2-notices").replaceWith(renderNotices()); } },
          S.noticeAll ? "收起" : "看全部")
          : null),
      items.length
        ? h("ul", { class: "v2-notice-list", id: "v2-notice-list" }, ...shown.map((n) => h("li", {},
          h("span", { class: "v2-notice-when" }, n.when),
          h("span", { class: "v2-notice-what" }, n.what),
          h("span", { class: "v2-notice-detail" }, n.detail))))
        : h("p", { class: "v2-note" }, "還沒有通知。"));
  }

  function settingsSay(text, tone = "error") {
    S.settingsStatus = { text, tone };
    const box = document.getElementById("v2-settings-status");
    if (box) {
      box.textContent = text;
      box.setAttribute("data-tone", tone);
      box.hidden = false;
    }
  }

  async function settingsWrite(run, okText) {
    const client = window.FxAccount?.client ? window.FxAccount.client() : null;
    if (!client) return settingsSay("登入已失效，請重新登入");
    const { error } = await run(client, S.me.userId);
    if (error) return settingsSay(ruleLib().errorMessage(error));
    S.settingsStatus = { text: okText, tone: "ok" };
    S.settingsUi.confirm = null;
    await window.FxAccount.refresh(); // fx:session → 重畫
  }

  function emailEditor() {
    const on = S.me.profile ? S.me.profile.email_enabled !== false : true;
    const input = h("input", { type: "checkbox", id: "v2-email", role: "switch", checked: on });
    input.addEventListener("change", () => {
      if (!input.checked) {
        input.checked = true; // 確定之前維持開啟
        S.settingsUi.confirm = "email-off";
        return redrawSettings();
      }
      settingsWrite((client) => window.FxStore.setEmailEnabled(client, sessionUserId(), true),
        "已開啟 Email 通知。所有提醒會從「等待中」重新開始，不會補寄關閉期間的通知。");
    });
    return h("div", { class: "v2-setting" },
      h("label", { class: "v2-check", for: "v2-email" }, input, h("span", {}, "Email 到價通知")),
      on ? null : h("p", { class: "v2-note" }, "已關閉。重新開啟後，所有提醒會從「等待中」重新開始，不會補寄關閉期間的通知。"),
      S.settingsUi.confirm === "email-off"
        ? h("div", { class: "v2-confirm", role: "alert" },
          h("p", {}, "關閉後不會再寄任何到價通知，也不會檢查你的提醒。確定要關閉嗎？"),
          h("div", { class: "v2-actions" },
            h("button", { type: "button", class: "v2-btn v2-btn--danger", onclick: () =>
              settingsWrite((client) => window.FxStore.setEmailEnabled(client, sessionUserId(), false), "已關閉 Email 通知。") }, "確定關閉"),
            h("button", { type: "button", class: "v2-link", onclick: () => { S.settingsUi.confirm = null; redrawSettings(); } }, "取消")))
        : null);
  }

  function windowEditor() {
    const lib = ruleLib();
    const w = lib.notifyWindow(S.me.profile);
    const supported = S.me.windowSupported !== false;
    const select = (id, value, label) => h("select", { id, class: "v2-input", "aria-label": label, disabled: !supported },
      ...lib.windowOptions().map((t) => h("option", { value: t, selected: t === value }, t)));
    const start = select("v2-notify-start", w.start, "通知時段開始（台灣時間）");
    const end = select("v2-notify-end", w.end, "通知時段結束（台灣時間）");
    const label = h("span", { class: "v2-pill" }, lib.windowLabel(w));
    const save = h("button", { type: "button", class: "v2-btn", disabled: true }, "儲存時段");
    const preview = () => {
      label.textContent = lib.windowLabel({ start: start.value, end: end.value });
      save.disabled = !supported || (start.value === w.start && end.value === w.end);
    };
    start.addEventListener("change", preview);
    end.addEventListener("change", preview);
    save.addEventListener("click", () => {
      const next = { start: start.value, end: end.value };
      save.disabled = true;
      settingsWrite((client) => window.FxStore.setNotifyWindow(client, sessionUserId(), next.start, next.end),
        `已更新通知時段：台灣時間 ${lib.windowLabel(next)}`);
    });
    return h("fieldset", { class: "v2-setting v2-window" },
      h("legend", { class: "v2-field-label" }, "通知時段（台灣時間）"),
      h("div", { class: "v2-actions" }, field("從", start), field("到", end), label, save),
      // PM 2026-12-03：只說「時段外不寄、時段開始時再判斷」，避免以為時段外到價就完全不會通知
      h("p", { class: "v2-note" }, "時段外不寄，時段開始時再判斷一次"),
      h("details", { class: "v2-more" },
        h("summary", { class: "v2-link" }, "ⓘ 說明"),
        h("p", { class: "v2-note" }, "不含結束時間（08:00–22:00 表示 21:59 以前）。開始和結束選一樣 = 全天。")),
      supported ? null : h("p", { class: "v2-note" }, "通知時段即將開放設定，目前是預設的 08:00–22:00。"));
  }

  function pushEditor() {
    if (!window.FxPush || !window.FxPush.section) return null;
    const lib = ruleLib();
    const email = S.me.email;
    const box = window.FxPush.section({
      client: window.FxAccount.client(),
      userId: sessionUserId(),
      emailOn: S.me.profile ? S.me.profile.email_enabled !== false : true,
      windowText: lib.windowLabel(lib.notifyWindow(S.me.profile)),
      say: (text, tone) => settingsSay(text, tone === "error" ? "error" : "ok"),
      isCurrent: () => S.me.loggedIn && S.me.email === email,
    });
    if (box) collapseRelation(box);
    return box;
  }

  /**
   * 推播區塊裡「Email 通知和推播的關係」對照表：新版收成一行，點開才看（舊版維持原樣，push.js 不動）。
   * 推播區塊會重畫（開啟、關閉後），所以觀察變化、每次重畫後再收一次。
   */
  function collapseRelation(box) {
    const fold = () => {
      for (const rel of box.querySelectorAll(".push-relation:not([data-v2-folded])")) {
        rel.setAttribute("data-v2-folded", "true");
        const caption = rel.querySelector("caption");
        if (caption) caption.remove();
        const details = h("details", { class: "v2-more" }, h("summary", { class: "v2-link" }, "ⓘ Email 和推播的關係"));
        rel.replaceWith(details);
        details.append(rel);
      }
    };
    fold();
    if (typeof MutationObserver !== "undefined") new MutationObserver(fold).observe(box, { childList: true, subtree: true });
  }

  const sessionUserId = () => S.me.userId;

  function redrawSettings() {
    const old = document.getElementById("v2-settings");
    if (old) old.replaceWith(renderSettings());
  }

  function renderSettings() {
    const lib = ruleLib();
    if (!lib) return h("section", { class: "v2-card v2-settings", id: "v2-settings", hidden: true });
    const open = S.settingsUi.open;
    const status = h("p", { class: "v2-status", id: "v2-settings-status", role: "status", "aria-live": "polite",
      "data-tone": S.settingsStatus?.tone ?? "ok", hidden: S.settingsStatus ? null : true }, S.settingsStatus?.text ?? "");
    const summary = h("dl", { class: "v2-settings-summary" },
      ...settingsSummary(S.me.profile, S.pushOn, lib).map(([k, val]) => h("div", {}, h("dt", {}, k), h("dd", {}, val))));
    if (S.pushOn === undefined && window.FxPush?.thisDeviceOn) {
      S.pushOn = null;
      window.FxPush.thisDeviceOn(window.FxAccount.client()).then((on) => {
        S.pushOn = on;
        if (!S.settingsUi.open) redrawSettings();
      });
    }
    return h("section", { class: open ? "v2-card v2-settings is-open" : "v2-card v2-settings", id: "v2-settings",
      "aria-labelledby": "v2-settings-title" },
    h("div", { class: "v2-card-head" },
      h("h2", { class: "v2-title v2-title--small", id: "v2-settings-title" }, "通知設定"),
      h("button", { type: "button", class: "v2-link", "aria-expanded": String(open), "aria-controls": "v2-settings-body",
        onclick: () => {
          S.settingsUi = { open: !open, confirm: null };
          if (open) S.pushOn = undefined; // 收起時重新讀這台裝置的推播狀態
          redrawSettings();
        } }, open ? "完成" : "修改")),
    status,
    open
      ? h("div", { class: "v2-settings-body", id: "v2-settings-body" }, emailEditor(), windowEditor(), pushEditor())
      : summary);
  }

  /** 頁尾的「刪除我的帳號」：原地展開，輸入確認文字才能按（和舊版同一個流程、同一段說明） */
  function deleteAccountPanel() {
    const lib = ruleLib();
    const input = h("input", { type: "text", autocomplete: "off", class: "v2-input", "aria-label": "確認文字", placeholder: lib.CONFIRM_TEXT });
    const go = h("button", { type: "submit", class: "v2-btn v2-btn--danger", disabled: true }, "永久刪除");
    const msg = h("p", { class: "v2-status", "data-tone": "error", role: "status", "aria-live": "polite" });
    const relogin = h("button", { type: "button", class: "v2-link", hidden: true, onclick: login }, "重新登入");
    input.addEventListener("input", () => { go.disabled = !lib.isConfirmed(input.value); });
    const submit = async (event) => {
      event.preventDefault();
      if (!lib.isConfirmed(input.value)) return;
      go.disabled = true;
      msg.textContent = "刪除中…";
      relogin.hidden = true;
      const result = await window.FxAccount.deleteAccount(input.value);
      if (result && result.status === 200) {
        S.flash = "帳號已刪除。你的提醒、通知紀錄和 Email 設定都已經刪除。";
        S.deleteOpen = false;
        render();
        return;
      }
      const error = result ? result.error : null;
      msg.textContent = lib.deleteErrorMessage(error);
      relogin.hidden = error !== "reauth_required" && error !== "not_logged_in";
      go.disabled = !lib.isConfirmed(input.value);
    };
    return h("form", { class: "v2-card v2-delete", id: "v2-delete", onsubmit: submit, "aria-labelledby": "v2-delete-title" },
      h("h2", { class: "v2-title v2-title--small v2-danger-text", id: "v2-delete-title" }, "刪除我的帳號"),
      h("p", {}, "會永久刪除：你的提醒、換匯計畫、通知紀錄、Email 設定。已經寄出的信不會收回。刪除後無法復原。"),
      h("p", { class: "v2-note" }, "想再使用，用 Google 登入就會建立新帳號。為了安全，需要最近 10 分鐘內登入過。"),
      field(`請輸入「${lib.CONFIRM_TEXT}」確認`, input),
      h("div", { class: "v2-actions" }, go, relogin,
        h("button", { type: "button", class: "v2-link", onclick: () => { S.deleteOpen = false; redrawFooter(); } }, "取消")),
      msg);
  }

  function redrawFooter() {
    const old = document.getElementById("v2-footer");
    if (old) old.replaceWith(renderFooter());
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
      S.flash ? h("p", { class: "v2-flash", role: "status" }, S.flash) : null,
      showHero() ? renderHero() : null,
      S.me.loggedIn ? renderTripsSection() : null,
      S.me.loggedIn ? renderRulesSection() : null,
      renderKpis(),
      h("div", { class: "v2-grid" }, renderChartCard(), renderConverter()),
      renderList(),
      S.me.loggedIn ? h("div", { class: "v2-grid v2-grid--settings" }, renderNotices(), renderSettings()) : null,
      renderFooter()].filter((x) => x !== null));
    S.rendered = true;
    updateConverter();
    drawChart();
  }

  /**
   * 訪客的介紹區：已登入不顯示；這台裝置有登入紀錄（layout.js 的 data-signed-in）但還沒收到 fx:session 時也先不顯示，
   * 已登入的人不會先閃過介紹區再換成「我的換匯計畫」。收到 fx:session（沒登入）後就顯示。
   */
  function showHero() {
    if (S.me.loggedIn) return false;
    const hint = document.documentElement.getAttribute("data-signed-in") === "true";
    return !hint || S.sessionKnown;
  }

  /** 登入狀態變了（account.js 的 fx:session）：換人時清掉上一個人的旅程，重畫 */
  function onSession(detail) {
    const before = S.me;
    S.sessionKnown = true;
    S.me = detail && detail.loggedIn ? { ...detail, rules: detail.rules || [] } : { loggedIn: false };
    if (!S.me.loggedIn || before.email !== S.me.email) {
      S.trips = null;
      S.tripsError = null;
      S.tripStatus = null;
      S.tripUi = { adding: false, editing: null, recording: null, confirm: null, records: new Set() };
      S.ruleUi = { adding: false, addCode: null, draft: null, editing: null, confirm: null, far: null };
      S.ruleStatus = null;
      S.noticeAll = false;
      S.settingsUi = { open: false, confirm: null };
      S.settingsStatus = null;
      S.pushOn = undefined;
      S.deleteOpen = false;
    }
    if (S.me.loggedIn) S.flash = null;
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
    S.returnTo = null;
    const back = document.getElementById("v2-back-wrap");
    if (back) back.hidden = true;
    selectCode(code);
  }

  const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

  /** 走勢圖的標題已經在畫面上半部（看得到結果）就不捲動 */
  function chartInView() {
    const el = document.getElementById("v2-chart-title");
    if (!el) return true;
    const r = el.getBoundingClientRect();
    return r.top >= 0 && r.bottom <= window.innerHeight * 0.6;
  }

  /**
   * U01：從其他幣別清單選幣別。走勢圖不在畫面上就捲過去（尊重「減少動態效果」），
   * 焦點移到走勢圖標題；顯示「回到其他幣別」，按了回到剛才那一列。
   */
  function selectFromList(code) {
    select(code);
    S.returnTo = code;
    const back = document.getElementById("v2-back-wrap");
    if (back) back.hidden = false;
    const title = document.getElementById("v2-chart-title");
    if (!chartInView() && title) {
      title.closest(".v2-chart")?.scrollIntoView({ behavior: reducedMotion() ? "auto" : "smooth", block: "start" });
    }
    title?.focus({ preventScroll: true });
  }

  function backToList() {
    const code = S.returnTo;
    S.returnTo = null;
    document.getElementById("v2-back-wrap").hidden = true;
    const row = document.querySelector(`#v2-list .v2-row[data-code="${code}"] .v2-row-main`);
    if (!row) return;
    row.closest(".v2-row").scrollIntoView({ behavior: reducedMotion() ? "auto" : "smooth", block: "center" });
    row.focus({ preventScroll: true });
  }

  function onLayout(e) {
    if (e.detail && e.detail.layout === "v2" && !S.rendered) render();
  }

  const exported = {
    yStep, RANGES, GAP_MS, insertGaps, insertDailyGaps, rangeChangePct, HERO, KPI_COUNT, LIST_COLLAPSED, GUEST_CONVERTER_HINT, DISCLAIMER,
    decodeDaily, byPopularity, dayChangeText, taipeiDate, seriesForRange, rangeSummary,
    statusView, shortStatusText, tickCount, converterModel, kpiCodes, listRows, initialCode,
    ruleStatus, distanceText, ruleRowModel, sortRulesByPopularity,
    NOTICE_COLLAPSED, NOTICE_MAX, noticeTime, noticeItems, settingsSummary,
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
        live.replaceChildren(
          h("span", { class: "v2-live-full" }, s.text),
          h("span", { class: "v2-live-short", "aria-hidden": "true" }, shortStatusText(s.text)));
        live.setAttribute("data-tone", s.tone);
      }
    });
    document.addEventListener("fx:layout", onLayout);
    document.addEventListener("fx:session", (e) => onSession(e.detail));
    if (window.FxLayout) window.FxLayout.register({ render });
  }
})();
