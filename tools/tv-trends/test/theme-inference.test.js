"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { inferThemes, themeKeys, looksFaithBased } = require("../lib/theme-inference");
const { preferenceScore, rankShows, looksProcedural } = require("../lib/ranking");
const { buildTasteProfile, tasteScore } = require("../lib/taste-profile");
const { applyFilters } = require("../server");
const { DEFAULT_SETTINGS } = require("../lib/config");

const lastOfUsLike = {
  name: "The Last of Us",
  genres: ["Drama"],
  overview:
    "Twenty years after modern civilization has been destroyed by a pandemic, Joel escorts Ellie across post-pandemic America. They face infected creatures, brutal circumstances and ruthless killers in a fight to survive.",
  keywords: ["post-apocalyptic future", "survival", "fungus infection"],
};

function rankedFixture(overrides = {}) {
  return {
    tmdbId: 1,
    name: "Fixture",
    overview: "A generic family drama.",
    genres: ["Drama"],
    providers: [],
    firstAirDate: "2025-01-01",
    lastAirDate: "2026-06-01",
    releaseState: "current_season_complete",
    imdbRating: 8,
    imdbVotes: 20000,
    tmdbRating: 8,
    tmdbVotes: 2000,
    reviews: [{ rating: 8, content: "Good" }],
    trakt: { score: 10, lists: 2, watchers: 100, plays: 10, excerpts: [], links: [] },
    ...overrides,
  };
}

describe("deterministic theme inference", () => {
  it("infers The Last of Us themes despite TMDB only labeling it Drama", () => {
    const themes = inferThemes(lastOfUsLike);
    const keys = new Set(themes.map((theme) => theme.key));
    for (const key of ["post_apocalyptic", "survival", "horror", "thriller", "sci_fi"]) {
      assert.ok(keys.has(key), `expected ${key}: ${JSON.stringify(themes)}`);
    }
    assert.ok(themes.every((theme) => theme.confidence >= 0.45 && theme.confidence <= 1));
    assert.ok(themes.every((theme) => theme.evidence.length > 0));
  });

  it("does not treat biblical dramas as Action from TMDB Action & Adventure", () => {
    const chosen = {
      name: "The Chosen",
      genres: ["Action & Adventure", "Family", "Drama"],
      overview: "The life of Christ through the eyes of those who encountered him.",
      keywords: ["christianity", "bible", "jesus christ", "gospel", "faith", "biblical"],
    };
    assert.equal(looksFaithBased(chosen), true);
    const keys = themeKeys(chosen);
    assert.ok(!keys.includes("action"), `Action should be suppressed: ${keys}`);
    assert.ok(keys.includes("historical") || keys.includes("family"), keys.join(","));
    const pref = preferenceScore(chosen, DEFAULT_SETTINGS);
    assert.ok(!/Action/i.test(pref.reason), pref.reason);
  });

  it("raises preference above an otherwise identical plain Drama", () => {
    const themed = preferenceScore(lastOfUsLike, DEFAULT_SETTINGS);
    const plain = preferenceScore(
      { name: "Ordinary Lives", genres: ["Drama"], overview: "A family changes over many years." },
      DEFAULT_SETTINGS
    );
    assert.ok(themed.score > plain.score, `${themed.score} should beat ${plain.score}`);
    assert.match(themed.reason, /Top genres/i);
  });

  it("infers espionage and thriller from spy/conspiracy evidence", () => {
    const keys = themeKeys({
      name: "The Operative",
      genres: ["Drama"],
      overview: "A MI6 intelligence officer hunts a double agent inside the agency and uncovers a deadly conspiracy.",
    });
    assert.ok(keys.includes("espionage"));
    assert.ok(keys.includes("thriller"));
  });

  it("keeps fantasy separate from procedural classification", () => {
    const show = {
      name: "Ash Kingdom",
      genres: ["Drama"],
      overview: "A young witch uses forbidden magic to wake a dragon and save an enchanted kingdom.",
    };
    assert.ok(themeKeys(show).includes("fantasy"));
    assert.equal(looksProcedural(show), false);
  });

  it("does not turn one weak secret into a thriller", () => {
    const themes = themeKeys({
      name: "Summer House",
      genres: ["Drama"],
      overview: "A family reunites at a summer house, where one sibling keeps a secret.",
    });
    assert.ok(!themes.includes("thriller"));
  });

  it("does not infer Comedy from a lone hilarious keyword", () => {
    const keys = themeKeys({
      name: "Landman",
      genres: ["Drama"],
      overview: "An oil executive navigates crisis in the Texas oil patch.",
      keywords: ["western", "hilarious", "oil"],
    });
    assert.ok(keys.includes("western"));
    assert.ok(!keys.includes("comedy"), `got ${JSON.stringify(keys)}`);
  });
});

