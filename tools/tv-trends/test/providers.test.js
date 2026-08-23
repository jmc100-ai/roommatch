"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  providerMatches,
  curateWatchProviders,
  curateShowProviders,
} = require("../lib/providers");
const { applyFilters, discoveryFilters } = require("../server");
const { preferenceScore } = require("../lib/ranking");
const { DEFAULT_SETTINGS } = require("../lib/config");

describe("provider identity matching", () => {
  it("treats native Apple TV as Apple TV", () => {
    assert.equal(providerMatches("Apple TV", "Apple TV"), true);
    assert.equal(providerMatches("Apple TV", "Apple TV+"), true);
    assert.equal(providerMatches("Apple TV+", "Apple TV"), true);
    assert.equal(providerMatches("Apple TV", "Apple TV Amazon Channel"), true);
  });

  it("does not treat Paramount/Starz Apple TV Channel as Apple TV", () => {
    assert.equal(providerMatches("Apple TV", "Paramount Plus Apple TV Channel "), false);
    assert.equal(providerMatches("Apple TV", "Paramount+ Apple TV Channel"), false);
    assert.equal(providerMatches("Apple TV", "Starz Apple TV Channel"), false);
    assert.equal(providerMatches("Apple TV", "Britbox Apple TV Channel "), false);
  });

  it("still lets Paramount filter match its Apple TV Channel add-on", () => {
    assert.equal(providerMatches("Paramount Plus", "Paramount Plus Apple TV Channel "), true);
    assert.equal(providerMatches("Paramount Plus", "Paramount+ Amazon Channel"), true);
    assert.equal(providerMatches("Paramount Plus", "Apple TV"), false);
  });

  it("does not treat channel add-ons as Prime Video", () => {
    assert.equal(providerMatches("Prime Video", "Amazon Prime Video"), true);
    assert.equal(providerMatches("Prime Video", "Starz Amazon Channel"), false);
    assert.equal(providerMatches("Prime Video", "Apple TV Amazon Channel"), false);
  });

  it("filters Apple TV dashboard results to native Apple shows only", () => {
    const shows = [
      { tmdbId: 1, name: "Severance", providers: ["Apple TV", "Apple TV Amazon Channel"] },
      { tmdbId: 2, name: "Tulsa King", providers: ["Paramount Plus Premium", "Paramount Plus Apple TV Channel "] },
      { tmdbId: 3, name: "The Agency", providers: ["Paramount Plus Essential", "Paramount Plus Apple TV Channel "] },
      { tmdbId: 4, name: "Foundation", providers: ["Apple TV+"] },
    ];
    assert.deepEqual(
      applyFilters(shows, { provider: "Apple TV" }).map((s) => s.name),
      ["Severance", "Foundation"]
    );
    assert.deepEqual(
      applyFilters(shows, { provider: "Paramount Plus" }).map((s) => s.name),
      ["Tulsa King", "The Agency"]
    );
  });

  it("does not boost preference based on streaming service", () => {
    const settings = {
      ...DEFAULT_SETTINGS,
      preferredProviders: ["Apple TV+", "Apple TV"],
      genreBoosts: Object.fromEntries(
        Object.keys(DEFAULT_SETTINGS.genreBoosts || {}).map((key) => [key, 0])
      ),
    };
    const apple = preferenceScore(
      { name: "Severance", genres: ["Drama"], providers: ["Apple TV"], overview: "Workplace story." },
      settings
    );
    const paramount = preferenceScore(
      {
        name: "Tulsa King",
        genres: ["Drama"],
        providers: ["Paramount Plus Premium", "Paramount Plus Apple TV Channel "],
        overview: "A man builds a new life in Tulsa.",
      },
      settings
    );
    assert.equal(apple.score, paramount.score);
    assert.doesNotMatch(apple.reason, /preferred service/i);
    assert.doesNotMatch(paramount.reason, /preferred service/i);
  });
});

