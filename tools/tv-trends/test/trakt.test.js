"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  collectTrakt,
  lookupTrakt,
  ingestList,
  normalizeTitle,
  emptyBucket,
} = require("../lib/sources/trakt");

describe("trakt source", () => {
  it("indexes trending rows by tmdb id and title", () => {
    const index = { byTmdbId: {}, byImdbId: {}, byName: {} };
    ingestList(
      index,
      [
        {
          watchers: 120,
          show: {
            title: "Severance",
            ids: { tmdb: 95396, imdb: "tt11280740", slug: "severance" },
          },
        },
      ],
      "trending"
    );
    const hit = lookupTrakt(index, { tmdbId: 95396, name: "Severance" });
    assert.ok(hit.score > 0);
    assert.equal(hit.watchers, 120);
    assert.equal(hit.lists, 1);
    assert.ok(hit.links[0].includes("trakt.tv/shows/severance"));
    assert.equal(normalizeTitle("Andor"), "andor");
    assert.deepEqual(emptyBucket().lists, 0);
  });

  it("reports missing client id without throwing", async () => {
    const result = await collectTrakt("");
    assert.equal(result.ok, false);
    assert.match(result.error, /TRAKT_CLIENT_ID/);
  });
});
