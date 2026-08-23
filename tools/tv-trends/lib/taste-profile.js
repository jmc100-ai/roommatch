"use strict";

const { inferThemes } = require("./theme-inference");

const STATUS_WEIGHT = {
  watched: 1,
  watching: 0.65,
  want: 0.35,
  not_for_us: -1,
};

// Explicit reactions are stronger than watch-status intent and take precedence
// when present (never combined with the status weight for the same show).
const REACTION_WEIGHT = {
  dislike: -1.25,
  like: 1,
  love: 1.6,
};

/** How strongly an anchor pulls similar candidates (show-to-show similarity). */
const ANCHOR_SIM_WEIGHT = {
  love: 1,
  like: 0.65,
  watched: 0.35,
  watching: 0.35,
  want: 0.25,
  dislike: -1,
  not_for_us: -0.85,
};

const SIMILARITY_MIN = 0.28;
/** Soft not_for_us needs a clearer match than positives. */
const SIMILARITY_MIN_NEGATIVE = 0.4;
/**
 * Hard dislike needs a stronger match than shared Action/Drama. Weak Hero was
 * vetoing The Chosen (IMDb 9.1) on genre overlap alone (~0.45).
 */
const SIMILARITY_MIN_DISLIKE = 0.5;
const SIMILARITY_DELTA_CAP = 0.9;

const STOP_WORDS = new Set([
  "about", "after", "again", "against", "along", "also", "among", "around",
  "because", "before", "being", "between", "both", "could", "during", "each",
  "from", "have", "into", "itself", "more", "most", "other", "over", "same",
  "series", "show", "their", "them", "then", "there", "these", "they", "this", "that",
  "those", "through", "under", "very", "when", "where", "which", "while", "with",
  "would", "young", "family", "life", "world", "must", "find", "becomes", "will",
  "years", "down", "back", "returns", "follows", "people", "friends", "story",
]);

function clamp(value, min = 0, max = 1) {
  return Math.max(min, Math.min(max, value));
}

function normalizeLabel(value) {
  return String(value || "").trim().replace(/\s+/g, " ");
}

