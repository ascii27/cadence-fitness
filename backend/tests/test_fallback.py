"""Office-day fallback: derivation priority (joint_pain > office fallback > planned)."""
from __future__ import annotations

from app.db import SessionLocal
from app.services.derive import derive_session, get_current_routine
from app.services.users import get_owner


def _routine():
    db = SessionLocal()
    try:
        return get_current_routine(db, get_owner(db).user_id)
    finally:
        db.close()


def test_office_day_uses_the_days_fallback(fresh_db):
    # Monday (strength) has a tailored fallback_session in the seed.
    s = derive_session(_routine(), "monday", day_context="office_day")
    assert s.swapped is True
    assert s.swap_reason == "office_day"
    assert s.label == "Desk Reset"
    assert s.session_type == "mobility"


def test_office_day_without_fallback_falls_back_to_mobility(fresh_db):
    # Thursday (run) has no fallback_session -> universal mobility block.
    s = derive_session(_routine(), "thursday", day_context="office_day")
    assert s.swapped is True
    assert s.swap_reason == "office_day"
    assert s.label == "Mobility & Stretch"  # MOBILITY_SWAP


def test_joint_pain_beats_office_day(fresh_db):
    s = derive_session(_routine(), "monday", readiness="joint_pain", day_context="office_day")
    assert s.swap_reason == "joint_pain"
    assert s.label == "Mobility & Stretch"


def test_office_day_on_rest_stays_rest(fresh_db):
    s = derive_session(_routine(), "tuesday", day_context="office_day")
    assert s.is_rest is True
    assert s.swapped is False


def test_normal_context_is_the_planned_session(fresh_db):
    s = derive_session(_routine(), "monday", day_context="normal")
    assert s.session_type == "strength"
    assert s.swapped is False
