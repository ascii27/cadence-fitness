"""Read the day's meal plan from the Eva wallboard (ASC-89).

The board owns meal planning; Cadence owns what was eaten. Cadence pulls
`GET {board_url}/api/cadence/plan?day=&user_id=` with the board's read-only
CADENCE_TOKEN. The board maps each of its people to a Cadence user id, so the
user's own id is all Cadence sends. The board is never told what was eaten:
entries logged from the plan carry the planned `meal_id` here instead.

A board that is down or answers garbage never breaks the food log: the plan
comes back as `unavailable` with empty slots.
"""
from __future__ import annotations

import logging

import httpx
from pydantic import ValidationError

from ..config import Settings
from ..schemas_food import PLAN_SLOTS, PlannedMeal, PlanOut

log = logging.getLogger(__name__)

TIMEOUT_S = 8.0
# Tests swap in an httpx.MockTransport.
transport: httpx.AsyncBaseTransport | None = None


def _empty(day: str, status: str) -> PlanOut:
    return PlanOut(date=day, status=status)  # type: ignore[arg-type]


def _meals(raw) -> list[PlannedMeal]:
    out = []
    for item in raw if isinstance(raw, list) else []:
        try:
            out.append(PlannedMeal.model_validate(item))
        except ValidationError:
            log.warning("board plan: skipping a malformed meal")
    return out


def parse_plan(body: dict, user_id: str, day: str) -> PlanOut:
    """The user's part of the board's plan response. Someone the board doesn't
    plan for gets empty slots, the same as an unplanned day."""
    person = next(
        (p for p in body.get("people") or [] if isinstance(p, dict) and p.get("user_id") == user_id), None
    )
    if person is None:
        return _empty(day, "ok")
    slots = person.get("slots") or {}
    allowance = person.get("snack_allowance_kcal")
    return PlanOut(
        date=day,
        status="ok",
        slots={s: _meals(slots.get(s)) for s in PLAN_SLOTS},
        snack_allowance_kcal=allowance if isinstance(allowance, (int, float)) and allowance >= 0 else None,
    )


async def fetch_plan(settings: Settings, user_id: str, day: str) -> PlanOut:
    if not settings.board_cadence_token:
        return _empty(day, "off")
    url = settings.board_url.rstrip("/") + "/api/cadence/plan"
    try:
        async with httpx.AsyncClient(timeout=TIMEOUT_S, transport=transport) as client:
            r = await client.get(
                url,
                params={"day": day, "user_id": user_id},
                headers={"Authorization": f"Bearer {settings.board_cadence_token}"},
            )
        r.raise_for_status()
        body = r.json()
    except (httpx.HTTPError, ValueError) as exc:
        log.warning("board plan fetch failed: %s", exc)
        return _empty(day, "unavailable")
    if not isinstance(body, dict):
        return _empty(day, "unavailable")
    return parse_plan(body, user_id, day)
