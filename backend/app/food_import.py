"""One-off food database import (ASC-62). Run on the VM, not at startup.

    uv run python -m app.food_import usda   FoodData_Central_foundation_food_csv_*.zip [more .zip or dirs]
    uv run python -m app.food_import off    en.openfoodfacts.org.products.csv.gz [--min-scans 5]
    uv run python -m app.food_import mext   20201225-mxt_kagsei-mext_01110_012.xlsx
    uv run python -m app.food_import stats

Repeatable and idempotent: rows upsert on (source, source_id), and the FTS
index is rebuilt at the end. Nutrients are stored per 100 g (or 100 ml for
drinks), with a typical serving where the source gives one.

Sources and licences (attribution is also shown in the app):
* USDA FoodData Central — public domain (CC0). Foundation, SR Legacy, Branded.
* Open Food Facts — Open Database License (ODbL); © Open Food Facts contributors.
* 日本食品標準成分表（八訂）, MEXT — Japanese Standard Tables of Food Composition.
"""
from __future__ import annotations

import argparse
import csv
import gzip
import io
import logging
import os
import re
import sys
import zipfile
from collections.abc import Iterable, Iterator
from pathlib import Path

from sqlalchemy import func, select
from sqlalchemy.dialects.sqlite import insert

from .db import SessionLocal, engine, migrate
from .models import Food
from .services.food import refresh_fts

log = logging.getLogger("cadence.food_import")
BATCH = 2000
NUTRIENT_KEYS = ("calories", "protein_g", "carbs_g", "fat_g", "sugar_g", "fiber_g", "sodium_mg")

csv.field_size_limit(sys.maxsize)


def _num(v) -> float | None:
    if v is None:
        return None
    if isinstance(v, (int, float)):
        return float(v)
    s = str(v).strip().replace(",", "")
    if not s:
        return None
    try:
        return float(s)
    except ValueError:
        return None


def _ok(row: dict) -> bool:
    """Keep foods with energy and all three macros: the log needs them."""
    return all(row.get(k) is not None for k in ("calories", "protein_g", "carbs_g", "fat_g")) and bool(row.get("name"))


def upsert(rows: Iterable[dict], seen: set[str] | None = None) -> int:
    """Insert or update rows on (source, source_id). Returns the number written.
    `seen` collects the source_ids written (for --prune)."""
    n = 0
    batch: list[dict] = []
    cols = {c.name for c in Food.__table__.columns} - {"id", "updated_at"}

    stmt = insert(Food)
    update = {c: stmt.excluded[c] for c in cols if c not in ("source", "source_id")}
    update["updated_at"] = func.current_timestamp()
    stmt = stmt.on_conflict_do_update(index_elements=["source", "source_id"], set_=update)

    def flush(conn):
        conn.execute(stmt, batch)  # executemany: no SQL-variable limit
        batch.clear()

    with engine.begin() as conn:
        for r in rows:
            row = {c: r.get(c) for c in cols}
            row.setdefault("unit_type", "mass")
            row["unit_type"] = row["unit_type"] or "mass"
            row["basis_quantity"] = row.get("basis_quantity") or 100.0
            row["name"] = str(row["name"]).strip()[:200]
            if row.get("brand"):
                row["brand"] = str(row["brand"]).strip()[:200] or None
            for k in NUTRIENT_KEYS:
                if row.get(k) is not None:
                    row[k] = round(float(row[k]), 3)
            batch.append(row)
            if seen is not None:
                seen.add(row["source_id"])
            n += 1
            if len(batch) >= BATCH:
                flush(conn)
        if batch:
            flush(conn)
    return n


# ---- USDA FoodData Central (CSV downloads) ----
# nutrient.id → our key. Energy: 1008 (kcal); Foundation foods often give only
# Atwater energy (2047 general / 2048 specific), used as fallbacks.
USDA_NUTRIENTS = {
    "1008": "calories", "1003": "protein_g", "1005": "carbs_g", "1004": "fat_g",
    "2000": "sugar_g", "1063": "sugar_g", "1079": "fiber_g", "1093": "sodium_mg",
}
USDA_ENERGY_FALLBACK = ("2047", "2048")
USDA_TYPES = {"foundation_food", "sr_legacy_food", "branded_food"}


