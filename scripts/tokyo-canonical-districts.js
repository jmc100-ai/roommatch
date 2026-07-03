/**
 * Tokyo hotel-search districts — canonical tourist list (15 areas).
 * Product framing: where a visitor would pick a stay, not ward-level geographic coverage.
 */

const { getCuratedNeighborhoodFence } = require("./neighborhood-fence-overrides");

/** @type {Array<{ name: string, bbox?: object, vibe_short: string, vibe_long: string, tags: string[], visitor_type?: string, attributes?: object }>} */
const TOKYO_CANONICAL_DISTRICTS = [
  {
    name: "Shinjuku",
    bbox: { lat_min: 35.674, lat_max: 35.728, lon_min: 139.673, lon_max: 139.745 },
    vibe_short: "Neon towers, nightlife, ramen alleys",
    vibe_long: "Tokyo's dense west-side hub — skyscrapers, izakaya lanes, and late-night energy around the station.",
    tags: ["nightlife", "first-timers", "shopping", "business"],
    visitor_type: "both",
    attributes: { walkability_dining: "excellent", walkability_tourist_spots: "good", green_spaces: "some", skyline_character: "modern high-rise", street_energy: "very lively" },
  },
  {
    name: "Shibuya",
    bbox: { lat_min: 35.642, lat_max: 35.692, lon_min: 139.661, lon_max: 139.723 },
    vibe_short: "Crossing crowds, youth culture, fashion",
    vibe_long: "Iconic scramble crossing, boutique shopping, and creative street culture south of the station.",
    tags: ["first-timers", "shopping", "nightlife", "walkable"],
    visitor_type: "first-timers",
    attributes: { walkability_dining: "excellent", walkability_tourist_spots: "excellent", green_spaces: "minimal", skyline_character: "modern high-rise", street_energy: "very lively" },
  },
  {
    name: "Ginza",
    bbox: { lat_min: 35.663, lat_max: 35.676, lon_min: 139.759, lon_max: 139.772 },
    vibe_short: "Luxury shopping, polished boulevards",
    vibe_long: "Upscale department stores, art galleries, and refined dining on wide tree-lined streets.",
    tags: ["luxury", "shopping", "culture", "walkable"],
    visitor_type: "both",
    attributes: { walkability_dining: "excellent", walkability_tourist_spots: "good", green_spaces: "minimal", skyline_character: "mixed", street_energy: "moderate" },
  },
  {
    name: "Asakusa",
    bbox: { lat_min: 35.711, lat_max: 35.723, lon_min: 139.792, lon_max: 139.805 },
    vibe_short: "Temple district, traditional streets",
    vibe_long: "Senso-ji temple, nakamise shopping street, and old-Tokyo atmosphere along the Sumida.",
    tags: ["first-timers", "culture", "historic", "walkable"],
    visitor_type: "first-timers",
    attributes: { walkability_dining: "good", walkability_tourist_spots: "excellent", green_spaces: "some", skyline_character: "low-rise historic", street_energy: "moderate" },
  },
  {
    name: "Akihabara",
    bbox: { lat_min: 35.667, lat_max: 35.706, lon_min: 139.744, lon_max: 139.783 },
    vibe_short: "Anime, electronics, otaku culture",
    vibe_long: "Neon gadget shops, maid cafés, and pop-culture density around Akiba station — electric even by Tokyo standards.",
    tags: ["first-timers", "shopping", "nightlife", "culture"],
    visitor_type: "first-timers",
    attributes: { walkability_dining: "good", walkability_tourist_spots: "good", green_spaces: "minimal", skyline_character: "mixed", street_energy: "lively" },
  },
  {
    name: "Ueno",
    bbox: { lat_min: 35.692, lat_max: 35.733, lon_min: 139.768, lon_max: 139.808 },
    vibe_short: "Museums, park, shitamachi charm",
    vibe_long: "Ueno Park museums, Ameyoko market bustle, and a classic low-rise Tokyo feel north of the station.",
    tags: ["culture", "first-timers", "walkable", "foodie"],
    visitor_type: "first-timers",
    attributes: { walkability_dining: "excellent", walkability_tourist_spots: "excellent", green_spaces: "lots", skyline_character: "mixed", street_energy: "lively" },
  },
  {
    name: "Ikebukuro",
    bbox: { lat_min: 35.718, lat_max: 35.758, lon_min: 139.693, lon_max: 139.733 },
    vibe_short: "Mega-station, anime, bright retail",
    vibe_long: "One of Tokyo's busiest hubs — department stores, Sunshine City, and strong value hotels away from the core sightseeing loop.",
    tags: ["shopping", "first-timers", "central", "nightlife"],
    visitor_type: "both",
    attributes: { walkability_dining: "excellent", walkability_tourist_spots: "good", green_spaces: "minimal", skyline_character: "modern high-rise", street_energy: "very lively" },
  },
  {
    name: "Tokyo Station Area",
    bbox: { lat_min: 35.642, lat_max: 35.683, lon_min: 139.743, lon_max: 139.782 },
    vibe_short: "Marunouchi, bullet trains, business core",
    vibe_long: "Red-brick station grandeur, Marunouchi office towers, and the easiest base for day trips across Kanto.",
    tags: ["business", "central", "first-timers", "walkable"],
    visitor_type: "both",
    attributes: { walkability_dining: "good", walkability_tourist_spots: "good", green_spaces: "minimal", skyline_character: "modern high-rise", street_energy: "moderate" },
  },
  {
    name: "Akasaka",
    bbox: { lat_min: 35.664, lat_max: 35.678, lon_min: 139.726, lon_max: 139.745 },
    vibe_short: "Embassy district, Roppongi adjacency",
    vibe_long: "Polished dining lanes and mid-rise hotels between Roppongi nightlife and the Imperial Palace fringe.",
    tags: ["luxury", "nightlife", "business", "foodie"],
    visitor_type: "both",
    attributes: { walkability_dining: "excellent", walkability_tourist_spots: "good", green_spaces: "minimal", skyline_character: "modern high-rise", street_energy: "lively" },
  },
  {
    name: "Odaiba",
    bbox: { lat_min: 35.59, lat_max: 35.66, lon_min: 139.74, lon_max: 139.82 },
    vibe_short: "Waterfront, teamLab, bay views",
    vibe_long: "Artificial island resorts, Rainbow Bridge views, and family-friendly attractions on Tokyo Bay.",
    tags: ["family", "first-timers", "culture", "walkable"],
    visitor_type: "first-timers",
    attributes: { walkability_dining: "good", walkability_tourist_spots: "excellent", green_spaces: "some", skyline_character: "modern high-rise", street_energy: "moderate" },
  },
  {
    name: "Ebisu",
    bbox: { lat_min: 35.643, lat_max: 35.683, lon_min: 139.718, lon_max: 139.758 },
    vibe_short: "Craft beer, date-night dining",
    vibe_long: "Stylish low-rise streets between Shibuya and Shinagawa — izakayas, Yebisu Garden Place, and an upscale-local mix.",
    tags: ["foodie", "returning", "nightlife", "walkable"],
    visitor_type: "returning",
    attributes: { walkability_dining: "excellent", walkability_tourist_spots: "limited", green_spaces: "some", skyline_character: "mixed", street_energy: "lively" },
  },
  {
    name: "Shimokitazawa",
    bbox: { lat_min: 35.655, lat_max: 35.672, lon_min: 139.66, lon_max: 139.682 },
    vibe_short: "Vintage shops, indie cafes, bohemian",
    vibe_long: "Small theaters, thrift stores, and cozy coffee spots in a walkable low-rise maze west of Shibuya.",
    tags: ["returning", "artsy", "local", "walkable"],
    visitor_type: "returning",
    attributes: { walkability_dining: "good", walkability_tourist_spots: "limited", green_spaces: "minimal", skyline_character: "low-rise historic", street_energy: "moderate" },
  },
  {
    name: "Yanaka",
    bbox: { lat_min: 35.719, lat_max: 35.732, lon_min: 139.762, lon_max: 139.774 },
    vibe_short: "Old Tokyo lanes, temples, cats",
    vibe_long: "Quiet wooden houses, cemetery paths, and small galleries — a slower, local side of the city.",
    tags: ["returning", "culture", "walkable", "local"],
    visitor_type: "returning",
    attributes: { walkability_dining: "good", walkability_tourist_spots: "good", green_spaces: "some", skyline_character: "low-rise historic", street_energy: "quiet" },
  },
  {
    name: "Tsukiji",
    bbox: { lat_min: 35.659, lat_max: 35.671, lon_min: 139.764, lon_max: 139.778 },
    vibe_short: "Fish market, sushi mornings",
    vibe_long: "Outer market stalls, sushi counters, and waterfront walks near the former inner market site.",
    tags: ["foodie", "first-timers", "walkable", "culture"],
    visitor_type: "first-timers",
    attributes: { walkability_dining: "excellent", walkability_tourist_spots: "good", green_spaces: "minimal", skyline_character: "mixed", street_energy: "moderate" },
  },
  {
    name: "Kichijoji",
    bbox: { lat_min: 35.667, lat_max: 35.707, lon_min: 139.646, lon_max: 139.682 },
    vibe_short: "Inokashira Park, cozy west-side base",
    vibe_long: "Leafy park weekends, Harmonica Alley bars, and a residential favorite for repeat visitors west of the core.",
    tags: ["returning", "green", "local", "walkable"],
    visitor_type: "returning",
    attributes: { walkability_dining: "good", walkability_tourist_spots: "good", green_spaces: "lots", skyline_character: "tree-lined", street_energy: "moderate" },
  },
];

