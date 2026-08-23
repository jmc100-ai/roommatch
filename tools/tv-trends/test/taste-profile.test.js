"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  buildTasteProfile,
  tasteScore,
  showFingerprint,
  showSimilarity,
  franchiseTitleAffinity,
  SIMILARITY_MIN,
} = require("../lib/taste-profile");

function mark(status, show, day = 1) {
  return { status, updatedAt: `2026-07-${String(day).padStart(2, "0")}T12:00:00.000Z`, ...show };
}

function love(show, day = 1) {
  return {
    ...mark("watched", show, day),
    reaction: "love",
    reactionUpdatedAt: `2026-07-${String(day).padStart(2, "0")}T18:00:00.000Z`,
  };
}

function dislike(show, day = 1) {
  return {
    ...mark("watched", show, day),
    reaction: "dislike",
    reactionUpdatedAt: `2026-07-${String(day).padStart(2, "0")}T18:00:00.000Z`,
  };
}

const foundationLike = {
  tmdbId: 1001,
  name: "Foundation",
  genres: ["Sci-Fi & Fantasy", "Drama"],
  providers: ["Apple TV"],
  overview:
    "A galactic empire faces collapse as a mathematician predicts the fall of civilization across the stars. Political intrigue and space colonization follow.",
  keywords: ["space opera", "galactic empire", "psychohistory", "political intrigue"],
};

const duneLike = {
  tmdbId: 1002,
  name: "Dune: Prophecy",
  genres: ["Sci-Fi & Fantasy", "Drama"],
  providers: ["HBO Max"],
  overview:
    "Sisters battle to control the fate of humanity amid desert politics and a rising empire across the known universe.",
  keywords: ["space opera", "empire", "political intrigue", "desert planet"],
};

const ranchDrama = {
  tmdbId: 1003,
  name: "Prairie Estate",
  genres: ["Drama", "Western"],
  providers: ["Paramount+"],
  overview: "A frontier family protects its cattle ranch from outlaws on the prairie.",
  keywords: ["cattle ranch", "frontier", "outlaws"],
};

const datingReality = {
  tmdbId: 1004,
  name: "Island Sparks",
  genres: ["Reality"],
  providers: ["Peacock"],
  overview: "Contestants compete in a dating competition on a tropical island.",
  keywords: ["dating", "competition"],
};

