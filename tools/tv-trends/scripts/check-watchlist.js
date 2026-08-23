"use strict";

/**
 * Watch-list discovery diagnostic.
 *
 * For each title on the user's manual watch list this script answers:
 *   - Is it on TMDB at all? (fuzzy /search/tv, then /search/movie fallback)
 *   - What is the best-match tmdbId?
 *   - Is it in the current discovery candidate pool?
 *   - Is it within the enrichment cap (would actually get enriched)?
 *   - Is it in the cached ranked.json (currently visible)?
 *   - If absent, WHY: movie / not-on-TMDB / discovery-gap / enrich-cap /
 *     animation / non-scripted / procedural / idle-age / low-confidence /
 *     upcoming / duplicate.
 *
 * Usage (from tools/tv-trends):
 *   node scripts/check-watchlist.js
 *   node scripts/check-watchlist.js --json > data/watchlist-report.json
 *
 * Read-only: does NOT modify favorites, settings, or ranked.json.
 */

const path = require("path");
const { getConfig } = require("../lib/config");
const { mapPool } = require("../lib/http");
const store = require("../lib/store");
const {
  fetchCandidateIds,
  fetchTvDetails,
  completionFromDetails,
  searchTv,
  getEnrichLimit,
  selectCandidatesForEnrichment,
} = require("../lib/sources/tmdb");
const {
  isAnimation,
  isNonScripted,
  looksProcedural,
  idleYearsOf,
} = require("../lib/ranking");

// Raw watch list, kept close to how the user typed it (typos intact).
// Optional `altQueries` try extra TMDB searches when the primary misses.
// `duplicateOf` marks list duplicates for reporting only.
const RAW_WATCHLIST = [
  { raw: "Cape Fear" },
  { raw: "Spider-Noir", altQueries: ["Spider Noir", "Spider Noir"] },
  { raw: "Bait" },
  { raw: "Five Star Weekend", altQueries: ["The Five Star Weekend"] },
  { raw: "The Dutton Ranch", altQueries: ["Dutton Ranch", "Yellowstone"] },
  { raw: "Lucky" },
  {
    raw: "Vampire Lestat",
    altQueries: ["Interview with the Vampire", "The Vampire Lestat"],
  },
  { raw: "The Stranger" },
  { raw: "The Westies", altQueries: ["Westies"] },
  { raw: "Silo" },
  { raw: "M.I.A", altQueries: ["MIA", "M.I.A."] },
  { raw: "Star City" },
  { raw: "The Agency" },
  { raw: "Audacity" },
  { raw: "Running Point" },
  { raw: "Runway" },
  { raw: "Unchosen" },
  { raw: "Unfamiliar" },
  { raw: "Vladimir" },
  { raw: "The Boys" },
  { raw: "One Piece", altQueries: ["ONE PIECE"] }, // live-action preferred in notes; anime filtered separately
  // Note: anime One Piece (37854) is animation-filtered; Netflix live-action is 111110.
  { raw: "Your Friends & Neighbors" },
  { raw: "Dark Winds" },
  { raw: "Beef" },
  { raw: "56 Days" },
  { raw: "Something Very Bad Is Going to Happen" },
  { raw: "Steal" },
  { raw: "The Seduction" },
  { raw: "Love and Death" },
  { raw: "Families Like Ours" },
  { raw: "Ride or Die" },
  { raw: "Tip Toe", altQueries: ["Tiptoe", "Tip-Toe"] },
  { raw: "Diary of a Ditched Girl" },
  { raw: "The Institute" },
  { raw: "When Life Gives You Tangerines" },
  { raw: "Robin Hood" },
  { raw: "The Capture" },
  {
    raw: "Devil in Disguise",
    altQueries: ["Devil in Disguise: John Wayne Gacy"],
  },
  { raw: "Möbius", altQueries: ["Mobius", "Mobious"] },
  { raw: "The Lowdown" },
  { raw: "Task" },
  { raw: "The Last Anniversary" },
  { raw: "The Last Frontier" },
  { raw: "NCIS: Tony & Ziva", altQueries: ["NCIS Tony and Ziva"] },
  { raw: "The Morning Show" },
  { raw: "Platonic" },
  { raw: "Nobody 2" },
  { raw: "The Institute (duplicate)", duplicateOf: "The Institute" },
  { raw: "Code of Silence" },
  { raw: "Life After Life" },
  { raw: "Marvel Zombies" },
  { raw: "Slow Horses" },
  { raw: "Marie Antoinette" },
  { raw: "Nautilus" },
  { raw: "A Thousand Blows" },
  { raw: "Secrets We Keep" },
  { raw: "Étoile", altQueries: ["Etoile"] },
  { raw: "The Night Of" },
  { raw: "Versailles" },
  {
    raw: "Terminal List: Dark Wolf",
    altQueries: ["The Terminal List: Dark Wolf", "Dark Wolf"],
  },
  {
    raw: "Narrow Road to the Deep North",
    altQueries: ["The Narrow Road to the Deep North"],
  },
  { raw: "Survivors" },
  { raw: "Running Point (duplicate)", duplicateOf: "Running Point" },
  { raw: "Upload" },
  { raw: "North of North" },
  {
    raw: "Hotel Costurera",
    altQueries: ["Hotel Costura", "La Costurera", "The Seamstress Hotel"],
  },
  { raw: "The Crown" },
  { raw: "Daryl Dixon", altQueries: ["The Walking Dead: Daryl Dixon"] },
  { raw: "We Were Liars" },
  { raw: "Time", altQueries: ["Time BBC"] },
  { raw: "The Stolen Girl" },
  { raw: "Victoria" },
  { raw: "Shining Vale" },
  { raw: "The Head" },
  { raw: "The Madness" },
  { raw: "Mary and James", altQueries: ["Mary & James"] },
  { raw: "Butterfly" },
  { raw: "Laid" },
  { raw: "Small Things Like These" },
  {
    raw: "Miss Scarlet",
    altQueries: ["Miss Scarlet and the Duke", "Miss Scarlet & the Duke"],
  },
  { raw: "Extraordinary" },
  { raw: "Gangs of London" },
  { raw: "Under the Bridge" },
  {
    raw: "There Are Murders",
    altQueries: [
      "There Are No Murders",
      "There Is No Murder",
      "There Are No Murderers",
    ],
  },
  { raw: "Marco Polo" },
  { raw: "Wolf Like Me" },
  { raw: "The Regime" },
];

