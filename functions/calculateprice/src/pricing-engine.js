/**
 * MIRROR of lib/pricing-engine.ts — edit the TS, then regenerate this file;
 * `pricing-mirror-parity.test.ts` fails on drift.
 *
 * One file, no imports: it folds in `lib/pricing-config.ts` (the registry
 * defaults + `rate`/`toPricingConfig`), the volume maths of
 * `lib/move-volume.ts`, the tier classifier of `lib/classify-move.ts`, and the
 * v3 engine of `lib/pricing-engine.ts`. Cloud
 * functions are deployed as isolated bundles and cannot import `lib/`, so every
 * function that prices (`calculateprice`, `savedraftmove`, `createmove`) and the
 * crew gate in `broadcastmoverequest` carries a byte-identical copy of this
 * file beside its `main.js` (`scripts/check-function-mirrors.sh` keeps the
 * copies in step across repos).
 *
 * The exported names are the TS engine's names, so a reader can diff the two
 * side by side. Normative arithmetic: `.agent/plans/pricing/0.master.md` §6.3.
 * MONEY IS INTEGER CENTS inside `quoteMove` (master D4).
 */

// ── Registry (mirror of lib/pricing-config.ts) ─────────────────────────────

export const PRICING_DEFAULTS = {
  'tier.light.basePrice': 35,
  'tier.light.distanceRatePerKm': 1.1,
  'tier.light.crew': 1,
  'tier.light.laborRatePerHour': 22,
  'tier.light.minimumHours': 2,
  'tier.light.packingAllowance': 0,
  'tier.light.handlingAllowance': 0,
  'tier.light.instantMultiplier': 1.2,
  'tier.light.minVehicleRank': 0,

  'tier.regular.basePrice': 55,
  'tier.regular.distanceRatePerKm': 1.35,
  'tier.regular.crew': 2,
  'tier.regular.laborRatePerHour': 24,
  'tier.regular.minimumHours': 2,
  'tier.regular.packingAllowance': 30,
  'tier.regular.handlingAllowance': 20,
  'tier.regular.instantMultiplier': 1.15,
  'tier.regular.minVehicleRank': 1,

  'tier.premium.basePrice': 85,
  'tier.premium.distanceRatePerKm': 1.7,
  'tier.premium.crew': 3,
  'tier.premium.laborRatePerHour': 28,
  'tier.premium.minimumHours': 2,
  'tier.premium.packingAllowance': 65,
  'tier.premium.handlingAllowance': 40,
  'tier.premium.instantMultiplier': 1.1,
  'tier.premium.minVehicleRank': 2,

  'vehicle.charge.small_van': 15,
  'vehicle.charge.medium_truck': 25,
  'vehicle.charge.large_truck': 45,
  'capacityM3.small_van': 10,
  'capacityM3.medium_truck': 25,
  'capacityM3.large_truck': 45,

  'volume.packingFactor': 1.35,
  'volume.custom.small': 0.1,
  'volume.custom.medium': 0.3,
  'volume.custom.large': 0.8,
  'volume.custom.extraLarge': 1.8,

  'items.custom.small': 3,
  'items.custom.medium': 6,
  'items.custom.large': 12,
  'items.custom.extraLarge': 25,
  'items.suggest.perKg': 0.15,
  'items.suggest.perM3': 10,
  'items.priceFactor': 1,

  'crew.m3PerMover': 15,
  'crew.max': 4,
  'crew.maxExtraHelpers': 3,
  'crew.workloadPremiumShare': 0.5,
  'crew.shortCrewScheduledLeadHours': 24,

  'classify.light.maxPoints': 25,
  'classify.light.maxWeightKg': 200,
  'classify.light.maxItems': 15,
  'classify.light.maxM3': 10,
  'classify.regular.maxPoints': 80,
  'classify.regular.maxWeightKg': 800,
  'classify.regular.maxItems': 40,
  'classify.regular.maxM3': 25,

  'handling.hoursPerM3': 0.2,
  'access.floorSurchargeNoElevator': 15,
  'approach.freeKm': 5,
  'approach.ratePerKm': 0,
  'approach.maxCharge': 50,
  'approach.roadFactor': 1.3,

  'packing.none': 0,
  'packing.partial': 50,
  'packing.full': 120,
  'packing.unpacking': 180,

  'platformFee.rate': 0.08,
  'platformFee.fixed': 0,
  'tax.vatRate': 0.19,
  'pricing.minimumCharge': 49,
};

export function isPricingKey(key) {
  return Object.prototype.hasOwnProperty.call(PRICING_DEFAULTS, key);
}

/** Rate lookup: DB override when present and finite, else the compiled default. */
export function rate(config, key) {
  const override = config ? config[key] : undefined;
  if (typeof override === 'number' && Number.isFinite(override)) return override;
  return PRICING_DEFAULTS[key];
}

/** Legacy name kept for the function sources; identical to `rate`. */
export function rateFrom(config, key) {
  return rate(config, key);
}

export function rateOrNull(config, key) {
  return isPricingKey(key) ? rate(config, key) : null;
}

/**
 * Raw `pricing_config` rows → override map. Unknown keys and non-finite values
 * are dropped.
 *
 * Country scoping (plan `wave-2026-10/4` C4): a row carries `country` —
 * `'GLOBAL'` (or no column at all, for rows written before the wave) for the
 * base rate, or an ISO-3166-1 alpha-2 code for an override that applies only to
 * moves departing from that country. The effective config for `countryCode` is
 * the GLOBAL layer with that country's rows laid over it; rows for other
 * countries are ignored. Without a `countryCode` only the GLOBAL layer applies.
 */
export const GLOBAL_PRICING_SCOPE = 'GLOBAL';

export function pricingRowScope(row) {
  const c = typeof row.country === 'string' ? row.country.trim().toUpperCase() : '';
  return c === '' ? GLOBAL_PRICING_SCOPE : c;
}

export function toPricingConfig(rows, countryCode) {
  const cc = typeof countryCode === 'string' && countryCode.trim() ? countryCode.trim().toUpperCase() : null;
  const base = {};
  const scoped = {};
  for (const row of rows) {
    const k = typeof row.key === 'string' ? row.key : null;
    if (!k || !isPricingKey(k)) continue;
    const v = typeof row.value === 'number' ? row.value : Number(row.value);
    if (!Number.isFinite(v)) continue;
    const scope = pricingRowScope(row);
    if (scope === GLOBAL_PRICING_SCOPE) base[k] = v;
    else if (cc && scope === cc) scoped[k] = v;
  }
  return { ...base, ...scoped };
}

// ── Volume (mirror of lib/move-volume.ts) ──────────────────────────────────

export const CUBIC_CM_PER_M3 = 1_000_000;

export function itemVolumeM3(item) {
  const w = Number(item.widthCm);
  const h = Number(item.heightCm);
  const d = Number(item.depthCm);
  if (!Number.isFinite(w) || !Number.isFinite(h) || !Number.isFinite(d)) return 0;
  if (w <= 0 || h <= 0 || d <= 0) return 0;
  return (w * h * d) / CUBIC_CM_PER_M3;
}

export function customItemVolumeM3(approxSize, pricing) {
  switch (approxSize) {
    case 'small':
      return rate(pricing, 'volume.custom.small');
    case 'medium':
      return rate(pricing, 'volume.custom.medium');
    case 'large':
      return rate(pricing, 'volume.custom.large');
    case 'extra_large':
      return rate(pricing, 'volume.custom.extraLarge');
    default:
      return rate(pricing, 'volume.custom.medium');
  }
}

