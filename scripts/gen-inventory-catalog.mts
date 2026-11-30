// Regenerates INVENTORY_CATALOG.md from pickltmobile's catalog seed (read-only).
// The seed is TypeScript in a sibling repo, so run it with that repo's tsx:
//   ../pickltmobile/node_modules/.bin/tsx scripts/gen-inventory-catalog.mts > INVENTORY_CATALOG.md
import * as seedModule from '../../pickltmobile/scripts/inventory-seed-data.ts'

// The sibling repo is CommonJS to Node, so the named export may sit on `default`.
type Seed = typeof import('../../pickltmobile/scripts/inventory-seed-data.ts')
const { INVENTORY_SEED } = ((seedModule as unknown as { default?: Seed }).default ?? seedModule) as Seed

const CATEGORIES: [string, string][] = [
  ['living_room', 'Living Room'],
  ['bedroom', 'Bedroom'],
  ['kitchen', 'Kitchen'],
  ['office', 'Office'],
  ['boxes', 'Boxes'],
  ['miscellaneous', 'Miscellaneous'],
  ['special', 'Special Items'],
]

const money = (n: number | undefined) => (typeof n === 'number' ? n.toFixed(2) : '')
const out: string[] = []
out.push(`# Inventory Catalog — PickLT`.replace(' — ', ': '))
out.push('')
out.push(
  `Generated on 2026-11-30 from \`pickltmobile/scripts/inventory-seed-data.ts\` (${INVENTORY_SEED.length} items), the seed \`npm run seed:catalog\` writes into an empty \`inventory_catalog\` collection. Regenerate it with \`scripts/gen-inventory-catalog.mts\`; do not edit the tables by hand.`,
)
out.push('')
out.push(
  '> **The admin panel is authoritative.** After seeding, items, prices, crew and translations are curated in the admin app, and every client (mobile, mover, web) reads the live collection; nothing falls back to this list. The live catalog may differ from the seed. Items are deactivated (`isActive: false`), never deleted, so old moves keep their labels and prices.',
)
out.push('')
out.push(
  '> **Localisation**: `itemId` and `category` are stable keys and are never translated. `name` is the English fallback; per-locale names live in `nameTranslations` (JSON, edited per item in admin). Category slugs are translated through the shared `inventory` namespace (`inventory:category.livingRoom`). A move stores `inventoryItems` as `{itemId: count}` with no labels, so renaming an item relabels every past move.',
)
out.push('')
out.push(
  '> **Prices**: `unitPriceEur` is the placeholder from the suggestion formula (`seedUnitPriceEur`: weight and volume, rounded to €0.10) and must be reviewed in admin before launch; per-market prices come from the market configuration (plan currency/0). `requiredCrew` is 2 for items of 80 kg or more, else 1.',
)
out.push('')
out.push('## Collection schema (`inventory_catalog`)')
out.push('')
out.push('| Attribute | Type | Notes |')
out.push('| --- | --- | --- |')
const schema: [string, string, string][] = [
  ['itemId', 'string', 'Unique slug (`itemId_unique` index), e.g. `sofa_2seater`'],
  ['name', 'string', 'English display name, the fallback for every locale'],
  ['nameTranslations', 'string', 'JSON `{"de":"2-Sitzer-Sofa",…}`'],
  ['category', 'string', 'Category slug (below); a new slug creates a new tab'],
  ['widthCm / heightCm / depthCm', 'integer', 'Bounding box in centimetres'],
  ['weightKg', 'double', 'Approximate weight'],
  ['moveClassificationWeight', 'double', 'Points for the tier classification'],
  ['moveTypeMinimum', 'enum', '`light` \\| `regular` \\| `premium`: lowest tier that can carry the item'],
  ['unitPriceEur', 'double', 'Price one unit adds to a move (admin-set)'],
  ['requiredCrew', 'integer', 'People needed to lift it, driver included (default 1)'],
  ['isActive', 'boolean', 'Shown in selectors (default true); inactive items still label and price old moves'],
]
for (const [a, t, n] of schema) out.push(`| \`${a}\` | ${t} | ${n} |`)
out.push('')
out.push('## Categories')
out.push('')
out.push('| Slug | Display name (en) |')
out.push('| --- | --- |')
for (const [slug, label] of CATEGORIES) out.push(`| \`${slug}\` | ${label} |`)
out.push('')
out.push('## Items')
let count = 0
for (const [slug, label] of CATEGORIES) {
  const items = INVENTORY_SEED.filter((i) => i.category === slug)
  if (!items.length) continue
  out.push('')
  out.push(`### ${label}`)
  out.push('')
  out.push('| itemId | name | widthCm | heightCm | depthCm | weightKg | classification weight | moveTypeMinimum | unitPriceEur | requiredCrew |')
  out.push('| --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: |')
  for (const i of items) {
    count++
    out.push(
      `| \`${i.itemId}\` | ${i.name} | ${i.widthCm} | ${i.heightCm} | ${i.depthCm} | ${i.weightKg} | ${i.moveClassificationWeight} | ${i.moveTypeMinimum} | ${money(i.unitPriceEur)} | ${i.requiredCrew ?? 1} |`,
    )
  }
}
if (count !== INVENTORY_SEED.length) throw new Error(`category drift: ${count} of ${INVENTORY_SEED.length}`)
console.log(out.join('\n'))
