"""POST /api/food/estimate with the Anthropic call mocked: meal + label modes,
malformed output, refusals, the daily limit, and nothing written to disk."""
from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace

import pytest

from app.config import get_settings
from app.services import food_estimate

JPEG = b"\xff\xd8\xff\xe0" + b"0" * 100

MEAL = {
    "items": [
        {"name": "Rice", "unit_type": "mass", "quantity": 180, "serving_description": "1 bowl", "calories": 300,
         "protein_g": 5, "carbs_g": 66, "fat_g": 0.5, "confidence": 0.8},
        {"name": "Gyoza", "unit_type": "count", "quantity": 6, "serving_description": None, "calories": 280,
         "protein_g": 12, "carbs_g": 30, "fat_g": 12, "confidence": 1.4},  # clamped to 1
    ],
    "reference_suggestion": "Put a chopstick next to the plate",
    "notes": None,
}

LABEL = {
    "name": "Chocolate wafer (チョコウエハース)", "brand": "Meiji", "basis": "per_package", "basis_amount": 45,
    "basis_unit": "g", "serving_description": "1 bag (45 g)", "calories": 245, "protein_g": 3.1, "carbs_g": 27.5,
    "fat_g": 13.6, "sugar_g": 18.0, "fiber_g": None, "sodium_mg": None, "salt_g": 0.1, "confidence": 0.9,
}


@pytest.fixture
def fake_model(monkeypatch):
    calls: list[dict] = []
    state = {"reply": MEAL, "stop_reason": "end_turn"}

    async def fake_create(settings, **kwargs):
        calls.append(kwargs)
        reply = state["reply"]
        text = reply if isinstance(reply, str) else json.dumps(reply)
        return SimpleNamespace(stop_reason=state["stop_reason"], content=[SimpleNamespace(type="text", text=text)])

    monkeypatch.setattr(food_estimate, "create_message", fake_create)
    return SimpleNamespace(calls=calls, state=state)


def post(c, mode="meal", data=JPEG, ctype="image/jpeg"):
    return c.post("/api/food/estimate", data={"mode": mode}, files={"image": ("x.jpg", data, ctype)})


def test_meal_mode(user_client, fake_model):
    r = post(user_client)
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["mode"] == "meal"
    assert [i["name"] for i in out["items"]] == ["Rice", "Gyoza"]
    assert out["items"][1]["confidence"] == 1.0
    assert out["reference_suggestion"].startswith("Put a chopstick")
    assert out["estimates_used_today"] == 1 and out["daily_limit"] == 3
    call = fake_model.calls[0]
    assert call["model"] == get_settings().anthropic_model
    content = call["messages"][0]["content"]
    assert content[0]["type"] == "image" and content[0]["source"]["media_type"] == "image/jpeg"
    assert call["output_config"]["format"]["type"] == "json_schema"


def test_label_mode_derives_sodium_from_salt(user_client, fake_model):
    fake_model.state["reply"] = LABEL
    out = post(user_client, mode="label").json()
    assert out["mode"] == "label" and out["basis"] == "per_package" and out["basis_amount"] == 45
    assert out["sodium_mg"] == pytest.approx(39.3, abs=0.1)
    assert "栄養成分表示" in fake_model.calls[0]["messages"][0]["content"][1]["text"]


@pytest.mark.parametrize("reply", [
    "not json at all",
    "[1, 2]",
    {"items": [{"name": "Rice"}]},  # missing fields
    {"items": [{**MEAL["items"][0], "unit_type": "bowls"}], "reference_suggestion": None, "notes": None},
])
def test_malformed_model_output(user_client, fake_model, reply):
    fake_model.state["reply"] = reply
    r = post(user_client)
    assert r.status_code == 502
    assert "unexpected shape" in r.json()["detail"]


def test_refusal(user_client, fake_model):
    fake_model.state["stop_reason"] = "refusal"
    assert post(user_client).status_code == 422


def test_daily_limit(user_client, fake_model):
    for _ in range(3):
        assert post(user_client).status_code == 200
    r = post(user_client)
    assert r.status_code == 429 and "photo estimates for today" in r.json()["detail"]
    assert len(fake_model.calls) == 3  # the over-limit request never reaches the model
    # The limit is per user.
    from tests.conftest import make_user_client
    assert post(make_user_client()).status_code == 200


def test_bad_inputs(user_client, fake_model):
    assert post(user_client, mode="dinner").status_code == 422
    assert post(user_client, data=b"%PDF-1.7 not an image", ctype="application/pdf").status_code == 415
    assert post(user_client, data=b"").status_code == 400
    big = b"\xff\xd8" + b"0" * (food_estimate.MAX_IMAGE_BYTES + 10)
    assert post(user_client, data=big).status_code == 413
    assert fake_model.calls == []


def test_image_not_stored(user_client, fake_model, tmp_path, monkeypatch):
    photo_root = Path(get_settings().food_photo_dir)
    before = set(photo_root.rglob("*")) if photo_root.exists() else set()
    assert post(user_client).status_code == 200
    after = set(photo_root.rglob("*")) if photo_root.exists() else set()
    assert after == before


def test_no_api_key_is_503(user_client, fake_model, monkeypatch):
    monkeypatch.setattr(get_settings(), "anthropic_api_key", "")
    assert post(user_client).status_code == 503


def test_eva_can_estimate_for_owner(client, eva_headers, fake_model):
    r = client.post("/api/food/estimate", headers=eva_headers, data={"mode": "meal"},
                    files={"image": ("x.jpg", JPEG, "image/jpeg")})
    assert r.status_code == 200


def test_requires_auth(client, fake_model):
    assert post(client).status_code == 401


def test_type_comes_from_the_bytes_not_the_header(user_client, fake_model):
    """iOS uploads can carry a generic or missing part type; the bytes decide."""
    png = b"\x89PNG\r\n\x1a\n" + b"0" * 50
    assert post(user_client, data=JPEG, ctype="application/octet-stream").status_code == 200
    assert post(user_client, data=png, ctype="image/jpeg").status_code == 200
    sent = [c["messages"][0]["content"][0]["source"]["media_type"] for c in fake_model.calls]
    assert sent == ["image/jpeg", "image/png"]
