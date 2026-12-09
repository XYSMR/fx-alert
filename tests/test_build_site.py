import json
from datetime import datetime, time, timedelta
from decimal import Decimal as D

import pytest

from fx_alert import main as main_mod
from fx_alert.build_site import (
    PERSONAL_FIELDS,
    build_data,
    distance_pct,
    public_problems,
    write_data_json,
)
from fx_alert.config import TAIPEI, AppConfig, BusinessHours
from fx_alert.history import append_alert, append_quotes, write_last_check
from fx_alert.rules import AlertState, Rule
from fx_alert.state_store import CurrencyState, save_states

NOW = datetime(2026, 11, 9, 16, 12, tzinfo=TAIPEI)


@pytest.fixture
def cfg(tmp_path):
    return AppConfig(
        data_dir=tmp_path / "data",
        hours=BusinessHours(True, time(9, 0), time(16, 30)),
        rules=(
            Rule("JPY", target=D("0.205"), buffer=D("0.001")),
            Rule("KRW", target=D("0.0250"), buffer=D("0.0002")),
        ),
    )


def seed(cfg):
    d = cfg.data_dir
    append_quotes(
        d, datetime(2026, 10, 1, 9, 5), {"JPY": D("0.2200"), "KRW": D("0.0270")}
    )  # >30 天
    append_quotes(d, datetime(2026, 10, 20, 9, 5), {"JPY": D("0.2150"), "KRW": D("0.0266")})
    append_quotes(d, datetime(2026, 11, 9, 16, 10, 12), {"JPY": D("0.2049"), "KRW": D("0.0263")})
    save_states(
        d / "state.json",
        {
            "JPY": CurrencyState(
                AlertState.TRIGGERED, "2026-11-09T16:12:10+08:00", "0.2049", "0.205"
            ),
            "KRW": CurrencyState(AlertState.ARMED, "2026-11-09T15:46:16+08:00", "0.0264"),
        },
    )
    append_alert(
        d, datetime(2026, 11, 9, 16, 12, 10, tzinfo=TAIPEI), "JPY", D("0.2049"), D("0.205")
    )
    write_last_check(d, datetime(2026, 11, 9, 16, 12, 10, tzinfo=TAIPEI), ok=True, errors=0)


# ---------- 距離目標 ----------


@pytest.mark.parametrize(
    ("rate", "target", "expected"),
    [
        # 除以「現價」：從現在的價格還要再跌多少
        ("0.2120", "0.205", 3.302),  # (0.2120-0.205)/0.2120 = 3.3019%
        ("0.2119", "0.205", 3.256),
        ("0.2050", "0.205", 0.0),
        ("0.2040", "0.205", -0.49),  # 已低於目標
        ("0.0263", "0.0250", 4.943),
        ("0.2051", "0.205", 0.049),  # 不到 0.1%：前端要能分辨，所以保留 3 位
    ],
)
def test_distance_pct(rate, target, expected):
    assert distance_pct(D(rate), D(target)) == expected


def test_distance_pct_divides_by_current_rate_not_target():
    # 現價 0.2119、目標 0.205：除以現價是 3.256%，除以目標會是 3.366%
    assert distance_pct(D("0.2119"), D("0.205")) != 3.366


# ---------- 整份 data.json ----------