describe("local taste profile", () => {
  it("learns positive and negative genre/provider/theme signals", () => {
    const state = {
      1: mark("watched", { genres: ["Science Fiction"], providers: ["Apple TV+"], overview: "Space mystery aboard a distant station." }),
      2: mark("watching", { genres: ["Science Fiction"], providers: ["Apple TV+"], overview: "Astronauts uncover a cosmic mystery." }, 2),
      3: mark("want", { genres: ["Mystery"], providers: ["Netflix"], overview: "A detective investigates a strange conspiracy." }, 3),
      4: mark("not_for_us", { genres: ["Reality"], providers: ["Peacock"], overview: "Contestants compete in a dating competition." }, 4),
    };
    const profile = buildTasteProfile(state);
    assert.ok(profile.likedGenres.some((row) => row.key === "Science Fiction"));
    assert.ok(profile.likedProviders.some((row) => row.key === "Apple TV+"));
    assert.ok(profile.disliked.some((row) => row.key === "Reality"));
    assert.ok(profile.confidence >= 0.3);
  });

  it("keeps sparse history influence small", () => {
    const one = buildTasteProfile({
      1: mark("watched", { genres: ["Mystery"], overview: "A hidden conspiracy." }),
    });
    const many = buildTasteProfile({
      1: mark("watched", { genres: ["Mystery"], overview: "A hidden conspiracy." }),
      2: mark("watched", { genres: ["Mystery"], overview: "A secret investigation." }, 2),
      3: mark("watched", { genres: ["Mystery"], overview: "A detective mystery." }, 3),
      4: mark("watched", { genres: ["Mystery"], overview: "An unexplained disappearance." }, 4),
    });
    assert.equal(one.confidence, 0.1);
    assert.ok(many.confidence > one.confidence);
  });

  it("reset cutoff ignores old marks without deleting them", () => {
    const profile = buildTasteProfile(
      {
        1: mark("watched", { genres: ["Drama"], overview: "An old choice." }, 1),
        2: mark("watched", { genres: ["Mystery"], overview: "A new choice." }, 9),
      },
      null,
      { resetAt: "2026-07-05T12:00:00.000Z" }
    );
    assert.equal(profile.usefulMarks, 1);
    assert.equal(profile.likedGenres[0].key, "Mystery");
  });

  it("scores a liked candidate above a disliked candidate", () => {
    const profile = buildTasteProfile({
      1: mark("watched", { genres: ["Mystery"], providers: ["Apple TV+"], overview: "A cerebral conspiracy mystery." }),
      2: mark("watched", { genres: ["Mystery"], providers: ["Apple TV+"], overview: "A dark mystery conspiracy." }, 2),
      3: mark("watched", { genres: ["Mystery"], providers: ["Apple TV+"], overview: "A strange mystery unfolds." }, 3),
      4: mark("not_for_us", { genres: ["Reality"], providers: ["Peacock"], overview: "A dating competition." }, 4),
    });
    const liked = tasteScore({ genres: ["Mystery"], providers: ["Apple TV+"], overview: "A conspiracy mystery." }, profile);
    const disliked = tasteScore({ genres: ["Reality"], providers: ["Peacock"], overview: "A dating competition." }, profile);
    assert.ok(liked.score > disliked.score);
  });

  it("lets explicit reactions override status without double counting", () => {
    const baseShow = {
      genres: ["Western", "Drama"],
      providers: ["Paramount+"],
      overview: "A frontier family protects its cattle ranch from outlaws.",
    };
    const watchedOnly = buildTasteProfile({
      1: mark("watched", baseShow, 1),
      2: mark("watched", baseShow, 2),
      3: mark("watched", baseShow, 3),
    });
    const lovedOverWatched = buildTasteProfile({
      1: {
        ...mark("watched", baseShow, 1),
        reaction: "love",
        reactionUpdatedAt: "2026-07-08T12:00:00.000Z",
      },
      2: {
        ...mark("watched", baseShow, 2),
        reaction: "love",
        reactionUpdatedAt: "2026-07-09T12:00:00.000Z",
      },
      3: {
        ...mark("watched", baseShow, 3),
        reaction: "love",
        reactionUpdatedAt: "2026-07-10T12:00:00.000Z",
      },
    });
    assert.equal(lovedOverWatched.counts.love, 3);
    assert.equal(lovedOverWatched.counts.watched, 0);
    assert.ok(lovedOverWatched.usefulMarks === 3);

    const candidate = {
      genres: ["Western", "Drama"],
      providers: ["Paramount+"],
      overview: "Ranchers fight for their land on the frontier.",
    };
    const lovedScore = tasteScore(candidate, lovedOverWatched).score;
    const watchedScore = tasteScore(candidate, watchedOnly).score;
    assert.ok(lovedScore >= watchedScore);

    const dislikedOverWatched = buildTasteProfile({
      1: {
        ...mark("watched", { genres: ["Reality"], providers: ["Peacock"], overview: "A dating competition." }, 1),
        reaction: "dislike",
        reactionUpdatedAt: "2026-07-08T12:00:00.000Z",
      },
      2: mark("watched", baseShow, 2),
      3: mark("watched", baseShow, 3),
    });
    assert.equal(dislikedOverWatched.counts.dislike, 1);
    assert.equal(dislikedOverWatched.counts.watched, 2);
    assert.ok(dislikedOverWatched.disliked.some((row) => /reality/i.test(row.key)));
  });
});

