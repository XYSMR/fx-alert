# 新版面（Figma v2）

設計稿：Figma「FX Alert 介面設計」的三個畫面：訪客版・桌機（7:32）、登入版・桌機（8:105）、訪客版・手機 375（8:301）。

狀態：PR 1（#67）、PR 2（#68、#69）、3-0（#71）、3a（#72）、3b（#74）、3c（#75）已合併；PR 4 手機版（#76）也已合併。開放計畫見下方「開放計畫」。
正式專案 2026-12-03 12:58 改成 `true / 0`、`allowed_roles = {admin}`（核准：林琦道），
只有 admin 看得到；修改紀錄和開關步驟見 `docs/rollout-plan.md` 的 new_layout 一節。

## 原則

- 純 HTML／CSS／JS，不改成框架、不新增外部套件、**不放寬 CSP**（`site/tests/v2-css.test.js` 檢查 CSP 一字不差）。
- 放在 feature flag `new_layout` 後面，預設關閉，先只開給 admin。
- 新版畫在獨立的 `<main class="v2">`，舊版的程式和測試完全不動；資料、計算、規則、換匯計畫、推播沿用既有的函式。
- 顏色只用 `style.css` 的變數（名稱和設計稿的變數一致；新增 `--chip`）。`v2.css` 不寫死任何顏色。
- **漲跌一律用灰色（`--muted`）**，▲▼ 只表示方向，不用紅綠，避免看起來像在建議什麼時候換。
- 設計稿上的數字、走勢圖、日期都是示意，一律接真實資料；頁尾的「數字為示意」不放。
- 字型沿用系統字型（Windows：微軟正黑體；iPhone：蘋方）。設計稿的 Noto Sans TC 要從外部載入、會放寬 CSP，所以不用；字寬會和設計稿略有不同。
- 只在多人版；單人版（`AUTH_ENABLED=false`）維持舊版。

## 已決定的事（2026-12-03）

| # | 項目 | 決定 |
|---|---|---|
| 1 | 幣別徽章 | 用國旗取代設計稿的文字徽章（JP、US…）。來源 flag-icons 7.6.0（MIT），`site/flags/` 附 LICENSE；歐元用歐盟旗 |
| 2 | 走勢 90 天、1 年 | 用 `seed/mega_daily_close.csv`（2025-11-17 起 243 個營業日）＋我們自己的收盤價（`daily_closes()`），Demo 前做 |
| 3 | 訪客版只對你開 | 登入且 `new_layout` 開啟時，記在這台裝置（localStorage `fx-layout`）；登出後的訪客畫面也用新版 |
| 4 | 全部幣別、切換幣別 | 登入版也有「全部幣別」（設計稿漏畫）。點常用幣別卡、點列表的某一列、試算外幣的 ▾，三者同步切換走勢圖和試算的幣別 |
| 5 | 試算 | 只有外幣那邊能選，台幣固定、拿掉 ▾。反向試算（外幣換台幣）是之後的待辦 |
| 6 | 通知設定「修改」 | 原地展開完整設定（Email 開關、通知時段、推播） |
| 7 | 到價提醒新增、編輯 | 新增：列表最上方原地展開表單；編輯：那一列原地變成表單。保留 quick_target 的快速目標選項 |
| 8 | 用語 | 介紹區「出發前**的提醒日**」（不用「該換」）；到價提醒「**距離目標** 1.9%」（不用「還要再跌」） |
| 9 | 漲跌標籤 | 和前一個營業日最後一筆牌告相比，標籤寫「**較前一營業日**」（不寫「今天」）；保留灰色 ▲▼ |

## 版面切換（`site/layout.js`）

| 情況 | 版面 |
|---|---|
| 登入、`new_layout` 開啟 | 新版，並記在這台裝置 |
| 登入、`new_layout` 關閉 | 舊版，並忘掉這台裝置的紀錄（kill switch 在下次登入時生效） |
| 訪客、這台裝置記住了 | 新版 |
| 訪客、沒記住 | 舊版 |
| 新版的畫面（`layout2.js`）還沒載入 | 一律舊版（不會出現空白頁） |

結果寫在 `<html data-layout="v1|v2">`；`v2.css` 用它只顯示其中一套。

開放（正式專案的 SQL Editor，只開給 admin）：

```sql
update public.feature_flags set enabled = true, rollout = 0, allowed_roles = '{admin}'
 where flag = 'new_layout';
```

