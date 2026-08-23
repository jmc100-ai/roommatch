"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  rankShows,
  normalizeMatchScores,
  isAnimation,
  isNonScripted,
  looksProcedural,
  consensusScore,
  completionScore,
  freshnessScore,
  idleYearsOf,
  agePenalty,
  qualityScore,
  qualityFloorPenalty,
  gateBoostsForLowQuality,
  hasUpcomingSeasonAnnounced,
} = require("../lib/ranking");
const { DEFAULT_SETTINGS } = require("../lib/config");
const { normalizeTitle, emptyBucket } = require("../lib/sources/trakt");
const {
  completionFromDetails,
  titleSimilarity,
  candidatePriority,
} = require("../lib/sources/tmdb");
const { findNewTrendCandidates } = require("../lib/alerts");
const { mockRefreshPayload } = require("../lib/mock");
const { buildTasteProfile } = require("../lib/taste-profile");

const baseSettings = () => structuredClone(DEFAULT_SETTINGS);

describe("normalized display scores", () => {
  it("puts the best match at 100 without changing raw ranking scores", () => {
    const input = [
      { name: "Best", rankScore: 64.3 },
      { name: "Strong", rankScore: 58.8 },
      { name: "Weak", rankScore: 34.3 },
    ];
    const normalized = normalizeMatchScores(input);
    assert.deepEqual(normalized.map((show) => show.rankScore), [64.3, 58.8, 34.3]);
    assert.deepEqual(normalized.map((show) => show.matchScore), [100, 82, 0]);
  });

  it("keeps matchScore stable when lower-ranked shows are filtered out", () => {
    const full = normalizeMatchScores([
      { name: "Top", rankScore: 64.3 },
      { name: "Dutton Ranch", rankScore: 61.9 },
      { name: "Lower", rankScore: 50 },
    ]);
    const duttonFull = full.find((show) => show.name === "Dutton Ranch").matchScore;
    // Simulate hide-watched removing the top show from the page only.
    const visible = full.filter((show) => show.name !== "Top");
    assert.equal(
      visible.find((show) => show.name === "Dutton Ranch").matchScore,
      duttonFull
    );
    assert.ok(duttonFull < 100, "Dutton must stay below the true catalog top");
  });
});

describe("genre / format filters", () => {
  it("detects animation", () => {
    assert.equal(isAnimation({ genres: ["Animation", "Drama"] }), true);
    assert.equal(isAnimation({ genres: ["Drama"] }), false);
  });

  it("detects procedurals", () => {
    assert.equal(
      looksProcedural({
        name: "City Hospital",
        overview: "A medical procedural following detectives and doctors.",
        genres: ["Crime", "Drama"],
        episodesTotal: 120,
      }),
      true
    );
    assert.equal(
      looksProcedural({
        name: "Severance",
        overview: "Workplace sci-fi mystery.",
        genres: ["Mystery", "Sci-Fi & Fantasy"],
        episodesTotal: 20,
      }),
      false
    );
  });

  it("does not treat FBI-in-overview miniseries as procedurals", () => {
    // Lucky (Apple TV) — overview mentions FBI but it's a short serialized drama.
    assert.equal(
      looksProcedural({
        name: "Lucky",
        overview:
          "A woman is pursued by the FBI after a high-stakes heist goes wrong.",
        genres: ["Crime", "Drama"],
        type: "Miniseries",
        totalSeasons: 1,
        totalEpisodes: 8,
      }),
      false
    );
    // Title franchise still counts (FBI: Most Wanted).
    assert.equal(
      looksProcedural({
        name: "FBI: Most Wanted",
        overview: "The Fugitive Task Force tracks America's most wanted.",
        genres: ["Crime", "Drama"],
        totalSeasons: 6,
        totalEpisodes: 100,
      }),
      true
    );
  });

  it("does not let Mystery shield long-running detective-of-the-week shows", () => {
    assert.equal(
      looksProcedural({
        name: "Midsomer Murders",
        overview:
          "The peacefulness of the Midsomer community is shattered by violent crimes, suspects are placed under suspicion, and it is up to a veteran DCI and his young sergeant to calmly and diligently eliminate the innocent and ruthlessly pursue the guilty.",
        genres: ["Crime", "Drama", "Mystery"],
        totalSeasons: 25,
        totalEpisodes: 144,
      }),
      true
    );
    // Short serialized crime mystery anthologies stay (True Detective shape).
    assert.equal(
      looksProcedural({
        name: "Night Parish",
        overview: "A layered crime mystery unfolds across one Louisiana parish.",
        genres: ["Crime", "Drama", "Mystery"],
        totalSeasons: 4,
        totalEpisodes: 30,
      }),
      false
    );
  });

  it("treats long-running non-genre shows as procedurals", () => {
    // Grey's Anatomy shape: 22 seasons of episodic drama
    assert.equal(
      looksProcedural({
        name: "City Hospital Nights",
        overview: "Doctors navigate love and loss at a Seattle hospital.",
        genres: ["Drama"],
        seasonNumber: 22,
        episodesTotal: 18,
      }),
      true
    );
    // Long-running sci-fi (Doctor Who shape) is NOT swept up
    assert.equal(
      looksProcedural({
        name: "Time Wanderer",
        overview: "A time traveller explores the universe.",
        genres: ["Sci-Fi & Fantasy", "Adventure"],
        seasonNumber: 14,
        episodesTotal: 10,
      }),
      false
    );
  });

  it("detects and excludes non-scripted shows", () => {
    assert.equal(isNonScripted({ genres: ["Talk", "Comedy"] }), true);
    assert.equal(isNonScripted({ genres: ["News"] }), true);
    assert.equal(isNonScripted({ genres: ["Soap", "Drama"] }), true);
    assert.equal(isNonScripted({ genres: ["Drama", "Mystery"] }), false);
    const shows = [
      ...mockRefreshPayload().shows,
      {
        tmdbId: 900003,
        name: "The Nightly Chat",
        overview: "Celebrity interviews and topical comedy.",
        firstAirDate: "2024-01-01",
        genres: ["Talk", "Comedy"],
        tmdbRating: 7.5,
        tmdbVotes: 900,
        providers: [],
        reviews: [],
        releaseState: "releasing",
        trakt: { score: 5, lists: 1, watchers: 50, plays: 5, excerpts: [], links: [] },
      },
    ];
    const ranked = rankShows(shows, baseSettings());
    assert.ok(!ranked.some((s) => s.name === "The Nightly Chat"));
  });

  it("excludes animation from ranked list", () => {
    const ranked = rankShows(mockRefreshPayload().shows, baseSettings());
    assert.ok(!ranked.some((s) => /hunter/i.test(s.name)));
  });
});

