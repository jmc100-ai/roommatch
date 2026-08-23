"use strict";

const { fetchJson, mapPool } = require("../http");
const { curateWatchProviders } = require("../providers");

const BASE = "https://api.themoviedb.org/3";
const IMG = "https://image.tmdb.org/t/p/w500";
const DISCOVERY_PAGES = 5;
const DEFAULT_ENRICH_LIMIT = 1800;
const DEFAULT_ENRICH_CONCURRENCY = 8;
const DISCOVERY_CONCURRENCY = 10;
const PREFERRED_GENRE_IDS = [10765, 9648, 80, 10759];
const APPLE_TV_PLUS_PROVIDER_ID = 350;
const EARLY_EXCLUDED_GENRE_IDS = new Set([
  16, // Animation
  10762, // Kids
  10763, // News
  10764, // Reality
  10766, // Soap
  10767, // Talk
]);

// Major US streaming providers (TMDB watch-provider IDs). Discovery previously
// only queried Apple TV+ (350), which structurally hid shows exclusive to any
// other service (Netflix, Prime, HBO Max, Paramount+, Peacock, Hulu, Disney+,
// MGM+). We now sweep every big provider so a show like "The Agency"
// (Paramount+) or "Unfamiliar" (Netflix) can surface from discovery alone.
const FALLBACK_STREAMING_PROVIDER_IDS = [
  8, // Netflix
  9, // Amazon Prime Video
  119, // Amazon Prime Video (alt/with-ads catalog)
  350, // Apple TV+
  1899, // HBO Max (current)
  384, // HBO Max / Max (legacy)
  531, // Paramount+
  1770, // Paramount+ with Showtime (Showtime originals like The Agency live here)
  386, // Peacock Premium
  387, // Peacock Premium Plus
  15, // Hulu
  337, // Disney+
  391, // MGM+
];

const PROVIDER_NAME_PATTERNS = [
  /^netflix$/i,
  /^amazon prime video$/i,
  /^apple tv(\+| plus)?$/i,
  /^(hbo )?max($| amazon channel)/i,
  /^paramount(\+| plus)($| premium| essential| with showtime| amazon channel| roku premium channel| apple tv channel)/i,
  /^peacock( premium| premium plus)?$/i,
  /^hulu$/i,
  /^disney(\+| plus)$/i,
  /^mgm(\+| plus)($| amazon channel| roku premium channel)/i,
  /^amc(\+| plus)($| amazon channel| roku premium channel| apple tv channel)/i,
  /^amc$/i,
  /^britbox($| amazon channel| apple tv channel)/i,
  /^pbs masterpiece($| amazon channel)/i,
  /^starz($| amazon channel| roku premium channel)/i,
  /^showtime($| amazon channel| apple tv channel)/i,
];

function intEnv(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) ? Math.trunc(value) : fallback;
}

function getEnrichLimit() {
  return Math.max(100, intEnv("TV_TRENDS_ENRICH_LIMIT", DEFAULT_ENRICH_LIMIT));
}

function getEnrichConcurrency() {
  return Math.max(
    1,
    Math.min(12, intEnv("TV_TRENDS_ENRICH_CONCURRENCY", DEFAULT_ENRICH_CONCURRENCY))
  );
}

const RECENT_WINDOW_MS = 2 * 365.25 * 86400000;
const UPCOMING_WINDOW_MS = 400 * 86400000;

