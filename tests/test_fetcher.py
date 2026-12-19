import pytest
import requests

from fx_alert.fetcher import (
    API_PARAMS,
    API_URL,
    TIMEOUT_SECONDS,
    BankMaintenance,
    FetchError,
    fetch_rates_json,
)


class FakeResponse:
    def __init__(self, content: bytes, status: int = 200):
        self.content = content
        self.status_code = status

    def raise_for_status(self):
        if self.status_code >= 400:
            raise requests.HTTPError(f"{self.status_code} error")


class FakeSession:
    def __init__(self, response=None, exc=None):
        self.response = response
        self.exc = exc
        self.calls = []

    def get(self, url, **kwargs):
        self.calls.append((url, kwargs))
        if self.exc:
            raise self.exc
        return self.response


def test_sends_one_request_with_params_timeout_and_user_agent():
    session = FakeSession(FakeResponse(b'{"rates": []}'))
    fetch_rates_json(session=session)
    assert len(session.calls) == 1
    url, kwargs = session.calls[0]
    assert url == API_URL
    assert kwargs["params"] == API_PARAMS
    assert kwargs["timeout"] == TIMEOUT_SECONDS
    assert "fx-alert" in kwargs["headers"]["User-Agent"]


def test_returns_text_and_strips_bom():
    session = FakeSession(FakeResponse('﻿{"rates": []}'.encode()))
    assert fetch_rates_json(session=session) == '{"rates": []}'


def test_http_error_raises_fetch_error():
    with pytest.raises(FetchError):
        fetch_rates_json(session=FakeSession(FakeResponse(b"", status=503)))


def test_network_error_raises_fetch_error():
    with pytest.raises(FetchError):
        fetch_rates_json(session=FakeSession(exc=requests.ConnectionError("boom")))


def test_empty_body_raises_fetch_error():
    with pytest.raises(FetchError, match="空"):
        fetch_rates_json(session=FakeSession(FakeResponse(b"   \n")))


def test_html_page_raises_fetch_error():
    html = b"<!DOCTYPE html><html><head><title>Maintenance</title></head></html>"
    with pytest.raises(FetchError, match="HTML") as info:
        fetch_rates_json(session=FakeSession(FakeResponse(html)))
    assert not isinstance(info.value, BankMaintenance)  # 不是兆豐的維護公告：照樣算錯誤


# 2026-12-20（週日）00:00–06:00 兆豐維護時，API 實際回的內容（節錄）
MEGA_MAINTENANCE = (
    "<!DOCTYPE html><html><head><title>暫停服務公告</title></head><body>"
    "<h1>系統維護通知</h1><p>配合本行系統維護，臺北時間2026/12/20(週日)凌晨00:00至06:00"
    "暫停官網…等各項電子銀行服務。</p></body></html>"
).encode()


def test_bank_maintenance_page_with_403_raises_bank_maintenance():
    with pytest.raises(BankMaintenance, match="維護"):
        fetch_rates_json(session=FakeSession(FakeResponse(MEGA_MAINTENANCE, status=403)))


def test_bank_maintenance_page_with_200_raises_bank_maintenance():
    with pytest.raises(BankMaintenance):
        fetch_rates_json(session=FakeSession(FakeResponse(MEGA_MAINTENANCE)))


def test_bank_maintenance_is_a_fetch_error():
    """沒有特別處理維護的地方（例如舊的呼叫端）照樣當成下載失敗。"""
    assert issubclass(BankMaintenance, FetchError)


def test_403_without_maintenance_notice_is_still_an_error():
    with pytest.raises(FetchError) as info:
        fetch_rates_json(session=FakeSession(FakeResponse(b"Forbidden", status=403)))
    assert not isinstance(info.value, BankMaintenance)