describe("scoring", () => {
  function tasteFixture(tmdbId, name, genres, providers, imdbRating = 8) {
    return {
      tmdbId,
      name,
      overview: `${name} follows a mystery across a distant colony.`,
      firstAirDate: "2025-01-01",
      lastAirDate: "2026-06-01",
      genres,
      providers,
      tmdbRating: imdbRating,
      tmdbVotes: 2000,
      imdbRating,
      imdbVotes: 20000,
      reviews: [{ rating: imdbRating, content: "Good" }],
      releaseState: "current_season_complete",
      trakt: { score: 10, lists: 2, watchers: 100, plays: 20, excerpts: [], links: [] },
    };
  }

  it("raises liked genres and lowers not-for-us genres", () => {
    const profile = buildTasteProfile({
      1: { status: "watched", updatedAt: "2026-07-01", genres: ["Mystery"], providers: ["Apple TV+"], overview: "A cerebral mystery conspiracy." },
      2: { status: "watched", updatedAt: "2026-07-02", genres: ["Mystery"], providers: ["Apple TV+"], overview: "A strange mystery conspiracy." },
      3: { status: "watched", updatedAt: "2026-07-03", genres: ["Mystery"], providers: ["Apple TV+"], overview: "A layered mystery conspiracy." },
      4: { status: "not_for_us", updatedAt: "2026-07-04", genres: ["Romance"], providers: ["Peacock"], overview: "A dating romance competition." },
    });
    const liked = tasteFixture(910001, "Liked Shape", ["Mystery"], ["Apple TV+"]);
    const disliked = tasteFixture(910002, "Disliked Shape", ["Romance"], ["Peacock"]);
    const base = baseSettings();
    const neutralSettings = {
      ...base,
      preferredProviders: [],
      tasteWeight: 0.18,
      genreBoosts: Object.fromEntries(Object.keys(base.genreBoosts).map((k) => [k, 0])),
    };
    const ranked = rankShows([liked, disliked], neutralSettings, profile);
    assert.ok(ranked.find((show) => show.tmdbId === liked.tmdbId).rankScore >
      ranked.find((show) => show.tmdbId === disliked.tmdbId).rankScore);
    assert.ok(
      ranked[0].reasons.some((reason) => /Taste match|Similar to/i.test(reason)),
      `expected taste reason, got: ${ranked[0].reasons.join(" | ")}`
    );
  });

  it("uses loved/disliked reactions in ranking while quality still wins", () => {
    const profile = buildTasteProfile({
      1: {
        reaction: "love",
        reactionUpdatedAt: "2026-07-01",
        genres: ["Mystery"],
        providers: ["Apple TV+"],
        overview: "A cerebral mystery conspiracy.",
      },
      2: {
        reaction: "love",
        reactionUpdatedAt: "2026-07-02",
        genres: ["Mystery"],
        providers: ["Apple TV+"],
        overview: "A strange mystery conspiracy.",
      },
      3: {
        reaction: "love",
        reactionUpdatedAt: "2026-07-03",
        genres: ["Mystery"],
        providers: ["Apple TV+"],
        overview: "A layered mystery conspiracy.",
      },
      4: {
        reaction: "dislike",
        reactionUpdatedAt: "2026-07-04",
        genres: ["Romance"],
        providers: ["Peacock"],
        overview: "A dating romance competition.",
      },
    });
    const lovedShape = tasteFixture(910101, "Loved Shape", ["Mystery"], ["Apple TV+"], 8.1);
    const dislikedShape = tasteFixture(910102, "Disliked Shape", ["Romance"], ["Peacock"], 8.1);
    const lowQualityLovedShape = tasteFixture(910103, "Low Quality Loved", ["Mystery"], ["Apple TV+"], 6.2);
    const base = baseSettings();
    const settings = {
      ...base,
      preferredProviders: [],
      tasteWeight: 0.18,
      genreBoosts: Object.fromEntries(Object.keys(base.genreBoosts).map((k) => [k, 0])),
    };
    const ranked = rankShows([lovedShape, dislikedShape, lowQualityLovedShape], settings, profile);
    assert.ok(
      ranked.find((show) => show.tmdbId === lovedShape.tmdbId).rankScore >
        ranked.find((show) => show.tmdbId === dislikedShape.tmdbId).rankScore
    );
    assert.equal(ranked[0].tmdbId, lovedShape.tmdbId);
    assert.ok(
      ranked.find((show) => show.tmdbId === lowQualityLovedShape.tmdbId).rank >
        ranked.find((show) => show.tmdbId === lovedShape.tmdbId).rank
    );
  });

  it("does not let taste rescue a trusted low-IMDb show", () => {
    const profile = buildTasteProfile(Object.fromEntries(
      [1, 2, 3, 4, 5].map((id) => [id, {
        status: "watched", updatedAt: `2026-07-0${id}`,
        genres: ["Mystery"], providers: ["Apple TV+"], overview: "A mystery colony conspiracy.",
      }])
    ));
    const low = tasteFixture(910010, "Perfect Taste Low Quality", ["Mystery"], ["Apple TV+"], 6.2);
    const high = tasteFixture(910011, "Neutral Prestige", ["Drama"], ["Netflix"], 8.2);
    const base = baseSettings();
    const settings = {
      ...base,
      preferredProviders: [],
      genreBoosts: Object.fromEntries(Object.keys(base.genreBoosts).map((k) => [k, 0])),
    };
    const ranked = rankShows([low, high], settings, profile);
    assert.equal(ranked[0].tmdbId, high.tmdbId);
    assert.ok(ranked.find((show) => show.tmdbId === low.tmdbId).scoreBreakdown.qualityFloor < 80);
  });

  it("weight zero leaves ranking and scores unchanged", () => {
    const shows = [
      tasteFixture(910020, "One", ["Mystery"], ["Apple TV+"]),
      tasteFixture(910021, "Two", ["Drama"], ["Netflix"]),
    ];
    const profile = buildTasteProfile({
      1: { status: "watched", updatedAt: "2026-07-01", genres: ["Mystery"], overview: "Mystery conspiracy." },
      2: { status: "watched", updatedAt: "2026-07-02", genres: ["Mystery"], overview: "Mystery secrets." },
      3: { status: "watched", updatedAt: "2026-07-03", genres: ["Mystery"], overview: "Mystery detective." },
    });
    const settings = { ...baseSettings(), tasteWeight: 0 };
    const withoutProfile = rankShows(shows, settings);
    const withProfile = rankShows(shows, settings, profile);
    assert.deepEqual(
      withProfile.map((show) => [show.tmdbId, show.rankScore]),
      withoutProfile.map((show) => [show.tmdbId, show.rankScore])
    );
  });

  it("penalizes disagreement between IMDb and TMDB", () => {
    const agree = consensusScore({
      imdbRating: 8.5,
      tmdbRating: 8.4,
      imdbVotes: 100000,
      tmdbVotes: 5000,
      reviews: [],
      trakt: { score: 10 },
    });
    const disagree = consensusScore({
      imdbRating: 8.8,
      tmdbRating: 6.0,
      imdbVotes: 100000,
      tmdbVotes: 5000,
      reviews: [{ rating: 3, content: "boring waste" }],
      trakt: { score: 1 },
    });
    assert.equal(disagree.discrepancy, true);
    assert.ok(disagree.score < agree.score);
  });

  it("keeps mediocre agreement near neutral instead of awarding near-perfect consensus", () => {
    const mediocre = consensusScore({
      imdbRating: 7.0,
      tmdbRating: 7.7,
      imdbVotes: 60000,
      tmdbVotes: 2000,
      reviews: [],
      trakt: { score: 0, lists: 0 },
    });
    const prestige = consensusScore({
      imdbRating: 8.6,
      tmdbRating: 8.4,
      imdbVotes: 400000,
      tmdbVotes: 8000,
      reviews: [{ rating: 9, content: "Brilliant" }],
      trakt: { score: 0, lists: 0 },
    });
    assert.equal(mediocre.discrepancy, false);
    assert.ok(mediocre.score <= 62, `mediocre agree must stay near neutral, got ${mediocre.score}`);
    assert.ok(prestige.score > mediocre.score, "high-quality agreement can still nudge above neutral");
    assert.ok(prestige.score <= 70, `agree bonus must stay modest, got ${prestige.score}`);
  });

  it("treats IMDb+TMDB agreement as enough consensus for new prestige seasons", () => {
    // The Testaments-shaped: strong early ratings, no RT, quiet Trakt.
    const early = consensusScore({
      imdbRating: 8.3,
      tmdbRating: 8.3,
      imdbVotes: 12000,
      tmdbVotes: 180,
      reviews: [],
      trakt: { score: 0, lists: 0 },
      rtScore: null,
    });
    assert.equal(early.sparse, false);
    assert.equal(early.discrepancy, false);
    assert.ok(early.score >= 58, `agreeing audience sources should leave neutral+, got ${early.score}`);
    assert.match(early.reason, /Sources agree/i);

    const ranked = rankShows(
      [
        {
          tmdbId: 910501,
          name: "The Testaments",
          overview: "A dystopian sequel based on the novel.",
          genres: ["Drama"],
          providers: ["Hulu"],
          firstAirDate: "2026-04-08",
          lastAirDate: "2026-05-27",
          releaseState: "current_season_complete",
          totalSeasons: 1,
          totalEpisodes: 10,
          imdbRating: 8.3,
          imdbVotes: 12000,
          tmdbRating: 8.3,
          tmdbVotes: 180,
          reviews: [],
          trakt: { score: 0, lists: 0, watchers: 0, plays: 0, excerpts: [], links: [] },
        },
      ],
      baseSettings()
    );
    const show = ranked[0];
    assert.ok(show);
    assert.ok(show.confidence >= 0.55, `confidence was ${show.confidence}`);
    assert.ok(
      !show.reasons.some((r) => /Low evidence/.test(r)),
      `should not dampen for quiet Trakt when audiences agree: ${show.reasons.join(" | ")}`
    );
  });

  it("uses Rotten Tomatoes agreement and penalizes disagreement", () => {
    const base = {
      imdbRating: 8.4,
      tmdbRating: 8.2,
      imdbVotes: 100000,
      tmdbVotes: 5000,
      reviews: [],
      trakt: { score: 0, lists: 0 },
    };
    const agree = consensusScore({ ...base, rtScore: 83 });
    const disagree = consensusScore({ ...base, rtScore: 28 });
    assert.equal(agree.discrepancy, false);
    assert.equal(disagree.discrepancy, true);
    assert.ok(agree.score > disagree.score);
    assert.match(disagree.reason, /Rotten Tomatoes/);
  });

  it("keeps consensus unchanged when Rotten Tomatoes is null", () => {
    const show = {
      imdbRating: 8.2,
      tmdbRating: 7.9,
      imdbVotes: 50000,
      tmdbVotes: 2000,
      reviews: [{ rating: 8, content: "Strong" }],
      trakt: { score: 12, lists: 2 },
    };
    assert.deepEqual(
      consensusScore({ ...show, rtScore: null }),
      consensusScore(show)
    );
  });

  it("does not let a few hostile TMDB reviews invent a consensus discrepancy", () => {
    const handmaidLike = {
      imdbRating: 8.3,
      tmdbRating: 8.162,
      imdbVotes: 301732,
      tmdbVotes: 3326,
      reviews: [
        { rating: 8, content: "gem" },
        { rating: 1, content: "political rant" },
        { rating: 2, content: "another rant" },
      ],
      trakt: { score: 0, lists: 0 },
    };
    const result = consensusScore(handmaidLike);
    assert.equal(result.discrepancy, false);
    assert.ok(result.score >= 58, `expected non-penalized consensus, got ${result.score}`);
    assert.ok(!/disagree/i.test(result.reason));

    // A larger hostile review sample can still matter once it has real weight.
    const manyHostile = {
      ...handmaidLike,
      reviews: Array.from({ length: 24 }, () => ({
        rating: 2,
        content: "hate watch",
      })),
    };
    const heavy = consensusScore(manyHostile);
    assert.ok(heavy.score < result.score);
  });

  it("boosts completed seasons over still-releasing", () => {
    const done = completionScore({ releaseState: "current_season_complete" });
    const releasing = completionScore({
      releaseState: "releasing",
      daysUntilFinale: 20,
      finaleDate: "2026-08-01",
    });
    assert.ok(done.score > releasing.score);
  });

  it("softens releasing completion near finale and mid-season progress", () => {
    const early = completionScore({
      releaseState: "releasing",
      daysUntilFinale: 120,
      episodesAired: 1,
      episodesTotal: 10,
    });
    const nearFinale = completionScore({
      releaseState: "releasing",
      daysUntilFinale: 14,
      finaleDate: "2026-08-01",
      episodesAired: 7,
      episodesTotal: 8,
    });
    const done = completionScore({ releaseState: "current_season_complete" });
    assert.ok(early.score >= 68, `base releasing should be upper-60s, got ${early.score}`);
    assert.ok(early.score > 48, "must be softer than the old flat 48 releasing score");
    assert.ok(nearFinale.score > early.score, "near-finale should score higher than early season");
    assert.ok(nearFinale.score >= 80, `near finale should be 80+, got ${nearFinale.score}`);
    assert.ok(done.score >= nearFinale.score, "fully complete season must still beat or match releasing");
    assert.ok(nearFinale.score <= 88, "releasing must stay capped at ordinary season-complete");
  });

  it("keeps high-rated mid-season prestige near binge-complete peers", () => {
    const siloLike = completionScore(
      {
        releaseState: "releasing",
        daysUntilFinale: 42,
        finaleDate: "2026-09-03",
        episodesAired: 4,
        episodesTotal: 10,
        imdbRating: 8.1,
        imdbVotes: 220000,
        genres: ["Sci-Fi & Fantasy", "Drama"],
        providers: ["Apple TV"],
      },
      baseSettings()
    );
    const seasonDone = completionScore({
      releaseState: "current_season_complete",
      imdbRating: 8.1,
      imdbVotes: 220000,
      totalSeasons: 2,
      totalEpisodes: 16,
      providers: ["Apple TV"],
    });
    assert.ok(siloLike.score >= 86, `actively airing prestige should be 86+, got ${siloLike.score}`);
    assert.ok(siloLike.score <= 88, "must stay at/below ordinary season-complete cap");
    assert.ok(
      seasonDone.score - siloLike.score <= 10,
      `gap to season-complete should be modest, got ${seasonDone.score - siloLike.score}`
    );
  });

  it("treats announced-but-not-started next seasons as complete, not mid-release", () => {
    const betweenSeasons = completionScore({
      releaseState: "releasing",
      episodesAired: 0,
      episodesTotal: 10,
      lastAirDate: "2025-06-01",
      nextEpisodeDate: "2026-09-18",
      finaleDate: "2026-11-20",
      daysUntilFinale: 122,
    });
    assert.equal(betweenSeasons.score, 88);
    assert.match(betweenSeasons.reason, /next season announced/i);
  });

  it("does not treat a future next-season premiere as airing-now for freshness/age", () => {
    const now = new Date("2026-07-21T12:00:00.000Z");
    const settings = {
      recentShowYears: 2,
      activeSeasonAgeGraceYears: 1,
      oldShowPenaltyRate: 0.15,
    };
    // AHS-shaped: last aired Apr 2024, S14 announced for Sep 2026, 0 eps aired
    const ahsLike = {
      name: "American Horror Story",
      firstAirDate: "2011-10-05",
      lastAirDate: "2024-04-24",
      nextEpisodeDate: "2026-09-24",
      episodesAired: 0,
      episodesTotal: 10,
      totalSeasons: 13,
      releaseState: "current_season_complete",
    };
    const idle = idleYearsOf(ahsLike, now);
    const freshness = freshnessScore(ahsLike, settings, now);
    const age = agePenalty(ahsLike, settings, now);
    assert.ok(idle > 2, `idle should be ~2.2y from last air, got ${idle}`);
    assert.ok(freshness.score < 100, `must not get airing-now freshness, got ${freshness.score}`);
    assert.match(freshness.reason, /since last airing/i);
    assert.ok(age.factor < 1, `age penalty should apply, got ×${age.factor}`);
    assert.match(age.reason, /premiered/i);
  });

  it("boosts shows premiered within the recent-show window", () => {
    const now = new Date("2026-07-17T12:00:00.000Z");
    const recent = freshnessScore(
      { firstAirDate: "2025-02-01" },
      { recentShowYears: 2 },
      now
    );
    const old = freshnessScore(
      { firstAirDate: "2015-02-01" },
      { recentShowYears: 2 },
      now
    );
    assert.equal(recent.score, 100);
    assert.ok(recent.score > old.score);
    assert.match(recent.reason, /New show boost/);
  });

  it("scores returning-season freshness from recent activity, not premiere", () => {
    const now = new Date("2026-07-17T12:00:00.000Z");
    const settings = { recentShowYears: 2 };
    // HotD-shaped: 2022 premiere, currently airing 2026 season
    const returning = freshnessScore(
      {
        firstAirDate: "2022-08-21",
        nextEpisodeDate: "2026-07-19",
        finaleDate: "2026-08-09",
        releaseState: "releasing",
      },
      settings,
      now
    );
    const premiereOnly = freshnessScore(
      { firstAirDate: "2022-08-21" },
      settings,
      now
    );
    assert.equal(returning.score, 100);
    assert.match(returning.reason, /Active season/);
    assert.ok(
      returning.score > premiereOnly.score,
      "activity date must beat premiere-only age for returning shows"
    );
  });

  it("uses TMDB last-air activity when season details are incomplete", () => {
    const now = new Date("2026-07-17T12:00:00.000Z");
    const show = {
      firstAirDate: "2020-04-30",
      lastAirDate: "2025-08-25",
      releaseState: "unknown",
    };
    const freshness = freshnessScore(show, { recentShowYears: 2 }, now);
    assert.equal(freshness.score, 100);
    assert.match(freshness.reason, /Active season/);
    assert.ok(idleYearsOf(show, now) < 1);
  });

  it("keeps low freshness for older ended shows using last-air date", () => {
    const now = new Date("2026-07-17T12:00:00.000Z");
    const oldEnded = freshnessScore(
      {
        firstAirDate: "2005-09-13",
        finaleDate: "2020-11-19",
        releaseState: "series_ended",
      },
      { recentShowYears: 2 },
      now
    );
    assert.equal(oldEnded.score, 28);
    assert.match(oldEnded.reason, /years since last airing/);
  });

  it("keeps compact prestige finales fresher than ordinary ended shows", () => {
    const now = new Date("2026-07-17T12:00:00.000Z");
    const settings = baseSettings();
    const shogunLike = {
      name: "Shōgun",
      overview: "Samurai civil war in feudal Japan.",
      firstAirDate: "2024-02-27",
      lastAirDate: "2024-04-23",
      finaleDate: "2024-04-23",
      releaseState: "current_season_complete",
      totalSeasons: 1,
      totalEpisodes: 10,
      imdbRating: 8.6,
      imdbVotes: 200000,
      providers: ["Hulu"],
      genres: ["Drama", "War & Politics"],
    };
    const ordinary = freshnessScore(
      {
        firstAirDate: "2024-02-27",
        lastAirDate: "2024-04-23",
        releaseState: "current_season_complete",
        providers: ["Hulu"],
        imdbRating: 7.2,
        imdbVotes: 5000,
        totalSeasons: 1,
        totalEpisodes: 10,
      },
      settings,
      now
    );
    const prestige = freshnessScore(shogunLike, settings, now);
    assert.equal(ordinary.score, 76);
    assert.equal(prestige.score, 100);
    assert.match(prestige.reason, /compact prestige/i);

    const fireflyLike = freshnessScore(
      {
        ...shogunLike,
        name: "Firefly",
        firstAirDate: "2002-09-20",
        lastAirDate: "2002-12-20",
        finaleDate: "2002-12-20",
        imdbRating: 9.0,
        imdbVotes: 300000,
      },
      settings,
      now
    );
    assert.ok(fireflyLike.score < 50, "20-year-old classics must not get prestige freshness");
  });

  it("treats compact prestige finished seasons as binge-complete", () => {
    const settings = baseSettings();
    const shogunLike = {
      name: "Shōgun",
      overview: "Samurai civil war in feudal Japan.",
      firstAirDate: "2024-02-27",
      lastAirDate: "2024-04-23",
      releaseState: "current_season_complete",
      totalSeasons: 1,
      totalEpisodes: 10,
      imdbRating: 8.6,
      imdbVotes: 200000,
      providers: ["Hulu"],
      genres: ["Drama", "War & Politics"],
    };
    const ordinary = completionScore(
      {
        releaseState: "current_season_complete",
        imdbRating: 7.2,
        imdbVotes: 5000,
        totalSeasons: 1,
        totalEpisodes: 10,
        providers: ["Hulu"],
      },
      settings
    );
    const prestige = completionScore(shogunLike, settings);
    assert.equal(ordinary.score, 88);
    assert.equal(prestige.score, 95);
    assert.match(prestige.reason, /compact prestige/i);
  });

  it("treats short returning 7.5+ seasons as binge-complete", () => {
    const settings = baseSettings();
    const friends = completionScore(
      {
        name: "Your Friends & Neighbors",
        overview: "A financial titan starts robbing his wealthy neighbors.",
        releaseState: "current_season_complete",
        totalSeasons: 2,
        totalEpisodes: 19,
        imdbRating: 7.7,
        imdbVotes: 63000,
        providers: ["Apple TV"],
        genres: ["Drama", "Comedy"],
        lastAirDate: "2026-06-04",
        finaleDate: "2026-06-04",
      },
      settings
    );
    assert.equal(friends.score, 95);
    assert.match(friends.reason, /Short returning/i);
  });

  it("gives exceptional long-runners binge-complete credit between seasons", () => {
    const settings = baseSettings();
    const chosenLike = {
      name: "The Chosen",
      overview: "A drama about the life of Jesus and his disciples.",
      releaseState: "current_season_complete",
      totalSeasons: 6,
      totalEpisodes: 47,
      imdbRating: 9.1,
      imdbVotes: 70000,
      tmdbRating: 8.8,
      tmdbVotes: 900,
      providers: ["Amazon Prime Video"],
      genres: ["Drama", "Family"],
      lastAirDate: "2025-06-29",
      nextEpisodeDate: "2026-11-15",
      episodesAired: 0,
      episodesTotal: 7,
    };
    const mid = completionScore(
      {
        ...chosenLike,
        name: "Mid Pack Drama",
        imdbRating: 7.8,
        imdbVotes: 40000,
      },
      settings
    );
    const elite = completionScore(chosenLike, settings);
    assert.equal(mid.score, 88);
    assert.equal(elite.score, 95);
    assert.match(elite.reason, /exceptional audience/i);
  });

  it("separates elite IMDb ratings from merely-good 8.0 peers", () => {
    const good = qualityScore({
      imdbRating: 8.0,
      imdbVotes: 70000,
      tmdbRating: 8.0,
      tmdbVotes: 900,
    });
    const elite = qualityScore({
      imdbRating: 9.1,
      imdbVotes: 70000,
      tmdbRating: 8.8,
      tmdbVotes: 900,
    });
    assert.ok(elite.score - good.score >= 14, `elite gap was ${elite.score - good.score}`);
    assert.ok(elite.score >= 95, `9.1 should land near ceiling, got ${elite.score}`);
  });

  it("excludes shows the user marked not_for_us", () => {
    const settings = baseSettings();
    const weak = {
      tmdbId: 200709,
      name: "Weak Hero",
      overview: "A student confronts bullies and violent foes at school.",
      genres: ["Action & Adventure", "Drama"],
      providers: ["Netflix"],
      firstAirDate: "2022-11-18",
      lastAirDate: "2025-01-01",
      releaseState: "series_ended",
      totalSeasons: 2,
      totalEpisodes: 16,
      imdbRating: 8.4,
      imdbVotes: 28000,
      tmdbRating: 8.7,
      tmdbVotes: 400,
      trakt: { score: 0, lists: 0, watchers: 0, plays: 0, excerpts: [], links: [] },
      watchStatus: "not_for_us",
    };
    const peer = {
      ...weak,
      tmdbId: 910901,
      name: "Other Action Drama",
      watchStatus: "none",
    };
    const ranked = rankShows([weak, peer], settings);
    assert.ok(!ranked.some((s) => s.name === "Weak Hero"));
    assert.ok(ranked.some((s) => s.name === "Other Action Drama"));
  });

  it("hides shows below the min IMDb rating pref", () => {
    const low = {
      tmdbId: 910701,
      name: "Low Rated Flop",
      overview: "A dull drama about nothing in particular.",
      genres: ["Drama"],
      providers: ["Netflix"],
      firstAirDate: "2026-01-01",
      lastAirDate: "2026-03-01",
      releaseState: "current_season_complete",
      totalSeasons: 1,
      totalEpisodes: 8,
      imdbRating: 5.4,
      imdbVotes: 12000,
      tmdbRating: 5.2,
      tmdbVotes: 300,
      trakt: { score: 0, lists: 0, watchers: 0, plays: 0, excerpts: [], links: [] },
    };
    const ok = {
      ...low,
      tmdbId: 910702,
      name: "Decent Enough",
      imdbRating: 6.2,
      tmdbRating: 6.4,
    };
    const unrated = {
      ...low,
      tmdbId: 910703,
      name: "No Imdb Yet",
      imdbRating: null,
      imdbVotes: 0,
    };
    const hidden = rankShows([low, ok, unrated], {
      ...baseSettings(),
      minImdbRating: 6.0,
    });
    assert.ok(!hidden.some((s) => s.name === "Low Rated Flop"));
    assert.ok(hidden.some((s) => s.name === "Decent Enough"));
    assert.ok(hidden.some((s) => s.name === "No Imdb Yet"), "missing IMDb must stay");

    const allowed = rankShows([low, ok], { ...baseSettings(), minImdbRating: 0 });
    assert.ok(allowed.some((s) => s.name === "Low Rated Flop"));
  });

  it("lifts explicit Want-list sci-fi above buried mid-7 IMDb peers", () => {
    const settings = {
      ...baseSettings(),
      genreBoosts: {
        ...baseSettings().genreBoosts,
        "Sci-Fi & Fantasy": 30,
        Drama: 8,
      },
    };
    const starCityLike = {
      tmdbId: 278901,
      name: "Star City",
      overview: "Astronauts race to claim the Moon amid Cold War politics.",
      genres: ["Drama", "Sci-Fi & Fantasy", "War & Politics"],
      providers: ["Apple TV"],
      firstAirDate: "2026-05-28",
      lastAirDate: "2026-07-09",
      releaseState: "current_season_complete",
      totalSeasons: 1,
      totalEpisodes: 8,
      imdbRating: 7.5,
      imdbVotes: 5000,
      tmdbRating: 7.6,
      tmdbVotes: 60,
      trakt: { score: 0, lists: 0, watchers: 0, plays: 0, excerpts: [], links: [] },
      watchStatus: "want",
    };
    const unmarked = { ...starCityLike, tmdbId: 278902, name: "Orbit Cold", watchStatus: "none" };
    const ranked = rankShows([starCityLike, unmarked], settings);
    const want = ranked.find((s) => s.name === "Star City");
    const other = ranked.find((s) => s.name === "Orbit Cold");
    assert.ok(want, "want-listed show must remain ranked");
    assert.ok(other);
    assert.ok(
      want.rankScore > other.rankScore + 2,
      `want ${want.rankScore} should clearly beat unmarked ${other.rankScore}`
    );
    assert.ok(
      want.rankScore >= 60,
      `want-listed Star City-like should clear ~60, got ${want.rankScore}`
    );
    assert.ok(
      (want.reasons || []).some((r) => /want list/i.test(r || "")),
      "reasons should mention Want list"
    );
  });

  it("lifts Want-listed mid-6 IMDb shows that quality taper used to bury", () => {
    const robinLike = {
      tmdbId: 278880,
      name: "Robin Hood",
      overview: "A bold outlaw falls in love while fighting injustice in the forest.",
      genres: ["Drama", "Action & Adventure"],
      providers: ["MGM Plus"],
      firstAirDate: "2025-11-02",
      lastAirDate: "2025-12-28",
      releaseState: "current_season_complete",
      totalSeasons: 1,
      totalEpisodes: 10,
      imdbRating: 6.8,
      imdbVotes: 7300,
      tmdbRating: 7.5,
      tmdbVotes: 148,
      trakt: { score: 0, lists: 0, watchers: 0, plays: 0, excerpts: [], links: [] },
      watchStatus: "want",
    };
    const unmarked = {
      ...robinLike,
      tmdbId: 278881,
      name: "Forest Outlaw",
      watchStatus: "none",
    };
    const ranked = rankShows([robinLike, unmarked], {
      ...baseSettings(),
      minImdbRating: 6.0,
    });
    const want = ranked.find((s) => s.name === "Robin Hood");
    const other = ranked.find((s) => s.name === "Forest Outlaw");
    assert.ok(want && other);
    assert.ok(
      want.rankScore >= 60,
      `Want Robin Hood-like should clear ~60, got ${want.rankScore}`
    );
    assert.ok(
      want.rankScore > other.rankScore + 5,
      `want ${want.rankScore} should beat unmarked ${other.rankScore}`
    );
    assert.ok(
      (want.reasons || []).some((r) => /want list/i.test(r || "")),
      "reasons should mention Want list"
    );
  });

  it("soft queue lift preserves relative order between loved shows (no alphabetical plateau)", () => {
    const settings = {
      ...baseSettings(),
      tasteWeight: 0,
      genreBoosts: {
        ...baseSettings().genreBoosts,
        "Sci-Fi & Fantasy": 30,
        Drama: 8,
        "Action & Adventure": 8,
        Gangster: 10,
      },
    };
    const daredevilLike = {
      tmdbId: 1,
      name: "Daredevil: Born Again",
      overview: "A blind lawyer fights for justice in New York.",
      genres: ["Drama", "Action & Adventure", "Crime"],
      providers: ["Disney Plus"],
      firstAirDate: "2025-03-04",
      lastAirDate: "2026-05-05",
      releaseState: "current_season_complete",
      totalSeasons: 2,
      totalEpisodes: 17,
      episodesAired: 8,
      episodesTotal: 8,
      imdbRating: 8.1,
      imdbVotes: 111846,
      tmdbRating: 8.2,
      tmdbVotes: 1018,
      trakt: { score: 0, lists: 0, watchers: 0, plays: 0, excerpts: [], links: [] },
      watchStatus: "none",
      reaction: "love",
      inferredThemes: [
        { key: "crime", label: "Crime", confidence: 0.82 },
        { key: "gangster", label: "Gangster", confidence: 0.55 },
      ],
    };
    const hotdLike = {
      tmdbId: 2,
      name: "House of the Dragon",
      overview: "The Targaryen dynasty and the Iron Throne.",
      genres: ["Sci-Fi & Fantasy", "Drama", "Action & Adventure"],
      providers: ["HBO Max"],
      firstAirDate: "2022-08-21",
      lastAirDate: "2026-07-19",
      releaseState: "releasing",
      totalSeasons: 3,
      totalEpisodes: 26,
      episodesAired: 5,
      episodesTotal: 8,
      daysUntilFinale: 17,
      finaleDate: "2026-08-09",
      nextEpisodeDate: "2026-07-26",
      imdbRating: 8.3,
      imdbVotes: 548991,
      tmdbRating: 8.372,
      tmdbVotes: 6690,
      trakt: { score: 0, lists: 0, watchers: 0, plays: 0, excerpts: [], links: [] },
      watchStatus: "want",
      reaction: "love",
      inferredThemes: [{ key: "fantasy", label: "Fantasy", confidence: 1 }],
    };
    const ranked = rankShows([daredevilLike, hotdLike], settings);
    const dd = ranked.find((s) => s.name === "Daredevil: Born Again");
    const hotd = ranked.find((s) => s.name === "House of the Dragon");
    assert.ok(dd && hotd);
    assert.ok(
      hotd.rankScore > dd.rankScore,
      `HotD ${hotd.rankScore} should beat Daredevil ${dd.rankScore} (not alphabetical flat floor)`
    );
    assert.ok(
      hotd.rank < dd.rank,
      `HotD rank ${hotd.rank} should be above Daredevil ${dd.rank}`
    );
    assert.notEqual(
      hotd.rankScore,
      dd.rankScore,
      "loved shows must not share an identical hard floor score"
    );
  });

  it("floors preference for exceptional long-runners that fail compact caps", () => {
    const settings = {
      ...baseSettings(),
      genreBoosts: {
        ...baseSettings().genreBoosts,
        Drama: 8,
        Family: 2,
        "Action & Adventure": 8,
        "Sci-Fi & Fantasy": 30,
      },
    };
    const chosenLike = {
      tmdbId: 910801,
      name: "The Chosen",
      overview: "A drama about the life of Jesus and his disciples.",
      genres: ["Action & Adventure", "Family", "Drama"],
      providers: ["Amazon Prime Video"],
      firstAirDate: "2019-04-21",
      lastAirDate: "2025-06-29",
      nextEpisodeDate: "2026-11-15",
      releaseState: "current_season_complete",
      totalSeasons: 6,
      totalEpisodes: 47,
      imdbRating: 9.1,
      imdbVotes: 70000,
      tmdbRating: 8.8,
      tmdbVotes: 900,
      trakt: { score: 0, lists: 0, watchers: 0, plays: 0, excerpts: [], links: [] },
    };
    const ranked = rankShows([chosenLike], settings);
    const row = ranked.find((s) => s.name === "The Chosen");
    assert.ok(row);
    assert.ok(
      row.scoreBreakdown.preference >= 58,
      `exceptional floor should lift pref, got ${row.scoreBreakdown.preference}`
    );
    assert.ok(
      row.reasons.some((r) => /Exceptional audience preference floor/i.test(r))
    );
  });

  it("floors preference for compact prestige dramas without Sci-Fi boosts", () => {
    const settings = {
      ...baseSettings(),
      genreBoosts: {
        ...baseSettings().genreBoosts,
        Drama: 8,
        "Historical / Period": 7,
        Romance: 6,
        "Sci-Fi & Fantasy": 30,
      },
    };
    const lessonsLike = {
      tmdbId: 910601,
      name: "Lessons in Chemistry",
      overview:
        "In the 1950s, a chemist's dream of being a scientist is challenged by society. She accepts a job on a TV cooking show.",
      genres: ["Drama"],
      keywords: ["period drama", "chemistry", "based on novel or book", "romance"],
      providers: ["Apple TV"],
      firstAirDate: "2023-10-12",
      lastAirDate: "2023-11-21",
      releaseState: "series_ended",
      totalSeasons: 1,
      totalEpisodes: 8,
      imdbRating: 8.2,
      imdbVotes: 55000,
      tmdbRating: 8.2,
      tmdbVotes: 400,
      trakt: { score: 0, lists: 0, watchers: 0, plays: 0, excerpts: [], links: [] },
    };
    const sciFiPeer = {
      ...lessonsLike,
      tmdbId: 910602,
      name: "Space Prestige",
      genres: ["Sci-Fi & Fantasy", "Drama"],
      overview: "A galactic empire faces collapse across the stars.",
      keywords: ["space opera", "empire"],
      imdbRating: 8.2,
      imdbVotes: 55000,
    };
    const ranked = rankShows([lessonsLike, sciFiPeer], settings);
    const lessons = ranked.find((s) => s.name === "Lessons in Chemistry");
    const space = ranked.find((s) => s.name === "Space Prestige");
    assert.ok(lessons);
    assert.ok(space);
    assert.ok(
      lessons.scoreBreakdown.preference >= 58,
      `prestige floor should lift Drama-only pref, got ${lessons.scoreBreakdown.preference}`
    );
    assert.ok(
      lessons.reasons.some((r) => /Prestige limited-series preference floor/i.test(r))
    );
    // Sci-Fi peer can still win on preference, but Lessons must not be crushed into the 40s.
    assert.ok(lessons.rankScore + 3 >= space.rankScore * 0.9 || lessons.rank <= space.rank + 1);
  });

  it("boosts preference for loved franchise spinoffs missing parent genres", () => {
    const settings = {
      ...baseSettings(),
      genreBoosts: {
        ...baseSettings().genreBoosts,
        Drama: 8,
        "Historical / Period": 7,
        Romance: 0,
        "Sci-Fi & Fantasy": 30,
      },
    };
    const outlander = {
      tmdbId: 56570,
      name: "Outlander",
      genres: ["Drama", "Sci-Fi & Fantasy"],
      overview: "A married combat nurse is mysteriously swept back in time to Scotland.",
      keywords: ["time travel", "scotland", "romance"],
      providers: ["Starz"],
      firstAirDate: "2014-08-09",
      lastAirDate: "2025-05-01",
      releaseState: "current_season_complete",
      totalSeasons: 7,
      totalEpisodes: 80,
      imdbRating: 8.4,
      imdbVotes: 200000,
      tmdbRating: 8.2,
      tmdbVotes: 2000,
      trakt: { score: 0, lists: 0, watchers: 0, plays: 0, excerpts: [], links: [] },
    };
    const blood = {
      tmdbId: 910701,
      name: "Outlander: Blood of My Blood",
      overview:
        "From World War I to the Highlands, two fated couples must defy forces that tear them apart.",
      genres: ["Drama"],
      keywords: ["prequel", "romance", "scottish highlands", "world war i"],
      providers: ["Starz"],
      firstAirDate: "2025-08-08",
      lastAirDate: "2025-10-10",
      releaseState: "current_season_complete",
      totalSeasons: 1,
      totalEpisodes: 10,
      imdbRating: 8.1,
      imdbVotes: 7000,
      tmdbRating: 8.5,
      tmdbVotes: 100,
      trakt: { score: 0, lists: 0, watchers: 0, plays: 0, excerpts: [], links: [] },
    };
    const profile = buildTasteProfile({
      56570: {
        status: "watched",
        reaction: "love",
        updatedAt: "2026-07-01T12:00:00.000Z",
        reactionUpdatedAt: "2026-07-01T18:00:00.000Z",
        ...outlander,
      },
      2001: {
        status: "watched",
        updatedAt: "2026-07-02T12:00:00.000Z",
        tmdbId: 2001,
        name: "Filler Mystery",
        genres: ["Mystery"],
        overview: "A detective investigates a strange conspiracy in the city.",
      },
      2002: {
        status: "watched",
        updatedAt: "2026-07-03T12:00:00.000Z",
        tmdbId: 2002,
        name: "Filler Drama",
        genres: ["Drama"],
        overview: "A quiet character study about two siblings in a coastal town.",
      },
    });
    const ranked = rankShows([blood], settings, profile);
    const row = ranked.find((s) => /Blood of My Blood/i.test(s.name));
    assert.ok(row);
    assert.ok(row.scoreBreakdown.preference >= 60, `got pref ${row.scoreBreakdown.preference}`);
    assert.match(row.why.join(" | "), /Outlander/i);
  });

  it("lowers confidence for low-vote titles", () => {
    const low = qualityScore({ tmdbRating: 9, tmdbVotes: 5, imdbRating: null });
    const high = qualityScore({ tmdbRating: 8, tmdbVotes: 20000, imdbRating: 8.2, imdbVotes: 300000 });
    assert.ok(low.confidence < high.confidence);
  });

  it("penalizes shows that stopped airing years ago", () => {
    const now = new Date("2026-07-17T12:00:00.000Z");
    const settings = { recentShowYears: 2, oldShowPenaltyRate: 0.15 };
    // Supernatural-like: ended 2020
    const oldShow = agePenalty(
      { firstAirDate: "2005-09-13", finaleDate: "2020-11-19" },
      settings,
      now
    );
    // Outlander-like: premiered long ago but finale within the window
    const recentFinale = agePenalty(
      { firstAirDate: "2014-08-09", finaleDate: "2025-11-01" },
      settings,
      now
    );
    // Currently airing: future next episode
    const airing = agePenalty(
      { firstAirDate: "2019-01-01", finaleDate: "2026-09-01", nextEpisodeDate: "2026-07-20" },
      settings,
      now
    );
    assert.ok(oldShow.factor < 0.6, `old show factor ${oldShow.factor} should be < 0.6`);
    assert.match(oldShow.reason, /Old show penalty/);
    // A season within the past year removes franchise-age penalty entirely.
    assert.equal(recentFinale.factor, 1);
    assert.equal(airing.factor, 1);
    // Even a 20-year-old franchise is current if it aired within the last year.
    const oldFranchise = agePenalty(
      { firstAirDate: "2005-03-27", finaleDate: "2026-05-07" },
      settings,
      now
    );
    assert.equal(oldFranchise.factor, 1);

    // Franchise-age nudge resumes once the latest season is over a year old.
    const dormantFranchise = agePenalty(
      { firstAirDate: "2005-03-27", finaleDate: "2025-05-01" },
      settings,
      now
    );
    assert.ok(
      dormantFranchise.factor <= 0.85,
      `dormant franchise factor ${dormantFranchise.factor} should be <= 0.85`
    );
    assert.match(dormantFranchise.reason, /premiered \d+ years ago/);
  });

  it("hides beloved-but-long-ended shows entirely by default", () => {
    const supernaturalLike = {
      tmdbId: 900002,
      name: "Ancient Hunters",
      overview: "Two brothers hunt supernatural creatures across America.",
      firstAirDate: "2005-09-13",
      finaleDate: "2020-11-19",
      genres: ["Sci-Fi & Fantasy", "Mystery", "Drama"],
      tmdbRating: 8.3,
      tmdbVotes: 9000,
      imdbRating: 8.4,
      imdbVotes: 500000,
      providers: ["Netflix"],
      reviews: [{ author: "x", content: "Amazing classic, must-watch.", rating: 9 }],
      releaseState: "series_ended",
      episodesTotal: 327,
      status: "Ended",
      trakt: { score: 90, lists: 6, watchers: 3000, plays: 700, excerpts: [], links: [] },
    };
    const shows = [...mockRefreshPayload().shows, supernaturalLike];

    // Default: ended ~6 years ago > hideIdleYears, and 327 episodes is not a
    // compact prestige binge → not in the list at all
    const ranked = rankShows(shows, baseSettings());
    assert.ok(
      !ranked.some((s) => s.name === "Ancient Hunters"),
      "long-dead show must be hidden by default"
    );

    // Compact prestige binges that finished recently (past hideIdleYears but
    // within prestigeIdleMaxIdleYears) stay visible — without resurrecting
    // decade-old franchise catalogs or Firefly/Breaking Bad classics.
    const twoAndAHalfYearsAgo = new Date(Date.now() - 2.5 * 365.25 * 86400000)
      .toISOString()
      .slice(0, 10);
    const darkLike = {
      ...supernaturalLike,
      tmdbId: 900003,
      name: "Compact Prestige",
      overview: "A missing child sets four families on a collision course across time.",
      firstAirDate: "2022-12-01",
      finaleDate: twoAndAHalfYearsAgo,
      lastAirDate: twoAndAHalfYearsAgo,
      totalSeasons: 3,
      totalEpisodes: 26,
      episodesTotal: 26,
      genres: ["Crime", "Drama", "Sci-Fi & Fantasy", "Mystery"],
    };
    const fireflyLike = {
      ...supernaturalLike,
      tmdbId: 900004,
      name: "Ancient Firefly",
      overview: "A ragtag crew scrapes by on the fringes of space.",
      firstAirDate: "2002-09-20",
      finaleDate: "2002-12-20",
      lastAirDate: "2002-12-20",
      totalSeasons: 1,
      totalEpisodes: 14,
      episodesTotal: 14,
      imdbRating: 9.0,
      imdbVotes: 300000,
      genres: ["Sci-Fi & Fantasy", "Drama"],
    };
    const breakingBadLike = {
      ...supernaturalLike,
      tmdbId: 900005,
      name: "Crystal Empire",
      overview: "A chemistry teacher builds a drug empire.",
      firstAirDate: "2008-01-20",
      finaleDate: "2013-09-29",
      lastAirDate: "2013-09-29",
      totalSeasons: 5,
      totalEpisodes: 62,
      episodesTotal: 62,
      imdbRating: 9.5,
      imdbVotes: 2000000,
      genres: ["Drama", "Crime"],
    };
    const withCompact = rankShows(
      [...shows, darkLike, fireflyLike, breakingBadLike],
      baseSettings()
    );
    assert.ok(
      withCompact.some((s) => s.name === "Compact Prestige"),
      "recent compact prestige binge must bypass idle hide"
    );
    assert.ok(
      !withCompact.some((s) => s.name === "Ancient Hunters"),
      "long franchise catalog must remain hidden"
    );
    assert.ok(
      !withCompact.some((s) => s.name === "Ancient Firefly"),
      "20-year-old compact classics must not bypass idle hide"
    );
    assert.ok(
      !withCompact.some((s) => s.name === "Crystal Empire"),
      "decade-old prestige dramas must not bypass idle hide"
    );

    // With the hard filter disabled it reappears, but heavily penalized
    const rankedNoHide = rankShows(shows, { ...baseSettings(), hideIdleYears: 0 });
    const oldOne = rankedNoHide.find((s) => s.name === "Ancient Hunters");
    const severance = rankedNoHide.find((s) => s.name === "Severance");
    assert.ok(oldOne && severance);
    assert.ok(oldOne.rankScore < severance.rankScore);
    assert.ok(oldOne.reasons.some((r) => /Old show penalty/.test(r)));
  });

  it("keeps returning shows with an announced next season despite idle years", () => {
    const nextDate = new Date(Date.now() + 40 * 86400000).toISOString().slice(0, 10);
    const tedLike = {
      tmdbId: 97546,
      name: "Coach Sitcom",
      overview: "An American football coach takes a job in England.",
      firstAirDate: "2020-08-14",
      lastAirDate: "2023-05-31",
      finaleDate: "2023-05-31",
      nextEpisodeDate: nextDate,
      nextSeasonNumber: 4,
      lastAiredSeasonNumber: 3,
      seasonNumber: 4,
      episodesAired: 0,
      episodesTotal: 10,
      totalSeasons: 4,
      totalEpisodes: 44,
      genres: ["Comedy", "Drama"],
      tmdbRating: 8.1,
      tmdbVotes: 9000,
      imdbRating: 8.8,
      imdbVotes: 350000,
      providers: ["Apple TV"],
      reviews: [{ author: "x", content: "Heartwarming and funny.", rating: 9 }],
      releaseState: "current_season_complete",
      status: "Returning Series",
      trakt: { score: 40, lists: 4, watchers: 800, plays: 200, excerpts: [], links: [] },
    };

    assert.equal(hasUpcomingSeasonAnnounced(tedLike), true);

    const ranked = rankShows([...mockRefreshPayload().shows, tedLike], baseSettings());
    assert.ok(
      ranked.some((s) => s.name === "Coach Sitcom"),
      "announced next season must bypass hideIdleYears"
    );
  });

  it("softens the quality curve when Trakt buzz is top-tier", () => {
    const luckyLike = {
      imdbRating: 6.5,
      imdbVotes: 25000,
      tmdbRating: 7.0,
      tmdbVotes: 800,
      trakt: { score: 42000, lists: 3, watchers: 2000, plays: 500 },
    };
    const baseline = qualityFloorPenalty(luckyLike, baseSettings(), 0);
    const softened = qualityFloorPenalty(luckyLike, baseSettings(), 320000);
    assert.ok(baseline.factor < 0.85, `6.5 baseline should be curved, got ${baseline.factor}`);
    assert.ok(
      softened.factor > baseline.factor + 0.05,
      `Trakt relief should raise factor (${baseline.factor} → ${softened.factor})`
    );
    assert.match(softened.reason, /Trakt buzz softens/);

    const rawF = freshnessScore(
      {
        ...luckyLike,
        firstAirDate: new Date().toISOString().slice(0, 10),
        releaseState: "series_ended",
      },
      baseSettings()
    );
    const rawC = completionScore({
      ...luckyLike,
      releaseState: "series_ended",
      episodesTotal: 8,
    });
    const gatedHard = gateBoostsForLowQuality(rawF, rawC, luckyLike, baseSettings(), 0);
    const gatedSoft = gateBoostsForLowQuality(
      rawF,
      rawC,
      luckyLike,
      baseSettings(),
      320000
    );
    assert.ok(
      gatedSoft.freshness.score > gatedHard.freshness.score,
      "Trakt should leave more freshness intact"
    );
  });

  it("keeps sparse-evidence shows out of the top spot", () => {
    // Mirrors "The East Palace": perfect genre fit, brand new, fully released,
    // but only 2 TMDB votes and zero IMDb/Trakt evidence.
    const sparse = {
      tmdbId: 900001,
      name: "Sparse Palace",
      overview: "Fantasy mystery in a royal court.",
      firstAirDate: new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10),
      genres: ["Mystery", "Sci-Fi & Fantasy", "Action & Adventure"],
      tmdbRating: 8.5,
      tmdbVotes: 2,
      imdbRating: null,
      imdbVotes: 0,
      providers: [],
      reviews: [],
      releaseState: "series_ended",
      episodesTotal: 8,
      trakt: { score: 0, lists: 0, watchers: 0, plays: 0, excerpts: [], links: [] },
    };
    const shows = [...mockRefreshPayload().shows, sparse];
    const ranked = rankShows(shows, baseSettings());
    const sparseRanked = ranked.find((s) => s.name === "Sparse Palace");
    const severance = ranked.find((s) => s.name === "Severance");
    assert.ok(sparseRanked, "sparse show still visible");
    assert.ok(severance);
    assert.ok(
      sparseRanked.rankScore < severance.rankScore,
      `sparse (${sparseRanked.rankScore}) should score below Severance (${severance.rankScore})`
    );
    assert.notEqual(sparseRanked.rank, 1, "sparse show must not be #1");
    assert.ok(sparseRanked.scoreBreakdown.quality < 65, "2-vote rating shrunk toward neutral");
    assert.ok(sparseRanked.scoreBreakdown.consensus < 60, "no consensus credit without 2+ sources");
    assert.ok(
      sparseRanked.reasons.some((r) => /Low evidence/.test(r)),
      "explains the low-evidence damping"
    );
  });

  it("hides procedurals entirely by default", () => {
    const ranked = rankShows(mockRefreshPayload().shows, baseSettings());
    assert.ok(ranked.find((s) => s.name === "Severance"), "Severance present");
    assert.ok(
      !ranked.some((s) => s.name === "Grey's Anatomy"),
      "procedural must be hidden by default"
    );
  });

  it("keeps upcoming shows despite no ratings and no air dates", () => {
    const upcoming = {
      tmdbId: 900010,
      name: "Star City",
      overview: "An announced sci-fi drama that has not premiered.",
      firstAirDate: new Date(Date.now() + 120 * 86400000).toISOString().slice(0, 10),
      genres: ["Sci-Fi & Fantasy"],
      tmdbRating: 0,
      tmdbVotes: 0,
      providers: [],
      reviews: [],
      releaseState: "upcoming",
      trakt: { score: 0, lists: 0, watchers: 0, plays: 0, excerpts: [], links: [] },
    };
    const ranked = rankShows([...mockRefreshPayload().shows, upcoming], baseSettings());
    assert.ok(
      ranked.some((s) => s.name === "Star City"),
      "upcoming show must survive the confidence/idle filters"
    );
  });

  it("favorites bypass procedural and idle-age exclusions", () => {
    const favProcedural = {
      tmdbId: 900011,
      name: "NCIS: Tony & Ziva",
      overview: "A crime procedural spinoff the user explicitly wants.",
      firstAirDate: "2010-01-01",
      finaleDate: "2018-01-01",
      genres: ["Crime", "Drama"],
      episodesTotal: 200,
      tmdbRating: 7.5,
      tmdbVotes: 500,
      providers: ["Paramount Plus"],
      reviews: [],
      releaseState: "series_ended",
      favorite: true,
      trakt: { score: 0, lists: 0, watchers: 0, plays: 0, excerpts: [], links: [] },
    };
    const ranked = rankShows([...mockRefreshPayload().shows, favProcedural], baseSettings());
    const found = ranked.find((s) => s.name === "NCIS: Tony & Ziva");
    assert.ok(found, "favorite procedural + long-idle show must still appear");
    assert.equal(found.scoreBreakdown.agePenalty, 100, "favorite skips the age penalty");
  });

  it("ranks Apple TV sci-fi above medical procedural when not excluded", () => {
    const settings = { ...baseSettings(), excludeProcedurals: false };
    const ranked = rankShows(mockRefreshPayload().shows, settings);
    const sev = ranked.find((s) => s.name === "Severance");
    const greys = ranked.find((s) => s.name === "Grey's Anatomy");
    assert.ok(sev, "Severance present");
    assert.ok(greys, "Grey's present");
    assert.ok(sev.rankScore > greys.rankScore);
    assert.ok(sev.rank < greys.rank);
  });

  it("applies a strong multiplicative procedural penalty when not excluded", () => {
    const settings = { ...baseSettings(), excludeProcedurals: false };
    const ranked = rankShows(mockRefreshPayload().shows, settings);
    const greys = ranked.find((s) => s.name === "Grey's Anatomy");
    assert.ok(greys.isProcedural, "Grey's detected as procedural");
    assert.ok(
      greys.reasons.some((r) => /Procedural penalty \(score ×0\.65\)/.test(r)),
      "penalty reason present with multiplier"
    );

    // Same input without the penalty should score ~1/(1-0.35) higher
    const noPenalty = rankShows(mockRefreshPayload().shows, {
      ...settings,
      proceduralPenalty: 0,
    });
    const greysNoPen = noPenalty.find((s) => s.name === "Grey's Anatomy");
    assert.ok(
      greys.rankScore < greysNoPen.rankScore * 0.7,
      `${greys.rankScore} should be well below unpenalized ${greysNoPen.rankScore}`
    );
  });

  it("quality floor heavily penalizes high-vote low-IMDb shows", () => {
    const teacupLike = {
      imdbRating: 6.3,
      imdbVotes: 13102,
      tmdbRating: 7.0,
      tmdbVotes: 222,
    };
    const pen = qualityFloorPenalty(teacupLike, baseSettings());
    assert.ok(pen.factor < 0.85, `6.3 should get hard-band factor, got ${pen.factor}`);
    assert.ok(pen.factor >= 0.38, `hard-band should not vanish shows, got ${pen.factor}`);
    assert.match(pen.reason, /Quality curve/);
    assert.equal(pen.source, "IMDb");

    const soft = qualityFloorPenalty(
      { imdbRating: 6.9, imdbVotes: 20000, tmdbRating: 7.1, tmdbVotes: 500 },
      baseSettings()
    );
    assert.ok(soft.factor >= 0.72 && soft.factor < 0.9, `6.9 soft curve should be mid, got ${soft.factor}`);

    const seven = qualityFloorPenalty(
      { imdbRating: 7.0, imdbVotes: 60000, tmdbRating: 7.7, tmdbVotes: 2000 },
      baseSettings()
    );
    assert.ok(seven.factor > 0.85 && seven.factor < 1, `7.0 must not get a free pass, got ${seven.factor}`);

    const prestige = qualityFloorPenalty(
      { imdbRating: 8.5, imdbVotes: 200000, tmdbRating: 8.2, tmdbVotes: 5000 },
      baseSettings()
    );
    assert.equal(prestige.factor, 1);
    assert.equal(prestige.reason, null);
  });

  it("quality floor skips sparse-vote new shows", () => {
    const sparse = qualityFloorPenalty(
      { imdbRating: 6.2, imdbVotes: 80, tmdbRating: 6.4, tmdbVotes: 40 },
      baseSettings()
    );
    assert.equal(sparse.factor, 1, "too few votes — floor must not crush");
    assert.equal(sparse.reason, null);
  });

  it("quality floor uses TMDB when IMDb is missing but votes are enough", () => {
    const pen = qualityFloorPenalty(
      { imdbRating: null, imdbVotes: 0, tmdbRating: 6.4, tmdbVotes: 400 },
      baseSettings()
    );
    assert.ok(pen.factor < 0.85, `TMDB 6.4 should be penalized, got ${pen.factor}`);
    assert.equal(pen.source, "TMDB");
  });

  it("gates freshness and completion binge boosts below the quality floor", () => {
    const low = {
      imdbRating: 6.3,
      imdbVotes: 13102,
      tmdbRating: 7.0,
      tmdbVotes: 222,
      firstAirDate: new Date().toISOString().slice(0, 10),
      releaseState: "series_ended",
    };
    const rawF = freshnessScore(low, baseSettings());
    const rawC = completionScore(low);
    assert.ok(rawF.score >= 95, "fixture should be max freshness");
    assert.equal(rawC.score, 95);
    const gated = gateBoostsForLowQuality(rawF, rawC, low, baseSettings());
    assert.equal(gated.gated, true);
    assert.ok(gated.freshness.score <= 60, `6.3 should strongly mute freshness, got ${gated.freshness.score}`);
    assert.ok(gated.completion.score <= 65, `6.3 should strongly mute completion, got ${gated.completion.score}`);
    assert.match(gated.reason, /tapered|gated/i);

    const seven = {
      imdbRating: 7.0,
      imdbVotes: 60000,
      firstAirDate: new Date().toISOString().slice(0, 10),
      releaseState: "series_ended",
    };
    const partial = gateBoostsForLowQuality(
      freshnessScore(seven, baseSettings()),
      completionScore(seven),
      seven,
      baseSettings()
    );
    assert.equal(partial.gated, true);
    assert.ok(
      partial.freshness.score > 50 && partial.freshness.score < 100,
      `7.0 should be partially muted, got ${partial.freshness.score}`
    );

    const high = {
      imdbRating: 8.3,
      imdbVotes: 250000,
      firstAirDate: new Date().toISOString().slice(0, 10),
      releaseState: "series_ended",
    };
    const ok = gateBoostsForLowQuality(
      freshnessScore(high, baseSettings()),
      completionScore(high),
      high,
      baseSettings()
    );
    assert.equal(ok.gated, false);
    assert.ok(ok.freshness.score >= 95);
    assert.equal(ok.completion.score, 95);
  });

  it("low-IMDb max freshness/completion ranks below HotD-like mid-run prestige", () => {
    const lowFreshFinished = {
      tmdbId: 900020,
      name: "Low-IMDb Max Boost",
      overview: "Creature sci-fi thriller that ended fully.",
      firstAirDate: new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10),
      finaleDate: new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10),
      genres: ["Sci-Fi & Fantasy", "Mystery", "Drama"],
      tmdbRating: 7.0,
      tmdbVotes: 222,
      imdbRating: 6.3,
      imdbVotes: 13102,
      providers: ["Peacock"],
      reviews: [],
      releaseState: "series_ended",
      episodesTotal: 8,
      trakt: { score: 20, lists: 2, watchers: 400, plays: 50, excerpts: [], links: [] },
    };
    const hotdLike = {
      tmdbId: 900021,
      name: "HotD-like Prestige",
      overview: "Award-bait fantasy still releasing a mid season.",
      firstAirDate: "2022-08-21",
      nextEpisodeDate: "2026-07-19",
      finaleDate: "2026-08-09",
      genres: ["Sci-Fi & Fantasy", "Mystery", "Drama"],
      tmdbRating: 8.4,
      tmdbVotes: 5000,
      imdbRating: 8.3,
      imdbVotes: 250000,
      providers: ["HBO"],
      reviews: [{ rating: 9, content: "Brilliant" }],
      releaseState: "releasing",
      daysUntilFinale: 45,
      episodesAired: 4,
      episodesTotal: 8,
      trakt: { score: 40, lists: 3, watchers: 800, plays: 120, excerpts: [], links: [] },
    };
    const ranked = rankShows([lowFreshFinished, hotdLike], baseSettings());
    const low = ranked.find((s) => s.name === "Low-IMDb Max Boost");
    const high = ranked.find((s) => s.name === "HotD-like Prestige");
    assert.ok(low && high);
    assert.ok(
      low.rank > high.rank,
      `IMDb 6.3 max-boost (#${low.rank}, ${low.rankScore}) must rank below HotD-like (#${high.rank}, ${high.rankScore})`
    );
    assert.ok(low.scoreBreakdown.freshness <= 60, "freshness must be strongly muted");
    assert.ok(low.scoreBreakdown.completion <= 66, "completion binge must be strongly muted");
    assert.equal(low.scoreBreakdown.boostsGated, 1);
    assert.ok(high.scoreBreakdown.freshness >= 76);
    assert.ok(high.scoreBreakdown.boostsGated === 0);
  });

  it("IMDb 6.3 brand-new loses to IMDb 7.5 slightly older", () => {
    const brandNewLow = {
      tmdbId: 900030,
      name: "Brand New Low IMDb",
      overview: "Just-dropped sci-fi mystery, fully bingeable.",
      firstAirDate: new Date(Date.now() - 10 * 86400000).toISOString().slice(0, 10),
      finaleDate: new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 10),
      genres: ["Sci-Fi & Fantasy", "Mystery", "Drama"],
      tmdbRating: 6.8,
      tmdbVotes: 300,
      imdbRating: 6.3,
      imdbVotes: 5000,
      providers: ["Netflix"],
      reviews: [],
      releaseState: "series_ended",
      episodesTotal: 8,
      trakt: { score: 15, lists: 2, watchers: 200, plays: 40, excerpts: [], links: [] },
    };
    const slightlyOlderBetter = {
      tmdbId: 900031,
      name: "Slightly Older Solid",
      overview: "Solid sci-fi mystery from last year.",
      firstAirDate: "2024-09-01",
      finaleDate: "2024-10-20",
      genres: ["Sci-Fi & Fantasy", "Mystery", "Drama"],
      tmdbRating: 7.6,
      tmdbVotes: 1200,
      imdbRating: 7.5,
      imdbVotes: 45000,
      providers: ["Netflix"],
      reviews: [{ rating: 8, content: "Really good" }],
      releaseState: "series_ended",
      episodesTotal: 8,
      trakt: { score: 10, lists: 1, watchers: 100, plays: 20, excerpts: [], links: [] },
    };
    const ranked = rankShows([brandNewLow, slightlyOlderBetter], baseSettings());
    const low = ranked.find((s) => s.name === "Brand New Low IMDb");
    const solid = ranked.find((s) => s.name === "Slightly Older Solid");
    assert.ok(low && solid);
    assert.ok(
      low.rank > solid.rank,
      `IMDb 6.3 new (#${low.rank}, ${low.rankScore}) must lose to IMDb 7.5 older (#${solid.rank}, ${solid.rankScore})`
    );
    assert.equal(low.scoreBreakdown.boostsGated, 1);
    assert.equal(solid.scoreBreakdown.boostsGated, 0);
  });

  it("low-IMDb high-freshness show ranks below prestige mid-run show", () => {
    const teacupLike = {
      tmdbId: 900020,
      name: "Teacup-like",
      overview: "Creature sci-fi thriller that ended fully.",
      firstAirDate: "2024-10-10",
      finaleDate: "2024-10-31",
      genres: ["Sci-Fi & Fantasy", "Mystery", "Drama"],
      tmdbRating: 7.0,
      tmdbVotes: 222,
      imdbRating: 6.3,
      imdbVotes: 13102,
      providers: ["Peacock"],
      reviews: [],
      releaseState: "series_ended",
      episodesTotal: 8,
      trakt: { score: 0, lists: 0, watchers: 0, plays: 0, excerpts: [], links: [] },
    };
    const prestige = {
      tmdbId: 900021,
      name: "Prestige Mid-Run",
      overview: "Award-bait sci-fi mystery still releasing.",
      firstAirDate: "2022-08-21",
      nextEpisodeDate: "2026-07-19",
      finaleDate: "2026-08-09",
      genres: ["Sci-Fi & Fantasy", "Mystery", "Drama"],
      tmdbRating: 8.4,
      tmdbVotes: 5000,
      imdbRating: 8.5,
      imdbVotes: 250000,
      providers: ["HBO"],
      reviews: [{ rating: 9, content: "Brilliant" }],
      releaseState: "releasing",
      daysUntilFinale: 23,
      episodesAired: 5,
      episodesTotal: 8,
      trakt: { score: 40, lists: 3, watchers: 800, plays: 120, excerpts: [], links: [] },
    };
    const ranked = rankShows(
      [...mockRefreshPayload().shows, teacupLike, prestige],
      baseSettings()
    );
    const low = ranked.find((s) => s.name === "Teacup-like");
    const high = ranked.find((s) => s.name === "Prestige Mid-Run");
    assert.ok(low && high);
    assert.ok(
      low.rank > high.rank,
      `Teacup-like (#${low.rank}, ${low.rankScore}) must rank below prestige (#${high.rank}, ${high.rankScore})`
    );
    assert.ok(low.rank > 50 || low.scoreBreakdown.qualityFloor < 90, "should be out of top contention");
    assert.ok(low.reasons.some((r) => /Quality curve|tapered|gated/i.test(r)));
    assert.ok(low.scoreBreakdown.freshness <= 60, "low IMDb freshness should be strongly muted");
    assert.equal(low.scoreBreakdown.boostsGated, 1);
  });

  it("sparse low rating is not unfairly crushed by quality floor vs proven prestige", () => {
    const brandNew = {
      tmdbId: 900022,
      name: "Brand New Sparse",
      overview: "Just premiered sci-fi mystery with almost no votes.",
      firstAirDate: new Date(Date.now() - 14 * 86400000).toISOString().slice(0, 10),
      genres: ["Sci-Fi & Fantasy", "Mystery"],
      tmdbRating: 6.1,
      tmdbVotes: 12,
      imdbRating: 6.0,
      imdbVotes: 40,
      providers: [],
      reviews: [],
      releaseState: "releasing",
      trakt: { score: 5, lists: 1, watchers: 40, plays: 8, excerpts: [], links: [] },
    };
    const ranked = rankShows([...mockRefreshPayload().shows, brandNew], baseSettings());
    const sparse = ranked.find((s) => s.name === "Brand New Sparse");
    assert.ok(sparse);
    assert.equal(sparse.scoreBreakdown.qualityFloor, 100, "sparse votes skip floor");
    assert.equal(sparse.scoreBreakdown.boostsGated, 0, "sparse votes skip boost gate");
    assert.ok(!sparse.reasons.some((r) => /Quality curve|tapered|gated/i.test(r)));
  });

  it("soft-band 6.9 stays on the usable list (not crushed like hard-band)", () => {
    const soft = {
      tmdbId: 900033,
      name: "Soft Band 6.9",
      overview: "Decent sci-fi mystery just under the floor.",
      firstAirDate: "2025-01-15",
      finaleDate: "2025-03-01",
      genres: ["Sci-Fi & Fantasy", "Mystery", "Drama"],
      tmdbRating: 7.0,
      tmdbVotes: 400,
      imdbRating: 6.9,
      imdbVotes: 8000,
      providers: ["Apple TV+"],
      reviews: [],
      releaseState: "series_ended",
      episodesTotal: 8,
      trakt: { score: 8, lists: 1, watchers: 80, plays: 15, excerpts: [], links: [] },
    };
    const hard = {
      ...soft,
      tmdbId: 900034,
      name: "Hard Band 6.3",
      imdbRating: 6.3,
      imdbVotes: 13102,
    };
    const ranked = rankShows([soft, hard], baseSettings());
    const s = ranked.find((x) => x.name === "Soft Band 6.9");
    const h = ranked.find((x) => x.name === "Hard Band 6.3");
    assert.ok(s && h);
    assert.ok(s.rank < h.rank, "6.9 should outrank 6.3");
    assert.ok(s.scoreBreakdown.qualityFloor >= 72, `soft multiply should be mid-curve, got ${s.scoreBreakdown.qualityFloor}`);
    assert.ok(s.scoreBreakdown.qualityFloor < 90, `6.9 must not get a free pass, got ${s.scoreBreakdown.qualityFloor}`);
    assert.equal(s.scoreBreakdown.boostsGated, 1, "still gates freshness below prestige band");
    assert.ok(s.rankScore > 35, `6.9 should remain usable, got ${s.rankScore}`);
  });
});

