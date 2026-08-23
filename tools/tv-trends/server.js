"use strict";

const path = require("path");
const express = require("express");
const { Worker } = require("worker_threads");
const { getConfig, ensureDataDir } = require("./lib/config");
const store = require("./lib/store");
const {
  runRefresh,
  getRefreshStatus,
  getDashboardPayload,
} = require("./lib/refresh");
const {
  acknowledgeAlert,
  acknowledgeAll,
  markNotifiedToday,
  shouldNotifyBrowser,
} = require("./lib/alerts");
const { rankShows } = require("./lib/ranking");
const { buildTasteProfile, summarizeTasteProfile } = require("./lib/taste-profile");
const { inferThemes } = require("./lib/theme-inference");
const { showOnProvider, curateShowProviders } = require("./lib/providers");
const { isForeignLanguageShow } = require("./lib/foreign");
const { resolveFavoriteTitles } = require("./lib/sources/tmdb");
const {
  payloadFromDoc,
  findDueReminders,
  markReminderSent,
  parseNotifyEmails,
} = require("./lib/subscriptions");
const { mailStatus, sendSubscriptionReminder, sendTestEmail } = require("./lib/mail");

ensureDataDir();
const cfg = getConfig();
const app = express();

app.use(express.json({ limit: "1mb" }));
// Local-only app: always revalidate so an edited app.js/styles.css never lingers
// in the browser cache and looks like a broken feature.
app.use(express.static(path.join(__dirname, "public"), { etag: true, maxAge: 0, setHeaders: (res) => {
  res.setHeader("Cache-Control", "no-cache");
} }));

function applyFilters(shows, query) {
  let out = [...shows];
  if (query.provider) {
    out = out.filter((s) => showOnProvider(s, query.provider));
  }
  if (query.complete === "1" || query.complete === "true") {
    out = out.filter((s) =>
      ["series_ended", "current_season_complete"].includes(s.releaseState)
    );
  }
  if (query.genre) {
    const g = String(query.genre).toLowerCase().trim();
    // Foreign language* is a derived filter (originalLanguage / originCountry),
    // not a TMDB genre label — never match against genres[].
    if (g === "foreign" || g.startsWith("foreign language")) {
      out = out.filter(isForeignLanguageShow);
    } else {
      out = out.filter((s) =>
        (s.genres || []).some((x) => x.toLowerCase().includes(g)) ||
        (s.inferredThemes || []).some((theme) =>
          String(theme.label || theme.key || "").toLowerCase().includes(g)
        )
      );
    }
  }
  if (query.minConfidence) {
    const m = Number(query.minConfidence);
    if (Number.isFinite(m)) out = out.filter((s) => (s.confidence || 0) >= m);
  }
  if (query.watchStatus) {
    out = out.filter((s) => (s.watchStatus || "none") === query.watchStatus);
  }
  if (query.hideWatched === "1") {
    out = out.filter((s) => !["watched", "not_for_us"].includes(s.watchStatus));
  }
  return out;
}

function subscriptionsState() {
  let doc = store.getSubscriptions();
  if (!doc.notifyEmail && cfg.subscriptionNotifyEmail) {
    doc = store.saveSubscriptions({
      ...doc,
      notifyEmail: cfg.subscriptionNotifyEmail,
    });
  }
  return {
    ...payloadFromDoc(doc),
    mail: mailStatus(doc.notifyEmail),
  };
}

async function runSubscriptionReminders() {
  const doc = store.getSubscriptions();
  const status = mailStatus(doc.notifyEmail);
  if (!status.ready) return { sent: 0, skipped: status.message };
  const due = findDueReminders(doc);
  let next = doc;
  let sent = 0;
  for (const item of due) {
    try {
      await sendSubscriptionReminder(item, doc.notifyEmail);
      next = markReminderSent(next, item.key);
      sent += 1;
    } catch (err) {
      console.error("[tv-trends] subscription email failed:", err.message || err);
    }
  }
  if (sent) store.saveSubscriptions(next);
  if (sent) console.log(`[tv-trends] subscription reminders sent: ${sent}`);
  return { sent, due: due.length };
}

