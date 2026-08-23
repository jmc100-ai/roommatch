"use strict";

const { GENRE_BOOST_MAX } = require("./config");
const { tasteScore } = require("./taste-profile");
const { inferThemes, looksFaithBased } = require("./theme-inference");
const { curateWatchProviders } = require("./providers");
const { isForeignLanguageShow } = require("./foreign");

const ANIMATION_MARKERS = [/animation/i, /anime/i, /cartoon/i];
// Franchise titles only — bare "FBI" in an overview ("pursued by the FBI") was
// falsely killing Lucky, The Westies, Task, and other serialized crime dramas.
const PROCEDURAL_TITLE_MARKERS = [
  /\bcsi\b/i,
  /\bncis\b/i,
  /\blaw\s*&?\s*order\b/i,
  /\bblue bloods\b/i,
  /\bchicago (fire|pd|med)\b/i,
  /\bsvb\b/i,
  /\bcriminal minds\b/i,
  /^\s*fbi\b/i,
  /\bfbi:\s/i,
  /\b9-1-1\b/i,
  /\bmidsomer\b/i,
];
const PROCEDURAL_OVERVIEW_MARKERS = [
  /procedural/i,
  /case of the week/i,
  /murder(?:s)? of the week/i,
  /solv(?:e|ing) crimes\b/i,
  /\bdci\b/i,
  /\bdetective (?:inspector|sergeant|chief|constable)\b/i,
  /\bpolice (?:detective|procedural|drama)\b/i,
  /\bcrime[- ]solving\b/i,
];

const DETECTIVE_WEEK_MARKERS = [
  /\bdci\b/i,
  /\bsergeant\b/i,
  /\bdetectives?\b/i,
  /\binvestigat(?:e|es|ing|ion)s?\b/i,
  /\bsuspects?\b/i,
  /\bmurders?\b/i,
  /\bhomicide\b/i,
  /\bforensics?\b/i,
];

function clamp(n, lo = 0, hi = 100) {
  return Math.max(lo, Math.min(hi, n));
}

function genreBoostPoints(settings, label) {
  const value = Number(settings?.genreBoosts?.[label]);
  if (!Number.isFinite(value) || value <= 0) return 0;
  return clamp(value, 0, settings?.genreBoostMax ?? GENRE_BOOST_MAX);
}

/** Concept keys used so native "Sci-Fi & Fantasy" and inferred "Sci-Fi" don't stack. */
function genreBoostConcepts(label) {
  switch (String(label || "")) {
    case "Sci-Fi & Fantasy":
      return ["sci_fi", "fantasy", "sci_fi_fantasy"];
    case "Sci-Fi":
      return ["sci_fi"];
    case "Fantasy":
      return ["fantasy"];
    case "Mystery":
      return ["mystery"];
    case "Crime":
      return ["crime"];
    case "Gangster":
      return ["gangster"];
    case "Romance":
      return ["romance"];
    case "History":
    case "Historical / Period":
      return ["historical"];
    case "Samurai":
      return ["samurai"];
    case "Western":
      return ["western"];
    case "Comedy":
      return ["comedy"];
    case "Dark Comedy":
      // Distinct from sitcom Comedy — otherwise Comedy +1 blocks Dark Comedy +5
      // (Your Friends & Neighbors: black-comedy crime drama).
      return ["dark_comedy"];
    case "Action & Adventure":
    case "Action":
      return ["action"];
    case "Horror":
      return ["horror"];
    case "Thriller":
      return ["thriller"];
    case "Drama":
      return ["drama"];
    case "Espionage":
      return ["espionage"];
    case "Survival":
      return ["survival"];
    case "Post-apocalyptic":
      return ["post_apocalyptic"];
    case "Political":
    case "War & Politics":
      return ["political"];
    case "Psychological":
      return ["psychological"];
    case "Medical":
      return ["medical"];
    case "Family":
      return ["family"];
    default:
      return [String(label || "").toLowerCase()].filter(Boolean);
  }
}

function isAnimation(show) {
  const genres = show.genres || [];
  if (genres.some((g) => ANIMATION_MARKERS.some((re) => re.test(g)))) return true;
  if (String(show.type || "").toLowerCase() === "animation") return true;
  return false;
}

const NONSCRIPTED_GENRES = new Set(["Talk", "News", "Soap", "Reality", "Kids"]);
const NONSCRIPTED_TYPES = new Set(["talk show", "news", "reality", "video"]);

function isNonScripted(show) {
  if ((show.genres || []).some((g) => NONSCRIPTED_GENRES.has(g))) return true;
  if (NONSCRIPTED_TYPES.has(String(show.type || "").toLowerCase())) return true;
  return false;
}

function looksProcedural(show) {
  const name = String(show.name || "");
  const overview = String(show.overview || "");
  const blob = `${name} ${overview}`;
  if (PROCEDURAL_TITLE_MARKERS.some((re) => re.test(name))) return true;
  if (PROCEDURAL_OVERVIEW_MARKERS.some((re) => re.test(blob))) return true;

  const genres = new Set(show.genres || []);
  const totalEps = show.totalEpisodes ?? show.episodesTotal ?? 0;
  const totalSeasons = show.totalSeasons ?? show.seasonNumber ?? 0;
  const type = String(show.type || "").toLowerCase();

  // Limited / short serialized crime (Lucky, Task, Möbius) is not case-of-the-week.
  if (type === "miniseries") return false;
  if (
    Number.isFinite(totalSeasons) &&
    totalSeasons > 0 &&
    totalSeasons <= 2 &&
    Number.isFinite(totalEps) &&
    totalEps > 0 &&
    totalEps <= 16
  ) {
    return false;
  }

  // Sci-fi/fantasy stays exempt from length/detective heuristics (Doctor Who,
  // Severance, etc.). Mystery alone no longer shields detective-of-the-week
  // Crime shows like Midsomer Murders.
  const genreShield = genres.has("Sci-Fi & Fantasy");
  if (genreShield) return false;

  const detectiveHits = DETECTIVE_WEEK_MARKERS.filter((re) => re.test(blob)).length;
  const crimeTagged = genres.has("Crime");
  const mysteryTagged = genres.has("Mystery");

  // Obvious long-running detective / murder-week shows. Require length — do not
  // let Crime + two overview words ("detective", "murder") flag a miniseries.
  if (detectiveHits >= 2 && (totalSeasons >= 6 || totalEps >= 40)) {
    return true;
  }
  if (crimeTagged && mysteryTagged && (totalSeasons >= 8 || totalEps >= 60)) {
    return true;
  }

  // Crime+Drama with high episode counts (classic procedural shape).
  if (
    crimeTagged &&
    genres.has("Drama") &&
    (totalEps > 80 || totalSeasons >= 8)
  ) {
    return true;
  }

  // Long-running episodic non-genre shows (Grey's Anatomy shape).
  if (totalEps >= 150 || totalSeasons >= 10) return true;

  return false;
}

