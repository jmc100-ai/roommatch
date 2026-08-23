"use strict";

const store = require("../store");
const { mapPool } = require("../http");

const CACHE_FILE = "rt-cache.json";
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MISS_TTL_MS = 2 * 24 * 60 * 60 * 1000;
const DEFAULT_LIMIT = 300;
const DEFAULT_CONCURRENCY = 5;
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

function titleToRtSlug(name) {
  return String(name || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .replace(/_+/g, "_");
}

function rtUrlForSlug(slug) {
  return slug ? `https://www.rottentomatoes.com/tv/${slug}` : null;
}

function showYear(show) {
  const year = Number(String(show?.firstAirDate || "").slice(0, 4));
  return Number.isFinite(year) && year >= 1900 ? year : null;
}

/**
 * RT reuses short titles (The Boys, The Office, …). Prefer `title_year` when
 * we know the premiere year so we don't land on an older namesake first.
 */
function slugCandidates(show) {
  const base = titleToRtSlug(show?.name);
  if (!base) return [];
  const year = showYear(show);
  const out = [];
  if (year) out.push(`${base}_${year}`);
  out.push(base);
  return [...new Set(out)];
}

function yearsCompatible(showY, pageY) {
  if (showY == null || pageY == null) return true;
  return Math.abs(showY - pageY) <= 1;
}

function pageMatchesShow(show, page) {
  const sy = showYear(show);
  const py = page?.pageYear ?? null;
  // Stale cache rows (pre-disambiguation) have no pageYear — don't trust them
  // when we know the show's premiere year (The Boys 2019 vs 1993 namesake).
  if (sy != null && py == null) return false;
  return yearsCompatible(sy, py);
}

function parsePercent(value) {
  if (value == null || value === "" || value === "null") return null;
  const n = Number(String(value).replace(/%/g, "").trim());
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function extractLdTvSeries(html) {
  const ldMatch = String(html || "").match(
    /<script type="application\/ld\+json">([\s\S]*?)<\/script>/
  );
  if (!ldMatch) return null;
  try {
    const json = JSON.parse(ldMatch[1]);
    if (!json || typeof json !== "object") return null;
    return json;
  } catch {
    return null;
  }
}

/**
 * Parse Tomatometer + audience score from an RT TV series HTML page.
 * Prefer embedded criticsScore/audienceScore blocks; fall back to JSON-LD
 * only when the aggregateRating is explicitly named Tomatometer.
 * Also returns pageYear from JSON-LD dateCreated for namesake disambiguation.
 */
function parseRtPage(html) {
  const text = String(html || "");
  let rtScore = null;
  let rtAudienceScore = null;
  let via = null;
  let pageYear = null;
  let pageName = null;

  const ld = extractLdTvSeries(text);
  if (ld) {
    pageName = ld.name || null;
    const created = Date.parse(ld.dateCreated || "");
    if (Number.isFinite(created)) pageYear = new Date(created).getUTCFullYear();
    const agg = ld.aggregateRating;
    if (agg && /tomatometer/i.test(String(agg.name || ""))) {
      rtScore = parsePercent(agg.ratingValue);
      if (rtScore != null) via = "ld+json";
    }
  }

  const criticsBlock = text.match(
    /"criticsScore"\s*:\s*\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}/
  );
  if (criticsBlock) {
    const score = criticsBlock[1].match(/"score"\s*:\s*"?(\d{1,3})"?/);
    const count = criticsBlock[1].match(/"ratingCount"\s*:\s*(\d+)/);
    const ratingCount = count ? Number(count[1]) : null;
    if (score && (ratingCount == null || ratingCount > 0)) {
      rtScore = parsePercent(score[1]);
      via = "criticsScore";
    }
  }

  const audienceBlock = text.match(
    /"audienceScore"\s*:\s*\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}/
  );
  if (audienceBlock) {
    const score = audienceBlock[1].match(/"score"\s*:\s*"?(\d{1,3})"?/);
    if (score) rtAudienceScore = parsePercent(score[1]);
  }

  return {
    rtScore,
    rtAudienceScore,
    pageYear,
    pageName,
    via,
    ok: rtScore != null || rtAudienceScore != null,
  };
}

function cacheEntryFresh(entry, ttlMs) {
  const age = Date.now() - Date.parse(entry?.fetchedAt || "");
  return Number.isFinite(age) && age >= 0 && age < ttlMs;
}

async function fetchRtHtml(url) {
  const res = await fetch(url, {
    headers: {
      "User-Agent": UA,
      Accept: "text/html,application/xhtml+xml",
      "Accept-Language": "en-US,en;q=0.9",
      Referer: "https://www.rottentomatoes.com/",
    },
    signal: AbortSignal.timeout(20000),
  });
  const html = await res.text();
  return { status: res.status, html };
}

/**
 * Scrape RT Tomatometer scores for enriched shows. Cached by slug; caps live
 * fetches per refresh so a cold cache doesn't stall the whole pipeline.
 */