def test_build_data_full(cfg):
    seed(cfg)
    data = build_data(cfg, cfg.data_dir, now=NOW, repo="XYSMR/fx-alert")

    assert data["schema"] == 1
    assert data["generated_at"] == "2026-11-09T16:12:00+08:00"
    assert data["quoted_at"] == "2026-11-09T16:10:12+08:00"
    assert data["last_check"] == {"at": "2026-11-09T16:12:10+08:00", "ok": True, "errors": 0}
    assert data["edit_config_url"] == "https://github.com/XYSMR/fx-alert/edit/main/config.yaml"
    assert (
        data["actions_url"] == "https://github.com/XYSMR/fx-alert/actions/workflows/check-rates.yml"
    )
    assert data["business_hours"] == {
        "weekdays_only": True,
        "start": "09:00",
        "end": "16:30",
        "first_check": "09:05",
        "interval_minutes": 30,
    }
    assert data["history_days"] == 30
    assert data["history_since"] == "2026-10-01T09:05:00+08:00"  # 最早一筆（就算超過 30 天）

    jpy, krw = data["currencies"]
    # 較前一營業日：現價那筆牌告是 11/09，前一個營業日是 11/06（11/07、11/08 週末），官方收盤 0.2112
    assert jpy.pop("prev_close") == {"date": "2026-11-06", "rate": "0.2112"}
    assert jpy.pop("day_change_pct") == -2.98  # (0.2049 − 0.2112) / 0.2112
    # 近 1 年的收盤價：seed 從 2025-11-17 開始，到今天（11/09，官方收盤優先）
    daily = jpy.pop("daily")
    assert daily[0] == ["2025-11-17", "0.2051"]
    assert daily[-1] == ["2026-11-09", "0.2119"]
    assert [d for d, _ in daily] == sorted(d for d, _ in daily)
    assert all(d <= "2026-11-09" for d, _ in daily), "不能有今天以後的資料"
    assert jpy == {
        "code": "JPY",
        "name": "日圓",
        "sort_order": 4,  # 兆豐牌告上的順序
        "popular_rank": 1,  # 下拉選單「常用」的第一個
        "change_pct": -4.7,  # 0.2150 → 0.2049（給「全部幣別一覽」用）
        "rate": "0.2049",
        "rate_at": "2026-11-09T16:10:12+08:00",
        "target": "0.2050",  # 價格一律顯示到牌告的小數 4 位
        "buffer": "0.0010",
        "rearm_above": "0.2060",
        "distance_pct": -0.049,
        "status": "triggered",
        "status_since": "2026-11-09T16:12:10+08:00",
        "high": {"rate": "0.2150", "at": "2026-10-20T09:05:00+08:00"},
        "low": {"rate": "0.2049", "at": "2026-11-09T16:10:12+08:00"},
        "history": [
            ["2026-10-20T09:05:00+08:00", "0.2150"],
            ["2026-11-09T16:10:12+08:00", "0.2049"],
        ],
        # 近 30 天（10/11–11/09）兆豐官方收盤 19 個營業日（seed/），沒有一天比 0.2049 低
        "recent": {"days": 19, "lower": 0, "since": "2026-10-11", "enough": True},
    }
    assert krw["status"] == "waiting" and krw["distance_pct"] == 4.943
    assert len(krw["history"]) == 2  # 10/01 超過 30 天，被排除

    assert data["alerts"] == [
        {
            "sent_at": "2026-11-09T16:12:10+08:00",
            "currency": "JPY",
            "rate": "0.2049",
            "target": "0.205",
        }
    ]


def test_currency_order_follows_config(cfg):
    seed(cfg)
    assert [c["code"] for c in build_data(cfg, cfg.data_dir, now=NOW)["currencies"]] == [
        "JPY",
        "KRW",
    ]


def test_target_comes_from_current_config_not_state(cfg):
    # 使用者改了目標價：頁面要立刻顯示新目標（狀態則等下次排程才重新判斷）
    seed(cfg)
    from dataclasses import replace

    lowered = replace(cfg, rules=(Rule("JPY", D("0.203"), D("0.001")), cfg.rules[1]))
    jpy = build_data(lowered, cfg.data_dir, now=NOW)["currencies"][0]
    assert jpy["target"] == "0.2030" and jpy["distance_pct"] == 0.927


def test_empty_data_dir_first_deploy(cfg):
    data = build_data(cfg, cfg.data_dir, now=NOW)
    assert data["last_check"] is None and data["quoted_at"] is None and data["alerts"] == []
    for c in data["currencies"]:
        assert c["rate"] is None and c["distance_pct"] is None
        assert c["high"] is None and c["low"] is None
        assert c["status"] == "waiting" and c["history"] == []
    assert data["history_since"] is None


def test_alerts_limited_and_newest_first(cfg):
    for i in range(25):
        at = NOW - timedelta(days=i)
        append_alert(cfg.data_dir, at, "JPY", D("0.2049"), D("0.205"))
    alerts = build_data(cfg, cfg.data_dir, now=NOW)["alerts"]
    assert len(alerts) == 20
    assert alerts[0]["sent_at"] > alerts[-1]["sent_at"]


# ---------- 不能外洩 ----------