關閉：`update public.feature_flags set enabled = false where flag = 'new_layout';`
- **緊急退回舊版（V2）**：網址加 `?layout=v1`（`https://xysmr.github.io/fx-alert/?layout=v1`）這次一律用舊版，
  並忘掉這台裝置記住的新版；這一頁登入也不會重新記住。下次打開（沒有參數）照原本的規則。
  只能退回舊版，`?layout=v2` 等其他值都沒有作用。

## PR

| PR | 內容 |
|---|---|
| 1 共用樣式與基礎 | `new_layout` migration（只新增一筆關閉的 flag）、`flags.js`、`--chip`、`v2.css` 共用元件、`layout.js`、國旗 SVG 和授權 |
| 2 訪客版・桌機 | 頁首、介紹區、常用幣別卡（較前一營業日、迷你走勢）、走勢圖（7 天／30 天／90 天／1 年）、試算、全部幣別、頁尾 |
| 3 登入版・桌機 | 頁首帳號、我的換匯計畫、我的到價提醒（原地新增、編輯）、走勢圖靜態目標虛線、試算的「等到目標」、最近的通知、通知設定（原地展開）、全部幣別 |
| 4 手機版 375 | 斷點、常用幣別左右滑加圓點、走勢圖改矮、頁首精簡 |

## 訪客版的資料從哪來（PR 2）

| 畫面 | 資料 |
|---|---|
| 常用幣別卡的漲跌 | `data.json` 的 `day_change_pct`：現價和前一個營業日收盤價（`prev_close`）比，▲▼ 灰色，寫「較前一營業日」 |
| 常用幣別卡的迷你走勢 | `daily/<幣別>.json` 近 30 天的收盤價＋現價 |
| 走勢 7 天 | `history/<幣別>.json`（每 30 分鐘的牌告）；兩筆相隔超過 3 小時就斷開 |
| 走勢 30 天、90 天、1 年 | `daily/<幣別>.json`（`daily_closes()`：seed 收盤價＋我們 16:00–16:10 的收盤價），今天還沒收盤時最後補現價；兩個收盤價相隔超過 4 天就斷開（週末 3 天不斷） |
| 全部幣別的 30 天變動 | 和走勢圖 30 天同一份資料（收盤價＋現價）、同一個函式 `rangeChangePct`；舊版仍用 `data.json` 的 `change_pct`（牌告算的） |

`daily/` 由 `build-site` 產生，部署前 `daily_problems()` 檢查欄位（只能有 code、start、dd、v）。
點常用幣別卡、全部幣別的一列、試算的外幣選單，三者同步（記在 `fx-alert.currency`，和舊版共用）。

## 登入版的資料從哪來（PR 3-0、3a）

- 讀寫都經過 `site/store.js`（`FxStore`，PR 3-0），舊版和新版是同一套查詢。
- 提醒日期、金額、驗證用 `trips.js` 的純函式（`FxTrips.lib`），和舊版同一份。
- 登入狀態：`account.js` 發 `fx:session`（登入與否、email、到價提醒、trip_plan）；
  新版的登出、client、銀行日曆、A10 事件記錄都透過 `FxAccount`。
- 旅程依出發日排序（最近出發的在前，已出發的放後面）；1 個旅程＋新增卡時旅程卡寬、新增卡 330px，其他一列兩張。
- 新增、編輯、記錄換匯都在卡片原地展開；刪除也在原地確認，不跳瀏覽器視窗。
- 試算的「等到你的目標」、走勢圖的目標虛線用這個幣別**啟用中**的到價提醒；虛線是靜態的（拖拉在 Demo 後）。

## 我的到價提醒（PR 3b）

- 一列：國旗、名稱、「現在 0.2090」、「目標 0.2050」、「距離目標 1.9%」（決定 8；現價已在目標以下時「已在目標以下」）、狀態、編輯。
- 狀態：Email 已關閉 ＞ 已停用 ＞ 已通知 ＞ 已到價 ＞ 等待中；都是灰色，只有「已到價」用橘色（和舊版卡片一樣）。
- 新增表單在清單最上方原地展開；編輯是那一列原地變成表單（目標、啟用、進階：回升門檻）；
  「目標價差太多」和刪除都在原地確認。全部幣別的「設定提醒」：已經有提醒就打開那一列，沒有就打開新增並選好幣別。
