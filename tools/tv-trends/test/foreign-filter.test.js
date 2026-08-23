"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { isForeignLanguageShow } = require("../lib/foreign");
const { applyFilters } = require("../server");

describe("foreign-language classification", () => {
  it("uses original language when available", () => {
    assert.equal(isForeignLanguageShow({ originalLanguage: "de", originCountry: ["US"] }), true);
    assert.equal(isForeignLanguageShow({ originalLanguage: "en", originCountry: ["DE"] }), false);
  });

  it("conservatively falls back to origin country for older cache rows", () => {
    assert.equal(isForeignLanguageShow({ originCountry: ["KR"] }), true);
    assert.equal(isForeignLanguageShow({ originCountry: ["GB"] }), false);
    assert.equal(isForeignLanguageShow({ originCountry: [] }), false);
  });

  it("supports Foreign in the genre filter", () => {
    const shows = [
      { name: "German series", originalLanguage: "de", genres: ["Drama"] },
      { name: "British series", originalLanguage: "en", genres: ["Drama"] },
    ];
    assert.deepEqual(
      applyFilters(shows, { genre: "Foreign" }).map((show) => show.name),
      ["German series"]
    );
  });

  it("filters Foreign using originCountry when originalLanguage is missing", () => {
    // Matches production ranked.json shape before the next full refresh.
    const shows = [
      { name: "Squid Game", originCountry: ["KR"], genres: ["Drama"] },
      { name: "Dark", originCountry: ["DE"], genres: ["Drama"] },
      { name: "Severance", originCountry: ["US"], genres: ["Drama"] },
      { name: "Slow Horses", originCountry: ["GB"], genres: ["Drama"] },
    ];
    assert.deepEqual(
      applyFilters(shows, { genre: "Foreign" }).map((show) => show.name),
      ["Squid Game", "Dark"]
    );
  });
});