def test_output_never_contains_secrets(cfg, tmp_path, monkeypatch):
    monkeypatch.setenv("SMTP_USER", "secret.user@gmail.com")
    monkeypatch.setenv("SMTP_PASSWORD", "abcdefghijklmnop")
    monkeypatch.setenv("MAIL_TO", "someone@example.com")
    seed(cfg)
    out = tmp_path / "site" / "data.json"
    write_data_json(build_data(cfg, cfg.data_dir, now=NOW), out)
    text = out.read_text(encoding="utf-8")
    for bad in ("@", "SMTP", "abcdefghijklmnop", "secret.user", "someone"):
        assert bad not in text


def test_repo_from_github_env(cfg, monkeypatch):
    monkeypatch.setenv("GITHUB_REPOSITORY", "someone/fork")
    assert build_data(cfg, cfg.data_dir, now=NOW)["repo_url"] == "https://github.com/someone/fork"
    monkeypatch.setenv("GITHUB_REPOSITORY", "not a repo")
    assert build_data(cfg, cfg.data_dir, now=NOW)["repo_url"] == "https://github.com/XYSMR/fx-alert"


def test_written_file_is_valid_utf8_json_with_lf(cfg, tmp_path):
    seed(cfg)
    out = tmp_path / "site" / "data.json"
    write_data_json(build_data(cfg, cfg.data_dir, now=NOW), out)
    raw = out.read_bytes()
    assert b"\r\n" not in raw
    assert json.loads(raw.decode("utf-8"))["currencies"][0]["name"] == "日圓"


# ---------- CLI ----------


def test_cli_build_site(cfg, tmp_path, monkeypatch, capsys):
    seed(cfg)
    conf = tmp_path / "config.yaml"
    conf.write_text(
        "data_dir: data\ncurrencies:\n  JPY:\n    target: '0.205'\n    buffer: '0.001'\n"
        "  KRW:\n    target: '0.0250'\n    buffer: '0.0002'\n",
        encoding="utf-8",
    )
    out = tmp_path / "site" / "data.json"

    # CLI 用的是真實的現在時間；固定成 NOW，種子資料才不會隨日期過了 30 天就被排除
    class _FrozenDatetime(datetime):
        @classmethod
        def now(cls, tz=None):
            return NOW.astimezone(tz) if tz else NOW

    monkeypatch.setattr(main_mod, "datetime", _FrozenDatetime)
    assert main_mod.main(["build-site", "--config", str(conf), "--out", str(out)]) == 0
    assert "JPY 0.2049" in capsys.readouterr().out
    assert json.loads(out.read_text(encoding="utf-8"))["currencies"][1]["code"] == "KRW"


def test_cli_build_site_with_corrupt_state(cfg, tmp_path, capsys):
    cfg.data_dir.mkdir(parents=True)
    (cfg.data_dir / "state.json").write_text("{bad", encoding="utf-8")
    conf = tmp_path / "config.yaml"
    conf.write_text("currencies:\n  JPY:\n    target: '0.205'\n", encoding="utf-8")
    out = tmp_path / "site" / "data.json"
    assert main_mod.main(["build-site", "--config", str(conf), "--out", str(out)]) == 1
    assert not out.exists()
    assert "失敗" in capsys.readouterr().err


# ---------- 30 天最高／最低 ----------


def test_high_low_takes_earliest_when_tied(cfg):
    d = cfg.data_dir
    for day, jpy in [(1, "0.2100"), (2, "0.2150"), (3, "0.2150"), (4, "0.2080"), (5, "0.2080")]:
        append_quotes(d, datetime(2026, 11, day, 9, 5), {"JPY": D(jpy)})
    jpy = build_data(cfg, d, now=NOW)["currencies"][0]
    assert jpy["high"] == {"rate": "0.2150", "at": "2026-11-02T09:05:00+08:00"}
    assert jpy["low"] == {"rate": "0.2080", "at": "2026-11-04T09:05:00+08:00"}


def test_high_low_ignore_quotes_older_than_30_days(cfg):
    d = cfg.data_dir
    append_quotes(d, datetime(2026, 9, 1, 9, 5), {"JPY": D("0.3000")})
    append_quotes(d, datetime(2026, 11, 2, 9, 5), {"JPY": D("0.2100")})
    jpy = build_data(cfg, d, now=NOW)["currencies"][0]
    assert jpy["high"]["rate"] == "0.2100"


def test_history_since_when_data_started_recently(cfg):
    """資料不滿 30 天：history_since 是最早一筆，前端據此顯示「資料從 11/09 開始累積」。"""
    d = cfg.data_dir
    append_quotes(d, datetime(2026, 11, 9, 9, 5), {"JPY": D("0.2114")})
    append_quotes(d, datetime(2026, 11, 9, 9, 13), {"JPY": D("0.2115")})
    data = build_data(cfg, d, now=NOW)
    assert data["history_since"] == "2026-11-09T09:05:00+08:00"