- 驗證、快速選項、回升門檻、錯誤訊息用 `account.js` 的純函式（`FxAccount.lib`），和舊版同一份；寫入經過 `store.js`。
- A10：快速選項每個表單只記第一次點擊（`quick_target_clicked`），新增成功才記 `alert_saved`；quick_target 關閉時不顯示快速選項。

## 最近的通知、通知設定、刪除帳號（PR 3c）

- 最近的通知：到價通知（`notifications`）和換匯計畫的提醒（`trip_notifications`）合在一起、新的在前；
  先列 5 筆，「看全部」原地展開到 20 筆。換匯計畫的用語用 `trips.js` 的 `KIND_LABELS`（同一份）。
- 通知設定：摘要三列（Email、通知時段、這台裝置的推播；web_push 沒開時不列推播）；
  「修改」原地展開（決定 6）：Email 開關（關閉時原地確認，文字和舊版一樣）、通知時段、推播（沿用 `push.js` 的 `FxPush.section`）。
- 刪除我的帳號：頁尾紅字，原地展開；輸入確認文字才能按；和舊版共用 `account.js` 的 `runDeleteAccount`。
  說明多寫了「換匯計畫」（旅程會跟著刪除：`trips.user_id → profiles on delete cascade`）。

## 手機版（PR 4）

- 斷點只有兩個，都是 `max-width`：**900px**（平板：走勢圖和試算、通知和設定改成單欄，常用幣別一列兩張）、
  **640px**（手機：設計稿 8:301）。
- 手機版：頁首只留品牌、短狀態（「資料正常・15:05」）和「登入」；介紹區直排、按鈕滿版；
  常用幣別左右滑（卡片 200px、scroll-snap）＋圓點；走勢圖的期間移到標題下面、圖改矮（150px）、X 軸 3 個日期；
  全部幣別名稱一行、代碼一行，訪客不顯示「設定提醒」欄。
- 登入版的手機版設計稿沒有畫：同樣原則改成單欄（旅程卡、表單、到價提醒一列拆兩行、通知和設定）。
- 檢查：320、375、414、768 寬，訪客版和登入版都沒有橫向捲動、沒有超出畫面的文字。

## 開放計畫（2026-12-03 PM 決定；每一步執行前照慣例先確認）

新版面的 PR 都已完成（#67～#76）。這一節是開放的順序、每一步的檢查、出問題怎麼切回舊版，以及最後怎麼移除舊版。

### 2026-12-03 晚上 PM 改變決定：提前全部開放

雲端運算課的期末報告 12/10 要上台，要用新版展示，所以**提前全部開放**（登入的人＋訪客），
不等 12/16，跳過 12/12 檢查點和階段 1（beta）。PM 知道會影響 A10 實驗的數字（報表處理另外決定）。
順序：V1（本 PR）合併、部署 → 正式專案 `rollout = 100`（SQL 先截圖確認）→ 驗證訪客、登入都是新版。
下面原本的階段表保留做紀錄；kill switch 和 `?layout=v1` 照常可用。

**實際執行（正式專案，唯讀 SQL 確認）**：`new_layout` 在 **2026-12-03 23:05:15** 改成 `true / 100`（登入的人＋訪客，
V1 #92 已部署）；`quick_target`（A10）在 **2026-12-03 23:20:00** 開到 `true / 20`。

**A10 實驗是在新版面上進行的**：quick_target 開始 rollout 時，所有人（含訪客）已經是新版。
**12/15 Demo 前除非緊急（kill switch 的情況），不切換版面**，避免實驗中途換畫面，數字前後不能比。

### PM 的決定（2026-12-03）

| # | 問題 | 決定 |
|---|---|---|
| 1 | 一般使用者什麼時候開 | **12/16（Demo 之後）**。Demo 當天用 admin 帳號展示新版（只有 admin 看得到，不影響 A10 實驗的數字） |
| 2 | 分階段還是直接 rollout 100 | **依角色分階段** |
| 3 | 訪客要不要看到新版 | **要**，做 V1；排在階段 2 之後，觀察幾天沒問題再開放 |
| 4 | 要不要 V2（`?layout=v1`） | **要** |
| 5 | 階段 1 的 beta | PM 的兩位組員（帳號由 PM 提供） |
| — | 最後一步 | 全面開放、穩定兩週後，**移除舊版程式和 new_layout flag**（階段 4） |

### 開放前要知道的兩個限制

