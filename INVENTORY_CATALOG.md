# Inventory Catalog: PickLT

Generated on 2026-11-30 from `pickltmobile/scripts/inventory-seed-data.ts` (40 items), the seed `npm run seed:catalog` writes into an empty `inventory_catalog` collection. Regenerate it with `scripts/gen-inventory-catalog.mts`; do not edit the tables by hand.

> **The admin panel is authoritative.** After seeding, items, prices, crew and translations are curated in the admin app, and every client (mobile, mover, web) reads the live collection; nothing falls back to this list. The live catalog may differ from the seed. Items are deactivated (`isActive: false`), never deleted, so old moves keep their labels and prices.

> **Localisation**: `itemId` and `category` are stable keys and are never translated. `name` is the English fallback; per-locale names live in `nameTranslations` (JSON, edited per item in admin). Category slugs are translated through the shared `inventory` namespace (`inventory:category.livingRoom`). A move stores `inventoryItems` as `{itemId: count}` with no labels, so renaming an item relabels every past move.

> **Prices**: `unitPriceEur` is the placeholder from the suggestion formula (`seedUnitPriceEur`: weight and volume, rounded to €0.10) and must be reviewed in admin before launch; per-market prices come from the market configuration (plan currency/0). `requiredCrew` is 2 for items of 80 kg or more, else 1.

## Collection schema (`inventory_catalog`)

| Attribute | Type | Notes |
| --- | --- | --- |
| `itemId` | string | Unique slug (`itemId_unique` index), e.g. `sofa_2seater` |
| `name` | string | English display name, the fallback for every locale |
| `nameTranslations` | string | JSON `{"de":"2-Sitzer-Sofa",…}` |
| `category` | string | Category slug (below); a new slug creates a new tab |
| `widthCm / heightCm / depthCm` | integer | Bounding box in centimetres |
| `weightKg` | double | Approximate weight |
| `moveClassificationWeight` | double | Points for the tier classification |
| `moveTypeMinimum` | enum | `light` \| `regular` \| `premium`: lowest tier that can carry the item |
| `unitPriceEur` | double | Price one unit adds to a move (admin-set) |
| `requiredCrew` | integer | People needed to lift it, driver included (default 1) |
| `isActive` | boolean | Shown in selectors (default true); inactive items still label and price old moves |

## Categories

| Slug | Display name (en) |
| --- | --- |
| `living_room` | Living Room |
| `bedroom` | Bedroom |
| `kitchen` | Kitchen |
| `office` | Office |
| `boxes` | Boxes |
| `miscellaneous` | Miscellaneous |
| `special` | Special Items |

## Items

### Living Room

| itemId | name | widthCm | heightCm | depthCm | weightKg | classification weight | moveTypeMinimum | unitPriceEur | requiredCrew |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: |
| `sofa_2seater` | Sofa (2-seater) | 160 | 90 | 90 | 50 | 8 | regular | 20.50 | 1 |
| `sofa_3seater` | Sofa (3-seater) | 200 | 90 | 90 | 70 | 12 | regular | 26.70 | 1 |
| `coffee_table` | Coffee table | 110 | 45 | 60 | 15 | 3 | light | 5.20 | 1 |
| `tv` | TV | 130 | 80 | 10 | 10 | 2 | light | 2.50 | 1 |
| `tv_stand` | TV stand | 150 | 50 | 40 | 20 | 4 | regular | 6.00 | 1 |
| `bookshelf_living` | Bookshelf | 90 | 200 | 35 | 25 | 5 | regular | 10.10 | 1 |
| `armchair` | Armchair | 90 | 90 | 90 | 20 | 4 | regular | 10.30 | 1 |

### Bedroom

| itemId | name | widthCm | heightCm | depthCm | weightKg | classification weight | moveTypeMinimum | unitPriceEur | requiredCrew |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: |
| `bed_90` | Bed (90 cm) | 200 | 60 | 90 | 40 | 6 | regular | 16.80 | 1 |
| `bed_140` | Bed (140 cm) | 200 | 60 | 140 | 55 | 8 | regular | 25.10 | 1 |
| `bed_160` | Bed (160 cm) | 200 | 60 | 160 | 65 | 10 | regular | 29.00 | 1 |
| `mattress` | Mattress | 200 | 25 | 160 | 30 | 5 | regular | 12.50 | 1 |
| `wardrobe_small` | Wardrobe (small) | 90 | 200 | 60 | 45 | 8 | regular | 17.60 | 1 |
| `wardrobe_medium` | Wardrobe (medium) | 150 | 220 | 60 | 70 | 12 | premium | 30.30 | 1 |
| `wardrobe_large` | Wardrobe (large) | 200 | 220 | 60 | 100 | 18 | premium | 41.40 | 2 |
| `nightstand` | Nightstand | 50 | 50 | 40 | 10 | 2 | light | 2.50 | 1 |

