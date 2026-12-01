"""Food log endpoints (ASC-62): entries, day view, goals, search, custom foods,
saved meals (with photos), photo/label estimates, and the day's meal plan from
the Eva wallboard (ASC-89).

Every route acts on one user: the signed-in user, or — with the Eva key — the
Eva-coached user named by `?user_id=` (default the owner). Every query filters
by that user. Eva and hermes read and write through these same endpoints, and
every entry create, edit and delete lands in the Eva changes feed
(`food_logged` / `food_deleted`, ASC-63) for Eva-coached users.
"""
from __future__ import annotations

import os
from datetime import datetime
from pathlib import Path

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Response, UploadFile
from fastapi.responses import FileResponse
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..auth import acting_user
from ..config import Settings, get_settings
from ..db import get_db
from ..models import NUTRIENTS, CustomFood, FoodEntry, NutritionGoal, SavedMeal, SavedMealItem, User, utcnow
from ..schemas_food import (
    CustomFoodIn,
    CustomFoodOut,
    CustomFoodPatch,
    DayOut,
    EntriesFeedOut,
    FoodEntryIn,
    FoodEntryOut,
    FoodEntryPatch,
    FoodImportIn,
    FoodImportOut,
    FoodItemOut,
    GoalsOut,
    LabelEstimateOut,
    MealEstimateOut,
    MealLogIn,
    NutritionGoalIn,
    NutritionGoalOut,
    PlanOut,
    RecentOut,
    SavedMealIn,
    SavedMealItemOut,
    SavedMealOut,
    SavedMealPatch,
)
from ..services import food, meal_plan, outbox
from ..services.food_estimate import EstimateError, estimate as run_estimate, sniff_image_type

router = APIRouter(prefix="/api/food", tags=["food"])

PHOTO_TYPES = {"image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp"}
MAX_PHOTO_BYTES = 8 * 1024 * 1024
FEED_LIMIT = 500


def _date(value: str | None, user: User) -> str:
    try:
        return food.parse_date(value, user)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid date (expected YYYY-MM-DD)")


def _not_found(what: str = "Not found") -> HTTPException:
    return HTTPException(status_code=404, detail=what)


# ---- Day view ----
@router.get("/day", response_model=DayOut)
async def get_day(
    date: str | None = Query(default=None, description="YYYY-MM-DD; default today in the user's timezone"),
    user: User = Depends(acting_user),
    db: Session = Depends(get_db),
) -> DayOut:
    return food.day_view(db, user, _date(date, user))


# ---- Meal plan (ASC-89) ----
@router.get("/plan", response_model=PlanOut)
async def get_plan(
    date: str | None = Query(default=None, description="YYYY-MM-DD; default today in the user's timezone"),
    user: User = Depends(acting_user),
    settings: Settings = Depends(get_settings),
) -> PlanOut:
    """The day's planned meals from the Eva wallboard. Log one with POST /entries,
    setting `planned_meal_id` (and `source: meal_plan` when logged as planned)."""
    return await meal_plan.fetch_plan(settings, user.user_id, _date(date, user))


# ---- Entries ----
def _own_entry(db: Session, user: User, entry_id: str) -> FoodEntry:
    e = db.get(FoodEntry, entry_id)
    if e is None or e.user_id != user.user_id:
        raise _not_found("Entry not found")
    return e


@router.post("/entries", response_model=FoodEntryOut)
async def create_entry(
    body: FoodEntryIn,
    response: Response,
    user: User = Depends(acting_user),
    db: Session = Depends(get_db),
) -> FoodEntryOut:
    """Log a food. A client-supplied `id` makes a retried create return the first one."""
    if body.id:
        existing = db.get(FoodEntry, body.id)
        if existing is not None:
            if existing.user_id != user.user_id:
                raise HTTPException(status_code=409, detail="Entry id already in use")
            return FoodEntryOut.model_validate(existing)
    data = body.model_dump(exclude_none=True)
    logged_at = food.to_naive_utc(body.logged_at) if body.logged_at else utcnow()
    data["logged_at"] = logged_at
    data["local_date"] = body.local_date or food.local_date_for(user, body.logged_at)
    entry = FoodEntry(user_id=user.user_id, **data)
    db.add(entry)
    db.flush()
    outbox.enqueue(db, user, "food_logged", outbox.food_logged_payload(entry))
    db.commit()
    db.refresh(entry)
    response.status_code = 201
    return FoodEntryOut.model_validate(entry)


