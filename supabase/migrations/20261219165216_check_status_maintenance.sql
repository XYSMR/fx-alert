-- check_status 加一欄：兆豐銀行官網維護的開始時間（沒有維護時是 null）。
--
-- 兆豐維護時（例如週日凌晨），API 會回一頁「暫停服務公告」。check-rates 認得這頁後：
--   * 這次檢查記成「銀行維護中，略過」，不算錯誤（Actions 不會變紅、不 ping healthchecks /fail）
--   * 第一次遇到維護時寫入開始時間，之後每次沿用；恢復正常時清成 null
--   * 網頁狀態列讀到這個時間，就顯示「兆豐銀行系統維護中，匯率暫停更新」
--   * 維護超過 12 小時才算錯誤（程式在 fx_alert/main.py 判斷），避免真的壞掉卻沒人知道
--
-- 只新增一個欄位、不動既有資料。公開可讀：和其他欄位一樣只是時間，沒有錯誤訊息。
-- 欄位權限沿用整張表的設定（anon、authenticated 只能讀；只有 service_role 能寫）。

alter table public.check_status add column if not exists maintenance_since timestamptz;

comment on column public.check_status.maintenance_since is
  '兆豐銀行官網維護的開始時間；沒有維護時是 null。任何人可讀，只有 check-rates（secret key）可寫。';