/** Provider / genre / complete / confidence — not hide-watched (that would empty history). */
function discoveryFilters(query = {}) {
  return {
    provider: query.provider,
    genre: query.genre,
    complete: query.complete,
    minConfidence: query.minConfidence,
  };
}

const WATCH_STATUSES = new Set(["want", "watching", "watched", "not_for_us", "none"]);
const REACTIONS = new Set(["dislike", "like", "love", "none"]);

function attachWatchFields(show, entry = {}) {
  return {
    ...show,
    watchStatus: entry.status || "none",
    reaction: entry.reaction || "none",
    seasonsWatched: Array.isArray(entry.seasonsWatched) ? entry.seasonsWatched : [],
    currentSeason: Number.isInteger(entry.currentSeason) ? entry.currentSeason : null,
  };
}

function getWatchlist(shows) {
  const watchState = store.getWatchState();
  const showsById = new Map((shows || []).map((show) => [String(show.tmdbId), show]));
  return Object.entries(watchState)
    .filter(([, entry]) => ["want", "watching"].includes(entry?.status))
    .map(([tmdbId, entry]) => {
      const current = showsById.get(tmdbId) || {};
      return curateShowProviders({
        ...entry,
        ...current,
        tmdbId: current.tmdbId || Number(tmdbId) || tmdbId,
        status: entry.status,
        watchStatus: entry.status,
        reaction: entry.reaction || "none",
        seasonsWatched: Array.isArray(entry.seasonsWatched) ? entry.seasonsWatched : [],
        currentSeason: Number.isInteger(entry.currentSeason) ? entry.currentSeason : null,
        updatedAt: entry.updatedAt || null,
        reactionUpdatedAt: entry.reactionUpdatedAt || null,
      });
    })
    .sort((a, b) => {
      if (a.status !== b.status) return a.status.localeCompare(b.status);
      const aIndex = Number(a.sortIndex);
      const bIndex = Number(b.sortIndex);
      if (Number.isFinite(aIndex) && Number.isFinite(bIndex)) return aIndex - bIndex;
      if (Number.isFinite(aIndex)) return -1;
      if (Number.isFinite(bIndex)) return 1;
      return String(b.updatedAt || "").localeCompare(String(a.updatedAt || ""));
    });
}

function getWatchedHistory(shows) {
  const watchState = store.getWatchState();
  const showsById = new Map((shows || []).map((show) => [String(show.tmdbId), show]));
  return Object.entries(watchState)
    .filter(([, entry]) => entry?.status === "watched")
    .map(([tmdbId, entry]) => {
      const current = showsById.get(tmdbId) || {};
      return curateShowProviders({
        ...entry,
        ...current,
        tmdbId: current.tmdbId || Number(tmdbId) || tmdbId,
        status: "watched",
        watchStatus: "watched",
        reaction: entry.reaction || "none",
        seasonsWatched: Array.isArray(entry.seasonsWatched) ? entry.seasonsWatched : [],
        currentSeason: Number.isInteger(entry.currentSeason) ? entry.currentSeason : null,
        updatedAt: entry.updatedAt || null,
        reactionUpdatedAt: entry.reactionUpdatedAt || null,
      });
    })
    .sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
}

function unrankShow(show) {
  const {
    rank, rankScore, matchScore, confidence, discrepancy, isProcedural, isAnimation,
    isForeignLanguage, scoreBreakdown, reasons, why, watchStatus, reaction, ...base
  } = show;
  return base;
}

function patchWatchFieldsOnCache(tmdbId, entry) {
  const cached = store.getRankedCache();
  if (!cached?.shows?.length) return cached;
  const id = String(tmdbId);
  let changed = false;
  cached.shows = cached.shows.map((show) => {
    if (String(show.tmdbId) !== id) return show;
    changed = true;
    return attachWatchFields(show, entry);
  });
  if (changed) {
    // Keep not_for_us / watched filters usable immediately without waiting
    // for the background re-rank to finish.
    store.saveRankedCache(cached);
  }
  return cached;
}

let _rerankTimer = null;
let _rerankInflight = null;
let _rerankPendingSettings = null;

