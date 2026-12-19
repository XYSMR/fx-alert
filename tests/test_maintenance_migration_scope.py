"""兆豐維護欄位的 migration 只能「新增一個欄位」，不能動到既有資料或其他物件。"""

import re
from pathlib import Path

MIGRATION = (
    Path(__file__).resolve().parents[1]
    / "supabase"
    / "migrations"
    / "20261219165216_check_status_maintenance.sql"
)

ALLOWED = [
    r"alter table public\.check_status add column if not exists maintenance_since timestamptz$",
    r"comment on column public\.check_status\.maintenance_since is '[^']+'$",
]


def statements() -> list[str]:
    text = re.sub(r"--[^\n]*", "", MIGRATION.read_text(encoding="utf-8"))
    return [" ".join(s.split()) for s in text.split(";") if s.strip()]


def test_only_adds_the_maintenance_column():
    found = statements()
    assert len(found) == 2
    for stmt in found:
        assert any(re.match(p, stmt) for p in ALLOWED), stmt


def test_no_destructive_keywords():
    lowered = " ".join(statements()).lower()
    for word in ("drop ", "delete ", "update ", "truncate ", "grant ", "revoke ", "policy"):
        assert word not in lowered, word
