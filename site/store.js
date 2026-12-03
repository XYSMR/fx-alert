// 登入後讀寫自己資料的共用模組（新版面 PR 3-0）。
//
// - 舊版（account.js、trips.js）和之後的新版面（layout2.js）都呼叫這裡，驗證、權限、錯誤處理只有一份。
// - 這裡只送查詢、回傳 Supabase 的結果（{ data, error }），不碰畫面、不跳確認視窗、不寫提示文字；
//   那些留在呼叫的地方，所以舊版的畫面和行為完全不變。
// - 能讀寫什麼由資料庫的 RLS 決定（只能碰自己的資料），這裡不另外判斷。
// - 每個函式送出的查詢（資料表、欄位、條件、排序）和抽出來之前一樣；site/tests/store.test.js 逐一比對。
"use strict";

(function () {
  // ---------- 帳號：設定、到價提醒、通知紀錄 ----------

  const PROFILE_COLUMNS = "email_enabled,notify_start,notify_end";
  const RULE_COLUMNS = "id,currency,target,buffer,effective_buffer,enabled,state,state_changed_at";
  const NOTIFICATION_COLUMNS = "sent_at,currency,rate,target";
  const NOTIFICATION_LIMIT = 20;

  /**
   * 讀自己的設定、提醒、最近 20 筆到價通知。
   * 通知時段的 migration 還沒套用（欄位不存在，42703）時，設定只讀 email_enabled，windowSupported = false。
   * 回傳 { profile, rules, notifications, windowSupported }，profile 是 maybeSingle() 的結果（可能沒有資料）；
   * 任何一個查詢失敗就丟出那個錯誤。
   */
  async function loadMine(client) {
    const [p0, r, n] = await Promise.all([
      client.from("profiles").select(PROFILE_COLUMNS).maybeSingle(),
      client.from("alert_rules").select(RULE_COLUMNS).order("currency"),
      client.from("notifications")
        .select(NOTIFICATION_COLUMNS)
        .order("sent_at", { ascending: false })
        .limit(NOTIFICATION_LIMIT),
    ]);
    let p = p0;
    const windowSupported = !(p0.error && p0.error.code === "42703");
    if (!windowSupported) p = await client.from("profiles").select("email_enabled").maybeSingle();
    if (p.error || r.error || n.error) throw p.error || r.error || n.error;
    return { profile: p, rules: r.data ?? [], notifications: n.data ?? [], windowSupported };
  }

  /** 1. Email 通知開關 */
  function setEmailEnabled(client, userId, on) {
    return client.from("profiles").update({ email_enabled: on }).eq("user_id", userId);
  }

  /** 2. 通知時段（台灣時間 "HH:MM"） */
  function setNotifyWindow(client, userId, start, end) {
    return client.from("profiles").update({ notify_start: start, notify_end: end }).eq("user_id", userId);
  }

  /** 3. 新增到價提醒（target 是驗證過的字串） */
  function insertRule(client, currency, target) {
    return client.from("alert_rules").insert({ currency, target });
  }

  /** 4. 修改到價提醒 */
  function updateRule(client, id, { target, buffer, enabled }) {
    return client.from("alert_rules").update({ target, buffer, enabled }).eq("id", id);
  }

  /** 5. 刪除到價提醒（通知紀錄保留） */
  function deleteRule(client, id) {
    return client.from("alert_rules").delete().eq("id", id);
  }

  /**
   * 6. A10 實驗事件。使用者、時間、組別由資料庫決定；表只能新增。
   * 盡力而為：失敗或丟錯都回傳 false，不重試（重送不確定的 insert 可能重複計算）。
   */
  async function recordExperimentEvent(client, event, flag) {
    if (!client) return false;
    try {
      const { error } = await client.from("experiment_events").insert({ event, flag });
      return !error;
    } catch {
      return false;
    }
  }

  /**
   * 7. 刪除帳號（Edge Function delete-account）。
   * 回傳 { status, error }：status 0 = 連不上；error 是函式回的錯誤代碼（reauth_required 等）或 null。
   */
  async function deleteAccount({ url, key, accessToken, confirm }, fetchImpl = fetch) {
    let status = 0;
    let error = null;
    try {
      const res = await fetchImpl(`${url}/functions/v1/delete-account`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          apikey: key,
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ confirm }),
      });
      status = res.status;
      error = (await res.json().catch(() => ({}))).error ?? null;
    } catch {
      status = 0;
    }
    return { status, error };
  }

  // ---------- 出國換匯計畫 ----------

  const TRIP_COLUMNS = "id,currency,departure,amount,name,created_at,exchanged,remaining,exchange_count";
  const EXCHANGE_COLUMNS = "id,trip_id,amount,rate,exchanged_on";
  // sent_at：新版面「最近的通知」要和到價通知一起依時間排序（新版面 PR 3c）
  const TRIP_NOTICE_COLUMNS = "trip_id,kind,sent_on,sent_at,rate,rank,window_days";
  const TRIP_NOTICE_LIMIT = 100;

  /** 讀自己的旅程、換匯紀錄、旅程提醒紀錄；任何一個失敗就丟出錯誤 */
  async function loadTrips(client) {
    const [t, e, n] = await Promise.all([
      client.from("trip_progress").select(TRIP_COLUMNS).order("departure"),
      client.from("trip_exchanges").select(EXCHANGE_COLUMNS).order("exchanged_on", { ascending: false }),
      client.from("trip_notifications")
        .select(TRIP_NOTICE_COLUMNS)
        .order("sent_at", { ascending: false })
        .limit(TRIP_NOTICE_LIMIT),
    ]);
    const err = t.error || e.error || n.error;
    if (err) throw err;
    return { trips: t.data ?? [], exchanges: e.data ?? [], notices: n.data ?? [] };
  }

  /** 8. 建立旅程 */
  function createTrip(client, { currency, departure, amount, name }) {
    return client.from("trips").insert({ currency, departure, amount, name });
  }

  /** 9. 記錄一筆換匯 */
  function addExchange(client, { tripId, amount, rate, exchangedOn }) {
    return client.from("trip_exchanges")
      .insert({ trip_id: tripId, amount, rate, exchanged_on: exchangedOn });
  }

  /** 10. 刪除一筆換匯紀錄 */
  function deleteExchange(client, id) {
    return client.from("trip_exchanges").delete().eq("id", id);
  }

  /** 11. 修改旅程（只能改金額和名稱；出發日、幣別不能改） */
  function updateTrip(client, id, { amount, name }) {
    return client.from("trips").update({ amount, name }).eq("id", id);
  }

  /** 12. 刪除旅程（換匯紀錄、提醒紀錄由資料庫一起刪除） */
  function deleteTrip(client, id) {
    return client.from("trips").delete().eq("id", id);
  }

  const exported = {
    loadMine, setEmailEnabled, setNotifyWindow, insertRule, updateRule, deleteRule,
    recordExperimentEvent, deleteAccount,
    loadTrips, createTrip, addExchange, deleteExchange, updateTrip, deleteTrip,
  };
  if (typeof module !== "undefined" && module.exports) {
    module.exports = exported;
  } else {
    window.FxStore = Object.freeze(exported);
  }
})();
