"use strict";

const fs = require("fs");
const path = require("path");
const {
  DATA_DIR,
  DEFAULT_SETTINGS,
  DEFAULT_GENRE_BOOSTS,
  GENRE_BOOST_MAX,
  ensureDataDir,
} = require("./config");
const DEFAULT_FAVORITES = [{ tmdbId: 93740, name: "Foundation" }];

function filePath(name) {
  return path.join(DATA_DIR, name);
}

function readJson(name, fallback) {
  ensureDataDir();
  const fp = filePath(name);
  if (!fs.existsSync(fp)) return structuredClone(fallback);
  try {
    return JSON.parse(fs.readFileSync(fp, "utf8"));
  } catch {
    return structuredClone(fallback);
  }
}

function writeJson(name, value, { pretty = true } = {}) {
  ensureDataDir();
  const fp = filePath(name);
  const tmp = `${fp}.${process.pid}.tmp`;
  const text = pretty ? JSON.stringify(value, null, 2) : JSON.stringify(value);
  fs.writeFileSync(tmp, text, "utf8");
  fs.renameSync(tmp, fp);
}

function clampBoost(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(GENRE_BOOST_MAX, n));
}

/** Legacy UI stored 0–2 multipliers; convert using former loved/soft base points. */
function migrateGenreBoosts(savedBoosts) {
  if (!savedBoosts || typeof savedBoosts !== "object") return {};
  const values = Object.values(savedBoosts)
    .map(Number)
    .filter((n) => Number.isFinite(n));
  if (!values.length) return {};
  if (Math.max(...values) > 2) {
    return Object.fromEntries(
      Object.entries(savedBoosts).map(([key, value]) => [key, clampBoost(value)])
    );
  }
  const out = {};
  for (const [key, value] of Object.entries(savedBoosts)) {
    const mult = Number(value);
    if (!Number.isFinite(mult)) continue;
    const base = DEFAULT_GENRE_BOOSTS[key] ?? 8;
    out[key] = clampBoost(Math.round(mult * base * 10) / 10);
  }
  return out;
}

function migrateWeights(savedWeights) {
  const weights = { ...(savedWeights || {}) };
  // Legacy Reddit buzz weight → Trakt.
  if (weights.trakt == null && weights.reddit != null) {
    weights.trakt = weights.reddit;
  }
  delete weights.reddit;
  return weights;
}

function getSettings() {
  const saved = readJson("settings.json", {});
  const { boostGenres, softBoostGenres, preferredGenres, ...restSaved } = saved;
  const migratedBoosts = migrateGenreBoosts(saved.genreBoosts);
  return {
    ...structuredClone(DEFAULT_SETTINGS),
    ...restSaved,
    weights: {
      ...DEFAULT_SETTINGS.weights,
      ...migrateWeights(saved.weights),
    },
    genreBoosts: {
      ...DEFAULT_SETTINGS.genreBoosts,
      ...migratedBoosts,
    },
    genreBoostMax: GENRE_BOOST_MAX,
  };
}

function saveSettings(partial) {
  const current = getSettings();
  const nextBoosts = {
    ...current.genreBoosts,
    ...(partial.genreBoosts
      ? Object.fromEntries(
          Object.entries(partial.genreBoosts).map(([key, value]) => [
            key,
            clampBoost(value),
          ])
        )
      : {}),
  };
  const {
    boostGenres: _b,
    softBoostGenres: _s,
    preferredGenres: _p,
    ...restPartial
  } = partial || {};
  const next = {
    ...current,
    ...restPartial,
    weights: migrateWeights({ ...current.weights, ...(partial.weights || {}) }),
    genreBoosts: nextBoosts,
    genreBoostMax: GENRE_BOOST_MAX,
  };
  delete next.boostGenres;
  delete next.softBoostGenres;
  delete next.preferredGenres;
  writeJson("settings.json", next);
  return next;
}

function normalizeFavorites(favorites) {
  const seen = new Set();
  const normalized = [];
  for (const favorite of Array.isArray(favorites) ? favorites : []) {
    const tmdbId = Number(favorite?.tmdbId ?? favorite?.id);
    const name = String(favorite?.name || "").trim();
    const key = Number.isFinite(tmdbId) && tmdbId > 0
      ? `id:${tmdbId}`
      : `name:${name.toLowerCase()}`;
    if ((!name && !Number.isFinite(tmdbId)) || seen.has(key)) continue;
    seen.add(key);
    normalized.push({
      ...(Number.isFinite(tmdbId) && tmdbId > 0 ? { tmdbId } : {}),
      ...(name ? { name } : {}),
    });
  }
  return normalized;
}

