# Food database sources and attribution (ASC-62)

The Cadence food catalog (`foods` table) is imported from free databases by
`backend/app/food_import.py`. It is a one-off, repeatable import run on the VM;
see the module docstring for commands.

| Source | Licence | Attribution |
| --- | --- | --- |
| [USDA FoodData Central](https://fdc.nal.usda.gov/) — Foundation, SR Legacy, Branded | Public domain (CC0 1.0) | U.S. Department of Agriculture, Agricultural Research Service. FoodData Central. |
| [Open Food Facts](https://world.openfoodfacts.org/) | [Open Database License (ODbL) 1.0](https://opendatacommons.org/licenses/odbl/1-0/); contents under [Database Contents License](https://opendatacommons.org/licenses/dbcl/1-0/) | © Open Food Facts contributors |
| [日本食品標準成分表2020年版（八訂）](https://www.mext.go.jp/a_menu/syokuhinseibun/mext_01110.html) (MEXT) | Government publication, reuse with source credit | 文部科学省「日本食品標準成分表2020年版（八訂）」 |

ODbL is share-alike for the database: the imported Open Food Facts rows stay
under the ODbL, and the app shows the attribution above (Settings → Food →
Data sources).

## Import filters

* USDA: Foundation + SR Legacy in full. Branded: the newest release of each barcode
  (FDC keeps every release), discontinued products skipped.
* Open Food Facts: every product sold in Japan with energy and macros; other
  countries only when scanned by at least `--min-scans` (default 5) people.
* MEXT: every food in the main table (表全体).
* All sources: rows must have energy, protein, carbs and fat.
* Refreshing later: pass every file of a source in one run with `--prune` to drop
  rows the new release no longer has.