function scheduleRerankCachedWithTaste(settings = store.getSettings()) {
  _rerankPendingSettings = settings;
  if (_rerankTimer) clearTimeout(_rerankTimer);
  _rerankTimer = setTimeout(() => {
    _rerankTimer = null;
    const kick = async () => {
      if (_rerankInflight) {
        try {
          await _rerankInflight;
        } catch {
          /* prior failure already logged */
        }
      }
      const nextSettings = _rerankPendingSettings || store.getSettings();
      _rerankPendingSettings = null;
      _rerankInflight = rerankCachedWithTasteAsync(nextSettings)
        .catch((err) => {
          console.error("[tv-trends] background rerank failed:", err.message || err);
        })
        .finally(() => {
          _rerankInflight = null;
        });
      await _rerankInflight;
      if (_rerankPendingSettings) scheduleRerankCachedWithTaste(_rerankPendingSettings);
    };
    void kick();
  }, 180);
  return { scheduled: true };
}

/** Sync path for settings/reset — rare; OK to block briefly. */
function rerankCachedWithTaste(settings = store.getSettings()) {
  const cached = store.getRankedCache();
  if (!cached?.shows?.length) return cached;
  const base = cached.shows.map((show) => {
    const unranked = unrankShow(show);
    if (Array.isArray(unranked.inferredThemes) && unranked.inferredThemes.length) {
      return unranked;
    }
    return { ...unranked, inferredThemes: inferThemes(unranked) };
  });
  const watchState = store.hydrateWatchStateMetadata(base);
  const tasteProfile = buildTasteProfile(
    watchState,
    new Map(base.map((show) => [String(show.tmdbId), show])),
    store.getTasteProfileState()
  );
  const showsWithState = base.map((show) =>
    attachWatchFields(show, watchState[String(show.tmdbId)])
  );
  cached.shows = rankShows(showsWithState, settings, tasteProfile).map((show) =>
    attachWatchFields(show, watchState[String(show.tmdbId)])
  );
  cached.tasteProfile = summarizeTasteProfile(tasteProfile, settings);
  cached.generatedAt = new Date().toISOString();
  store.saveRankedCache(cached);
  return cached;
}

/** Off-thread re-rank so clicks and /api/dashboard stay responsive. */
function rerankCachedWithTasteAsync(settings = store.getSettings()) {
  const cached = store.getRankedCache();
  if (!cached?.shows?.length) return Promise.resolve(cached);

  const base = cached.shows.map((show) => {
    const unranked = unrankShow(show);
    if (Array.isArray(unranked.inferredThemes) && unranked.inferredThemes.length) {
      return unranked;
    }
    return { ...unranked, inferredThemes: inferThemes(unranked) };
  });
  // Persist metadata enrichment once before worker; worker gets a plain snapshot.
  const watchState = store.hydrateWatchStateMetadata(base);
  const showsWithState = base.map((show) =>
    attachWatchFields(show, watchState[String(show.tmdbId)])
  );
  const tasteState = store.getTasteProfileState();
  const workerPath = path.resolve(__dirname, "lib", "rerank-worker.js");

  return new Promise((resolve, reject) => {
    let settled = false;
    const worker = new Worker(workerPath, {
      workerData: {
        shows: showsWithState,
        settings,
        watchState,
        tasteState,
      },
    });
    const finish = (err, result) => {
      if (settled) return;
      settled = true;
      worker.removeAllListeners();
      worker.terminate().catch(() => {});
      if (err) reject(err);
      else resolve(result);
    };
    worker.on("message", (msg) => {
      if (!msg?.ok) {
        finish(new Error(msg?.error || "rerank worker failed"));
        return;
      }
      const latest = store.getRankedCache() || cached;
      latest.shows = (msg.shows || []).map((show) =>
        attachWatchFields(show, watchState[String(show.tmdbId)])
      );
      latest.tasteProfile = msg.tasteProfile;
      latest.generatedAt = new Date().toISOString();
      store.saveRankedCache(latest);
      finish(null, latest);
    });
    worker.on("error", (err) => finish(err));
    worker.on("exit", (code) => {
      if (code !== 0) finish(new Error(`rerank worker exited with code ${code}`));
    });
  });
}

