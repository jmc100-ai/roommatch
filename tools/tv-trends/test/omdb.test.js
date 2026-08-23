"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  parseOmdbResponse,
  isHardOmdbFalse,
  softMissNote,
} = require("../lib/sources/omdb");

describe("OMDb parsing", () => {
  it("extracts IMDb, Metascore, and Rotten Tomatoes ratings", () => {
    const parsed = parseOmdbResponse({
      Response: "True",
      imdbRating: "8.4",
      imdbVotes: "123,456",
      Metascore: "78",
      Ratings: [
        { Source: "Internet Movie Database", Value: "8.4/10" },
        { Source: "Rotten Tomatoes", Value: "84%" },
      ],
    });

    assert.deepEqual(parsed, {
      imdbRating: 8.4,
      imdbVotes: 123456,
      metascore: 78,
      rtScore: 84,
    });
  });

  it("returns null for an OMDb not-found response", () => {
    assert.equal(
      parseOmdbResponse({ Response: "False", Error: "Incorrect IMDb ID." }),
      null
    );
  });

  it("treats missing-title Response:False as soft, not hard", () => {
    assert.equal(
      isHardOmdbFalse({ Response: "False", Error: "Incorrect IMDb ID." }),
      false
    );
    assert.equal(
      isHardOmdbFalse({ Response: "False", Error: "Movie not found!" }),
      false
    );
    assert.equal(
      isHardOmdbFalse({ Response: "False", Error: "Error getting data." }),
      false
    );
  });

  it("treats rate-limit / auth Response:False as hard", () => {
    assert.equal(
      isHardOmdbFalse({ Response: "False", Error: "Request limit reached!" }),
      true
    );
    assert.equal(
      isHardOmdbFalse({ Response: "False", Error: "Invalid API key!" }),
      true
    );
  });

  it("formats a soft-miss note for the connections panel", () => {
    assert.equal(softMissNote(0), null);
    assert.equal(softMissNote(1), "1 title had no OMDb match");
    assert.equal(softMissNote(12), "12 titles had no OMDb match");
  });
});