function getFavorites() {
  const fp = filePath("favorites.json");
  const favorites = normalizeFavorites(readJson("favorites.json", DEFAULT_FAVORITES));
  if (!fs.existsSync(fp)) writeJson("favorites.json", favorites);
  return favorites;
}

function saveFavorites(favorites) {
  const next = normalizeFavorites(favorites);
  writeJson("favorites.json", next);
  return next;
}

const VALID_REACTIONS = new Set(["dislike", "like", "love"]);
const VALID_WATCH_STATUSES = new Set(["want", "watching", "watched", "not_for_us"]);

function getWatchState() {
  return readJson("watch-state.json", {});
}

function normalizeReaction(reaction) {
  if (!reaction || reaction === "none") return null;
  const value = String(reaction).trim().toLowerCase();
  return VALID_REACTIONS.has(value) ? value : null;
}

function hasWatchStatus(entry) {
  return VALID_WATCH_STATUSES.has(entry?.status);
}

function hasReaction(entry) {
  return VALID_REACTIONS.has(entry?.reaction);
}

function hasSeasonProgress(entry) {
  return (Array.isArray(entry?.seasonsWatched) && entry.seasonsWatched.length > 0) ||
    Number.isInteger(entry?.currentSeason);
}

function isEmptyWatchEntry(entry) {
  return !hasWatchStatus(entry) && !hasReaction(entry) && !hasSeasonProgress(entry);
}

/** Last fully finished season for a catalog show — never the airing/upcoming one. */
function lastCompleteSeason(show) {
  if (!show || typeof show !== "object") return null;
  const releaseState = String(show.releaseState || "");
  const lastAired = Number(show.lastAiredSeasonNumber);
  const next = Number(show.nextSeasonNumber);
  const season = Number(show.seasonNumber);
  const total = Number(show.totalSeasons);
  const status = String(show.status || "").toLowerCase();

  if (releaseState === "upcoming") return null;

  if (releaseState === "releasing") {
    const airing =
      Number.isInteger(next) && next > 0
        ? next
        : Number.isInteger(season) && season > 0
          ? season
          : null;
    if (airing == null) return null;
    return airing > 1 ? airing - 1 : null;
  }

  if (releaseState === "series_ended" || /^(ended|canceled|cancelled)$/.test(status)) {
    if (Number.isInteger(lastAired) && lastAired > 0) return lastAired;
    if (Number.isInteger(total) && total > 0) return total;
    if (Number.isInteger(season) && season > 0) return season;
    return null;
  }

  if (releaseState === "current_season_complete") {
    if (Number.isInteger(lastAired) && lastAired > 0) return lastAired;
    if (Number.isInteger(season) && season > 0) return season;
    return null;
  }

  // Unknown release state: only invent progress for clearly ended shows.
  if (/ended|canceled|cancelled/.test(status)) {
    if (Number.isInteger(lastAired) && lastAired > 0) return lastAired;
    if (Number.isInteger(total) && total > 0) return total;
  }
  return null;
}

function seasonsThrough(last) {
  const n = Number(last);
  if (!Number.isInteger(n) || n < 1) return [];
  return Array.from({ length: n }, (_, index) => index + 1);
}

function firstUnwatchedSeason(seasonsWatched, totalSeasons) {
  const watched = new Set(
    (Array.isArray(seasonsWatched) ? seasonsWatched : [])
      .map(Number)
      .filter((season) => Number.isInteger(season) && season > 0)
  );
  const total = Number(totalSeasons);
  const ceiling = Number.isInteger(total) && total > 0
    ? total
    : Math.max(1, ...(watched.size ? watched : [0]));
  for (let season = 1; season <= ceiling; season += 1) {
    if (!watched.has(season)) return season;
  }
  return Number.isInteger(total) && total > 0 ? null : 1;
}

function normalizeSeasonProgress(seasonsWatched, currentSeason, totalSeasons) {
  const max = Number(totalSeasons);
  const hasMax = Number.isInteger(max) && max > 0;
  const watched = [...new Set(
    (Array.isArray(seasonsWatched) ? seasonsWatched : [])
      .map(Number)
      .filter((season) => Number.isInteger(season) && season > 0 && (!hasMax || season <= max))
  )].sort((a, b) => a - b);
  const current = Number(currentSeason);
  const normalizedCurrent =
    Number.isInteger(current) && current > 0 && (!hasMax || current <= max)
      ? current
      : null;
  return {
    seasonsWatched: watched.filter((season) => season !== normalizedCurrent),
    currentSeason: normalizedCurrent,
  };
}