function getApiConnections(payload = getDashboardPayload()) {
  const sources = payload?.sources || {};
  const mock = !!payload?.mock;

  function credentialSource(configured, source) {
    if (!configured) {
      return {
        configured: false,
        connected: false,
        status: "missing_credentials",
        message: "Credentials not configured",
      };
    }
    if (mock) {
      return {
        configured: true,
        connected: false,
        status: "not_checked",
        message: "Configured; restart and refresh to check",
      };
    }
    if (source?.ok) {
      return {
        configured: true,
        connected: true,
        status: "connected",
        message: source.note
          ? `Connected · ${source.note}`
          : source.counts?.trending != null
            ? `Connected · ${source.counts.trending} trending`
            : "Connected",
        lastCheckedAt: source.fetchedAt || payload?.generatedAt || null,
        details: source.counts
          ? `trending ${source.counts.trending || 0}, watched ${source.counts.watched || 0}, played ${source.counts.played || 0}, popular ${source.counts.popular || 0}`
          : undefined,
      };
    }
    return {
      configured: true,
      connected: false,
      status: source ? "error" : "not_checked",
      message: source?.error
        || (source
          ? "Connection failed"
          : "Configured; click Refresh now to verify"),
      lastCheckedAt: source?.fetchedAt || null,
    };
  }

  const imdbSource = sources.imdb;
  const imdbConnected = !mock && imdbSource?.ok === true;
  const tmdbConnection = credentialSource(!!cfg.tmdbApiKey, sources.tmdb);
  if (sources.tmdb?.ok && Number.isFinite(Number(sources.tmdb.candidateCount))) {
    const candidateCount = Number(sources.tmdb.candidateCount);
    const enrichedCount = Number(sources.tmdb.enrichedCount) || 0;
    const limit = Number(sources.tmdb.enrichmentLimit) || 0;
    const dropped = Number(sources.tmdb.droppedByLimit) || 0;
    const errors = Number(sources.tmdb.enrichmentErrorCount) || 0;
    tmdbConnection.message = `Connected · ${candidateCount} candidates · ${enrichedCount} enriched`;
    tmdbConnection.details =
      `${candidateCount} candidates; ${enrichedCount} enriched; cap ${limit}; ` +
      `${dropped} qualified candidates dropped by cap; ${errors} enrichment errors`;
  }

  return {
    tmdb: tmdbConnection,
    omdb: credentialSource(!!cfg.omdbApiKey, sources.omdb),
    rt: (() => {
      const source = sources.rt;
      if (mock) {
        return {
          configured: true,
          connected: false,
          status: "not_checked",
          message: "Skipped in mock mode",
          lastCheckedAt: null,
        };
      }
      if (!source) {
        return {
          configured: true,
          connected: false,
          status: "not_checked",
          message: "No key needed; click Refresh now to scrape Tomatometer scores",
          lastCheckedAt: null,
        };
      }
      const scored = Number(source.scored) || 0;
      const live = Number(source.liveCalls) || 0;
      const hits = Number(source.cacheHits) || 0;
      const connected = source.ok !== false || scored > 0 || hits > 0;
      return {
        configured: true,
        connected,
        status: source.ok === false && scored === 0 ? "error" : connected ? "connected" : "not_checked",
        message: connected
          ? `Connected · ${scored} scored · ${live} live / ${hits} cache`
          : source.error || "Waiting for live refresh",
        details: source.note || null,
        lastCheckedAt: source.fetchedAt || null,
      };
    })(),
    trakt: credentialSource(!!cfg.traktClientId, sources.trakt),
    imdb: {
      configured: true,
      connected: imdbConnected,
      status: imdbConnected
        ? "connected"
        : mock
          ? "not_checked"
          : imdbSource?.ok === false
            ? "error"
            : "not_checked",
      message: imdbConnected
        ? "Connected (official daily dataset)"
        : mock
          ? "No key needed; live dataset not checked in mock mode"
          : imdbSource?.error || "No key needed; waiting for live refresh",
      lastCheckedAt: imdbSource?.fetchedAt || null,
    },
    mode: mock ? "mock" : "live",
    envFile: "C:\\Users\\jmc10\\roommatch\\tools\\tv-trends\\.env",
  };
}