async function lookupRtScores(shows, opts = {}) {
  const fetchedAt = new Date().toISOString();
  const limit = Math.max(0, Number(opts.limit ?? DEFAULT_LIMIT) || DEFAULT_LIMIT);
  const concurrency = Math.max(
    1,
    Number(opts.concurrency ?? DEFAULT_CONCURRENCY) || DEFAULT_CONCURRENCY
  );

  const cache = store.readJson(CACHE_FILE, { entries: {} });
  cache.entries ||= {};

  const byKey = {};
  let cacheHits = 0;
  let softMisses = 0;
  let liveCalls = 0;
  let failedCalls = 0;

  const prioritized = [...(shows || [])].sort((a, b) => {
    // After ranking, fill visible cards first (lower rank # = higher on the list).
    const ar = Number(a.rank);
    const br = Number(b.rank);
    if (Number.isFinite(ar) && Number.isFinite(br) && ar !== br) return ar - br;
    return (
      Number(b.listHits || 0) - Number(a.listHits || 0) ||
      Number(b.popularity || 0) - Number(a.popularity || 0)
    );
  });

  const toFetch = [];
  for (const show of prioritized) {
    const key = String(show.tmdbId || titleToRtSlug(show.name) || "");
    if (!key) continue;
    const candidates = slugCandidates(show);
    if (!candidates.length) continue;

    let hit = null;
    for (const slug of candidates) {
      const entry = cache.entries[slug];
      if (!entry) continue;
      if (entry.miss && cacheEntryFresh(entry, MISS_TTL_MS)) {
        softMisses += 1;
        hit = { miss: true };
        break;
      }
      if (entry.data && cacheEntryFresh(entry, CACHE_TTL_MS)) {
        if (!pageMatchesShow(show, entry.data)) continue;
        cacheHits += 1;
        hit = entry.data;
        break;
      }
    }
    if (hit?.miss) continue;
    if (hit) {
      byKey[key] = hit;
      continue;
    }
    if (toFetch.length < limit) {
      toFetch.push({ show, key, candidates });
    }
  }

  await mapPool(toFetch, concurrency, async ({ show, key, candidates }) => {
    liveCalls += 1;
    let found = null;
    let lastStatus = 0;
    let audienceOnlyFallback = null;
    for (const slug of candidates) {
      const url = rtUrlForSlug(slug);
      try {
        const { status, html } = await fetchRtHtml(url);
        lastStatus = status;
        if (status === 404) {
          cache.entries[slug] = {
            fetchedAt: new Date().toISOString(),
            miss: true,
            missReason: "404",
          };
          continue;
        }
        if (status < 200 || status >= 300) {
          failedCalls += 1;
          continue;
        }
        const parsed = parseRtPage(html);
        if (!pageMatchesShow(show, parsed)) {
          // Keep the scraped payload under this slug for a different-era
          // namesake, but do not attach it to the current show.
          cache.entries[slug] = {
            fetchedAt: new Date().toISOString(),
            data: {
              rtScore: parsed.rtScore,
              rtAudienceScore: parsed.rtAudienceScore,
              rtSlug: slug,
              rtUrl: url,
              pageYear: parsed.pageYear,
              pageName: parsed.pageName,
              via: parsed.via,
            },
          };
          continue;
        }
        if (!parsed.ok) {
          cache.entries[slug] = {
            fetchedAt: new Date().toISOString(),
            miss: true,
            missReason: "no-score",
          };
          softMisses += 1;
          continue;
        }
        const payload = {
          rtScore: parsed.rtScore,
          rtAudienceScore: parsed.rtAudienceScore,
          rtSlug: slug,
          rtUrl: url,
          pageYear: parsed.pageYear,
          pageName: parsed.pageName,
          via: parsed.via,
        };
        cache.entries[slug] = {
          fetchedAt: new Date().toISOString(),
          data: payload,
        };
        // Prefer a page that actually has a Tomatometer; keep audience-only
        // as fallback if later candidates 404.
        if (parsed.rtScore != null) {
          found = payload;
          break;
        }
        if (!audienceOnlyFallback) audienceOnlyFallback = payload;
      } catch {
        failedCalls += 1;
      }
    }
    if (!found && audienceOnlyFallback) found = audienceOnlyFallback;
    if (found) {
      byKey[key] = found;
    } else if (lastStatus === 404) {
      softMisses += 1;
    }
  });

  store.writeJson(CACHE_FILE, cache);

  return {
    ok: failedCalls === 0,
    error: failedCalls ? `${failedCalls} RT scrape(s) failed` : null,
    note:
      softMisses > 0
        ? `${softMisses} title${softMisses === 1 ? "" : "s"} had no RT page/score`
        : null,
    byKey,
    fetchedAt,
    cacheHits,
    liveCalls,
    softMisses,
    failedCalls,
    limit,
  };
}

function enrichWithRt(shows, rtByKey) {
  return (shows || []).map((show) => {
    const key = String(show.tmdbId || titleToRtSlug(show.name) || "");
    const rt = key ? rtByKey[key] : null;
    return {
      ...show,
      // Prefer live RT Tomatometer over OMDb's sometimes-empty RT field.
      rtScore: rt?.rtScore ?? show.rtScore ?? null,
      rtAudienceScore: rt?.rtAudienceScore ?? show.rtAudienceScore ?? null,
      rtUrl: rt?.rtUrl || show.rtUrl || null,
      rtSlug: rt?.rtSlug || show.rtSlug || null,
    };
  });
}

module.exports = {
  titleToRtSlug,
  rtUrlForSlug,
  slugCandidates,
  showYear,
  yearsCompatible,
  pageMatchesShow,
  parseRtPage,
  lookupRtScores,
  enrichWithRt,
  CACHE_TTL_MS,
  DEFAULT_LIMIT,
};