@router.patch("/entries/{entry_id}", response_model=FoodEntryOut)
async def patch_entry(
    entry_id: str,
    body: FoodEntryPatch,
    user: User = Depends(acting_user),
    db: Session = Depends(get_db),
) -> FoodEntryOut:
    """Edit an entry. Changing only `quantity` scales its nutrients to match."""
    e = _own_entry(db, user, entry_id)
    if e.deleted_at is not None:
        raise _not_found("Entry not found")
    data = body.model_dump(exclude_unset=True)
    dismissed = data.pop("dismissed", None)
    if "quantity" in data and not any(k in data for k in NUTRIENTS):
        old, new = e.quantity, data["quantity"]
        if old and new is not None:
            factor = new / old
            for k in NUTRIENTS:
                v = getattr(e, k)
                if v is not None:
                    setattr(e, k, round(v * factor, 2))
    for key, value in data.items():
        if value is None and key in ("meal", "name", "unit_type", "local_date", "calories"):
            continue  # required fields can't be cleared
        setattr(e, key, value)
    if dismissed is not None:
        e.dismissed_at = utcnow() if dismissed else None
    if data:
        e.edited_at = utcnow()
    e.updated_at = utcnow()
    db.flush()
    outbox.enqueue(db, user, "food_logged", outbox.food_logged_payload(e))
    db.commit()
    db.refresh(e)
    return FoodEntryOut.model_validate(e)


@router.post("/entries/import", response_model=FoodImportOut)
async def import_entries(
    body: FoodImportIn, user: User = Depends(acting_user), db: Session = Depends(get_db)
) -> FoodImportOut:
    """Foods other apps wrote to Apple Health (ASC-86). Idempotent on `external_id`
    (the HealthKit UUID): a replay creates nothing, and an entry that already
    exists (dismissed, deleted or edited) is never changed. Day and meal slot come
    from `logged_at` in the user's timezone. `deleted` removes unedited imports."""
    created, removed, dates = food.import_health(db, user, body)
    return FoodImportOut(created=created, removed=removed, dates=dates)


def _set_dismissed(db: Session, user: User, entry_id: str, dismissed: bool) -> FoodEntryOut:
    e = _own_entry(db, user, entry_id)
    if e.deleted_at is not None:
        raise _not_found("Entry not found")
    if (e.dismissed_at is not None) != dismissed:
        e.dismissed_at = utcnow() if dismissed else None
        e.updated_at = utcnow()
        db.flush()
        outbox.enqueue(db, user, "food_logged", outbox.food_logged_payload(e))
        db.commit()
        db.refresh(e)
    return FoodEntryOut.model_validate(e)


@router.post("/entries/{entry_id}/dismiss", response_model=FoodEntryOut)
async def dismiss_entry(entry_id: str, user: User = Depends(acting_user), db: Session = Depends(get_db)) -> FoodEntryOut:
    """Stop counting an entry (e.g. an imported duplicate of one typed by hand).
    It stays listed and stays dismissed on later Health syncs."""
    return _set_dismissed(db, user, entry_id, True)


@router.post("/entries/{entry_id}/undismiss", response_model=FoodEntryOut)
async def undismiss_entry(entry_id: str, user: User = Depends(acting_user), db: Session = Depends(get_db)) -> FoodEntryOut:
    return _set_dismissed(db, user, entry_id, False)


@router.delete("/entries/{entry_id}")
async def delete_entry(entry_id: str, user: User = Depends(acting_user), db: Session = Depends(get_db)) -> dict:
    """Soft delete: the row stays (with `deleted_at`) so `updated_since` pulls see it."""
    e = _own_entry(db, user, entry_id)
    if e.deleted_at is None:
        e.deleted_at = utcnow()
        e.updated_at = e.deleted_at
        outbox.enqueue(db, user, "food_deleted", outbox.food_deleted_payload(e))
        db.commit()
    return {"ok": True}


@router.get("/entries", response_model=EntriesFeedOut)
async def list_entries(
    updated_since: datetime | None = Query(default=None, description="Inclusive; ISO-8601. Includes deleted rows."),
    start: str | None = Query(default=None, description="Optional local_date range start"),
    end: str | None = Query(default=None),
    limit: int = Query(default=FEED_LIMIT, ge=1, le=FEED_LIMIT),
    user: User = Depends(acting_user),
    db: Session = Depends(get_db),
) -> EntriesFeedOut:
    """Incremental pull for hermes (ASC-63): every entry changed since a time, deletions included."""
    stmt = select(FoodEntry).where(FoodEntry.user_id == user.user_id)
    if updated_since is not None:
        stmt = stmt.where(FoodEntry.updated_at >= food.to_naive_utc(updated_since))
    if start:
        stmt = stmt.where(FoodEntry.local_date >= _date(start, user))
    if end:
        stmt = stmt.where(FoodEntry.local_date <= _date(end, user))
    rows = list(db.execute(stmt.order_by(FoodEntry.updated_at, FoodEntry.id).limit(limit)).scalars())
    return EntriesFeedOut(
        entries=[FoodEntryOut.model_validate(r) for r in rows],
        next=rows[-1].updated_at if rows else updated_since,
    )


