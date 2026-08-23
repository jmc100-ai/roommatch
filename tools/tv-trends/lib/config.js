"use strict";

const path = require("path");
const fs = require("fs");
const dotenv = require("dotenv");

const ROOT = path.join(__dirname, "..");
const REPO_ROOT = path.join(ROOT, "..", "..");
// Overridable so tests can point writes at a temp dir instead of live data.
const DATA_DIR = process.env.TV_TRENDS_DATA_DIR || path.join(ROOT, "data");

// Repo-root .env first (shared Resend / BETA_FROM), then local overrides.
dotenv.config({ path: path.join(REPO_ROOT, ".env") });
dotenv.config({ path: path.join(ROOT, ".env"), override: true });

function resolveSubscriptionFrom(env = process.env) {
  const explicit = String(env.SUBSCRIPTION_FROM || "").trim();
  if (explicit) return explicit;
  const beta = String(env.BETA_FROM || "").trim();
  const angled = beta.match(/<([^>]+)>/);
  const bare = beta.match(/([^\s<>]+@[^\s<>]+)/);
  const address = (angled && angled[1]) || (bare && bare[1]) || "";
  if (address) return `TV Trends <${address}>`;
  return "TV Trends <onboarding@resend.dev>";
}

function boolEnv(name, fallback = false) {
  const v = process.env[name];
  if (v == null || v === "") return fallback;
  return /^(1|true|yes)$/i.test(String(v));
}

function intEnv(name, fallback) {
  const n = Number(process.env[name]);
  return Number.isFinite(n) ? n : fallback;
}

// Absolute preference points (0–30). Also used to migrate legacy 0–2 multipliers:
// oldMultiplier × these bases → absolute points.
const GENRE_BOOST_MAX = 30;
const DEFAULT_GENRE_BOOSTS = {
  "Sci-Fi & Fantasy": 18,
  "Sci-Fi": 16,
  Fantasy: 15,
  Mystery: 18,
  Thriller: 18,
  Western: 18,
  "Action & Adventure": 8,
  Action: 8,
  Crime: 8,
  Gangster: 20,
  Drama: 8,
  Horror: 11,
  Espionage: 15,
  Survival: 12,
  "Post-apocalyptic": 15,
  "Historical / Period": 7,
  History: 7,
  Samurai: 20,
  Romance: 6,
  "War & Politics": 7,
  Political: 7,
  Psychological: 10,
  Medical: 22,
  "Dark Comedy": 5,
  Comedy: 3,
  Family: 2,
};

