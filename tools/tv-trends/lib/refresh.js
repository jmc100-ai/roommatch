"use strict";

const { getConfig } = require("./config");
const store = require("./store");
const { collectTmdb } = require("./sources/tmdb");
const { collectTrakt, lookupTrakt, emptyBucket } = require("./sources/trakt");
const { lookupRatings } = require("./sources/imdb");
const { lookupOmdb } = require("./sources/omdb");
const { lookupRtScores, enrichWithRt } = require("./sources/rt");
const { rankShows, normalizeMatchScores } = require("./ranking");
const { buildTasteProfile, summarizeTasteProfile } = require("./taste-profile");
const { inferThemes } = require("./theme-inference");
const { mockRefreshPayload } = require("./mock");
const { detectNewTrends } = require("./alerts");
const { curateShowProviders } = require("./providers");

let _inflight = null;
let _status = {
  running: false,
  lastStartedAt: null,
  lastFinishedAt: null,
  lastError: null,
  lastResultSummary: null,
};

function getRefreshStatus() {
  return { ..._status };
}

function mergeShows(tmdbShows, traktIndex, imdbById) {
  return tmdbShows.map((s) => {
    const trakt = lookupTrakt(traktIndex, s);
    const imdb = s.imdbId ? imdbById[s.imdbId] : null;
    return {
      ...s,
      trakt: trakt || emptyBucket(),
      imdbRating: imdb?.rating ?? null,
      imdbVotes: imdb?.votes ?? 0,
    };
  });
}

function enrichWithOmdb(shows, omdbById) {
  return shows.map((show) => {
    const omdb = show.imdbId ? omdbById[show.imdbId] : null;
    return {
      ...show,
      imdbRating: show.imdbRating ?? omdb?.imdbRating ?? null,
      imdbVotes: show.imdbVotes || omdb?.imdbVotes || 0,
      rtScore: omdb?.rtScore ?? null,
      metascore: omdb?.metascore ?? null,
    };
  });
}

async function collectLive(cfg, settings, favorites) {
  const tmdb = await collectTmdb(
    cfg.tmdbApiKey,
    settings.watchRegion || cfg.watchRegion,
    favorites
  );
  const trakt = await collectTrakt(cfg.traktClientId);
  const imdbIds = (tmdb.shows || []).map((s) => s.imdbId).filter(Boolean);
  const imdb = await lookupRatings(imdbIds);
  const merged = mergeShows(tmdb.shows || [], trakt, imdb.byId || {});
  const omdb = await lookupOmdb(imdbIds, cfg.omdbApiKey);
  const withOmdb = enrichWithOmdb(merged, omdb.byId || {});
  const rt = await lookupRtScores(withOmdb, {
    limit: cfg.rtScrapeLimit,
    concurrency: cfg.rtScrapeConcurrency,
  });
  const enriched = enrichWithRt(withOmdb, rt.byKey || {});
  return {
    shows: enriched,
    sources: {
      tmdb: {
        ok: tmdb.ok,
        error: tmdb.error || null,
        fetchedAt: tmdb.fetchedAt,
        candidateCount: tmdb.candidateCount,
        qualifiedCandidateCount: tmdb.qualifiedCandidateCount,
        prefilteredCount: tmdb.prefilteredCount,
        enrichedCount: tmdb.enrichedCount,
        successfulEnrichedCount: tmdb.successfulEnrichedCount,
        enrichmentErrorCount: tmdb.enrichmentErrorCount,
        enrichmentLimit: tmdb.enrichmentLimit,
        droppedByLimit: tmdb.droppedByLimit,
      },
      trakt: {
        ok: trakt.ok,
        error: trakt.error || null,
        fetchedAt: trakt.fetchedAt,
        counts: trakt.counts || null,
      },
      imdb: { ok: imdb.ok, error: imdb.error || null, fetchedAt: imdb.fetchedAt, fileMtime: imdb.fileMtime || null },
      omdb: {
        ok: omdb.ok,
        error: omdb.error || null,
        note: omdb.note || null,
        fetchedAt: omdb.fetchedAt,
        skipped: !!omdb.skipped,
        cacheHits: omdb.cacheHits || 0,
        liveCalls: omdb.liveCalls || 0,
        softMisses: omdb.softMisses || 0,
        failedCalls: omdb.failedCalls || 0,
      },
      rt: {
        ok: rt.ok,
        error: rt.error || null,
        note: rt.note || null,
        fetchedAt: rt.fetchedAt,
        cacheHits: rt.cacheHits || 0,
        liveCalls: rt.liveCalls || 0,
        softMisses: rt.softMisses || 0,
        failedCalls: rt.failedCalls || 0,
        scored: Object.keys(rt.byKey || {}).length,
        limit: rt.limit || null,
      },
    },
    fetchedAt: new Date().toISOString(),
    mock: false,
  };
}