/** Aggressive migrate: fill seasons on watched rows that never had season fields. */
function applyWatchedSeasonBackfill(entry, catalogShow) {
  if (!entry || entry.status !== "watched") return entry;
  if (Object.prototype.hasOwnProperty.call(entry, "seasonsWatched")) return entry;
  const last = lastCompleteSeason({ ...entry, ...(catalogShow || {}) });
  if (last == null) return entry;
  const next = { ...entry, seasonsWatched: seasonsThrough(last) };
  delete next.currentSeason;
  return next;
}

function normalizeWatchMetadata(metadata) {
  if (!metadata || typeof metadata !== "object") return {};
  const normalizeList = (values, limit) => Array.isArray(values)
    ? [...new Set(values.map((value) => String(value).trim()).filter(Boolean))].slice(0, limit)
    : [];
  const providers = normalizeList(metadata.providers, 12);
  const genres = normalizeList(metadata.genres, 12);
  const keywords = normalizeList(metadata.keywords, 30);
  const inferredTags = normalizeList(metadata.inferredTags || metadata.tags, 20);
  const inferredThemes = Array.isArray(metadata.inferredThemes)
    ? metadata.inferredThemes
        .map((theme) => ({
          key: String(theme?.key || "").trim(),
          label: String(theme?.label || "").trim(),
          confidence: Math.max(0, Math.min(1, Number(theme?.confidence) || 0)),
          evidence: normalizeList(theme?.evidence, 4),
        }))
        .filter((theme) => theme.key && theme.label && theme.confidence >= 0.45)
        .slice(0, 12)
    : [];
  const textFields = [
    "name",
    "posterUrl",
    "network",
    "overview",
    "releaseState",
    "nextEpisodeDate",
    "firstAirDate",
  ];
  const normalized = {};
  for (const field of textFields) {
    const value = String(metadata[field] || "").trim();
    if (value) normalized[field] = value;
  }
  if (providers.length) normalized.providers = providers;
  if (genres.length) normalized.genres = genres;
  if (keywords.length) normalized.keywords = keywords;
  if (inferredTags.length) normalized.inferredTags = inferredTags;
  if (inferredThemes.length) normalized.inferredThemes = inferredThemes;
  for (const field of [
    "seasonNumber",
    "nextSeasonNumber",
    "lastAiredSeasonNumber",
    "episodesAired",
    "episodesTotal",
    "totalSeasons",
    "totalEpisodes",
    "imdbRating",
    "imdbVotes",
    "tmdbRating",
    "tmdbVotes",
  ]) {
    const value = Number(metadata[field]);
    if (Number.isFinite(value) && value >= 0) normalized[field] = value;
  }
  const showType = String(metadata.type || "").trim();
  if (showType) normalized.type = showType;
  if (typeof metadata.isProcedural === "boolean") normalized.isProcedural = metadata.isProcedural;
  return normalized;
}

function hydrateWatchStateMetadata(shows) {
  const all = getWatchState();
  const byId = new Map((shows || []).map((show) => [String(show.tmdbId), show]));
  let changed = false;
  for (const [id, entry] of Object.entries(all)) {
    const source = byId.get(id);
    if (!source) continue;
    let merged = { ...entry, ...normalizeWatchMetadata(source) };
    // Hydration enriches old history but is not a new taste mark. Preserve the
    // original timestamps so a profile reset keeps excluding older choices.
    merged.updatedAt = entry.updatedAt;
    merged.reactionUpdatedAt = entry.reactionUpdatedAt || null;
    merged.reaction = normalizeReaction(entry.reaction);
    if (!hasWatchStatus(merged)) delete merged.status;
    if (!hasReaction(merged)) {
      delete merged.reaction;
      delete merged.reactionUpdatedAt;
    }
    // Preserve whether seasonsWatched was already present before metadata merge.
    if (!Object.prototype.hasOwnProperty.call(entry, "seasonsWatched")) {
      delete merged.seasonsWatched;
    } else {
      merged.seasonsWatched = entry.seasonsWatched;
    }
    if (Object.prototype.hasOwnProperty.call(entry, "currentSeason")) {
      merged.currentSeason = entry.currentSeason;
    }
    merged = applyWatchedSeasonBackfill(merged, source);
    if (JSON.stringify(merged) !== JSON.stringify(entry)) {
      all[id] = merged;
      changed = true;
    }
  }
  if (changed) writeJson("watch-state.json", all);
  return all;
}

function getTasteProfileState() {
  return readJson("taste-profile-state.json", { resetAt: null });
}

