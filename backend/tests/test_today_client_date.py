"""GET /api/sessions/today honors a client-supplied local date.

The server clock (UTC on the VM) and the user's browser can disagree on the
calendar date near midnight. The frontend knows the user's real local day, so
it may pass ?date=YYYY-MM-DD; the server must derive that day and treat it as
"today" rather than falling back to its own timezone's date.

The dates below are fixed and are NOT the server's real "today", so a passing
assertion proves the ?date param was honored (not coincidence).
"""
from __future__ import annotations


def test_today_uses_client_date_for_derivation(auth_client):
    # 2020-01-08 is a Wednesday → run "Mid-week Run" in the seed routine.
    body = auth_client.get("/api/sessions/today?date=2020-01-08").json()
    assert body["session_date"] == "2020-01-08"
    assert body["session"]["session_type"] == "run"
    assert body["session"]["is_rest"] is False


def test_today_client_date_is_relativity_today(auth_client):
    # The date the client calls "today" must come back as relativity "today",
    # even though the server's own clock is on a different (real) date.
    body = auth_client.get("/api/sessions/today?date=2020-01-08").json()
    assert body["relativity"] == "today"


def test_today_client_rest_day_is_not_workout(auth_client):
    # 2020-01-07 is a Tuesday → rest. Guards the reported symptom in reverse:
    # a client-supplied rest day must still read as rest.
    body = auth_client.get("/api/sessions/today?date=2020-01-07").json()
    assert body["session"]["is_rest"] is True


def test_today_without_date_still_works(auth_client):
    # Backward compatible: no ?date → server derives its own current day.
    body = auth_client.get("/api/sessions/today").json()
    assert body["relativity"] == "today"
    assert "session" in body


def test_today_rejects_invalid_client_date(auth_client):
    assert auth_client.get("/api/sessions/today?date=not-a-date").status_code == 400