def test_first_quote_at_reads_oldest_month(cfg):
    from fx_alert.history import first_quote_at

    d = cfg.data_dir
    assert first_quote_at(d) is None
    append_quotes(d, datetime(2026, 11, 2, 9, 5), {"JPY": D("0.2100")})
    append_quotes(d, datetime(2026, 10, 30, 13, 35), {"JPY": D("0.2110")})
    assert first_quote_at(d) == datetime(2026, 10, 30, 13, 35, tzinfo=TAIPEI)


# ---------- 「下次更新」的時間要和 pg_cron 的排程一致 ----------


def test_first_check_matches_pg_cron_schedule():
    """主要排程是 pg_cron（:05、:35），GitHub schedule（:07、:37）只是備援。"""
    from pathlib import Path

    from fx_alert.build_site import SCHEDULE_INTERVAL_MINUTES, SCHEDULE_OFFSET_MINUTES

    root = Path(__file__).resolve().parents[1]
    sql = (root / "supabase/migrations/20261116153000_dispatch_24h.sql").read_text(encoding="utf-8")
    assert SCHEDULE_OFFSET_MINUTES == 5
    assert SCHEDULE_INTERVAL_MINUTES == 30
    assert f"'{SCHEDULE_OFFSET_MINUTES},{SCHEDULE_OFFSET_MINUTES + 30} * * * *'" in sql


# ---------- 公開版（多人版：AUTH_ENABLED=true 時部署用） ----------


def test_public_data_has_no_personal_settings(cfg):
    seed(cfg)
    full = build_data(cfg, cfg.data_dir, now=NOW, repo="XYSMR/fx-alert")
    data = build_data(cfg, cfg.data_dir, now=NOW, repo="XYSMR/fx-alert", public=True)
    assert public_problems(data) == []
    assert public_problems(full) != []  # 檢查本身有效：完整版一定會被抓到
    # 公開行情（走勢、每日收盤價）裡本來就會有 0.2050 之類的價格，所以只檢查行情以外的部分
    market = ("history", "daily", "rate", "high", "low", "prev_close")
    rest = {
        **data,
        "currencies": [{k: v for k, v in c.items() if k not in market} for c in data["currencies"]],
    }
    text = json.dumps(rest, ensure_ascii=False)
    for word in ("0.205", "0.0250", "target", "triggered", "edit/main/config.yaml"):
        assert word not in text, word
    assert data["alerts"] == []


def test_public_data_keeps_public_market_data(cfg):
    seed(cfg)
    full = build_data(cfg, cfg.data_dir, now=NOW, repo="XYSMR/fx-alert")
    data = build_data(cfg, cfg.data_dir, now=NOW, repo="XYSMR/fx-alert", public=True)
    for pub, ful in zip(data["currencies"], full["currencies"], strict=True):
        for k in (
            "code",
            "name",
            "rate",
            "rate_at",
            "high",
            "low",
            "history",
            "daily",
            "prev_close",
        ):
            assert pub[k] == ful[k], k
    for k in ("schema", "generated_at", "last_check", "quoted_at", "source", "business_hours"):
        assert data[k] == full[k], k


def test_public_fields_match_frontend_list():
    """前端 publicCurrencies 拿掉的欄位，必須涵蓋這裡公開版拿掉的欄位。"""
    import re
    from pathlib import Path

    js = (Path(__file__).resolve().parents[1] / "site/app.js").read_text(encoding="utf-8")
    block = re.search(r"const PERSONAL_FIELDS = \[(.*?)\];", js, re.S).group(1)
    frontend = set(re.findall(r'"(\w+)"', block))
    assert set(PERSONAL_FIELDS) <= frontend


def test_cli_build_site_public(cfg, tmp_path, capsys):
    seed(cfg)
    conf = tmp_path / "config.yaml"
    conf.write_text(
        f"data_dir: {cfg.data_dir.as_posix()}\n"
        "currencies:\n  JPY: {target: '0.205', buffer: '0.001'}\n",
        encoding="utf-8",
    )
    out = tmp_path / "site" / "data.json"
    args = ["build-site", "--config", str(conf), "--out", str(out), "--public"]
    assert main_mod.main(args) == 0
    data = json.loads(out.read_text(encoding="utf-8"))
    assert public_problems(data) == []
    assert "公開版" in capsys.readouterr().out


