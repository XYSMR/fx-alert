"""V1：訪客也看得到的 feature flag（src/fx_alert/public_flags.py）。"""

from __future__ import annotations

import requests

from fx_alert.public_flags import everyone_on, fetch_public_flags

ENV = {
    "AUTH_ENABLED": "true",
    "SUPABASE_URL": "https://abcdefghijklmnopqrst.supabase.co",
    "SUPABASE_PUBLISHABLE_KEY": "sb_publishable_abcdefghijklmnop",
}


class FakeResponse:
    def __init__(self, rows, status=200):
        self.rows, self.status = rows, status

    def raise_for_status(self):
        if self.status >= 400:
            raise requests.HTTPError(str(self.status))

    def json(self):
        return self.rows


def test_everyone_on_needs_enabled_and_full_rollout():
    assert everyone_on({"enabled": True, "rollout": 100})
    assert not everyone_on({"enabled": True, "rollout": 99})
    assert not everyone_on({"enabled": False, "rollout": 100}), "kill switch"
    assert not everyone_on({"enabled": "true", "rollout": 100})
    assert not everyone_on(None)
    assert not everyone_on({"enabled": True, "rollout": "x"})


def test_fetch_reads_with_publishable_key_only():
    calls = []

    def get(url, **kw):
        calls.append((url, kw))
        return FakeResponse([{"flag": "new_layout", "enabled": True, "rollout": 100}])

    flags, why = fetch_public_flags(ENV, get=get)
    assert flags == {"new_layout": True} and why is None
    url, kw = calls[0]
    assert url == "https://abcdefghijklmnopqrst.supabase.co/rest/v1/feature_flags"
    assert kw["headers"]["apikey"].startswith("sb_publishable_")
    assert kw["params"]["select"] == "flag,enabled,rollout", "只讀需要的欄位（不讀 allowed_roles）"


def test_fetch_off_when_anything_goes_wrong():
    def boom(*a, **kw):
        raise requests.ConnectionError("down")

    assert fetch_public_flags(ENV, get=boom)[0] == {"new_layout": False}
    assert fetch_public_flags(ENV, get=lambda *a, **k: FakeResponse([], 500))[0] == {
        "new_layout": False
    }
    assert fetch_public_flags(ENV, get=lambda *a, **k: FakeResponse([]))[0] == {"new_layout": False}
    assert fetch_public_flags({"AUTH_ENABLED": "false"})[0] == {"new_layout": False}
    secret = {**ENV, "SUPABASE_PUBLISHABLE_KEY": "sb_secret_abcdefghijklmnop"}
    flags, why = fetch_public_flags(
        secret,
        get=lambda *a, **k: FakeResponse([{"flag": "new_layout", "enabled": True, "rollout": 100}]),
    )
    assert flags == {"new_layout": False} and "secret" in why, "secret key 一律拒絕，不會拿去讀"
