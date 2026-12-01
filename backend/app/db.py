"""Database engine, session factory, schema creation and startup migration."""
from __future__ import annotations

from collections.abc import Iterator

from sqlalchemy import create_engine, text
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from .config import get_settings


class Base(DeclarativeBase):
    pass


def _make_engine(database_url: str):
    connect_args = {}
    if database_url.startswith("sqlite"):
        connect_args = {"check_same_thread": False}
    return create_engine(database_url, connect_args=connect_args, future=True)


engine = _make_engine(get_settings().database_url)
SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False, class_=Session)


def create_all(eng=None) -> None:
    # Import models so they are registered on Base.metadata before create_all.
    from . import models  # noqa: F401

    Base.metadata.create_all(bind=eng or engine)


# Columns added after the initial deploy. `create_all` creates missing tables
# but never alters existing ones, so an already-deployed SQLite DB needs these
# added by hand. Idempotent and safe to run on every startup.
_USER_FK = "VARCHAR REFERENCES users(user_id)"
_ADDED_COLUMNS = {
    "session_logs": {
        "day_context": "VARCHAR DEFAULT 'normal'",
        "variant": "VARCHAR",
        "user_id": _USER_FK,
        "healthkit_workout_id": "VARCHAR",
    },
    "routines": {"user_id": _USER_FK},
    "session_delays": {"user_id": _USER_FK},
    "health_entries": {"user_id": _USER_FK, "field_sources": "JSON"},
    "outbox_events": {"user_id": _USER_FK},
    "food_entries": {"edited_at": "DATETIME", "planned_meal_id": "VARCHAR"},
    "nutrition_goals": {"protein_pct": "INTEGER", "fat_pct": "INTEGER", "carbs_pct": "INTEGER"},
    "goals": {"user_id": _USER_FK},
    "users": {
        "step_goal": "INTEGER DEFAULT 10000",
        "units_food": "VARCHAR DEFAULT 'metric'",
        "workout_calories_adjust_target": "BOOLEAN DEFAULT 0",
        "height_cm": "FLOAT",
        "birth_date": "VARCHAR",
        "sex": "VARCHAR",
        "goal_weight_kg": "FLOAT",
    },
}

# Indexes that create_all makes for fresh tables but an existing table lacks.
# Names match SQLAlchemy's so fresh and migrated DBs end up identical.
_ADDED_INDEXES = [
    "CREATE INDEX IF NOT EXISTS ix_session_logs_user_id ON session_logs (user_id)",
    "CREATE INDEX IF NOT EXISTS ix_routines_user_id ON routines (user_id)",
    "CREATE INDEX IF NOT EXISTS ix_session_delays_user_id ON session_delays (user_id)",
    "CREATE INDEX IF NOT EXISTS ix_health_entries_user_id ON health_entries (user_id)",
    "CREATE INDEX IF NOT EXISTS ix_outbox_events_user_id ON outbox_events (user_id)",
    "CREATE UNIQUE INDEX IF NOT EXISTS ix_goals_user_id ON goals (user_id)",
    "CREATE UNIQUE INDEX IF NOT EXISTS uq_health_entries_user_date ON health_entries (user_id, entry_date)",
    "CREATE INDEX IF NOT EXISTS ix_food_entries_user_external ON food_entries (user_id, external_id)",
]


def _table_exists(conn, table: str) -> bool:
    row = conn.execute(
        text("SELECT 1 FROM sqlite_master WHERE type='table' AND name=:t"), {"t": table}
    ).first()
    return row is not None


def ensure_columns(eng=None) -> None:
    eng = eng or engine
    if eng.dialect.name != "sqlite":  # only SQLite has no migration framework here
        return
    with eng.begin() as conn:
        for table, cols in _ADDED_COLUMNS.items():
            if not _table_exists(conn, table):
                continue
            existing = {row[1] for row in conn.execute(text(f"PRAGMA table_info({table})"))}
            for name, ddl in cols.items():
                if name not in existing:
                    conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {name} {ddl}"))


def ensure_indexes(eng=None) -> None:
    """Swap single-user uniqueness for per-user uniqueness. Idempotent.

    The single-user schema made `health_entries.entry_date` globally unique
    (index `ix_health_entries_entry_date`); per-user it is unique per
    (user_id, entry_date), so the old unique index is replaced by a plain one.
    """
    eng = eng or engine
    if eng.dialect.name != "sqlite":
        return
    with eng.begin() as conn:
        if not _table_exists(conn, "health_entries"):
            return
        for row in conn.execute(text("PRAGMA index_list(health_entries)")).all():
            name, unique = row[1], row[2]
            if name == "ix_health_entries_entry_date" and unique:
                conn.execute(text("DROP INDEX ix_health_entries_entry_date"))
        conn.execute(
            text("CREATE INDEX IF NOT EXISTS ix_health_entries_entry_date ON health_entries (entry_date)")
        )
        for ddl in _ADDED_INDEXES:
            conn.execute(text(ddl))


# Delivery-state columns from when Cadence pushed events to Jester (removed in ASC-78).
_OUTBOX_DROPPED = {"status", "sent_at", "attempts", "next_attempt_at", "last_error"}


