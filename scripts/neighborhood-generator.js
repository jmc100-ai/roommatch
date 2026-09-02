/**
 * neighborhood-generator.js — shared module
 * Generates neighborhood cards (with Gemini) and Unsplash photos for any indexed city.
 * Imported by both server.js and index-city.js — no circular deps.
 */

const fs = require("fs");
const path = require("path");
const GEMINI_MODEL = "gemini-2.5-flash-lite";
const {
  buildNeighborhoodVibeData,
  fetchOverpassPOIs,
  computeCityMaxCounts,
  bboxAreaKm2,
  ringAreaKm2,
  normalizePolygonRing,
  pointInPolygon,
  bboxFromRing,
  ringCentroid,
  maxRadiusFromCentroidM,
  placeInsideNeighborhoodFence,
  isPlaygroundLikePlaceName,
  isParkLikePlaceName,
  photoSearchCityPhrase,
  ensureCityInPhotoQuery,
} = require("./neighborhood-vibe-data");
const {
  isDegenerateBbox,
  getCuratedNeighborhoodFence,
  bboxSpanLabel,
} = require("./neighborhood-fence-overrides");
const { isInGeoZone } = require("./geo-index-helpers");
const { resolveCityConfig, getMaxNeighborhoodCount } = require("./city-registry");

try {
  // One line per process — confirms which file Node resolved (stale deploy / duplicate path).
  console.log(`[neighborhood-generator] neighborhood-vibe-data → ${require.resolve("./neighborhood-vibe-data")}`);
} catch (e) {
  console.warn("[neighborhood-generator] require.resolve(neighborhood-vibe-data) failed:", e.message);
}

async function triggerUnsplashDownload(unsplashKey, photo) {
  const loc = photo?.links?.download_location;
  if (!unsplashKey || !loc) return;
  try {
    const r = await fetch(loc, { headers: { Authorization: `Client-ID ${unsplashKey}` } });
    if (!r.ok) console.warn(`[unsplash] download ping HTTP ${r.status}`);
  } catch (e) {
    console.warn(`[unsplash] download ping failed: ${e.message}`);
  }
}

function withUnsplashUtm(url) {
  if (!url || typeof url !== "string") return url;
  if (!url.includes("unsplash.com")) return url;
  if (/utm_source=/.test(url)) return url;
  return `${url}${url.includes("?") ? "&" : "?"}utm_source=travelbyvibe&utm_medium=referral`;
}

/** Stored on neighborhoods.photo_credit (JSON). */
function packPhotoCredit(obj) {
  if (!obj) return null;
  const out = {
    source:       obj.source || "unknown",
    photographer: obj.photographer || null,
    profile_url:  obj.profile_url || null,
    query_used:   obj.query_used || null,
  };
  if (obj.license_name) out.license_name = obj.license_name;
  return out;
}

function pickFromAltPoolEntry(alt) {
  if (typeof alt === "string") {
    return { url: alt, photographer: "Contributor", profile_url: null, query_used: "dedup_alt", source: "unknown" };
  }
  return {
    url:            alt.url,
    photographer:   alt.attribution?.photographer || alt.photographer || "Contributor",
    profile_url:    alt.attribution?.profile_url || alt.profile_url || null,
    query_used:     "dedup_alt",
    source:         alt.source || "google_places",
    license_name:   alt.license_name || null,
  };
}

// Canonical Gemini prompt for neighborhood generation
function buildNeighborhoodPrompt(city) {
  const cfg = resolveCityConfig(city);
  if (cfg.displayName === "London" || city === "London") {
    const { buildLondonTouristDistrictPrompt } = require("./london-canonical-districts");
    return buildLondonTouristDistrictPrompt();
  }

  const tier = cfg.tier || "medium";
  let countRange = "8–11";
  let megaChecklist = "";
  if (tier === "mega" || ((cfg.indexCap || 0) >= 3500 && tier !== "small" && tier !== "live")) {
    countRange = "18–24";
    megaChecklist = `
MEGA-CITY CHECKLIST — hotel-search districts a tourist would pick (NOT exhaustive borough coverage):
- Iconic first-timer cores (historic centre, museum districts, riverfront)
- Trendy / local experience areas (café culture, nightlife, markets)
- Business / transit hubs (financial district, major stations)
- Airport or major hub zones when applicable (clear local label, e.g. Heathrow)
Do NOT merge distinct stay choices into vague regions (avoid "East London" catch-alls).`;
  } else if (tier === "large" || (cfg.indexCap || 0) >= 2500) {
    countRange = "12–16";
  }

  return `Act as a local travel expert with deep knowledge of hotel neighborhoods.

For ${city}, return the top ${countRange} distinct areas where travelers typically stay.
${megaChecklist}
Cover ALL of these zone types that exist in the city — do NOT omit any category that applies:
1. Iconic first-timer neighborhoods (historic centre, top cultural district)
2. Trendy / bohemian areas (café culture, art galleries, local dining)
3. Upscale / luxury residential areas
4. Major hotel & business corridors (grand boulevards, financial districts with 4-5 star hotels)
   — these are often NOT residential but ARE major hotel zones; include them (e.g. Paseo de la Reforma
   in Mexico City, Champs-Élysées in Paris, Mayfair in London, Midtown in NYC)
5. Authentic local neighborhoods for returning travelers
6. Airport / transport-hub zones — if the city has a major international airport with a significant
   cluster of hotels nearby, include it as its own area using the local name or a clear label
   (e.g. "Aeropuerto" for Mexico City, "Heathrow Area" for London, "Airport Zone" for generic).
   Airport zones typically have: walkability_dining limited, walkability_tourist_spots limited,
   street_energy moderate, skyline_character mixed, green_spaces minimal, tags: ["business"].
Do NOT bundle two distinct areas into one entry (e.g. "Reforma/Juárez" should be two separate entries).
If a grand boulevard or hotel strip is distinct from the colonia it runs through, list it separately.
Include a mix of areas for first-time visitors AND returning travelers who want to go deeper.

Return ONLY a valid JSON array — no markdown, no explanation, no code fences, just the array.

Each item must follow this exact structure:
{
  "name": "Le Marais",
  "bbox": { "lat_min": 48.851, "lat_max": 48.866, "lon_min": 2.345, "lon_max": 2.365 },
  "polygon": { "ring": [
    { "lat": 48.851, "lng": 2.352 },
    { "lat": 48.854, "lng": 2.345 },
    { "lat": 48.860, "lng": 2.348 },
    { "lat": 48.866, "lng": 2.350 },
    { "lat": 48.865, "lng": 2.365 },
    { "lat": 48.858, "lng": 2.363 },
    { "lat": 48.853, "lng": 2.360 },
    { "lat": 48.851, "lng": 2.352 }
  ]},
  "vibe_short": "Historic, artsy, buzzing café scene",
  "vibe_long": "One of Paris's most atmospheric quarters, Le Marais blends medieval architecture with cutting-edge galleries and some of the city's best falafel. Ideal for first-timers who want to feel immersed in Parisian street life without venturing far from the Louvre.",
  "visitor_type": "first-timers",
  "tags": ["walkable", "historic", "artsy", "first-timers", "culture"],
  "walkability_dining": "excellent",
  "walkability_tourist_spots": "excellent",
  "green_spaces": "some",
  "skyline_character": "low-rise historic",
  "street_energy": "lively"
}

CRITICAL polygon rules — read carefully:
- polygon.ring MUST have at least 6 vertices (plus the repeated closing point = at least 7 points total). A 4-corner rectangle is NEVER acceptable.
- The ring traces the ACTUAL irregular shape of the neighbourhood following real streets, diagonal roads, rivers, rail lines, or park edges — NOT an axis-aligned box.
- Vertices are irregular and at different lat AND lng values — not snapped to a grid.
- The last point in the ring must repeat the first point (closed ring).
- bbox is the minimal axis-aligned box that tightly contains ALL polygon vertices.
- SIZE CONSTRAINT: each neighbourhood polygon must cover 1–12 km² (the area a hotel guest experiences on foot).
  Use the COLONIA / QUARTIER / NEIGHBOURHOOD boundary — NOT the administrative borough or arrondissement boundary.
  A bbox spanning more than ~0.05° in BOTH directions is almost certainly too large (maps an entire borough).
  Exception: linear hotel corridors (grand boulevards, riverfronts) may be elongated — up to ~0.06° long × ~0.02° wide.
  Example bad: Coyoacán alcaldía (0.06° × 0.11° = 65 km²). Example good: Colonia Coyoacán centre (0.027° × 0.030° = ~9 km²).
  Example corridor: Reforma hotel district, Mexico City (0.050° lon × 0.016° lat = ~8 km²) — elongated shape is correct for a boulevard zone.

Field rules:
- bbox: approximate decimal degree bounds (must tightly contain the polygon); lat_min/lat_max/lon_min/lon_max
- polygon.ring: 6–14 vertices (plus closing repeat) tracing the true irregular boundary of the neighbourhood.
  Vertices use "lat" and "lng" (WGS84). Follow real street boundaries, waterways, railway lines, or park edges.
- vibe_short: max 6 words, comma-separated — punchy and vivid (no more than 6 words total)
- vibe_long: exactly 2 sentences — first describes character, second says who it's ideal for
- visitor_type: "first-timers" | "returning" | "both"
  ("first-timers" = dominated by tourist sights and landmarks;
   "returning" = rewards deeper exploration, café culture, local life;
   "both" = broadly appealing to either)
- tags: 3-6 values chosen from this EXACT list (use the exact strings):
    walkable, nightlife, historic, artsy, culture, family,
    luxury, upscale, local, returning, first-timers,
    beachfront, business, quiet, green, nature, central,
    romantic, foodie, shopping
  Tag meanings (pick what genuinely fits):
    local      — authentic neighbourhood feel, away from postcard corners
    returning  — better for repeat visitors, rewards deeper exploration
    first-timers — near major sights or landmarks tourists prioritise
    culture    — notable museums, galleries, or historic monuments density
    upscale    — premium / polished feel (use with luxury)
    central    — well-connected hub, easy transit access to whole city
    luxury     — designer shopping, 5-star hotels, high-end dining
    nightlife  — active bar/club/late-night scene
    green      — leafy streets, parks, notable street canopy
    nature     — significant parks, forests, or waterfront nearby
    quiet      — residential pace, little nightlife, calm streets
    business   — offices, corporate district, conference hotels
    historic   — significant historic architecture or heritage streetscapes
    artsy      — galleries, street art, creative/bohemian atmosphere
    foodie     — exceptional restaurant and café density
    walkable   — very pedestrian-friendly, most things reachable on foot
- walkability_dining: "excellent" | "good" | "limited"
- walkability_tourist_spots: "excellent" | "good" | "limited"
- green_spaces: "lots" | "some" | "minimal"
  (Represents tree-lined street canopy and leafy walkability, NOT just park count.
   "lots" = neighbourhood famously defined by leafy streets, boulevard trees, jacarandas, canopied avenues.
   "some" = a mix of tree-lined and open streets. "minimal" = mostly open/concrete streets.)
- skyline_character: "low-rise historic" | "modern high-rise" | "mixed" | "tree-lined"
- street_energy: "very lively" | "lively" | "moderate" | "quiet"
- photo_queries: object — 2 specific Unsplash search strings per element key.
  Keys must be exactly: parks, restaurants, cafes, street_feel, icon_spots, museums, shops, greenery.
  Each value is an array of 2 strings. Use NAMED real places, streets, or landmarks — NOT
  generic category words. Be specific enough that a photographer would use this as a caption.
  Rules:
  * parks: a named park or garden (e.g. "Parque España Mexico City", "Luxembourg Gardens Paris")
  * restaurants: a well-known local restaurant name or distinctive food street
  * cafes: a well-known local cafe name or a distinctive cafe-lined street
  * street_feel: the most visually distinctive street or visual feature of the neighbourhood
    (e.g. "Roma Norte jacaranda tree lined street", "Montmartre cobblestone steps")
  * icon_spots: the defining landmark, tower, or square (e.g. "Torre Mayor Polanco skyline",
    "Sacré-Cœur Montmartre", "Eiffel Tower 7th arrondissement")
  * museums: a specific museum name (e.g. "Musée d'Orsay Paris", "Museo Frida Kahlo Coyoacan")
  * shops: a specific shopping street, market, or boutique area
  * greenery: the most photogenic tree-lined street, leafy boulevard, or canopied avenue
    (e.g. "Roma Norte jacaranda avenue", "Paseo de la Reforma tree-lined boulevard",
    "Champs-Elysées tree-lined Paris", "Avenue Montaigne Paris")
  Example for Roma Norte, Mexico City:
  "photo_queries": {
    "parks": ["Parque España Mexico City", "Parque Luis Cabrera Roma Norte"],
    "restaurants": ["Contramar restaurant Mexico City", "Roma Norte outdoor terrace dining"],
    "cafes": ["Panaderia Rosetta Mexico City", "independent cafe Roma Norte street"],
    "street_feel": ["Roma Norte jacaranda tree lined street", "Colonia Roma art deco boulevard"],
    "icon_spots": ["Fuente de la Cibeles Mexico City", "Roma Norte art nouveau facade"],
    "museums": ["Museo del Objeto del Objeto Mexico City", "Casa Lamm Roma Norte"],
    "shops": ["vintage shops Colonia Roma", "design boutique Roma Norte"],
    "greenery": ["Roma Norte jacaranda tree lined avenue", "Colonia Roma leafy boulevard"]
  }`;
}