function pad(str, len) {
  str = String(str ?? "");
  return str.length >= len ? str.slice(0, len) : str + " ".repeat(len - str.length);
}

function cleanQuery(raw) {
  return String(raw || "")
    .replace(/\([^)]*\)/g, " ")
    .replace(/\bseason\s*\d+\b/gi, " ")
    .replace(/\bmay\s*\d+\b/gi, " ")
    .replace(/\bnoy?\s*\d+\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function buildShowFromPack(pack, candidate) {
  const d = pack.details;
  const completion = completionFromDetails(d, pack.season);
  return {
    tmdbId: d.id,
    name: d.name,
    overview: d.overview || "",
    firstAirDate: d.first_air_date || null,
    lastAirDate: d.last_air_date || null,
    genres: (d.genres || []).map((g) => g.name),
    genreIds: (d.genres || []).map((g) => g.id),
    tmdbRating: Number(d.vote_average) || 0,
    tmdbVotes: Number(d.vote_count) || 0,
    popularity: Number(d.popularity) || 0,
    providers: pack.providers,
    imdbId: pack.imdbId,
    networks: (d.networks || []).map((n) => n.name),
    type: d.type || null,
    reviews: pack.reviews,
    trakt: { score: 0, lists: 0, watchers: 0 },
    favorite: Boolean(candidate?.favorite),
    ...completion,
  };
}

/** Diagnostic idle: prefer last_air_date when finaleDate is unset (Returning Series). */
function diagnosticIdleYears(show) {
  const rankedIdle = idleYearsOf(show);
  if (show.finaleDate || show.nextEpisodeDate) return rankedIdle;
  const last = Date.parse(show.lastAirDate || "");
  if (!Number.isFinite(last)) return rankedIdle;
  const years = (Date.now() - Math.min(last, Date.now())) / (365.25 * 86400000);
  return years;
}

function preferRecentMatch(a, b) {
  // When similarity ties, prefer the newer air date (avoids 1975 Survivors / 2006 Robin Hood).
  const da = Date.parse(a.first_air_date || "") || 0;
  const db = Date.parse(b.first_air_date || "") || 0;
  if (Math.abs((a.matchScore || 0) - (b.matchScore || 0)) < 0.02) return db - da;
  return (b.matchScore || 0) - (a.matchScore || 0);
}

async function resolveBestTv(apiKey, entry, rankedIds) {
  const queries = [
    cleanQuery(entry.raw),
    ...(entry.altQueries || []).map(cleanQuery),
  ].filter(Boolean);
  const seen = new Set();
  let best = null;
  let usedQuery = queries[0] || "";
  for (const q of queries) {
    if (seen.has(q.toLowerCase())) continue;
    seen.add(q.toLowerCase());
    const tv = await searchTv(apiKey, q);
    if (!tv.match) continue;
    // Prefer: already-in-app → higher similarity → newer air date.
    const ranked = [...(tv.results || [])].sort((a, b) => {
      const aIn = rankedIds?.has(Number(a.id)) ? 1 : 0;
      const bIn = rankedIds?.has(Number(b.id)) ? 1 : 0;
      if (aIn !== bIn) return bIn - aIn;
      return preferRecentMatch(a, b);
    });
    const pick = ranked[0] && ranked[0].matchScore >= 0.45 ? ranked[0] : tv.match;
    const adjusted = { ...tv, match: pick, results: ranked };
    const better =
      !best ||
      (rankedIds?.has(Number(pick.id)) && !rankedIds?.has(Number(best.match.id))) ||
      pick.matchScore > best.match.matchScore + 0.02 ||
      (Math.abs(pick.matchScore - best.match.matchScore) <= 0.02 &&
        preferRecentMatch(best.match, pick) > 0 &&
        !rankedIds?.has(Number(best.match.id)));
    if (better) {
      best = adjusted;
      usedQuery = q;
    }
    if (rankedIds?.has(Number(pick.id)) && pick.matchScore >= 0.9) break;
    if (pick.matchScore >= 0.95 && Date.parse(pick.first_air_date || "") > Date.parse("2018-01-01")) {
      // keep searching alts only if current pick isn't in-app
      if (rankedIds?.has(Number(pick.id))) break;
    }
  }
  return { query: usedQuery, tv: best };
}

async function main() {
  const asJson = process.argv.includes("--json");
  const cfg = getConfig();
  if (!cfg.tmdbApiKey) {
    console.error("TMDB_API_KEY missing in .env — cannot run live diagnostic.");
    process.exit(1);
  }

  const settings = store.getSettings();
  const ranked = store.getRankedCache();
  // Verification deliberately ignores favorites: discovery must stand on its
  // own, and an override must not turn a systemic miss into a false pass.
  const rankedIds = new Set(
    (ranked?.shows || []).filter((show) => !show.favorite).map((s) => Number(s.tmdbId))
  );
  const rankedByName = new Map(
    (ranked?.shows || []).map((s) => [String(s.name || "").toLowerCase(), s])
  );

  // Live discovery pool (post-course-correction pipeline).
  const candidates = await fetchCandidateIds(cfg.tmdbApiKey, [], settings.watchRegion);
  const candidateIds = new Set(candidates.map((c) => Number(c.id)));

  const selection = selectCandidatesForEnrichment(candidates, getEnrichLimit());
  const enrichedSet = new Set(selection.selected.map((c) => Number(c.id)));

  const rows = await mapPool(RAW_WATCHLIST, 6, async (entry) => {
    const row = {
      raw: entry.raw,
      query: cleanQuery(entry.raw),
      onTmdb: false,
      isMovie: false,
      tmdbId: null,
      matchName: null,
      matchScore: null,
      firstAirDate: null,
      inPool: false,
      withinEnrichCap: false,
      inRanked: false,
      category: null,
      reason: "",
      ambiguity: null,
    };

    if (entry.duplicateOf) {
      row.category = "duplicate";
      row.reason = `Duplicate list entry of "${entry.duplicateOf}".`;
      return row;
    }

    let resolved;
    try {
      resolved = await resolveBestTv(cfg.tmdbApiKey, entry, rankedIds);
    } catch (err) {
      row.category = "search_error";
      row.reason = err.message;
      return row;
    }

    const tv = resolved.tv;
    row.query = resolved.query;

    if (!tv || !tv.match) {
      // Not a confident TV match — check whether it's actually a movie.
      const movieHit = await searchMovie(cfg.tmdbApiKey, row.query).catch(() => null);
      if (movieHit) {
        row.isMovie = true;
        row.tmdbId = movieHit.id;
        row.matchName = movieHit.title;
        row.category = "movie";
        row.reason = "Best match is a MOVIE, not a TV series — out of scope for a TV app.";
      } else {
        // Quick name scan against ranked for near-misses (offline hint).
        const rankedHit = [...rankedByName.keys()].find((n) => n.includes(row.query.toLowerCase()) || row.query.toLowerCase().includes(n));
        row.category = "not_on_tmdb";
        row.reason = rankedHit
          ? `No confident TMDB match; ranked has similar name "${rankedByName.get(rankedHit).name}".`
          : "No confident TV or movie match — likely unannounced, mistitled, or too new.";
      }
      return row;
    }

    row.onTmdb = true;
    row.tmdbId = tv.match.id;
    row.matchName = tv.match.name;
    row.matchScore = Number(tv.match.matchScore.toFixed(2));
    row.firstAirDate = tv.match.first_air_date || null;
    row.inPool = candidateIds.has(Number(tv.match.id));
    row.withinEnrichCap = enrichedSet.has(Number(tv.match.id));
    row.inRanked = rankedIds.has(Number(tv.match.id));

    // Surface ambiguity when runner-up is close.
    const runner = (tv.results || [])[1];
    if (runner && Math.abs((runner.matchScore || 0) - tv.match.matchScore) < 0.12) {
      row.ambiguity = `${runner.name} (${runner.id}, score ${Number(runner.matchScore).toFixed(2)})`;
    }

    // Enrich the specific show to classify it against ranking filters.
    let show = null;
    try {
      const pack = await fetchTvDetails(cfg.tmdbApiKey, tv.match.id, settings.watchRegion);
      show = buildShowFromPack(pack, candidates.find((c) => Number(c.id) === Number(tv.match.id)));
    } catch (err) {
      row.category = "detail_error";
      row.reason = err.message;
      return row;
    }

    const hideIdleYears = Number(settings.hideIdleYears ?? 4);
    const idle = diagnosticIdleYears(show);
    const upcoming = show.releaseState === "upcoming";
    const returning =
      /returning/i.test(String(show.status || "")) || show.releaseState === "releasing";

    if (row.inRanked) {
      row.category = "in_app";
      row.reason = "Already visible in the ranked list.";
    } else if (isAnimation(show) && settings.excludeAnimation !== false) {
      row.category = "filtered_animation";
      row.reason = "Excluded by the animation filter (toggle 'Exclude animation' off to see it).";
    } else if (isNonScripted(show) && settings.excludeNonScripted !== false) {
      row.category = "filtered_nonscripted";
      row.reason = `Excluded as non-scripted (genres: ${show.genres.join(", ") || "n/a"}).`;
    } else if (!show.favorite && looksProcedural(show) && settings.excludeProcedurals !== false) {
      row.category = "filtered_procedural";
      row.reason = "Caught by the procedural exclusion (add to favorites to force-include).";
    } else if (
      !show.favorite &&
      !upcoming &&
      !returning &&
      hideIdleYears > 0 &&
      idle != null &&
      idle > hideIdleYears
    ) {
      row.category = "filtered_idle_age";
      row.reason = `Off the air ${idle.toFixed(1)}y (> hideIdleYears=${hideIdleYears}) — excluded by design.`;
    } else if (upcoming) {
      row.category = "upcoming";
      row.reason = `Upcoming — premieres ${show.firstAirDate || "TBD"}; now surfaced with an Upcoming state.`;
    } else if (!row.inPool) {
      row.category = "discovery_gap";
      row.reason = returning
        ? "Returning series on TMDB but not in discovery feeds — add via favorites to force-include."
        : "On TMDB but not surfaced by any discovery feed — would need favorites or a broader query.";
    } else if (!row.withinEnrichCap) {
      row.category = "enrich_cap";
      row.reason = `In the pool but ranked below the enrichment cap (${selection.diagnostics.enrichmentLimit}).`;
    } else {
      row.category = "will_appear";
      row.reason = "In pool, within enrich cap, passes filters — appears after the next refresh.";
    }

    if (row.ambiguity && row.category !== "in_app") {
      row.reason += ` Ambiguous vs ${row.ambiguity}.`;
    }

    return row;
  });

  if (asJson) {
    console.log(
      JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          enrichLimit: selection.diagnostics.enrichmentLimit,
          candidatePool: candidates.length,
          discoveryDiagnostics: selection.diagnostics,
          rankedCount: rankedIds.size,
          hideIdleYears: settings.hideIdleYears,
          rows,
        },
        null,
        2
      )
    );
    return;
  }

  const counts = {};
  for (const r of rows) counts[r.category] = (counts[r.category] || 0) + 1;

  console.log("");
  console.log(
    `Discovery candidate pool: ${candidates.length} shows | enrichment cap: ${selection.diagnostics.enrichmentLimit} | ` +
      `qualified: ${selection.diagnostics.qualifiedCandidateCount} | dropped by cap: ${selection.diagnostics.droppedByLimit}`
  );
  console.log(`Cached ranked.json shows: ${rankedIds.size}`);
  console.log(`hideIdleYears=${settings.hideIdleYears} excludeAnimation=${settings.excludeAnimation} excludeProcedurals=${settings.excludeProcedurals}`);
  console.log("");
  console.log(
    pad("TITLE (raw)", 36) +
      pad("MATCH", 28) +
      pad("TMDBID", 9) +
      pad("POOL", 6) +
      pad("CAP", 5) +
      pad("RANKED", 8) +
      "CATEGORY"
  );
  console.log("-".repeat(124));
  for (const r of rows) {
    console.log(
      pad(r.raw, 36) +
        pad(r.matchName || (r.isMovie ? "(movie)" : "—"), 28) +
        pad(r.tmdbId || "—", 9) +
        pad(r.inPool ? "yes" : "—", 6) +
        pad(r.withinEnrichCap ? "yes" : "—", 5) +
        pad(r.inRanked ? "yes" : "—", 8) +
        r.category
    );
  }
  console.log("");
  console.log("Category counts:");
  for (const [cat, n] of Object.entries(counts).sort((a, b) => b[1] - a[1])) {
    console.log(`  ${pad(cat, 26)} ${n}`);
  }
  console.log("");
  console.log("Details / reasons:");
  for (const r of rows) {
    console.log(`  • ${r.raw} → [${r.category}] ${r.reason}`);
  }
  console.log("");
}

// Lightweight movie lookup (kept local so tmdb.js stays TV-focused).
async function searchMovie(apiKey, title) {
  const { fetchJson } = require("../lib/http");
  const url = new URL("https://api.themoviedb.org/3/search/movie");
  url.searchParams.set("api_key", apiKey);
  url.searchParams.set("language", "en-US");
  url.searchParams.set("query", title);
  url.searchParams.set("include_adult", "false");
  const payload = await fetchJson(url.toString());
  const first = (payload.results || [])[0];
  return first?.id ? first : null;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