const TOKYO_DISTRICT_NAMES = TOKYO_CANONICAL_DISTRICTS.map((d) => d.name);

/** Replace all Tokyo neighborhood rows with the 15 canonical tourist districts. */
async function rebuildTokyoCanonicalDistricts(db, { log = console.log } = {}) {
  const ng = require("./neighborhood-generator");
  const city = "Tokyo";

  const { error: delErr } = await db.from("neighborhoods").delete().eq("city", city).eq("manual_override", false);
  if (delErr) throw new Error(`delete neighborhoods: ${delErr.message}`);

  const rows = [];
  for (const district of TOKYO_CANONICAL_DISTRICTS) {
    const curated = getCuratedNeighborhoodFence(city, district.name);
    const bbox = curated?.bbox || district.bbox;
    if (!bbox?.lat_min) throw new Error(`missing bbox for ${district.name}`);
    const ring = ng.bboxToOctagonRing(bbox);
    rows.push({
      city,
      name: district.name,
      bbox,
      polygon: { ring },
      vibe_short: district.vibe_short,
      vibe_long: district.vibe_long,
      tags: district.tags,
      visitor_type: district.visitor_type || "both",
      attributes: district.attributes || {},
      hotel_count: 0,
    });
  }

  const { error: upErr } = await db.from("neighborhoods").upsert(rows, { onConflict: "city,name" });
  if (upErr) throw new Error(`upsert districts: ${upErr.message}`);
  log(`  rebuilt ${rows.length} canonical Tokyo tourist districts`);

  await ng.applyCuratedNeighborhoodFences(city, db);
  await ng.refreshHotelCounts(city, db);
  return { hood_count: rows.length, city };
}