/** Three decimals is ~1 litre — below any resolution the pricing model uses. */
function round3Volume(n) {
  return Math.round(n * 1000) / 1000;
}

export function computeMoveVolume(counts, customItems, catalog, pricing) {
  const byId = new Map(catalog.map((i) => [i.itemId, i]));

  let catalogVolumeM3 = 0;
  for (const [itemId, qty] of Object.entries(counts)) {
    if (!Number.isFinite(qty) || qty <= 0) continue;
    const def = byId.get(itemId);
    if (!def) continue;
    catalogVolumeM3 += itemVolumeM3(def) * qty;
  }

  let customVolumeM3 = 0;
  for (const ci of customItems) {
    if (!Number.isFinite(ci.quantity) || ci.quantity <= 0) continue;
    customVolumeM3 += customItemVolumeM3(ci.approxSize, pricing) * ci.quantity;
  }

  const rawVolumeM3 = catalogVolumeM3 + customVolumeM3;
  const packingFactor = rate(pricing, 'volume.packingFactor');

  return {
    catalogVolumeM3: round3Volume(catalogVolumeM3),
    customVolumeM3: round3Volume(customVolumeM3),
    rawVolumeM3: round3Volume(rawVolumeM3),
    loadedVolumeM3: round3Volume(rawVolumeM3 * packingFactor),
  };
}

// ── Tier classifier (mirror of lib/classify-move.ts) ───────────────────────

export const MOVE_TYPE_ORDER = { light: 0, regular: 1, premium: 2 };

const CUSTOM_SIZE_POINTS = { small: 2, medium: 5, large: 10, extra_large: 18 };
export const CUSTOM_SIZE_M3 = { small: 0.1, medium: 0.5, large: 1.5, extra_large: 3 };

// `maxM3` is LOADED volume (raw bounding-box m³ × packingFactor), on the scale
// of the vehicle each tier is sold with: small van 10, medium truck 25.
export const DEFAULT_CLASSIFY_THRESHOLDS = {
  light: { maxPoints: 25, maxWeightKg: 200, maxItems: 15, maxM3: 10 },
  regular: { maxPoints: 80, maxWeightKg: 800, maxItems: 40, maxM3: 25 },
  packingFactor: 1.35,
};

/** The higher of two tiers — the tier a server prices at (crew master D5). */
export function enforcedTier(a, b) {
  return MOVE_TYPE_ORDER[b] > MOVE_TYPE_ORDER[a] ? b : a;
}

/**
 * Thresholds from a `pricing_config` override map (`classify.*` and
 * `volume.packingFactor`); a missing key keeps its default.
 */
export function thresholdsFromConfig(config) {
  const read = (tier, field) => {
    const v = config?.[`classify.${tier}.${field}`];
    return typeof v === 'number' && Number.isFinite(v) ? v : DEFAULT_CLASSIFY_THRESHOLDS[tier][field];
  };
  const limits = (tier) => ({
    maxPoints: read(tier, 'maxPoints'),
    maxWeightKg: read(tier, 'maxWeightKg'),
    maxItems: read(tier, 'maxItems'),
    maxM3: read(tier, 'maxM3'),
  });
  const pf = config?.['volume.packingFactor'];
  return {
    light: limits('light'),
    regular: limits('regular'),
    packingFactor: typeof pf === 'number' && Number.isFinite(pf) ? pf : DEFAULT_CLASSIFY_THRESHOLDS.packingFactor,
  };
}

function exceedsLimits(limits, points, weightKg, items, m3) {
  return (
    points > limits.maxPoints ||
    weightKg > limits.maxWeightKg ||
    items > limits.maxItems ||
    m3 > limits.maxM3
  );
}

/**
 * Same decision as the app's `classifyMove` (points, weight, item count and
 * loaded m³ = bounding-box m³ × packingFactor against the thresholds, then the
 * per-item `moveTypeMinimum` floor). Quantities are coerced with `Number` and anything non-finite or ≤ 0
 * is skipped, so a row read off the wire cannot concatenate strings.
 */
export function classifyMove(counts, customItems, catalog, currentType, thresholds = DEFAULT_CLASSIFY_THRESHOLDS) {
  const byId = new Map((catalog ?? []).map((i) => [i.itemId, i]));
  const current = MOVE_TYPE_ORDER[currentType] === undefined ? 'light' : currentType;

  let totalPoints = 0;
  let totalWeightKg = 0;
  let totalItems = 0;
  let totalVolumeM3 = 0;
  let highestMinType = 'light';
  const warnings = [];

  for (const [itemId, raw] of Object.entries(counts ?? {})) {
    const qty = Number(raw);
    if (!Number.isFinite(qty) || qty <= 0) continue;
    const def = byId.get(itemId);
    if (!def) continue;
    totalPoints += def.moveClassificationWeight * qty;
    totalWeightKg += def.weightKg * qty;
    totalItems += qty;
    const unitM3 = (def.widthCm * def.heightCm * def.depthCm) / 1_000_000;
    if (Number.isFinite(unitM3) && unitM3 > 0) totalVolumeM3 += unitM3 * qty;
    const min = MOVE_TYPE_ORDER[def.moveTypeMinimum] === undefined ? 'light' : def.moveTypeMinimum;
    if (MOVE_TYPE_ORDER[min] > MOVE_TYPE_ORDER[highestMinType]) highestMinType = min;
    if (MOVE_TYPE_ORDER[min] > MOVE_TYPE_ORDER[current]) {
      warnings.push({ itemId: def.itemId, itemName: def.name, minType: min });
    }
  }

  for (const ci of customItems ?? []) {
    const qty = Number(ci?.quantity);
    if (!Number.isFinite(qty) || qty <= 0) continue;
    totalPoints += (CUSTOM_SIZE_POINTS[ci.approxSize] ?? CUSTOM_SIZE_POINTS.medium) * qty;
    totalWeightKg += ci.approxWeight * qty;
    totalItems += qty;
    totalVolumeM3 += (CUSTOM_SIZE_M3[ci.approxSize] ?? CUSTOM_SIZE_M3.medium) * qty;
  }

  totalVolumeM3 = Math.round(totalVolumeM3 * 1e6) / 1e6;
  // Three decimals, like the engine's loaded volume (lib/move-volume.ts).
  const loadedVolumeM3 = Math.round(totalVolumeM3 * thresholds.packingFactor * 1000) / 1000;

  let recommendedType = 'light';
  if (exceedsLimits(thresholds.regular, totalPoints, totalWeightKg, totalItems, loadedVolumeM3)) {
    recommendedType = 'premium';
  } else if (exceedsLimits(thresholds.light, totalPoints, totalWeightKg, totalItems, loadedVolumeM3)) {
    recommendedType = 'regular';
  }
  if (MOVE_TYPE_ORDER[highestMinType] > MOVE_TYPE_ORDER[recommendedType]) recommendedType = highestMinType;

  const requiresUpgrade = MOVE_TYPE_ORDER[recommendedType] > MOVE_TYPE_ORDER[current];
  return {
    recommendedType,
    totalPoints,
    totalWeightKg,
    totalItems,
    totalVolumeM3,
    loadedVolumeM3,
    warnings,
    requiresUpgrade,
    upgradeTo: requiresUpgrade ? recommendedType : undefined,
  };
}