/** Second-pass prompt: fill gaps from orphan hotel clusters (coverage audit). */
function buildSupplementalNeighborhoodPrompt(city, cfg, clusters, existingNames) {
  const clusterLines = clusters
    .map(
      (c, i) =>
        `Cluster ${i + 1}: ~${c.hotel_count} indexed hotels; centroid ${c.centroid.lat.toFixed(4)}, ${c.centroid.lng.toFixed(4)}; ` +
        `bbox lat ${c.bbox.lat_min.toFixed(3)}–${c.bbox.lat_max.toFixed(3)}, lon ${c.bbox.lon_min.toFixed(3)}–${c.bbox.lon_max.toFixed(3)}`,
    )
    .join("\n");

  return `Act as a local travel expert. ${city} already has these stay areas — do NOT duplicate names or overlap them heavily:
${existingNames.join(", ")}

We still have dense hotel clusters OUTSIDE those fences. Add 3–6 NEW neighborhood entries (JSON array only) covering:
${clusterLines}

Use the same JSON schema as a primary neighborhood list (name, bbox, polygon.ring with ≥6 vertices, vibe fields, tags, photo_queries).
Polygons must fully cover each cluster bbox (slightly expanded). Bboxes must tightly contain polygons.
Return ONLY a valid JSON array — no markdown, no explanation.`;
}

async function callGemini(prompt, geminiKey, retries = 12) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${geminiKey}`;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.3, maxOutputTokens: 8192 },
        }),
        signal: AbortSignal.timeout(120000),
      });
      if (res.status === 429 || res.status === 503) {
        if (attempt >= retries) throw new Error(`Gemini API error: ${res.status}`);
        const delay = Math.min(180000, 5000 * (attempt + 1) ** 2);
        console.warn(`[neighborhood-generator] Gemini ${res.status} — retry ${attempt + 1}/${retries} in ${Math.round(delay / 1000)}s`);
        await new Promise((r) => setTimeout(r, delay));
        continue;
      }
      if (!res.ok) throw new Error(`Gemini API error: ${res.status}`);
      const data = await res.json();
      return data.candidates?.[0]?.content?.parts?.[0]?.text || "";
    } catch (e) {
      if (attempt >= retries || !/429|503|timeout|fetch/i.test(e.message)) throw e;
      const delay = Math.min(180000, 5000 * (attempt + 1) ** 2);
      console.warn(`[neighborhood-generator] Gemini error — retry ${attempt + 1}/${retries} in ${Math.round(delay / 1000)}s: ${e.message}`);
      await new Promise((r) => setTimeout(r, delay));
    }
  }
  throw new Error("Gemini API error: exhausted retries");
}

// Visual keywords extracted from vibe_short — skip filler words, keep concrete nouns/adjectives
function vibeVisualTerms(vibeShort = "", maxWords = 3) {
  const stop = new Set(["with","and","the","for","its","feel","that","this","from","very","also","area","lots","some","many","has"]);
  return (vibeShort || "")
    .replace(/[,;]/g, " ")
    .split(/\s+/)
    .map(w => w.toLowerCase().replace(/[^a-z]/g, ""))
    .filter(w => w.length > 3 && !stop.has(w))
    .slice(0, maxWords)
    .join(" ");
}

// Map neighbourhood tags to concrete visual search terms Unsplash responds well to
const TAG_VISUAL = {
  walkable:   "pedestrian street promenade",
  artsy:      "street art mural gallery",
  historic:      "historic architecture buildings",
  green:         "urban park trees grass",
  nature:        "nature park forest greenery",
  foodie:        "restaurant terrace outdoor dining",
  nightlife:     "bar nightlife neon",
  shopping:      "boutique shops street",
  romantic:      "romantic cobblestone evening",
  luxury:        "luxury upscale elegant",
  upscale:       "upscale polished neighborhood street",
  quiet:         "quiet residential street",
  local:         "local market street life",
  "local-feel":  "local market street life", // legacy alias — keep for old DB rows
  returning:     "local neighbourhood everyday life",
  "first-timers":"landmark tourist sights city",
  culture:       "museum gallery cultural building",
  central:       "city centre transit hub urban",
  // Avoid "playground" — Unsplash skews to play structures, not leafy parks.
  family:        "family friendly walkable neighborhood",
  business:      "modern office district",
  beachfront:    "beach waterfront seaside",
};

const PLACES_SEARCH_TEXT_URL = "https://places.googleapis.com/v1/places:searchText";
const PLACES_NEARBY_URL      = "https://places.googleapis.com/v1/places:searchNearby";
const PLACES_MEDIA_BASE      = "https://places.googleapis.com/v1";

// Types used for hero photo nearby search — prefer landmark/attraction photos
// over generic businesses so the hero actually shows the neighbourhood character.
const HERO_NEARBY_TYPES = [
  ["tourist_attraction", "historical_landmark"],  // landmarks first
  ["park", "national_park"],                       // parks as second pass
];

/**
 * fetchPlacesPhotoUrl — fetch the actual image URL for a Places photo reference.
 * Returns null on failure.
 */
async function fetchPlacesPhotoUrl(photoName, placesKey, maxWidth = 1400) {
  try {
    const res = await fetch(
      `${PLACES_MEDIA_BASE}/${photoName}/media?maxWidthPx=${maxWidth}&skipHttpRedirect=true`,
      { headers: { "X-Goog-Api-Key": placesKey }, signal: AbortSignal.timeout(10000) }
    );
    if (!res.ok) return null;
    const data = await res.json();
    return data.photoUri || null;
  } catch { return null; }
}

/**
 * fetchGooglePlacesHeroPhoto — two-strategy approach:
 *
 * Strategy 1 (preferred): nearby search inside the neighbourhood bbox for
 *   tourist_attraction / historical_landmark types, ranked by popularity.
 *   This returns photos of the actual monuments, plazas, parks in that area.
 *
 * Strategy 2 (fallback): text search for "{name}, {city}" — used when there
 *   is no bbox or strategy 1 yields no photos.
 */
async function fetchGooglePlacesHeroPhoto(name, city, bbox, placesKey, polygonRing = null) {
  if (!placesKey) return null;
  const simpleName = name.replace(/\s*\([^)]*\)/g, "").trim();
  const poly = polygonRing?.length >= 4 ? polygonRing : null;

  // ── Strategy 1: nearby landmark search within bbox ─────────────────────────
  if (bbox?.lat_min != null) {
    const center = poly ? ringCentroid(poly) : null;
    const centerLat = center ? center.lat : (bbox.lat_min + bbox.lat_max) / 2;
    const centerLng = center ? center.lng : (bbox.lon_min + bbox.lon_max) / 2;
    const radiusM = poly
      ? Math.min(2000, maxRadiusFromCentroidM(poly))
      : Math.min(2000, Math.round(
          Math.sqrt((bbox.lat_max - bbox.lat_min) ** 2 + (bbox.lon_max - bbox.lon_min) ** 2) * 111000 / 2
        ));

    for (const types of HERO_NEARBY_TYPES) {
      try {
        const res = await fetch(PLACES_NEARBY_URL, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Goog-Api-Key": placesKey,
            "X-Goog-FieldMask": "places.id,places.displayName,places.location,places.photos",
          },
          body: JSON.stringify({
            includedTypes: types,
            maxResultCount: 10,
            rankPreference: "POPULARITY",
            locationRestriction: {
              circle: { center: { latitude: centerLat, longitude: centerLng }, radius: radiusM },
            },
          }),
          signal: AbortSignal.timeout(12000),
        });
        if (!res.ok) continue;
        const data = await res.json();

        for (const place of (data.places || [])) {
          if (!place.photos?.length) continue;
          const plat = place.location?.latitude;
          const plng = place.location?.longitude;
          if (!Number.isFinite(plat) || !Number.isFinite(plng)) continue;
          if (!placeInsideNeighborhoodFence(plat, plng, bbox, poly)) continue;
          if (isPlaygroundLikePlaceName(place.displayName?.text)) continue;
          // For park pass: also require the name to actually look like a green space.
          if (types.includes("park") && !isParkLikePlaceName(place.displayName?.text)) continue;
          const photoUrl = await fetchPlacesPhotoUrl(place.photos[0].name, placesKey);
          if (!photoUrl) continue;
          const attr = place.photos[0].authorAttributions?.[0];
          console.log(`[photos] Google Places hero (nearby ${types[0]}) for ${name}: ${place.displayName?.text}`);
          return {
            url:          photoUrl,
            photographer: attr?.displayName || "Google Maps contributor",
            profile_url:  attr?.uri || null,
            query_used:   `google_places_nearby:${place.displayName?.text}`,
            source:       "google_places",
          };
        }
      } catch { continue; }
    }
  }

  // ── Strategy 2: text search fallback ──────────────────────────────────────
  for (const textQuery of [`${simpleName}, ${city}`, simpleName]) {
    try {
      const res = await fetch(PLACES_SEARCH_TEXT_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Goog-Api-Key": placesKey,
          "X-Goog-FieldMask": "places.id,places.displayName,places.location,places.photos",
        },
        body: JSON.stringify({ textQuery, maxResultCount: 5 }),
        signal: AbortSignal.timeout(12000),
      });
      if (!res.ok) continue;
      const data = await res.json();
      for (const place of (data.places || [])) {
        if (!place.photos?.length) continue;
        const plat = place.location?.latitude;
        const plng = place.location?.longitude;
        if (bbox?.lat_min != null && (!Number.isFinite(plat) || !Number.isFinite(plng) ||
            !placeInsideNeighborhoodFence(plat, plng, bbox, poly))) {
          continue;
        }
        const photoUrl = await fetchPlacesPhotoUrl(place.photos[0].name, placesKey);
        if (!photoUrl) continue;
        const attr = place.photos[0].authorAttributions?.[0];
        console.log(`[photos] Google Places hero (text) for ${name}: ${textQuery}`);
        return {
          url:          photoUrl,
          photographer: attr?.displayName || "Google Maps contributor",
          profile_url:  attr?.uri || null,
          query_used:   `google_places_text:${textQuery}`,
          source:       "google_places",
        };
      }
    } catch { continue; }
  }

  return null;
}

/**
 * fetchNeighborhoodPhoto — Google Places primary, Unsplash fallback.
 */
async function fetchNeighborhoodPhoto(name, city, unsplashKey, vibeShort = "", tags = [], bbox = null, googlePlacesKey = null, polygonRing = null) {
  // 1. Try Google Places first (geo-accurate real neighbourhood photos)
  if (googlePlacesKey) {
    const placesPhoto = await fetchGooglePlacesHeroPhoto(name, city, bbox, googlePlacesKey, polygonRing).catch(() => null);
    if (placesPhoto) return placesPhoto;
  }

  // 2. Fall back to Unsplash
  if (!unsplashKey) return null;

  const simpleName = name.replace(/\s*\([^)]*\)/g, "").trim();
  const cityPhrase = photoSearchCityPhrase(city);
  const vibeTerms  = vibeVisualTerms(vibeShort);
  const tagTerms   = (tags || []).slice(0, 2)
    .map(t => TAG_VISUAL[t] || t)
    .join(" ")
    .split(/\s+/).slice(0, 4).join(" ");

  const queries = [
    `${simpleName} ${cityPhrase}`,
    `${simpleName} ${city}`,
    ensureCityInPhotoQuery(simpleName, city, simpleName),
    tagTerms   ? `${simpleName} ${cityPhrase} ${tagTerms}` : null,
    vibeTerms  ? `${simpleName} ${cityPhrase} ${vibeTerms}` : null,
    tagTerms   ? `${cityPhrase} ${tagTerms}` : null,
    `${cityPhrase} street neighborhood`,
  ].filter(Boolean).filter((q, i, arr) => arr.indexOf(q) === i);

  for (const query of queries) {
    try {
      const url = `https://api.unsplash.com/search/photos?query=${encodeURIComponent(query)}&per_page=3&orientation=landscape`;
      const res = await fetch(url, { headers: { Authorization: `Client-ID ${unsplashKey}` } });
      if (!res.ok) continue;
      const data  = await res.json();
      const photo = (data.results || []).sort((a, b) => (b.downloads || 0) - (a.downloads || 0))[0];
      if (!photo) continue;
      await triggerUnsplashDownload(unsplashKey, photo);
      return {
        url:          photo.urls.regular,
        photographer: photo.user.name,
        profile_url:  withUnsplashUtm(photo.user.links.html),
        query_used:   query,
        source:       "unsplash",
      };
    } catch { continue; }
  }
  return null;
}