async function runRefresh(opts = {}) {
  if (_inflight) return _inflight;

  _inflight = (async () => {
    _status = {
      ..._status,
      running: true,
      lastStartedAt: new Date().toISOString(),
      lastError: null,
    };

    try {
      const cfg = getConfig();
      const settings = store.getSettings();
      const favorites = store.getFavorites();
      const useMock =
        opts.mock === true ||
        cfg.mockMode ||
        (!cfg.tmdbApiKey && opts.allowMock !== false);

      const collected = useMock ? mockRefreshPayload() : await collectLive(cfg, settings, favorites);
      const themeEnrichedShows = collected.shows.map((show) => ({
        ...show,
        inferredThemes: inferThemes(show),
      }));
      const watchState = store.hydrateWatchStateMetadata(themeEnrichedShows);
      const tasteState = store.getTasteProfileState();
      const tasteProfile = buildTasteProfile(
        watchState,
        new Map(themeEnrichedShows.map((show) => [String(show.tmdbId), show])),
        tasteState
      );
      // Attach watch marks before ranking so Want/Watching/love floors apply
      // during score (not only as post-hoc display fields).
      const showsWithState = themeEnrichedShows.map((show) => {
        const entry = watchState[String(show.tmdbId)] || {};
        return {
          ...show,
          watchStatus: entry.status || "none",
          reaction: entry.reaction || "none",
        };
      });
      const ranked = rankShows(showsWithState, settings, tasteProfile);
      let withState = ranked.map((s) => {
        const entry = watchState[String(s.tmdbId)] || {};
        return {
          ...s,
          watchStatus: entry.status || "none",
          reaction: entry.reaction || "none",
        };
      });

      // Second RT pass: pre-rank scrape is capped and popularity-ordered, so mid-list
      // titles (e.g. Maximum Pleasure Guaranteed) can miss Tomatometer. Backfill by
      // final rank so visible cards get scores first.
      if (!useMock) {
        const needingRt = withState.filter(
          (s) => s.rtScore == null && s.rtAudienceScore == null
        );
        if (needingRt.length) {
          const backfillLimit = Math.max(
            50,
            Math.min(200, Number(cfg.rtScrapeLimit) || 150)
          );
          const rtBackfill = await lookupRtScores(needingRt, {
            limit: backfillLimit,
            concurrency: cfg.rtScrapeConcurrency,
          });
          withState = enrichWithRt(withState, rtBackfill.byKey || {});
          const prev = collected.sources?.rt || {};
          collected.sources = {
            ...collected.sources,
            rt: {
              ...prev,
              ok: prev.ok !== false && rtBackfill.ok !== false,
              error: rtBackfill.error || prev.error || null,
              note: [prev.note, rtBackfill.note].filter(Boolean).join(" · ") || null,
              fetchedAt: rtBackfill.fetchedAt || prev.fetchedAt,
              cacheHits: (prev.cacheHits || 0) + (rtBackfill.cacheHits || 0),
              liveCalls: (prev.liveCalls || 0) + (rtBackfill.liveCalls || 0),
              softMisses: (prev.softMisses || 0) + (rtBackfill.softMisses || 0),
              failedCalls: (prev.failedCalls || 0) + (rtBackfill.failedCalls || 0),
              scored: Object.keys(rtBackfill.byKey || {}).length,
              backfillLiveCalls: rtBackfill.liveCalls || 0,
              limit: rtBackfill.limit || null,
            },
          };
        }
      }

      const previous = store.getSnapshot();
      const alerts = detectNewTrends(previous, withState, settings);

      const payload = {
        generatedAt: new Date().toISOString(),
        fetchedAt: collected.fetchedAt,
        mock: !!collected.mock,
        sources: collected.sources,
        settingsSummary: {
          excludeAnimation: settings.excludeAnimation,
          proceduralPenalty: settings.proceduralPenalty,
          recentShowYears: settings.recentShowYears,
          preferredProviders: settings.preferredProviders,
          tasteWeight: settings.tasteWeight,
          weights: settings.weights,
        },
        tasteProfile: summarizeTasteProfile(tasteProfile, settings),
        shows: withState,
        alerts,
      };

      store.saveRankedCache(payload);
      store.saveSnapshot({
        at: payload.generatedAt,
        showIds: withState.map((s) => s.tmdbId),
        byId: Object.fromEntries(
          withState.map((s) => [
            String(s.tmdbId),
            { name: s.name, rankScore: s.rankScore, rank: s.rank },
          ])
        ),
      });
      store.saveCacheMeta({
        lastRefreshAt: payload.generatedAt,
        mock: payload.mock,
        sources: payload.sources,
        showCount: withState.length,
      });

      _status.lastResultSummary = {
        showCount: withState.length,
        mock: payload.mock,
        alertCount: alerts.pending?.length || 0,
      };
      _status.lastFinishedAt = new Date().toISOString();
      return payload;
    } catch (err) {
      _status.lastError = err.message;
      _status.lastFinishedAt = new Date().toISOString();
      throw err;
    } finally {
      _status.running = false;
      _inflight = null;
    }
  })();

  return _inflight;
}

function getDashboardPayload() {
  const cached = store.getRankedCache();
  if (!cached) return null;
  // Read-only path: do not hydrate/write watch-state or rebuild the full taste
  // profile on every poll — that fought the UI whenever a re-rank was running.
  const watchState = store.getWatchState();
  const settings = store.getSettings();
  const shows = normalizeMatchScores(
    (cached.shows || []).map((s) => {
      const entry = watchState[String(s.tmdbId)] || {};
      return curateShowProviders({
        ...s,
        watchStatus: entry.status || "none",
        reaction: entry.reaction || "none",
      });
    })
  );
  const alerts = store.getAlerts();
  return {
    ...cached,
    shows,
    settings,
    tasteProfile: cached.tasteProfile || null,
    favorites: store.getFavorites(),
    alerts,
    refreshStatus: getRefreshStatus(),
  };
}

module.exports = {
  runRefresh,
  getRefreshStatus,
  getDashboardPayload,
  mergeShows,
  enrichWithOmdb,
  enrichWithRt,
};