describe("theme-aware taste and filtering", () => {
  const mark = (status, day) => ({
    status,
    updatedAt: `2026-07-${String(day).padStart(2, "0")}T12:00:00.000Z`,
    ...lastOfUsLike,
  });

  it("learns positive and negative post-apocalyptic affinity", () => {
    const positive = buildTasteProfile({
      1: mark("watched", 1),
      2: mark("watching", 2),
      3: mark("watched", 3),
    });
    const negative = buildTasteProfile({
      1: mark("not_for_us", 1),
      2: mark("not_for_us", 2),
      3: mark("not_for_us", 3),
    });
    const candidate = {
      genres: ["Drama"],
      overview: "After civilization collapsed, survivors cross a post-apocalyptic wasteland stalked by infected creatures.",
      keywords: ["survival"],
    };
    const liked = tasteScore(candidate, positive);
    const disliked = tasteScore(candidate, negative);
    assert.ok(liked.score > 60, `positive theme score was ${liked.score}`);
    assert.ok(disliked.score < 40, `negative theme score was ${disliked.score}`);
    assert.match(liked.reason, /Post-apocalyptic|Survival|Horror/i);
  });

  it("does not let inferred preference and taste override trusted low quality", () => {
    const profile = buildTasteProfile({
      1: mark("watched", 1),
      2: mark("watched", 2),
      3: mark("watched", 3),
      4: mark("watched", 4),
      5: mark("watched", 5),
    });
    const low = rankedFixture({
      tmdbId: 10,
      name: "Perfect Theme, Poor Quality",
      ...lastOfUsLike,
      imdbRating: 6.1,
      imdbVotes: 50000,
      tmdbRating: 6.4,
      tmdbVotes: 5000,
    });
    const prestige = rankedFixture({
      tmdbId: 11,
      name: "Excellent Plain Drama",
      imdbRating: 8.5,
      tmdbRating: 8.4,
    });
    const ranked = rankShows([low, prestige], DEFAULT_SETTINGS, profile);
    assert.equal(ranked[0].tmdbId, 11);
    assert.ok(ranked.find((show) => show.tmdbId === 10).scoreBreakdown.qualityFloor < 70);
  });

  it("filters Thriller using inferred themes", () => {
    const shows = [
      { tmdbId: 1, genres: ["Drama"], inferredThemes: inferThemes(lastOfUsLike) },
      { tmdbId: 2, genres: ["Drama"], inferredThemes: [] },
    ];
    assert.deepEqual(applyFilters(shows, { genre: "Thriller" }).map((show) => show.tmdbId), [1]);
  });

  it("filters Post-apocalyptic using inferred themes", () => {
    const shows = [
      { tmdbId: 1, genres: ["Drama"], inferredThemes: inferThemes(lastOfUsLike) },
      { tmdbId: 2, genres: ["Drama"], inferredThemes: [{ key: "espionage", label: "Espionage", confidence: 0.9 }] },
      { tmdbId: 3, genres: ["Drama"], inferredThemes: [] },
    ];
    assert.deepEqual(
      applyFilters(shows, { genre: "Post-apocalyptic" }).map((show) => show.tmdbId),
      [1]
    );
  });
});