/**
 * pickHeroFromVibePhotos — DB hero = best photo from the single highest-scoring
 * vibe element. Carousel order on the client mirrors the same ranking (one URL
 * per element, best pick within each array: new place-photos URL, then any
 * non-fallback, then fallback).
 */
function inferPhotoSourceFromUrl(url) {
  if (!url || typeof url !== "string") return null;
  if (url.includes("images.unsplash.com") || url.includes("unsplash.com")) return "unsplash";
  if (url.includes("flickr.com")) return "flickr";
  if (url.includes("wikimedia.org") || url.includes("upload.wikimedia.org")) return "wikimedia";
  if (url.includes("pexels.com")) return "pexels";
  if (url.includes("googleusercontent.com") || url.includes("places.googleapis.com")) return "google_places";
  return null;
}

function normalizeVibePhotoEntry(raw, elementKey = "", neighborhoodName = "") {
  if (typeof raw === "string") {
    return {
      url: raw,
      source: inferPhotoSourceFromUrl(raw) || "unknown",
      query: "",
      elementKey,
      neighborhoodName,
      is_fallback: false,
      attribution: null,
      raw,
    };
  }
  const source = raw?.source || inferPhotoSourceFromUrl(raw?.url) || "unknown";
  return {
    url: raw?.url || "",
    source,
    query: raw?.query || raw?.query_used || "",
    elementKey,
    neighborhoodName,
    is_fallback: raw?.is_fallback === true,
    attribution: raw?.attribution || null,
    raw,
  };
}

function isBadNeighborhoodScene(entry) {
  const txt = `${entry.url || ""} ${entry.query || ""} ${entry.elementKey || ""} ${entry.neighborhoodName || ""}`.toLowerCase();
  // Hard reject transport/parking scenes that look unrelated to "walkable neighborhood vibe".
  if (/\b(parking|garage|freeway|highway|overpass|underpass|interchange|viaduct|expressway|traffic)\b/.test(txt)) return true;
  // Reject cars / classic-auto Wikimedia misfires (e.g. "Old Chevy Bel Air" tagged as Istanbul).
  if (/\b(chevy|chevrolet|bel[\s_-]?air|vintage\s*car|classic\s*car|automobile|parking\s*lot)\b/.test(txt)) return true;
  // Generic Flickr keyword dumps are frequently far from neighborhood intent.
  if (entry.source === "flickr" && /\bstreet,urban,architecture,neighborhood,alley\b/.test(txt)) return true;
  // Reject obvious indoor/hotel-room context in case it leaks into the pool.
  if (/\b(lobby|interior|inside|suite|guest\s*room|bed(room)?|bath(room)?|toilet|shower|sink|conference)\b/.test(txt)) return true;
  return false;
}

function scoreNeighborhoodScene(entry) {
  let score = 0;
  if (entry.source === "google_places") score += 80;
  else if (entry.source === "wikimedia") score += 60;
  else if (entry.source === "unsplash") score += 40;
  else if (entry.source === "pexels") score += 20;
  else if (entry.source === "flickr") score += 5;

  if (entry.elementKey === "street_feel") score += 24;
  if (entry.elementKey === "icon_spots") score += 18;
  if (entry.elementKey === "parks" || entry.elementKey === "greenery") score += 12;

  const txt = `${entry.query || ""} ${entry.elementKey || ""}`.toLowerCase();
  const nb = String(entry.neighborhoodName || "").toLowerCase();
  if (nb && txt.includes(nb)) score += 10;
  if (/\b(street|avenue|boulevard|plaza|square|park|garden|district|neighborhood|landmark|historic|facade|façade|tree-lined)\b/.test(txt)) {
    score += 8;
  }
  if (entry.is_fallback) score -= 8;
  return score;
}

/** Strip tracking params and normalize scheme for stable hotlinking. */
function normalizePhotoUrl(url) {
  if (!url || typeof url !== "string") return "";
  const trimmed = url.trim();
  if (!trimmed.startsWith("http")) return "";
  try {
    const parsed = new URL(trimmed);
    for (const k of [...parsed.searchParams.keys()]) {
      if (k.startsWith("utm_")) parsed.searchParams.delete(k);
    }
    return parsed.toString();
  } catch {
    return trimmed;
  }
}

function photoSourceRank(url) {
  const src = inferPhotoSourceFromUrl(url);
  if (src === "unsplash") return 40;
  if (src === "flickr") return 35;
  if (src === "pexels") return 30;
  if (src === "wikimedia") return 12;
  if (src === "google_places") return 8;
  return 10;
}

function normalizeVibePhotoRaw(raw) {
  if (typeof raw === "string") {
    const url = normalizePhotoUrl(raw);
    return url || null;
  }
  if (!raw?.url) return null;
  const url = normalizePhotoUrl(raw.url);
  if (!url) return null;
  return { ...raw, url };
}

/** Prefer Flickr/Unsplash heroes over Wikimedia (rate-limited in browsers). */
function pickBestHeroUrl(hood) {
  const candidates = [];
  const seen = new Set();
  const add = (url, isFallback = false) => {
    const n = normalizePhotoUrl(url);
    if (!n || seen.has(n)) return;
    seen.add(n);
    let rank = photoSourceRank(n);
    if (isFallback) rank -= 6;
    candidates.push({ url: n, rank });
  };
  add(hood.photo_url, false);
  for (const arr of Object.values(hood.vibe_photos || {})) {
    for (const raw of arr || []) {
      const fb = typeof raw === "object" && raw?.is_fallback === true;
      const url = typeof raw === "string" ? raw : raw?.url;
      if (url) add(url, fb);
    }
  }
  if (!candidates.length) return normalizePhotoUrl(hood.photo_url) || "";
  candidates.sort((a, b) => b.rank - a.rank);
  return candidates[0].url;
}

/** Client-facing cleanup: dedupe bad scenes, normalize URLs, upgrade hero picks. */
function prepareNeighborhoodsForClient(rows) {
  return (rows || []).map((row) => {
    const name = row.name || "";
    const cleaned = sanitizeVibePhotos(row.vibe_photos, name);
    const vibe_photos = {};
    for (const [key, arr] of Object.entries(cleaned)) {
      const norm = (arr || []).map(normalizeVibePhotoRaw).filter(Boolean);
      if (norm.length) vibe_photos[key] = norm;
    }
    const photo_url = pickBestHeroUrl({ ...row, vibe_photos });
    return { ...row, vibe_photos, photo_url };
  });
}

function sanitizeVibePhotos(vibePhotos, neighborhoodName = "") {
  const out = {};
  for (const [elementKey, arr] of Object.entries(vibePhotos || {})) {
    if (!Array.isArray(arr) || !arr.length) continue;
    const scored = [];
    const seen = new Set();
    for (const raw of arr) {
      const entry = normalizeVibePhotoEntry(raw, elementKey, neighborhoodName);
      if (!entry.url) continue;
      if (isBadNeighborhoodScene(entry)) continue;
      const key = entry.url.split("?")[0].toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      scored.push({ raw, s: scoreNeighborhoodScene(entry) });
    }
    scored.sort((a, b) => b.s - a.s);
    if (scored.length > 0) out[elementKey] = scored.map(x => x.raw);
  }
  return out;
}

function pickFirstPhotoFromElementList(arr) {
  if (!Array.isArray(arr) || arr.length === 0) return null;
  const list = arr.map((p) =>
    typeof p === "string"
      ? { url: p, is_fallback: false, source: inferPhotoSourceFromUrl(p) }
      : { ...p, source: p.source || inferPhotoSourceFromUrl(p.url) }
  );
  const isNewFormat = (p) => p?.url?.includes('/place-photos/');
  const tiers = [
    (p) => p?.url && !p.is_fallback && isNewFormat(p),
    (p) => p?.url && !p.is_fallback,
    (p) => p?.url,
  ];
  for (const match of tiers) {
    const pick = list.find(match);
    if (pick) return pick;
  }
  return null;
}