export const MIN_DECLARED_CAPACITY_M3 = 1;
export const MAX_DECLARED_CAPACITY_M3 = 120;

export function declaredCapacityM3(vehicleCapacity) {
  if (vehicleCapacity === null || vehicleCapacity === undefined) return null;
  const n = typeof vehicleCapacity === 'number' ? vehicleCapacity : parseFloat(String(vehicleCapacity));
  if (!Number.isFinite(n)) return null;
  if (n < MIN_DECLARED_CAPACITY_M3 || n > MAX_DECLARED_CAPACITY_M3) return null;
  return n;
}

export function vehicleCapacityM3(vehicleType, pricing) {
  switch (vehicleType) {
    case 'small_van':
      return rate(pricing, 'capacityM3.small_van');
    case 'medium_truck':
      return rate(pricing, 'capacityM3.medium_truck');
    case 'large_truck':
      return rate(pricing, 'capacityM3.large_truck');
    default:
      return rate(pricing, 'capacityM3.small_van');
  }
}

export function moverCapacityM3(mover, pricing) {
  const declared = declaredCapacityM3(mover.vehicleCapacity);
  if (declared !== null) return declared;
  return vehicleCapacityM3(mover.vehicleType, pricing);
}

export function moverFitsLoad(loadedVolumeM3, mover, pricing) {
  if (!Number.isFinite(loadedVolumeM3) || loadedVolumeM3 <= 0) return true;
  return loadedVolumeM3 <= moverCapacityM3(mover, pricing);
}

export function fitsVehicle(loadedVolumeM3, vehicleType, pricing) {
  if (!Number.isFinite(loadedVolumeM3) || loadedVolumeM3 <= 0) return true;
  return loadedVolumeM3 <= vehicleCapacityM3(vehicleType, pricing);
}

// ── Row readers (function-side only; the TS engine takes parsed shapes) ────

// The basket wire contract (inventory parity plan, "Basket wire format"):
//   inventoryItems = JSON `{ itemId: int > 0 }`
//   customItems    = string[] of JSON `{ id, name, quantity: int ≥ 1,
//                    approxSize: small|medium|large|extra_large, approxWeight: kg > 0 }`
// Rows written before that contract (web moves with free-text sizes, "45 kg"
// weights, string counts, zero counts, missing quantities) are normalised here,
// so every function that reads a basket — through these readers or `basket.js`
// — prices, classifies and gates it the same way. The web's
// `src/lib/basket-server.ts` is the identical port (shared fixture
// `basket-wire.json`).

/** Weight assumed for a custom item whose weight is missing or unreadable (kg per unit). */
export const DEFAULT_CUSTOM_ITEM_WEIGHT_KG = 20;

const CUSTOM_SIZE_BANDS = ['small', 'medium', 'large', 'extra_large'];

/** Free text → a size band; anything unrecognised reads as `medium` (web `normalizeCustomSize`). */
export function normalizeCustomSize(raw) {
  if (typeof raw !== 'string') return 'medium';
  const s = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (CUSTOM_SIZE_BANDS.includes(s)) return s;
  if (s === 'xl' || s === 'xxl' || s === 'extralarge' || s === 'huge') return 'extra_large';
  if (s === 's' || s === 'xs' || s === 'tiny') return 'small';
  if (s === 'l' || s === 'big') return 'large';
  return 'medium';
}

/** `45`, `"45"`, `"45 kg"`, `"4,5"` → kg; missing, unreadable or ≤ 0 → `DEFAULT_CUSTOM_ITEM_WEIGHT_KG`. */
export function normalizeCustomWeightKg(raw) {
  const n = typeof raw === 'number' ? raw : parseFloat(String(raw ?? '').replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_CUSTOM_ITEM_WEIGHT_KG;
}

/**
 * One custom item in the contract shape, or null when it does not count: not
 * an object, or a quantity below 1 after flooring. A MISSING quantity is 1 (a
 * legacy row that listed the item meant one of it).
 */
export function normalizeCustomItem(raw, index) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const q = raw.quantity === undefined || raw.quantity === null || raw.quantity === '' ? 1 : Number(raw.quantity);
  const quantity = Number.isFinite(q) ? Math.floor(q) : 0;
  if (quantity < 1) return null;
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : `custom_${(index ?? 0) + 1}`,
    name: typeof raw.name === 'string' ? raw.name : '',
    quantity,
    approxSize: normalizeCustomSize(raw.approxSize),
    approxWeight: normalizeCustomWeightKg(raw.approxWeight ?? raw.estimatedWeightKg),
  };
}

function parseJsonMaybe(value) {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return null;
  }
}

/**
 * `moves.inventoryItems` (a JSON object string, or already an object) →
 * `{ itemId: int ≥ 1 }`: numeric strings are read, counts are floored, and
 * zero / negative / unreadable counts are dropped.
 */
export function parseInventory(raw) {
  const parsed = parseJsonMaybe(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const out = {};
  for (const [itemId, value] of Object.entries(parsed)) {
    const n = typeof value === 'number' ? value : Number(value);
    const qty = Number.isFinite(n) ? Math.floor(n) : 0;
    if (qty >= 1) out[itemId] = qty;
  }
  return out;
}

/** `moves.customItems` (an array of JSON strings or objects, or a JSON array string) → normalised items. */
export function parseCustomItems(raw) {
  const list = Array.isArray(raw) ? raw : parseJsonMaybe(raw);
  if (!Array.isArray(list)) return [];
  const out = [];
  list.forEach((entry, index) => {
    // An unparseable entry is skipped rather than failing the whole quote.
    const item = normalizeCustomItem(parseJsonMaybe(entry), index);
    if (item) out.push(item);
  });
  return out;
}

/** Loaded volume straight off a `moves` row's raw columns. */
export function loadedVolumeM3(inventoryItems, customItems, catalog, pricing) {
  return computeMoveVolume(parseInventory(inventoryItems), parseCustomItems(customItems), catalog, pricing)
    .loadedVolumeM3;
}

// ── Vocabulary (mirror of lib/pricing-engine.ts) ───────────────────────────

export const SERVICE_TIERS = ['light', 'regular', 'premium'];
export const VEHICLE_BY_RANK = ['small_van', 'medium_truck', 'large_truck'];
export const VEHICLE_RANK = { small_van: 0, medium_truck: 1, large_truck: 2 };
export const TIER_DISPLAY_KEY = {
  light: 'booking:moveType.light.short',
  regular: 'booking:moveType.regular.short',
  premium: 'booking:moveType.premium.short',
};

export function isVehicleClass(v) {
  return v === 'small_van' || v === 'medium_truck' || v === 'large_truck';
}

export function isServiceTier(v) {
  return v === 'light' || v === 'regular' || v === 'premium';
}

// ── Currency (mirror of lib/currency.ts; plan currency/0) ──────────────────

export const CURRENCY_CODES = ['EUR', 'GBP', 'PLN', 'CHF', 'USD', 'GHS'];
export const DEFAULT_CURRENCY = 'EUR';

export function isCurrencyCode(v) {
  return typeof v === 'string' && CURRENCY_CODES.includes(v);
}

export function normalizeCurrency(v) {
  const up = typeof v === 'string' ? v.trim().toUpperCase() : '';
  return isCurrencyCode(up) ? up : DEFAULT_CURRENCY;
}

export class PricingReconcileError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PricingReconcileError';
  }
}