1. **訪客現在看不到新版。** `layout.js` 對訪客只看「這台裝置有沒有記住新版」（曾經用 flag 開啟的帳號登入過）。
   資料庫的 flag 判斷不了訪客，rollout 100 也一樣，所以要做 V1（階段 3）。
2. **和 A10 實驗撞期。** quick_target 的 rollout 是 12/06 20% → 12/10 50% → 12/15 Demo 100%（`docs/rollout-plan.md`），
   HDD 報表只算一般使用者（`role = 'user'`）。新版把整個畫面換掉，所以一般使用者等 Demo 之後（12/16）才開；
   admin、beta 不算進報表，階段 0、1 不影響實驗。

### 階段

| 階段 | 日期 | 誰看得到 | 設定 | 進下一階段的條件 |
|---|---|---|---|---|
| 0 | 現在 | admin | `true / 0 / {admin}`（已執行，見修改紀錄） | 12/12 檢查點全部通過、V2 已合併 |
| 1 | 12/12 | admin＋兩位組員 | 組員設成 beta；`allowed_roles = {admin,beta}` | 到 12/16 沒有問題回報、console 沒有錯誤 |
| 2 | 12/16 | 所有登入的人 | `rollout = 100` | 觀察幾天（建議 3 天）沒有問題、沒拉過 kill switch；V1 已合併 |
| 3 | 2 之後 | 加上訪客 | V1 的公開開關打開 | 穩定兩週 |
| 4 | 3＋兩週 | — | 移除舊版程式和 new_layout flag | 見下方「階段 4」 |

### 要先做的小 PR

| PR | 內容 | 什麼時候合併 |
|---|---|---|
| **V2** | 網址參數 `?layout=v1`：打開就用舊版，並忘掉這台裝置記住的新版（之後登入照 flag 判斷）；有測試 | **12/12 檢查點之前**（kill switch 的補強，階段 1 開始前就要有）——本 PR |
| **V1** | `build-site` 把「new_layout 對所有人開啟」（`enabled = true` 且 `rollout = 100`）寫進 `data.json` 的公開欄位；`layout.js` 讀到就讓訪客也用新版；關掉時訪客下一次產生網站資料後回到舊版；公開欄位不含任何個人資料；有測試 | ~~階段 2 之後、階段 3 之前~~ 提前到 2026-12-03（見上方） |

### 1. 12/12 檢查點（全部打勾才進階段 1）

| # | 項目 | 怎麼確認 | 負責 |
|---|---|---|---|
| C1 | 程式都已合併部署 | #67～#76、V2 合併；main 的 CI 和 deploy-pages 成功；正式網站的 `layout2.js` 是最新版 | Claude |
| C2 | 真機：手機 | iPhone Safari（含加到主畫面）、Android Chrome：訪客版、登入版各看一次，沒有超出畫面、沒有壓字 | PM（截圖） |
| C3 | 真機：電腦 | Chrome、Edge（Windows）1280 寬：訪客版、登入版 | PM |
| C4 | 正式專案冒煙測試（admin） | 用測試資料各做一次再刪掉：建立旅程→記錄換匯→編輯→刪除；新增提醒（含快速選項）→編輯→刪除；Email 關再開；通知時段改再改回。前後各跑一次唯讀 SQL，確認 admin 的資料一樣 | Claude（PM 確認後操作） |
| C5 | 舊版沒有被影響 | 用一般帳號（或登出的電腦）看舊版：設定提醒、旅程、刪除帳號流程正常（#71 的重構也在舊版） | PM |
| C6 | 資料正確 | 狀態列「資料正常」；走勢 7 天（牌告）／30 天以上（營業日收盤價，沒有週末）；全部幣別的 30 天變動和走勢標題一致 | Claude |
| C7 | 用語 | 前端用語檢查（CI）通過；畫面上沒有「建議、該換、划算」等字；換匯計畫附「僅供參考，不保證未來匯率走勢」 | CI＋Claude |
| C8 | 無障礙 | 鍵盤 Tab 走一遍：焦點框看得到；選中的幣別有 aria-pressed／aria-current；原地確認可以用鍵盤取消 | Claude |
| C9 | 錯誤 | 正式網站 console 沒有錯誤（登入、登出、切換幣別、四個期間） | Claude |
| C10 | 退路演練 | 在 **staging** 演練一次「切回舊版」（kill switch＋`?layout=v1`），記下生效時間 | Claude（PM 確認 SQL 後執行） |

任何一項沒過：維持階段 0，Demo 用 admin 帳號展示新版或改用舊版，修好再重新檢查。

