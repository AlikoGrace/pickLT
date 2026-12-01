/**
 * The text to put in a location input when the user picks a Mapbox suggestion.
 *
 * Suggestions carry a `name` ("Adum") and a `fullAddress` built as
 * `full_address ?? place_formatted ?? name`. For a street result `full_address`
 * already contains the name ("12 Hauptstrasse, 10115 Berlin"), but for a
 * locality or POI Mapbox returns no `full_address` and `place_formatted` is
 * only the surrounding *context* ("Kumasi, Ashanti, Ghana") — so using the
 * address alone silently drops which place was chosen. Join the two unless the
 * context already spells the name out.
 */
export function composeAddressLabel(
  name: string | undefined | null,
  address: string | undefined | null,
): string {
  return dedupeLabelSegments(joinNameAndContext(name, address))
}

/**
 * A place label that never says the same thing twice in a row: a segment equal
 * to the one before it is dropped, and a run of trailing segments that repeats
 * the run just before it is dropped (case and spacing ignored). Mapbox can send
 * the country twice ("College of Science, KNUST, Ashanti Region, Ghana, Ghana",
 * device pass 2026-11-30). A name that merely shares a word with a later part
 * of its context ("Ashanti, Kumasi, Ashanti, Ghana") is a different place and
 * is kept. Same rule as the apps' `lib/mapbox.ts`.
 */
export function dedupeLabelSegments(label: string | undefined | null): string {
  const segs: string[] = []
  const keys: string[] = []
  for (const raw of (label ?? '').split(',')) {
    const seg = raw.trim()
    if (!seg) continue
    const key = seg.replace(/\s+/g, ' ').toLowerCase()
    if (keys.length > 0 && keys[keys.length - 1] === key) continue
    segs.push(seg)
    keys.push(key)
  }
  // "…, Ashanti, Ghana, Ashanti, Ghana": the tail repeats the run before it.
  for (let k = Math.floor(keys.length / 2); k >= 2; k--) {
    const tail = keys.slice(-k).join('\u0000')
    const before = keys.slice(-2 * k, -k).join('\u0000')
    if (tail === before) {
      segs.length -= k
      keys.length -= k
      k = Math.floor(keys.length / 2) + 1
    }
  }
  return segs.join(', ')
}

function joinNameAndContext(
  name: string | undefined | null,
  address: string | undefined | null,
): string {
  const placeName = (name ?? '').trim()
  const context = (address ?? '').trim()
  if (!context) return placeName
  if (!placeName) return context
  // Compare on the first segment so "Adum" is not considered present in a
  // context whose *later* parts merely mention a similarly named region.
  const head = context.split(',')[0].trim().toLowerCase()
  if (head === placeName.toLowerCase()) return context
  return `${placeName}, ${context}`
}