describe("fuzzy title matching + candidate priority", () => {
  it("scores exact and near-miss titles highly, unrelated low", () => {
    assert.equal(titleSimilarity("The Boys", "The Boys"), 1);
    assert.ok(titleSimilarity("Boys", "The Boys") >= 0.45, "substring match resolves");
    assert.ok(
      titleSimilarity("Your Friends & Neighbors", "Your Friends and Neighbors") >= 0.9,
      "ampersand normalises"
    );
    assert.ok(titleSimilarity("Mobius", "Möbius") >= 0.8, "diacritics + typo still match");
    assert.ok(titleSimilarity("Silo", "Grey's Anatomy") < 0.45, "unrelated stays low");
  });

  it("prioritizes recent + upcoming shows over old megahits", () => {
    const now = Date.now();
    const upcoming = candidatePriority(
      { first_air_date: new Date(now + 60 * 86400000).toISOString().slice(0, 10), listHits: 1, popularity: 5 },
      now
    );
    const brandNew = candidatePriority(
      { first_air_date: new Date(now - 30 * 86400000).toISOString().slice(0, 10), listHits: 1, popularity: 5 },
      now
    );
    const oldModerate = candidatePriority(
      { first_air_date: "2008-01-01", listHits: 1, popularity: 40 },
      now
    );
    assert.ok(brandNew > oldModerate, "a fresh premiere beats an old moderate show");
    assert.ok(upcoming > oldModerate, "an announced show beats an old moderate show");

    // An established, still-active provider hit (a few years old but very
    // popular) is NOT starved by a flood of brand-new low-profile titles.
    const establishedHit = candidatePriority(
      { first_air_date: "2022-01-01", listHits: 3, popularity: 90, fromProvider: true },
      now
    );
    assert.ok(
      establishedHit > brandNew,
      "a popular multi-list provider show outranks a single obscure premiere"
    );
  });
});