# ---- Search and recents ----
@router.get("/search", response_model=list[FoodItemOut])
async def search_foods(
    q: str = Query(min_length=1, max_length=100),
    limit: int = Query(default=30, ge=1, le=60),
    user: User = Depends(acting_user),
    db: Session = Depends(get_db),
) -> list[FoodItemOut]:
    return food.search(db, user.user_id, q, limit)


@router.get("/recent", response_model=RecentOut)
async def recent_foods(user: User = Depends(acting_user), db: Session = Depends(get_db)) -> RecentOut:
    recent, frequent = food.recent_and_frequent(db, user.user_id)
    return RecentOut(recent=recent, frequent=frequent)


# ---- Custom foods ----
def _own_custom(db: Session, user: User, food_id: str) -> CustomFood:
    f = db.get(CustomFood, food_id)
    if f is None or f.user_id != user.user_id or f.deleted_at is not None:
        raise _not_found("Food not found")
    return f


@router.get("/custom", response_model=list[CustomFoodOut])
async def list_custom(
    q: str | None = Query(default=None, max_length=100, description="Filter by name or brand (all words)"),
    user: User = Depends(acting_user),
    db: Session = Depends(get_db),
) -> list[CustomFoodOut]:
    rows = db.execute(
        select(CustomFood)
        .where(CustomFood.user_id == user.user_id, CustomFood.deleted_at.is_(None))
        .order_by(CustomFood.name)
    ).scalars()
    return [CustomFoodOut.model_validate(r) for r in rows if food.matches_words(q, r.name, r.brand)]


@router.get("/custom/{food_id}", response_model=CustomFoodOut)
async def get_custom(food_id: str, user: User = Depends(acting_user), db: Session = Depends(get_db)) -> CustomFoodOut:
    return CustomFoodOut.model_validate(_own_custom(db, user, food_id))


@router.post("/custom", response_model=CustomFoodOut, status_code=201)
async def create_custom(
    body: CustomFoodIn, user: User = Depends(acting_user), db: Session = Depends(get_db)
) -> CustomFoodOut:
    f = CustomFood(user_id=user.user_id, **body.model_dump())
    db.add(f)
    db.commit()
    db.refresh(f)
    return CustomFoodOut.model_validate(f)


@router.patch("/custom/{food_id}", response_model=CustomFoodOut)
async def patch_custom(
    food_id: str, body: CustomFoodPatch, user: User = Depends(acting_user), db: Session = Depends(get_db)
) -> CustomFoodOut:
    f = _own_custom(db, user, food_id)
    for key, value in body.model_dump(exclude_unset=True).items():
        if value is None and key in ("name", "unit_type", "basis_quantity", "calories"):
            continue
        setattr(f, key, value)
    db.commit()
    db.refresh(f)
    return CustomFoodOut.model_validate(f)


@router.delete("/custom/{food_id}")
async def delete_custom(food_id: str, user: User = Depends(acting_user), db: Session = Depends(get_db)) -> dict:
    """Past entries are copies, so they keep their numbers."""
    f = _own_custom(db, user, food_id)
    f.deleted_at = utcnow()
    db.commit()
    return {"ok": True}


# ---- Saved meals ----
def _photo_root(settings: Settings) -> Path:
    return Path(settings.food_photo_dir).expanduser().resolve()


def _photo_file(settings: Settings, meal: SavedMeal) -> Path | None:
    if not meal.photo_path:
        return None
    root = _photo_root(settings)
    path = (root / meal.photo_path).resolve()
    if root not in path.parents:  # never serve or delete outside the photo root
        return None
    return path


def _meal_items(db: Session, meal_id: str) -> list[SavedMealItem]:
    return list(
        db.execute(select(SavedMealItem).where(SavedMealItem.meal_id == meal_id).order_by(SavedMealItem.position)).scalars()
    )


def _meal_out(db: Session, meal: SavedMeal) -> SavedMealOut:
    items = _meal_items(db, meal.id)
    return SavedMealOut(
        id=meal.id,
        name=meal.name,
        has_photo=bool(meal.photo_path),
        items=[SavedMealItemOut.model_validate(i) for i in items],
        totals=food.totals(items),
        created_at=meal.created_at,
        updated_at=meal.updated_at,
    )