function extractThemeTokens(text, inferredTags = []) {
  const words = String(text || "")
    .toLowerCase()
    .replace(/['’]s\b/g, "")
    .match(/[a-z][a-z-]{3,}/g) || [];
  const tokens = [...words, ...(Array.isArray(inferredTags) ? inferredTags : [])]
    .map((value) => normalizeLabel(value).toLowerCase())
    .filter((value) => value.length >= 4 && !STOP_WORDS.has(value) && !/^\d+$/.test(value));
  return [...new Set(tokens)].slice(0, 40);
}

function addSignal(map, label, weight) {
  const key = normalizeLabel(label);
  if (!key) return;
  const normalizedKey = key.toLowerCase();
  const row = map.get(normalizedKey) || { key, value: 0, evidence: 0 };
  row.value += weight;
  row.evidence += Math.abs(weight);
  map.set(normalizedKey, row);
}

function finalizeSignals(map, usefulWeight) {
  return [...map.values()]
    .map((row) => ({
      key: row.key,
      score: clamp(row.value / Math.max(1.5, usefulWeight), -1, 1),
      evidence: Math.round(row.evidence * 100) / 100,
    }))
    .filter((row) => Math.abs(row.score) >= 0.025)
    .sort((a, b) => Math.abs(b.score) - Math.abs(a.score) || b.evidence - a.evidence);
}

function showForEntry(id, entry, showsById) {
  const source = showsById instanceof Map
    ? showsById.get(String(id)) || showsById.get(Number(id))
    : showsById?.[String(id)];
  return { ...(source || {}), ...(entry || {}) };
}

function resolvedThemes(show) {
  if (show?.overview || (show?.genres || []).length || (show?.keywords || []).length) {
    return inferThemes(show);
  }
  return Array.isArray(show?.inferredThemes) ? show.inferredThemes : [];
}

function evidenceWeightForEntry(entry, resetAtMs) {
  const reaction = REACTION_WEIGHT[entry?.reaction];
  const reactionMs = Date.parse(entry?.reactionUpdatedAt || "");
  const reactionFresh =
    Number.isFinite(reaction) &&
    (!Number.isFinite(resetAtMs) ||
      (Number.isFinite(reactionMs) && reactionMs > resetAtMs));
  if (reactionFresh) {
    return { weight: reaction, source: "reaction", key: entry.reaction };
  }

  const statusWeight = STATUS_WEIGHT[entry?.status];
  const statusMs = Date.parse(entry?.updatedAt || "");
  const statusFresh =
    Number.isFinite(statusWeight) &&
    (!Number.isFinite(resetAtMs) ||
      (Number.isFinite(statusMs) && statusMs > resetAtMs));
  if (statusFresh) {
    return { weight: statusWeight, source: "status", key: entry.status };
  }
  return null;
}

/**
 * Content fingerprint for show-to-show similarity.
 * Providers/networks intentionally excluded — streaming service ≠ taste.
 * Returns a plain object { featureKey: weight } for JSON-safe profile storage.
 */
function showFingerprint(show) {
  const features = Object.create(null);

  function add(key, weight) {
    const k = normalizeLabel(key).toLowerCase();
    if (!k || !(weight > 0)) return;
    features[k] = Math.max(features[k] || 0, weight);
  }

  for (const genre of show.genres || []) {
    add(`genre:${genre}`, 2);
  }

  for (const themeRow of resolvedThemes(show)) {
    const id = themeRow.key || themeRow.label;
    const confidence = Number(themeRow.confidence);
    add(`theme:${id}`, 3 * (Number.isFinite(confidence) ? confidence : 0.7));
  }

  const tokens = extractThemeTokens(show.overview, [
    ...(show.inferredTags || []),
    ...(show.keywords || []),
  ]).slice(0, 24);
  for (const token of tokens) {
    add(`tok:${token}`, 0.5);
  }

  return features;
}

function fingerprintSize(features) {
  return Object.keys(features || {}).length;
}

function weightedJaccard(featuresA, featuresB, keyFilter) {
  const a = featuresA || {};
  const b = featuresB || {};
  const keys = new Set(
    [...Object.keys(a), ...Object.keys(b)].filter((key) =>
      keyFilter ? keyFilter(key) : true
    )
  );
  if (!keys.size) return null;
  let inter = 0;
  let union = 0;
  for (const key of keys) {
    const wa = Number(a[key]) || 0;
    const wb = Number(b[key]) || 0;
    inter += Math.min(wa, wb);
    union += Math.max(wa, wb);
  }
  return union > 0 ? inter / union : 0;
}

/**
 * Layered similarity: themes and genres dominate. Overview tokens alone used to
 * drown shared Drama/Historical signals (Wolf Hall ↔ Lessons in Chemistry).
 * Genre-only twins with no story overlap (The Chosen ↔ Weak Hero via bogus
 * Action & Adventure) are capped so they don't look alike.
 */
function showSimilarity(featuresA, featuresB) {
  const themeSim = weightedJaccard(featuresA, featuresB, (key) => key.startsWith("theme:"));
  const genreSim = weightedJaccard(featuresA, featuresB, (key) => key.startsWith("genre:"));
  const tokenSim = weightedJaccard(featuresA, featuresB, (key) => key.startsWith("tok:"));

  const parts = [];
  if (themeSim != null) parts.push({ sim: themeSim, w: 0.5 });
  if (genreSim != null) parts.push({ sim: genreSim, w: 0.35 });
  if (tokenSim != null) parts.push({ sim: tokenSim, w: 0.15 });
  if (!parts.length) {
    return weightedJaccard(featuresA, featuresB, null) || 0;
  }
  const weightSum = parts.reduce((sum, row) => sum + row.w, 0);
  let score = parts.reduce((sum, row) => sum + row.sim * row.w, 0) / weightSum;

  const thinStory = tokenSim == null || tokenSim < 0.05;
  const thinTheme = themeSim == null || themeSim < 0.35;
  if (thinStory && thinTheme) {
    score = Math.min(score, 0.26);
  }
  return score;
}

/** Strip articles/punctuation so "Outlander: Blood of My Blood" ↔ "Outlander". */
function normalizeShowTitle(name) {
  return String(name || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\b(the|a|an)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Parent/spinoff/prequel title affinity. Content fingerprints miss these when
 * TMDB genres diverge (Outlander = Drama+Sci-Fi, Blood of My Blood = Drama only).
 */
function franchiseTitleAffinity(nameA, nameB) {
  const a = normalizeShowTitle(nameA);
  const b = normalizeShowTitle(nameB);
  if (!a || !b) return 0;
  if (a === b) return 1;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  // Short titles like "it" / "from" are too ambiguous as franchise roots.
  if (short.length < 6) return 0;
  if (long.startsWith(`${short} `)) return 0.95;
  return 0;
}

function combinedSimilarity(show, anchor, candidateFp) {
  const contentSim = showSimilarity(candidateFp, anchor.features);
  const franchise = franchiseTitleAffinity(show?.name, anchor?.name);
  return Math.max(contentSim, franchise);
}

function buildTasteProfile(watchState, showsById, options = {}) {
  const resetAtMs = Date.parse(options.resetAt || "");
  const genre = new Map();
  const provider = new Map();
  const theme = new Map();
  const anchors = [];
  const counts = {
    watched: 0,
    watching: 0,
    want: 0,
    not_for_us: 0,
    dislike: 0,
    like: 0,
    love: 0,
  };
  const qualityEvidence = [];
  const recencyEvidence = [];
  const completionEvidence = [];
  let usefulMarks = 0;
  let usefulWeight = 0;
  let reactionMarks = 0;

  for (const [id, entry] of Object.entries(watchState || {})) {
    const evidence = evidenceWeightForEntry(entry, resetAtMs);
    if (!evidence) continue;
    const { weight, source, key } = evidence;

    const show = showForEntry(id, entry, showsById);
    const hasSignals =
      (show.genres || []).length ||
      (show.providers || []).length ||
      show.network ||
      show.overview ||
      (show.keywords || []).length ||
      (show.inferredThemes || []).length ||
      (show.inferredTags || []).length;
    if (!hasSignals) continue;

    usefulMarks += 1;
    usefulWeight += Math.abs(weight);
    if (source === "reaction") {
      reactionMarks += 1;
      counts[key] += 1;
    } else {
      counts[key] += 1;
    }
    (show.genres || []).forEach((value) => addSignal(genre, value, weight));
    // Providers still learned for profile summary / filters, but not used in
    // tasteScore matching (see plan: service ≠ taste).
    [...(show.providers || []), ...(show.network ? [show.network] : [])]
      .forEach((value) => addSignal(provider, value, weight));
    const inferredThemes = resolvedThemes(show);
    inferredThemes.forEach((themeRow) =>
      addSignal(theme, themeRow.label, weight * themeRow.confidence * 1.35)
    );
    extractThemeTokens(show.overview, [
      ...(show.inferredTags || []),
      ...(show.keywords || []),
    ])
      .forEach((value) => addSignal(theme, value, weight));

    const features = showFingerprint(show);
    const simWeight = ANCHOR_SIM_WEIGHT[key];
    if (Number.isFinite(simWeight) && fingerprintSize(features) >= 2) {
      anchors.push({
        tmdbId: show.tmdbId != null ? show.tmdbId : id,
        name: show.name || entry.name || `Show ${id}`,
        key,
        simWeight,
        features,
      });
    }

    // Behavioral bands use positive evidence only. Ratings are never learned as
    // "low quality is preferred"; they can only establish a conservative floor.
    if (weight > 0) {
      const rating = Number(show.imdbRating ?? show.tmdbRating);
      const votes = Number(show.imdbRating != null ? show.imdbVotes : show.tmdbVotes) || 0;
      if (Number.isFinite(rating) && rating > 0 && votes >= 100) {
        qualityEvidence.push({ rating, weight });
      }
      const year = Number(String(show.firstAirDate || "").slice(0, 4));
      if (Number.isFinite(year) && year > 1950) {
        recencyEvidence.push({ year, weight });
      }
      if (show.releaseState) {
        completionEvidence.push({
          complete: ["series_ended", "current_season_complete"].includes(show.releaseState),
          weight,
        });
      }
    }
  }

  const confidence = usefulMarks < 3
    ? usefulMarks * 0.1
    : clamp(0.3 + (1 - Math.exp(-(usefulMarks - 2) / 7)) * 0.65, 0, 0.95);
  const genres = finalizeSignals(genre, usefulWeight);
  const providers = finalizeSignals(provider, usefulWeight);
  const themes = finalizeSignals(theme, usefulWeight);

  let qualityBand = null;
  if (qualityEvidence.length >= 3) {
    const den = qualityEvidence.reduce((sum, row) => sum + row.weight, 0);
    const avg = qualityEvidence.reduce((sum, row) => sum + row.rating * row.weight, 0) / den;
    qualityBand = { preferredMinimum: Math.max(6.8, Math.round((avg - 0.7) * 10) / 10), evidence: qualityEvidence.length };
  }

  let recency = null;
  if (recencyEvidence.length >= 4) {
    const den = recencyEvidence.reduce((sum, row) => sum + row.weight, 0);
    const avgYear = recencyEvidence.reduce((sum, row) => sum + row.year * row.weight, 0) / den;
    recency = { averageYear: Math.round(avgYear), evidence: recencyEvidence.length };
  }

  let completion = null;
  if (completionEvidence.length >= 4) {
    const den = completionEvidence.reduce((sum, row) => sum + row.weight, 0);
    const share = completionEvidence.reduce((sum, row) => sum + (row.complete ? row.weight : 0), 0) / den;
    if (share >= 0.7 || share <= 0.3) completion = { preferComplete: share >= 0.7, share, evidence: completionEvidence.length };
  }

  const likedGenres = genres.filter((row) => row.score > 0).slice(0, 5);
  const likedProviders = providers.filter((row) => row.score > 0).slice(0, 5);
  const likedThemes = themes.filter((row) => row.score > 0).slice(0, 8);
  const disliked = [...genres, ...providers, ...themes]
    .filter((row) => row.score < 0)
    .sort((a, b) => a.score - b.score)
    .slice(0, 8);
  const summaryParts = [];
  if (reactionMarks) {
    const bits = [];
    if (counts.love) bits.push(`${counts.love} loved`);
    if (counts.like) bits.push(`${counts.like} liked`);
    if (counts.dislike) bits.push(`${counts.dislike} disliked`);
    if (bits.length) summaryParts.push(`Reactions: ${bits.join(", ")}`);
  }
  if (likedGenres.length) summaryParts.push(`Genres: ${likedGenres.slice(0, 3).map((row) => row.key).join(", ")}`);
  if (likedProviders.length) summaryParts.push(`Services: ${likedProviders.slice(0, 3).map((row) => row.key).join(", ")}`);
  if (likedThemes.length) summaryParts.push(`Themes: ${likedThemes.slice(0, 4).map((row) => row.key).join(", ")}`);

  return {
    confidence: Math.round(confidence * 1000) / 1000,
    usefulMarks,
    reactionMarks,
    counts,
    genres,
    providers,
    themes,
    likedGenres,
    likedProviders,
    likedThemes,
    disliked,
    anchors,
    qualityBand,
    recency,
    completion,
    summary: summaryParts.join(" · ") || "Mark at least three shows to start learning",
    resetAt: options.resetAt || null,
  };
}

function signalMap(rows) {
  return new Map((rows || []).map((row) => [String(row.key).toLowerCase(), row]));
}

function bestAnchorMatch(show, anchors) {
  const candidateId = show.tmdbId != null ? String(show.tmdbId) : null;
  // Memoize per show within a rank pass — fingerprinting overview tokens was
  // ~2s across ~1k titles when recomputed on every click.
  const candidateFp = show.__fingerprint || (show.__fingerprint = showFingerprint(show));
  let bestPos = null;
  let bestNeg = null;

  for (const anchor of anchors || []) {
    if (candidateId != null && String(anchor.tmdbId) === candidateId) continue;
    const similarity = combinedSimilarity(show, anchor, candidateFp);
    const signed = similarity * Number(anchor.simWeight);
    if (signed > 0) {
      if (similarity < SIMILARITY_MIN) continue;
      if (!bestPos || signed > bestPos.signed) {
        bestPos = { ...anchor, similarity, signed };
      }
    } else if (signed < 0) {
      const negMin =
        anchor.key === "dislike" ? SIMILARITY_MIN_DISLIKE : SIMILARITY_MIN_NEGATIVE;
      if (similarity < negMin) continue;
      if (!bestNeg || signed < bestNeg.signed) {
        bestNeg = { ...anchor, similarity, signed };
      }
    }
  }

  // If both a loved and disliked show match, prefer the love unless the dislike
  // is clearly stronger. Soft not_for_us anchors (e.g. Bridgerton) often share
  // Drama/period/romance with literary period dramas and would otherwise veto
  // Lessons in Chemistry despite a loved Wolf Hall peer.
  // Also: a mild positive peer beats a borderline dislike — elite shows with
  // only loose Action/Drama overlap to a dislike were getting crushed.
  if (bestPos && bestNeg) {
    const softNeg = bestNeg.key === "not_for_us";
    const negMag = Math.abs(bestNeg.signed) * (softNeg ? 0.9 : 1);
    const closenessSlack = softNeg ? 0.22 : 0.12;
    const loveHolds =
      bestPos.signed + 0.08 >= negMag ||
      (bestPos.similarity >= SIMILARITY_MIN && bestNeg.similarity < 0.55) ||
      (bestPos.similarity >= 0.4 && bestNeg.similarity < bestPos.similarity + 0.25) ||
      bestPos.similarity + closenessSlack >= bestNeg.similarity;
    if (loveHolds) bestNeg = null;
    else bestPos = null;
  }

  return { bestPos, bestNeg, candidateFp };
}

function tasteScore(show, profile, maps = null) {
  if (!profile || !profile.usefulMarks) {
    return {
      score: 50,
      reason: "Taste profile needs more history",
      matches: [],
      mismatches: [],
      similarTo: null,
    };
  }
  const genreMap = maps?.genreMap || signalMap(profile.genres);
  const themeMap = maps?.themeMap || signalMap(profile.themes);
  const signals = [];

  (show.genres || []).forEach((value) => {
    const row = genreMap.get(String(value).toLowerCase());
    if (row) signals.push({ ...row, kind: "genre", weight: 1.2 });
  });
  // Providers intentionally omitted from matching — shared cable apps were
  // flooding reasons with "YouTube TV" / "Spectrum" instead of content taste.
  const inferredThemes = resolvedThemes(show);
  inferredThemes.forEach((themeRow) => {
    const row = themeMap.get(themeRow.label.toLowerCase());
    if (row) {
      const nativeWestern =
        themeRow.key === "western" &&
        (show.genres || []).some((genre) => String(genre).toLowerCase() === "western");
      signals.push({
        ...row,
        key: themeRow.label,
        kind: "inferred-theme",
        // Native Western already contributes through the learned genre signal.
        // Retain a small corroboration value without counting it twice.
        weight: (nativeWestern ? 0.2 : 1.05) * themeRow.confidence,
      });
    }
  });
  extractThemeTokens(show.overview, [
    ...(show.inferredTags || []),
    ...(show.keywords || []),
  ]).forEach((value) => {
    const row = themeMap.get(value);
    if (row) signals.push({ ...row, kind: "theme", weight: 0.22 });
  });

  const nonThemeDelta = signals
    .filter((row) => row.kind !== "theme" && row.kind !== "inferred-theme")
    .reduce((sum, row) => sum + row.score * row.weight, 0);
  const inferredThemeDelta = clamp(
    signals
      .filter((row) => row.kind === "inferred-theme")
      .reduce((sum, row) => sum + row.score * row.weight, 0),
    -1.8,
    1.8
  );
  const tokenThemeDelta = clamp(
    signals
      .filter((row) => row.kind === "theme")
      .reduce((sum, row) => sum + row.score * row.weight, 0),
    -0.7,
    0.7
  );
  let delta = nonThemeDelta + inferredThemeDelta + tokenThemeDelta;
  if (profile.qualityBand) {
    const rating = Number(show.imdbRating ?? show.tmdbRating);
    if (Number.isFinite(rating) && rating < profile.qualityBand.preferredMinimum) {
      delta -= Math.min(0.7, (profile.qualityBand.preferredMinimum - rating) * 0.3);
    }
  }
  if (profile.completion && show.releaseState) {
    const complete = ["series_ended", "current_season_complete"].includes(show.releaseState);
    delta += complete === profile.completion.preferComplete ? 0.18 : -0.12;
  }

  const { bestPos, bestNeg } = bestAnchorMatch(show, profile.anchors);
  let similarityDelta = 0;
  if (bestPos) similarityDelta += bestPos.signed * 1.15;
  if (bestNeg) similarityDelta += bestNeg.signed * 1.0;
  similarityDelta = clamp(similarityDelta, -SIMILARITY_DELTA_CAP, SIMILARITY_DELTA_CAP);
  delta += similarityDelta;

  // Explicit marks on this title itself (skipped for peer similarity) still
  // floor taste — loving S1 of a returning show should lift that show.
  // "want" is an explicit queue signal and must not score as neutral.
  const selfKey = show.reaction || show.watchStatus || null;
  let selfFloor = null;
  if (selfKey === "love") selfFloor = 92;
  else if (selfKey === "like" || selfKey === "watching") selfFloor = 84;
  else if (selfKey === "want") selfFloor = 88;
  else if (selfKey === "watched") selfFloor = 76;

  const matches = signals.filter((row) => row.score > 0.04)
    .sort((a, b) => b.score * b.weight - a.score * a.weight).slice(0, 3);
  const mismatches = signals.filter((row) => row.score < -0.04)
    .sort((a, b) => a.score * a.weight - b.score * b.weight).slice(0, 3);
  let score = clamp(50 + delta * 22, 0, 100);
  if (selfFloor != null && score < selfFloor) score = selfFloor;

  let similarTo = null;
  if (bestPos && bestPos.signed >= Math.abs(bestNeg?.signed || 0)) {
    similarTo = {
      name: bestPos.name,
      tmdbId: bestPos.tmdbId,
      similarity: Math.round(bestPos.similarity * 100) / 100,
      key: bestPos.key,
    };
  } else if (bestNeg) {
    similarTo = {
      name: bestNeg.name,
      tmdbId: bestNeg.tmdbId,
      similarity: Math.round(bestNeg.similarity * 100) / 100,
      key: bestNeg.key,
      negative: true,
    };
  }

  let reason = "Taste match: neutral";
  if (similarTo && !similarTo.negative) {
    reason = `Similar to ${similarTo.name}`;
    if (matches.length) {
      reason += ` · ${matches.map((row) => row.key).join(", ")}`;
    }
  } else if (similarTo?.negative) {
    reason = `Similar to disliked ${similarTo.name}`;
  } else if (matches.length) {
    reason = `Taste match: ${matches.map((row) => row.key).join(", ")}; similar to marked shows`;
  }
  if (mismatches.length && (!matches.length || score < 45) && !similarTo?.negative) {
    reason = `Taste mismatch: ${mismatches.map((row) => row.key).join(", ")}`;
  }
  return { score, reason, matches, mismatches, similarTo, similarityDelta };
}

/** Drop bulky fingerprint maps before writing tasteProfile to ranked.json / API. */
function summarizeTasteProfile(profile, settings = {}) {
  if (!profile) return profile;
  const tasteWeight = Number(settings.tasteWeight ?? profile.configuredWeight ?? 0.18);
  return {
    ...profile,
    anchors: (profile.anchors || []).map(({ tmdbId, name, key, simWeight }) => ({
      tmdbId,
      name,
      key,
      simWeight,
    })),
    configuredWeight: tasteWeight,
    effectiveWeight: tasteWeight * (Number(profile.confidence) || 0),
  };
}

module.exports = {
  STATUS_WEIGHT,
  REACTION_WEIGHT,
  ANCHOR_SIM_WEIGHT,
  SIMILARITY_MIN,
  SIMILARITY_MIN_NEGATIVE,
  SIMILARITY_MIN_DISLIKE,
  extractThemeTokens,
  showFingerprint,
  showSimilarity,
  franchiseTitleAffinity,
  normalizeShowTitle,
  buildTasteProfile,
  tasteScore,
  summarizeTasteProfile,
};
