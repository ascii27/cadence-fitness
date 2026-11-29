"""Delay feature: service-level behavior (create, resolve, revert, eligibility)."""
from __future__ import annotations

from datetime import date

import pytest

from app.db import SessionLocal
from app.services import delays
from app.services.derive import get_current_routine
from app.services.users import get_owner

# Seed routine: Thursday = run ("Easy Run"), Friday = strength ("Lower Body & Core").
THU = date(2026, 7, 2)
FRI = date(2026, 7, 3)
SAT = date(2026, 7, 4)
TUE = date(2026, 7, 7)  # rest day in the seed routine


def _db():
    return SessionLocal()


def _uid(db):
    return get_owner(db).user_id


def test_create_delay_empties_source_and_moves_session_to_target(fresh_db):
    db = _db()
    routine = get_current_routine(db, _uid(db))

    delay = delays.create_delay(db, _uid(db), THU, routine, readiness=None)
    db.commit()

    assert delay.from_date == "2026-07-02"
    assert delay.to_date == "2026-07-03"

    src_session, src_info = delays.resolve_day(db, _uid(db), THU, routine, None)
    assert src_session.is_rest is True
    assert src_info is not None and src_info.direction == "away"

    tgt_session, tgt_info = delays.resolve_day(db, _uid(db), FRI, routine, None)
    assert tgt_session.session_type == "run"
    assert tgt_session.label == "Easy Run"
    assert tgt_info is not None and tgt_info.direction == "incoming"

    db.close()


def test_create_delay_snapshots_moved_and_negated_sessions(fresh_db):
    db = _db()
    routine = get_current_routine(db, _uid(db))
    delay = delays.create_delay(db, _uid(db), THU, routine, readiness=None)
    db.commit()

    assert delay.session_type == "run"
    assert delay.label == "Easy Run"
    assert delay.negated_type == "strength"
    assert delay.negated_label == "Lower Body & Core"
    db.close()


def test_can_delay_eligible_future_workout(fresh_db):
    db = _db()
    routine = get_current_routine(db, _uid(db))
    assert delays.can_delay(db, _uid(db), THU, today=THU, has_log=False, routine=routine) is True
    db.close()


def test_can_delay_rejects_rest_past_and_logged(fresh_db):
    db = _db()
    routine = get_current_routine(db, _uid(db))
    # Rest day is not delayable.
    assert delays.can_delay(db, _uid(db), TUE, today=TUE, has_log=False, routine=routine) is False
    # Past day is not delayable.
    assert delays.can_delay(db, _uid(db), THU, today=FRI, has_log=False, routine=routine) is False
    # Already-logged day is not delayable.
    assert delays.can_delay(db, _uid(db), THU, today=THU, has_log=True, routine=routine) is False
    db.close()


def test_can_delay_rejects_days_involved_in_active_delay_no_chaining(fresh_db):
    db = _db()
    routine = get_current_routine(db, _uid(db))
    delays.create_delay(db, _uid(db), THU, routine, readiness=None)
    db.commit()

    # Source (now rest) and target (incoming) can't be delayed again.
    assert delays.can_delay(db, _uid(db), THU, today=THU, has_log=False, routine=routine) is False
    assert delays.can_delay(db, _uid(db), FRI, today=THU, has_log=False, routine=routine) is False
    # Delaying a day *into* an occupied day (WED -> THU) is blocked.
    wed = date(2026, 7, 1)
    assert delays.can_delay(db, _uid(db), wed, today=wed, has_log=False, routine=routine) is False
    db.close()


def test_revert_restores_both_days_and_frees_allowance(fresh_db):
    db = _db()
    routine = get_current_routine(db, _uid(db))
    delay = delays.create_delay(db, _uid(db), THU, routine, readiness=None)
    db.commit()

    delays.revert_delay(db, _uid(db), delay.delay_id)
    db.commit()

    src, src_info = delays.resolve_day(db, _uid(db), THU, routine, None)
    assert src.session_type == "run" and src_info is None
    tgt, tgt_info = delays.resolve_day(db, _uid(db), FRI, routine, None)
    assert tgt.session_type == "strength" and tgt_info is None
    assert delays.can_delay(db, _uid(db), THU, today=THU, has_log=False, routine=routine) is True
    db.close()


def test_revert_unknown_raises(fresh_db):
    db = _db()
    with pytest.raises(delays.DelayNotFound):
        delays.revert_delay(db, _uid(db), "nope")
    db.close()


def test_create_rejects_ineligible(fresh_db):
    db = _db()
    routine = get_current_routine(db, _uid(db))
    with pytest.raises(delays.DelayNotAllowed):
        delays.create_delay(db, _uid(db), TUE, routine, readiness=None, today=TUE, has_log=False)
    db.close()


def test_streak_helper_sets(fresh_db):
    db = _db()
    routine = get_current_routine(db, _uid(db))
    delays.create_delay(db, _uid(db), THU, routine, readiness=None)
    db.commit()
    assert delays.excused_dates(db, _uid(db)) == {"2026-07-02"}
    assert delays.extra_planned_dates(db, _uid(db)) == {"2026-07-03"}
    db.close()