function pickHeroFromVibePhotos(vibeElements, vibePhotos) {
  if (!vibeElements || !vibePhotos) return null;

  const ranked = Object.entries(vibeElements)
    .filter(([key]) => Array.isArray(vibePhotos[key]) && vibePhotos[key].length > 0)
    .sort(([, a], [, b]) => (b.score || 0) - (a.score || 0));

  if (ranked.length === 0) return null;

  const topKey = ranked[0][0];
  const pick   = pickFirstPhotoFromElementList(vibePhotos[topKey]);
  if (!pick?.url) return null;

  console.log(`[photos] hero from top vibe [${topKey}] (${ranked[0][1]?.score ?? "?"}%): ${pick.source || "?"} — ${pick.query}`);
  return {
    url:            pick.url,
    photographer:   pick.attribution?.photographer || "Google Maps contributor",
    profile_url:    pick.attribution?.profile_url || null,
    query_used:     `vibe pick:${pick.query || pick.source || "unknown"}`,
    source:         pick.source || "google_places",
    license_name:   pick.license_name || null,
  };
}

/**
 * osmSimplifyRing — reduce a GeoJSON coordinate array to at most maxPts vertices.
 * Uses evenly-spaced sampling; keeps the shape representative.
 * Input/output: [[lng, lat], ...] with a closing duplicate at the end.
 */
function osmSimplifyRing(coords, maxPts) {
  let pts = coords;
  // Remove closing duplicate if present
  const frst = pts[0], last = pts[pts.length - 1];
  if (frst[0] === last[0] && frst[1] === last[1]) pts = pts.slice(0, -1);
  if (pts.length <= maxPts) return [...pts, pts[0]];
  const step = pts.length / maxPts;
  const out = [];
  for (let i = 0; i < maxPts; i++) out.push(pts[Math.round(i * step) % pts.length]);
  out.push(out[0]); // re-close
  return out;
}

/** Closed octagonal ring from axis-aligned bbox — OSM miss fallback (≥6 unique verts). */
function bboxToOctagonRing(bbox) {
  const { lat_min, lat_max, lon_min, lon_max } = bbox;
  const latMid = (lat_min + lat_max) / 2;
  const lonMid = (lon_min + lon_max) / 2;
  return [
    { lat: lat_min, lng: lon_min },
    { lat: lat_min, lng: lonMid },
    { lat: lat_min, lng: lon_max },
    { lat: latMid, lng: lon_max },
    { lat: lat_max, lng: lon_max },
    { lat: lat_max, lng: lonMid },
    { lat: lat_max, lng: lon_min },
    { lat: latMid, lng: lon_min },
    { lat: lat_min, lng: lon_min },
  ];
}

/**
 * fetchOsmBoundary — query Nominatim for the real OSM administrative/neighbourhood polygon.
 * Returns a normalised ring [{lat, lng}, ...] (closed) or null if not found / no match.
 * Nominatim ToS: User-Agent required, max 1 req/sec. Callers must space invocations.
 */
async function fetchOsmBoundary(name, city, hintBbox = null) {
  // Tiny bbox hints (bad Gemini/OSM failures) make the size-overlap filters reject the
  // real colonia boundary — treat as no hint so Nominatim can return the full polygon.
  let hint = hintBbox;
  if (hint?.lat_min != null) {
    const latSpan = hint.lat_max - hint.lat_min;
    const lonSpan = hint.lon_max - hint.lon_min;
    const MIN_HINT_SPAN = 0.012; // ~1.3 km per axis
    if (latSpan < MIN_HINT_SPAN || lonSpan < MIN_HINT_SPAN) {
      console.log(
        `[osm-boundary] "${name}": hint bbox span too small (${latSpan.toFixed(4)}×${lonSpan.toFixed(4)}°) — ignoring hint`,
      );
      hint = null;
    }
  }

  const q = encodeURIComponent(`${name}, ${city}`);
  const url = `https://nominatim.openstreetmap.org/search?q=${q}&format=json&polygon_geojson=1&limit=5&addressdetails=0`;
  let res;
  try {
    res = await fetch(url, {
      headers: { "User-Agent": "TravelByVibe/1.0 (https://www.travelbyvibe.com; neighbourhood-boundary-lookup)" },
      signal: AbortSignal.timeout(12000),
    });
  } catch (e) {
    console.warn(`[osm-boundary] fetch error for "${name}": ${e.message}`);
    return null;
  }
  if (!res.ok) {
    console.warn(`[osm-boundary] Nominatim HTTP ${res.status} for "${name}"`);
    return null;
  }
  const results = await res.json();
  if (!Array.isArray(results) || !results.length) return null;

  // Pick the best result: prefer OSM relations, require a Polygon/MultiPolygon geojson,
  // and reject anything whose bbox doesn't plausibly overlap OR is far too large vs the hint.
  //
  // The size guard prevents using an administrative borough when the hint describes a walkable
  // neighbourhood core — e.g. "Coyoacán, Mexico City" returns the full Alcaldía (~54 km²)
  // when we want the colonia village (~3 km²).  Allow up to MAX_AREA_RATIO × hint area.
  const MAX_AREA_RATIO = 4; // OSM bbox must not exceed 4× hint bbox in either lat or lon span

  // Compute hint spans once
  const hintLatSpan = hint?.lat_min != null ? (hint.lat_max - hint.lat_min) : null;
  const hintLonSpan = hint?.lat_min != null ? (hint.lon_max - hint.lon_min) : null;

  let best = null;
  for (const r of results) {
    if (!r.geojson) continue;
    if (!["Polygon", "MultiPolygon"].includes(r.geojson.type)) continue;

    if (hint?.lat_min != null && r.boundingbox) {
      const bb = r.boundingbox; // Nominatim: ["lat_min","lat_max","lon_min","lon_max"]
      const ob = { lat_min: +bb[0], lat_max: +bb[1], lon_min: +bb[2], lon_max: +bb[3] };
      const tol = 0.05;

      // Overlap check
      if (ob.lat_max < hint.lat_min - tol || ob.lat_min > hint.lat_max + tol ||
          ob.lon_max < hint.lon_min - tol || ob.lon_min > hint.lon_max + tol) {
        console.log(`[osm-boundary] "${name}" candidate rejected: bbox no overlap`);
        continue;
      }

      // Size guard: reject if OSM result is much larger than hint in lat or lon span
      const osmLatSpan = ob.lat_max - ob.lat_min;
      const osmLonSpan = ob.lon_max - ob.lon_min;
      if (hintLatSpan > 0 && osmLatSpan > hintLatSpan * MAX_AREA_RATIO) {
        console.log(`[osm-boundary] "${name}" candidate rejected: too large (lat span ${osmLatSpan.toFixed(3)} > ${(hintLatSpan * MAX_AREA_RATIO).toFixed(3)})`);
        continue;
      }
      if (hintLonSpan > 0 && osmLonSpan > hintLonSpan * MAX_AREA_RATIO) {
        console.log(`[osm-boundary] "${name}" candidate rejected: too large (lon span ${osmLonSpan.toFixed(3)} > ${(hintLonSpan * MAX_AREA_RATIO).toFixed(3)})`);
        continue;
      }
    }
    best = r;
    if (r.osm_type === "relation") break; // relations are the most authoritative boundaries
  }
  if (!best?.geojson) return null;

  // Extract outer ring coords ([lng, lat] GeoJSON order)
  let coords;
  if (best.geojson.type === "Polygon") {
    coords = best.geojson.coordinates[0];
  } else {
    // MultiPolygon: take the ring with the most vertices (usually the main contiguous area)
    coords = best.geojson.coordinates
      .map((poly) => poly[0])
      .sort((a, b) => b.length - a.length)[0];
  }
  if (!coords?.length) return null;

  // Simplify to ≤50 vertices — still far more accurate than Gemini's 6-point guesses
  const simplified = osmSimplifyRing(coords, 50);

  // Convert GeoJSON [lng, lat] → {lat, lng}, round to 6dp
  const ring = simplified.map(([lng, lat]) => ({
    lat: Math.round(lat * 1e6) / 1e6,
    lng: Math.round(lng * 1e6) / 1e6,
  }));
  if (ring.length < 4) return null;

  // Ensure closed ring
  const first = ring[0], last2 = ring[ring.length - 1];
  if (first.lat !== last2.lat || first.lng !== last2.lng) ring.push({ lat: first.lat, lng: first.lng });

  const ringBbox = bboxFromRing(ring);
  if (isDegenerateBbox(ringBbox)) {
    console.log(
      `[osm-boundary] "${name}" rejected: OSM polygon too small ` +
      `(${(ringBbox.lat_max - ringBbox.lat_min).toFixed(4)}×${(ringBbox.lon_max - ringBbox.lon_min).toFixed(4)}°)`,
    );
    return null;
  }

  return ring;
}

async function getHotelCountForGeoZone(city, zone, db) {
  const { data, error } = await db
    .from("v2_hotels_cache")
    .select("lat, lng")
    .eq("city", city)
    .not("lat", "is", null)
    .not("lng", "is", null);
  if (error) return 0;
  return (data || []).filter((h) => isInGeoZone(h.lat, h.lng, zone)).length;
}

async function loadCityHotelCoords(city, db) {
  const { data: v2Hotels, error: v2Err } = await db
    .from("v2_hotels_cache")
    .select("hotel_id, lat, lng")
    .eq("city", city);
  if (v2Err) throw new Error(`loadCityHotelCoords: ${v2Err.message}`);
  let rows = (v2Hotels || []).filter((h) => h.lat != null && h.lng != null);
  if (!rows.length) {
    const { data: v1Hotels } = await db.from("hotels_cache").select("hotel_id, lat, lng").eq("city", city);
    rows = (v1Hotels || []).filter((h) => h.lat != null && h.lng != null);
  }
  return rows;
}

function countHotelsInFenceStrict(city, hoodName, bbox, polygonRing, hotelRows) {
  const curated = getCuratedNeighborhoodFence(city, hoodName);
  if (curated?.geoAnchor && curated?.geoRadiusMi) {
    return hotelRows.filter((h) => isInGeoZone(h.lat, h.lng, curated)).length;
  }
  const pr = normalizePolygonRing(polygonRing);
  const { bbox: fenceBbox, ring } = resolveNeighborhoodFence(city, hoodName, bbox, pr);
  return hotelRows.filter((h) => placeInsideNeighborhoodFence(h.lat, h.lng, fenceBbox, ring)).length;
}

function hotelInsideResolvedFence(lat, lng, city, hoodName, bbox, polygonRing) {
  const curated = getCuratedNeighborhoodFence(city, hoodName);
  if (curated?.geoAnchor && curated?.geoRadiusMi) {
    return isInGeoZone(lat, lng, curated);
  }
  const { bbox: fenceBbox, ring } = resolveNeighborhoodFence(city, hoodName, bbox, polygonRing);
  return placeInsideNeighborhoodFence(lat, lng, fenceBbox, ring);
}

async function getHotelCountForBbox(city, bbox, db) {
  const { lat_min, lat_max, lon_min, lon_max } = bbox;
  // Try both tables and return the larger count (covers V1 and V2 cities)
  const query = (table) => db
    .from(table)
    .select("hotel_id", { count: "exact", head: true })
    .eq("city", city)
    .gte("lat", lat_min).lte("lat", lat_max)
    .gte("lng", lon_min).lte("lng", lon_max);
  const [r1, r2] = await Promise.all([query("hotels_cache"), query("v2_hotels_cache")]);
  return Math.max(r1.count ?? 0, r2.count ?? 0);
}