// ── Money helpers (integer cents) ──────────────────────────────────────────

function roundHalfUp(n) {
  return Math.sign(n) * Math.round(Math.abs(n)) || 0;
}

function cents(eurValue) {
  return Number.isFinite(eurValue) ? roundHalfUp(eurValue * 100) : 0;
}

function eur(c) {
  return c / 100;
}

function nonNegative(n) {
  const v = typeof n === 'number' ? n : Number(n);
  return Number.isFinite(v) && v > 0 ? v : 0;
}

function round2(n) {
  return roundHalfUp(n * 100) / 100;
}

function round3(n) {
  return roundHalfUp(n * 1000) / 1000;
}

// ── Rate reading with a trace ──────────────────────────────────────────────

class RateTrace {
  constructor(config) {
    this.config = config;
    this.used = {};
  }

  get(key) {
    const v = rate(this.config, key);
    this.used[key] = v;
    return v;
  }

  maybe(key) {
    const v = rateOrNull(this.config, key);
    if (v !== null) this.used[key] = v;
    return v;
  }
}

function tierKey(tier, field) {
  return `tier.${tier}.${field}`;
}

// ── Item profile ───────────────────────────────────────────────────────────

const CUSTOM_PRICE_KEY = {
  small: 'items.custom.small',
  medium: 'items.custom.medium',
  large: 'items.custom.large',
  extra_large: 'items.custom.extraLarge',
};

const CUSTOM_VOLUME_KEY = {
  small: 'volume.custom.small',
  medium: 'volume.custom.medium',
  large: 'volume.custom.large',
  extra_large: 'volume.custom.extraLarge',
};

function basketProfile(basket, catalog, trace) {
  const byId = new Map(catalog.map((i) => [i.itemId, i]));
  const out = {
    itemCount: 0,
    weightKg: 0,
    maxItemCrew: 1,
    itemLines: [],
    itemsCents: 0,
    unpricedItemIds: [],
    unknownItemIds: [],
  };

  const ids = Object.keys(basket.counts ?? {}).sort();
  for (const itemId of ids) {
    // Same tolerance as `computeMoveVolume`: only a finite positive NUMBER
    // counts, so items, weight, crew and volume always agree on the basket.
    const rawQty = basket.counts[itemId];
    const qty = typeof rawQty === 'number' && Number.isFinite(rawQty) && rawQty > 0 ? rawQty : 0;
    if (qty <= 0) continue;
    const def = byId.get(itemId);
    if (!def) {
      out.unknownItemIds.push(itemId);
      continue;
    }
    out.itemCount += qty;
    out.weightKg += nonNegative(def.weightKg) * qty;
    const crew = Number(def.requiredCrew);
    if (Number.isFinite(crew) && crew > out.maxItemCrew) out.maxItemCrew = Math.floor(crew);

    const unit = def.unitPriceEur;
    const unitEur = typeof unit === 'number' && Number.isFinite(unit) && unit >= 0 ? unit : null;
    if (unitEur === null) out.unpricedItemIds.push(itemId);
    const lineCents = unitEur === null ? 0 : roundHalfUp(qty * unitEur * 100);
    out.itemsCents += lineCents;
    out.itemLines.push({ key: itemId, qty, unitEur: unitEur ?? 0, amountEur: eur(lineCents) });
  }

  for (const ci of basket.customItems ?? []) {
    const qty = typeof ci.quantity === 'number' && Number.isFinite(ci.quantity) && ci.quantity > 0 ? ci.quantity : 0;
    if (qty <= 0) continue;
    out.itemCount += qty;
    out.weightKg += nonNegative(ci.approxWeight) * qty;
    const key = CUSTOM_PRICE_KEY[ci.approxSize] ?? 'items.custom.medium';
    // `computeMoveVolume` read the matching volume band; record it in the trace.
    trace.get(CUSTOM_VOLUME_KEY[ci.approxSize] ?? 'volume.custom.medium');
    const unitEur = trace.get(key);
    const lineCents = roundHalfUp(qty * unitEur * 100);
    out.itemsCents += lineCents;
    out.itemLines.push({ key: `custom:${ci.approxSize}`, qty, unitEur, amountEur: eur(lineCents) });
  }

  return out;
}

// ── Public helpers (master §6.2) ───────────────────────────────────────────

export function requiredCrewFor(basket, catalog, loadedVolumeM3Value, config) {
  const trace = new RateTrace(config);
  return requiredCrewWith(basketProfile(basket, catalog, trace), loadedVolumeM3Value, trace).crew;
}

function requiredCrewWith(profile, loadedVolumeM3Value, trace) {
  const perMover = trace.get('crew.m3PerMover');
  const max = Math.max(1, Math.floor(trace.get('crew.max')));
  const byVolume = perMover > 0 ? Math.ceil(nonNegative(loadedVolumeM3Value) / perMover) : 1;
  const raw = Math.max(1, byVolume, profile.maxItemCrew);
  return { crew: Math.min(max, raw), capped: raw > max };
}

export function vehicleClassFor(tier, loadedVolumeM3Value, config) {
  return vehicleClassWith(tier, loadedVolumeM3Value, new RateTrace(config));
}

function vehicleClassWith(tier, loadedVolumeM3Value, trace) {
  const minRank = Math.min(2, Math.max(0, Math.floor(trace.get(tierKey(tier, 'minVehicleRank')))));
  const load = nonNegative(loadedVolumeM3Value);
  for (let rank = minRank; rank < VEHICLE_BY_RANK.length; rank++) {
    const cls = VEHICLE_BY_RANK[rank];
    if (load <= trace.get(`capacityM3.${cls}`)) return { vehicleType: cls, fits: true };
  }
  return { vehicleType: 'large_truck', fits: false };
}

export function billableHoursFor(tier, loadedVolumeM3Value, crew, durationSeconds, config) {
  return billableHoursWith(tier, loadedVolumeM3Value, crew, durationSeconds, new RateTrace(config));
}

function billableHoursWith(tier, loadedVolumeM3Value, crew, durationSeconds, trace) {
  const minimum = Math.max(0, trace.get(tierKey(tier, 'minimumHours')));
  const handling = (nonNegative(loadedVolumeM3Value) * trace.get('handling.hoursPerM3')) / Math.max(1, crew);
  const transit = nonNegative(durationSeconds) / 3600;
  const quarters = Math.ceil(Math.round((handling + transit) * 4 * 1e6) / 1e6);
  return Math.max(minimum, quarters / 4);
}

function extraHelpersFor(requested, trace) {
  const wanted = Math.floor(nonNegative(requested));
  if (wanted <= 0) return 0;
  const max = Math.max(0, Math.floor(trace.get('crew.maxExtraHelpers')));
  return Math.min(wanted, max);
}

export function suggestedUnitPriceEur(item, config) {
  const w = nonNegative(item.widthCm);
  const h = nonNegative(item.heightCm);
  const d = nonNegative(item.depthCm);
  const volumeM3 = (w * h * d) / 1_000_000;
  const value =
    nonNegative(item.weightKg) * rate(config, 'items.suggest.perKg') +
    volumeM3 * rate(config, 'items.suggest.perM3');
  return round2(value);
}

// ── Travel to pickup (plan pricing/8) ──────────────────────────────────────