app.get("/api/health", (_req, res) => {
  const payload = getDashboardPayload();
  res.json({
    ok: true,
    host: cfg.host,
    port: cfg.port,
    hasTmdb: !!cfg.tmdbApiKey,
    hasOmdb: !!cfg.omdbApiKey,
    hasTrakt: !!cfg.traktClientId,
    connections: getApiConnections(payload),
    refresh: getRefreshStatus(),
  });
});

app.get("/api/connections", (_req, res) => {
  res.json({ connections: getApiConnections() });
});

app.get("/api/dashboard", (req, res) => {
  let payload = getDashboardPayload();
  if (!payload) {
    return res.status(503).json({
      error: "no_data",
      message: "No ranked data yet. Trigger /api/refresh.",
      refresh: getRefreshStatus(),
    });
  }
  const allShows = payload.shows || [];
  // Lazy migrate watched → lastComplete seasons, and refresh card season fields.
  const watchState = store.hydrateWatchStateMetadata(allShows);
  const settings = store.getSettings();
  const showsWithWatch = allShows
    .map((show) => attachWatchFields(show, watchState[String(show.tmdbId)]))
    .filter((show) => {
      // Honor exclude-foreign even if ranked.json was built before the setting
      // (or before a server restart loaded the new ranking code).
      if (settings.excludeForeignLanguage !== true) return true;
      if (show.favorite) return true;
      return !isForeignLanguageShow(show);
    });
  const shows = applyFilters(showsWithWatch, req.query);
  const listFilters = discoveryFilters(req.query);
  res.json({
    ...payload,
    shows,
    watchlist: applyFilters(getWatchlist(showsWithWatch), listFilters),
    watchedHistory: applyFilters(getWatchedHistory(showsWithWatch), listFilters),
    totalUnfiltered: showsWithWatch.length,
    alerts: store.getAlerts(),
    notify: shouldNotifyBrowser(),
    connections: getApiConnections(payload),
    genreBoostDefaults: cfg.defaultSettings.genreBoosts,
    subscriptions: subscriptionsState(),
  });
});

app.get("/api/shows/:id", (req, res) => {
  const payload = getDashboardPayload();
  if (!payload) return res.status(404).json({ error: "not_found" });
  const show = (payload.shows || []).find((s) => String(s.tmdbId) === String(req.params.id));
  if (!show) return res.status(404).json({ error: "not_found" });
  res.json({ show });
});

app.get("/api/subscriptions", (_req, res) => {
  res.json(subscriptionsState());
});

app.put("/api/subscriptions", (req, res) => {
  const body = req.body || {};
  const saved = store.saveSubscriptions({
    notifyEmail: body.notifyEmail,
    subscriptions: Array.isArray(body.subscriptions) ? body.subscriptions : undefined,
  });
  res.json({
    ...payloadFromDoc(saved),
    mail: mailStatus(saved.notifyEmail),
  });
});

app.post("/api/subscriptions/test-email", async (req, res) => {
  const notifyEmail = String(
    req.body?.notifyEmail || store.getSubscriptions().notifyEmail || ""
  ).trim();
  try {
    await sendTestEmail(notifyEmail);
    res.json({ ok: true, to: parseNotifyEmails(notifyEmail) });
  } catch (err) {
    res.status(400).json({ error: err.message || "send_failed" });
  }
});

app.get("/api/settings", (_req, res) => {
  res.json({
    settings: store.getSettings(),
    genreBoostDefaults: cfg.defaultSettings.genreBoosts,
  });
});