function isoDate(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

// Priority for the enrichment budget. Favors recent + upcoming shows and
// multi-list corroboration over raw popularity (which skews toward long-running
// megahits the discovery feeds already surface). This is what lets newly
// premiered / announced shows beat the enrichment cap.
function candidatePriority(candidate, now = Date.now()) {
  let score = 0;
  const firstAirMs = Date.parse(candidate.first_air_date || "");
  let premiereAge = null;
  if (Number.isFinite(firstAirMs)) {
    const age = now - firstAirMs;
    premiereAge = age;
    if (age < 0) score += 24; // upcoming / announced
    else if (age <= 183 * 86400000) score += 22; // premiered within 6 months
    else if (age <= RECENT_WINDOW_MS) score += 14; // within recent window
    else if (age <= 2 * RECENT_WINDOW_MS) score += 9; // 2-4 years old, may have new seasons
    else score += 2;
  }
  // Multi-list corroboration: a show surfaced across several feeds is a stronger
  // signal than a single obscure recent-window hit. Genuinely trending shows
  // (4+ distinct feeds, e.g. trending + on_the_air + popular) get an extra
  // bonus so they can't be crowded out by the provider-catalog bonuses below.
  score += (candidate.listHits || 0) * 2;
  score += (candidate.surfaceCount || candidate.surfaceTags?.length || 0) * 14;
  if ((candidate.surfaceCount || candidate.surfaceTags?.length || 0) >= 4) score += 35;
  // Popularity matters for established prestige shows (Slow Horses, The Morning
  // Show) that are a few years old but still active.
  score += Math.min(50, (Number(candidate.popularity) || 0) / 3);
  // Being in a real major-streamer catalog is the strongest signal that this is
  // a wanted scripted series (vs. a foreign daily-soap that floods the recent
  // window). This deliberately outweighs raw recency so established provider
  // prestige shows are never starved out of the enrichment budget by a wave of
  // brand-new low-profile titles.
  if (candidate.fromProvider) score += 35;
  // Page-1 provider hits are each streamer's flagship catalog (top 20 by
  // popularity). Large bonus so they effectively always make the enrichment
  // cut — a Slow Horses that premiered 4 years ago must not lose its slot to
  // the 240th brand-new obscure title.
  if (candidate.fromProviderTop) score += 60;
  // Recently-premiered shows on a major streamer are the exact profile of a
  // modern watch list (The Agency, 56 Days, A Thousand Blows...) — near-flagship
  // priority so they reliably beat generic recent-window noise into the cap.
  if (candidate.fromProviderRecent) score += 45;
  if (candidate.fromProviderQuality) score += 20;
  if (candidate.fromAiring) score += 42;
  if (candidate.fromReturning) score += 34;
  if (
    candidate.fromReturning &&
    premiereAge != null &&
    premiereAge >= 0 &&
    premiereAge <= RECENT_WINDOW_MS
  ) {
    score += 30;
  }
  if (candidate.fromQuality) score += 26;
  if (candidate.fromUpcoming) score += 8;
  const votes = Math.max(0, Number(candidate.vote_count) || 0);
  const rating = Math.max(0, Number(candidate.vote_average) || 0);
  if (votes >= 100 && rating >= 6.5) {
    score += Math.min(32, (rating - 6) * 8 + Math.log10(votes) * 3);
  }
  return score;
}

function shouldPrefilterCandidate(candidate, now = Date.now()) {
  if (candidate?.favorite) return false;
  const genres = candidate?.genre_ids || [];
  if (genres.some((id) => EARLY_EXCLUDED_GENRE_IDS.has(Number(id)))) return true;

  // Old catalog-only hits with no current-status, flagship, provider-quality,
  // recent-provider, or upcoming corroboration cannot pass the app's idle-age
  // intent in practice. This removes expensive detail calls while preserving
  // long-running shows whenever an airing/returning surface says they are active.
  const firstAirMs = Date.parse(candidate?.first_air_date || "");
  const olderThanFourYears =
    Number.isFinite(firstAirMs) && now - firstAirMs > 4 * 365.25 * 86400000;
  const hasCurrentSignal =
    candidate?.fromAiring ||
    candidate?.fromReturning ||
    candidate?.fromProviderTop ||
    candidate?.fromProviderRecent ||
    candidate?.fromProviderQuality ||
    candidate?.fromUpcoming;
  return Boolean(olderThanFourYears && !hasCurrentSignal);
}

function normalizeTitle(value) {
  return String(value || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function titleSimilarity(query, candidate) {
  const a = normalizeTitle(query);
  const b = normalizeTitle(candidate);
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.includes(b) || b.includes(a)) {
    return 0.82 + 0.16 * (Math.min(a.length, b.length) / Math.max(a.length, b.length));
  }
  const aTokens = new Set(a.split(" "));
  const bTokens = new Set(b.split(" "));
  const overlap = [...aTokens].filter((token) => bTokens.has(token)).length;
  const union = new Set([...aTokens, ...bTokens]).size;
  const tokenScore = union ? overlap / union : 0;
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix += 1;
  return tokenScore * 0.78 + (prefix / Math.max(a.length, b.length)) * 0.22;
}

function authHeaders(apiKey) {
  // Support both v3 api_key query and bearer-style keys
  return { Accept: "application/json" };
}

async function tmdbGet(apiKey, path, params = {}) {
  const url = new URL(`${BASE}${path}`);
  url.searchParams.set("api_key", apiKey);
  url.searchParams.set("language", "en-US");
  for (const [k, v] of Object.entries(params)) {
    if (v != null && v !== "") url.searchParams.set(k, String(v));
  }
  return fetchJson(url.toString(), { headers: authHeaders(apiKey) });
}

async function searchTv(apiKey, title) {
  const query = String(title || "").trim();
  if (!query) return { query, match: null, results: [] };
  const payload = await tmdbGet(apiKey, "/search/tv", {
    query,
    page: 1,
    include_adult: false,
  });
  const results = (payload.results || [])
    .map((item) => ({
      ...item,
      matchScore: Math.max(
        titleSimilarity(query, item.name),
        titleSimilarity(query, item.original_name)
      ),
    }))
    .sort(
      (a, b) =>
        b.matchScore - a.matchScore ||
        Number(b.popularity || 0) - Number(a.popularity || 0)
    );
  const match = results[0] && results[0].matchScore >= 0.45 ? results[0] : null;
  return { query, match, results: results.slice(0, 10) };
}

async function resolveFavoriteTitles(apiKey, titles) {
  return mapPool(titles || [], getEnrichConcurrency(), async (title) => {
    const result = await searchTv(apiKey, title);
    if (!result.match) return { input: title, match: null };
    return {
      input: title,
      match: {
        tmdbId: result.match.id,
        name: result.match.name,
        firstAirDate: result.match.first_air_date || null,
        matchScore: result.match.matchScore,
      },
      alternatives: result.results.slice(1, 4).map((item) => ({
        tmdbId: item.id,
        name: item.name,
        firstAirDate: item.first_air_date || null,
        matchScore: item.matchScore,
      })),
    };
  });
}

function mergeFavoriteCandidates(candidates, favorites) {
  const byId = new Map(candidates.map((candidate) => [Number(candidate.id), { ...candidate }]));
  for (const favorite of favorites || []) {
    const id = Number(favorite?.tmdbId ?? favorite?.id);
    if (!Number.isFinite(id) || id <= 0) continue;
    const existing = byId.get(id) || {
      id,
      name: favorite.name || `TMDB ${id}`,
      listHits: 0,
      popularity: 0,
    };
    existing.favorite = true;
    existing.name = favorite.name || existing.name;
    byId.set(id, existing);
  }
  return [...byId.values()].sort(
    (a, b) =>
      Number(Boolean(b.favorite)) - Number(Boolean(a.favorite)) ||
      b.listHits - a.listHits ||
      b.popularity - a.popularity
  );
}

async function resolveFavorites(apiKey, favorites) {
  return Promise.all(
    (favorites || []).map(async (favorite) => {
      const id = Number(favorite?.tmdbId ?? favorite?.id);
      if (Number.isFinite(id) && id > 0) return { ...favorite, tmdbId: id };
      const name = String(favorite?.name || "").trim();
      if (!name) return null;
      const found = await searchTv(apiKey, name).catch(() => null);
      return found?.match?.id
        ? { name: found.match.name || name, tmdbId: found.match.id }
        : null;
    })
  ).then((items) => items.filter(Boolean));
}

async function resolveStreamingProviderIds(apiKey, watchRegion = "US") {
  try {
    const payload = await tmdbGet(apiKey, "/watch/providers/tv", {
      watch_region: watchRegion,
    });
    const matches = (payload.results || []).filter((provider) =>
      PROVIDER_NAME_PATTERNS.some((pattern) =>
        pattern.test(String(provider.provider_name || "").trim())
      )
    );
    const ids = [...new Set(matches.map((provider) => Number(provider.provider_id)))].filter(
      (id) => Number.isFinite(id) && id > 0
    );
    if (ids.length) return ids;
  } catch {
    // Existing IDs were previously validated against TMDB and keep discovery
    // available if the provider-list endpoint has a transient failure.
  }
  return [...FALLBACK_STREAMING_PROVIDER_IDS];
}

function buildDiscoveryRequests(providerIds, watchRegion = "US", now = Date.now()) {
  const today = isoDate(now);
  const recentFloor = isoDate(now - RECENT_WINDOW_MS);
  const activeFloor = isoDate(now - 370 * 86400000);
  const upcomingCeiling = isoDate(now + UPCOMING_WINDOW_MS);
  const jobs = [];
  const add = (surface, path, params) => jobs.push({ surface, path, params });

  for (let page = 1; page <= DISCOVERY_PAGES; page += 1) {
    add("trending_day", "/trending/tv/day", { page });
    add("trending_week", "/trending/tv/week", { page });
    add("on_the_air", "/tv/on_the_air", { page });
    add("airing_today", "/tv/airing_today", { page });
    add("popular", "/tv/popular", { page });
    add("top_rated", "/tv/top_rated", { page });
  }
  for (let page = DISCOVERY_PAGES + 1; page <= 10; page += 1) {
    add("on_the_air", "/tv/on_the_air", { page });
    add("airing_today", "/tv/airing_today", { page });
    add("popular", "/tv/popular", { page });
    add("top_rated", "/tv/top_rated", { page });
  }

  for (const genreId of PREFERRED_GENRE_IDS) {
    for (let page = 1; page <= 3; page += 1) {
      add(`genre_${genreId}`, "/discover/tv", {
        page,
        sort_by: "popularity.desc",
        with_genres: genreId,
        watch_region: watchRegion,
      });
    }
  }

  for (const providerId of providerIds) {
    // Non-Apple catalogs are deep (Netflix recent ~700 titles). Depth 4 left
    // Unchosen / Vladimir / SVBI on pages 5–8 outside the candidate pool.
    const depth = 8;
    const topPages = providerId === APPLE_TV_PLUS_PROVIDER_ID ? 8 : 3;
    for (let page = 1; page <= depth; page += 1) {
      add(page <= topPages ? "provider_top" : "provider", "/discover/tv", {
        page,
        sort_by: "popularity.desc",
        watch_region: watchRegion,
        with_watch_monetization_types: "flatrate|ads|free",
        with_watch_providers: providerId,
      });
    }
    for (let page = 1; page <= 8; page += 1) {
      add("provider_new", "/discover/tv", {
        page,
        sort_by: "first_air_date.desc",
        watch_region: watchRegion,
        with_watch_monetization_types: "flatrate|ads|free",
        with_watch_providers: providerId,
        "first_air_date.lte": today,
      });
    }
    for (let page = 1; page <= 10; page += 1) {
      add("provider_recent", "/discover/tv", {
        page,
        sort_by: "popularity.desc",
        watch_region: watchRegion,
        with_watch_monetization_types: "flatrate|ads|free",
        with_watch_providers: providerId,
        "first_air_date.gte": recentFloor,
        "first_air_date.lte": today,
      });
    }
    // Chronological recent catalog — catches low-popularity streamer originals
    // (e.g. Mobius) that popularity-sorted provider_recent never reaches.
    for (let page = 1; page <= 12; page += 1) {
      add("provider_recent", "/discover/tv", {
        page,
        sort_by: "first_air_date.desc",
        watch_region: watchRegion,
        with_watch_monetization_types: "flatrate|ads|free",
        with_watch_providers: providerId,
        "first_air_date.gte": recentFloor,
        "first_air_date.lte": today,
      });
    }
    for (let page = 1; page <= 5; page += 1) {
      add("provider_quality", "/discover/tv", {
        page,
        sort_by: "vote_count.desc",
        watch_region: watchRegion,
        with_watch_monetization_types: "flatrate|ads|free",
        with_watch_providers: providerId,
        "vote_count.gte": 50,
      });
    }
  }

  for (let page = 1; page <= 5; page += 1) {
    add("recent", "/discover/tv", {
      page,
      sort_by: "first_air_date.desc",
      watch_region: watchRegion,
      "first_air_date.gte": recentFloor,
      "first_air_date.lte": today,
      "vote_count.gte": 1,
    });
    add("quality_votes", "/discover/tv", {
      page,
      sort_by: "vote_count.desc",
      watch_region: watchRegion,
      "vote_count.gte": 200,
    });
    add("quality_rating", "/discover/tv", {
      page,
      sort_by: "vote_average.desc",
      watch_region: watchRegion,
      "vote_count.gte": 200,
    });
    add("returning", "/discover/tv", {
      page,
      sort_by: "popularity.desc",
      watch_region: watchRegion,
      with_status: "0|2",
      "air_date.gte": activeFloor,
      "air_date.lte": upcomingCeiling,
    });
  }
  for (let page = 6; page <= 10; page += 1) {
    add("quality_votes", "/discover/tv", {
      page,
      sort_by: "vote_count.desc",
      watch_region: watchRegion,
      "vote_count.gte": 200,
    });
    add("quality_rating", "/discover/tv", {
      page,
      sort_by: "vote_average.desc",
      watch_region: watchRegion,
      "vote_count.gte": 200,
    });
  }
  for (let page = 1; page <= 40; page += 1) {
    add("returning", "/discover/tv", {
      page,
      sort_by: "popularity.desc",
      watch_region: watchRegion,
      with_status: "0|2",
    });
    add("returning_quality", "/discover/tv", {
      page,
      sort_by: "vote_count.desc",
      watch_region: watchRegion,
      with_status: "0|2",
      "vote_count.gte": 50,
    });
  }
  for (let page = 1; page <= 3; page += 1) {
    add("recent_popular", "/discover/tv", {
      page,
      sort_by: "popularity.desc",
      watch_region: watchRegion,
      "first_air_date.gte": recentFloor,
      "first_air_date.lte": today,
    });
    add("upcoming_popular", "/discover/tv", {
      page,
      sort_by: "popularity.desc",
      watch_region: watchRegion,
      "first_air_date.gte": today,
      "first_air_date.lte": upcomingCeiling,
    });
    add("upcoming_date", "/discover/tv", {
      page,
      sort_by: "first_air_date.asc",
      watch_region: watchRegion,
      "first_air_date.gte": today,
      "first_air_date.lte": upcomingCeiling,
    });
  }
  return jobs;
}

async function fetchCandidateIds(apiKey, favorites = [], watchRegion = "US") {
  const [providerIds, resolvedFavorites] = await Promise.all([
    resolveStreamingProviderIds(apiKey, watchRegion),
    resolveFavorites(apiKey, favorites),
  ]);
  const jobs = buildDiscoveryRequests(providerIds, watchRegion);
  const settled = await mapPool(jobs, DISCOVERY_CONCURRENCY, async (job) => {
    try {
      return { status: "fulfilled", value: await tmdbGet(apiKey, job.path, job.params) };
    } catch (reason) {
      return { status: "rejected", reason };
    }
  });

  const byId = new Map();
  settled.forEach((result, idx) => {
    if (result.status !== "fulfilled") return;
    const tag = jobs[idx].surface;
    for (const item of result.value.results || []) {
      if (!item?.id) continue;
      const prev = byId.get(item.id) || {
        id: item.id,
        listHits: 0,
        popularity: 0,
        surfaceTags: [],
      };
      prev.listHits += 1;
      if (!prev.surfaceTags.includes(tag)) prev.surfaceTags.push(tag);
      prev.surfaceCount = prev.surfaceTags.length;
      prev.popularity = Math.max(prev.popularity, Number(item.popularity) || 0);
      prev.name = item.name || prev.name;
      prev.poster_path = item.poster_path || prev.poster_path;
      prev.vote_average = item.vote_average ?? prev.vote_average;
      prev.vote_count = item.vote_count ?? prev.vote_count;
      prev.first_air_date = item.first_air_date || prev.first_air_date;
      prev.genre_ids = item.genre_ids || prev.genre_ids;
      prev.overview = item.overview || prev.overview;
      if (tag.startsWith("provider")) {
        prev.fromProvider = true;
      }
      if (tag === "provider_top") prev.fromProviderTop = true;
      if (tag === "provider_recent") prev.fromProviderRecent = true;
      if (tag === "provider_quality") prev.fromProviderQuality = true;
      if (tag === "airing_today" || tag === "on_the_air") prev.fromAiring = true;
      if (tag.startsWith("returning")) prev.fromReturning = true;
      if (tag.startsWith("quality_") || tag.endsWith("_quality")) {
        prev.fromQuality = true;
      }
      if (tag.startsWith("upcoming_")) prev.fromUpcoming = true;
      byId.set(item.id, prev);
    }
  });
  return mergeFavoriteCandidates([...byId.values()], resolvedFavorites);
}

async function fetchTvDetails(apiKey, id, watchRegion) {
  const [details, providers, external, reviews, credits] = await Promise.all([
    // TV details supports append_to_response, so keywords arrive without a
    // sixth request per show. Missing keyword payloads remain harmless.
    tmdbGet(apiKey, `/tv/${id}`, { append_to_response: "keywords" }),
    tmdbGet(apiKey, `/tv/${id}/watch/providers`).catch(() => ({ results: {} })),
    tmdbGet(apiKey, `/tv/${id}/external_ids`).catch(() => ({})),
    tmdbGet(apiKey, `/tv/${id}/reviews`, { page: 1 }).catch(() => ({ results: [] })),
    tmdbGet(apiKey, `/tv/${id}/credits`).catch(() => ({ cast: [], crew: [] })),
  ]);

  let season = null;
  // Prefer the actively releasing season, then the most recently aired season.
  // number_of_seasons can point at an announced but still-empty future season,
  // which previously produced misleading values such as "0 of 19 episodes."
  const seasonNum =
    details.next_episode_to_air?.season_number ??
    details.last_episode_to_air?.season_number ??
    details.number_of_seasons ??
    0;
  if (seasonNum > 0) {
    season = await tmdbGet(apiKey, `/tv/${id}/season/${seasonNum}`).catch(() => null);
  }

  const region = providers.results?.[watchRegion] || {};
  const flatrate = [...(region.flatrate || []), ...(region.ads || [])];
  const providerNames = [...new Set(flatrate.map((p) => p.provider_name).filter(Boolean))];
  const networkNames = (details.networks || []).map((n) => n.name).filter(Boolean);

  return {
    details,
    providers: curateWatchProviders(providerNames, { networks: networkNames }),
    imdbId: external.imdb_id || null,
    keywords: [...new Set(
      (details.keywords?.results || [])
        .map((row) => String(row?.name || "").trim().toLowerCase())
        .filter(Boolean)
    )],
    reviews: (reviews.results || []).slice(0, 8).map((r) => ({
      author: r.author,
      content: (r.content || "").slice(0, 600),
      rating: r.author_details?.rating ?? null,
      url: r.url,
      createdAt: r.created_at,
    })),
    season,
    credits,
  };
}

function completionFromDetails(details, season) {
  const today = new Date().toISOString().slice(0, 10);
  const status = String(details.status || "").toLowerCase();
  const ended = /ended|canceled|cancelled/.test(status);

  const episodes = season?.episodes || [];
  const aired = episodes.filter((e) => e.air_date && e.air_date <= today);
  const future = episodes
    .filter((e) => e.air_date && e.air_date > today)
    .sort((a, b) => a.air_date.localeCompare(b.air_date));
  const lastAired = [...aired].sort((a, b) => b.air_date.localeCompare(a.air_date))[0] || null;
  const finale = episodes.length
    ? [...episodes].sort((a, b) => String(b.air_date || "").localeCompare(String(a.air_date || "")))[0]
    : null;

  let releaseState = "unknown";
  let finaleDate = null;
  let daysUntilFinale = null;

  const firstAirMs = Date.parse(details.first_air_date || "");
  const isUpcoming =
    (Number.isFinite(firstAirMs) && firstAirMs > Date.now()) ||
    (!details.last_air_date &&
      aired.length === 0 &&
      /planned|in production|pilot/.test(status));

  if (isUpcoming) {
    releaseState = "upcoming";
  } else if (ended) {
    releaseState = "series_ended";
    finaleDate = details.last_air_date || finale?.air_date || null;
  } else if (episodes.length && future.length === 0 && aired.length > 0) {
    releaseState = "current_season_complete";
    finaleDate = lastAired?.air_date || details.last_air_date || null;
  } else if (future.length && aired.length === 0 && details.last_air_date) {
    // Next season is already on the calendar, but nothing has aired yet.
    // Prior season is the one that matters for binge/completion scoring.
    releaseState = "current_season_complete";
    finaleDate = details.last_air_date;
  } else if (future.length) {
    releaseState = "releasing";
    finaleDate = finale?.air_date || null;
    if (finaleDate) {
      const ms = Date.parse(finaleDate) - Date.now();
      daysUntilFinale = Number.isFinite(ms) ? Math.ceil(ms / 86400000) : null;
    }
  } else if (details.next_episode_to_air?.air_date) {
    const nextSeason = Number(details.next_episode_to_air.season_number);
    const lastSeason = Number(details.last_episode_to_air?.season_number);
    if (
      details.last_air_date &&
      Number.isFinite(nextSeason) &&
      Number.isFinite(lastSeason) &&
      nextSeason > lastSeason
    ) {
      releaseState = "current_season_complete";
      finaleDate = details.last_air_date;
    } else {
      // Season payload may be empty while TMDB already schedules the next episode.
      releaseState = "releasing";
      finaleDate = details.next_episode_to_air.air_date;
    }
  } else if (details.last_air_date && !details.next_episode_to_air?.air_date) {
    // TMDB may already expose an empty future season (for example, Severance
    // season 3) while the most recently aired season is fully complete. The
    // latest-season endpoint then has no episodes, but last_air_date is still
    // authoritative: the show is returning, not currently releasing.
    releaseState = "current_season_complete";
    finaleDate = details.last_air_date;
  }

  const nextSeasonNumber =
    details.next_episode_to_air?.season_number != null
      ? Number(details.next_episode_to_air.season_number)
      : future[0]?.season_number != null
        ? Number(future[0].season_number)
        : season?.season_number != null
          ? Number(season.season_number)
          : null;
  const lastAiredSeasonNumber =
    details.last_episode_to_air?.season_number != null
      ? Number(details.last_episode_to_air.season_number)
      : null;

  return {
    releaseState,
    finaleDate,
    daysUntilFinale,
    nextEpisodeDate: future[0]?.air_date || details.next_episode_to_air?.air_date || null,
    seasonNumber: season?.season_number ?? details.number_of_seasons ?? null,
    nextSeasonNumber: Number.isFinite(nextSeasonNumber) ? nextSeasonNumber : null,
    lastAiredSeasonNumber: Number.isFinite(lastAiredSeasonNumber)
      ? lastAiredSeasonNumber
      : null,
    episodesAired: aired.length,
    episodesTotal: episodes.length || null,
    totalSeasons: details.number_of_seasons ?? null,
    totalEpisodes: details.number_of_episodes ?? null,
    status: details.status || null,
    inProduction: details.in_production == null ? null : Boolean(details.in_production),
  };
}

function selectCandidatesForEnrichment(candidates, limit = getEnrichLimit(), now = Date.now()) {
  // Favorites are an explicit watch list, so they never consume the discovery
  // enrichment budget. Safe list-level genre exclusions avoid spending five
  // detail calls on shows the hard ranking filters will definitely remove.
  const favorites = candidates.filter((candidate) => candidate.favorite);
  const favoriteIds = new Set(favorites.map((candidate) => Number(candidate.id)));
  const nonFavorites = candidates.filter(
    (candidate) => !favoriteIds.has(Number(candidate.id))
  );
  const qualified = nonFavorites.filter(
    (candidate) => !shouldPrefilterCandidate(candidate, now)
  );
  const discovered = qualified
    .sort((a, b) => candidatePriority(b, now) - candidatePriority(a, now))
    .slice(0, limit);
  return {
    selected: [...favorites, ...discovered],
    diagnostics: {
      candidateCount: candidates.length,
      qualifiedCandidateCount: qualified.length + favorites.length,
      prefilteredCount: nonFavorites.length - qualified.length,
      enrichedCount: favorites.length + discovered.length,
      enrichmentLimit: limit,
      droppedByLimit: Math.max(0, qualified.length - discovered.length),
    },
  };
}

async function enrichCandidates(apiKey, candidates, watchRegion, limit = getEnrichLimit()) {
  const selection = selectCandidatesForEnrichment(candidates, limit);
  const enrichOne = async (c) => {
    try {
      const pack = await fetchTvDetails(apiKey, c.id, watchRegion);
      const d = pack.details;
      const genres = (d.genres || []).map((g) => g.name);
      const completion = completionFromDetails(d, pack.season);
      return {
        tmdbId: d.id,
        name: d.name,
        overview: d.overview || "",
        posterUrl: d.poster_path ? `${IMG}${d.poster_path}` : null,
        firstAirDate: d.first_air_date || null,
        lastAirDate: d.last_air_date || null,
        genres,
        genreIds: (d.genres || []).map((g) => g.id),
        tmdbRating: Number(d.vote_average) || 0,
        tmdbVotes: Number(d.vote_count) || 0,
        popularity: Number(d.popularity) || c.popularity || 0,
        listHits: c.listHits || 1,
        favorite: Boolean(c.favorite),
        providers: pack.providers,
        keywords: pack.keywords,
        imdbId: pack.imdbId,
        reviews: pack.reviews,
        networks: (d.networks || []).map((n) => n.name),
        originalLanguage: d.original_language || null,
        originCountry: d.origin_country || [],
        type: d.type || null,
        ...completion,
        source: "tmdb",
        ok: true,
      };
    } catch (err) {
      return {
        tmdbId: c.id,
        name: c.name || `TMDB ${c.id}`,
        ok: false,
        error: err.message,
        listHits: c.listHits || 1,
        popularity: c.popularity || 0,
        genres: [],
        providers: [],
        reviews: [],
        releaseState: "unknown",
      };
    }
  };

  const shows = await mapPool(
    selection.selected,
    getEnrichConcurrency(),
    enrichOne
  );
  const failedIndexes = shows
    .map((show, index) => (show.ok === false ? index : -1))
    .filter((index) => index >= 0);
  if (failedIndexes.length) {
    // A long refresh can straddle a transient TMDB throttle or network wobble.
    // Retry only failed candidates at lower concurrency instead of silently
    // turning selected shows into low-confidence placeholders.
    const retried = await mapPool(failedIndexes, 4, (index) =>
      enrichOne(selection.selected[index])
    );
    failedIndexes.forEach((index, retryIndex) => {
      shows[index] = retried[retryIndex];
    });
  }
  return shows;
}

async function collectTmdb(apiKey, watchRegion, favorites = []) {
  if (!apiKey) {
    return { ok: false, error: "TMDB_API_KEY missing", shows: [], fetchedAt: new Date().toISOString() };
  }
  try {
    const candidates = await fetchCandidateIds(apiKey, favorites, watchRegion);
    const selection = selectCandidatesForEnrichment(candidates, getEnrichLimit());
    const shows = await enrichCandidates(
      apiKey,
      candidates,
      watchRegion,
      selection.diagnostics.enrichmentLimit
    );
    return {
      ok: true,
      shows: shows.filter((s) => s.ok !== false || s.name),
      fetchedAt: new Date().toISOString(),
      ...selection.diagnostics,
      successfulEnrichedCount: shows.filter((show) => show.ok !== false).length,
      enrichmentErrorCount: shows.filter((show) => show.ok === false).length,
    };
  } catch (err) {
    return { ok: false, error: err.message, shows: [], fetchedAt: new Date().toISOString() };
  }
}

module.exports = {
  collectTmdb,
  completionFromDetails,
  candidatePriority,
  buildDiscoveryRequests,
  fetchCandidateIds,
  fetchTvDetails,
  enrichCandidates,
  mergeFavoriteCandidates,
  normalizeTitle,
  resolveFavoriteTitles,
  searchTv,
  titleSimilarity,
  resolveStreamingProviderIds,
  selectCandidatesForEnrichment,
  shouldPrefilterCandidate,
  getEnrichLimit,
  getEnrichConcurrency,
  STREAMING_PROVIDER_IDS: FALLBACK_STREAMING_PROVIDER_IDS,
  ENRICH_LIMIT: DEFAULT_ENRICH_LIMIT,
};