function qualityScore(show) {
  const imdb = show.imdbRating;
  const tmdb = show.tmdbRating;
  const rt = show.rtScore;
  const imdbVotes = show.imdbVotes || 0;
  const tmdbVotes = show.tmdbVotes || 0;

  const parts = [];
  if (imdb != null) parts.push({ score: (imdb / 10) * 100, w: Math.min(1, imdbVotes / 5000) + 0.4 });
  if (tmdb != null) parts.push({ score: (tmdb / 10) * 100, w: Math.min(1, tmdbVotes / 800) + 0.3 });
  if (rt != null) parts.push({ score: rt, w: 0.3 });

  if (!parts.length) return { score: 45, confidence: 0.15, reason: "No ratings yet" };

  let num = 0;
  let den = 0;
  for (const p of parts) {
    num += p.score * p.w;
    den += p.w;
  }
  const rawScore = num / den;

  // Bayesian shrinkage: pull toward neutral when there are few votes so a
  // 8.5/10 from 2 voters can't score like an 8.5 from 200k voters.
  // RT has no audience vote count, so treat it as a small fixed evidence
  // contribution. With no RT, this remains byte-for-byte the old behavior.
  const totalVotes = imdbVotes + tmdbVotes + (rt != null ? 300 : 0);
  const PRIOR = 55;
  const PSEUDO_VOTES = 300;
  let score = (rawScore * totalVotes + PRIOR * PSEUDO_VOTES) / (totalVotes + PSEUDO_VOTES);

  // Convex lift for exceptional trusted audience ratings. The base curve is
  // nearly linear (8.0→79, 9.1→90), so mild preference/taste gaps cancel an
  // IMDb 9+ lead. Extra separation for 8.7+ with real vote volume.
  const ELITE_FLOOR = 8.7;
  const ELITE_MIN_VOTES = 5000;
  if (imdb != null && imdbVotes >= ELITE_MIN_VOTES && imdb >= ELITE_FLOOR) {
    const elite = Math.min(10, (imdb - ELITE_FLOOR) * 15);
    score = Math.min(100, score + elite);
  }

  const confidence = Math.min(1, totalVotes / 8000);
  const fewVotes = totalVotes < 100;
  return {
    score,
    confidence,
    reason: fewVotes
      ? `Rated ${imdb ?? tmdb} but only ${totalVotes} votes — treated as unproven`
      : `Quality ~${score.toFixed(0)} (IMDb ${imdb ?? "—"}, TMDB ${tmdb ?? "—"}${rt != null ? `, RT ${rt}%` : ""})`,
  };
}