def _own_meal(db: Session, user: User, meal_id: str) -> SavedMeal:
    m = db.get(SavedMeal, meal_id)
    if m is None or m.user_id != user.user_id:
        raise _not_found("Saved meal not found")
    return m


@router.get("/meals", response_model=list[SavedMealOut])
async def list_meals(
    q: str | None = Query(default=None, max_length=100, description="Filter by meal or item name (all words)"),
    user: User = Depends(acting_user),
    db: Session = Depends(get_db),
) -> list[SavedMealOut]:
    rows = db.execute(
        select(SavedMeal).where(SavedMeal.user_id == user.user_id).order_by(SavedMeal.created_at.desc())
    ).scalars()
    out = [_meal_out(db, m) for m in rows]
    return [m for m in out if food.matches_words(q, m.name, *(i.name for i in m.items))]


@router.post("/meals", response_model=SavedMealOut, status_code=201)
async def create_meal(body: SavedMealIn, user: User = Depends(acting_user), db: Session = Depends(get_db)) -> SavedMealOut:
    if body.id:
        existing = db.get(SavedMeal, body.id)
        if existing is not None:
            if existing.user_id != user.user_id:
                raise HTTPException(status_code=409, detail="Meal id already in use")
            return _meal_out(db, existing)
    meal = SavedMeal(user_id=user.user_id, name=body.name.strip(), **({"id": body.id} if body.id else {}))
    db.add(meal)
    db.flush()
    _set_items(db, user, meal, body.items)
    db.commit()
    return _meal_out(db, meal)


@router.get("/meals/{meal_id}", response_model=SavedMealOut)
async def get_meal(meal_id: str, user: User = Depends(acting_user), db: Session = Depends(get_db)) -> SavedMealOut:
    return _meal_out(db, _own_meal(db, user, meal_id))


def _set_items(db: Session, user: User, meal: SavedMeal, items) -> None:
    for old in _meal_items(db, meal.id):
        db.delete(old)
    db.flush()
    for pos, item in enumerate(items):
        db.add(SavedMealItem(meal_id=meal.id, user_id=user.user_id, position=pos, **item.model_dump()))


@router.patch("/meals/{meal_id}", response_model=SavedMealOut)
async def patch_meal(
    meal_id: str, body: SavedMealPatch, user: User = Depends(acting_user), db: Session = Depends(get_db)
) -> SavedMealOut:
    """Rename a saved meal and/or replace its items (the full list, in order).
    Entries already logged from it are copies and don't change."""
    meal = _own_meal(db, user, meal_id)
    if body.name is not None:
        meal.name = body.name.strip()
    if body.items is not None:
        _set_items(db, user, meal, body.items)
    meal.updated_at = utcnow()
    db.commit()
    return _meal_out(db, meal)