/**
 * The charge for the mover's drive to the pickup address, in cents, and the
 * driving distance it was priced on. Instant moves only. `straightKm` is a
 * straight line; the road factor turns it into a driving distance, the first
 * kilometres are free and the charge is capped. Nothing is read (so nothing
 * enters the rates trace) unless a distance was given.
 */
function approachCharge(
  mode,
  tier,
  straightKm,
  trace,
) {
  const straight = mode === 'instant' ? nonNegative(straightKm) : 0;
  if (!(straight > 0)) return { approachKm: 0, approach: 0 };
  const approachKm = straight * Math.max(1, trace.get('approach.roadFactor'));
  const billableKm = Math.max(0, approachKm - Math.max(0, trace.get('approach.freeKm')));
  const ownRate = trace.get('approach.ratePerKm');
  const perKm = ownRate > 0 ? ownRate : trace.get(tierKey(tier, 'distanceRatePerKm'));
  const approach = Math.min(
    roundHalfUp(billableKm * perKm * 100),
    cents(Math.max(0, trace.get('approach.maxCharge'))),
  );
  return { approachKm, approach };
}

/**
 * The same quote for a mover at another distance from the pickup: only the
 * approach line changes, and every total is recomputed from it. Used when an
 * instant request is offered to a mover other than the one it was priced for
 * (plan pricing/8, option B), so each offer carries the price for that mover.
 *
 * The fee rate, VAT rate and minimum charge are the ones the quote was priced
 * with (`breakdown.rates`); the approach rates come from `config`. The result
 * equals `quoteMove` run again with the new `approachKm`.
 *
 * `vehicleType` (the offered mover's class) reprices the vehicle line too when
 * it differs from the quoted class (master D8): a rebroadcast reaching a mover
 * with another vehicle charges that mover's class, not the first mover's (P6
 * pass 2026-11-29). The result then equals `quoteMove` with that class.
 *
 * `crewSize` (the offered mover's crew, driver included) bills the extra
 * helpers that mover brings, like `repriceForCrew` (BACKLOG 27). Omitted, the
 * helpers stay as quoted.
 */
export function repriceApproach(
  breakdown,
  straightKm,
  config,
  vehicleType,
  crewSize,
) {
  const trace = new RateTrace(config);
  const { approachKm, approach } = approachCharge(breakdown.mode, breakdown.tier, straightKm, trace);
  const used = { ...(breakdown.rates ?? {}) };
  const rateOf = (key) =>
    typeof used[key] === 'number' && Number.isFinite(used[key]) ? used[key] : rate(config, key);

  // A crew size reprices the crew from the full minimum crew, so a short-crew
  // quote (plan crew/3) gets its full labour back first.
  const base = crewSize !== undefined ? withoutShortCrew(breakdown, rateOf) : breakdown;
  const lines = { ...base.lines, approach: eur(approach) };
  let profile = { ...base.profile, approachKm: round3(approachKm) };
  const quotedClass = base.profile.vehicleType;
  if (isVehicleClass(vehicleType) && vehicleType !== quotedClass) {
    const vehicle = cents(
      trace.maybe(`vehicle.charge.${vehicleType}`) ?? trace.get('vehicle.charge.small_van'),
    );
    lines.vehicle = eur(vehicle);
    profile = { ...profile, vehicleType };
    // The quoted class's charge no longer prices anything.
    delete used[`vehicle.charge.${quotedClass}`];
  }
  if (crewSize !== undefined) {
    profile = crewAdjusted(base, profile, lines, crewSize, rateOf);
  }
  return retotal(base, profile, lines, used, trace, rateOf);
}

/**
 * The same quote billed for a mover's crew (BACKLOG 27, plan crew/2): the extra
 * helpers billed are the ones this mover brings beyond the minimum crew, up to
 * the number the client asked for. Only `lines.extraHelpers` changes; totals are
 * recomputed with the quote's own fee, VAT and minimum, like `repriceApproach`.
 * An unknown crew size bills the helpers as asked. Repricing a quote that was
 * already billed for a smaller crew restores the asked-for helpers for a bigger
 * one (never more than asked).
 */
export function repriceForCrew(breakdown, crewSize, config) {
  const trace = new RateTrace(config);
  const used = { ...(breakdown.rates ?? {}) };
  const rateOf = (key) =>
    typeof used[key] === 'number' && Number.isFinite(used[key]) ? used[key] : rate(config, key);
  const full = withoutShortCrew(breakdown, rateOf);
  const lines = { ...full.lines };
  const profile = crewAdjusted(full, { ...full.profile }, lines, crewSize, rateOf);
  return retotal(full, profile, lines, used, trace, rateOf);
}

/**
 * Does a mover's crew meet the minimum crew of a job (the hard gate, BACKLOG 27)?
 * An unknown crew size or minimum passes, like the capacity gate passes an
 * unmeasured load: a profile written before the column existed is not silently
 * excluded.
 */
export function crewMeetsMinimum(crewSize, minimumCrew) {
  if (typeof crewSize !== 'number' || !Number.isFinite(crewSize)) return true;
  if (typeof minimumCrew !== 'number' || !Number.isFinite(minimumCrew)) return true;
  return crewSize >= minimumCrew;
}

/**
 * Extra helpers billed for a mover (owner's decision on BACKLOG 27): the
 * helpers they bring beyond the minimum crew, up to the number asked for. An
 * unknown crew size bills the helpers as asked.
 */
export function billedExtraHelpers(minimumCrew, requested, crewSize) {
  const asked = Math.floor(nonNegative(requested));
  if (typeof crewSize !== 'number' || !Number.isFinite(crewSize)) return asked;
  const spare = Math.floor(crewSize) - Math.floor(nonNegative(minimumCrew));
  return Math.min(asked, Math.max(0, spare));
}

// ── Short-crew fallback (plan crew/3) ─────────────────────────────────────

/**
 * The safety floor of a job (plan crew/3): what the items and the load need,
 * never below one. A crew below it cannot do the move, whatever the price.
 */
export function shortCrewFloor(breakdown) {
  const req = Math.floor(nonNegative(breakdown.profile.requiredCrew));
  return Math.min(Math.max(1, req), Math.max(1, Math.floor(nonNegative(breakdown.profile.crew))));
}

/**
 * The quote billed for a crew of `crewSize` people (driver included), down to
 * the floor (plan crew/3). At or above the minimum crew this is
 * `repriceForCrew`. Below it, the labour line is the labour of the crew that
 * comes (same rate, same billable hours) and a workload premium of
 * `crew.workloadPremiumShare` x one helper's labour x the missing helpers is
 * added for them; extra helpers are not billed. `null` below the floor or for
 * an unknown crew size. Returns { quote, crew, minimumCrew, floorCrew, missing, premium }.
 */