describe("loved-show similarity", () => {
  it("builds content fingerprints without provider features", () => {
    const fp = showFingerprint(foundationLike);
    assert.ok(Object.keys(fp).some((key) => key.startsWith("genre:")));
    assert.ok(Object.keys(fp).some((key) => key.startsWith("theme:") || key.startsWith("tok:")));
    assert.ok(!Object.keys(fp).some((key) => /apple|hbo|provider/i.test(key)));
  });

  it("scores Foundation closer to Dune than to a ranch drama", () => {
    const foundationFp = showFingerprint(foundationLike);
    const duneSim = showSimilarity(foundationFp, showFingerprint(duneLike));
    const ranchSim = showSimilarity(foundationFp, showFingerprint(ranchDrama));
    assert.ok(duneSim > ranchSim, `dune ${duneSim} should beat ranch ${ranchSim}`);
    assert.ok(duneSim >= SIMILARITY_MIN, `dune similarity ${duneSim} should clear threshold`);
  });

  it("does not treat The Chosen as similar to Weak Hero", () => {
    const chosen = {
      name: "The Chosen",
      genres: ["Action & Adventure", "Family", "Drama"],
      overview: "The life of Christ through the eyes of those who encountered him.",
      keywords: ["christianity", "bible", "jesus christ", "gospel", "faith", "biblical", "apostle"],
    };
    const weakHero = {
      name: "Weak Hero",
      genres: ["Action & Adventure", "Drama"],
      overview:
        "With the aid of unexpected friends, a gifted but introverted student confronts bullies and violent foes.",
      keywords: ["bullying", "high school student", "skilled fighter", "school bullying", "violence"],
    };
    const sim = showSimilarity(showFingerprint(chosen), showFingerprint(weakHero));
    assert.ok(sim < SIMILARITY_MIN, `Chosen↔Weak Hero sim ${sim} must stay below taste threshold`);
  });

  it("matches period dramas on shared themes despite different overview tokens", () => {
    const wolfHall = {
      tmdbId: 5001,
      name: "Wolf Hall",
      genres: ["Drama"],
      overview: "England is at the heartbeat of disaster. If the King dies without a male heir the country will be destroyed.",
      keywords: ["period drama", "tudor", "based on novel or book"],
    };
    const lessons = {
      tmdbId: 5002,
      name: "Lessons in Chemistry",
      genres: ["Drama"],
      overview:
        "In the 1950s, Elizabeth Zott's dream of being a scientist is challenged by a society that says women belong in the domestic sphere.",
      keywords: ["period drama", "chemistry", "based on novel or book", "1950s"],
    };
    const sim = showSimilarity(showFingerprint(wolfHall), showFingerprint(lessons));
    assert.ok(
      sim >= SIMILARITY_MIN,
      `period dramas should match on Historical+Drama, got ${sim}`
    );
  });

  it("boosts Dune-like shows when Foundation is loved", () => {
    const profile = buildTasteProfile({
      1001: love(foundationLike, 1),
      2001: mark("watched", {
        tmdbId: 2001,
        name: "Filler Mystery",
        genres: ["Mystery"],
        overview: "A detective investigates a strange conspiracy in the city.",
      }, 2),
      2002: mark("watched", {
        tmdbId: 2002,
        name: "Filler Mystery Two",
        genres: ["Mystery"],
        overview: "Another cerebral conspiracy mystery unfolds downtown.",
      }, 3),
    });
    assert.ok(profile.anchors.some((row) => /foundation/i.test(row.name)));

    const dune = tasteScore(duneLike, profile);
    const ranch = tasteScore(ranchDrama, profile);
    assert.ok(dune.score > ranch.score, `dune ${dune.score} vs ranch ${ranch.score}`);
    assert.match(dune.reason, /Similar to Foundation/i);
    assert.equal(dune.similarTo?.name, "Foundation");
    assert.ok(dune.similarityDelta > 0);
  });

  it("does not treat a show as similar to itself", () => {
    const profile = buildTasteProfile({
      1001: love(foundationLike, 1),
      2001: mark("watched", {
        tmdbId: 2001,
        name: "Filler",
        genres: ["Drama"],
        overview: "A family changes over many years in the countryside.",
      }, 2),
      2002: mark("watched", {
        tmdbId: 2002,
        name: "Filler Two",
        genres: ["Drama"],
        overview: "Ordinary lives unfold across a quiet town.",
      }, 3),
    });
    const self = tasteScore(foundationLike, profile);
    assert.ok(!self.similarTo || String(self.similarTo.tmdbId) !== "1001");
  });

  it("suppresses candidates similar to a disliked show", () => {
    const profile = buildTasteProfile({
      1004: dislike(datingReality, 1),
      2001: mark("watched", {
        tmdbId: 2001,
        name: "Filler Mystery",
        genres: ["Mystery"],
        overview: "A detective investigates a strange conspiracy in the city.",
      }, 2),
      2002: mark("watched", {
        tmdbId: 2002,
        name: "Filler Mystery Two",
        genres: ["Mystery"],
        overview: "Another cerebral conspiracy mystery unfolds downtown.",
      }, 3),
    });
    const similarReality = tasteScore(
      {
        tmdbId: 3001,
        name: "Island Sparks Reunion",
        genres: ["Reality"],
        overview: "Contestants compete in a dating competition on a tropical island.",
        keywords: ["dating", "competition"],
      },
      profile
    );
    const mystery = tasteScore(
      {
        tmdbId: 3002,
        name: "Cold Case Desk",
        genres: ["Mystery"],
        overview: "Detectives reopen a strange conspiracy investigation.",
      },
      profile
    );
    assert.ok(similarReality.score < mystery.score);
    assert.ok(
      similarReality.similarityDelta < 0 ||
        /disliked|Taste mismatch|Reality/i.test(similarReality.reason),
      similarReality.reason
    );
  });

  it("does not let a mild Action dislike veto an elite drama", () => {
    const weakHero = {
      tmdbId: 7001,
      name: "Weak Hero",
      genres: ["Action & Adventure", "Drama"],
      overview: "A student transfers to a new school and faces violent bullies.",
      keywords: ["school", "bully", "action"],
    };
    const chosen = {
      tmdbId: 7002,
      name: "The Chosen",
      genres: ["Action & Adventure", "Family", "Drama"],
      overview: "A drama about the life of Jesus and his disciples in first-century Galilee.",
      keywords: ["bible", "faith", "historical"],
    };
    const handmaid = {
      tmdbId: 7003,
      name: "The Handmaid's Tale",
      genres: ["Drama", "Sci-Fi & Fantasy"],
      overview: "A dystopian drama about women forced into reproductive servitude.",
      keywords: ["dystopia", "drama"],
    };
    const profile = buildTasteProfile({
      7001: dislike(weakHero, 1),
      7003: love(handmaid, 2),
      2001: mark("watched", {
        tmdbId: 2001,
        name: "Filler Mystery",
        genres: ["Mystery"],
        overview: "A detective investigates a strange conspiracy in the city.",
      }, 3),
      2002: love(
        {
          tmdbId: 2002,
          name: "Quiet Prestige Drama",
          genres: ["Drama"],
          overview: "A character-driven prestige drama about family and faith.",
        },
        4
      ),
      2003: love(
        {
          tmdbId: 2003,
          name: "Another Prestige Drama",
          genres: ["Drama"],
          overview: "An intimate historical drama about belief and community.",
        },
        5
      ),
    });
    const scored = tasteScore(chosen, profile);
    assert.ok(!/disliked Weak Hero/i.test(scored.reason), scored.reason);
    assert.ok(scored.similarTo?.name !== "Weak Hero");
    assert.ok(
      scored.similarityDelta >= 0,
      `mild Action overlap must not apply a dislike delta, got ${scored.similarityDelta}`
    );
  });

  it("prefers a loved period drama over a broadly similar dislike", () => {
    const wolfHall = {
      tmdbId: 5001,
      name: "Wolf Hall",
      genres: ["Drama"],
      overview: "England is at the heartbeat of disaster if the King dies without a male heir.",
      keywords: ["period drama", "tudor", "based on novel or book"],
    };
    const bridgerton = {
      tmdbId: 5003,
      name: "Bridgerton",
      genres: ["Drama", "Romance"],
      overview: "The marriageable sons and daughters of London high society look for love.",
      keywords: ["period drama", "romance", "regency"],
    };
    const lessons = {
      tmdbId: 5002,
      name: "Lessons in Chemistry",
      genres: ["Drama", "Comedy"],
      overview:
        "In the 1950s, Elizabeth Zott's dream of being a scientist is challenged by a society that says women belong in the domestic sphere — and a romance complicates everything.",
      keywords: ["period drama", "chemistry", "based on novel or book", "1950s", "romance"],
    };
    // Live case: Bridgerton not_for_us can out-sim Wolf Hall on romance overlap.
    const profile = buildTasteProfile({
      5001: love(wolfHall, 1),
      5003: mark("not_for_us", bridgerton, 2),
      2001: mark("watched", {
        tmdbId: 2001,
        name: "Filler Mystery",
        genres: ["Mystery"],
        overview: "A detective investigates a strange conspiracy in the city.",
      }, 3),
    });
    const scored = tasteScore(lessons, profile);
    assert.match(scored.reason, /Similar to Wolf Hall/i);
    assert.ok(scored.similarityDelta > 0, `expected positive similarity, got ${scored.similarityDelta}`);
    assert.ok(!/Similar to disliked/i.test(scored.reason));
  });

  it("boosts franchise spinoffs toward a loved parent title", () => {
    assert.equal(
      franchiseTitleAffinity("Outlander", "Outlander: Blood of My Blood"),
      0.95
    );
    assert.equal(franchiseTitleAffinity("House of the Dragon", "House of Cards"), 0);

    const outlander = {
      tmdbId: 6001,
      name: "Outlander",
      genres: ["Drama", "Sci-Fi & Fantasy"],
      overview: "A married combat nurse is mysteriously swept back in time to Scotland.",
      keywords: ["time travel", "scotland", "romance"],
    };
    const blood = {
      tmdbId: 6002,
      name: "Outlander: Blood of My Blood",
      genres: ["Drama"],
      overview:
        "From World War I to the Highlands, two fated couples must defy forces that tear them apart.",
      keywords: ["prequel", "romance", "scottish highlands", "world war i"],
    };
    const bridgerton = {
      tmdbId: 6003,
      name: "Bridgerton",
      genres: ["Drama", "Romance"],
      overview: "The marriageable sons and daughters of London high society look for love.",
      keywords: ["period drama", "romance", "regency"],
    };
    const profile = buildTasteProfile({
      6001: love(outlander, 1),
      6003: mark("not_for_us", bridgerton, 2),
      2001: mark("watched", {
        tmdbId: 2001,
        name: "Filler Mystery",
        genres: ["Mystery"],
        overview: "A detective investigates a strange conspiracy in the city.",
      }, 3),
    });
    const scored = tasteScore(blood, profile);
    assert.match(scored.reason, /Similar to Outlander/i);
    assert.ok(scored.similarityDelta > 0);
    assert.ok(scored.similarTo?.similarity >= 0.9);
  });

  it("does not boost taste score from shared streaming providers alone", () => {
    const profile = buildTasteProfile({
      1: love(
        {
          tmdbId: 1,
          name: "Space Opera One",
          genres: ["Sci-Fi & Fantasy"],
          providers: ["YouTube TV", "Apple TV"],
          overview: "A galactic empire faces collapse across the stars.",
          keywords: ["space opera", "galactic empire"],
        },
        1
      ),
      2: mark(
        "watched",
        {
          tmdbId: 2,
          name: "Space Opera Two",
          genres: ["Sci-Fi & Fantasy"],
          providers: ["HBO Max"],
          overview: "Astronauts uncover a cosmic mystery aboard a distant station.",
          keywords: ["space", "astronauts"],
        },
        2
      ),
      3: mark(
        "watched",
        {
          tmdbId: 3,
          name: "Space Opera Three",
          genres: ["Sci-Fi & Fantasy"],
          providers: ["Netflix"],
          overview: "Colonists struggle to survive on a remote planet.",
          keywords: ["colony", "planet"],
        },
        3
      ),
    });
    const sameProviderUnrelated = tasteScore(
      {
        tmdbId: 9,
        name: "Cooking Tonight",
        genres: ["Reality"],
        providers: ["YouTube TV", "Apple TV"],
        overview: "Home cooks compete to prepare the perfect family dinner.",
        keywords: ["cooking", "competition"],
      },
      profile
    );
    assert.ok(!/youtube tv|apple tv/i.test(sameProviderUnrelated.reason));
    assert.ok(
      !sameProviderUnrelated.similarTo ||
        !/Space Opera One/i.test(sameProviderUnrelated.similarTo.name)
    );
    const cookingFp = showFingerprint({
      genres: ["Reality"],
      overview: "Home cooks compete to prepare the perfect family dinner.",
      keywords: ["cooking", "competition"],
    });
    const spaceFp = showFingerprint({
      genres: ["Sci-Fi & Fantasy"],
      overview: "A galactic empire faces collapse across the stars.",
      keywords: ["space opera", "galactic empire"],
    });
    assert.ok(showSimilarity(cookingFp, spaceFp) < SIMILARITY_MIN);
  });
});