function resolveNeighborhoodFence(city, hoodName, bbox, polygonRing) {
  const curated = getCuratedNeighborhoodFence(city, hoodName);
  if (curated) {
    return {
      bbox: curated.bbox,
      ring: bboxToOctagonRing(curated.bbox),
      source: "curated",
    };
  }

  const pr = normalizePolygonRing(polygonRing);
  const ringBbox = pr?.length >= 4 ? bboxFromRing(pr) : null;
  if (isDegenerateBbox(bbox) && ringBbox && !isDegenerateBbox(ringBbox)) {
    return { bbox: ringBbox, ring: pr, source: "ring-bbox" };
  }
  if (bbox?.lat_min != null && !isDegenerateBbox(bbox)) {
    return { bbox, ring: pr, source: "stored" };
  }
  if (ringBbox && !isDegenerateBbox(ringBbox)) {
    return { bbox: ringBbox, ring: pr, source: "ring-bbox" };
  }
  return { bbox: bbox || ringBbox, ring: pr, source: "fallback" };
}

/** Count hotels strictly inside polygon/geo fence (not axis-aligned bbox alone). */
async function getHotelCountForFence(city, bbox, polygonRing, db, hoodName = null) {
  const rows = await loadCityHotelCoords(city, db);
  return countHotelsInFenceStrict(city, hoodName, bbox, polygonRing, rows);
}

/**
 * generateNeighborhoods — calls Gemini, fetches Unsplash photos, upserts to DB.
 * Returns array of neighborhood rows.
 */