# ---------- 全部幣別、拆檔 ----------


def test_lists_every_currency_with_history_in_board_order(cfg):
    """多人版記錄了 18 種幣別：沒有設定目標的幣別也列出來（只有行情），依兆豐牌告的順序。"""
    d = cfg.data_dir
    append_quotes(
        d, datetime(2026, 11, 9, 9, 5), {"JPY": D("0.2114"), "VND": D("0.0015"), "USD": D("33.14")}
    )
    append_quotes(
        d, datetime(2026, 11, 9, 9, 35), {"JPY": D("0.2110"), "VND": D("0.0016"), "USD": D("33.10")}
    )
    data = build_data(cfg, d, now=NOW)
    codes = [c["code"] for c in data["currencies"]]
    assert codes == ["USD", "JPY", "KRW", "VND"]  # KRW 有規則，沒有資料也列出
    usd = data["currencies"][0]
    assert usd["rate"] == "33.1000" and "target" not in usd  # 沒有規則：沒有目標價欄位
    vnd = data["currencies"][3]
    assert vnd["rate"] == "0.0016" and vnd["change_pct"] == 6.67
    assert data["unsupported"] == [
        {"code": "ZAR", "name": "南非幣"},
        {"code": "SEK", "name": "瑞典幣"},
    ]


def test_compact_history_round_trip():
    from fx_alert.build_site import compact_history

    hist = [
        ["2026-11-09T09:05:00+08:00", "0.2114"],
        ["2026-11-09T09:13:07+08:00", "0.2115"],
        ["2026-11-10T09:05:00+08:00", "0.2107"],
    ]
    c = compact_history("JPY", hist)
    assert c == {
        "code": "JPY",
        "start": "2026-11-09T09:05:00+08:00",
        "dt": [0, 487, 85913],
        "v": [2114, 2115, 2107],
    }
    assert compact_history("VND", [["2026-11-09T09:05:00+08:00", "0.0015"]])["v"] == [15]
    assert compact_history("KRW", [])["v"] == []
    with pytest.raises(ValueError, match="不是牌告的 4 位小數"):
        compact_history("JPY", [["2026-11-09T09:05:00+08:00", "0.21145"]])


def test_write_data_json_splits_history(cfg, tmp_path):
    import json

    from fx_alert.build_site import history_problems, write_data_json

    seed(cfg)
    data = build_data(cfg, cfg.data_dir, now=NOW, public=True)
    out = tmp_path / "site" / "data.json"
    (tmp_path / "site" / "history").mkdir(parents=True)
    (tmp_path / "site" / "history" / "OLD.json").write_text("{}", encoding="utf-8")
    write_data_json(data, out)
    written = json.loads(out.read_text(encoding="utf-8"))
    assert all("history" not in c for c in written["currencies"])
    assert [c["history_url"] for c in written["currencies"]] == [
        "history/JPY.json",
        "history/KRW.json",
    ]
    files = sorted(p.name for p in (tmp_path / "site" / "history").iterdir())
    assert files == ["JPY.json", "KRW.json"]  # 舊的走勢檔清掉
    jpy = json.loads((tmp_path / "site" / "history" / "JPY.json").read_text(encoding="utf-8"))
    assert jpy["v"] == [2150, 2049] and history_problems(jpy) == []
    assert history_problems({**jpy, "target": "0.205"}) == ["JPY.target"]
    # 原本的 data 沒有被改掉（寫檔不影響呼叫端）
    assert "history" in data["currencies"][0]
    # 多人版：data.json 只有公開行情
    assert public_problems(written) == []


# ---------- 較前一營業日、近 1 年收盤價（新版面） ----------


def test_previous_close_is_the_last_business_day_before_the_quote_date():
    from datetime import date

    from fx_alert.build_site import previous_close

    closes = {
        date(2026, 11, 5): D("0.2115"),
        date(2026, 11, 6): D("0.2112"),
        date(2026, 11, 9): D("0.2119"),
    }
    # 週一（11/09）的牌告：和週五（11/06）比，不是和同一天的收盤比
    assert previous_close(closes, date(2026, 11, 9)) == (date(2026, 11, 6), D("0.2112"))
    # 週六看到的現價是週五的牌告（日期 11/06）：和週四比
    assert previous_close(closes, date(2026, 11, 6)) == (date(2026, 11, 5), D("0.2115"))
    assert previous_close(closes, date(2026, 11, 5)) is None
    assert previous_close({}, date(2026, 11, 9)) is None