### Kitchen

| itemId | name | widthCm | heightCm | depthCm | weightKg | classification weight | moveTypeMinimum | unitPriceEur | requiredCrew |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: |
| `dining_table_small` | Dining table (small) | 120 | 75 | 75 | 30 | 5 | regular | 11.30 | 1 |
| `dining_table_large` | Dining table (large) | 200 | 75 | 100 | 50 | 8 | regular | 22.50 | 1 |
| `chairs` | Chair | 45 | 90 | 50 | 5 | 1 | light | 2.80 | 1 |
| `fridge_small` | Fridge (small) | 55 | 85 | 60 | 40 | 4 | regular | 8.80 | 1 |
| `fridge_medium` | Fridge (medium) | 60 | 170 | 65 | 60 | 6 | regular | 15.60 | 1 |
| `fridge_large` | Fridge (large) | 90 | 180 | 70 | 90 | 10 | premium | 24.80 | 2 |
| `dishwasher` | Dishwasher | 60 | 85 | 60 | 40 | 5 | regular | 9.10 | 1 |
| `microwave` | Microwave | 50 | 30 | 40 | 10 | 2 | light | 2.10 | 1 |

### Office

| itemId | name | widthCm | heightCm | depthCm | weightKg | classification weight | moveTypeMinimum | unitPriceEur | requiredCrew |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: |
| `office_desk` | Office desk | 150 | 75 | 70 | 30 | 5 | regular | 12.40 | 1 |
| `office_chair` | Office chair | 60 | 110 | 60 | 10 | 2 | light | 5.50 | 1 |
| `bookshelf_office` | Bookshelf | 80 | 200 | 30 | 25 | 5 | regular | 8.60 | 1 |
| `filing_cabinet` | Filing cabinet | 50 | 130 | 60 | 20 | 4 | regular | 6.90 | 1 |

### Boxes

| itemId | name | widthCm | heightCm | depthCm | weightKg | classification weight | moveTypeMinimum | unitPriceEur | requiredCrew |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: |
| `cardboard_boxes` | Cardboard boxes | 60 | 40 | 40 | 10 | 2 | light | 2.50 | 1 |
| `suitcases` | Suitcases | 70 | 50 | 30 | 10 | 2 | light | 2.60 | 1 |

### Miscellaneous

| itemId | name | widthCm | heightCm | depthCm | weightKg | classification weight | moveTypeMinimum | unitPriceEur | requiredCrew |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: |
| `bicycle` | Bicycle | 180 | 110 | 60 | 12 | 3 | light | 13.70 | 1 |
| `lamp` | Lamp | 40 | 160 | 40 | 3 | 1 | light | 3.00 | 1 |
| `mirror` | Mirror | 90 | 150 | 5 | 8 | 2 | light | 1.90 | 1 |
| `rug` | Rug | 200 | 5 | 150 | 5 | 2 | light | 2.30 | 1 |
| `plants` | Plants | 40 | 100 | 40 | 3 | 1 | light | 2.10 | 1 |

### Special Items

| itemId | name | widthCm | heightCm | depthCm | weightKg | classification weight | moveTypeMinimum | unitPriceEur | requiredCrew |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: |
| `piano` | Piano | 150 | 130 | 60 | 200 | 25 | premium | 41.70 | 2 |
| `safe` | Safe | 80 | 120 | 70 | 150 | 20 | premium | 29.20 | 2 |
| `treadmill` | Treadmill | 200 | 150 | 90 | 100 | 15 | premium | 42.00 | 2 |
| `aquarium` | Aquarium | 120 | 60 | 50 | 80 | 12 | premium | 15.60 | 2 |
| `glass_cabinet` | Glass cabinet | 100 | 200 | 40 | 60 | 10 | premium | 17.00 | 1 |
| `artwork_fragile` | Artwork / Fragile | 100 | 100 | 10 | 15 | 5 | regular | 3.30 | 1 |
