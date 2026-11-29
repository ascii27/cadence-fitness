"""Seed data: the PRD §6 routine and default goals, loaded on first run."""
from __future__ import annotations

from sqlalchemy.orm import Session


DAYS_ORDER = [
    "monday",
    "tuesday",
    "wednesday",
    "thursday",
    "friday",
    "saturday",
    "sunday",
]

# 15-min mobility block substituted when the user reports joint pain.
MOBILITY_SWAP = {
    "session_type": "mobility",
    "label": "Mobility & Stretch",
    "modality": "continuous",
    "duration_minutes": 15,
    "exercises": [
        {"name": "Full-body stretch flow", "reps": None, "note": "gentle, pain-free range"},
    ],
}

SEED_DAYS = [
    {
        "day_of_week": "monday",
        "session_type": "strength",
        "label": "Upper Body & Core",
        "modality": "amrap",
        "duration_minutes": 15,
        "exercises": [
            {"name": "Push-ups", "reps": None, "note": "max reps per round", "slug": "push-up"},
            {"name": "Plank", "reps": None, "note": "30 sec hold", "slug": "plank"},
        ],
        "fallback_session": {
            "session_type": "mobility",
            "label": "Desk Reset",
            "modality": "continuous",
            "duration_minutes": 10,
            "exercises": [
                {"name": "Chair squats", "reps": None, "note": "2 x 15, slow"},
                {"name": "Doorway chest stretch", "reps": None, "note": "30s each side"},
            ],
        },
    },
    {
        "day_of_week": "tuesday",
        "session_type": "rest",
        "label": "Rest",
    },
    {
        "day_of_week": "wednesday",
        "session_type": "run",
        "label": "Mid-week Run",
        "modality": "continuous",
        "duration_minutes": 52,
        "hr_zone": None,
    },
    {
        "day_of_week": "thursday",
        "session_type": "run",
        "label": "Easy Run",
        "modality": "continuous",
        "duration_minutes": 35,
        "hr_zone": "easy",
        "hr_cap_bpm": 145,
    },
    {
        "day_of_week": "friday",
        "session_type": "strength",
        "label": "Lower Body & Core",
        "modality": "amrap",
        "duration_minutes": 15,
        "exercises": [
            {"name": "Bodyweight squats", "reps": None, "note": "max reps per round", "slug": "bodyweight-squat"},
            {"name": "Glute bridge", "reps": None, "note": "max reps per round", "slug": "glute-bridge"},
            {"name": "Side plank", "reps": None, "note": "30 sec each side", "slug": "side-plank"},
        ],
        "fallback_session": {
            "session_type": "mobility",
            "label": "Desk Reset (Lower)",
            "modality": "continuous",
            "duration_minutes": 10,
            "exercises": [
                {"name": "Standing hip openers", "reps": None, "note": "1 min each side"},
                {"name": "Calf + hamstring stretch", "reps": None, "note": "hold 45s"},
            ],
        },
    },
    {
        "day_of_week": "saturday",
        "session_type": "run",
        "label": "Long Run",
        "modality": "continuous",
        "duration_minutes": 50,
        "hr_zone": None,
        "progression_rule": "+10%/week, deload every 4th",
    },
    {
        "day_of_week": "sunday",
        "session_type": "rest",
        "label": "Rest",
    },
]

SEED_GOALS = ["marathon_build", "upper_body_strength", "fat_loss", "joint_longevity"]
SEED_CONSTRAINTS = {
    "rest_days": ["tuesday", "sunday"],
    "strength_cap_minutes": 20,
}


def ensure_seed(db: Session) -> None:
    """Startup data bootstrap: ensure the owner user exists, owns all legacy
    (ownerless) rows, and has a routine + goals. Each other user is seeded when
    they are created (`services.users.create_user`)."""
    from .users import ensure_owner

    ensure_owner(db)