class _CsvSource:
    """A FoodData Central download: a .zip or an extracted folder of CSVs."""

    def __init__(self, path: Path):
        self.path = path
        self.zip = zipfile.ZipFile(path) if path.suffix == ".zip" else None

    def _find(self, name: str) -> str | None:
        if self.zip:
            for n in self.zip.namelist():
                if n.rsplit("/", 1)[-1] == name:
                    return n
            return None
        hits = list(self.path.rglob(name))
        return str(hits[0]) if hits else None

    def rows(self, name: str) -> Iterator[dict]:
        member = self._find(name)
        if member is None:
            return iter(())
        if self.zip:
            fh = io.TextIOWrapper(self.zip.open(member), encoding="utf-8", newline="")
        else:
            fh = open(member, encoding="utf-8", newline="")
        return csv.DictReader(fh)


def _titlecase_brand(s: str | None) -> str | None:
    if not s:
        return None
    s = s.strip()
    return s.title() if s.isupper() else s


def usda_rows(path: Path) -> Iterator[dict]:
    src = _CsvSource(path)
    foods: dict[str, dict] = {}
    for r in src.rows("food.csv"):
        if r.get("data_type") in USDA_TYPES:
            foods[r["fdc_id"]] = {
                "source": "usda", "source_id": r["fdc_id"], "name": r.get("description") or "",
                "country": "us", "_type": r["data_type"],
            }
    if not foods:
        return

    # Branded: FDC keeps every release of a product, so one barcode appears many
    # times. Keep the newest release per barcode and skip discontinued products.
    # Done before the nutrient pass so the dropped rows never take memory.
    branded: dict[str, dict] = {}
    newest: dict[str, tuple[str, str]] = {}
    for r in src.rows("branded_food.csv"):
        fid = r["fdc_id"]
        if fid not in foods:
            continue
        if (r.get("discontinued_date") or "").strip():
            del foods[fid]
            continue
        gtin = (r.get("gtin_upc") or "").strip() or f"fdc:{fid}"
        stamp = (r.get("available_date") or r.get("modified_date") or "", fid)
        prev = newest.get(gtin)
        if prev is None or stamp > prev:
            if prev is not None:
                foods.pop(prev[1], None)
                branded.pop(prev[1], None)
            newest[gtin] = stamp
            branded[fid] = {k: r.get(k) for k in ("brand_name", "brand_owner", "serving_size", "serving_size_unit", "household_serving_fulltext")}
        else:
            foods.pop(fid, None)
    del newest
    log.info("%s: %d foods", path.name, len(foods))

    fallback: dict[str, float] = {}
    for r in src.rows("food_nutrient.csv"):
        f = foods.get(r["fdc_id"])
        if f is None:
            continue
        nid = r.get("nutrient_id", "")
        key = USDA_NUTRIENTS.get(nid)
        amount = _num(r.get("amount"))
        if key and amount is not None and (key != "sugar_g" or f.get("sugar_g") is None or nid == "2000"):
            f[key] = amount
        elif nid in USDA_ENERGY_FALLBACK and amount is not None:
            fallback.setdefault(r["fdc_id"], amount)

    for fdc_id, kcal in fallback.items():
        if foods[fdc_id].get("calories") is None:
            foods[fdc_id]["calories"] = kcal

    # Branded: brand and label serving (nutrients are per 100 g or 100 ml).
    for fid, r in branded.items():
        f = foods.get(fid)
        if f is None:
            continue
        f["brand"] = _titlecase_brand(r.get("brand_name") or r.get("brand_owner"))
        unit = (r.get("serving_size_unit") or "").strip().lower()
        size = _num(r.get("serving_size"))
        if unit in ("ml", "mlt"):
            f["unit_type"] = "volume"
        if size and unit in ("g", "grm", "ml", "mlt"):
            f["serving_quantity"] = size
            f["serving_description"] = (r.get("household_serving_fulltext") or "").strip()[:200] or None
        if f.get("name", "").isupper():
            f["name"] = f["name"].capitalize()

    # Foundation / SR Legacy: the first household portion is the serving.
    units = {r["id"]: r.get("name", "") for r in src.rows("measure_unit.csv")}
    for r in src.rows("food_portion.csv"):
        f = foods.get(r["fdc_id"])
        if f is None or f.get("serving_quantity"):
            continue
        grams = _num(r.get("gram_weight"))
        if not grams:
            continue
        amount = _num(r.get("amount")) or 1
        unit = units.get(r.get("measure_unit_id", ""), "")
        label = unit if unit and unit != "undetermined" else (r.get("modifier") or r.get("portion_description") or "")
        f["serving_quantity"] = grams
        f["serving_description"] = f"{amount:g} {label}".strip()[:200]

    for f in foods.values():
        f.pop("_type", None)
        if _ok(f):
            yield f


