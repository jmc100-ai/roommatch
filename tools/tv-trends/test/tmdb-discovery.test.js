"use strict";

const { describe, it, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const {
  buildDiscoveryRequests,
  candidatePriority,
  getEnrichConcurrency,
  getEnrichLimit,
  selectCandidatesForEnrichment,
  shouldPrefilterCandidate,
} = require("../lib/sources/tmdb");

const ORIGINAL_LIMIT = process.env.TV_TRENDS_ENRICH_LIMIT;
const ORIGINAL_CONCURRENCY = process.env.TV_TRENDS_ENRICH_CONCURRENCY;

afterEach(() => {
  if (ORIGINAL_LIMIT == null) delete process.env.TV_TRENDS_ENRICH_LIMIT;
  else process.env.TV_TRENDS_ENRICH_LIMIT = ORIGINAL_LIMIT;
  if (ORIGINAL_CONCURRENCY == null) delete process.env.TV_TRENDS_ENRICH_CONCURRENCY;
  else process.env.TV_TRENDS_ENRICH_CONCURRENCY = ORIGINAL_CONCURRENCY;
});

describe("TMDB systemic discovery", () => {
  it("builds deep editorial, quality, returning, and provider surfaces", () => {
    const jobs = buildDiscoveryRequests([8, 350, 640], "US", Date.UTC(2026, 6, 18));
    const surfaces = new Set(jobs.map((job) => job.surface));
    assert.ok(surfaces.has("airing_today"));
    assert.ok(surfaces.has("on_the_air"));
    assert.ok(surfaces.has("quality_votes"));
    assert.ok(surfaces.has("quality_rating"));
    assert.ok(surfaces.has("returning"));
    assert.ok(surfaces.has("provider_top"));
    assert.ok(surfaces.has("provider_quality"));
    assert.ok(jobs.some((job) => job.path === "/tv/airing_today" && job.params.page === 10));
    assert.ok(
      jobs.some(
        (job) =>
          job.surface === "returning" &&
          job.params.with_status === "0|2" &&
          job.params["air_date.gte"]
      )
    );
    assert.ok(
      jobs.some(
        (job) =>
          job.surface === "quality_rating" &&
          job.params.sort_by === "vote_average.desc" &&
          job.params["vote_count.gte"] >= 200
      )
    );
    assert.equal(
      jobs.some((job) => Object.hasOwn(job.params, "with_original_language")),
      false
    );
  });

  it("reads and bounds enrichment settings from the environment", () => {
    delete process.env.TV_TRENDS_ENRICH_LIMIT;
    delete process.env.TV_TRENDS_ENRICH_CONCURRENCY;
    assert.equal(getEnrichLimit(), 1800);
    assert.equal(getEnrichConcurrency(), 8);
    process.env.TV_TRENDS_ENRICH_LIMIT = "1175";
    process.env.TV_TRENDS_ENRICH_CONCURRENCY = "99";
    assert.equal(getEnrichLimit(), 1175);
    assert.equal(getEnrichConcurrency(), 12);
  });

  it("prefilters only definite list-level excluded genres", () => {
    assert.equal(shouldPrefilterCandidate({ genre_ids: [16, 18] }), true);
    assert.equal(shouldPrefilterCandidate({ genre_ids: [10764] }), true);
    assert.equal(shouldPrefilterCandidate({ genre_ids: [80, 18] }), false);
    assert.equal(
      shouldPrefilterCandidate(
        { genre_ids: [18], first_air_date: "2010-01-01", fromQuality: true },
        Date.UTC(2026, 6, 18)
      ),
      true
    );
    assert.equal(
      shouldPrefilterCandidate(
        { genre_ids: [18], first_air_date: "2010-01-01", fromReturning: true },
        Date.UTC(2026, 6, 18)
      ),
      false
    );
    assert.equal(
      shouldPrefilterCandidate({ favorite: true, genre_ids: [16] }),
      false
    );
  });

  it("prioritizes corroborated, airing, provider, and quality candidates", () => {
    const plain = {
      first_air_date: "2025-01-01",
      popularity: 20,
      vote_average: 7.2,
      vote_count: 300,
      surfaceCount: 1,
    };
    const corroborated = {
      ...plain,
      surfaceCount: 5,
      fromProvider: true,
      fromAiring: true,
      fromQuality: true,
    };
    assert.ok(candidatePriority(corroborated) > candidatePriority(plain) + 80);
  });

  it("reports prefilter and cap drops exactly", () => {
    const candidates = [
      { id: 1, favorite: true, genre_ids: [16] },
      { id: 2, genre_ids: [16] },
      { id: 3, genre_ids: [18], surfaceCount: 3 },
      { id: 4, genre_ids: [80], surfaceCount: 2 },
      { id: 5, genre_ids: [9648], surfaceCount: 1 },
    ];
    const result = selectCandidatesForEnrichment(candidates, 2, Date.UTC(2026, 6, 18));
    assert.equal(result.diagnostics.candidateCount, 5);
    assert.equal(result.diagnostics.qualifiedCandidateCount, 4);
    assert.equal(result.diagnostics.prefilteredCount, 1);
    assert.equal(result.diagnostics.enrichedCount, 3);
    assert.equal(result.diagnostics.enrichmentLimit, 2);
    assert.equal(result.diagnostics.droppedByLimit, 1);
    assert.equal(result.selected[0].id, 1);
  });
});