### 階段 1 的前置作業（兩位組員）

1. **Google 登入的發布狀態**：PM 到 Google Cloud Console（正式專案用的 OAuth 用戶端）→ OAuth 同意畫面，確認「發布狀態」。
   如果是 **Testing**，只有「測試使用者」名單裡的帳號能登入：先把兩位組員的 Gmail 加進測試使用者（PM 操作；Gmail 不寫進 repo）。
2. **組員各登入正式網站一次**：登入才會建立 `profiles`；之後唯讀 SQL 確認多了兩個 user（只看數量，不列 Email）。
3. **設成 beta（PM 2026-12-03 決定：Email 由 PM 自己填）**：Claude 把 SQL 貼進正式專案的 SQL Editor，
   Email 的位置留成 `'這裡填組員1'`、`'這裡填組員2'`；PM 確認是 fx-alert（PRODUCTION）後自己填入 Email、按 Run。
   `returning` 只回角色和筆數；Claude 之後只用唯讀 SQL 確認 beta 的數量，不看、不記錄組員的 Email。
4. **開 beta**：`update public.feature_flags set allowed_roles = '{admin,beta}' where flag = 'new_layout' returning …`（同樣先截圖確認）。
5. 修改紀錄補兩列（角色、flag），請組員重新整理確認看到新版。

### 2. 每一階段的 SQL（正式專案，都先截圖確認再執行）

```sql
-- 階段 1：加上 beta
update public.feature_flags set allowed_roles = '{admin,beta}' where flag = 'new_layout'
returning flag, enabled, rollout, allowed_roles, updated_at;

-- 階段 2：所有登入的人
update public.feature_flags set rollout = 100 where flag = 'new_layout'
returning flag, enabled, rollout, allowed_roles, updated_at;
```

階段 3 不另外下 SQL：V1 合併後，`enabled = true` 且 `rollout = 100` 時訪客就會看到新版（下一次產生網站資料後）。

V1 的實作：deploy-pages 的「Build data.json」用**公開的** `SUPABASE_PUBLISHABLE_KEY` 讀 `feature_flags`
（表本來就開放 anon 讀取），由 `src/fx_alert/public_flags.py` 算出 `data.json` 的 `public_flags.new_layout`（只有布林值）。
讀不到一律 `false`（訪客維持舊版）。前端 `layout.js` 讀到 `true` 就讓訪客用新版，並記在這台裝置（`fx-layout-public`），
下次打開在 `<head>` 就決定，不先閃出舊版；第一次打開的訪客會先看到舊版一下才換成新版。

### 3. 出問題時怎麼馬上切回舊版

**緊急關閉（kill switch）**：正式專案 SQL Editor（先截圖確認是 fx-alert（PRODUCTION）、有 `where flag = 'new_layout'`）

```sql
update public.feature_flags set enabled = false where flag = 'new_layout'
returning flag, enabled, rollout, allowed_roles, updated_at;
```

| 誰 | 什麼時候回到舊版 |
|---|---|
| 登入中的人 | 重新整理頁面（flag 每次載入都重新讀） |
| 用新版登入過、現在登出的裝置 | 下一次登入；**急的話給他 `https://xysmr.github.io/fx-alert/?layout=v1`**（V2） |
| 訪客（V1 之後） | **關掉 flag 後一定要手動觸發一次部署**（見下方），之後重新整理就是舊版 |

**關掉 flag 後，手動觸發一次部署（訪客才會回到舊版）**：GitHub → Actions → **deploy-pages** → Run workflow（branch: main）。

為什麼一定要手動：訪客看哪一版是部署時寫進 `data.json`（`public_flags`）和 `index.html`（`data-layout-public`）的。
check-rates 只有**匯率有變動**時才會呼叫 deploy-pages（只有最後檢查時間改變不部署），
晚上、週末、假日可能好幾個小時都不會部署，關掉 flag 之後訪客會一直是新版。

**從關掉到使用者看到舊版，最慢多久（2026-12-04 依實際部署紀錄估算）：**

