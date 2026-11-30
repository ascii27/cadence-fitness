"""Test fixtures: isolated SQLite DB + authenticated client."""
from __future__ import annotations

import os
import tempfile

# Configure environment BEFORE importing the app (settings + engine read these).
_TMPDIR = tempfile.mkdtemp(prefix="cadence-test-")
os.environ["DATABASE_URL"] = f"sqlite:///{_TMPDIR}/test.db"
os.environ["DEV_AUTH_BYPASS"] = "true"
os.environ["ALLOWED_EMAILS"] = "test@example.com"
os.environ["OWNER_EMAIL"] = "test@example.com"
os.environ["APPLE_BUNDLE_ID"] = "com.ascii27.cadence"
os.environ["EVA_APP_KEY"] = "test-eva-key"
os.environ["HERMES_READ_KEY"] = "test-hermes-key"
os.environ["SESSION_SECRET"] = "test-secret"
os.environ["ENV"] = "dev"
os.environ["FOOD_PHOTO_DIR"] = f"{_TMPDIR}/meal_photos"
os.environ["ANTHROPIC_API_KEY"] = "test-anthropic-key"
os.environ["FOOD_ESTIMATE_DAILY_LIMIT"] = "3"

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from sqlalchemy import text  # noqa: E402

from app.db import Base, SessionLocal, create_all, engine, ensure_food_fts  # noqa: E402
from app.main import app  # noqa: E402
from app.services.seed import ensure_seed  # noqa: E402

EVA_KEY = "test-eva-key"


@pytest.fixture(autouse=True)
def fresh_db():
    """Reset schema + seed before each test for isolation."""
    Base.metadata.drop_all(engine)
    with engine.begin() as conn:
        conn.execute(text("DROP TABLE IF EXISTS foods_fts"))
    create_all()
    ensure_food_fts()
    db = SessionLocal()
    try:
        ensure_seed(db)
    finally:
        db.close()
    from app.services import apple
    from app.services.ratelimit import apple_limiter

    apple.clear_cache()
    apple_limiter.reset()
    yield


@pytest.fixture
def owner_id() -> str:
    from app.services.users import get_owner

    db = SessionLocal()
    try:
        return get_owner(db).user_id
    finally:
        db.close()


def make_user_client(fresh: bool = True) -> TestClient:
    """A client authenticated with a bearer token (no cookie). `fresh` → new user."""
    c = TestClient(app)
    r = c.post("/api/auth/dev-login", json={"fresh": fresh})
    assert r.status_code == 200, r.text
    token = r.json()["token"]
    c.cookies.clear()
    c.headers["Authorization"] = f"Bearer {token}"
    c.user = r.json()["user"]  # type: ignore[attr-defined]
    return c


@pytest.fixture
def user_client() -> TestClient:
    """A second, brand-new (non-coached, not onboarded) user."""
    return make_user_client(fresh=True)


@pytest.fixture
def client():
    return TestClient(app)


@pytest.fixture
def auth_client():
    c = TestClient(app)
    resp = c.post("/api/auth/dev-login")
    assert resp.status_code == 200
    return c


@pytest.fixture
def eva_headers():
    return {"Authorization": f"Bearer {EVA_KEY}"}