function resetTasteProfile() {
  const state = { resetAt: new Date().toISOString() };
  writeJson("taste-profile-state.json", state);
  return state;
}

function setWatchState(tmdbId, status, metadata) {
  const all = getWatchState();
  const id = String(tmdbId);
  const previous = all[id] || {};
  const nextStatus = !status || status === "none" ? null : status;
  const normalizedMetadata = normalizeWatchMetadata(metadata);

  if (!nextStatus) {
    if (!hasReaction(previous)) {
      delete all[id];
    } else {
      const kept = {
        ...previous,
        ...normalizedMetadata,
        reaction: previous.reaction,
        reactionUpdatedAt: previous.reactionUpdatedAt || null,
      };
      delete kept.status;
      delete kept.sortIndex;
      delete kept.seasonsWatched;
      delete kept.currentSeason;
      // Clearing watch status is not a new taste mark for status-based learning.
      kept.updatedAt = previous.updatedAt || null;
      all[id] = kept;
    }
  } else {
    if (!VALID_WATCH_STATUSES.has(nextStatus)) {
      throw new Error("invalid watch status");
    }
    const statusChanged = previous.status !== nextStatus;
    const statusEntryCount = Object.values(all).filter((entry) => entry?.status === nextStatus).length;
    const maxSortIndex = Object.values(all).reduce((max, entry) => {
      if (entry?.status !== nextStatus) return max;
      const index = Number(entry.sortIndex);
      return Number.isFinite(index) ? Math.max(max, index) : max;
    }, -1);
    const next = {
      ...previous,
      ...normalizedMetadata,
      status: nextStatus,
      sortIndex:
        statusChanged || !Number.isFinite(Number(previous.sortIndex))
          ? Math.max(maxSortIndex + 1, statusEntryCount)
          : Number(previous.sortIndex),
      updatedAt: new Date().toISOString(),
    };
    if (hasReaction(previous)) {
      next.reaction = previous.reaction;
      next.reactionUpdatedAt = previous.reactionUpdatedAt || null;
    } else {
      delete next.reaction;
      delete next.reactionUpdatedAt;
    }

    if (nextStatus === "not_for_us") {
      delete next.seasonsWatched;
      delete next.currentSeason;
    } else if (statusChanged && nextStatus === "watched") {
      const last = lastCompleteSeason({ ...previous, ...normalizedMetadata });
      if (last != null) {
        next.seasonsWatched = seasonsThrough(last);
        delete next.currentSeason;
      }
    } else if (statusChanged && nextStatus === "want") {
      next.currentSeason =
        firstUnwatchedSeason(previous.seasonsWatched, next.totalSeasons ?? previous.totalSeasons) || 1;
    } else if (statusChanged && nextStatus === "watching") {
      next.currentSeason =
        firstUnwatchedSeason(previous.seasonsWatched, next.totalSeasons ?? previous.totalSeasons) || 1;
    }

    all[id] = next;
  }
  writeJson("watch-state.json", all);
  return all;
}

function setSeasonProgress(tmdbId, seasonsWatched, currentSeason, metadata) {
  const all = getWatchState();
  const id = String(tmdbId);
  const previous = all[id] || {};
  const normalizedMetadata = normalizeWatchMetadata(metadata);
  const progress = normalizeSeasonProgress(
    seasonsWatched,
    currentSeason,
    normalizedMetadata.totalSeasons ?? previous.totalSeasons
  );
  const next = {
    ...previous,
    ...normalizedMetadata,
    ...progress,
    updatedAt: previous.updatedAt || new Date().toISOString(),
  };
  if (!progress.seasonsWatched.length) delete next.seasonsWatched;
  if (progress.currentSeason == null) delete next.currentSeason;
  if (isEmptyWatchEntry(next)) delete all[id];
  else all[id] = next;
  writeJson("watch-state.json", all);
  return all;
}

function setShowReaction(tmdbId, reaction, metadata) {
  const all = getWatchState();
  const id = String(tmdbId);
  const previous = all[id] || {};
  const nextReaction = normalizeReaction(reaction);

  if (!nextReaction) {
    if (!hasWatchStatus(previous) && !hasSeasonProgress(previous)) {
      delete all[id];
    } else {
      const kept = {
        ...previous,
        ...normalizeWatchMetadata(metadata),
        status: previous.status,
        sortIndex: previous.sortIndex,
        updatedAt: previous.updatedAt || null,
      };
      delete kept.reaction;
      delete kept.reactionUpdatedAt;
      all[id] = kept;
    }
  } else {
    const next = {
      ...previous,
      ...normalizeWatchMetadata(metadata),
      reaction: nextReaction,
      reactionUpdatedAt: new Date().toISOString(),
    };
    if (hasWatchStatus(previous)) {
      next.status = previous.status;
      next.sortIndex = previous.sortIndex;
      next.updatedAt = previous.updatedAt || null;
    } else {
      delete next.status;
      delete next.sortIndex;
      // Reaction-only rows still need an updatedAt for hydration/history sorting.
      next.updatedAt = previous.updatedAt || next.reactionUpdatedAt;
    }
    all[id] = next;
  }

  if (all[id] && isEmptyWatchEntry(all[id])) delete all[id];
  writeJson("watch-state.json", all);
  return all;
}