async function generateNeighborhoods(city, db, geminiKey, unsplashKey, googlePlacesKey = null, pexelsKey = null, flickrKey = null) {
  if (city === "London") {
    const { rebuildLondonCanonicalDistricts } = require("./london-canonical-districts");
    await rebuildLondonCanonicalDistricts(db);
    const { data } = await db.from("neighborhoods").select("*").eq("city", city).order("id");
    return data || [];
  }

  if (city === "Tokyo") {
    const { rebuildTokyoCanonicalDistricts } = require("./tokyo-canonical-districts");
    await rebuildTokyoCanonicalDistricts(db);
    const { data } = await db.from("neighborhoods").select("*").eq("city", city).order("id");
    return data || [];
  }

  const seedPath = path.join(
    __dirname,
    "data",
    `${String(city).toLowerCase().replace(/\s+/g, "-")}-neighborhoods-seed.json`,
  );
  let items;
  try {
    const prompt = buildNeighborhoodPrompt(city);
    const raw = await callGemini(prompt, geminiKey);
    const cleaned = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```\s*$/, "").trim();
    items = JSON.parse(cleaned);
  } catch (e) {
    if (fs.existsSync(seedPath)) {
      console.warn(`[neighborhoods] Gemini failed (${e.message}) — using seed ${seedPath}`);
      items = JSON.parse(fs.readFileSync(seedPath, "utf8"));
    } else {
      throw e;
    }
  }
  return ingestGeminiNeighborhoodItems(
    city, items, db, geminiKey, unsplashKey, googlePlacesKey, pexelsKey, flickrKey,
  );
}

/**
 * ingestGeminiNeighborhoodItems — OSM polygons, Overpass, vibe photos, upsert.
 * Shared by primary generation and supplemental coverage pass.
 */
async function ingestGeminiNeighborhoodItems(city, items, db, geminiKey, unsplashKey, googlePlacesKey = null, pexelsKey = null, flickrKey = null) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error(`Gemini returned empty neighborhoods array for ${city}`);
  }

  const maxHoods = getMaxNeighborhoodCount(resolveCityConfig(city));
  if (items.length > maxHoods) {
    console.warn(`[neighborhoods] truncating ${city} list ${items.length} → ${maxHoods}`);
    items = items.slice(0, maxHoods);
  }

  // Process sequentially to stay within Overpass + Nominatim fair-use rate limits
  const rows = [];
  for (const item of items) {
    // Start with Gemini's polygon as a fallback
    let polygonRing = normalizePolygonRing(item.polygon);
    let bbox = item.bbox && item.bbox.lat_min != null ? item.bbox : {};
    if (polygonRing?.length >= 4) {
      const derived = bboxFromRing(polygonRing);
      if (derived) bbox = derived;
    }

    // Try to fetch a real OSM boundary — more accurate than Gemini's approximation.
    // Nominatim ToS: 1 req/sec max. Sequential loop + Overpass 3s gap keeps us well under that.
    try {
      const osmRing = await fetchOsmBoundary(item.name, city, bbox.lat_min != null ? bbox : null);
      if (osmRing) {
        polygonRing = osmRing;
        const osmBbox = bboxFromRing(osmRing);
        if (osmBbox) bbox = osmBbox;
        console.log(`[neighborhoods] OSM boundary for "${item.name}": ${osmRing.length - 1} vertices`);
      } else {
        console.log(`[neighborhoods] No OSM boundary for "${item.name}" — using Gemini polygon`);
      }
    } catch (e) {
      console.warn(`[neighborhoods] OSM lookup failed for "${item.name}": ${e.message}`);
    }
    // Small pause after Nominatim call before hotel-count DB query
    await new Promise((r) => setTimeout(r, 1100));

    // Hotel count (skip if no lat/lng backfill done yet)
    let hotelCount = 0;
    if (bbox.lat_min != null) {
      hotelCount = await getHotelCountForFence(city, bbox, polygonRing, db, item.name);
      // Widen bbox by 0.01° if no hotels found (covers sparse backfill)
      if (hotelCount === 0) {
        const widened = {
          lat_min: bbox.lat_min - 0.01, lat_max: bbox.lat_max + 0.01,
          lon_min: bbox.lon_min - 0.01, lon_max: bbox.lon_max + 0.01,
        };
        hotelCount = await getHotelCountForFence(city, widened, polygonRing, db, item.name);
      }
    }

    // Fetch real POI counts from Overpass — 3s gap before each call
    let poiCounts = null;
    if (bbox.lat_min != null) {
      await new Promise((r) => setTimeout(r, 3000));
      poiCounts = await fetchOverpassPOIs(bbox, polygonRing).catch((e) => {
        console.warn(`[neighborhoods] Overpass failed for ${item.name}: ${e.message}`);
        return null;
      });
      if (poiCounts) {
        console.log(
          `[neighborhoods] Overpass ${item.name}: cafes=${poiCounts.cafes} restaurants=${poiCounts.restaurants} parks=${poiCounts.parks} shops=${poiCounts.shops} museums=${poiCounts.museums} icon_spots=${poiCounts.icon_spots} trees=${poiCounts.trees} trees_street=${poiCounts.trees_street}`,
        );
      }
    }

    // Pack dimension scores + real POI counts into attributes JSONB
    const attributes = {
      walkability_dining:        item.walkability_dining,
      walkability_tourist_spots: item.walkability_tourist_spots,
      green_spaces:              item.green_spaces,
      skyline_character:         item.skyline_character,
      street_energy:             item.street_energy,
      ...(poiCounts ? { poi_counts: poiCounts } : {}),
    };

    // Validate photo_queries structure from Gemini — must be an object with array values
    const rawPQ = item.photo_queries;
    const photoQueries = (rawPQ && typeof rawPQ === "object" && !Array.isArray(rawPQ))
      ? Object.fromEntries(
          Object.entries(rawPQ)
            .filter(([, v]) => Array.isArray(v) && v.length > 0)
            .map(([k, v]) => [k, v.filter(q => typeof q === "string" && q.trim()).slice(0, 3)])
        )
      : {};
    if (Object.keys(photoQueries).length > 0) {
      console.log(`[neighborhoods] photo_queries for "${item.name}": ${Object.keys(photoQueries).join(", ")}`);
    }

    // Ensure visitor_type is reflected in the tags array so signal derivation
    // (which checks tags.includes("returning") / tags.includes("first-timers"))
    // works correctly for any city Gemini generates.
    const rawTags = Array.isArray(item.tags) ? [...item.tags] : [];
    const vt = (item.visitor_type || "").toLowerCase().replace("-", "");
    if ((vt === "returning" || vt === "both") && !rawTags.includes("returning")) {
      rawTags.push("returning");
    }
    if ((vt === "firsttimers" || vt === "first-timers" || vt === "both") && !rawTags.includes("first-timers")) {
      rawTags.push("first-timers");
    }
    // Normalise legacy "local-feel" → "local"
    const normalisedTags = rawTags.map(t => t === "local-feel" ? "local" : t);

    rows.push({
      city,
      name:          item.name,
      bbox:          bbox,
      polygon:       polygonRing ? { ring: polygonRing } : null,
      vibe_short:    item.vibe_short,
      vibe_long:     item.vibe_long,
      tags:          normalisedTags,
      visitor_type:  item.visitor_type,
      attributes,
      photo_queries: photoQueries,
      photo_url:     null, // set after vibe photos are computed below
      photo_credit:  null,
      hotel_count:   hotelCount,
      _poiCounts:    poiCounts, // transient — used below, not persisted as top-level column
      _polygonRing:  polygonRing || null,
    });
  }

  // ── Apply manual_override preservation EARLY ──────────────────────────────
  // Must happen before cityMaxCounts and vibeData computation so that the
  // hand-tuned polygon, bbox, and poi_counts are used throughout (not just
  // before the final upsert).  Without this, a wide Gemini-generated polygon
  // could inflate _poiCounts for a manual_override neighborhood (e.g. Reforma
  // counting 624 restaurants from the wide bbox instead of 236 from the
  // corridor polygon) and corrupt both cityMaxCounts normalization and the
  // vibe_elements scores stored to the DB.
  const { data: manualRows } = await db
    .from("neighborhoods")
    .select("name, polygon, bbox, manual_override, attributes")
    .eq("city", city)
    .eq("manual_override", true);
  const manualMap = new Map((manualRows || []).map(r => [r.name, r]));

  for (const row of rows) {
    const saved = manualMap.get(row.name);
    if (saved) {
      row.polygon         = saved.polygon;
      row.bbox            = saved.bbox;
      row.manual_override = true;
      if (saved.attributes?.poi_counts) {
        row.attributes    = { ...(row.attributes || {}), poi_counts: saved.attributes.poi_counts };
        row._poiCounts    = saved.attributes.poi_counts; // use validated counts for cityMaxCounts + vibeData
      }
      if (saved.polygon?.ring?.length >= 4) {
        row._polygonRing  = normalizePolygonRing(saved.polygon); // use saved ring for area calculation
      }
      console.log(`[neighborhoods] "${row.name}": preserved manual_override polygon (${(saved.polygon?.ring?.length ?? 0) - 1} verts)${saved.attributes?.poi_counts ? ' + poi_counts' : ''}`);
    }
  }

  // Compute city-level peak densities for per-city score normalisation.
  // Uses {counts, areaKm2} pairs so scores reflect POI density not raw counts.
  const allNeighbourhoodData = rows
    .filter(r => r._poiCounts && r.bbox?.lat_min != null)
    .map(r => ({
      counts: r._poiCounts,
      areaKm2: r._polygonRing?.length >= 4
        ? (ringAreaKm2(r._polygonRing) ?? bboxAreaKm2(r.bbox))
        : bboxAreaKm2(r.bbox),
    }));
  const cityMaxCounts = allNeighbourhoodData.length > 0 ? computeCityMaxCounts(allNeighbourhoodData) : null;
  if (cityMaxCounts) {
    console.log(`[neighborhoods] city peak densities for ${city}: ${JSON.stringify(Object.fromEntries(Object.entries(cityMaxCounts).map(([k,v]) => [k, Math.round(v * 10) / 10])))} per km²`);
  }

  // Track hero photo_url values already assigned in this run so each
  // neighborhood gets a unique primary hero across the city.
  const assignedHeroUrls = new Set();

  // One Set for the whole city batch: first neighbourhood to claim a URL wins;
  // later rows skip it (fixes Condesa/Juárez/Roma sharing identical Flickr pools).
  const cityWidePhotoDedupeSet = new Set();

  // Compute per-element vibe payloads and photos, then derive hero from top elements.
  // Sequential to avoid hammering Google Places.
  for (const row of rows) {
    try {
      const vibeData = await buildNeighborhoodVibeData({
        city,
        neighborhoodName: row.name,
        attributes: row.attributes || {},
        tags: row.tags || [],
        vibeLong: row.vibe_long || "",
        hotelCount: row.hotel_count || 0,
        unsplashKey,
        poiCounts: row._poiCounts || null,
        cityMaxCounts,
        bbox: row.bbox || null,
        polygon: row.polygon || null,
        googlePlacesKey,
        geminiKey,
        photoQueries: row.photo_queries || null,
        pexelsKey,
        flickrKey,
        cityWidePhotoDedupeSet,
      });
      row.vibe_elements = vibeData.vibeElements;
      row.vibe_photos   = sanitizeVibePhotos(vibeData.vibePhotos, row.name);
      row.vibe_data_version    = "v1";
      row.vibe_last_computed_at = new Date().toISOString();
    } catch (e) {
      console.warn(`[neighborhoods] vibe data generation failed for ${city}/${row.name}: ${e.message}`);
      row.vibe_elements = {};
      row.vibe_photos   = {};
      row.vibe_data_version    = "v1";
      row.vibe_last_computed_at = new Date().toISOString();
    }

    // Hero photo: pick from top-scoring vibe elements (geo-accurate, reflects character)
    let heroPick = pickHeroFromVibePhotos(row.vibe_elements, row.vibe_photos);

    // If the chosen hero is already assigned to another neighborhood in this run,
    // try the next photo from the pool rather than clashing.
    if (heroPick?.url && assignedHeroUrls.has(heroPick.url)) {
      console.log(`[dedup] ${row.name}: hero collision detected, picking alternate`);
      const pool = Object.entries(row.vibe_photos || {})
        .flatMap(([, arr]) => (Array.isArray(arr) ? arr : []))
        .filter(p => {
          const u = typeof p === 'string' ? p : p?.url;
          return u && !assignedHeroUrls.has(u);
        });
      if (pool.length > 0) {
        const alt = pool[Math.floor(Math.random() * pool.length)];
        heroPick = pickFromAltPoolEntry(alt);
      }
    }

    if (heroPick) {
      row.photo_url    = heroPick.url;
      row.photo_credit = packPhotoCredit(heroPick);
    } else {
      const photo = await fetchNeighborhoodPhoto(
        row.name, city, unsplashKey, row.vibe_short, row.tags, row.bbox, googlePlacesKey, row._polygonRing
      ).catch(() => null);
      if (photo) {
        row.photo_url    = photo.url;
        row.photo_credit = packPhotoCredit(photo);
      }
    }

    if (heroPick?.url) assignedHeroUrls.add(heroPick.url);

    // Remove transient fields — not DB columns
    delete row._poiCounts;
    delete row._polygonRing;
  }

  // Final safety pass before upsert: re-apply manual_override fields in case the
  // vibeData loop mutated attributes (manualMap already fetched above).
  for (const row of rows) {
    const saved = manualMap.get(row.name);
    if (saved) {
      row.polygon         = saved.polygon;
      row.bbox            = saved.bbox;
      row.manual_override = true;
      if (saved.attributes?.poi_counts) {
        row.attributes = { ...(row.attributes || {}), poi_counts: saved.attributes.poi_counts };
      }
    }
  }

  // Upsert all rows
  const { error } = await db
    .from("neighborhoods")
    .upsert(rows, { onConflict: "city,name" });
  if (error) throw new Error(`neighborhoods upsert failed: ${error.message}`);

  return rows;
}

/**
 * backfillNeighborhoodPhotos — re-fetches only the hero photo_url/photo_credit for
 * existing rows without regenerating Gemini data.  Useful when UNSPLASH_KEY is first
 * set or when photo quality needs improvement.
 */
async function backfillNeighborhoodPhotos(city, db, unsplashKey, googlePlacesKey = null, pexelsKey = null, flickrKey = null) {
  const { data: rows, error } = await db
    .from("neighborhoods")
    .select("id, name, vibe_short, tags, bbox, polygon, vibe_elements, vibe_photos")
    .eq("city", city)
    .order("id");

  if (error) throw new Error(`load neighborhoods failed: ${error.message}`);
  if (!rows?.length) return 0;

  const assignedHeroUrls = new Set();

  let updated = 0;
  for (const row of rows) {
    const cleanedVibePhotos = sanitizeVibePhotos(row.vibe_photos || {}, row.name);
    // Primary: pick hero from top-scoring vibe elements (no extra API call)
    let photo = pickHeroFromVibePhotos(row.vibe_elements, cleanedVibePhotos);

    // Dedup: if this hero is already used by another neighborhood, pick an alternate
    if (photo?.url && assignedHeroUrls.has(photo.url)) {
      console.log(`[dedup] ${row.name}: hero collision detected, picking alternate`);
      const pool = Object.entries(cleanedVibePhotos)
        .flatMap(([, arr]) => (Array.isArray(arr) ? arr : []))
        .filter(p => {
          const u = typeof p === 'string' ? p : p?.url;
          return u && !assignedHeroUrls.has(u);
        });
      if (pool.length > 0) {
        const alt = pool[Math.floor(Math.random() * pool.length)];
        photo = pickFromAltPoolEntry(alt);
      }
    }

    // Fallback: fetch directly via Places / Unsplash
    if (!photo) {
      if (!unsplashKey && !googlePlacesKey) {
        console.warn(`[photos] no vibe photos and no API keys for ${row.name} — skipping`);
        continue;
      }
      photo = await fetchNeighborhoodPhoto(
        row.name, city, unsplashKey, row.vibe_short || "", row.tags || [], row.bbox || null, googlePlacesKey,
        normalizePolygonRing(row.polygon)
      ).catch(() => null);
    }

    if (photo?.url) assignedHeroUrls.add(photo.url);

    if (photo) {
      const { error: upErr } = await db
        .from("neighborhoods")
        .update({
          photo_url:    photo.url,
          photo_credit: packPhotoCredit(photo),
        })
        .eq("id", row.id);
      if (upErr) console.warn(`[photos] update ${row.name} failed: ${upErr.message}`);
      else {
        console.log(`[photos] ${row.name} → ${photo.query_used} (${photo.source || "unknown"})`);
        updated++;
      }
    } else {
      console.warn(`[photos] no photo found for ${row.name} (${city})`);
    }
  }
  return updated;
}

/**
 * recomputeNeighborhoodVibes — refresh vibe elements/photos for existing rows.
 * Uses stored poi_counts from attributes when present; re-fetches from Overpass
 * when missing so older rows are automatically enriched on first recompute.
 */
function buildCityMaxCountsFromRows(rows) {
  const allNeighbourhoodData = (rows || [])
    .filter((r) => r.attributes?.poi_counts && r.bbox?.lat_min != null)
    .map((r) => {
      const pr = normalizePolygonRing(r.polygon);
      return {
        counts: r.attributes.poi_counts,
        areaKm2: pr?.length >= 4 ? (ringAreaKm2(pr) ?? bboxAreaKm2(r.bbox)) : bboxAreaKm2(r.bbox),
      };
    });
  return allNeighbourhoodData.length > 0 ? computeCityMaxCounts(allNeighbourhoodData) : null;
}

async function recomputeNeighborhoodVibes(city, db, unsplashKey, googlePlacesKey = null, geminiKey = null, pexelsKey = null, flickrKey = null) {
  const { data: rows, error } = await db
    .from("neighborhoods")
    .select("id, city, name, bbox, polygon, vibe_long, tags, attributes, hotel_count, vibe_photos, photo_url, photo_credit, photo_queries")
    .eq("city", city)
    .order("id");

  if (error) throw new Error(`load neighborhoods failed: ${error.message}`);
  if (!rows?.length) return 0;

  const overpassGapMs = Math.max(
    0,
    parseInt(process.env.NEIGHBORHOOD_OVERPASS_GAP_MS || "20000", 10) || 20000,
  );

  // Track hero photo_url values already assigned in this run so each
  // neighborhood gets a unique primary hero across the city.
  const assignedHeroUrls = new Set(rows.map((r) => r.photo_url).filter(Boolean));
  const cityWidePhotoDedupeSet = new Set();
  let loggedCityMax = false;

  // Per row: Overpass → vibe photos/scores → DB write so cards populate incrementally.
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (row.bbox?.lat_min != null) {
      if (i > 0 && overpassGapMs > 0) await new Promise((r) => setTimeout(r, overpassGapMs));
      const fetched = await fetchOverpassPOIs(row.bbox, normalizePolygonRing(row.polygon)).catch((e) => {
        console.warn(`[recompute] Overpass failed for ${row.name}: ${e.message}`);
        return null;
      });
      if (fetched) {
        // parks=null means the green-area Overpass query failed (not that there are 0 parks).
        // Always fall back to the existing DB value so a flaky Overpass request never
        // zeroes out a neighbourhood that genuinely has parks.
        if (fetched.parks == null) {
          const oldParks = row.attributes?.poi_counts?.parks ?? null;
          fetched.parks = oldParks;
          console.warn(`[recompute] ${row.name}: green query failed — keeping stored parks=${oldParks ?? "none"}`);
        }
        console.log(`[recompute] Overpass ${row.name}: cafes=${fetched.cafes} restaurants=${fetched.restaurants} parks=${fetched.parks} shops=${fetched.shops} museums=${fetched.museums} icon_spots=${fetched.icon_spots}`);
        const keys = Object.keys(fetched);
        console.log(
          `[recompute] ${row.name}: poi_counts keys=[${keys.join(",")}] trees=${fetched.trees} trees_street=${fetched.trees_street}`,
        );
        if (!("trees_street" in fetched) && typeof fetched.trees === "number") {
          console.warn(
            `[recompute] ${row.name}: fetchOverpassPOIs returned trees= but no trees_street key — bundle may be stale or wrong module`,
          );
        }
        const updatedAttrs = { ...(row.attributes || {}), poi_counts: fetched };
        await db.from("neighborhoods").update({ attributes: updatedAttrs }).eq("id", row.id);
        row.attributes = updatedAttrs;
      }
    }

    const cityMaxCounts = buildCityMaxCountsFromRows(rows);
    if (cityMaxCounts && !loggedCityMax) {
      loggedCityMax = true;
      console.log(`[recompute] city peak densities for ${city}: ${JSON.stringify(Object.fromEntries(Object.entries(cityMaxCounts).map(([k, v]) => [k, Math.round(v * 10) / 10])))} per km²`);
    }

    const poiCounts = row.attributes?.poi_counts || null;

    const vibeData = await buildNeighborhoodVibeData({
      city: row.city,
      neighborhoodName: row.name,
      attributes: row.attributes || {},
      tags: row.tags || [],
      vibeLong: row.vibe_long || "",
      hotelCount: row.hotel_count || 0,
      unsplashKey,
      poiCounts,
      cityMaxCounts,
      bbox: row.bbox || null,
      photoQueries: row.photo_queries || null,
      polygon: row.polygon || null,
      googlePlacesKey,
      geminiKey,
      pexelsKey,
      flickrKey,
      cityWidePhotoDedupeSet,
    });
    const freshVibePhotos = sanitizeVibePhotos(vibeData.vibePhotos, row.name);
    // Merge fresh + stored photos (only override categories with real fresh results).
    const mergedForHero = { ...(sanitizeVibePhotos(row.vibe_photos || {}, row.name)) };
    for (const [key, photos] of Object.entries(freshVibePhotos)) {
      if (Array.isArray(photos) && photos.length > 0) mergedForHero[key] = photos;
    }

    let heroPick = pickHeroFromVibePhotos(vibeData.vibeElements, mergedForHero);
    if (!heroPick) console.log(`[photos] ${row.name}: pickHeroFromVibePhotos returned null — trying external fallback`);

    // If the chosen hero is already assigned to another neighborhood in this run,
    // try the next photo from the pool rather than clashing.
    if (heroPick?.url && assignedHeroUrls.has(heroPick.url) && heroPick.url !== row.photo_url) {
      console.log(`[dedup] ${row.name}: hero collision detected, picking alternate`);
      const pool = Object.entries(mergedForHero)
        .flatMap(([, arr]) => (Array.isArray(arr) ? arr : []))
        .filter(p => {
          const u = typeof p === 'string' ? p : p?.url;
          return u && !assignedHeroUrls.has(u);
        });
      if (pool.length > 0) {
        const alt = pool[Math.floor(Math.random() * pool.length)];
        heroPick = pickFromAltPoolEntry(alt);
      }
    }

    if (!heroPick) {
      // Last resort: fetch directly via Places / Unsplash
      const fallback = await fetchNeighborhoodPhoto(
        row.name, row.city, unsplashKey, row.vibe_short || "", row.tags || [], row.bbox || null, googlePlacesKey,
        normalizePolygonRing(row.polygon)
      ).catch(() => null);
      if (fallback) {
        heroPick = {
          url: fallback.url,
          photographer: fallback.photographer,
          profile_url: fallback.profile_url,
          query_used: fallback.query_used,
          source: fallback.source || "unsplash",
        };
      }
    }

    // mergedForHero is the merged set for storing.
    const mergedVibePhotos = sanitizeVibePhotos(mergedForHero, row.name);

    if (heroPick?.url) assignedHeroUrls.add(heroPick.url);

    // DB bbox/polygon may have been repaired while this long job runs — re-read
    // before hotel_count so we never persist a stale 0 from an old in-memory row.
    const { data: geoRow } = await db
      .from("neighborhoods")
      .select("bbox, polygon")
      .eq("id", row.id)
      .maybeSingle();
    const bboxForCount = geoRow?.bbox?.lat_min != null ? geoRow.bbox : row.bbox;
    const pr = normalizePolygonRing(geoRow?.polygon ?? row.polygon);
    let freshHotelCount = row.hotel_count || 0;
    if (row.city !== "London") {
      freshHotelCount = await getHotelCountForFence(row.city, bboxForCount || {}, pr, db, row.name);
    }

    const updatePayload = {
      vibe_elements: vibeData.vibeElements,
      vibe_photos:   mergedVibePhotos,
      vibe_data_version:    "v1",
      vibe_last_computed_at: new Date().toISOString(),
      photo_url:    heroPick?.url    || row.photo_url || null,
      photo_credit: heroPick ? packPhotoCredit(heroPick) : (row.photo_credit || null),
      hotel_count:  freshHotelCount,
    };

    const { error: upErr } = await db
      .from("neighborhoods")
      .update(updatePayload)
      .eq("id", row.id);
    if (upErr) throw new Error(`update ${row.name} failed: ${upErr.message}`);
    console.log(`[recompute] ${row.name}: hotel_count=${freshHotelCount}`);
  }

  if (rows[0]?.city === "London") {
    const { refreshLondonCanonicalHotelCounts } = require("./london-canonical-districts");
    await refreshLondonCanonicalHotelCounts("London", db);
  }

  return rows.length;
}

/**
 * refreshHotelCounts — strict in-fence counts per hood (London: canonical tourist partition).
 */
async function refreshHotelCounts(city, db) {
  if (city === "London") {
    const { refreshLondonCanonicalHotelCounts } = require("./london-canonical-districts");
    return refreshLondonCanonicalHotelCounts(city, db);
  }

  const hotelRows = await loadCityHotelCoords(city, db);
  const { data: hoods, error } = await db
    .from("neighborhoods")
    .select("id, name, bbox, polygon")
    .eq("city", city);
  if (error) throw new Error(`refreshHotelCounts load: ${error.message}`);
  if (!hoods?.length) return { updated: 0, hotels: hotelRows.length, byName: {} };

  const byName = {};
  for (const h of hoods) {
    const pr = normalizePolygonRing(h.polygon);
    const count = countHotelsInFenceStrict(city, h.name, h.bbox, pr, hotelRows);
    const { error: upErr } = await db.from("neighborhoods").update({ hotel_count: count }).eq("id", h.id);
    if (upErr) throw new Error(`hotel_count ${h.name}: ${upErr.message}`);
    byName[h.name] = count;
  }

  try {
    const { auditNeighborhoodCoverage } = require("./neighborhood-coverage");
    const audit = await auditNeighborhoodCoverage(city, db, { hotelRows });
    console.log(
      `[neighborhoods] strict hotel_count for ${city}: ` +
      `${audit.hotels_in_areas}/${audit.catalog_total} in highlighted areas (${Math.round(audit.coverage_pct * 100)}%), ` +
      `sum card counts=${audit.sum_hood_counts}`,
    );
    return { updated: hoods.length, hotels: hotelRows.length, byName, ...audit };
  } catch (e) {
    console.warn(`[neighborhoods] coverage audit skipped: ${e.message}`);
    return { updated: hoods.length, hotels: hotelRows.length, byName };
  }
}

/**
 * backfillPhotoQueries — for existing neighborhoods that have empty photo_queries,
 * calls Gemini to generate specific named-place queries per element, then re-runs
 * only the photo fetch (no Overpass, no scoring recompute). Fast and cheap.
 */
async function backfillPhotoQueries(city, db, geminiKey, unsplashKey, googlePlacesKey = null, pexelsKey = null, flickrKey = null) {
  if (!geminiKey) throw new Error("GEMINI_KEY required");

  const { data: rows, error } = await db
    .from("neighborhoods")
    .select("id, city, name, bbox, polygon, vibe_short, vibe_long, tags, attributes, hotel_count, photo_queries")
    .eq("city", city)
    .order("id");

  if (error) throw new Error(`load neighborhoods failed: ${error.message}`);
  if (!rows?.length) return 0;

  let updated = 0;
  const cityWidePhotoDedupeSet = new Set();
  for (const row of rows) {
    // Skip rows that already have photo_queries populated
    const alreadyHas = row.photo_queries && Object.keys(row.photo_queries).length > 0;
    if (alreadyHas) {
      console.log(`[photo-queries] ${row.name}: already has queries, skipping`);
      continue;
    }

    // Targeted Gemini prompt — only asks for photo_queries, uses stored vibe data
    const prompt = `You are a travel photo researcher. For the neighborhood "${row.name}" in ${city}, generate specific Unsplash search queries for 7 visual elements.

Neighborhood context:
- Vibe: ${row.vibe_short || ""}
- Description: ${row.vibe_long || ""}
- Tags: ${(row.tags || []).join(", ")}

Return ONLY a valid JSON object (no markdown, no explanation) with exactly these keys:
parks, restaurants, cafes, street_feel, icon_spots, museums, shops, greenery

Each key maps to an array of exactly 2 search strings. Rules:
- Use NAMED real places, streets, landmarks — NOT generic category words
- Be specific enough that a photographer would use this as a caption
- parks: named park or garden (e.g. "Parque España Mexico City")
- restaurants: a well-known local restaurant or food street
- cafes: a well-known local cafe or cafe-lined street
- street_feel: the most visually distinctive street or feature (e.g. "Roma Norte jacaranda tree lined")
- icon_spots: the defining landmark or tower (e.g. "Torre Mayor Polanco skyline")
- museums: a specific museum name
- shops: a specific shopping street or market
- greenery: the most photogenic tree-lined street, leafy boulevard, or canopied avenue
  (e.g. "Roma Norte jacaranda avenue", "Paseo de la Reforma tree-lined boulevard")

Example output format:
{"parks":["Parque España Mexico City","Parque Luis Cabrera Roma Norte"],"restaurants":["Contramar restaurant Mexico City","Roma Norte terrace dining"],"cafes":["Panaderia Rosetta Mexico City","independent cafe Roma Norte"],"street_feel":["Roma Norte jacaranda tree lined street","Colonia Roma art deco boulevard"],"icon_spots":["Fuente de la Cibeles Mexico City","Roma Norte art nouveau facade"],"museums":["Museo del Objeto del Objeto Mexico City","Casa Lamm Roma Norte"],"shops":["vintage shops Colonia Roma","design boutique Roma Norte"],"greenery":["Roma Norte jacaranda tree lined avenue","Colonia Roma leafy boulevard"]}`;

    let photoQueries = null;
    try {
      const raw = await callGemini(prompt, geminiKey);
      const cleaned = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```\s*$/, "").trim();
      const parsed = JSON.parse(cleaned);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        photoQueries = Object.fromEntries(
          Object.entries(parsed)
            .filter(([, v]) => Array.isArray(v) && v.length > 0)
            .map(([k, v]) => [k, v.filter(q => typeof q === "string" && q.trim()).slice(0, 3)])
        );
        console.log(`[photo-queries] ${row.name}: generated queries for ${Object.keys(photoQueries).join(", ")}`);
      }
    } catch (e) {
      console.warn(`[photo-queries] Gemini failed for ${row.name}: ${e.message}`);
      continue;
    }

    if (!photoQueries || Object.keys(photoQueries).length === 0) continue;

    // Persist photo_queries
    await db.from("neighborhoods").update({ photo_queries: photoQueries }).eq("id", row.id);

    // Re-fetch only element photos using new queries (no scoring recompute)
    const { buildNeighborhoodVibeData: bvd } = require("./neighborhood-vibe-data");
    try {
      const polygonRing = normalizePolygonRing(row.polygon);
      const vibeData = await bvd({
        city: row.city,
        neighborhoodName: row.name,
        attributes: row.attributes || {},
        tags: row.tags || [],
        vibeLong: row.vibe_long || "",
        hotelCount: row.hotel_count || 0,
        unsplashKey,
        bbox: row.bbox || null,
        polygon: row.polygon || null,
        googlePlacesKey,
        geminiKey,
        photoQueries,
        pexelsKey,
        flickrKey,
        cityWidePhotoDedupeSet,
      });
      const cleaned = sanitizeVibePhotos(vibeData.vibePhotos, row.name);
      await db.from("neighborhoods").update({
        vibe_photos: cleaned,
        vibe_last_computed_at: new Date().toISOString(),
      }).eq("id", row.id);
      updated++;
      console.log(`[photo-queries] ${row.name}: photos refreshed`);
    } catch (e) {
      console.warn(`[photo-queries] photo refresh failed for ${row.name}: ${e.message}`);
    }

    // Brief pause between neighborhoods to stay within Gemini rate limits
    await new Promise(r => setTimeout(r, 1500));
  }

  return updated;
}