function traktScore(show, maxTrakt) {
  const t = show.trakt || { score: 0, lists: 0, watchers: 0 };
  if (!maxTrakt) return { score: 35, confidence: 0.1, reason: "No Trakt signal" };
  const score = clamp((t.score / maxTrakt) * 100);
  const confidence = Math.min(1, (t.lists || 0) / 3);
  return {
    score,
    confidence,
    reason: t.lists
      ? `Trakt buzz: ${t.watchers || 0} watchers · ${t.lists} chart${t.lists === 1 ? "" : "s"}${
          t.rank != null ? ` · best #${t.rank}` : ""
        }`
      : "Quiet on Trakt right now",
  };
}

function reviewSentiment(show) {
  const reviews = show.reviews || [];
  if (!reviews.length) return { score: null, n: 0 };
  const rated = reviews.filter((r) => r.rating != null);
  if (!rated.length) {
    // crude keyword lean when TMDB review stars missing
    let lean = 0;
    for (const r of reviews) {
      const t = String(r.content || "").toLowerCase();
      if (/(masterpiece|excellent|amazing|brilliant|must.?watch)/.test(t)) lean += 1;
      if (/(terrible|waste|boring|awful|disappoint)/.test(t)) lean -= 1;
    }
    return { score: clamp(55 + lean * 8), n: reviews.length };
  }
  const avg = rated.reduce((s, r) => s + r.rating, 0) / rated.length;
  return { score: (avg / 10) * 100, n: rated.length };
}

/** Sample-size weight so a few TMDB reviews can't outvote large audience ratings. */
function consensusSignalWeight(kind, show, sent) {
  if (kind === "quality") {
    const votes = (show.imdbVotes || 0) + (show.tmdbVotes || 0);
    return Math.min(3, Math.max(0.5, Math.log10(votes + 10)));
  }
  if (kind === "sentiment") {
    // n=3 → ~0.27, n=8 → 0.5, n=20 → ~0.71; never full weight from a handful.
    return sent.n / (sent.n + 8);
  }
  if (kind === "trakt") {
    return Math.min(1, (show.trakt?.lists || 0) / 2);
  }
  if (kind === "rt") {
    return 1.2;
  }
  return 0;
}

function consensusScore(show) {
  const sent = reviewSentiment(show);
  const traktLean =
    (show.trakt?.lists || 0) >= 1 && show.trakt?.score
      ? clamp(50 + Math.min(40, show.trakt.score / 8))
      : null;
  const totalVotes = (show.imdbVotes || 0) + (show.tmdbVotes || 0);
  const quality = qualityScore(show);

  // Weighted signals: sparse review samples get tiny weight so they cannot
  // invent a "sources disagree" flag against hundreds of thousands of votes.
  // IMDb and TMDB are independent audience sources — keep them separate so a
  // new high-rated show without RT/Trakt is not marked "sparse" solely because
  // we folded both ratings into one blended quality signal.
  const signals = [];
  const hasImdb = show.imdbRating != null && (show.imdbVotes || 0) >= 50;
  const hasTmdb = show.tmdbRating != null && (show.tmdbVotes || 0) >= 25;
  if (hasImdb) {
    signals.push({
      value: show.imdbRating * 10,
      weight: Math.min(3, Math.max(0.5, Math.log10((show.imdbVotes || 0) + 10))),
      kind: "imdb",
    });
  }
  if (hasTmdb) {
    signals.push({
      value: show.tmdbRating * 10,
      weight: Math.min(2.5, Math.max(0.4, Math.log10((show.tmdbVotes || 0) + 10))),
      kind: "tmdb",
    });
  }
  if (!hasImdb && !hasTmdb && totalVotes >= 50) {
    signals.push({
      value: quality.score,
      weight: consensusSignalWeight("quality", show, sent),
      kind: "quality",
    });
  }
  if (sent.score != null && sent.n > 0) {
    const weight = consensusSignalWeight("sentiment", show, sent);
    if (weight >= 0.08) {
      signals.push({ value: sent.score, weight, kind: "sentiment" });
    }
  }
  if (traktLean != null) {
    const weight = consensusSignalWeight("trakt", show, sent);
    if (weight >= 0.08) {
      signals.push({ value: traktLean, weight, kind: "trakt" });
    }
  }
  if (show.rtScore != null) {
    signals.push({
      value: show.rtScore,
      weight: consensusSignalWeight("rt", show, sent),
      kind: "rt",
    });
  }

  // Penalty-only consensus: agreement never awards near-perfect scores.
  // Neutral baseline; high-quality agreement can nudge a little; disagreement
  // subtracts. Mediocre ratings that merely agree (e.g. IMDb 7.0 + TMDB 7.7)
  // stay near neutral instead of scoring ~97.
  const NEUTRAL = 58;
  let score;
  let discrepancy = false;
  let spread = 0;
  let sparse = false;
  let reason;
  // Soft signals (e.g. 3 TMDB reviews) may nudge the mean, but only strongly
  // weighted peers can declare a real "sources disagree" discrepancy.
  const strong = signals.filter((s) => s.weight >= 0.35);

  if (signals.length < 2) {
    sparse = true;
    score = 52;
    reason = "Not enough independent sources to confirm consensus yet";
  } else {
    const weightSum = signals.reduce((sum, s) => sum + s.weight, 0);
    const mean =
      signals.reduce((sum, s) => sum + s.value * s.weight, 0) / weightSum;
    const variance =
      signals.reduce((sum, s) => sum + s.weight * (s.value - mean) ** 2, 0) /
      weightSum;
    spread = Math.sqrt(variance);
    discrepancy = strong.length >= 2 && spread > 18;

    // Quality-aware agree bonus: only ratings averaging above ~75 (7.5/10)
    // earn any consensus lift, capped at +10. Below that, agreement is neutral.
    const agreeBonus = discrepancy
      ? 0
      : clamp(((mean - 75) / 25) * 10, 0, 10);
    score = NEUTRAL + agreeBonus;

    if (discrepancy) {
      score = clamp(score - Math.min(35, (spread - 18) * 1.4));
      reason = `Sources disagree (spread ${spread.toFixed(0)}) — ranking lowered`;
    } else if (agreeBonus > 0.5) {
      reason = `Sources agree at high quality (spread ${spread.toFixed(0)})`;
    } else {
      reason = `Sources agree — no consensus boost (quality mid-pack, spread ${spread.toFixed(0)})`;
    }
  }

  // Direct IMDb vs TMDB disagreement (needs meaningful votes on both sides)
  if (
    show.imdbRating != null &&
    show.tmdbRating != null &&
    (show.imdbVotes || 0) >= 50 &&
    (show.tmdbVotes || 0) >= 25
  ) {
    const gap = Math.abs(show.imdbRating - show.tmdbRating) * 10;
    if (gap >= 12) {
      discrepancy = true;
      score = clamp(score - gap * 0.8);
      reason = `IMDb and TMDB ratings conflict (gap ${(gap / 10).toFixed(1)}) — ranking lowered`;
    }
  }

  // RT is an independent critics signal. A large gap from the audience-rating
  // baseline gets an additional explicit penalty.
  if (show.rtScore != null) {
    const audienceSignals = [];
    if (show.imdbRating != null && (show.imdbVotes || 0) >= 50) {
      audienceSignals.push(show.imdbRating * 10);
    }
    if (show.tmdbRating != null && (show.tmdbVotes || 0) >= 25) {
      audienceSignals.push(show.tmdbRating * 10);
    }
    if (audienceSignals.length) {
      const audienceMean =
        audienceSignals.reduce((sum, value) => sum + value, 0) / audienceSignals.length;
      const rtGap = Math.abs(show.rtScore - audienceMean);
      if (rtGap >= 18) {
        discrepancy = true;
        score = clamp(score - Math.min(25, (rtGap - 12) * 0.9));
        reason = `Rotten Tomatoes and audience ratings conflict (gap ${rtGap.toFixed(0)}) — ranking lowered`;
      }
    }
  }

  return { score, discrepancy, sparse, spread, reason };
}

function preferenceScore(show, settings) {
  const genres = show.genres || [];
  const inferredThemes = show.inferredThemes || inferThemes(show);
  const rewardedConcepts = new Set();
  const matches = [];
  const faithBased = looksFaithBased(show);

  function consider(label, source) {
    const points = genreBoostPoints(settings, label);
    if (points <= 0) return;
    // TMDB Action & Adventure on biblical dramas is noise — don't boost it.
    if (faithBased && /action/i.test(String(label))) return;
    const concepts = genreBoostConcepts(label);
    // Same concept from native + inferred (e.g. Western) only counts once.
    if (concepts.some((key) => rewardedConcepts.has(key))) return;
    for (const key of concepts) rewardedConcepts.add(key);
    matches.push({ label, source, points });
  }

  for (const genre of genres) {
    consider(genre, "Genre boost");
  }
  // Inferred themes use the same absolute genreBoosts points as native genres.
  for (const theme of inferredThemes) {
    consider(theme.label, "Inferred genre");
  }

  // Prefer fit strength over tag count: average the strongest few matches
  // instead of summing every genre (which rewarded multi-tagged shows).
  // Drop trailing noise (e.g. Comedy +1 next to Western +30) so weak tags
  // cannot dilute a clear primary fit.
  matches.sort(
    (a, b) => b.points - a.points || String(a.label).localeCompare(String(b.label))
  );
  const strongest = matches[0]?.points || 0;
  const minKeep = Math.max(5, strongest * 0.2);
  const top = matches.filter((row) => row.points >= minKeep).slice(0, 3);
  // Primary genre dominates; secondaries add a fraction so Drama+Dark Comedy
  // rises instead of averaging down (8+5 → 6.5 was burying heist dark comedies).
  const primary = top[0]?.points || 0;
  const secondaryBonus = top.slice(1).reduce((sum, row) => sum + row.points, 0) * 0.4;
  const avgBoost = primary + Math.min(8, secondaryBonus);
  const score = clamp(40 + avgBoost);

  // Procedural penalty is applied multiplicatively to the final score in
  // rankShows, not here, so it can't be diluted by component weighting.

  const reason = top.length
    ? `Top genres +${Math.round(avgBoost)} (${top
        .map((row) => `${row.label} +${Math.round(row.points)}`)
        .join(", ")})`
    : "Neutral genre fit";

  return {
    score,
    reason,
    inferredThemes,
    topGenres: top,
    avgBoost,
  };
}

function completionScore(show, settings = {}) {
  switch (show.releaseState) {
    case "upcoming":
      return {
        score: 62,
        reason: `Upcoming${show.firstAirDate ? ` — premieres ${show.firstAirDate}` : ""}`,
      };
    case "series_ended":
      return { score: 95, reason: "Series fully released / ended" };
    case "current_season_complete":
      // Short high-quality prestige seasons are as bingeable as ended miniseries
      // while waiting on a renewal — don't dock them vs long-running "ended" hits.
      if (isCompactPrestigeBinge(show, settings)) {
        return {
          score: 95,
          reason: "Compact prestige season fully released (binge-complete)",
        };
      }
      if (isShortReturningBinge(show, settings)) {
        return {
          score: 95,
          reason: "Short returning season fully released (binge-complete)",
        };
      }
      // Long-running shows (6+ seasons) fail compact caps but are still fully
      // bingeable between seasons when audience ratings are exceptional.
      {
        const trusted = trustedAudienceRating(show, settings);
        if (trusted && trusted.rating >= 8.5 && (trusted.votes || 0) >= 10000) {
          return {
            score: 95,
            reason: "Season complete — exceptional audience rating (binge-ready)",
          };
        }
      }
      return { score: 88, reason: "Current season fully released" };
    case "releasing": {
      // Between seasons: TMDB often exposes the next season's schedule before
      // anything has aired. Treat that as prior-season complete, not mid-run.
      const airedEarly = Number(show.episodesAired) || 0;
      const lastAirMs = Date.parse(show.lastAirDate || "");
      const nextMs = Date.parse(show.nextEpisodeDate || show.finaleDate || "");
      if (
        airedEarly === 0 &&
        Number.isFinite(lastAirMs) &&
        lastAirMs < Date.now() &&
        Number.isFinite(nextMs) &&
        nextMs > Date.now()
      ) {
        return {
          score: 88,
          reason: "Current season fully released (next season announced)",
        };
      }

      // Mid-season prestige (Silo) was stuck ~25pts below finished peers on
      // completion alone, which buried actively airing loved shows under binge
      // piles. Keep complete seasons ahead, but don't tank "airing now."
      let score = 68;
      const days = show.daysUntilFinale;
      if (days != null && Number.isFinite(days)) {
        if (days <= 14) score += 12;
        else if (days <= 28) score += 10;
        else if (days <= 56) score += 8;
        else if (days <= 90) score += 4;
      }
      const aired = airedEarly;
      const total = Number(show.episodesTotal) || 0;
      const share = total > 0 ? aired / total : 0;
      if (share >= 0.75) score += 10;
      else if (share >= 0.5) score += 7;
      else if (share >= 0.3) score += 4;

      const trusted = trustedAudienceRating(show, settings);
      if (
        trusted &&
        trusted.rating >= 8.0 &&
        (trusted.votes || 0) >= 5000 &&
        !looksProcedural(show) &&
        !isAnimation(show) &&
        !isNonScripted(show)
      ) {
        score = Math.max(score, 82);
        if ((days != null && days <= 56) || share >= 0.3) score = Math.max(score, 86);
        if ((days != null && days <= 28) || share >= 0.5) score = Math.max(score, 88);
      }

      // Cap at ordinary season-complete (88); compact prestige binge (95) stays above.
      score = Math.min(88, score);
      const reason =
        show.daysUntilFinale != null
          ? `Still releasing — finale in ~${show.daysUntilFinale}d (${show.finaleDate || "TBD"})`
          : `Still releasing — next ep ${show.nextEpisodeDate || "TBD"}`;
      return { score, reason };
    }
    default:
      return { score: 55, reason: "Release status unclear" };
  }
}

const YEAR_MS = 365.25 * 86400000;

/**
 * Next season is on the calendar, but nothing from it has aired yet.
 * Using that future date as "activity" made long anthologies (AHS) and
 * returning prestige (MobLand) look like they were airing right now.
 */
function isBetweenSeasons(show, now = new Date()) {
  const nowMs = now.getTime();
  const aired = Number(show.episodesAired);
  const lastMs = Date.parse(show.lastAirDate || "");
  const nextMs = Date.parse(show.nextEpisodeDate || "");
  return (
    Number.isFinite(aired) &&
    aired === 0 &&
    Number.isFinite(lastMs) &&
    lastMs < nowMs &&
    Number.isFinite(nextMs) &&
    nextMs > nowMs
  );
}

/**
 * TMDB has a concrete future premiere for the next season (or next episode
 * while the prior season is already complete). Keep these in the catalog —
 * idle-year filters would otherwise drop returning shows like Ted Lasso.
 */
function hasUpcomingSeasonAnnounced(show, now = new Date()) {
  const nowMs = now.getTime();
  const nextMs = Date.parse(show.nextEpisodeDate || "");
  if (!Number.isFinite(nextMs) || nextMs <= nowMs) return false;

  const nextSeason = Number(show.nextSeasonNumber);
  const lastSeason = Number(show.lastAiredSeasonNumber);
  if (
    Number.isFinite(nextSeason) &&
    Number.isFinite(lastSeason) &&
    nextSeason > lastSeason
  ) {
    return true;
  }
  if (show.releaseState === "current_season_complete") return true;
  if (isBetweenSeasons(show, now)) return true;
  return false;
}

/**
 * Date used to measure "how fresh is this show right now".
 * Prefer latest activity (next episode / finale / last air) over series
 * premiere so a 2022 show airing a 2026 season scores like an active title.
 * Future activity dates clamp to now → age 0. Falls back to firstAirDate.
 * Between seasons, ignore the announced next premiere and use last air.
 */
function freshnessAnchorMs(show, now = new Date()) {
  const nowMs = now.getTime();
  const between = isBetweenSeasons(show, now);
  const activity = (
    between
      ? [show.lastAirDate]
      : [show.nextEpisodeDate, show.finaleDate, show.lastAirDate]
  )
    .map((d) => Date.parse(d || ""))
    .filter(Number.isFinite);
  if (activity.length) {
    return Math.min(Math.max(...activity), nowMs);
  }
  const premiere = Date.parse(show.firstAirDate || "");
  return Number.isFinite(premiere) ? Math.min(premiere, nowMs) : null;
}

function freshnessScore(show, settings, now = new Date()) {
  const anchorMs = freshnessAnchorMs(show, now);
  if (anchorMs == null) {
    return { score: 50, reason: "Premiere date unavailable" };
  }

  const usedActivity = [show.nextEpisodeDate, show.finaleDate, show.lastAirDate].some((d) =>
    Number.isFinite(Date.parse(d || ""))
  );
  const ageYears = Math.max(0, (now.getTime() - anchorMs) / YEAR_MS);
  const recentYears = Math.max(1, Number(settings.recentShowYears) || 2);
  const ageLabel =
    ageYears < 1
      ? ageYears < 0.04
        ? "airing now"
        : `${Math.max(1, Math.round(ageYears * 12))} months`
      : `${ageYears.toFixed(1)} years`;

  if (ageYears <= recentYears) {
    return {
      score: 100,
      reason: usedActivity
        ? `Active season boost (${ageLabel})`
        : `New show boost (${ageLabel}${ageLabel === "airing now" ? "" : " old"})`,
    };
  }

  // Compact prestige completed series (Shōgun, Dark, Chernobyl) stay highly
  // bingeable long after the finale — don't let the freshness curve bury them
  // under weaker but newer titles.
  if (isCompactPrestigeBinge(show, settings, now)) {
    const prestigeFresh = Math.max(
      76,
      Math.min(100, Number(settings.prestigeIdleFreshnessScore ?? 100))
    );
    return {
      score: prestigeFresh,
      reason: usedActivity
        ? `Compact prestige binge (${ageLabel} since finale)`
        : `Compact prestige binge (${ageLabel} old)`,
    };
  }

  if (ageYears <= recentYears + 1) {
    return {
      score: 76,
      reason: usedActivity
        ? `Fairly recent activity (${ageLabel} since last airing)`
        : `Fairly recent (${ageLabel} old)`,
    };
  }
  if (ageYears <= recentYears + 3) {
    return {
      score: 52,
      reason: usedActivity
        ? `${ageYears.toFixed(1)} years since last airing`
        : `${ageYears.toFixed(1)} years since premiere`,
    };
  }
  return {
    score: 28,
    reason: usedActivity
      ? `Older series (${ageYears.toFixed(1)} years since last airing)`
      : `Older series (${ageYears.toFixed(1)} years since premiere)`,
  };
}

/**
 * Years since the show last aired anything (finale / latest episode).
 * A future date (upcoming episode or finale) counts as active now → 0,
 * except between seasons, where we measure from lastAirDate so long-running
 * anthologies don't reset their idle clock when TMDB lists next year's premiere.
 * Returns null when no usable dates exist.
 */
function idleYearsOf(show, now = new Date()) {
  const between = isBetweenSeasons(show, now);
  const dates = (
    between
      ? [show.lastAirDate, show.firstAirDate]
      : [show.finaleDate, show.nextEpisodeDate, show.lastAirDate, show.firstAirDate]
  )
    .map((d) => Date.parse(d || ""))
    .filter(Number.isFinite);
  if (!dates.length) return null;
  const lastActivity = Math.min(Math.max(...dates), now.getTime());
  return (now.getTime() - lastActivity) / YEAR_MS;
}

/**
 * Compact high-quality completed series that finished recently (think Shōgun,
 * Chernobyl-within-the-last-few-years) can stay on a discovery list a bit past
 * hideIdleYears. Without an idle-age cap, 10–20-year-old classics (Firefly,
 * Breaking Bad) resurrect and dominate the ranking.
 */
function isCompactPrestigeBinge(show, settings = {}, now = new Date()) {
  if (looksProcedural(show) || isAnimation(show) || isNonScripted(show)) return false;
  if ((show.providers || []).length === 0) return false;

  const minRating = Number(settings.prestigeIdleMinRating ?? 8.0);
  const maxSeasons = Number(settings.prestigeIdleMaxSeasons ?? 4);
  const maxEpisodes = Number(settings.prestigeIdleMaxEpisodes ?? 40);
  const maxIdleYears = Number(settings.prestigeIdleMaxIdleYears ?? 3);
  if (!(minRating > 0)) return false;

  const trusted = trustedAudienceRating(show, settings);
  if (!trusted || !Number.isFinite(trusted.rating) || trusted.rating < minRating) {
    return false;
  }

  const seasons = Number(show.totalSeasons ?? show.seasonNumber);
  const episodes = Number(show.totalEpisodes ?? show.episodesTotal);
  const hasSeasonCap = Number.isFinite(seasons) && seasons > 0;
  const hasEpisodeCap = Number.isFinite(episodes) && episodes > 0;
  if (!hasSeasonCap && !hasEpisodeCap) return false;
  if (hasSeasonCap && seasons > maxSeasons) return false;
  if (hasEpisodeCap && episodes > maxEpisodes) return false;

  // Hard stop: classics that finished long ago are not "trending" prestige.
  if (maxIdleYears > 0) {
    const idle = idleYearsOf(show, now);
    if (idle == null || idle > maxIdleYears) return false;
  }
  return true;
}

/**
 * Short returning streamer shows (Your Friends & Neighbors S2) often sit at
 * IMDb 7.5–7.9 with strong taste fit. Compact-prestige requires 8.0+, which
 * left them at completion 88 and no preference floor — buried despite a just-
 * finished bingeable season. Slightly softer bar, stricter size/idle caps.
 */
function isShortReturningBinge(show, settings = {}, now = new Date()) {
  if (looksProcedural(show) || isAnimation(show) || isNonScripted(show)) return false;
  if ((show.providers || []).length === 0) return false;
  if (isCompactPrestigeBinge(show, settings, now)) return false;

  const trusted = trustedAudienceRating(show, settings);
  if (!trusted || trusted.rating < 7.5 || (trusted.votes || 0) < 4000) return false;

  const seasons = Number(show.totalSeasons ?? show.seasonNumber);
  const episodes = Number(show.totalEpisodes ?? show.episodesTotal);
  if (!(Number.isFinite(seasons) && seasons >= 1 && seasons <= 3)) return false;
  if (!(Number.isFinite(episodes) && episodes > 0 && episodes <= 30)) return false;

  const idle = idleYearsOf(show, now);
  if (idle == null || idle > 1.25) return false;
  return true;
}

/**
 * Trusted audience rating for the quality floor: prefer IMDb when vote count
 * is high enough; otherwise fall back to TMDB. Sparse ratings return null so
 * brand-new shows aren't crushed solely for a thin early score.
 */
function trustedAudienceRating(show, settings = {}) {
  const minImdbVotes = Math.max(0, Number(settings.qualityFloorMinImdbVotes ?? 1000));
  const minTmdbVotes = Math.max(0, Number(settings.qualityFloorMinTmdbVotes ?? 200));
  if (show.imdbRating != null && (show.imdbVotes || 0) >= minImdbVotes) {
    return { rating: Number(show.imdbRating), source: "IMDb", votes: show.imdbVotes || 0 };
  }
  if (show.tmdbRating != null && (show.tmdbVotes || 0) >= minTmdbVotes) {
    return { rating: Number(show.tmdbRating), source: "TMDB", votes: show.tmdbVotes || 0 };
  }
  return null;
}

/**
 * Soften the IMDb quality curve when Trakt says the show is hot.
 * Absolute floors avoid tiny mock cohorts crowning everyone; share of the
 * real chart max softens from ~4% upward (Lucky ≈13%, Hawk ≈7%).
 */
function traktQualityRelief(show, maxTrakt) {
  const score = Number(show?.trakt?.score) || 0;
  if (score < 8000) return 0;
  if (!(maxTrakt >= 50000)) return 0;
  const share = clamp(score / maxTrakt, 0, 1);
  if (share < 0.04) return 0;
  return clamp((share - 0.04) / 0.12, 0, 1);
}

/**
 * When trusted audience rating sits below a prestige band (~7.5), freshness
 * and completion binge bonuses fade gradually toward neutral. No sharp cliff
 * at 7.0 — a 7.0 show is partially gated, a 6.3 show is strongly gated.
 * Sparse ratings skip the gate (same vote thresholds as the quality curve).
 * Strong Trakt buzz softens how hard we mute those boosts.
 */
function gateBoostsForLowQuality(freshness, completion, show, settings = {}, maxTrakt = 0) {
  const prestige = Number(settings.qualityPrestige ?? 7.5);
  if (!(prestige > 0) || !Number.isFinite(prestige)) {
    return { freshness, completion, gated: false, reason: null };
  }

  const trusted = trustedAudienceRating(show, settings);
  if (!trusted || !Number.isFinite(trusted.rating) || trusted.rating >= prestige) {
    return { freshness, completion, gated: false, reason: null };
  }

  // 7.5 → 0, 6.0 → 1 (full mute). 7.0 lands around one-third gated.
  const span = Math.max(0.5, Number(settings.qualityGateSpan ?? 1.5));
  let strength = clamp((prestige - trusted.rating) / span, 0, 1);
  const relief = traktQualityRelief(show, maxTrakt);
  if (relief > 0) {
    strength *= 1 - relief * 0.65;
  }
  if (strength < 0.05) {
    return { freshness, completion, gated: false, reason: null };
  }

  const NEUTRAL_FRESHNESS = 50;
  const COMPLETION_CAP = 58;
  const gatedFreshnessScore = Math.round(
    freshness.score * (1 - strength) + NEUTRAL_FRESHNESS * strength
  );
  const gatedCompletionScore = Math.round(
    completion.score * (1 - strength) +
      Math.min(completion.score, COMPLETION_CAP) * strength
  );

  return {
    freshness: {
      score: gatedFreshnessScore,
      reason:
        freshness.score > gatedFreshnessScore + 1
          ? `Freshness partially muted (${Math.round(strength * 100)}%) — ${trusted.source} ${trusted.rating.toFixed(1)} below ${prestige.toFixed(1)}`
          : freshness.reason,
    },
    completion: {
      score: gatedCompletionScore,
      reason:
        completion.score > gatedCompletionScore + 1
          ? `Completion binge boost partially muted (${Math.round(strength * 100)}%) — ${trusted.source} ${trusted.rating.toFixed(1)} below ${prestige.toFixed(1)}`
          : completion.reason,
    },
    gated: strength >= 0.2,
    reason:
      relief > 0.2
        ? `Freshness/completion tapered: ${trusted.source} ${trusted.rating.toFixed(1)} < ${prestige.toFixed(1)} (${Math.round(strength * 100)}%; Trakt softens)`
        : `Freshness/completion tapered: ${trusted.source} ${trusted.rating.toFixed(1)} < ${prestige.toFixed(1)} (${Math.round(strength * 100)}%)`,
  };
}

/**
 * Continuous quality curve for trusted ratings. No sharp pass/fail at 7.0:
 * 8.0+ → ×1.00, 7.5 → ~×0.96, 7.0 → ~×0.88, 6.5 → ~×0.72, 6.0 → ~×0.55.
 * Sparse ratings skip the curve. Top-tier Trakt buzz recovers most of the hit.
 */
function qualityFloorPenalty(show, settings = {}, maxTrakt = 0) {
  const enabled = Number(settings.qualityFloor ?? settings.minImdbForTop ?? 7.0);
  if (!(enabled > 0) || !Number.isFinite(enabled)) {
    return { factor: 1, reason: null, rating: null, source: null };
  }

  const trusted = trustedAudienceRating(show, settings);
  if (!trusted || !Number.isFinite(trusted.rating)) {
    return { factor: 1, reason: null, rating: null, source: null };
  }

  const { rating, source, votes } = trusted;
  let factor;
  if (rating >= 8.0) {
    factor = 1;
  } else if (rating >= 7.0) {
    // 7.0 → 0.88, 8.0 → 1.00
    const t = (rating - 7.0) / 1.0;
    factor = 0.88 + 0.12 * t;
  } else if (rating >= 6.5) {
    // 6.5 → 0.72, 7.0 → 0.88
    const t = (rating - 6.5) / 0.5;
    factor = 0.72 + 0.16 * t;
  } else {
    // 5.0 → 0.40, 6.5 → 0.72
    const t = Math.max(0, (rating - 5.0) / 1.5);
    factor = 0.4 + 0.32 * t;
  }
  factor = Math.max(0.38, Math.min(1, factor));

  const relief = traktQualityRelief(show, maxTrakt);
  if (relief > 0 && factor < 1) {
    factor = factor + (1 - factor) * relief * 0.72;
    factor = Math.max(0.38, Math.min(1, factor));
  }

  if (factor >= 0.999) {
    return { factor: 1, reason: null, rating, source };
  }

  return {
    factor,
    rating,
    source,
    reason:
      relief > 0.05
        ? `Quality curve: ${source} ${rating.toFixed(1)} (${votes.toLocaleString()} votes) — score ×${factor.toFixed(2)} · Trakt buzz softens`
        : `Quality curve: ${source} ${rating.toFixed(1)} (${votes.toLocaleString()} votes) — score ×${factor.toFixed(2)}`,
  };
}

/**
 * Multiplicative penalty for shows whose last activity (finale / latest
 * episode) is older than the recent-show window. Uses last-aired rather than
 * premiere date so a long-running show with a recent season isn't punished,
 * while a series that ended years ago drops sharply no matter how loved it is.
 */
function agePenalty(show, settings, now = new Date()) {
  const recentYears = Math.max(1, Number(settings.recentShowYears) || 2);
  const ratePerYear = Math.min(0.5, Math.max(0, Number(settings.oldShowPenaltyRate ?? 0.15)));
  const FLOOR = 0.5;

  const idleYearsRaw = idleYearsOf(show, now);
  if (idleYearsRaw == null) return { factor: 1, reason: null };
  const idleYears = idleYearsRaw;

  // A new season in the past year makes this a current show regardless of
  // when the franchise originally premiered. Do not punish Outlander, HotD,
  // Slow Horses, etc. for franchise age while they are actively releasing.
  const activeSeasonGraceYears = Math.max(
    0,
    Number(settings.activeSeasonAgeGraceYears ?? 1)
  );
  if (idleYears <= activeSeasonGraceYears) {
    return { factor: 1, reason: null };
  }

  let idleFactor = 1;
  const parts = [];
  const nextMs = Date.parse(show.nextEpisodeDate || "");
  const daysUntilNext = Number.isFinite(nextMs)
    ? (nextMs - now.getTime()) / 86400000
    : null;
  const upcomingSoon =
    hasUpcomingSeasonAnnounced(show, now) &&
    daysUntilNext != null &&
    daysUntilNext >= 0 &&
    daysUntilNext <= 365;

  if (idleYears > recentYears) {
    if (upcomingSoon) {
      // Soft idle ding only — TMDB has a start date within a year (Ted Lasso).
      // Long anthologies still take the premiere-age factor below.
      idleFactor = Math.max(0.88, 1 - ratePerYear * 0.2 * (idleYears - recentYears));
      parts.push(
        `next season ${Math.round(daysUntilNext)}d out (last aired ${idleYears.toFixed(1)}y ago)`
      );
    } else {
      idleFactor = Math.max(FLOOR, 1 - ratePerYear * (idleYears - recentYears));
      parts.push(`last aired ${idleYears.toFixed(1)} years ago`);
    }
  }

  // Factor 2: franchise age. Even a still-airing show gets a mild penalty when
  // it premiered many years ago — a 20-year-old franchise isn't a "new show"
  // no matter how recent its latest season is.
  const PREMIERE_GRACE_YEARS = 8;
  const PREMIERE_RATE = 0.02;
  const PREMIERE_FLOOR = 0.8;
  let premiereFactor = 1;
  const premiereMs = Date.parse(show.firstAirDate || "");
  if (Number.isFinite(premiereMs)) {
    const premiereYears = (now.getTime() - premiereMs) / YEAR_MS;
    if (premiereYears > PREMIERE_GRACE_YEARS) {
      premiereFactor = Math.max(
        PREMIERE_FLOOR,
        1 - PREMIERE_RATE * (premiereYears - PREMIERE_GRACE_YEARS)
      );
      parts.push(`premiered ${premiereYears.toFixed(0)} years ago`);
    }
  }

  const factor = Math.max(0.4, idleFactor * premiereFactor);
  if (factor >= 0.999) return { factor: 1, reason: null };
  return {
    factor,
    reason: `Old show penalty: ${parts.join(", ")} (score ×${factor.toFixed(2)})`,
  };
}

function normalizeMatchScores(ranked) {
  if (!ranked.length) return ranked;
  const ceiling = Math.max(...ranked.map((show) => Number(show.rankScore) || 0));
  const floor = Math.max(0, ceiling - 30);
  const span = Math.max(ceiling - floor, 1);
  return ranked.map((show) => ({
    ...show,
    // Relative display score only. Keep rankScore unchanged for ranking,
    // alerts, historical comparisons, and threshold settings.
    matchScore: Math.round(
      Math.max(0, Math.min(100, ((show.rankScore - floor) / span) * 100))
    ),
  }));
}

function rankShows(shows, settings, tasteProfile = null) {
  const maxTrakt = Math.max(1, ...shows.map((s) => s.trakt?.score || 0));
  const ranked = [];
  const notForUsIds = new Set(
    (tasteProfile?.anchors || [])
      .filter((anchor) => anchor.key === "not_for_us")
      .map((anchor) => String(anchor.tmdbId))
  );
  const tasteMaps =
    tasteProfile?.usefulMarks
      ? {
          genreMap: new Map(
            (tasteProfile.genres || []).map((row) => [String(row.key).toLowerCase(), row])
          ),
          themeMap: new Map(
            (tasteProfile.themes || []).map((row) => [String(row.key).toLowerCase(), row])
          ),
        }
      : null;

  for (const show of shows) {
    if (settings.excludeAnimation !== false && isAnimation(show)) {
      continue;
    }
    if (settings.excludeNonScripted !== false && isNonScripted(show)) {
      continue;
    }

    // Hard exclusion: procedurals removed entirely when requested (default).
    // The multiplicative penalty below still exists for anyone who re-enables them.
    if (!show.favorite && settings.excludeProcedurals !== false && looksProcedural(show)) {
      continue;
    }

    // Hard exclusion: non-English originals (opt-in). Favorites still keep a seat.
    if (
      !show.favorite &&
      settings.excludeForeignLanguage === true &&
      isForeignLanguageShow(show)
    ) {
      continue;
    }

    // User marked "Not for Us" — do not recommend, even if IMDb is strong.
    if (
      !show.favorite &&
      (show.watchStatus === "not_for_us" || notForUsIds.has(String(show.tmdbId)))
    ) {
      continue;
    }

    // Hard exclusion: shows that stopped airing years ago don't belong on a
    // "what's trending now" list at all — no penalty math, just gone.
    // Exception: compact prestige binges that are still streamable (age penalty
    // still applies below so they don't outrank currently airing shows).
    // Also keep titles with a concrete next-season premiere (e.g. Ted Lasso S4).
    const hideIdleYears = Number(settings.hideIdleYears ?? 4);
    if (!show.favorite && show.releaseState !== "upcoming" && hideIdleYears > 0) {
      const idle = idleYearsOf(show);
      if (
        idle != null &&
        idle > hideIdleYears &&
        !isCompactPrestigeBinge(show, settings) &&
        !hasUpcomingSeasonAnnounced(show)
      ) {
        continue;
      }
    }

    // Hard exclusion: known IMDb below the user floor (default 6.0). Missing
    // IMDb is kept so brand-new titles aren't hidden before ratings land.
    const minImdb = Number(settings.minImdbRating ?? 0);
    if (
      !show.favorite &&
      minImdb > 0 &&
      show.imdbRating != null &&
      Number.isFinite(Number(show.imdbRating)) &&
      Number(show.imdbRating) < minImdb
    ) {
      continue;
    }

    const trakt = traktScore(show, maxTrakt);
    const quality = qualityScore(show);
    const consensus = consensusScore(show);
    const inferredThemes = show.inferredThemes?.length
      ? show.inferredThemes
      : inferThemes(show);
    const showWithThemes =
      show.inferredThemes === inferredThemes ? show : { ...show, inferredThemes };
    const preference = preferenceScore(showWithThemes, settings);
    const trusted = trustedAudienceRating(show, settings);
    const taste = tasteScore(showWithThemes, tasteProfile, tasteMaps);
    // Compact prestige limited series shouldn't need a Sci-Fi genre boost to
    // surface — floor preference toward a quality-linked baseline so Drama /
    // period prestige (Lessons in Chemistry) isn't buried under +30 Sci-Fi peers.
    let preferenceForRank = preference.score;
    let prestigePrefReason = null;
    if (
      isCompactPrestigeBinge(show, settings) &&
      trusted &&
      trusted.rating >= 8.0 &&
      (trusted.votes || 0) >= 3000
    ) {
      // 8.0 → ~62, 8.2 → ~67, 8.5+ → ~72. Enough to compete with mid genre
      // boosts without equaling a maxed Sci-Fi +30 stack — and without needing
      // Romance boost (often zeroed after Bridgerton-style dislikes).
      const floor = Math.min(72, 62 + (trusted.rating - 8.0) * 25);
      if (preferenceForRank < floor) {
        preferenceForRank = preferenceForRank * 0.3 + floor * 0.7;
        prestigePrefReason = `Prestige limited-series preference floor (~${Math.round(floor)})`;
      }
    }
    // Exceptional long-runners (The Chosen: 6 seasons, IMDb 9.1) fail compact
    // caps but still deserve a preference floor so Family/Action tagging and
    // zeroed Romance don't bury a top-tier audience favorite.
    if (
      !prestigePrefReason &&
      trusted &&
      trusted.rating >= 8.7 &&
      (trusted.votes || 0) >= 10000
    ) {
      const floor = Math.min(70, 58 + (trusted.rating - 8.7) * 30);
      if (preferenceForRank < floor) {
        preferenceForRank = preferenceForRank * 0.35 + floor * 0.65;
        prestigePrefReason = `Exceptional audience preference floor (~${Math.round(floor)})`;
      }
    }
    // Short returning streamers at IMDb 7.5–7.9 (Your Friends & Neighbors) miss
    // the 8.0 compact bar but still warrant a mild preference floor when the
    // season just finished and size caps match a bingeable run.
    if (
      !prestigePrefReason &&
      isShortReturningBinge(show, settings) &&
      trusted &&
      trusted.rating >= 7.5
    ) {
      const floor = Math.min(60, 52 + (trusted.rating - 7.5) * 14);
      if (preferenceForRank < floor) {
        preferenceForRank = preferenceForRank * 0.4 + floor * 0.6;
        prestigePrefReason = `Returning-season preference floor (~${Math.round(floor)})`;
      }
    }
    // Loved franchise spinoffs/prequels (Outlander → Blood of My Blood) often
    // lack the parent's Sci-Fi tag and may have Romance boost zeroed — still
    // treat them as strong preference fits when title affinity is clear.
    if (
      taste?.similarTo &&
      !taste.similarTo.negative &&
      taste.similarTo.similarity >= 0.9 &&
      (taste.similarTo.key === "love" || taste.similarTo.key === "like")
    ) {
      const franchiseFloor = taste.similarTo.key === "love" ? 64 : 58;
      if (preferenceForRank < franchiseFloor) {
        preferenceForRank = preferenceForRank * 0.35 + franchiseFloor * 0.65;
        prestigePrefReason =
          prestigePrefReason ||
          `Loved franchise match (${taste.similarTo.name})`;
      }
    }
    // Explicit Want / Watching queue — stronger than a soft genre boost alone.
    // Star City sat ~#159 with Sci-Fi +30 and taste 94 because IMDb 7.5 still
    // dominated; an explicit queue mark means "surface this for us."
    const queued =
      show.watchStatus === "want" ||
      show.watchStatus === "watching" ||
      show.reaction === "love" ||
      show.reaction === "like";
    if (queued) {
      const queueFloor =
        show.reaction === "love" || show.watchStatus === "watching"
          ? 74
          : show.reaction === "like"
            ? 70
            : 72;
      if (preferenceForRank < queueFloor) {
        preferenceForRank = preferenceForRank * 0.3 + queueFloor * 0.7;
        prestigePrefReason =
          prestigePrefReason ||
          (show.watchStatus === "want"
            ? "On your Want list — preference floor"
            : show.watchStatus === "watching"
              ? "On your Watching list — preference floor"
              : "Marked interest — preference floor");
      }
    }
    const rawCompletion = completionScore(show, settings);
    const rawFreshness = freshnessScore(show, settings);
    // Primary fix: below the quality floor, freshness/completion contribute as
    // neutral — recent-release alone cannot outrank a higher-IMDb peer.
    // Want/Watching queue: keep binge/freshness credit — Robin Hood at 6.8 was
    // tapered + quality-curved into the #700s despite an explicit Want mark.
    const boostGate = queued
      ? {
          freshness: rawFreshness,
          completion: rawCompletion,
          gated: false,
          reason: null,
        }
      : gateBoostsForLowQuality(rawFreshness, rawCompletion, show, settings, maxTrakt);
    const completion = boostGate.completion;
    const freshness = boostGate.freshness;

    const w = settings.weights || {};
    const totalWeight =
      (w.trakt ?? 0.28) +
      (w.quality ?? 0.28) +
      (w.consensus ?? 0.16) +
      (w.preference ?? 0.18) +
      (w.completion ?? 0.1) +
      (w.freshness ?? 0.12);

    const baseScore =
      ((w.trakt ?? 0.28) * trakt.score +
        (w.quality ?? 0.28) * quality.score +
        (w.consensus ?? 0.16) * consensus.score +
        (w.preference ?? 0.18) * preferenceForRank +
        (w.completion ?? 0.1) * completion.score +
        (w.freshness ?? 0.12) * freshness.score) /
      (totalWeight || 1);
    // Existing component weights are relative and may sum above/below one.
    // Normalize them into baseScore, then reserve up to tasteWeight for taste.
    // Sparse profiles scale that share down via confidence.
    const configuredTasteWeight = clamp(Number(settings.tasteWeight ?? 0.18), 0, 0.3);
    const tasteConfidence = clamp(Number(tasteProfile?.confidence) || 0, 0, 1);
    const effectiveTasteWeight = configuredTasteWeight * tasteConfidence;
    const score =
      baseScore * (1 - effectiveTasteWeight) +
      taste.score * effectiveTasteWeight;

    const consensusFactor = consensus.discrepancy ? 0.35 : consensus.sparse ? 0.3 : 0.75;
    // Quiet Trakt is not the same as thin evidence when IMDb+TMDB already agree.
    // Floor buzz-confidence so brand-new prestige seasons aren't dampened solely
    // for lacking chart chatter.
    const traktTrust = consensus.sparse || consensus.discrepancy
      ? trakt.confidence
      : Math.max(trakt.confidence, 0.4);
    const confidence = clamp(
      ((traktTrust + quality.confidence + consensusFactor) / 3) * 100,
      0,
      100
    ) / 100;

    if (
      !show.favorite &&
      show.releaseState !== "upcoming" &&
      confidence < (settings.minConfidence ?? 0)
    ) continue;

    // Dampen the final score toward neutral when confidence is low, so a show
    // with strong preference-fit but almost no evidence can't take the top spot.
    const NEUTRAL = 45;
    const dampFactor = 0.35 + 0.65 * confidence;
    let dampedScore = NEUTRAL + (score - NEUTRAL) * dampFactor;

    const age = show.favorite
      ? { factor: 1, reason: "On your list — age filters bypassed" }
      : isCompactPrestigeBinge(show, settings)
        ? { factor: 1, reason: null }
        : agePenalty(show, settings);
    dampedScore *= age.factor;

    // Belt-and-suspenders: mild multiply after boosts are already gated.
    // Strong Trakt chart presence softens the curve for mid-IMDb buzz titles.
    let qFloor = qualityFloorPenalty(show, settings, maxTrakt);
    // Taste-endorsed short returning shows (YF&N at IMDb 7.7) were crushed by
    // the quality curve despite strong profile fit and a just-finished season.
    if (
      qFloor.factor < 1 &&
      taste.score >= 88 &&
      isShortReturningBinge(show, settings) &&
      trusted &&
      trusted.rating >= 7.5
    ) {
      const relief = Math.min(0.06, (taste.score - 85) / 100);
      const raised = Math.min(1, qFloor.factor + relief);
      if (raised > qFloor.factor) {
        qFloor = {
          ...qFloor,
          factor: raised,
          reason:
            raised >= 0.995
              ? null
              : `Quality curve softened (taste fit): ${trusted.source} ${trusted.rating.toFixed(1)} — score ×${raised.toFixed(2)}`,
        };
      }
    }
    // Want/Watching queue: don't let the quality curve bury a show you
    // explicitly asked to surface (Star City 7.5, Robin Hood 6.8).
    const queueRatingFloor = Math.max(
      0,
      Number(settings.minImdbRating ?? 6.0)
    );
    if (
      qFloor.factor < 1 &&
      queued &&
      trusted &&
      trusted.rating >= queueRatingFloor
    ) {
      const raised = Math.min(
        1,
        Math.max(
          qFloor.factor,
          trusted.rating >= 7.5 ? 0.995 : trusted.rating >= 7.0 ? 0.98 : 0.94
        )
      );
      if (raised > qFloor.factor) {
        qFloor = {
          ...qFloor,
          factor: raised,
          reason:
            raised >= 0.995
              ? null
              : `Quality curve softened (on your list): ${trusted.source} ${trusted.rating.toFixed(1)} — score ×${raised.toFixed(2)}`,
        };
      }
    }
    dampedScore *= qFloor.factor;

    // Multiplicative procedural penalty — strong enough that a well-rated
    // procedural can't outrank a decent sci-fi/thriller.
    const procedural = looksProcedural(show);
    const procRate = Math.min(0.7, Math.max(0, Number(settings.proceduralPenalty ?? 0.35)));
    let procReason = null;
    if (!show.favorite && procedural && procRate > 0) {
      dampedScore *= 1 - procRate;
      procReason = `Procedural penalty (score ×${(1 - procRate).toFixed(2)})`;
    }

    const foreign = isForeignLanguageShow(show);
    const foreignRate = Math.min(
      0.7,
      Math.max(0, Number(settings.foreignLanguagePenalty ?? 0))
    );
    let foreignReason = null;
    if (!show.favorite && foreign && foreignRate > 0 && settings.excludeForeignLanguage !== true) {
      dampedScore *= 1 - foreignRate;
      foreignReason = `Foreign-language penalty (score ×${(1 - foreignRate).toFixed(2)})`;
    }

    let queueRankReason = null;
    if (
      queued &&
      !procedural &&
      (
        !trusted ||
        !Number.isFinite(trusted.rating) ||
        trusted.rating >= queueRatingFloor
      )
    ) {
      const queueRankFloor =
        show.reaction === "love" || show.watchStatus === "watching" ? 63.5 : 62.5;
      // Soft minimum (not a hard clamp): pull scores up toward the floor while
      // keeping natural order. A hard clamp flattened ~40 loved shows to 63.5
      // and sorted them alphabetically (Daredevil above House of the Dragon).
      // remain≈0.18 keeps enough deficit that mid-6 Wants still clear ~60, but
      // HotD vs Daredevil-style gaps still break ties.
      if (dampedScore < queueRankFloor) {
        const gap = queueRankFloor - dampedScore;
        dampedScore = queueRankFloor - gap * 0.18;
        queueRankReason =
          show.watchStatus === "want"
            ? "On your Want list — soft rank lift"
            : show.watchStatus === "watching"
              ? "On your Watching list — soft rank lift"
              : "Marked interest — soft rank lift";
      }
    }

    const reasons = [
      age.reason,
      boostGate.reason,
      qFloor.reason,
      procReason,
      foreignReason,
      queueRankReason,
      prestigePrefReason,
      configuredTasteWeight > 0 ? taste.reason : "Taste learning disabled",
      preference.reason,
      freshness.reason,
      quality.reason,
      trakt.reason,
      consensus.reason,
      completion.reason,
    ].filter(Boolean);
    if (confidence < 0.5 && score > dampedScore + 2) {
      reasons.push(
        `Low evidence — score reduced from ${score.toFixed(0)} to ${dampedScore.toFixed(0)} (confidence ${Math.round(confidence * 100)}%)`
      );
    }

    ranked.push({
      ...show,
      providers: curateWatchProviders(show.providers, {
        networks: show.networks,
        network: show.network,
      }),
      inferredThemes,
      rankScore: Math.round(dampedScore * 10) / 10,
      confidence: Math.round(confidence * 100) / 100,
      discrepancy: consensus.discrepancy,
      isProcedural: procedural,
      isAnimation: isAnimation(show),
      isForeignLanguage: foreign,
      scoreBreakdown: {
        trakt: Math.round(trakt.score),
        quality: Math.round(quality.score),
        consensus: Math.round(consensus.score),
        preference: Math.round(preferenceForRank),
        completion: Math.round(completion.score),
        freshness: Math.round(freshness.score),
        taste: Math.round(taste.score),
        tasteConfidence: Math.round(tasteConfidence * 100),
        tasteInfluence: Math.round(effectiveTasteWeight * 1000) / 10,
        agePenalty: Math.round(age.factor * 100),
        qualityFloor: Math.round(qFloor.factor * 100),
        boostsGated: boostGate.gated ? 1 : 0,
      },
      reasons,
      why: reasons.slice(0, 4),
    });
  }

  ranked.sort((a, b) => b.rankScore - a.rankScore || b.confidence - a.confidence || String(a.name).localeCompare(String(b.name)));
  return normalizeMatchScores(
    ranked.map((s, i) => ({ ...s, rank: i + 1 }))
  );
}

module.exports = {
  rankShows,
  normalizeMatchScores,
  isAnimation,
  isNonScripted,
  looksProcedural,
  isCompactPrestigeBinge,
  isShortReturningBinge,
  qualityScore,
  qualityFloorPenalty,
  gateBoostsForLowQuality,
  trustedAudienceRating,
  traktScore,
  consensusScore,
  preferenceScore,
  completionScore,
  freshnessScore,
  freshnessAnchorMs,
  agePenalty,
  idleYearsOf,
  hasUpcomingSeasonAnnounced,
  reviewSentiment,
};
