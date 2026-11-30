"""Photo and nutrition-label estimates via an Anthropic vision model (ASC-62).

The image is held in memory for the one request and then dropped: it is never
written to disk and never logged (neither are its bytes or the model's reply).
Each call counts against a per-user daily limit before it is made, because
every call costs money and sign-up is open.
"""
from __future__ import annotations

import base64
import json
import logging

from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import Settings
from ..models import FoodEstimateUsage, User
from ..schemas_food import LabelEstimateOut, MealEstimateOut
from .users import today_for

log = logging.getLogger("cadence.food.estimate")

SUPPORTED_MEDIA = {"image/jpeg", "image/png", "image/webp", "image/gif"}
MAX_IMAGE_BYTES = 5 * 1024 * 1024  # the API's per-image limit
# 1 g salt = 393.4 mg sodium (salt is 39.34% sodium by mass).
SODIUM_MG_PER_G_SALT = 393.4
# Models that take server-side refusal fallbacks (`fallbacks: "default"`).
_FALLBACK_MODELS = ("claude-sonnet-5-5", "claude-opus-5-5", "claude-opus-5", "claude-fable-5")


def sniff_image_type(data: bytes) -> str | None:
    """The image type from the file's own magic bytes. Phones don't always send a
    usable Content-Type for a file part, and the model needs the true type."""
    if data[:3] == b"\xff\xd8\xff":
        return "image/jpeg"
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return "image/png"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    if data[:6] in (b"GIF87a", b"GIF89a"):
        return "image/gif"
    return None


class EstimateError(Exception):
    def __init__(self, status: int, detail: str):
        super().__init__(detail)
        self.status = status
        self.detail = detail


# ---- Daily limit ----
def _usage_row(db: Session, user: User) -> FoodEstimateUsage:
    today = today_for(user).isoformat()
    row = db.execute(
        select(FoodEstimateUsage).where(FoodEstimateUsage.user_id == user.user_id, FoodEstimateUsage.usage_date == today)
    ).scalars().first()
    if row is None:
        row = FoodEstimateUsage(user_id=user.user_id, usage_date=today, count=0)
        db.add(row)
        db.flush()
    return row


def used_today(db: Session, user: User) -> int:
    today = today_for(user).isoformat()
    row = db.execute(
        select(FoodEstimateUsage).where(FoodEstimateUsage.user_id == user.user_id, FoodEstimateUsage.usage_date == today)
    ).scalars().first()
    return row.count if row else 0


def take_quota(db: Session, user: User, limit: int) -> int:
    """Count one estimate for today, or raise 429 once the limit is reached."""
    row = _usage_row(db, user)
    if row.count >= limit:
        raise EstimateError(
            429, f"You've used all {limit} photo estimates for today. Log by search or Quick Add, or try again tomorrow."
        )
    row.count += 1
    db.commit()
    return row.count


# ---- Prompts and output schemas ----
def _nullable(t: str) -> dict:
    return {"type": [t, "null"]}


MEAL_SCHEMA = {
    "type": "object",
    "properties": {
        "items": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "name": {"type": "string"},
                    "unit_type": {"type": "string", "enum": ["mass", "volume", "count"]},
                    "quantity": {"type": "number"},
                    "serving_description": _nullable("string"),
                    "calories": {"type": "number"},
                    "protein_g": _nullable("number"),
                    "carbs_g": _nullable("number"),
                    "fat_g": _nullable("number"),
                    "confidence": {"type": "number"},
                },
                "required": [
                    "name", "unit_type", "quantity", "serving_description", "calories",
                    "protein_g", "carbs_g", "fat_g", "confidence",
                ],
                "additionalProperties": False,
            },
        },
        "reference_suggestion": _nullable("string"),
        "notes": _nullable("string"),
    },
    "required": ["items", "reference_suggestion", "notes"],
    "additionalProperties": False,
}

LABEL_SCHEMA = {
    "type": "object",
    "properties": {
        "name": _nullable("string"),
        "brand": _nullable("string"),
        "basis": {"type": "string", "enum": ["per_100g", "per_100ml", "per_serving", "per_package"]},
        "basis_amount": _nullable("number"),
        "basis_unit": {"type": ["string", "null"], "enum": ["g", "ml", None]},
        "serving_description": _nullable("string"),
        "calories": {"type": "number"},
        "protein_g": _nullable("number"),
        "carbs_g": _nullable("number"),
        "fat_g": _nullable("number"),
        "sugar_g": _nullable("number"),
        "fiber_g": _nullable("number"),
        "sodium_mg": _nullable("number"),
        "salt_g": _nullable("number"),
        "confidence": {"type": "number"},
    },
    "required": [
        "name", "brand", "basis", "basis_amount", "basis_unit", "serving_description", "calories",
        "protein_g", "carbs_g", "fat_g", "sugar_g", "fiber_g", "sodium_mg", "salt_g", "confidence",
    ],
    "additionalProperties": False,
}

MEAL_PROMPT = """You estimate the food in a photo of a meal for a calorie log. The user will review and correct every number, so give your best honest estimate rather than refusing.

For each distinct food or drink you can see, give:
- name: short and specific, in English (add the Japanese name in parentheses for Japanese dishes, e.g. "Miso soup (味噌汁)").
- unit_type and quantity: "mass" with grams for most foods, "volume" with millilitres for drinks and soups, or "count" with a number of items for things naturally counted (eggs, gyoza, slices, pieces of sushi).
- serving_description: a plain description of the portion, e.g. "1 bowl, about 200 g".
- calories and protein_g, carbs_g, fat_g for that whole quantity.
- confidence from 0 to 1 for the item as a whole (identity and portion).

Judge portion sizes from plate, bowl, utensil and hand sizes. If there is nothing in the frame to judge scale by and portions are genuinely uncertain, set reference_suggestion to one short tip naming an everyday object to include next time (a chopstick, a credit card, a bottle); otherwise null. Use notes for anything else worth knowing (hidden oil, sauces), or null. If the photo shows no food, return an empty items list and explain in notes."""