/**
 * backfillNeighborhoodPolygons — for each existing neighborhood row in the DB,
 * fetch an authoritative OSM/Nominatim polygon and update polygon + bbox.
 * Skips rows that already have an OSM-quality polygon (≥20 vertices).
 * Nominatim ToS: 1 req/sec max — enforced by 1100 ms sequential gap.
 */
async function backfillNeighborhoodPolygons(city, db, force = false) {
  const { data: rows, error } = await db
    .from("neighborhoods")
    .select("id, name, bbox, polygon, manual_override")
    .eq("city", city)
    .order("id");

  if (error) throw new Error(`load neighborhoods failed: ${error.message}`);
  if (!rows?.length) return { updated: 0, skipped: 0 };

  let updated = 0, skipped = 0;

  for (const row of rows) {
    const existingRing = normalizePolygonRing(row.polygon);

    // Never overwrite manually curated polygons (unless force=true)
    if (!force && row.manual_override) {
      console.log(`[poly-backfill] "${row.name}" has manual_override=true — skipping`);
      skipped++;
      await new Promise(r => setTimeout(r, 300));
      continue;
    }

    const bb = row.bbox;
    const degenerateBbox = isDegenerateBbox(bb);
    const curated = getCuratedNeighborhoodFence(city, row.name);

    // If already has an OSM-quality ring (≥20 vertices) and not forcing, skip — unless
    // the row bbox is degenerate (bad prior import) or we have a curated override.
    if (!force && existingRing?.length >= 20 && !degenerateBbox && !curated) {
      console.log(`[poly-backfill] "${row.name}" already has ${existingRing.length - 1}-vertex polygon — skipping`);
      skipped++;
      await new Promise(r => setTimeout(r, 300));
      continue;
    }
    if (degenerateBbox && existingRing?.length >= 4) {
      console.log(`[poly-backfill] "${row.name}": degenerate bbox — re-fetching OSM polygon`);
    }
    if (curated && (degenerateBbox || force)) {
      console.log(`[poly-backfill] "${row.name}": applying curated London fence`);
      const osmRing = bboxToOctagonRing(curated.bbox);
      const { error: upErr } = await db
        .from("neighborhoods")
        .update({ polygon: { ring: osmRing }, bbox: curated.bbox })
        .eq("id", row.id);
      if (upErr) console.error(`[poly-backfill] DB update failed for "${row.name}": ${upErr.message}`);
      else {
        updated++;
        console.log(`[poly-backfill] "${row.name}": curated fence applied`);
      }
      await new Promise(r => setTimeout(r, 300));
      continue;
    }

    // Nominatim 1 req/sec ToS gap
    await new Promise(r => setTimeout(r, 1100));

    let osmRing = null;
    try {
      osmRing = await fetchOsmBoundary(row.name, city, row.bbox?.lat_min != null ? row.bbox : null);
    } catch (e) {
      console.warn(`[poly-backfill] OSM lookup failed for "${row.name}": ${e.message}`);
    }

    if (!osmRing) {
      const canBboxFallback =
        row.bbox?.lat_min != null &&
        !degenerateBbox &&
        (!existingRing || existingRing.length < 4);
      if (canBboxFallback) {
        osmRing = bboxToOctagonRing(row.bbox);
        console.log(`[poly-backfill] "${row.name}": OSM miss — using bbox-derived fence (${osmRing.length - 1} verts)`);
      } else if (curated) {
        osmRing = bboxToOctagonRing(curated.bbox);
        console.log(`[poly-backfill] "${row.name}": OSM miss — using curated fence`);
      } else {
        console.log(`[poly-backfill] No OSM boundary found for "${row.name}" — keeping existing`);
        skipped++;
        continue;
      }
    }

    const newBbox = bboxFromRing(osmRing);
    if (isDegenerateBbox(newBbox)) {
      if (curated) {
        osmRing = bboxToOctagonRing(curated.bbox);
        console.log(`[poly-backfill] "${row.name}": OSM too small — using curated fence`);
      } else {
        console.log(`[poly-backfill] "${row.name}": OSM polygon still too small — keeping existing`);
        skipped++;
        continue;
      }
    }
    const updatePayload = {
      polygon: { ring: osmRing },
      bbox: curated?.bbox || newBbox || bboxFromRing(osmRing),
    };

    const { error: upErr } = await db
      .from("neighborhoods")
      .update(updatePayload)
      .eq("id", row.id);

    if (upErr) {
      console.error(`[poly-backfill] DB update failed for "${row.name}": ${upErr.message}`);
      skipped++;
    } else {
      const verts = osmRing.length - 1;
      const oldVerts = existingRing ? existingRing.length - 1 : 0;
      console.log(`[poly-backfill] "${row.name}": updated ${oldVerts} → ${verts} vertices`);
      updated++;
    }
  }

  console.log(`[poly-backfill] ${city}: ${updated} updated, ${skipped} skipped`);
  return { updated, skipped };
}