describe("curateWatchProviders", () => {
  const agencyProviders = [
    "fuboTV",
    "Paramount Plus Premium",
    "Paramount Plus Essential",
    "Paramount Plus Apple TV Channel ",
    "Paramount+ Amazon Channel",
    "Paramount+ Roku Premium Channel",
    "Spectrum On Demand",
  ];
  const lionessProviders = [
    "Amazon Prime Video",
    "fuboTV",
    "Paramount Plus Premium",
    "Paramount Plus Essential",
    "Paramount Plus Apple TV Channel ",
    "Paramount+ Amazon Channel",
    "Paramount+ Roku Premium Channel",
    "Spectrum On Demand",
    "Amazon Prime Video with Ads",
    "The Roku Channel",
  ];

  it("promotes Paramount+ over fuboTV for The Agency", () => {
    assert.deepEqual(
      curateWatchProviders(agencyProviders, { networks: ["Paramount+", "Paramount+ with Showtime"] }),
      ["Paramount+"]
    );
  });

  it("drops Prime storefront when Paramount+ is the home (Lioness)", () => {
    assert.deepEqual(
      curateWatchProviders(lionessProviders, { networks: ["Paramount+"] }),
      ["Paramount+"]
    );
  });

  it("keeps Prime Video for Prime originals and still drops live TV", () => {
    assert.deepEqual(
      curateWatchProviders(["fuboTV", "Amazon Prime Video", "The Roku Channel"], {
        networks: ["Amazon Prime Video"],
      }),
      ["Amazon Prime Video"]
    );
    assert.deepEqual(
      curateWatchProviders([
        "Amazon Prime Video",
        "Amazon Prime Video with Ads",
        "Amazon Prime Video Free with Ads",
      ]),
      ["Amazon Prime Video"]
    );
  });

  it("keeps Prime alongside Netflix when both are listed homes", () => {
    assert.deepEqual(
      curateWatchProviders(["Amazon Prime Video", "Netflix", "fuboTV"]),
      ["Netflix", "Amazon Prime Video"]
    );
  });

  it("keeps live aggregators for broadcast-only titles", () => {
    assert.deepEqual(
      curateWatchProviders(["fuboTV", "YouTube TV"], { networks: ["CBS"] }),
      ["fuboTV", "YouTube TV"]
    );
  });

  it("injects the TMDB network when Prime/Fubo are the only listed storefronts", () => {
    assert.deepEqual(
      curateWatchProviders(["Amazon Prime Video", "fuboTV"], { networks: ["Paramount+"] }),
      ["Paramount+"]
    );
  });

  it("does not treat Paramount Network as Paramount+", () => {
    assert.deepEqual(
      curateWatchProviders(["fuboTV"], { networks: ["Paramount Network"] }),
      ["fuboTV"]
    );
  });

  it("fills missing network and curated providers on show objects", () => {
    const show = curateShowProviders({
      name: "The Agency",
      providers: agencyProviders,
      networks: ["Paramount+", "Paramount+ with Showtime"],
    });
    assert.equal(show.network, "Paramount+");
    assert.deepEqual(show.providers, ["Paramount+"]);
  });

  it("still matches Paramount filter after curation", () => {
    const shows = [
      curateShowProviders({
        tmdbId: 1,
        name: "Lioness",
        providers: lionessProviders,
        networks: ["Paramount+"],
      }),
      curateShowProviders({
        tmdbId: 2,
        name: "The Boys",
        providers: ["Amazon Prime Video", "fuboTV"],
        networks: ["Amazon Prime Video"],
      }),
    ];
    assert.deepEqual(
      applyFilters(shows, { provider: "Paramount Plus" }).map((s) => s.name),
      ["Lioness"]
    );
    assert.deepEqual(
      applyFilters(shows, { provider: "Prime Video" }).map((s) => s.name),
      ["The Boys"]
    );
  });
});

describe("sidebar discovery filters", () => {
  it("applies provider without hide-watched so history stays visible", () => {
    const lists = [
      { name: "The Agency", providers: ["Paramount+"], watchStatus: "want" },
      { name: "Lioness", providers: ["Paramount+"], watchStatus: "watched" },
      { name: "The Boys", providers: ["Amazon Prime Video"], watchStatus: "want" },
    ];
    const query = { provider: "Paramount Plus", hideWatched: "1" };
    assert.deepEqual(
      applyFilters(lists, discoveryFilters(query)).map((s) => s.name),
      ["The Agency", "Lioness"]
    );
    assert.deepEqual(
      applyFilters(lists, query).map((s) => s.name),
      ["The Agency"]
    );
  });
});