LABEL_PROMPT = """You read the nutrition facts panel in a photo of a packaged food label, for a calorie log. Labels are often Japanese (栄養成分表示). Copy the numbers printed on the label; do not estimate values the label does not show (use null).

Japanese terms: エネルギー/熱量 = calories (kcal), たんぱく質 = protein_g, 脂質 = fat_g, 炭水化物 = carbs_g, 糖質 or 糖類 = sugar_g, 食物繊維 = fiber_g, ナトリウム = sodium_mg (convert g to mg), 食塩相当量 = salt_g.

basis is what the numbers are for: per_100g (100gあたり), per_100ml (100mlあたり), per_serving (1食/1個/1本あたり), or per_package (1袋/1箱あたり). basis_amount and basis_unit give the grams or millilitres that basis covers when printed (e.g. "1袋(45g)あたり" → 45, "g"; for per_100g → 100, "g"); otherwise null. serving_description describes the basis in English, e.g. "1 bag (45 g)". name and brand: the product name and maker if visible (English, with the Japanese in parentheses), else null. confidence from 0 to 1 that you read the panel correctly. If there is no nutrition panel, set calories to 0 and confidence to 0."""


# ---- The model call ----
def _client(settings: Settings):
    import anthropic

    return anthropic.AsyncAnthropic(api_key=settings.anthropic_api_key, max_retries=1, timeout=60.0)


async def create_message(settings: Settings, **kwargs):
    """One Messages API call. Separate so tests can replace it."""
    client = _client(settings)
    if settings.anthropic_model.startswith(_FALLBACK_MODELS):
        # Server-side refusal fallback: a declined request re-runs on a fallback model.
        return await client.beta.messages.create(
            betas=["server-side-fallback-2026-07-01"], fallbacks="default", **kwargs
        )
    return await client.messages.create(**kwargs)


async def _ask(settings: Settings, image: bytes, media_type: str, mode: str) -> dict:
    import anthropic

    schema, prompt = (MEAL_SCHEMA, MEAL_PROMPT) if mode == "meal" else (LABEL_SCHEMA, LABEL_PROMPT)
    try:
        resp = await create_message(
            settings,
            model=settings.anthropic_model,
            max_tokens=4000,
            output_config={"effort": "medium", "format": {"type": "json_schema", "schema": schema}},
            messages=[
                {
                    "role": "user",
                    "content": [
                        {
                            "type": "image",
                            "source": {"type": "base64", "media_type": media_type, "data": base64.b64encode(image).decode()},
                        },
                        {"type": "text", "text": prompt},
                    ],
                }
            ],
        )
    except anthropic.RateLimitError:
        raise EstimateError(503, "The estimate service is busy. Try again in a minute.")
    except anthropic.APIStatusError as exc:
        log.warning("Estimate call failed: HTTP %s", exc.status_code)  # never log the image or prompt
        raise EstimateError(502, "Couldn't get an estimate right now. Try again, or log it by search.")
    except anthropic.APIConnectionError:
        raise EstimateError(502, "Couldn't reach the estimate service. Try again.")

    if getattr(resp, "stop_reason", None) == "refusal":
        raise EstimateError(422, "This photo couldn't be estimated. Try another photo, or log it by search.")
    text = next((b.text for b in resp.content if getattr(b, "type", None) == "text"), None)
    if not text:
        raise EstimateError(502, "The estimate came back empty. Try again.")
    try:
        data = json.loads(text)
    except json.JSONDecodeError:
        raise EstimateError(502, "The estimate came back in an unexpected shape. Try again.")
    if not isinstance(data, dict):
        raise EstimateError(502, "The estimate came back in an unexpected shape. Try again.")
    return data


def _clamp_confidence(d: dict) -> None:
    c = d.get("confidence")
    if isinstance(c, (int, float)):
        d["confidence"] = min(1.0, max(0.0, float(c)))


async def estimate(
    db: Session, user: User, settings: Settings, image: bytes, media_type: str, mode: str
) -> MealEstimateOut | LabelEstimateOut:
    if not settings.anthropic_api_key:
        raise EstimateError(503, "Photo estimates aren't set up on this server yet.")
    media_type = sniff_image_type(image) or media_type
    if media_type not in SUPPORTED_MEDIA:
        raise EstimateError(415, "Unsupported image type (use JPEG, PNG or WebP).")
    if not image:
        raise EstimateError(400, "Empty image.")
    if len(image) > MAX_IMAGE_BYTES:
        raise EstimateError(413, "Image too large (max 5 MB). The app downsizes photos before sending.")

    limit = settings.food_estimate_daily_limit
    used = take_quota(db, user, limit)
    data = await _ask(settings, image, media_type, mode)
    del image  # nothing about the photo outlives the request

    try:
        if mode == "meal":
            items = data.get("items")
            if isinstance(items, list):
                for it in items:
                    if isinstance(it, dict):
                        _clamp_confidence(it)
            out = MealEstimateOut.model_validate(data)
            return out.model_copy(update={"estimates_used_today": used, "daily_limit": limit})
        _clamp_confidence(data)
        out = LabelEstimateOut.model_validate(data)
    except ValidationError:
        raise EstimateError(502, "The estimate came back in an unexpected shape. Try again.")
    if out.sodium_mg is None and out.salt_g is not None:
        out = out.model_copy(update={"sodium_mg": round(out.salt_g * SODIUM_MG_PER_G_SALT, 1)})
    return out.model_copy(update={"estimates_used_today": used, "daily_limit": limit})