@router.delete("/meals/{meal_id}")
async def delete_meal(
    meal_id: str,
    user: User = Depends(acting_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> dict:
    """Delete a saved meal, its items and its photo file. Logged entries are untouched."""
    meal = _own_meal(db, user, meal_id)
    path = _photo_file(settings, meal)
    for item in _meal_items(db, meal.id):
        db.delete(item)
    db.delete(meal)
    db.commit()
    if path is not None:
        path.unlink(missing_ok=True)
    return {"ok": True}


@router.post("/meals/{meal_id}/log", response_model=list[FoodEntryOut], status_code=201)
async def log_meal(
    meal_id: str, body: MealLogIn, user: User = Depends(acting_user), db: Session = Depends(get_db)
) -> list[FoodEntryOut]:
    """Copy a saved meal's items into a meal slot on a day (default today)."""
    meal = _own_meal(db, user, meal_id)
    day = _date(body.local_date, user)
    now = utcnow()
    entries = []
    for item in _meal_items(db, meal.id):
        e = FoodEntry(
            user_id=user.user_id, local_date=day, logged_at=now, meal=body.meal, name=item.name,
            unit_type=item.unit_type, quantity=item.quantity, serving_description=item.serving_description,
            source=body.source, food_ref=item.food_ref, external_id=f"meal:{meal.id}",
            **{k: getattr(item, k) for k in NUTRIENTS},
        )
        db.add(e)
        entries.append(e)
    db.flush()
    for e in entries:
        outbox.enqueue(db, user, "food_logged", outbox.food_logged_payload(e))
    db.commit()
    return [FoodEntryOut.model_validate(e) for e in entries]


@router.post("/meals/{meal_id}/photo", response_model=SavedMealOut)
async def upload_meal_photo(
    meal_id: str,
    photo: UploadFile = File(...),
    user: User = Depends(acting_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> SavedMealOut:
    """Keep a photo for a saved meal (the user chose to). Replaces any earlier one."""
    meal = _own_meal(db, user, meal_id)
    data = await photo.read(MAX_PHOTO_BYTES + 1)
    if not data:
        raise HTTPException(status_code=400, detail="Empty image")
    ext = PHOTO_TYPES.get(sniff_image_type(data) or (photo.content_type or "").lower())
    if ext is None:
        raise HTTPException(status_code=415, detail="Unsupported image type (use JPEG, PNG or WebP)")
    if len(data) > MAX_PHOTO_BYTES:
        raise HTTPException(status_code=413, detail="Image too large (max 8 MB)")
    folder = _photo_root(settings) / user.user_id
    folder.mkdir(parents=True, exist_ok=True)
    old = _photo_file(settings, meal)
    rel = f"{user.user_id}/{meal.id}{ext}"
    tmp = folder / f".{meal.id}{ext}.tmp"
    tmp.write_bytes(data)
    os.replace(tmp, folder / f"{meal.id}{ext}")
    if old is not None and old.name != f"{meal.id}{ext}":
        old.unlink(missing_ok=True)
    meal.photo_path = rel
    meal.updated_at = utcnow()
    db.commit()
    return _meal_out(db, meal)


@router.delete("/meals/{meal_id}/photo", response_model=SavedMealOut)
async def delete_meal_photo(
    meal_id: str,
    user: User = Depends(acting_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> SavedMealOut:
    """Remove a saved meal's photo (the file is deleted from the server); the meal stays."""
    meal = _own_meal(db, user, meal_id)
    path = _photo_file(settings, meal)
    meal.photo_path = None
    meal.updated_at = utcnow()
    db.commit()
    if path is not None:
        path.unlink(missing_ok=True)
    return _meal_out(db, meal)


@router.get("/meals/{meal_id}/photo")
async def get_meal_photo(
    meal_id: str,
    user: User = Depends(acting_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    meal = _own_meal(db, user, meal_id)
    path = _photo_file(settings, meal)
    if path is None or not path.is_file():
        raise _not_found("No photo")
    return FileResponse(path, headers={"Cache-Control": "private, max-age=86400"})


# ---- Estimates ----
@router.post("/estimate", response_model=MealEstimateOut | LabelEstimateOut)
async def estimate(
    image: UploadFile = File(...),
    mode: str = Form(default="meal"),
    user: User = Depends(acting_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    """Estimate a meal photo's items, or read a nutrition label. The image is not stored."""
    if mode not in ("meal", "label"):
        raise HTTPException(status_code=422, detail="mode must be 'meal' or 'label'")
    from ..services.food_estimate import MAX_IMAGE_BYTES

    data = await image.read(MAX_IMAGE_BYTES + 1)
    try:
        return await run_estimate(db, user, settings, data, (image.content_type or "").lower(), mode)
    except EstimateError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail)
    finally:
        del data


# ---- Goals ----
def _goals_out(db: Session, user: User) -> GoalsOut:
    today = food.parse_date(None, user)
    rows = db.execute(
        select(NutritionGoal).where(NutritionGoal.user_id == user.user_id).order_by(NutritionGoal.effective_from.desc())
    ).scalars().all()
    current = food.goal_for(db, user.user_id, today)
    return GoalsOut(
        current=NutritionGoalOut.model_validate(current) if current else None,
        history=[NutritionGoalOut.model_validate(r) for r in rows],
    )


@router.get("/goals", response_model=GoalsOut)
async def get_goals(user: User = Depends(acting_user), db: Session = Depends(get_db)) -> GoalsOut:
    return _goals_out(db, user)


@router.put("/goals", response_model=GoalsOut)
async def put_goals(body: NutritionGoalIn, user: User = Depends(acting_user), db: Session = Depends(get_db)) -> GoalsOut:
    """Set targets from `effective_from` (default today). Earlier days keep their goals."""
    start = _date(body.effective_from, user)
    row = db.execute(
        select(NutritionGoal).where(NutritionGoal.user_id == user.user_id, NutritionGoal.effective_from == start)
    ).scalars().first()
    if row is None:
        row = NutritionGoal(user_id=user.user_id, effective_from=start)
        db.add(row)
    for key in ("calories", "protein_pct", "fat_pct", "carbs_pct"):
        setattr(row, key, getattr(body, key))
    db.commit()
    return _goals_out(db, user)