describe("Western preference guardrails", () => {
  it("gives native and clearly inferred Westerns the same genre boost", () => {
    const plain = { name: "Family Estate", genres: ["Drama"], overview: "A family manages its estate." };
    const native = { ...plain, name: "Frontier Blood", genres: ["Drama", "Western"] };
    const inferred = {
      ...plain,
      name: "Prairie Legacy",
      overview: "A frontier family of ranchers protects its cattle and homestead from outlaws.",
    };
    const plainScore = preferenceScore(plain, DEFAULT_SETTINGS).score;
    const nativeScore = preferenceScore(native, DEFAULT_SETTINGS).score;
    const inferredScore = preferenceScore(inferred, DEFAULT_SETTINGS).score;
    assert.ok(nativeScore > plainScore, "native Western should beat plain Drama");
    assert.equal(
      inferredScore,
      nativeScore,
      "inferred Western should match native Western preference"
    );
    assert.ok(themeKeys(native).includes("western"));
    assert.ok(themeKeys(inferred).includes("western"));
  });

  it("does not infer Western from one generic ranch mention", () => {
    assert.ok(!themeKeys({
      name: "Second Chances",
      genres: ["Drama"],
      overview: "A family spends one summer repairing their relationship at a ranch.",
    }).includes("western"));
  });

  it("uses editable genreBoosts absolute points", () => {
    const western = {
      name: "Frontier Blood",
      genres: ["Drama", "Western"],
      overview: "A frontier family protects its cattle ranch.",
    };
    const disabled = preferenceScore(western, {
      ...DEFAULT_SETTINGS,
      genreBoosts: { ...DEFAULT_SETTINGS.genreBoosts, Western: 0 },
    });
    const normal = preferenceScore(western, DEFAULT_SETTINGS);
    const boosted = preferenceScore(western, {
      ...DEFAULT_SETTINGS,
      genreBoosts: { ...DEFAULT_SETTINGS.genreBoosts, Western: 40 },
    });
    assert.ok(normal.score > disabled.score);
    assert.ok(boosted.score > normal.score);
    assert.ok(
      boosted.score - normal.score >= 4,
      "raising Western boost should move the top-genre average"
    );
    assert.match(normal.reason, /Western/);
  });

  it("keeps a low-IMDb Western below a high-quality non-Western", () => {
    const lowWestern = rankedFixture({
      tmdbId: 20,
      name: "Weak Frontier",
      genres: ["Drama", "Western"],
      imdbRating: 6.1,
      imdbVotes: 40000,
      tmdbRating: 6.4,
      tmdbVotes: 3000,
    });
    const prestigeDrama = rankedFixture({
      tmdbId: 21,
      name: "Prestige Drama",
      imdbRating: 8.5,
      tmdbRating: 8.4,
    });
    const ranked = rankShows([lowWestern, prestigeDrama], DEFAULT_SETTINGS);
    assert.equal(ranked[0].tmdbId, 21);
    assert.ok(ranked.find((show) => show.tmdbId === 20).scoreBreakdown.qualityFloor < 70);
  });
});

describe("Medical theme inference", () => {
  const pittLike = {
    name: "The Pitt",
    genres: ["Drama"],
    overview:
      "The staff of Pittsburgh's Trauma Medical Center work around the clock to save lives in an overcrowded and underfunded emergency department.",
    keywords: ["hospital", "medical drama", "clinical", "medical procedural"],
  };

  it("infers Medical for ER/hospital prestige dramas without false Psychological from Trauma Center", () => {
    const themes = inferThemes(pittLike);
    const keys = new Set(themes.map((theme) => theme.key));
    assert.ok(keys.has("medical"), JSON.stringify(themes));
    assert.ok(!keys.has("psychological"), "Trauma Medical Center must not count as Psychological");
  });

  it("gives Medical the same full genre-boost treatment as a native label would", () => {
    const plain = preferenceScore(
      { name: "Ordinary Lives", genres: ["Drama"], overview: "A family changes over many years." },
      DEFAULT_SETTINGS
    );
    const medical = preferenceScore(pittLike, DEFAULT_SETTINGS);
    assert.ok(medical.score > plain.score);
    assert.match(medical.reason, /Medical/);
    assert.ok(
      (medical.topGenres || []).some((row) => row.label === "Medical"),
      "Medical should be among the averaged top genres"
    );
  });
});

describe("Gangster theme inference", () => {
  const mobLandLike = {
    name: "MobLand",
    genres: ["Crime", "Drama"],
    overview: "Two mob families clash in a war that threatens to topple empires and lives.",
    keywords: ["gang war", "gangster", "crime family", "drug trafficking", "fixer"],
  };

  it("infers Gangster for prestige mob dramas", () => {
    const keys = new Set(inferThemes(mobLandLike).map((theme) => theme.key));
    assert.ok(keys.has("gangster"), JSON.stringify(inferThemes(mobLandLike)));
  });

  it("still boosts Gangster when Crime preference points are zeroed", () => {
    const settings = {
      ...DEFAULT_SETTINGS,
      genreBoosts: { ...DEFAULT_SETTINGS.genreBoosts, Crime: 0, Thriller: 0 },
    };
    const plain = preferenceScore(
      { name: "Ordinary Lives", genres: ["Drama"], overview: "A family changes over many years." },
      settings
    );
    const mob = preferenceScore(mobLandLike, settings);
    assert.ok(mob.score > plain.score);
    assert.match(mob.reason, /Gangster/);
  });
});