export function repriceShortCrew(breakdown, crewSize, config) {
  if (typeof crewSize !== 'number' || !Number.isFinite(crewSize)) return null;
  const crew = Math.floor(crewSize);
  const minimumCrew = breakdown.profile.crew;
  const floorCrew = shortCrewFloor(breakdown);
  if (crew < floorCrew) return null;
  const full = repriceForCrew(breakdown, crew, config);
  if (crew >= minimumCrew) return { quote: full, crew, minimumCrew, floorCrew, missing: 0, premium: 0 };

  const trace = new RateTrace(config);
  const used = { ...(full.rates ?? {}) };
  const rateOf = (key) =>
    typeof used[key] === 'number' && Number.isFinite(used[key]) ? used[key] : rate(config, key);
  const laborRate = rateOf(tierKey(full.tier, 'laborRatePerHour'));
  const hours = full.profile.billableHours;
  const missing = minimumCrew - crew;
  const helperLabour = roundHalfUp(laborRate * hours * 100);
  const share = Math.min(1, Math.max(0, trace.get('crew.workloadPremiumShare')));
  const premium = roundHalfUp(share * helperLabour * missing);
  const lines = {
    ...full.lines,
    labor: eur(roundHalfUp(crew * laborRate * hours * 100)),
    workloadPremium: eur(premium),
  };
  const profile = { ...full.profile, totalCrew: crew };
  const quote = {
    ...retotal(full, profile, lines, used, trace, rateOf),
    shortCrew: { minimumCrew, crew, premium: eur(premium) },
  };
  return { quote, crew, minimumCrew, floorCrew, missing, premium: eur(premium) };
}

/** `quoteMove`, then `repriceShortCrew` (plan crew/3). `null` below the floor. */
export function shortCrewQuote(input, crewSize, config) {
  return repriceShortCrew(quoteMove(input, config), crewSize, config);
}

/** The same quote with the full minimum crew's labour back and no premium. */
function withoutShortCrew(breakdown, rateOf) {
  if (!breakdown.shortCrew && breakdown.lines.workloadPremium === undefined) return breakdown;
  const out = { ...breakdown };
  delete out.shortCrew;
  const lines = { ...breakdown.lines };
  delete lines.workloadPremium;
  const laborRate = rateOf(tierKey(breakdown.tier, 'laborRatePerHour'));
  lines.labor = eur(roundHalfUp(breakdown.profile.crew * laborRate * breakdown.profile.billableHours * 100));
  out.lines = lines;
  out.profile = { ...breakdown.profile, totalCrew: breakdown.profile.crew + breakdown.profile.extraHelpers };
  return out;
}

function crewAdjusted(breakdown, profile, lines, crewSize, rateOf) {
  const asked =
    typeof breakdown.profile.extraHelpersRequested === 'number'
      ? breakdown.profile.extraHelpersRequested
      : breakdown.profile.extraHelpers;
  const billed = billedExtraHelpers(breakdown.profile.crew, asked, crewSize);
  if (billed === breakdown.profile.extraHelpers && asked === breakdown.profile.extraHelpers) return profile;
  const laborRate = rateOf(tierKey(breakdown.tier, 'laborRatePerHour'));
  lines.extraHelpers = eur(roundHalfUp(billed * laborRate * breakdown.profile.billableHours * 100));
  const next = { ...profile, extraHelpers: billed, totalCrew: breakdown.profile.crew + billed };
  if (billed < asked) next.extraHelpersRequested = asked;
  else delete next.extraHelpersRequested;
  return next;
}

function retotal(breakdown, profile, lines, used, trace, rateOf) {
  const operationalSubtotal = Object.values(lines).reduce((sum, v) => sum + cents(v), 0);
  const adjustedSubtotal = roundHalfUp(operationalSubtotal * breakdown.modeMultiplier);
  const platformFee =
    roundHalfUp(adjustedSubtotal * rateOf('platformFee.rate')) + cents(rateOf('platformFee.fixed'));
  // The discount comes out of the platform fee only (referrals master F1): it
  // is capped at the fee and taken after the floor, so `net + discount −
  // platformFee` (what the mover earns) is the same with or without it.
  // What was asked for is kept when the fee capped it, so a re-price that
  // raises the fee gives the rest of the credit back to the client.
  const discountAsked = cents(nonNegative(breakdown.discountRequested ?? breakdown.discount));
  const discount = Math.min(discountAsked, platformFee);
  const netRaw = adjustedSubtotal + platformFee;
  const floored = Math.max(cents(rateOf('pricing.minimumCharge')), netRaw);
  const net = floored - discount;
  const vat = roundHalfUp(net * breakdown.vatRate);

  const { discountRequested: _asked, ...rest } = breakdown;
  return {
    ...rest,
    ...(discountAsked > discount ? { discountRequested: eur(discountAsked) } : {}),
    profile,
    lines,
    operationalSubtotal: eur(operationalSubtotal),
    modeAdjustment: eur(adjustedSubtotal - operationalSubtotal),
    adjustedSubtotal: eur(adjustedSubtotal),
    platformFee: eur(platformFee),
    discount: eur(discount),
    minimumApplied: floored > netRaw,
    net: eur(net),
    vat: eur(vat),
    total: eur(net + vat),
    rates: sortedRecord({ ...used, ...trace.used }),
  };
}

// ── The quote ──────────────────────────────────────────────────────────────