app.put("/api/settings", (req, res) => {
  const partial = { ...(req.body || {}) };
  if (partial.tasteWeight != null) {
    partial.tasteWeight = Math.max(0, Math.min(0.3, Number(partial.tasteWeight) || 0));
  }
  if (partial.genreBoosts && typeof partial.genreBoosts === "object") {
    partial.genreBoosts = Object.fromEntries(
      Object.keys(cfg.defaultSettings.genreBoosts)
        .filter((key) => Object.prototype.hasOwnProperty.call(partial.genreBoosts, key))
        .map((key) => [
          key,
          Math.max(0, Math.min(cfg.defaultSettings.genreBoostMax || 30, Number(partial.genreBoosts[key]) || 0)),
        ])
    );
  }
  const next = store.saveSettings(partial);
  // Re-score from last collected shows if present
  const cached = rerankCachedWithTaste(next);
  if (cached?.shows?.length) {
    cached.settingsSummary = {
      excludeAnimation: next.excludeAnimation,
      proceduralPenalty: next.proceduralPenalty,
      excludeForeignLanguage: next.excludeForeignLanguage,
      foreignLanguagePenalty: next.foreignLanguagePenalty,
      recentShowYears: next.recentShowYears,
      preferredProviders: next.preferredProviders,
      tasteWeight: next.tasteWeight,
      qualityFloor: next.qualityFloor,
      weights: next.weights,
    };
    store.saveRankedCache(cached);
  }
  res.json({
    settings: next,
    genreBoostDefaults: cfg.defaultSettings.genreBoosts,
  });
});

app.get("/api/favorites", (_req, res) => {
  res.json({ favorites: store.getFavorites() });
});

app.put("/api/favorites", (req, res) => {
  if (!Array.isArray(req.body?.favorites)) {
    return res.status(400).json({ error: "favorites array required" });
  }
  res.json({ favorites: store.saveFavorites(req.body.favorites) });
});