# ---- Open Food Facts (CSV export, tab-separated) ----
_VOLUME = re.compile(r"\b\d+(?:[.,]\d+)?\s*(ml|cl|dl|l|fl\.?\s*oz)\b", re.I)


def off_rows(path: Path, min_scans: int = 5, countries: set[str] | None = None) -> Iterator[dict]:
    """Products with energy and macros. Every Japanese product is kept; others need
    at least `min_scans` unique scans (popular products) unless their country is listed."""
    opener = gzip.open if path.suffix == ".gz" else open
    with opener(path, "rt", encoding="utf-8", newline="") as fh:
        reader = csv.DictReader(fh, delimiter="\t", quoting=csv.QUOTE_NONE)
        for r in reader:
            code = (r.get("code") or "").strip()
            name = (r.get("product_name") or "").strip()
            if not code or not name:
                continue
            tags = r.get("countries_tags") or ""
            jp = "en:japan" in tags
            if not jp:
                listed = countries and any(f"en:{c}" in tags for c in countries)
                if not listed and (_num(r.get("unique_scans_n")) or 0) < min_scans:
                    continue
            kcal = _num(r.get("energy-kcal_100g"))
            if kcal is None:
                kj = _num(r.get("energy_100g"))
                kcal = kj / 4.184 if kj is not None else None
            sodium = _num(r.get("sodium_100g"))
            if sodium is None and _num(r.get("salt_100g")) is not None:
                sodium = _num(r.get("salt_100g")) / 2.54
            row = {
                "source": "off", "source_id": code, "name": name,
                "brand": (r.get("brands") or "").split(",")[0].strip() or None,
                "country": "jp" if jp else None,
                "calories": kcal, "protein_g": _num(r.get("proteins_100g")),
                "carbs_g": _num(r.get("carbohydrates_100g")), "fat_g": _num(r.get("fat_100g")),
                "sugar_g": _num(r.get("sugars_100g")), "fiber_g": _num(r.get("fiber_100g")),
                "sodium_mg": sodium * 1000 if sodium is not None else None,
                "unit_type": "volume" if _VOLUME.search(r.get("quantity") or "") else "mass",
            }
            # Drop obviously broken rows (more than 900 kcal per 100 g is impossible).
            if row["calories"] is not None and not 0 <= row["calories"] <= 900:
                continue
            serving_q = _num(r.get("serving_quantity"))
            if serving_q and 0 < serving_q < 5000:
                row["serving_quantity"] = serving_q
                row["serving_description"] = (r.get("serving_size") or "").strip()[:200] or None
            if _ok(row):
                yield row


# ---- MEXT 日本食品標準成分表（八訂）本表 (Excel) ----
# INFOODS tagnames in the header row identify the columns, so the import
# doesn't depend on column positions.
MEXT_TAGS = {
    "ENERC_KCAL": "calories", "PROT-": "protein_g", "PROTCAA": "_protein_aa",
    "FAT-": "fat_g", "FATNLEA": "_fat_tg", "CHOCDF-": "carbs_g", "FIB-": "fiber_g",
    "NA": "sodium_mg",
}


def _mext_num(v) -> float | None:
    """MEXT cells: numbers, '(1.2)' estimates, 'Tr'/'(Tr)' traces (→0), '-' / '*' unknown."""
    if v is None:
        return None
    if isinstance(v, (int, float)):
        return float(v)
    s = str(v).strip().strip("()")
    if s in ("Tr", "0"):
        return 0.0
    return _num(s)


