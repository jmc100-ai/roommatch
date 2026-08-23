"use strict";

/**
 * Runs taste re-ranking off the main thread so /api/dashboard and clicks
 * stay responsive while ~1k shows are rescored (~2s on the main thread).
 */
const { parentPort, workerData } = require("worker_threads");
const { rankShows } = require("./ranking");
const { buildTasteProfile, summarizeTasteProfile } = require("./taste-profile");

try {
  const { shows, settings, watchState, tasteState } = workerData || {};
  const list = Array.isArray(shows) ? shows : [];
  const tasteProfile = buildTasteProfile(
    watchState || {},
    new Map(list.map((show) => [String(show.tmdbId), show])),
    tasteState || {}
  );
  const ranked = rankShows(list, settings || {}, tasteProfile);
  parentPort.postMessage({
    ok: true,
    shows: ranked,
    tasteProfile: summarizeTasteProfile(tasteProfile, settings || {}),
  });
} catch (err) {
  parentPort.postMessage({
    ok: false,
    error: err?.message || String(err),
  });
}
