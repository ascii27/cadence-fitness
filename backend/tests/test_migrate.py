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


def test_session_logs_updated_at_backfilled_from_logged_at(tmp_path):
    """ASC-63: logs from before `updated_at` take their `logged_at`, so hermes's first pull sees them."""
    from app.db import backfill_updated_at

    eng = create_engine(f"sqlite:///{tmp_path}/b.db")
    with eng.begin() as c:
        c.execute(text("CREATE TABLE session_logs (log_id VARCHAR PRIMARY KEY, logged_at DATETIME)"))
        c.execute(text("INSERT INTO session_logs VALUES ('l1', '2026-07-01 10:00:00.000000')"))
    ensure_columns(eng)
    backfill_updated_at(eng)
    backfill_updated_at(eng)  # idempotent
    with eng.begin() as c:
        assert c.execute(text("SELECT updated_at FROM session_logs")).scalar() == "2026-07-01 10:00:00.000000"


# ---- Single-user (Phase 1) → multi-user ----
import json  # noqa: E402
from pathlib import Path  # noqa: E402

from sqlalchemy.orm import sessionmaker  # noqa: E402

from app.db import migrate  # noqa: E402
from app.models import Goals, HealthEntry, OutboxEvent, Routine, SessionDelay, SessionLog, User  # noqa: E402
from app.services import users as users_svc  # noqa: E402

PHASE1_SQL = (Path(__file__).parent / "fixtures" / "phase1_schema.sql").read_text()
NOW = "2026-07-01 10:00:00"


def _phase1_db(tmp_path):
    eng = create_engine(f"sqlite:///{tmp_path}/prod-copy.db")
    raw = eng.raw_connection()
    try:
        raw.executescript(PHASE1_SQL)
        cur = raw.cursor()
        cur.execute(
            "INSERT INTO routines VALUES ('r1', 1, ?, 'seed', 'seed', ?, 0, NULL, 1)",
            (NOW, json.dumps([{"day_of_week": "monday", "session_type": "rest"}])),
        )
        cur.execute(
            "INSERT INTO routines VALUES ('r2', 2, ?, 'eva', 'tuned', ?, 1, ?, 1)",
            (NOW, json.dumps([{"day_of_week": "thursday", "session_type": "run", "label": "Easy Run"}]), NOW),
        )
        cur.execute(
            "INSERT INTO goals VALUES (1, ?, ?, ?, 'eva')",
            (json.dumps(["marathon_build"]), json.dumps({"strength_cap_minutes": 15}), NOW),
        )
        cur.execute(
            "INSERT INTO session_logs VALUES ('l1', ?, '2026-07-02', 'thursday', 'run', 'Easy Run', "
            "'completed', NULL, 'great', 'normal', 'primary', 35, NULL, 4, 'old run', 'manual', '{}', 2)",
            (NOW,),
        )
        cur.execute(
            "INSERT INTO session_delays VALUES ('d1', '2026-07-09', '2026-07-10', 'run', 'Easy Run', "
            "'strength', 'Lower', ?, NULL, 2)",
            (NOW,),
        )
        cur.execute(
            "INSERT INTO health_entries VALUES ('h1', '2026-07-02', 81.0, 120, 80, 60, 420, 4, NULL, 'manual', ?, ?)",
            (NOW, NOW),
        )
        cur.execute(
            "INSERT INTO outbox_events VALUES ('o1', 'workout_logged', '{}', 'sent', ?, ?, 1, NULL, NULL)",
            (NOW, NOW),
        )
        raw.commit()
    finally:
        raw.close()
    return eng


def _run_migration(eng):
    migrate(eng)
    db = sessionmaker(bind=eng, expire_on_commit=False)()
    try:
        return users_svc.ensure_owner(db).user_id
    finally:
        db.close()


def test_phase1_db_migrates_to_owner(tmp_path):
    eng = _phase1_db(tmp_path)
    owner_id = _run_migration(eng)
    owner_id_again = _run_migration(eng)  # idempotent: same owner, nothing duplicated
    assert owner_id == owner_id_again

    db = sessionmaker(bind=eng)()
    try:
        users = db.query(User).all()
        assert len(users) == 1
        owner = users[0]
        assert owner.is_owner and owner.eva_coached and owner.onboarded_at is not None
        assert owner.email == "test@example.com"
        for model in (Routine, SessionLog, SessionDelay, HealthEntry, OutboxEvent):
            rows = db.query(model).all()
            assert rows and all(r.user_id == owner_id for r in rows), model.__name__
        # History preserved: Eva's v2 stays current, no extra seed routine added.
        routines = db.query(Routine).order_by(Routine.version).all()
        assert [(r.version, r.is_current) for r in routines] == [(1, False), (2, True)]
        goals = db.query(Goals).all()
        assert len(goals) == 1 and goals[0].user_id == owner_id
        assert goals[0].goals == ["marathon_build"]
        log = db.get(SessionLog, "l1")
        assert log.notes == "old run" and log.healthkit_workout_id is None
        assert log.updated_at is not None  # ASC-63 backfill (then bumped by the owner move)
    finally:
        db.close()


def test_migrated_health_entries_unique_per_user(tmp_path):
    eng = _phase1_db(tmp_path)
    owner_id = _run_migration(eng)
    db = sessionmaker(bind=eng)()
    try:
        other = User(email="b@example.com")
        db.add(other)
        db.flush()
        # Same date as the owner's entry is fine for a different user...
        db.add(HealthEntry(user_id=other.user_id, entry_date="2026-07-02", weight_kg=60))
        db.commit()
        # ...but a second row for the same user and date is not.
        db.add(HealthEntry(user_id=owner_id, entry_date="2026-07-02", weight_kg=70))
        import pytest
        from sqlalchemy.exc import IntegrityError

        with pytest.raises(IntegrityError):
            db.commit()
    finally:
        db.close()


def test_migrated_schema_matches_fresh_schema(tmp_path):
    migrated = _phase1_db(tmp_path)
    _run_migration(migrated)
    fresh = create_engine(f"sqlite:///{tmp_path}/fresh.db")
    migrate(fresh)

    def shape(eng):
        out = {}
        with eng.begin() as c:
            tables = [r[0] for r in c.execute(text("SELECT name FROM sqlite_master WHERE type='table'"))]
            for t in tables:
                cols = {r[1] for r in c.execute(text(f"PRAGMA table_info({t})"))}
                uniques = set()
                for idx in c.execute(text(f"PRAGMA index_list({t})")).all():
                    if idx[2]:
                        cols_i = tuple(r[2] for r in c.execute(text(f"PRAGMA index_info('{idx[1]}')")))
                        uniques.add(cols_i)
                out[t] = (cols, uniques)
        return out

    assert shape(migrated) == shape(fresh)