def mext_rows(path: Path) -> Iterator[dict]:
    from openpyxl import load_workbook

    wb = load_workbook(path, read_only=True, data_only=True)
    # The first sheet (表全体) has every food; the per-group sheets repeat it.
    for ws in wb.worksheets[:1]:
        cols: dict[str, int] = {}
        code_col = name_col = None
        for row in ws.iter_rows(values_only=True):
            cells = ["" if c is None else str(c).strip() for c in row]
            if not cols:
                if "ENERC_KCAL" in cells:
                    cols = {MEXT_TAGS[c]: i for i, c in enumerate(cells) if c in MEXT_TAGS}
                    # 食品番号 and 食品名 sit in the first columns of the same table.
                    code_col, name_col = 1, 3
                continue
            code = cells[code_col] if code_col is not None and code_col < len(cells) else ""
            if not re.fullmatch(r"\d{5}", code):
                continue
            name = re.sub(r"\s+", " ", cells[name_col]).strip() if name_col < len(cells) else ""
            vals = {k: _mext_num(row[i]) if i < len(row) else None for k, i in cols.items()}
            out = {
                "source": "mext", "source_id": code, "name": name, "country": "jp",
                "calories": vals.get("calories"),
                "protein_g": vals.get("protein_g") if vals.get("protein_g") is not None else vals.get("_protein_aa"),
                "fat_g": vals.get("fat_g") if vals.get("fat_g") is not None else vals.get("_fat_tg"),
                "carbs_g": vals.get("carbs_g"), "fiber_g": vals.get("fiber_g"),
                "sodium_mg": vals.get("sodium_mg"),  # the main table has no sugar column
            }
            if _ok(out):
                yield out


# ---- CLI ----
def prune(source: str, seen: set[str]) -> int:
    """Delete `source` rows this run didn't write (products gone from a newer release).
    Logged entries are copies, so they keep their numbers."""
    with SessionLocal() as db:
        ids = [sid for sid in db.execute(select(Food.source_id).where(Food.source == source)).scalars() if sid not in seen]
        for i in range(0, len(ids), 500):
            db.query(Food).filter(Food.source == source, Food.source_id.in_(ids[i : i + 500])).delete(synchronize_session=False)
        db.commit()
    return len(ids)


def stats() -> dict:
    with SessionLocal() as db:
        by_source = dict(db.execute(select(Food.source, func.count()).group_by(Food.source)).all())
    db_path = engine.url.database
    size = os.path.getsize(db_path) if db_path and os.path.exists(db_path) else None
    return {"rows": by_source, "total": sum(by_source.values()), "db_bytes": size}


def main(argv: list[str] | None = None) -> None:
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    p = argparse.ArgumentParser(prog="python -m app.food_import", description=__doc__.split("\n\n")[0])
    sub = p.add_subparsers(dest="cmd", required=True)
    u = sub.add_parser("usda", help="USDA FoodData Central CSV .zip files or folders")
    u.add_argument("paths", nargs="+", type=Path)
    o = sub.add_parser("off", help="Open Food Facts CSV export (.csv or .csv.gz)")
    o.add_argument("path", type=Path)
    o.add_argument("--min-scans", type=int, default=5, help="non-Japanese products need this many unique scans")
    o.add_argument("--countries", default="", help="comma-separated OFF country names to keep in full, e.g. united-states")
    m = sub.add_parser("mext", help="MEXT 本表 Excel file")
    m.add_argument("path", type=Path)
    for sp in (u, o, m):
        sp.add_argument("--prune", action="store_true",
                        help="delete this source's rows not in this run (pass every file of the source at once)")
    sub.add_parser("stats", help="row counts and DB size")
    args = p.parse_args(argv)

    migrate()
    seen: set[str] = set()
    if args.cmd == "usda":
        n = sum(upsert(usda_rows(path), seen) for path in args.paths)
    elif args.cmd == "off":
        countries = {c.strip() for c in args.countries.split(",") if c.strip()}
        n = upsert(off_rows(args.path, args.min_scans, countries), seen)
    elif args.cmd == "mext":
        n = upsert(mext_rows(args.path), seen)
    else:
        n = None
    if n is not None and args.prune:
        log.info("Pruned %d %s rows no longer in the source", prune(args.cmd, seen), args.cmd)
    if n is not None:
        log.info("Upserted %d rows; rebuilding search index", n)
        with SessionLocal() as db:
            refresh_fts(db)
            db.commit()
    print(stats())


if __name__ == "__main__":
    main()