export function quoteMove(input, config) {
  const trace = new RateTrace(config);
  const tier = isServiceTier(input.tier) ? input.tier : 'light';
  const mode = input.mode === 'instant' ? 'instant' : 'scheduled';
  const distanceKm = nonNegative(input.distanceKm);
  const durationSeconds = nonNegative(input.durationSeconds);
  const basket = {
    counts: input.basket?.counts ?? {},
    customItems: input.basket?.customItems ?? [],
  };
  const catalog = input.catalog ?? [];

  // 1. Item profile.
  const volume = computeMoveVolume(basket.counts, basket.customItems, catalog, config);
  trace.get('volume.packingFactor');
  const profile = basketProfile(basket, catalog, trace);
  const req = requiredCrewWith(profile, volume.loadedVolumeM3, trace);
  const tierCrew = Math.max(1, Math.floor(trace.get(tierKey(tier, 'crew'))));
  const crew = Math.max(tierCrew, req.crew);

  // 2. Vehicle class: the selected mover's, else the smallest that fits.
  let vehicleType;
  let exceedsLargestVehicle = false;
  if (isVehicleClass(input.vehicleType)) {
    vehicleType = input.vehicleType;
  } else {
    const resolved = vehicleClassWith(tier, volume.loadedVolumeM3, trace);
    vehicleType = resolved.vehicleType;
    exceedsLargestVehicle = !resolved.fits;
  }

  // 3. Hours.
  const hours = billableHoursWith(tier, volume.loadedVolumeM3, crew, durationSeconds, trace);

  // 4. Component lines, in cents.
  const base = cents(trace.get(tierKey(tier, 'basePrice')));
  const distance = roundHalfUp(distanceKm * trace.get(tierKey(tier, 'distanceRatePerKm')) * 100);
  const vehicle = cents(
    trace.maybe(`vehicle.charge.${vehicleType}`) ?? trace.get('vehicle.charge.small_van'),
  );
  const laborRate = trace.get(tierKey(tier, 'laborRatePerHour'));
  const labor = roundHalfUp(crew * laborRate * hours * 100);
  const extraHelpersCount = extraHelpersFor(input.extraHelpers, trace);
  const extraHelpers = roundHalfUp(extraHelpersCount * laborRate * hours * 100);
  const items = profile.itemsCents;

  const packingLevel = input.packingLevel ?? 'none';
  const packing =
    cents(trace.get(tierKey(tier, 'packingAllowance'))) +
    cents(trace.maybe(`packing.${packingLevel}`) ?? 0);

  const floorsNoLift = Math.floor(nonNegative(input.floorsNoLift));
  // No Halteverbot fee: arranging a no-parking zone was a service of the
  // platform and is retired like the other additional services (plan
  // device-pass/1 T1). `haltverbotCount` is still accepted and ignored.
  const handling =
    cents(trace.get(tierKey(tier, 'handlingAllowance'))) +
    floorsNoLift * cents(trace.get('access.floorSurchargeNoElevator'));

  // Travel to pickup (plan pricing/8): the mover's drive to the pickup address.
  const { approachKm, approach } = approachCharge(mode, tier, input.approachKm, trace);

  const serviceLines = [];
  let services = 0;
  for (const id of stripRetiredServices(uniqueSorted(input.services))) {
    const unitEur = trace.maybe(`service.${id}`) ?? 0;
    const c = cents(unitEur);
    services += c;
    serviceLines.push({ key: id, amountEur: eur(c) });
  }

  // Storage is retired with the other additional services (plan
  // `legal/6.web-cleanup` W1): it is never priced, whatever the input carries.
  const storage = 0;

  // 5. Totals.
  const operationalSubtotal =
    base + distance + vehicle + labor + extraHelpers + items + packing + handling + approach + services + storage;
  const modeMultiplier = mode === 'instant' ? trace.get(tierKey(tier, 'instantMultiplier')) : 1;
  const adjustedSubtotal = roundHalfUp(operationalSubtotal * modeMultiplier);
  const modeAdjustment = adjustedSubtotal - operationalSubtotal;

  const platformFee =
    roundHalfUp(adjustedSubtotal * trace.get('platformFee.rate')) + cents(trace.get('platformFee.fixed'));
  // The discount (a client credit, referrals plan 5) comes out of the platform
  // fee only: capped at the fee and taken after the minimum charge, so the
  // mover's `net + discount − platformFee` never moves because of it. VAT is
  // charged on the discounted net.
  const discountAsked = cents(nonNegative(input.discountEur));
  const discount = Math.min(discountAsked, platformFee);
  const netRaw = adjustedSubtotal + platformFee;
  const minimum = cents(trace.get('pricing.minimumCharge'));
  const floored = Math.max(minimum, netRaw);
  const net = floored - discount;
  const minimumApplied = floored > netRaw;
  const vatRate = trace.get('tax.vatRate');
  const vat = roundHalfUp(net * vatRate);
  const total = net + vat;

  // 6. Reconcile (master D4).
  const lineSum = base + distance + vehicle + labor + extraHelpers + items + packing + handling + approach + services + storage;
  if (lineSum !== operationalSubtotal) throw new PricingReconcileError('lines ≠ operational subtotal');
  if (operationalSubtotal + modeAdjustment !== adjustedSubtotal) throw new PricingReconcileError('mode adjustment');
  if (Math.max(minimum, adjustedSubtotal + platformFee) - discount !== net || discount > platformFee) throw new PricingReconcileError('net');
  if (net + vat !== total) throw new PricingReconcileError('vat');
  if (![base, distance, vehicle, labor, extraHelpers, items, packing, handling, approach, services, storage, total].every(Number.isInteger)) {
    throw new PricingReconcileError('non-integer cents');
  }

  const countryCode =
    typeof input.countryCode === 'string' && /^[A-Za-z]{2}$/.test(input.countryCode.trim())
      ? input.countryCode.trim().toUpperCase()
      : null;

  return {
    version: 'v3',
    currency: normalizeCurrency(input.currency),
    ...(countryCode ? { countryCode } : {}),
    tier,
    mode,
    profile: {
      itemCount: profile.itemCount,
      loadedVolumeM3: volume.loadedVolumeM3,
      rawVolumeM3: volume.rawVolumeM3,
      weightKg: round3(profile.weightKg),
      requiredCrew: req.crew,
      crew,
      extraHelpers: extraHelpersCount,
      totalCrew: crew + extraHelpersCount,
      approachKm: round3(approachKm),
      vehicleType,
      billableHours: hours,
      distanceKm: round3(distanceKm),
      durationHours: round3(durationSeconds / 3600),
    },
    lines: {
      base: eur(base),
      distance: eur(distance),
      vehicle: eur(vehicle),
      labor: eur(labor),
      extraHelpers: eur(extraHelpers),
      items: eur(items),
      packing: eur(packing),
      handling: eur(handling),
      approach: eur(approach),
      services: eur(services),
      storage: eur(storage),
    },
    operationalSubtotal: eur(operationalSubtotal),
    modeMultiplier,
    modeAdjustment: eur(modeAdjustment),
    adjustedSubtotal: eur(adjustedSubtotal),
    platformFee: eur(platformFee),
    discount: eur(discount),
    ...(discountAsked > discount ? { discountRequested: eur(discountAsked) } : {}),
    minimumApplied,
    net: eur(net),
    vatRate,
    vat: eur(vat),
    total: eur(total),
    serviceLines,
    itemLines: profile.itemLines,
    rates: sortedRecord(trace.used),
    assumptions: {
      unpricedItemIds: profile.unpricedItemIds,
      unknownItemIds: profile.unknownItemIds,
      estimated: true,
    },
    flags: { exceedsLargestVehicle, crewCapped: req.capped },
  };
}

export function quoteForMover(input, mover, config) {
  const quote = quoteMove(
    { ...input, vehicleType: mover.vehicleType ?? null, approachKm: mover.distanceKm ?? input.approachKm },
    config,
  );
  // The minimum crew (tier crew or what the items need, `profile.crew`) is a
  // hard gate; extra helpers are billed only as far as this mover brings them
  // (BACKLOG 27, plan crew/2).
  const eligible = crewMeetsMinimum(mover.crewSize, quote.profile.crew);
  const billed =
    eligible && billedExtraHelpers(quote.profile.crew, quote.profile.extraHelpers, mover.crewSize) < quote.profile.extraHelpers
      ? repriceForCrew(quote, mover.crewSize, config)
      : quote;
  return { quote: billed, eligible, reason: eligible ? 'ok' : 'crew' };
}

// ── Persistence helpers ────────────────────────────────────────────────────

/** JSON with stable key order, for `moves.priceBreakdown`. */
export function serializeBreakdown(b) {
  return JSON.stringify(sortDeep(b));
}

