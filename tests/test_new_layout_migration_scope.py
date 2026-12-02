"""new_layout 的 migration 只能新增一筆預設關閉的 flag（12/15 A10 Demo 前合併的條件）。"""

import re
from pathlib import Path

MIGRATION = (
    Path(__file__).resolve().parents[1]
    / "supabase"
    / "migrations"
    / "20261203024012_new_layout_flag.sql"
)


def statements() -> list[str]:
    sql = re.sub(r"--[^\n]*", "", MIGRATION.read_text("utf-8"))
    return [" ".join(s.split()) for s in sql.split(";") if s.strip()]


def test_only_inserts_the_new_layout_flag_turned_off():
    """唯一的一句：新增 new_layout，enabled = false、rollout = 0（連 admin、beta 都看不到）"""
    assert statements() == [
        "insert into public.feature_flags (flag, enabled, rollout) values ('new_layout', false, 0)"
    ]


def test_staging_script_opens_new_layout_to_admin_and_beta_only():
    sql = (MIGRATION.parents[1] / "staging" / "feature_flags.sql").read_text("utf-8")
    assert "where flag in ('quick_target', 'web_push', 'new_layout');" in sql