@pytest.mark.parametrize(
    ("rate", "prev", "pct"),
    [
        ("0.2049", "0.2112", -2.98),
        ("0.2112", "0.2112", 0.0),
        ("33.2900", "33.1500", 0.42),
        ("0.0269", "0.0268", 0.37),
    ],
)
def test_day_change_pct(rate, prev, pct):
    from fx_alert.build_site import day_change_pct

    assert day_change_pct(D(rate), D(prev)) == pct


def test_recent_daily_keeps_one_year_up_to_today():
    from datetime import date

    from fx_alert.build_site import DAILY_DAYS, recent_daily

    today = date(2026, 12, 3)
    closes = {
        date(2025, 12, 2): D("0.2000"),  # 366 天前：超過 1 年
        date(2025, 12, 3): D("0.2001"),  # 剛好 1 年（含今天共 366 天）
        date(2026, 12, 2): D("0.2091"),
        date(2026, 12, 4): D("0.9999"),  # 未來：不會有，但也不能輸出
    }
    assert DAILY_DAYS == 366
    assert recent_daily(closes, today) == [["2025-12-03", "0.2001"], ["2026-12-02", "0.2091"]]


def test_compact_daily_round_trip_and_problems():
    from fx_alert.build_site import compact_daily, daily_problems

    daily = [["2026-11-05", "0.2115"], ["2026-11-06", "0.2112"], ["2026-11-09", "0.2119"]]
    obj = compact_daily("JPY", daily)
    assert obj == {"code": "JPY", "start": "2026-11-05", "dd": [0, 1, 3], "v": [2115, 2112, 2119]}
    assert daily_problems(obj) == []
    assert daily_problems({**obj, "target": "0.205"}) == ["JPY.target"]
    assert compact_daily("JPY", []) == {"code": "JPY", "start": None, "dd": [], "v": []}
    with pytest.raises(ValueError):
        compact_daily("JPY", [["2026-11-05", "0.21155"]])


def test_write_data_json_writes_daily_files(cfg, tmp_path):
    from fx_alert.build_site import daily_problems, write_data_json

    seed(cfg)
    data = build_data(cfg, cfg.data_dir, now=NOW, public=True)
    out = tmp_path / "site" / "data.json"
    (tmp_path / "site" / "daily").mkdir(parents=True)
    (tmp_path / "site" / "daily" / "OLD.json").write_text("{}", encoding="utf-8")
    write_data_json(data, out)
    written = json.loads(out.read_text(encoding="utf-8"))
    assert all("daily" not in c for c in written["currencies"])
    assert [c["daily_url"] for c in written["currencies"]] == ["daily/JPY.json", "daily/KRW.json"]
    assert sorted(p.name for p in (tmp_path / "site" / "daily").iterdir()) == [
        "JPY.json",
        "KRW.json",
    ]
    jpy = json.loads((tmp_path / "site" / "daily" / "JPY.json").read_text(encoding="utf-8"))
    assert jpy["start"] == "2025-11-17" and jpy["v"][0] == 2051 and daily_problems(jpy) == []
    assert written["currencies"][0]["day_change_pct"] == -2.98
    assert public_problems(written) == []


def test_public_data_has_public_flags_booleans_only(cfg):
    """V1：公開版 data.json 只放布林值的 public_flags；沒傳就是空的（訪客維持舊版）。"""
    seed(cfg)
    on = build_data(
        cfg,
        cfg.data_dir,
        now=NOW,
        repo="XYSMR/fx-alert",
        public=True,
        public_flags={"new_layout": True},
    )
    assert on["public_flags"] == {"new_layout": True}
    assert public_problems(on) == []
    none = build_data(cfg, cfg.data_dir, now=NOW, repo="XYSMR/fx-alert", public=True)
    assert none["public_flags"] == {}
    full = build_data(
        cfg, cfg.data_dir, now=NOW, repo="XYSMR/fx-alert", public_flags={"new_layout": True}
    )
    assert "public_flags" not in full, "單人版不輸出"
    assert public_problems({**on, "public_flags": {"new_layout": "yes"}}) == ["public_flags"]