describe("Samurai theme inference", () => {
  const shogunLike = {
    name: "Shōgun",
    genres: ["Drama", "War & Politics"],
    overview:
      "In Japan in the year 1600, at the dawn of a century-defining civil war, Lord Yoshii Toranaga is fighting for his life as his enemies on the Council of Regents unite against him, when a mysterious European ship is found marooned in a nearby fishing village.",
    keywords: ["samurai", "jidaigeki", "historical drama", "feudal japan", "sengoku period"],
    providers: ["Hulu"],
  };

  it("infers Samurai for feudal Japan prestige dramas", () => {
    const keys = new Set(inferThemes(shogunLike).map((theme) => theme.key));
    assert.ok(keys.has("samurai"), JSON.stringify(inferThemes(shogunLike)));
  });

  it("gives Samurai a strong preference lift over plain Drama", () => {
    const plain = preferenceScore(
      { name: "Ordinary Lives", genres: ["Drama"], overview: "A family changes over many years." },
      DEFAULT_SETTINGS
    );
    const samurai = preferenceScore(shogunLike, DEFAULT_SETTINGS);
    assert.ok(samurai.score > plain.score);
    assert.match(samurai.reason, /Samurai/);
  });
});

describe("preference top-genre average", () => {
  it("uses primary boost with a fractional secondary bonus instead of summing", () => {
    const settings = {
      ...DEFAULT_SETTINGS,
      genreBoosts: {
        ...DEFAULT_SETTINGS.genreBoosts,
        Mystery: 18,
        Thriller: 18,
        Horror: 11,
        Drama: 8,
        Western: 30,
      },
    };
    const stacked = preferenceScore(
      {
        name: "Tag Soup",
        genres: ["Drama", "Mystery"],
        overview: "A haunted disappearance thriller.",
        keywords: ["haunted", "disappearance"],
        inferredThemes: [
          { key: "horror", label: "Horror", confidence: 0.9, evidence: ["test"] },
          { key: "thriller", label: "Thriller", confidence: 0.9, evidence: ["test"] },
        ],
      },
      settings
    );
    // Top 3: Mystery 18, Thriller 18, Horror 11 → 18 + 0.4*(18+11) capped → 18+8=26
    assert.equal(stacked.topGenres.length, 3);
    assert.equal(Math.round(stacked.avgBoost), 26);
    assert.equal(Math.round(stacked.score), 66);

    const western = preferenceScore(
      {
        name: "Ranch Only",
        genres: ["Western", "Drama"],
        overview: "Cattle ranch western.",
      },
      settings
    );
    // Western 30 + Drama 8 → 30 + 3.2 = 33.2
    assert.equal(Math.round(western.avgBoost), 33);
    assert.equal(Math.round(western.score), 73);
    assert.ok(western.score > stacked.score);
  });

  it("does not let tiny boosts dilute a strong primary genre", () => {
    const settings = {
      ...DEFAULT_SETTINGS,
      genreBoosts: {
        ...DEFAULT_SETTINGS.genreBoosts,
        Western: 30,
        Drama: 8,
        Comedy: 1,
      },
    };
    const landmanLike = preferenceScore(
      {
        name: "Landman",
        genres: ["Drama"],
        overview: "An oil-patch crisis on a Texas ranch.",
        keywords: ["western", "hilarious", "oil"],
        inferredThemes: [
          { key: "western", label: "Western", confidence: 0.9, evidence: ["test"] },
          { key: "comedy", label: "Comedy", confidence: 0.7, evidence: ["test"] },
        ],
      },
      settings
    );
    // Western 30 + Drama 8; Comedy +1 dropped as noise → 30 + 3.2
    assert.deepEqual(
      landmanLike.topGenres.map((row) => row.label),
      ["Western", "Drama"]
    );
    assert.equal(Math.round(landmanLike.avgBoost), 33);
    assert.equal(Math.round(landmanLike.score), 73);
  });

  it("lets Dark Comedy contribute even when Comedy genre boost is tiny", () => {
    const settings = {
      ...DEFAULT_SETTINGS,
      genreBoosts: {
        ...DEFAULT_SETTINGS.genreBoosts,
        Drama: 8,
        Comedy: 1,
        "Dark Comedy": 5,
        Crime: 0,
      },
    };
    const friends = preferenceScore(
      {
        name: "Your Friends & Neighbors",
        genres: ["Drama", "Crime", "Comedy"],
        overview: "A financial titan starts robbing his wealthy neighbors.",
        keywords: ["black comedy", "stealing", "wealthy"],
        inferredThemes: [
          { key: "dark_comedy", label: "Dark Comedy", confidence: 0.9, evidence: ["test"] },
          { key: "comedy", label: "Comedy", confidence: 1, evidence: ["test"] },
          { key: "crime", label: "Crime", confidence: 0.82, evidence: ["test"] },
        ],
      },
      settings
    );
    assert.ok(friends.topGenres.some((row) => row.label === "Dark Comedy"), friends.reason);
    assert.ok(friends.score >= 50, `expected Dark Comedy lift, got ${friends.score} (${friends.reason})`);
  });
});
