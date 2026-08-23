"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  titleToRtSlug,
  slugCandidates,
  parseRtPage,
  pageMatchesShow,
  enrichWithRt,
} = require("../lib/sources/rt");

describe("RT scrape parsing", () => {
  it("slugifies titles for /tv/ URLs", () => {
    assert.equal(titleToRtSlug("Ted Lasso"), "ted_lasso");
    assert.equal(titleToRtSlug("House of the Dragon"), "house_of_the_dragon");
    assert.equal(titleToRtSlug("Your Friends & Neighbors"), "your_friends_and_neighbors");
  });

  it("prefers title_year slug before bare title for namesake disambiguation", () => {
    assert.deepEqual(
      slugCandidates({ name: "The Boys", firstAirDate: "2019-07-25" }),
      ["the_boys_2019", "the_boys"]
    );
    assert.deepEqual(slugCandidates({ name: "The Boys" }), ["the_boys"]);
  });

  it("rejects RT pages whose premiere year does not match the show", () => {
    const show = { name: "The Boys", firstAirDate: "2019-07-25" };
    assert.equal(pageMatchesShow(show, { pageYear: 1993 }), false);
    assert.equal(pageMatchesShow(show, { pageYear: 2019 }), true);
    assert.equal(pageMatchesShow(show, { pageYear: 2018 }), true);
    assert.equal(
      pageMatchesShow(show, { pageYear: null }),
      false,
      "stale cache without pageYear must not match a dated show"
    );
  });

  it("reads Tomatometer and page year from JSON-LD", () => {
    const html = `
      <script type="application/ld+json">${JSON.stringify({
        "@type": "TVSeries",
        name: "The Boys (2019)",
        dateCreated: "2019-07-26",
        aggregateRating: {
          "@type": "AggregateRating",
          name: "Tomatometer",
          ratingValue: "93",
          bestRating: "100",
        },
      })}</script>
      <script>"audienceScore":{"score":"86","ratingCount":1000}</script>
    `;
    const parsed = parseRtPage(html);
    assert.equal(parsed.rtScore, 93);
    assert.equal(parsed.rtAudienceScore, 86);
    assert.equal(parsed.pageYear, 2019);
    assert.equal(parsed.via, "ld+json");
    assert.equal(parsed.ok, true);
  });

  it("prefers criticsScore block and ignores audience-only JSON-LD", () => {
    const html = `
      <script type="application/ld+json">${JSON.stringify({
        aggregateRating: {
          name: "AudienceScore",
          ratingValue: "92",
        },
      })}</script>
      "criticsScore":{"likedCount":10,"notLikedCount":1,"ratingCount":11,"score":"88","title":"Avg. Tomatometer"}
      "audienceScore":{"score":"92","scoreType":"ALL"}
    `;
    const parsed = parseRtPage(html);
    assert.equal(parsed.rtScore, 88);
    assert.equal(parsed.rtAudienceScore, 92);
    assert.equal(parsed.via, "criticsScore");
  });

  it("does not treat audience-only aggregateRating as Tomatometer", () => {
    const html = `
      <script type="application/ld+json">${JSON.stringify({
        aggregateRating: {
          name: "AudienceScore",
          ratingValue: "92",
        },
      })}</script>
      "criticsScore":{"likedCount":0,"notLikedCount":0,"ratingCount":0,"title":"Avg. Tomatometer"}
      "audienceScore":{"score":"92"}
    `;
    const parsed = parseRtPage(html);
    assert.equal(parsed.rtScore, null);
    assert.equal(parsed.rtAudienceScore, 92);
  });

  it("merges scraped RT onto shows without wiping OMDb fallback", () => {
    const shows = enrichWithRt(
      [
        { tmdbId: 1, name: "A", rtScore: 70 },
        { tmdbId: 2, name: "B", rtScore: null },
      ],
      {
        "2": {
          rtScore: 91,
          rtAudienceScore: 80,
          rtUrl: "https://www.rottentomatoes.com/tv/b",
          rtSlug: "b",
        },
      }
    );
    assert.equal(shows[0].rtScore, 70);
    assert.equal(shows[1].rtScore, 91);
    assert.equal(shows[1].rtUrl, "https://www.rottentomatoes.com/tv/b");
  });
});