export function parseBreakdown(raw) {
  let value = raw;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    try {
      value = JSON.parse(trimmed);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const b = value;
  if (b.version !== 'v3' || !isCurrencyCode(b.currency)) return null;
  if (!isServiceTier(b.tier) || (b.mode !== 'instant' && b.mode !== 'scheduled')) return null;
  if (!b.lines || typeof b.lines !== 'object' || !b.profile || typeof b.profile !== 'object') return null;
  if (typeof b.total !== 'number' || !Number.isFinite(b.total)) return null;
  const extraHelpers = typeof b.profile.extraHelpers === 'number' ? b.profile.extraHelpers : 0;
  const parsed = {
    ...b,
    lines: {
      ...b.lines,
      extraHelpers: typeof b.lines.extraHelpers === 'number' ? b.lines.extraHelpers : 0,
      approach: typeof b.lines.approach === 'number' ? b.lines.approach : 0,
    },
    profile: {
      ...b.profile,
      extraHelpers,
      approachKm: typeof b.profile.approachKm === 'number' ? b.profile.approachKm : 0,
      totalCrew:
        typeof b.profile.totalCrew === 'number'
          ? b.profile.totalCrew
          : (typeof b.profile.crew === 'number' ? b.profile.crew : 0) + extraHelpers,
      ...(typeof b.profile.extraHelpersRequested === 'number'
        ? { extraHelpersRequested: b.profile.extraHelpersRequested }
        : {}),
    },
    serviceLines: Array.isArray(b.serviceLines) ? b.serviceLines : [],
    itemLines: Array.isArray(b.itemLines) ? b.itemLines : [],
    rates: b.rates && typeof b.rates === 'object' ? b.rates : {},
    assumptions: {
      unpricedItemIds: b.assumptions?.unpricedItemIds ?? [],
      unknownItemIds: b.assumptions?.unknownItemIds ?? [],
      estimated: true,
    },
    flags: {
      exceedsLargestVehicle: !!b.flags?.exceedsLargestVehicle,
      crewCapped: !!b.flags?.crewCapped,
    },
  };
  // A short-crew quote (plan crew/3) keeps its record; anything malformed is dropped.
  const shortCrew = shortCrewOf(b.shortCrew);
  if (shortCrew) parsed.shortCrew = shortCrew;
  else delete parsed.shortCrew;
  return parsed;
}

/** A stored `shortCrew` record when it is well formed, else `null`. */
function shortCrewOf(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (![raw.minimumCrew, raw.crew, raw.premium].every((v) => typeof v === 'number' && Number.isFinite(v))) return null;
  return { minimumCrew: raw.minimumCrew, crew: raw.crew, premium: raw.premium };
}

// ── Move-row → QuoteInput (function-side only) ─────────────────────────────

/**
 * Floors a crew has to climb at one address. `moves.<side>FloorLevel` holds
 * the wizard slug (`ground`, `floor_1` … `floor_4`, `floor_5plus`) on rows the
 * apps wrote, and free text (`"3"`) on older / web rows; both are read. An
 * address with a lift costs nothing. `floor_5plus` is charged as five.
 */
export function floorCount(level) {
  if (level === null || level === undefined) return 0;
  const s = String(level).trim().toLowerCase();
  if (!s || s === 'ground') return 0;
  const slug = /^floor_(\d+)(plus)?$/.exec(s);
  const n = slug ? parseInt(slug[1], 10) : parseInt(s, 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function floorsWithoutLift(level, elevator) {
  return elevator ? 0 : floorCount(level);
}

/**
 * Builds the engine input from a `moves` row (or a merged row + patch). Every
 * function that prices goes through this one reader so `savedraftmove`,
 * `createmove` and `calculateprice` cannot disagree about which column means
 * what. `vehicleType` is the charged class only when it is a known class —
 * free text on the schema, so anything else leaves the engine to pick.
 */
export function quoteInputFromRow(row, catalog, vehicleTypeOverride) {
  const floorsNoLift =
    floorsWithoutLift(row.pickupFloorLevel, row.pickupElevator) +
    floorsWithoutLift(row.dropoffFloorLevel, row.dropoffElevator);
  const haltverbotCount = (row.pickupHaltverbot ? 1 : 0) + (row.dropoffHaltverbot ? 1 : 0);
  const services = Array.isArray(row.additionalServices)
    ? stripRetiredServices(row.additionalServices)
    : [];
  const vehicleCandidate = vehicleTypeOverride ?? row.vehicleType ?? null;
  return {
    tier: isServiceTier(row.moveType) ? row.moveType : 'light',
    mode: row.moveCategory === 'instant' ? 'instant' : 'scheduled',
    distanceKm: nonNegative(row.routeDistanceMeters) / 1000,
    durationSeconds: nonNegative(row.routeDurationSeconds),
    basket: { counts: parseInventory(row.inventoryItems), customItems: parseCustomItems(row.customItems) },
    catalog,
    vehicleType: isVehicleClass(vehicleCandidate) ? vehicleCandidate : null,
    floorsNoLift,
    haltverbotCount,
    packingLevel: typeof row.packingServiceLevel === 'string' ? row.packingServiceLevel : 'none',
    services,
    storageWeeks: nonNegative(row.storageWeeks),
    // The client credit reserved for this move (referrals plan 5), in cents on
    // the row. The engine caps it at the platform fee.
    discountEur: nonNegative(row.discountCents) / 100,
    // Client-added helpers (crew master D2); the engine clamps to crew.maxExtraHelpers.
    extraHelpers: nonNegative(row.extraHelpers),
    // Straight-line distance of the priced mover to the pickup (plan pricing/8),
    // stored in metres (`moves.approachM`) by the function from the mover's own
    // position; never client input.
    approachKm: nonNegative(row.approachM) / 1000,
    // Pickup country (plan wave-2026-10/4 C2) — resolved by the function before
    // quoting and stored on the row; the engine only echoes it on the breakdown.
    countryCode: typeof row.countryCode === 'string' ? row.countryCode : null,
    // The market's currency (plan currency/0), resolved by the function and
    // stored on the row; a row without one is euro.
    currency: typeof row.currency === 'string' ? row.currency : null,
  };
}

/**
 * The five quote columns + the charged class/crew, as written to `moves`; plus
 * the pickup `countryCode` the quote was priced for when the breakdown names one.
 * `crewSize` is the whole crew that turns up (charged crew + extra helpers) and
 * `extraHelpers` the clamped count actually billed (crew master §4).
 */
export function quoteColumns(breakdown, pricedAtIso) {
  return {
    estimatedPrice: breakdown.total,
    priceBreakdown: serializeBreakdown(breakdown),
    pricingVersion: 'v3',
    pricedAt: pricedAtIso,
    currency: normalizeCurrency(breakdown.currency),
    vehicleType: breakdown.profile.vehicleType,
    crewSize: String(breakdown.profile.totalCrew ?? breakdown.profile.crew),
    extraHelpers: breakdown.profile.extraHelpers ?? 0,
    ...(typeof breakdown.countryCode === 'string' && breakdown.countryCode
      ? { countryCode: breakdown.countryCode }
      : {}),
  };
}

// ── Retired services ───────────────────────────────────────────────────────

/**
 * Services that are no longer offered: waste disposal (plan `legal/1.scope-lock`
 * S1) and every other additional service (plan `legal/6.web-cleanup` W1). The
 * platform arranges transport only. A retired id is dropped from every new quote
 * and every new write; a move booked before the change keeps the line and the
 * price it was booked with.
 */
export const RETIRED_SERVICES = [
  'disposal_entsorgung',
  'furniture_disassembly',
  'furniture_assembly',
  'tv_mount_remove',
  'appliance_disconnect',
  'appliance_connect',
  'moveout_cleaning',
  'temporary_storage',
];

export function stripRetiredServices(ids) {
  return (ids ?? []).filter((id) => typeof id === 'string' && !RETIRED_SERVICES.includes(id.trim()));
}

// ── Small utilities ────────────────────────────────────────────────────────

function uniqueSorted(ids) {
  const out = new Set();
  for (const id of ids ?? []) if (typeof id === 'string' && id.trim()) out.add(id.trim());
  return [...out].sort();
}

function sortedRecord(r) {
  const out = {};
  for (const k of Object.keys(r).sort()) out[k] = r[k];
  return out;
}

function sortDeep(v) {
  if (Array.isArray(v)) return v.map(sortDeep);
  if (v && typeof v === 'object') {
    const out = {};
    for (const k of Object.keys(v).sort()) {
      out[k] = sortDeep(v[k]);
    }
    return out;
  }
  return v;
}