// Optional convenience: fuzzy-resolve a list of typed titles to TMDB TV shows
// so the user can paste a watch list and add the confident matches to their
// always-include favorites. Does NOT persist — the client decides what to keep.
app.post("/api/favorites/resolve", async (req, res) => {
  const titles = Array.isArray(req.body?.titles) ? req.body.titles : [];
  if (!titles.length) return res.status(400).json({ error: "titles array required" });
  if (!cfg.tmdbApiKey) return res.status(503).json({ error: "TMDB_API_KEY missing" });
  try {
    const resolved = await resolveFavoriteTitles(cfg.tmdbApiKey, titles.slice(0, 100));
    res.json({ resolved });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/watch-state", (req, res) => {
  const { tmdbId, status, show, seasonsWatched, currentSeason } = req.body || {};
  if (!tmdbId) return res.status(400).json({ error: "tmdbId required" });
  const hasSeasonUpdate =
    Object.prototype.hasOwnProperty.call(req.body || {}, "seasonsWatched") ||
    Object.prototype.hasOwnProperty.call(req.body || {}, "currentSeason");
  if (hasSeasonUpdate) {
    try {
      const all = store.setSeasonProgress(tmdbId, seasonsWatched, currentSeason, show);
      patchWatchFieldsOnCache(tmdbId, all[String(tmdbId)] || null);
      return res.json({ watchState: all, reranking: false });
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
  }
  if (!WATCH_STATUSES.has(status || "none")) {
    return res.status(400).json({ error: "invalid watch status" });
  }
  const all = store.setWatchState(tmdbId, status, show);
  patchWatchFieldsOnCache(tmdbId, all[String(tmdbId)] || null);
  scheduleRerankCachedWithTaste();
  res.json({
    watchState: all,
    tasteProfile: store.getRankedCache()?.tasteProfile || null,
    reranking: true,
  });
});

app.post("/api/reaction", (req, res) => {
  const { tmdbId, reaction, show } = req.body || {};
  if (!tmdbId) return res.status(400).json({ error: "tmdbId required" });
  if (!REACTIONS.has(reaction || "none")) {
    return res.status(400).json({ error: "invalid reaction" });
  }
  const all = store.setShowReaction(tmdbId, reaction, show);
  patchWatchFieldsOnCache(tmdbId, all[String(tmdbId)] || null);
  scheduleRerankCachedWithTaste();
  res.json({
    watchState: all,
    tasteProfile: store.getRankedCache()?.tasteProfile || null,
    reranking: true,
  });
});

app.post("/api/taste-profile/reset", (_req, res) => {
  const state = store.resetTasteProfile();
  // Reset should rescore before the client reloads — keep this path sync.
  const cached = rerankCachedWithTaste();
  res.json({ ok: true, resetAt: state.resetAt, tasteProfile: cached?.tasteProfile || null });
});

app.put("/api/watch-state/order", (req, res) => {
  const { status, orderedIds } = req.body || {};
  if (!["want", "watching"].includes(status)) {
    return res.status(400).json({ error: "status must be want or watching" });
  }
  if (!Array.isArray(orderedIds)) {
    return res.status(400).json({ error: "orderedIds array required" });
  }
  try {
    store.reorderWatchState(status, orderedIds);
    // Do not echo the full watch-state blob — it is large and unused by the client.
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get("/api/refresh/status", (_req, res) => {
  res.json({ refresh: getRefreshStatus(), meta: store.getCacheMeta() });
});

app.post("/api/refresh", async (req, res) => {
  try {
    const payload = await runRefresh({
      mock: req.body?.mock === true,
      allowMock: req.body?.allowMock !== false,
    });
    res.json({
      ok: true,
      showCount: payload.shows.length,
      mock: payload.mock,
      sources: payload.sources,
      alerts: payload.alerts,
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get("/api/alerts", (_req, res) => {
  res.json({ alerts: store.getAlerts(), notify: shouldNotifyBrowser() });
});

app.post("/api/alerts/ack", (req, res) => {
  const { id, all } = req.body || {};
  if (all) return res.json({ alerts: acknowledgeAll() });
  if (!id) return res.status(400).json({ error: "id required" });
  res.json({ alerts: acknowledgeAlert(id) });
});

app.post("/api/alerts/notified", (_req, res) => {
  res.json({ alerts: markNotifiedToday() });
});

app.get("*", (_req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

async function boot() {
  const server = app.listen(cfg.port, cfg.host, () => {
    console.log(`[tv-trends] listening on http://${cfg.host}:${cfg.port}`);
    console.log(
      `[tv-trends] TMDB=${cfg.tmdbApiKey ? "set" : "missing"} OMDb=${
        cfg.omdbApiKey ? "set" : "missing"
      } Trakt=${
        cfg.traktClientId ? "set" : "missing"
      }`
    );
  });

  // Don't smash the event loop with a full live refresh on every restart when
  // the ranked cache is still fresh — that made the UI feel dead for ~20–60s.
  const meta = store.getCacheMeta();
  const ranked = store.getRankedCache();
  const lastRefreshMs = Date.parse(meta.lastRefreshAt || ranked?.generatedAt || "");
  const maxAgeMs = Math.max(1, cfg.refreshIntervalHours) * 60 * 60 * 1000;
  const cacheIsFresh =
    ranked?.shows?.length > 0 &&
    Number.isFinite(lastRefreshMs) &&
    Date.now() - lastRefreshMs < Math.min(maxAgeMs, 12 * 60 * 60 * 1000);

  if (cacheIsFresh) {
    console.log(
      `[tv-trends] skipping boot refresh — cache has ${ranked.shows.length} shows from ${new Date(lastRefreshMs).toISOString()}`
    );
  } else {
    runRefresh({ allowMock: true })
      .then((p) => console.log(`[tv-trends] initial refresh: ${p.shows.length} shows (mock=${p.mock})`))
      .catch((e) => console.error("[tv-trends] initial refresh failed:", e.message));
  }

  const intervalMs = Math.max(1, cfg.refreshIntervalHours) * 60 * 60 * 1000;
  setInterval(() => {
    runRefresh({ allowMock: true }).catch((e) =>
      console.error("[tv-trends] scheduled refresh failed:", e.message)
    );
  }, intervalMs);

  const kickReminders = () => {
    runSubscriptionReminders().catch((e) =>
      console.error("[tv-trends] subscription reminders failed:", e.message)
    );
  };
  kickReminders();
  setInterval(kickReminders, 60 * 60 * 1000);

  function shutdown() {
    server.close(() => process.exit(0));
  }
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

if (require.main === module) {
  boot();
}

module.exports = { app, boot, getApiConnections, applyFilters, discoveryFilters };
