"""Food log: dates, totals, goals, workout adjustment, search and recent foods (ASC-62)."""
from __future__ import annotations

import re
from collections import Counter
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from ..models import NUTRIENTS, CustomFood, Food, FoodEntry, NutritionGoal, SessionLog, User
from ..schemas_food import MEALS, DayOut, FoodEntryOut, FoodItemOut, NutritionGoalOut, Totals
from .users import today_for


# ---- Dates ----
def _zone(user: User) -> ZoneInfo | None:
    if user.timezone:
        try:
            return ZoneInfo(user.timezone)
        except (ZoneInfoNotFoundError, ValueError):
            return None
    return None


def local_date_for(user: User, logged_at: datetime | None) -> str:
    """The calendar date of `logged_at` (UTC if naive) in the user's timezone."""
    if logged_at is None:
        return today_for(user).isoformat()
    aware = logged_at if logged_at.tzinfo else logged_at.replace(tzinfo=timezone.utc)
    zone = _zone(user)
    return (aware.astimezone(zone) if zone else aware.astimezone()).date().isoformat()


def to_naive_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt
    return dt.astimezone(timezone.utc).replace(tzinfo=None)


def parse_date(value: str | None, user: User) -> str:
    if not value:
        return today_for(user).isoformat()
    return date.fromisoformat(value).isoformat()


# ---- Totals ----
def totals(rows) -> Totals:
    t = {k: 0.0 for k in NUTRIENTS}
    for r in rows:
        for k in NUTRIENTS:
            v = getattr(r, k, None)
            if v:
                t[k] += float(v)
    return Totals(**{k: round(v, 1) for k, v in t.items()})


def entries_for_day(db: Session, user_id: str, day: str) -> list[FoodEntry]:
    return list(
        db.execute(
            select(FoodEntry)
            .where(FoodEntry.user_id == user_id, FoodEntry.local_date == day, FoodEntry.deleted_at.is_(None))
            .order_by(FoodEntry.logged_at, FoodEntry.created_at)
        ).scalars()
    )


# ---- Goals ----
def goal_for(db: Session, user_id: str, day: str) -> NutritionGoal | None:
    """The latest goal row effective on or before `day`."""
    return db.execute(
        select(NutritionGoal)
        .where(NutritionGoal.user_id == user_id, NutritionGoal.effective_from <= day)
        .order_by(NutritionGoal.effective_from.desc())
        .limit(1)
    ).scalars().first()


def workout_kcal(db: Session, user_id: str, day: str) -> int:
    """Active energy from the day's logged sessions (health_metrics.active_energy_kcal)."""
    logs = db.execute(
        select(SessionLog.health_metrics).where(SessionLog.user_id == user_id, SessionLog.session_date == day)
    ).scalars()
    total = 0.0
    for hm in logs:
        v = (hm or {}).get("active_energy_kcal")
        if isinstance(v, (int, float)) and v > 0:
            total += v
    return int(round(total))


def day_view(db: Session, user: User, day: str) -> DayOut:
    entries = entries_for_day(db, user.user_id, day)
    goal = goal_for(db, user.user_id, day)
    burned = workout_kcal(db, user.user_id, day)
    adjust = burned if user.workout_calories_adjust_target else 0
    day_totals = totals(entries)
    target = remaining = None
    if goal is not None and goal.calories is not None:
        target = goal.calories + adjust
        remaining = int(round(target - day_totals.calories))
    return DayOut(
        date=day,
        entries=[FoodEntryOut.model_validate(e) for e in entries],
        meals={m: totals([e for e in entries if e.meal == m]) for m in MEALS},
        totals=day_totals,
        goal=NutritionGoalOut.model_validate(goal) if goal else None,
        workout_kcal=burned,
        workout_adjustment_kcal=adjust,
        target_calories=target,
        remaining_calories=remaining,
    )


# ---- Food items (search results, recents) ----
def _nutrients(row) -> dict:
    return {k: getattr(row, k) for k in NUTRIENTS}


def catalog_item(f: Food) -> FoodItemOut:
    return FoodItemOut(
        kind="catalog", ref=f"catalog:{f.id}", name=f.name, brand=f.brand, unit_type=f.unit_type,
        basis_quantity=f.basis_quantity, serving_quantity=f.serving_quantity,
        serving_description=f.serving_description, source=f.source, **_nutrients(f),
    )


def custom_item(f: CustomFood) -> FoodItemOut:
    return FoodItemOut(
        kind="custom", ref=f"custom:{f.id}", name=f.name, brand=f.brand, unit_type=f.unit_type,
        basis_quantity=f.basis_quantity, serving_quantity=f.serving_quantity,
        serving_description=f.serving_description, source=f.source, **_nutrients(f),
    )


def entry_item(e: FoodEntry, times: int | None = None) -> FoodItemOut:
    """A past entry as a loggable food: its own quantity is the basis."""
    qty = e.quantity if e.quantity else 1.0
    return FoodItemOut(
        kind="recent", ref=e.food_ref or f"entry:{e.id}", name=e.name, unit_type=e.unit_type if e.quantity else "count",
        basis_quantity=qty, serving_quantity=qty, serving_description=e.serving_description,
        source=e.source, times_logged=times, **_nutrients(e),
    )