describe("completion helper", () => {
  it("marks current season complete when no future episodes", () => {
    const c = completionFromDetails(
      { status: "Returning Series", number_of_seasons: 1 },
      {
        season_number: 1,
        episodes: [
          { air_date: "2026-01-01", episode_number: 1 },
          { air_date: "2026-01-08", episode_number: 2 },
        ],
      }
    );
    assert.equal(c.releaseState, "current_season_complete");
    assert.equal(c.seasonNumber, 1);
    assert.equal(c.episodesAired, 2);
    assert.equal(c.episodesTotal, 2);
  });

  it("marks releasing with finale countdown", () => {
    const future = new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10);
    const c = completionFromDetails(
      { status: "Returning Series", number_of_seasons: 1 },
      {
        season_number: 1,
        episodes: [
          { air_date: "2026-01-01", episode_number: 1 },
          { air_date: future, episode_number: 2 },
        ],
      }
    );
    assert.equal(c.releaseState, "releasing");
    assert.ok(c.daysUntilFinale != null);
    assert.equal(c.episodesAired, 1);
    assert.equal(c.episodesTotal, 2);
  });

  it("marks the last aired season complete when TMDB exposes an empty future season", () => {
    const c = completionFromDetails(
      {
        status: "Returning Series",
        in_production: true,
        number_of_seasons: 3,
        last_air_date: "2025-03-20",
        next_episode_to_air: null,
      },
      { season_number: 3, episodes: [] }
    );
    assert.equal(c.releaseState, "current_season_complete");
    assert.equal(c.finaleDate, "2025-03-20");
    assert.equal(c.episodesTotal, null);
  });

  it("marks prior season complete when the next season is scheduled but has not aired", () => {
    const futureStart = new Date(Date.now() + 60 * 86400000).toISOString().slice(0, 10);
    const futureFinale = new Date(Date.now() + 120 * 86400000).toISOString().slice(0, 10);
    const c = completionFromDetails(
      {
        status: "Returning Series",
        number_of_seasons: 2,
        last_air_date: "2025-06-01",
        last_episode_to_air: { season_number: 1, air_date: "2025-06-01" },
        next_episode_to_air: { season_number: 2, air_date: futureStart },
      },
      {
        season_number: 2,
        episodes: [
          { air_date: futureStart, episode_number: 1 },
          { air_date: futureFinale, episode_number: 10 },
        ],
      }
    );
    assert.equal(c.releaseState, "current_season_complete");
    assert.equal(c.finaleDate, "2025-06-01");
    assert.equal(c.nextEpisodeDate, futureStart);
    assert.equal(c.nextSeasonNumber, 2);
    assert.equal(c.lastAiredSeasonNumber, 1);
  });

  it("marks releasing when only next_episode_to_air is present", () => {
    const c = completionFromDetails(
      {
        status: "Returning Series",
        number_of_seasons: 37,
        last_air_date: "2026-07-05",
        next_episode_to_air: { air_date: "2026-07-19" },
      },
      { season_number: 37, episodes: [] }
    );
    assert.equal(c.releaseState, "releasing");
  });
});

