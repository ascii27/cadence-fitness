"""Database engine, session factory, and schema creation."""
from __future__ import annotations

from collections.abc import Iterator

from sqlalchemy import create_engine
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


def create_all() -> None:
    # Import models so they are registered on Base.metadata before create_all.
    from . import models  # noqa: F401

    Base.metadata.create_all(bind=engine)


# Columns added after the initial deploy. `create_all` creates missing tables
# but never alters existing ones, so an already-deployed SQLite DB needs these
# added by hand. Idempotent and safe to run on every startup.
_ADDED_COLUMNS = {
    "session_logs": {
        "day_context": "VARCHAR DEFAULT 'normal'",
        "variant": "VARCHAR",
    },
}


def ensure_columns(eng=None) -> None:
    from sqlalchemy import text

    eng = eng or engine
    if eng.dialect.name != "sqlite":  # only SQLite has no migration framework here
        return
    with eng.begin() as conn:
        for table, cols in _ADDED_COLUMNS.items():
            existing = {row[1] for row in conn.execute(text(f"PRAGMA table_info({table})"))}
            for name, ddl in cols.items():
                if name not in existing:
                    conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {name} {ddl}"))


def get_db() -> Iterator[Session]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