def _history_key(e: FoodEntry) -> tuple:
    return (e.name.strip().lower(), e.food_ref or "", (e.serving_description or "").lower(), e.quantity)


def _history(db: Session, user_id: str, days: int) -> list[FoodEntry]:
    since = utc_days_ago(days)
    return list(
        db.execute(
            select(FoodEntry)
            .where(FoodEntry.user_id == user_id, FoodEntry.deleted_at.is_(None), FoodEntry.logged_at >= since)
            .order_by(FoodEntry.logged_at.desc())
        ).scalars()
    )


def utc_days_ago(days: int) -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(days=days)


def recent_and_frequent(db: Session, user_id: str, limit: int = 20) -> tuple[list[FoodItemOut], list[FoodItemOut]]:
    rows = _history(db, user_id, 90)
    counts = Counter(_history_key(e) for e in rows)
    latest: dict[tuple, FoodEntry] = {}
    for e in rows:  # newest first, so the first seen is the latest
        latest.setdefault(_history_key(e), e)
    recent = [entry_item(e, counts[k]) for k, e in list(latest.items())[:limit]]
    frequent_keys = [k for k, n in counts.most_common() if n >= 2][:limit]
    frequent = [entry_item(latest[k], counts[k]) for k in frequent_keys]
    return recent, frequent


_CJK = re.compile(r"[぀-ヿ㐀-鿿ｦ-ﾟ]")
_TOKEN = re.compile(r"[\w]+", re.UNICODE)


def _fts_query(q: str) -> str | None:
    tokens = _TOKEN.findall(q.lower())
    if not tokens:
        return None
    return " ".join(f'"{t}"*' for t in tokens[:8])


def _like(q: str) -> str:
    return "%" + q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"


def search_catalog(db: Session, q: str, limit: int) -> list[Food]:
    """FTS5 for word-based queries; substring match for Japanese (no word breaks)."""
    if _CJK.search(q):
        return list(
            db.execute(
                select(Food)
                .where(Food.name.like(_like(q), escape="\\"))
                .order_by((Food.country == "jp").desc(), func.length(Food.name))
                .limit(limit)
            ).scalars()
        )
    match = _fts_query(q)
    if match is None:
        return []
    ids = [
        r[0]
        for r in db.execute(
            text(
                "SELECT f.id FROM foods_fts JOIN foods f ON f.id = foods_fts.rowid "
                "WHERE foods_fts MATCH :m "
                # bm25 relevance; shorter (more generic) names and unbranded foods win ties.
                "ORDER BY bm25(foods_fts, 10.0, 2.0) + length(f.name) * 0.02 + (f.brand IS NOT NULL) * 0.5 "
                "LIMIT :n"
            ),
            {"m": match, "n": limit},
        )
    ]
    if not ids:
        return []
    by_id = {f.id: f for f in db.execute(select(Food).where(Food.id.in_(ids))).scalars()}
    return [by_id[i] for i in ids if i in by_id]


def matches_words(q: str | None, *fields: str | None) -> bool:
    """True when every word of `q` appears in one of the fields (case-insensitive). Blank `q` matches all."""
    words = (q or "").lower().split()
    if not words:
        return True
    hay = " ".join(f for f in fields if f).lower()
    return all(w in hay for w in words)


def search(db: Session, user_id: str, q: str, limit: int = 30) -> list[FoodItemOut]:
    """The user's recent/frequent foods first, then their custom foods, then the catalog."""
    q = q.strip()
    if not q:
        return []
    needle = q.lower()
    words = needle.split()

    def matches(name: str, brand: str | None = None) -> bool:
        hay = f"{name} {brand or ''}".lower()
        return all(w in hay for w in words)

    rows = _history(db, user_id, 180)
    counts = Counter(_history_key(e) for e in rows)
    latest: dict[tuple, FoodEntry] = {}
    for e in rows:
        if matches(e.name):
            latest.setdefault(_history_key(e), e)
    history = sorted(latest.items(), key=lambda kv: -counts[kv[0]])
    out: list[FoodItemOut] = [entry_item(e, counts[k]) for k, e in history[:8]]
    seen = {i.ref for i in out}

    customs = db.execute(
        select(CustomFood).where(CustomFood.user_id == user_id, CustomFood.deleted_at.is_(None)).order_by(CustomFood.name)
    ).scalars()
    for f in customs:
        if matches(f.name, f.brand) and f"custom:{f.id}" not in seen:
            out.append(custom_item(f))
            seen.add(f"custom:{f.id}")

    for f in search_catalog(db, q, limit):
        if f"catalog:{f.id}" not in seen:
            out.append(catalog_item(f))
    return out[:limit]


def refresh_fts(db: Session) -> None:
    """Rebuild the catalog FTS index from `foods` (after an import)."""
    db.execute(text("INSERT INTO foods_fts(foods_fts) VALUES('rebuild')"))
