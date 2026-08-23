"use strict";

const store = require("../store");
const { fetchJson, mapPool } = require("../http");

const OMDB_URL = "https://www.omdbapi.com/";
const CACHE_FILE = "omdb-cache.json";
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const CONCURRENCY = 4;

/** OMDb returns Response:False for both missing titles and hard API problems. */
const HARD_FALSE_RE = /request limit|invalid api key|not authorized|too many/i;

function nullableNumber(value) {
  if (value == null || value === "" || value === "N/A") return null;
  const number = Number(String(value).replace(/,/g, ""));
  return Number.isFinite(number) ? number : null;
}

function isHardOmdbFalse(payload) {
  return HARD_FALSE_RE.test(String(payload?.Error || ""));
}

function parseOmdbResponse(payload) {
  if (!payload || payload.Response === "False") return null;
  const rottenTomatoes = (payload.Ratings || []).find(
    (rating) => rating?.Source === "Rotten Tomatoes"
  );
  const rtMatch = String(rottenTomatoes?.Value || "").match(/^(\d{1,3})%$/);
  const rtScore = rtMatch ? Math.max(0, Math.min(100, Number(rtMatch[1]))) : null;

  return {
    imdbRating: nullableNumber(payload.imdbRating),
    imdbVotes: nullableNumber(payload.imdbVotes),
    metascore: nullableNumber(payload.Metascore),
    rtScore,
  };
}

function softMissNote(count) {
  if (!count) return null;
  return `${count} title${count === 1 ? "" : "s"} had no OMDb match`;
}

async function lookupOmdb(imdbIds, apiKey) {
  const fetchedAt = new Date().toISOString();
  const ids = [...new Set((imdbIds || []).filter((id) => /^tt\d+$/.test(id)))];
  if (!apiKey) {
    return {
      ok: false,
      skipped: true,
      error: "OMDB_API_KEY missing; OMDb enrichment skipped",
      byId: {},
      fetchedAt,
      cacheHits: 0,
      liveCalls: 0,
      softMisses: 0,
      failedCalls: 0,
    };
  }
  if (!ids.length) {
    return {
      ok: true,
      skipped: true,
      byId: {},
      fetchedAt,
      cacheHits: 0,
      liveCalls: 0,
      softMisses: 0,
      failedCalls: 0,
    };
  }

  const cache = store.readJson(CACHE_FILE, { entries: {} });
  cache.entries ||= {};
  const byId = {};
  const misses = [];
  let cacheHits = 0;
  let softMisses = 0;

  for (const id of ids) {
    const cached = cache.entries[id];
    const age = Date.now() - Date.parse(cached?.fetchedAt || "");
    if (cached && Number.isFinite(age) && age < CACHE_TTL_MS) {
      cacheHits += 1;
      if (cached.data) byId[id] = cached.data;
      else softMisses += 1;
    } else {
      misses.push(id);
    }
  }

  let failedCalls = 0;
  let liveSoftMisses = 0;
  await mapPool(misses, CONCURRENCY, async (id) => {
    try {
      const url = new URL(OMDB_URL);
      url.searchParams.set("i", id);
      url.searchParams.set("apikey", apiKey);
      const payload = await fetchJson(url.toString(), { timeoutMs: 15000 }, 1);
      const parsed = parseOmdbResponse(payload);
      if (!parsed) {
        if (payload?.Response === "False" && !isHardOmdbFalse(payload)) {
          // Expected miss (not in OMDb / bad id) — cache so we don't re-hit every refresh.
          liveSoftMisses += 1;
          cache.entries[id] = {
            fetchedAt: new Date().toISOString(),
            data: null,
            miss: true,
            missReason: String(payload?.Error || "not found"),
          };
          return;
        }
        failedCalls += 1;
        if (cache.entries[id]?.data) byId[id] = cache.entries[id].data;
        return;
      }
      byId[id] = parsed;
      cache.entries[id] = { fetchedAt: new Date().toISOString(), data: parsed };
    } catch {
      failedCalls += 1;
      if (cache.entries[id]?.data) byId[id] = cache.entries[id].data;
    }
  });

  softMisses += liveSoftMisses;
  store.writeJson(CACHE_FILE, cache);

  const note = softMissNote(softMisses);
  return {
    ok: failedCalls === 0,
    error: failedCalls ? `${failedCalls} OMDb lookup(s) failed` : null,
    note,
    byId,
    fetchedAt,
    cacheHits,
    liveCalls: misses.length,
    softMisses,
    failedCalls,
  };
}

module.exports = {
  lookupOmdb,
  parseOmdbResponse,
  isHardOmdbFalse,
  softMissNote,
  CACHE_TTL_MS,
};
