"""Food database import: USDA / Open Food Facts / MEXT parsing, idempotent upsert, FTS."""
from __future__ import annotations

import csv
import gzip
import io
import zipfile

from sqlalchemy import func, select

from app import food_import
from app.db import SessionLocal
from app.models import Food
from tests.conftest import make_user_client


def _csv(rows: list[dict]) -> str:
    buf = io.StringIO()
    w = csv.DictWriter(buf, fieldnames=list(rows[0]))
    w.writeheader()
    w.writerows(rows)
    return buf.getvalue()


def _usda_zip(tmp_path, kcal="89"):
    path = tmp_path / "FoodData_Central_sr_legacy_food_csv.zip"
    with zipfile.ZipFile(path, "w") as z:
        z.writestr("FoodData_Central/food.csv", _csv([
            {"fdc_id": "1", "data_type": "sr_legacy_food", "description": "Bananas, raw"},
            {"fdc_id": "2", "data_type": "branded_food", "description": "ORANGE JUICE"},
            {"fdc_id": "3", "data_type": "sr_legacy_food", "description": "Mystery (no macros)"},
            {"fdc_id": "4", "data_type": "survey_fndds_food", "description": "Not imported"},
        ]))
        nutrients = []
        for fid, vals in {"1": {"1008": kcal, "1003": "1.1", "1005": "22.8", "1004": "0.3", "2000": "12.2",
                                "1079": "2.6", "1093": "1"},
                          "2": {"2047": "45", "1003": "0.7", "1005": "10.4", "1004": "0.2"},
                          "3": {"1008": "100"},
                          "4": {"1008": "1", "1003": "1", "1005": "1", "1004": "1"}}.items():
            nutrients += [{"id": f"{fid}{n}", "fdc_id": fid, "nutrient_id": n, "amount": a} for n, a in vals.items()]
        z.writestr("FoodData_Central/food_nutrient.csv", _csv(nutrients))
        z.writestr("FoodData_Central/branded_food.csv", _csv([
            {"fdc_id": "2", "brand_owner": "ACME FOODS", "brand_name": "", "serving_size": "240",
             "serving_size_unit": "ml", "household_serving_fulltext": "1 cup"},
        ]))
        z.writestr("FoodData_Central/measure_unit.csv", _csv([{"id": "1000", "name": "cup"}]))
        z.writestr("FoodData_Central/food_portion.csv", _csv([
            {"id": "9", "fdc_id": "1", "amount": "1", "measure_unit_id": "9999", "modifier": "medium",
             "portion_description": "", "gram_weight": "118"},
        ]))
    return path


def _count(source=None) -> int:
    with SessionLocal() as db:
        stmt = select(func.count()).select_from(Food)
        if source:
            stmt = stmt.where(Food.source == source)
        return db.execute(stmt).scalar_one()


def test_usda_import_is_idempotent(tmp_path):
    path = _usda_zip(tmp_path)
    food_import.main(["usda", str(path)])
    food_import.main(["usda", str(path)])
    assert _count("usda") == 2
    with SessionLocal() as db:
        banana = db.execute(select(Food).where(Food.source_id == "1")).scalar_one()
        oj = db.execute(select(Food).where(Food.source_id == "2")).scalar_one()
    assert (banana.calories, banana.sugar_g, banana.sodium_mg) == (89, 12.2, 1)
    assert banana.serving_quantity == 118 and banana.serving_description == "1 medium"
    assert oj.calories == 45 and oj.brand == "Acme Foods" and oj.unit_type == "volume"
    assert oj.name == "Orange juice" and oj.serving_quantity == 240

    # A re-import with changed values updates in place.
    food_import.main(["usda", str(_usda_zip(tmp_path, kcal="90"))])
    assert _count("usda") == 2
    c = make_user_client()
    hits = c.get("/api/food/search?q=banana").json()
    assert [h["calories"] for h in hits] == [90]


def _off_file(tmp_path):
    cols = ["code", "product_name", "brands", "countries_tags", "unique_scans_n", "energy-kcal_100g", "energy_100g",
            "proteins_100g", "carbohydrates_100g", "fat_100g", "sugars_100g", "fiber_100g", "sodium_100g",
            "salt_100g", "serving_size", "serving_quantity", "quantity"]
    rows = [
        ["4901", "カップヌードル", "日清食品,Nissin", "en:japan", "1", "440", "", "10", "55", "19", "5", "2", "", "5.5", "1 cup (78 g)", "78", "78 g"],
        ["5000", "Popular cola", "Fizz", "en:france", "20", "", "180", "0", "10.6", "0", "10.6", "", "0", "", "", "", "330 ml"],
        ["5001", "Obscure biscuit", "X", "en:france", "1", "450", "", "6", "70", "15", "", "", "", "", "", "", ""],
        ["5002", "Broken", "X", "en:japan", "1", "5000", "", "1", "1", "1", "", "", "", "", "", "", ""],
        ["5003", "", "X", "en:japan", "1", "100", "", "1", "1", "1", "", "", "", "", "", "", ""],
    ]
    path = tmp_path / "off.csv.gz"
    with gzip.open(path, "wt", encoding="utf-8") as fh:
        fh.write("\t".join(cols) + "\n")
        for r in rows:
            fh.write("\t".join(r) + "\n")
    return path