def ensure_outbox_schema(eng=None) -> None:
    """Bring `outbox_events` to the model's shape. Idempotent.

    Two legacy shapes are rebuilt: no autoincrement `seq` (the Eva feed cursor,
    ASC-74) and the Jester delivery columns (ASC-78). SQLite can't add an
    autoincrement column with ALTER, so the table is rebuilt from the model:
    rename, create, copy, drop. Existing `seq` values are kept so hermes' saved
    cursor stays valid; without them, rows are numbered in creation order.
    Must run after `ensure_columns` (the copy needs `user_id`).
    """
    eng = eng or engine
    if eng.dialect.name != "sqlite":
        return
    from .models import OutboxEvent

    with eng.begin() as conn:
        if not _table_exists(conn, "outbox_events"):
            return
        cols = {row[1] for row in conn.execute(text("PRAGMA table_info(outbox_events)"))}
        if "seq" in cols and not (cols & _OUTBOX_DROPPED):
            return
        high_water = None
        if "seq" in cols and _table_exists(conn, "sqlite_sequence"):
            high_water = conn.execute(
                text("SELECT seq FROM sqlite_sequence WHERE name = 'outbox_events'")
            ).scalar()
        conn.execute(text("ALTER TABLE outbox_events RENAME TO outbox_events_old"))
        # Indexes follow the renamed table; drop them so the new table can reuse the names.
        for row in conn.execute(text("PRAGMA index_list(outbox_events_old)")).all():
            if not row[1].startswith("sqlite_autoindex"):
                conn.execute(text(f'DROP INDEX "{row[1]}"'))
        OutboxEvent.__table__.create(conn)
        keep = ", ".join(c.name for c in OutboxEvent.__table__.columns if c.name in cols)
        order = "seq" if "seq" in cols else "created_at, rowid"
        conn.execute(text(
            f"INSERT INTO outbox_events ({keep}) SELECT {keep} FROM outbox_events_old ORDER BY {order}"
        ))
        conn.execute(text("DROP TABLE outbox_events_old"))
        # Keep the AUTOINCREMENT high-water mark: rows deleted from the top (e.g. a
        # removed user) must not have their seq handed out again.
        if high_water is not None:
            conn.execute(
                text("UPDATE sqlite_sequence SET seq = MAX(seq, :hw) WHERE name = 'outbox_events'"),
                {"hw": high_water},
            )
            conn.execute(
                text(
                    "INSERT INTO sqlite_sequence (name, seq) SELECT 'outbox_events', :hw "
                    "WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'outbox_events')"
                ),
                {"hw": high_water},
            )


# Full-text index over catalog foods (rowid = foods.id). External-content, so the
# import script rebuilds it after loading: INSERT INTO foods_fts(foods_fts) VALUES('rebuild').
FOODS_FTS_DDL = (
    "CREATE VIRTUAL TABLE IF NOT EXISTS foods_fts USING fts5("
    "name, brand, content='foods', content_rowid='id', tokenize='unicode61 remove_diacritics 2')"
)


def ensure_food_fts(eng=None) -> None:
    eng = eng or engine
    if eng.dialect.name != "sqlite":
        return
    with eng.begin() as conn:
        conn.execute(text(FOODS_FTS_DDL))


def split_from_grams(protein_g, fat_g, carbs_g) -> tuple[int, int, int] | None:
    """Gram goals as a whole-percent PFC split of their energy (4/9/4 kcal per
    gram), rounded so the three add up to exactly 100. None if any is missing."""
    if protein_g is None or fat_g is None or carbs_g is None:
        return None
    kcal = [float(protein_g) * 4, float(fat_g) * 9, float(carbs_g) * 4]
    total = sum(kcal)
    if total <= 0:
        return None
    exact = [k * 100 / total for k in kcal]
    pct = [int(x) for x in exact]
    # Largest remainder: hand the missing points to the biggest fractions.
    for i in sorted(range(3), key=lambda i: exact[i] - pct[i], reverse=True)[: 100 - sum(pct)]:
        pct[i] += 1
    return pct[0], pct[1], pct[2]


_GRAM_GOAL_COLUMNS = ("protein_g", "fat_g", "carbs_g")


def ensure_goal_split(eng=None) -> None:
    """Replace gram nutrition goals with a PFC percent split (ASC-89). Idempotent.

    Rows with all three gram goals get the split of their energy; rows missing
    any lose the macro goal (calories stay). Then the gram columns are dropped.
    Must run after `ensure_columns` (the percent columns must exist).
    """
    eng = eng or engine
    if eng.dialect.name != "sqlite":
        return
    with eng.begin() as conn:
        if not _table_exists(conn, "nutrition_goals"):
            return
        cols = {row[1] for row in conn.execute(text("PRAGMA table_info(nutrition_goals)"))}
        if not cols & set(_GRAM_GOAL_COLUMNS):
            return
        if set(_GRAM_GOAL_COLUMNS) <= cols:
            rows = conn.execute(text(
                "SELECT id, protein_g, fat_g, carbs_g FROM nutrition_goals WHERE protein_pct IS NULL"
            )).all()
            for row in rows:
                split = split_from_grams(row[1], row[2], row[3])
                if split is not None:
                    conn.execute(
                        text("UPDATE nutrition_goals SET protein_pct = :p, fat_pct = :f, carbs_pct = :c WHERE id = :id"),
                        {"p": split[0], "f": split[1], "c": split[2], "id": row[0]},
                    )
        for name in _GRAM_GOAL_COLUMNS:
            if name in cols:
                try:
                    conn.execute(text(f"ALTER TABLE nutrition_goals DROP COLUMN {name}"))
                except OperationalError:
                    pass  # SQLite < 3.35: the unmapped, nullable column just stays


def migrate(eng=None) -> None:
    """Bring any DB (fresh or single-user Phase 1) to the current schema.

    Data ownership (assigning ownerless rows to the owner user) is done by
    `services.users.ensure_owner`, which needs the ORM.
    """
    eng = eng or engine
    create_all(eng)
    ensure_columns(eng)
    ensure_goal_split(eng)
    ensure_outbox_schema(eng)
    ensure_indexes(eng)
    ensure_food_fts(eng)


def get_db() -> Iterator[Session]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