/** Overpass + photo pipeline for Tokyo district cards (run after any rebuild). */
async function enrichTokyoDistrictVibes(db, keys = {}, { log = console.log } = {}) {
  const ng = require("./neighborhood-generator");
  const city = "Tokyo";

  for (const district of TOKYO_CANONICAL_DISTRICTS) {
    if (!district.attributes) continue;
    await db
      .from("neighborhoods")
      .update({ attributes: district.attributes })
      .eq("city", city)
      .eq("name", district.name);
  }

  const gemini = keys.geminiKey || process.env.GEMINI_KEY;
  const unsplash = keys.unsplashKey || process.env.UNSPLASH_KEY;
  if (!gemini || !unsplash) {
    log("  skip vibe enrich — GEMINI_KEY and UNSPLASH_KEY required");
    return 0;
  }
  log("  vibe recompute (Overpass + photos)…");
  const n = await ng.recomputeNeighborhoodVibes(
    city,
    db,
    unsplash,
    keys.googlePlacesKey || process.env.GOOGLE_PLACES_KEY || null,
    gemini,
    keys.pexelsKey || process.env.PEXELS_KEY || null,
    keys.flickrKey || process.env.FLICKR_KEY || null,
  );
  log(`  vibe rows updated: ${n}`);
  return n;
}

module.exports = {
  TOKYO_CANONICAL_DISTRICTS,
  TOKYO_DISTRICT_NAMES,
  rebuildTokyoCanonicalDistricts,
  enrichTokyoDistrictVibes,
};