/** Apply curated bbox+polygon overrides (London launch fixes) and refresh hotel_count. */
async function applyCuratedNeighborhoodFences(city, db) {
  const { data: rows, error } = await db
    .from("neighborhoods")
    .select("id, name, bbox")
    .eq("city", city);
  if (error || !rows?.length) return { updated: 0 };

  let updated = 0;
  for (const row of rows) {
    const curated = getCuratedNeighborhoodFence(city, row.name);
    if (!curated) continue;
    const ring = bboxToOctagonRing(curated.bbox);
    const { error: upErr } = await db
      .from("neighborhoods")
      .update({
        bbox: curated.bbox,
        polygon: { ring },
      })
      .eq("id", row.id);
    if (upErr) throw new Error(`curated fence ${row.name}: ${upErr.message}`);
    console.log(`[curated-fence] ${row.name}: bbox/polygon applied`);
    updated++;
  }
  if (updated) {
    await refreshHotelCounts(city, db);
  }
  return { updated };
}

/**
 * QA gate: degenerate bboxes and zero hotel_count on non-sparse hoods fail launch verify.
 * @returns {Promise<{ ok: boolean, issues: string[] }>}
 */
async function verifyNeighborhoodFences(city, db, { log = console.log, minHotelCount = 5 } = {}) {
  const { data: hoods, error } = await db
    .from("neighborhoods")
    .select("id, name, bbox, hotel_count, vibe_last_computed_at")
    .eq("city", city);
  if (error) throw new Error(`verifyNeighborhoodFences load: ${error.message}`);
  if (!hoods?.length) {
    return { ok: false, issues: ["no neighborhoods rows in DB"] };
  }

  const { count: cityHotels } = await db
    .from("v2_hotels_cache")
    .select("*", { count: "exact", head: true })
    .eq("city", city);
  const cityHasCatalog = (cityHotels || 0) >= 100;

  const issues = [];
  for (const h of hoods) {
    const curated = getCuratedNeighborhoodFence(city, h.name);
    const sparseOk = curated?.sparse === true;

    if (isDegenerateBbox(h.bbox) && !curated) {
      issues.push(
        `${h.name}: degenerate bbox (${bboxSpanLabel(h.bbox)}) — add OSM fix or curated fence in neighborhood-fence-overrides.js`,
      );
    }

    if (curated && isDegenerateBbox(h.bbox) && (h.hotel_count || 0) < minHotelCount && !sparseOk) {
      issues.push(
        `${h.name}: curated fence configured but DB bbox still degenerate — run --phase=repair-fences`,
      );
    }

    if (cityHasCatalog && (h.hotel_count || 0) === 0 && !sparseOk) {
      issues.push(
        `${h.name}: hotel_count=0 with ${cityHotels} city hotels — fence likely wrong (was OSM micro-polygon or bad bbox)`,
      );
    }

    if (
      cityHasCatalog &&
      h.vibe_last_computed_at &&
      (h.hotel_count || 0) > 0 &&
      (h.hotel_count || 0) < minHotelCount &&
      !sparseOk
    ) {
      issues.push(
        `${h.name}: hotel_count=${h.hotel_count} (< ${minHotelCount}) — suspiciously low for a launch hood`,
      );
    }

    const minGeo = curated?.minIndexedHotels;
    if (cityHasCatalog && minGeo != null && (h.hotel_count || 0) < minGeo) {
      issues.push(
        `${h.name}: hotel_count=${h.hotel_count} (< ${minGeo} geo quota) — run --phase=geo-backfill then --phase=repair-fences`,
      );
    }
  }

  if (cityHasCatalog) {
    try {
      const { resolveCityConfig, getCoverageThreshold } = require("./city-registry");
      const { auditNeighborhoodCoverage } = require("./neighborhood-coverage");
      const cfg = resolveCityConfig(city);
      if (city !== "London" && ((cfg.indexCap || 0) > 0 || cfg.minNeighborhoodCoveragePct != null)) {
        const audit = await auditNeighborhoodCoverage(city, db);
        const threshold = getCoverageThreshold(cfg);
        if (audit.coverage_pct < threshold) {
          issues.push(
            `city coverage ${Math.round(audit.coverage_pct * 100)}% (${audit.hotels_in_areas}/${audit.catalog_total} hotels in fences) — need ≥${Math.round(threshold * 100)}%; run --phase=coverage or --phase=neighborhoods`,
          );
        }
      }
      if (city === "London" && hoods.length !== 12) {
        issues.push(`London must have exactly 12 tourist districts (found ${hoods.length}) — run --phase=rebuild-districts`);
      }
    } catch (e) {
      issues.push(`coverage audit failed: ${e.message}`);
    }
  }

  if (issues.length) {
    log("  NEIGHBORHOOD FENCE ISSUES:");
    for (const i of issues) log(`    - ${i}`);
  } else {
    log("  neighborhood fences: OK");
  }
  return { ok: issues.length === 0, issues };
}

module.exports = {
  generateNeighborhoods,
  ingestGeminiNeighborhoodItems,
  refreshHotelCounts,
  recomputeNeighborhoodVibes,
  backfillNeighborhoodPhotos,
  backfillPhotoQueries,
  backfillNeighborhoodPolygons,
  applyCuratedNeighborhoodFences,
  verifyNeighborhoodFences,
  prepareNeighborhoodsForClient,
  normalizePhotoUrl,
  sanitizeVibePhotos,
  loadCityHotelCoords,
  hotelInsideResolvedFence,
  countHotelsInFenceStrict,
  callGemini,
  buildNeighborhoodPrompt,
  buildSupplementalNeighborhoodPrompt,
  bboxToOctagonRing,
};
