"""Startup column migration: add columns introduced after initial deploy."""
from __future__ import annotations

from sqlalchemy import create_engine, text

from app.db import ensure_columns


def test_ensure_columns_adds_missing_and_is_idempotent(tmp_path):
    eng = create_engine(f"sqlite:///{tmp_path}/m.db")
    with eng.begin() as c:
        c.execute(text("CREATE TABLE session_logs (log_id VARCHAR PRIMARY KEY, status VARCHAR)"))

    ensure_columns(eng)
    ensure_columns(eng)  # idempotent — second run is a no-op

    with eng.begin() as c:
        cols = {row[1] for row in c.execute(text("PRAGMA table_info(session_logs)"))}
    assert "day_context" in cols
    assert "variant" in cols
