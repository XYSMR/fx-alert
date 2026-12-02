-- 新版面（Figma v2）的 feature flag：new_layout，預設關閉（連 admin、beta 都關）。
--
-- ⚠ 這個 migration 只「新增」一筆 flag，不修改任何現有的資料表、函式、policy 或 flag，
--   所以 A10 Demo 用到的 trip_plan、quick_target 和 web_push 都不受影響
--   （tests/test_new_layout_migration_scope.py 逐句檢查）。
--
-- 開放方式（docs/new-layout.md）：先只開給 admin：
--   update public.feature_flags set enabled = true, rollout = 0, allowed_roles = '{admin}'
--    where flag = 'new_layout';
-- 前端判斷見 site/layout.js：登入且 new_layout 開啟時，這台裝置記住要用新版面，登出後的訪客畫面也用新版。

insert into public.feature_flags (flag, enabled, rollout) values ('new_layout', false, 0);