| 誰 | 一般 | 最慢 | 說明 |
|---|---|---|---|
| 登入中的人 | 重新整理就生效 | 重新整理就生效 | flag 每次載入都重新讀 |
| 訪客 | 按 Run workflow 後約 **2 分鐘**＋重新整理 | 約 **22 分鐘** | 部署實測 1～1.5 分鐘，失敗重試時最多 12 分鐘（`timeout-minutes: 12`）；瀏覽器可能還留著舊的 `index.html` 最多 10 分鐘（GitHub Pages `max-age=600`），這段時間會先顯示新版的「讀取中…」，讀到 `data.json`（每次都重新下載）後切回舊版 |
| 用新版登入過、現在登出的裝置 | 下一次登入 | — | 急的話給他 `?layout=v1` |
| 已經開著頁面、沒重新整理的人 | — | 重新整理前都不會變 | 群組通知請大家重新整理 |

**如果是程式本身壞掉（關 flag 不夠，例如舊版也受影響）：**
1. revert 出問題的 PR（GitHub 的 Revert 按鈕 → 新 PR → CI → 合併），deploy-pages 約 3～5 分鐘重新部署
2. #71（store.js 重構）是唯一會影響舊版的 PR，必要時單獨 revert（沒有資料庫變更）

**每次切換都要記錄**：`docs/rollout-plan.md` 的 new_layout 修改紀錄補一列（時間、修改、核准人、原因），群組通知，開 issue 記原因。

### 4. 階段 4：移除舊版程式和 new_layout flag（全面開放、穩定兩週後）

**開始的條件（全部成立）**
- 階段 3（訪客也是新版）已經穩定兩週：沒拉過 kill switch、沒有未解決的新版面 issue
- 這兩週 `?layout=v1` 沒有被當成日常使用的方式（有人一直需要舊版，就表示新版還缺東西）
- A10 實驗已經結束、報告已經交（移除舊版會改到 `account.js`、`trips.js` 記錄事件的地方）

**步驟（每一步一個 PR，都可以單獨 revert）**

| 步驟 | 內容 | 注意 |
|---|---|---|
| R1 | 移除舊版畫面：`index.html` 舊版的區塊、`app.js` 畫舊版的部分、`account.js`／`trips.js` 畫舊版表單的部分、`style.css` 只給舊版用的規則 | 保留新版也在用的：`app.js` 讀 `data.json` 和計算的函式、`account.js` 的登入流程和 `lib`、`trips.js` 的 `lib`、`push.js`、`store.js`；A10 事件改由新版記錄（exposed 也要搬） |
| R2 | 移除版面切換：`layout.js`、`<html data-layout>`、`v2.css` 裡 `html[data-layout="v2"]` 的切換規則、`?layout=v1`、V1 的公開欄位 | 部署清單（deploy-pages 的 Assemble）和 `test_every_local_file_the_pages_use_is_deployed` 一起改 |
| R3 | 移除 new_layout flag：新的 migration 刪掉 `feature_flags` 的那一列（走 deploy-migrations，先 staging 再正式，正式要核准）；`flags.js` 的清單、`supabase/staging/feature_flags.sql`、相關測試 | migration 檔名用實際建立時間；revert = 新的 migration 把那一列加回來 |
| R4 | 文件：`docs/new-layout.md` 改成「已完成」、`docs/rollout-plan.md` 的 new_layout 一節結案、README 的結構說明 | — |

**每一步的檢查項目**
- 全部測試通過（Python、資料庫、前端、ruff）；被移除的功能，對應的測試一起移除，其他測試不能改預期
- **staging 手動走一遍所有寫入**（和 3-0 一樣：Email、時段、新增／修改／刪除提醒、A10 事件、建立旅程、記錄／刪除換匯、修改／刪除旅程、刪除帳號），列出結果
- A10 事件：exposed、trip_created、quick_target_clicked、alert_saved 都還會記錄（唯讀 SQL 對照）
- 真機：iPhone、Android、電腦各看一次訪客版和登入版
- 正式網站 console 沒有錯誤、沒有 404（舊檔案移除後，瀏覽器快取的舊頁面可能還會引用，至少觀察一天）
- 用語檢查、CSP 不變、沒有新的外部套件

## 之後的待辦

- V2：`?layout=v1`（12/12 檢查點之前；本 PR）
- V1：訪客的新版面公開開關（階段 2 之後）
- 階段 4：全面開放、穩定兩週後移除舊版程式和 new_layout flag（R1～R4）
- `flag_changes` 表：用 trigger 自動記錄 `feature_flags` 每次修改的舊值、新值和時間（Demo 後）
- 在走勢圖上拖拉目標線（Demo 後；Demo 前只畫靜態的目標虛線，標籤不寫「上下拖拉可調整」）
- 反向試算（外幣換台幣）