describe("trakt helpers", () => {
  it("normalizes titles", () => {
    assert.equal(normalizeTitle("Severance (TV)"), "severance");
    assert.equal(normalizeTitle("The Last of Us"), "the last of us");
  });

  it("emptyBucket defaults", () => {
    const b = emptyBucket();
    assert.equal(b.score, 0);
    assert.equal(b.lists, 0);
  });
});

describe("foreign-language ranking controls", () => {
  function pair() {
    return [
      {
        tmdbId: 101,
        name: "English Hit",
        originalLanguage: "en",
        originCountry: ["US"],
        genres: ["Drama", "Thriller"],
        overview: "A prestige thriller.",
        imdbRating: 8.4,
        imdbVotes: 120000,
        tmdbRating: 8.2,
        tmdbVotes: 5000,
        rtScore: 92,
        year: 2025,
        firstAirDate: "2025-01-01",
        lastAirDate: "2026-01-01",
        status: "Returning Series",
        numberOfSeasons: 2,
        numberOfEpisodes: 16,
        inProduction: true,
        releaseState: "ongoing",
        providers: ["Netflix"],
        trakt: { score: 90, lists: 40, watchers: 10000, plays: 50000, excerpts: [], links: [] },
      },
      {
        tmdbId: 202,
        name: "Korean Hit",
        originalLanguage: "ko",
        originCountry: ["KR"],
        genres: ["Drama", "Thriller"],
        overview: "A prestige thriller from Korea.",
        imdbRating: 8.5,
        imdbVotes: 130000,
        tmdbRating: 8.3,
        tmdbVotes: 6000,
        rtScore: 94,
        year: 2025,
        firstAirDate: "2025-01-01",
        lastAirDate: "2026-01-01",
        status: "Returning Series",
        numberOfSeasons: 2,
        numberOfEpisodes: 16,
        inProduction: true,
        releaseState: "ongoing",
        providers: ["Netflix"],
        trakt: { score: 95, lists: 45, watchers: 12000, plays: 60000, excerpts: [], links: [] },
      },
    ];
  }

  it("keeps foreign shows by default", () => {
    const ranked = rankShows(pair(), baseSettings());
    assert.ok(ranked.some((s) => s.name === "Korean Hit"));
    assert.equal(ranked.find((s) => s.name === "Korean Hit").isForeignLanguage, true);
  });

  it("hard-excludes foreign-language shows when enabled", () => {
    const ranked = rankShows(pair(), {
      ...baseSettings(),
      excludeForeignLanguage: true,
    });
    assert.deepEqual(
      ranked.map((s) => s.name),
      ["English Hit"]
    );
  });

  it("demotes foreign-language shows with the penalty when not excluded", () => {
    const demoted = rankShows(pair(), {
      ...baseSettings(),
      excludeForeignLanguage: false,
      foreignLanguagePenalty: 0.4,
    });
    const foreign = demoted.find((s) => s.name === "Korean Hit");
    assert.ok(foreign);
    assert.ok(foreign.reasons.some((r) => /Foreign-language penalty \(score ×0\.60\)/.test(r)));

    const plain = rankShows(pair(), {
      ...baseSettings(),
      excludeForeignLanguage: false,
      foreignLanguagePenalty: 0,
    });
    const foreignPlain = plain.find((s) => s.name === "Korean Hit");
    assert.ok(foreign.rankScore < foreignPlain.rankScore * 0.65);
    assert.ok(
      demoted.find((s) => s.name === "English Hit").rank < foreign.rank,
      "English peer should rank above demoted foreign hit"
    );
  });

  it("still keeps favorite foreign shows when exclude is on", () => {
    const shows = pair().map((s) =>
      s.name === "Korean Hit" ? { ...s, favorite: true } : s
    );
    const ranked = rankShows(shows, {
      ...baseSettings(),
      excludeForeignLanguage: true,
    });
    assert.ok(ranked.some((s) => s.name === "Korean Hit"));
  });
});

describe("alerts", () => {
  it("flags newly trending high-fit shows", () => {
    const ranked = rankShows(mockRefreshPayload().shows, baseSettings()).map((s) => ({
      ...s,
      watchStatus: "none",
    }));
    const previous = {
      showIds: ranked.filter((s) => s.name !== "Severance").map((s) => s.tmdbId),
      byId: Object.fromEntries(
        ranked
          .filter((s) => s.name !== "Severance")
          .map((s) => [String(s.tmdbId), { name: s.name, rankScore: s.rankScore, rank: s.rank }])
      ),
    };
    const fresh = findNewTrendCandidates(previous, ranked, baseSettings(), "2026-07-17T12:00:00.000Z");
    assert.ok(fresh.length >= 1);
    assert.ok(fresh.some((a) => a.name === "Severance"));
  });
});
