"""從兆豐銀行下載牌告匯率 JSON（只負責 I/O，不做解析）。

本機手動測試：
    python -m fx_alert.fetcher
會實際抓一次，印出 JPY、KRW 的報價。
"""

from __future__ import annotations

import requests

API_URL = "https://www.megabank.com.tw/api/client/ExchangeRate/GetRateData"
API_PARAMS = {"sc_lang": "zh-TW", "sc_site": "bank-zh-tw", "dic_lang": "zh-TW"}
USER_AGENT = "fx-alert/0.1 (personal exchange-rate reminder; runs a few times per weekday)"
TIMEOUT_SECONDS = 15


class FetchError(RuntimeError):
    """下載失敗（網路錯誤、HTTP 非 200、回應是空的或是 HTML）。"""


class BankMaintenance(FetchError):
    """兆豐銀行官網在維護（回傳「暫停服務公告」頁）。不是我們的錯，check 記成「維護中，略過」。"""


#: 兆豐維護時回傳的公告頁（HTTP 403，標題「暫停服務公告」，內文「系統維護通知」）會有的字
MAINTENANCE_MARKERS = ("暫停服務公告", "系統維護")


def is_maintenance_page(text: str) -> bool:
    """回應內容是不是兆豐的維護公告頁（只看關鍵字，不解析 HTML）。"""
    return any(marker in text for marker in MAINTENANCE_MARKERS)


def fetch_rates_json(*, session: requests.Session | None = None) -> str:
    """下載一次匯率 JSON，回傳原始文字。只發一個 request，失敗就拋 FetchError，不重試。"""
    http = session or requests.Session()
    try:
        resp = http.get(
            API_URL,
            params=API_PARAMS,
            headers={"User-Agent": USER_AGENT, "Accept": "application/json"},
            timeout=TIMEOUT_SECONDS,
        )
    except requests.RequestException as exc:
        raise FetchError(f"下載兆豐匯率失敗：{exc}") from exc

    text = resp.content.decode("utf-8-sig", errors="replace")
    if (resp.status_code >= 400 or text.lstrip().startswith("<")) and is_maintenance_page(text):
        # 例：2026-12-20（週日）00:00–06:00，API 回 403 和「暫停服務公告」頁
        raise BankMaintenance("兆豐銀行官網系統維護中（回傳暫停服務公告）")
    try:
        resp.raise_for_status()
    except requests.RequestException as exc:
        raise FetchError(f"下載兆豐匯率失敗：{exc}") from exc
    if not text.strip():
        raise FetchError("兆豐匯率 API 回應是空的")
    if text.lstrip().startswith("<"):
        # 不是維護公告的 HTML（例如機器人驗證頁）：照樣算錯誤
        raise FetchError("兆豐回傳的是 HTML 網頁而不是 JSON（可能被擋）")
    return text


def _main() -> None:
    from fx_alert.parser import parse_rates

    board = parse_rates(fetch_rates_json())
    print(f"牌告時間：{board.quoted_at or '（未提供）'}")
    for code in ("JPY", "KRW"):
        q = board.quotes.get(code)
        if q is None:
            print(f"{code}: 找不到")
            continue
        print(f"{code}: 現金賣出={q.cash_sell}  現金買入={q.cash_buy}  即期賣出={q.spot_sell}")


if __name__ == "__main__":
    _main()