def test_off_import_filters_and_is_idempotent(tmp_path):
    path = _off_file(tmp_path)
    food_import.main(["off", str(path)])
    food_import.main(["off", str(path)])
    assert _count("off") == 2  # Japanese product + popular cola; obscure/broken/nameless dropped
    with SessionLocal() as db:
        noodle = db.execute(select(Food).where(Food.source_id == "4901")).scalar_one()
        cola = db.execute(select(Food).where(Food.source_id == "5000")).scalar_one()
    assert noodle.country == "jp" and noodle.brand == "日清食品"
    assert round(noodle.sodium_mg) == 2165  # from salt
    assert noodle.serving_quantity == 78
    assert round(cola.calories) == 43 and cola.unit_type == "volume"
    food_import.main(["off", str(path), "--countries", "france"])
    assert _count("off") == 3


def test_mext_import(tmp_path):
    from openpyxl import Workbook

    wb = Workbook()
    ws = wb.active
    ws.append(["食品群", "食品番号", "索引番号", "食品名", "廃棄率", "エネルギー", "エネルギー", "たんぱく質",
               "たんぱく質", "脂質", "脂質", "炭水化物", "食物繊維総量", "ナトリウム"])
    ws.append([None, None, None, None, "REFUSE", "ENERC", "ENERC_KCAL", "PROTCAA", "PROT-", "FATNLEA", "FAT-",
               "CHOCDF-", "FIB-", "NA"])
    ws.append(["01", "01083", "1", "こめ　［水稲穀粒］　精白米　うるち米", 0, 1455, 342, 5.3, 6.1, "0.8", "(0.9)",
               77.6, 0.5, 1])
    ws.append(["01", "01088", "2", "こめ　［水稲めし］　精白米　うるち米", 0, 663, 156, 2.0, 2.5, "(0.2)", 0.3,
               37.1, 1.5, "Tr"])
    ws.append(["01", "01999", "3", "unknown energy", 0, None, "-", 1, 1, 1, 1, 1, 1, 1])
    path = tmp_path / "mext.xlsx"
    wb.save(path)
    food_import.main(["mext", str(path)])
    food_import.main(["mext", str(path)])
    assert _count("mext") == 2
    with SessionLocal() as db:
        rice = db.execute(select(Food).where(Food.source_id == "01088")).scalar_one()
    assert rice.name == "こめ ［水稲めし］ 精白米 うるち米"
    assert (rice.calories, rice.protein_g, rice.fat_g, rice.sodium_mg) == (156, 2.5, 0.3, 0)
    c = make_user_client()
    assert len(c.get("/api/food/search?q=精白米").json()) == 2


def test_usda_branded_dedupes_by_barcode_and_prunes(tmp_path):
    def build(path, products):
        with zipfile.ZipFile(path, "w") as z:
            z.writestr("food.csv", _csv([{"fdc_id": fid, "data_type": "branded_food", "description": f"Cereal {fid}"}
                                          for fid, *_ in products]))
            z.writestr("food_nutrient.csv", _csv([
                {"id": f"{fid}{n}", "fdc_id": fid, "nutrient_id": n, "amount": "10"}
                for fid, *_ in products for n in ("1008", "1003", "1005", "1004")]))
            z.writestr("branded_food.csv", _csv([
                {"fdc_id": fid, "brand_owner": "Acme", "brand_name": "", "gtin_upc": gtin, "available_date": date,
                 "discontinued_date": disc, "serving_size": "30", "serving_size_unit": "g",
                 "household_serving_fulltext": "1 cup"} for fid, gtin, date, disc in products]))
        return path

    first = build(tmp_path / "a.zip", [
        ("10", "0001", "2021-01-01", ""), ("11", "0001", "2023-05-01", ""),  # same product, newer release wins
        ("12", "0002", "2022-01-01", ""), ("13", "0003", "2022-01-01", "2023-01-01"),  # discontinued
    ])
    food_import.main(["usda", str(first)])
    with SessionLocal() as db:
        assert sorted(db.execute(select(Food.source_id)).scalars()) == ["11", "12"]

    # A newer release: product 0001 has a new fdc_id; 0002 is gone. --prune removes stale rows.
    second = build(tmp_path / "b.zip", [("20", "0001", "2024-02-01", "")])
    food_import.main(["usda", str(second), "--prune"])
    with SessionLocal() as db:
        assert sorted(db.execute(select(Food.source_id)).scalars()) == ["20"]