const DEFAULT_SETTINGS = {
  // Absolute preference points when a native genre or inferred theme matches.
  // 0 disables. Strong (~18) / mild (~8) / light (~3) encode former loved vs soft.
  genreBoosts: { ...DEFAULT_GENRE_BOOSTS },
  genreBoostMax: GENRE_BOOST_MAX,
  preferredProviders: [],
  excludeAnimation: true,
  excludeNonScripted: true,
  // Multiplicative: procedurals keep (1 - rate) of their final score.
  proceduralPenalty: 0.35,
  // Hard filter: remove procedurals from the list entirely (default). Set
  // false to fall back to the multiplicative proceduralPenalty instead.
  excludeProcedurals: true,
  // Hard filter: drop non-English original-language shows (TMDB originalLanguage,
  // with origin-country fallback for older cache rows). Default off so existing
  // rankings stay stable until you opt in.
  excludeForeignLanguage: false,
  // Multiplicative: foreign-language shows keep (1 - rate) of their final score
  // when not excluded. Default 0 = no demote until you opt in (unlike
  // procedurals, which are hard-excluded by default).
  foreignLanguagePenalty: 0,
  recentShowYears: 2,
  // Multiplicative score penalty per year a show has been off the air beyond
  // the recent window (0.15 = -15%/year, floored at 50% of the score).
  oldShowPenaltyRate: 0.15,
  // Hard filter: hide shows entirely once they've been off the air this many
  // years (0 = never hide, penalties only). Matches the recent-show window:
  // a show that ended 2+ years ago isn't "trending now". Shows with an
  // upcoming episode/season are never hidden regardless of this value.
  hideIdleYears: 2,
  // Compact high-quality completed series that are still streamable can bypass
  // hideIdleYears (and get a freshness floor) — but only if they finished
  // recently. Without an idle cap, Firefly/Breaking Bad-class catalogs resurface
  // at the top of a "what's relevant now" list.
  prestigeIdleMinRating: 8.0,
  prestigeIdleMaxSeasons: 4,
  prestigeIdleMaxEpisodes: 40,
  // Prestige bypass expires after this many years off-air (0 = never expire).
  // Keeps Shōgun-class (~2y) discoverable; drops Firefly/Breaking Bad classics.
  prestigeIdleMaxIdleYears: 3,
  // Freshness score while a compact prestige title is still within the idle
  // window. 100 = same as currently airing (binge-worthy prestige shouldn't
  // lose to weaker but newer mid-pack shows solely on the freshness column).
  prestigeIdleFreshnessScore: 100,
  // Recently active returning shows are current regardless of franchise age.
  activeSeasonAgeGraceYears: 1,
  weights: {
    trakt: 0.28,
    quality: 0.28,
    consensus: 0.16,
    preference: 0.18,
    completion: 0.10,
    freshness: 0.12,
  },
  // The base component weights are normalized, then this share is reserved for
  // learned local taste. Profile confidence scales the effective share down for
  // sparse history. Set to 0 to disable taste without deleting watch history.
  tasteWeight: 0.18,
  // Quality floor: trusted IMDb (or TMDB fallback) below this rating (1) nullifies
  // freshness + completion binge boosts and (2) applies a mild score multiply so
  // mediocre shows can't outrank quality peers via "new + finished" alone.
  // 0 disables. Sparse vote counts skip both gates.
  // Continuous quality curve for trusted audience ratings (not a sharp cliff).
  // Ratings ≥8.0 are unpenalized; 7.0 ~×0.88; 6.5 ~×0.72; lower is harder.
  // Set 0 to disable. Alias minImdbForTop kept for older settings files.
  qualityFloor: 7.0,
  minImdbForTop: 7.0,
  // Hard filter: drop shows with a known IMDb rating below this (0 = off).
  // Missing IMDb keeps the show (new / sparse titles aren't punished).
  minImdbRating: 6.0,
  // Freshness/completion taper starts below this prestige band (gradual).
  qualityPrestige: 7.5,
  qualityGateSpan: 1.5,
  qualityFloorMinImdbVotes: 1000,
  qualityFloorMinTmdbVotes: 200,
  // Floor below which shows are dropped entirely. Kept low: low-evidence shows
  // are already damped toward the bottom of the list instead of hidden.
  minConfidence: 0.08,
  alertScoreThreshold: 62,
  notificationHourLocal: 9,
  watchRegion: process.env.WATCH_REGION || "US",
};

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

function getConfig() {
  ensureDataDir();
  return {
    root: ROOT,
    dataDir: DATA_DIR,
    host: process.env.HOST || "127.0.0.1",
    port: intEnv("PORT", 4177),
    tmdbApiKey: process.env.TMDB_API_KEY || "",
    omdbApiKey: process.env.OMDB_API_KEY || "",
    // Public Trakt client id (API app). No OAuth needed for trending charts.
    traktClientId: process.env.TRAKT_CLIENT_ID || "",
    watchRegion: process.env.WATCH_REGION || "US",
    refreshIntervalHours: intEnv("REFRESH_INTERVAL_HOURS", 24),
    enrichLimit: Math.max(100, intEnv("TV_TRENDS_ENRICH_LIMIT", 1800)),
    enrichConcurrency: Math.max(
      1,
      Math.min(12, intEnv("TV_TRENDS_ENRICH_CONCURRENCY", 8))
    ),
    // Live RT page scrapes per refresh (rest served from rt-cache.json).
    rtScrapeLimit: Math.max(0, intEnv("TV_TRENDS_RT_SCRAPE_LIMIT", 300)),
    rtScrapeConcurrency: Math.max(
      1,
      Math.min(8, intEnv("TV_TRENDS_RT_SCRAPE_CONCURRENCY", 5))
    ),
    mockMode: boolEnv("TV_TRENDS_MOCK", false),
    defaultSettings: DEFAULT_SETTINGS,
    resendApiKey: process.env.RESEND_API_KEY || "",
    subscriptionNotifyEmail: process.env.SUBSCRIPTION_NOTIFY_EMAIL || "",
    subscriptionFrom: resolveSubscriptionFrom(),
  };
}

module.exports = {
  ROOT,
  DATA_DIR,
  DEFAULT_SETTINGS,
  DEFAULT_GENRE_BOOSTS,
  GENRE_BOOST_MAX,
  ensureDataDir,
  getConfig,
  resolveSubscriptionFrom,
};
