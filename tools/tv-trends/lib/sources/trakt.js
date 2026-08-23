"use strict";

const { fetchJson } = require("../http");

const TRAKT_API = "https://api.trakt.tv";
const PAGE_LIMIT = 100;
const MAX_PAGES = 2;

function emptyBucket() {
  return {
    score: 0,
    watchers: 0,
    plays: 0,
    lists: 0,
    rank: null,
    excerpts: [],
    links: [],
  };
}

function normalizeTitle(title) {
  return String(title || "")
    .toLowerCase()
    .replace(/\[.*?\]/g, " ")
    .replace(/\(.*?\)/g, " ")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function traktHeaders(clientId) {
  return {
    "Content-Type": "application/json",
    "trakt-api-version": "2",
    "trakt-api-key": clientId,
    // Cloudflare / Trakt reject bare Node fetch without a UA (403 HTML).
    "User-Agent": "tv-trends/1.0 (local dashboard; +https://github.com/jmc100-ai/roommatch)",
  };
}

async function fetchTraktList(path, clientId, { pages = MAX_PAGES } = {}) {
  const out = [];
  for (let page = 1; page <= pages; page++) {
    const url = `${TRAKT_API}${path}?page=${page}&limit=${PAGE_LIMIT}`;
    try {
      const rows = await fetchJson(url, { headers: traktHeaders(clientId) });
      if (!Array.isArray(rows) || !rows.length) break;
      out.push(...rows);
      if (rows.length < PAGE_LIMIT) break;
    } catch (err) {
      const msg = String(err?.message || err);
      // Cloudflare returns a full HTML page on 403 without User-Agent / bad key.
      if (/HTTP 403/.test(msg)) {
        throw new Error(
          "Trakt returned 403 (blocked). Check TRAKT_CLIENT_ID and that the server has the User-Agent fix; then restart and Refresh now."
        );
      }
      if (/<!DOCTYPE html>/i.test(msg)) {
        throw new Error(`Trakt request failed with an HTML error page (${msg.slice(0, 80)}…)`);
      }
      throw err;
    }
  }
  return out;
}

function showMeta(row) {
  const show = row?.show || row;
  if (!show?.title && !show?.ids) return null;
  const ids = show.ids || {};
  return {
    title: show.title || "",
    year: show.year || null,
    slug: ids.slug || null,
    tmdbId: ids.tmdb != null ? String(ids.tmdb) : null,
    imdbId: ids.imdb || null,
    traktId: ids.trakt != null ? String(ids.trakt) : null,
  };
}

function ensureBucket(index, meta) {
  const keys = [];
  if (meta.tmdbId) keys.push(["byTmdbId", meta.tmdbId]);
  if (meta.imdbId) keys.push(["byImdbId", meta.imdbId]);
  const nameKey = normalizeTitle(meta.title);
  if (nameKey) keys.push(["byName", nameKey]);

  let bucket = null;
  for (const [map, key] of keys) {
    if (index[map][key]) {
      bucket = index[map][key];
      break;
    }
  }
  if (!bucket) bucket = emptyBucket();

  for (const [map, key] of keys) {
    index[map][key] = bucket;
  }
  return bucket;
}

function addExcerpt(bucket, label, meta, detail) {
  if (bucket.excerpts.length >= 4) return;
  bucket.excerpts.push({
    title: `${meta.title} — ${label}`,
    detail,
    url: meta.slug ? `https://trakt.tv/shows/${meta.slug}` : null,
  });
}

function addLink(bucket, meta) {
  if (!meta.slug) return;
  const url = `https://trakt.tv/shows/${meta.slug}`;
  if (bucket.links.includes(url) || bucket.links.length >= 3) return;
  bucket.links.push(url);
}

/**
 * Merge Trakt chart rows into a shared index keyed by TMDB / IMDb / title.
 * score is a relative buzz magnitude (normalized later in ranking).
 */
function ingestList(index, rows, kind) {
  rows.forEach((row, i) => {
    const meta = showMeta(row);
    if (!meta) return;
    const bucket = ensureBucket(index, meta);
    const rank = i + 1;
    const watchers = Number(row.watchers ?? row.watcher_count ?? 0) || 0;
    const plays = Number(row.play_count ?? 0) || 0;
    const collected = Number(row.collected_count ?? row.collector_count ?? 0) || 0;

    // Rank boost: #1 ≈ 1.5×, falls toward 1.0 by ~#50
    const rankBoost = 1 + Math.max(0, (50 - rank) / 100);

    let delta = 0;
    if (kind === "trending") {
      delta = Math.max(watchers, 1) * 2.2 * rankBoost;
    } else if (kind === "watched") {
      delta = Math.max(watchers, 1) * 1.4 * rankBoost;
    } else if (kind === "played") {
      delta = Math.max(plays / 40, watchers, 1) * 1.1 * rankBoost;
    } else if (kind === "popular") {
      delta = (40 - Math.min(rank, 40)) * 1.5;
    }

    bucket.score += delta;
    bucket.watchers = Math.max(bucket.watchers, watchers);
    bucket.plays = Math.max(bucket.plays, plays, collected);
    bucket.lists += 1;
    if (bucket.rank == null || rank < bucket.rank) bucket.rank = rank;
    addExcerpt(
      bucket,
      kind,
      meta,
      kind === "trending"
        ? `${watchers} watching · #${rank}`
        : kind === "played"
          ? `${plays} plays · #${rank}`
          : kind === "watched"
            ? `${watchers} watchers · #${rank}`
            : `popular #${rank}`
    );
    addLink(bucket, meta);
  });
}

function lookupTrakt(index, show) {
  if (!index) return emptyBucket();
  if (show?.tmdbId != null && index.byTmdbId[String(show.tmdbId)]) {
    return index.byTmdbId[String(show.tmdbId)];
  }
  if (show?.imdbId && index.byImdbId[show.imdbId]) {
    return index.byImdbId[show.imdbId];
  }
  const nameKey = normalizeTitle(show?.name || show?.title);
  if (nameKey && index.byName[nameKey]) return index.byName[nameKey];
  return emptyBucket();
}

async function collectTrakt(clientId) {
  const fetchedAt = new Date().toISOString();
  if (!clientId) {
    return {
      ok: false,
      error: "TRAKT_CLIENT_ID missing",
      byTmdbId: {},
      byImdbId: {},
      byName: {},
      fetchedAt,
      counts: {},
    };
  }

  try {
    const index = { byTmdbId: {}, byImdbId: {}, byName: {} };
    const [trending, watched, played, popular] = await Promise.all([
      fetchTraktList("/shows/trending", clientId),
      fetchTraktList("/shows/watched/weekly", clientId),
      fetchTraktList("/shows/played/weekly", clientId),
      fetchTraktList("/shows/popular", clientId, { pages: 1 }),
    ]);

    ingestList(index, trending, "trending");
    ingestList(index, watched, "watched");
    ingestList(index, played, "played");
    ingestList(index, popular, "popular");

    return {
      ok: true,
      ...index,
      fetchedAt,
      counts: {
        trending: trending.length,
        watched: watched.length,
        played: played.length,
        popular: popular.length,
        matched: Object.keys(index.byTmdbId).length,
      },
    };
  } catch (err) {
    return {
      ok: false,
      error: err.message,
      byTmdbId: {},
      byImdbId: {},
      byName: {},
      fetchedAt,
      counts: {},
    };
  }
}

module.exports = {
  collectTrakt,
  lookupTrakt,
  emptyBucket,
  normalizeTitle,
  ingestList,
  showMeta,
};
