"""訪客也看得到的 feature flag（新版面開放計畫 V1）。

部署網站（deploy-pages）時用**公開的** publishable key 讀 public.feature_flags
（表本來就開放 anon 讀取：policy "flags are public"），只回傳「是不是對所有人開啟」：

    new_layout：enabled = true 且 rollout >= 100 → True

結果寫進 data.json 的 public_flags（只有布林值，沒有任何個人資料）；
訪客的 layout.js 讀到 True 才用新版。
讀不到（沒開登入功能、網址或金鑰格式不對、網路錯誤、Supabase 暫停）一律當成 False：訪客維持舊版。
kill switch：把 new_layout 關掉（enabled = false 或 rollout < 100）後，
下一次產生網站資料時訪客回到舊版。
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from typing import Any

import requests

from fx_alert.site_config import SiteConfigError, build_site_config

PUBLIC_FLAGS = ("new_layout",)
FULL_ROLLOUT = 100


def everyone_on(row: Mapping[str, Any] | None) -> bool:
    """feature_flags 的一列 → 是不是對所有人（含訪客）開啟。"""
    if not row or row.get("enabled") is not True:
        return False
    try:
        return int(row.get("rollout") or 0) >= FULL_ROLLOUT
    except (TypeError, ValueError):
        return False


def fetch_public_flags(
    env: Mapping[str, str],
    get: Callable[..., Any] = requests.get,
) -> tuple[dict[str, bool], str | None]:
    """回傳 ({flag: bool}, 讀不到的原因或 None)。讀不到時全部 False。"""
    off = {f: False for f in PUBLIC_FLAGS}
    try:
        cfg = build_site_config(env)  # 和 config.js 同一套檢查：只接受 publishable key
    except SiteConfigError as exc:
        return off, f"設定不正確：{exc}"
    if not cfg.get("authEnabled"):
        return off, "登入功能沒有開啟"
    try:
        res = get(
            f"{cfg['supabaseUrl']}/rest/v1/feature_flags",
            params={"select": "flag,enabled,rollout", "flag": f"in.({','.join(PUBLIC_FLAGS)})"},
            headers={"apikey": cfg["supabaseKey"], "Authorization": f"Bearer {cfg['supabaseKey']}"},
            timeout=10,
        )
        res.raise_for_status()
        rows = {r.get("flag"): r for r in res.json()}
    except (requests.RequestException, ValueError, AttributeError, TypeError) as exc:
        return off, f"讀不到 feature_flags（{type(exc).__name__}）"
    return {f: everyone_on(rows.get(f)) for f in PUBLIC_FLAGS}, None