function reorderWatchState(status, orderedIds) {
  if (!["want", "watching"].includes(status)) {
    throw new Error("invalid reorder status");
  }
  const all = getWatchState();
  const entries = Object.entries(all).filter(([, entry]) => entry?.status === status);
  const validIds = new Set(entries.map(([id]) => id));
  const seen = new Set();
  const normalizedIds = [];

  for (const value of Array.isArray(orderedIds) ? orderedIds : []) {
    const id = String(value);
    if (!validIds.has(id) || seen.has(id)) continue;
    seen.add(id);
    normalizedIds.push(id);
  }

  entries
    .sort(([, a], [, b]) => {
      const aIndex = Number(a.sortIndex);
      const bIndex = Number(b.sortIndex);
      if (Number.isFinite(aIndex) && Number.isFinite(bIndex)) return aIndex - bIndex;
      if (Number.isFinite(aIndex)) return -1;
      if (Number.isFinite(bIndex)) return 1;
      return String(b.updatedAt || "").localeCompare(String(a.updatedAt || ""));
    })
    .forEach(([id]) => {
      if (!seen.has(id)) normalizedIds.push(id);
    });

  normalizedIds.forEach((id, sortIndex) => {
    all[id] = { ...all[id], sortIndex };
  });
  // Compact write — pretty-printing this file on every drag was sync-blocking.
  writeJson("watch-state.json", all, { pretty: false });
  return all;
}

function getSnapshot() {
  return readJson("snapshot.json", null);
}

function saveSnapshot(snapshot) {
  writeJson("snapshot.json", snapshot);
  return snapshot;
}

function getAlerts() {
  return readJson("alerts.json", { pending: [], history: [], lastNotifiedDate: null });
}

function saveAlerts(alerts) {
  writeJson("alerts.json", alerts);
  return alerts;
}

function getCacheMeta() {
  return readJson("cache-meta.json", {});
}

function saveCacheMeta(meta) {
  writeJson("cache-meta.json", meta);
  return meta;
}

function getRankedCache() {
  return readJson("ranked.json", null);
}

function saveRankedCache(payload) {
  writeJson("ranked.json", payload);
  return payload;
}

const {
  EMPTY_DOC: EMPTY_SUBSCRIPTIONS,
  normalizeDoc: normalizeSubscriptionsDoc,
} = require("./subscriptions");

function getSubscriptions() {
  return normalizeSubscriptionsDoc(readJson("subscriptions.json", EMPTY_SUBSCRIPTIONS));
}

function saveSubscriptions(partial) {
  const current = getSubscriptions();
  const next = normalizeSubscriptionsDoc({
    ...current,
    ...(partial || {}),
    notifyEmail:
      partial && Object.prototype.hasOwnProperty.call(partial, "notifyEmail")
        ? partial.notifyEmail
        : current.notifyEmail,
    subscriptions: Array.isArray(partial?.subscriptions)
      ? partial.subscriptions
      : current.subscriptions,
  });
  writeJson("subscriptions.json", next);
  return next;
}

module.exports = {
  readJson,
  writeJson,
  getSettings,
  saveSettings,
  getFavorites,
  saveFavorites,
  getWatchState,
  setWatchState,
  setSeasonProgress,
  setShowReaction,
  normalizeSeasonProgress,
  lastCompleteSeason,
  seasonsThrough,
  firstUnwatchedSeason,
  applyWatchedSeasonBackfill,
  normalizeReaction,
  VALID_REACTIONS,
  VALID_WATCH_STATUSES,
  reorderWatchState,
  normalizeWatchMetadata,
  hydrateWatchStateMetadata,
  getTasteProfileState,
  resetTasteProfile,
  getSnapshot,
  saveSnapshot,
  getAlerts,
  saveAlerts,
  getCacheMeta,
  saveCacheMeta,
  getRankedCache,
  saveRankedCache,
  getSubscriptions,
  saveSubscriptions,
};
