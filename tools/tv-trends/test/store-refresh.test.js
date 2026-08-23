"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const os = require("os");

// Point the data dir at a temp folder BEFORE requiring config/store so tests
// never touch the live data/ folder (this previously clobbered real rankings).
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tv-trends-"));
process.env.TV_TRENDS_DATA_DIR = tmp;
process.env.TV_TRENDS_MOCK = "1";

const store = require("../lib/store");

describe("persistence + refresh", () => {
  it("writes to the temp data dir, not the live one", () => {
    store.setWatchState(123456, "want");
    assert.ok(fs.existsSync(path.join(tmp, "watch-state.json")));
    store.setWatchState(123456, "none");
  });

  it("saves and loads watch state", () => {
    store.setWatchState(999001, "watching", {
      name: "Saved Show",
      posterUrl: "https://image.example/poster.jpg",
      providers: ["Example+"],
      releaseState: "releasing",
      nextEpisodeDate: "2026-07-21",
    });
    const st = store.getWatchState();
    assert.equal(st["999001"].status, "watching");
    assert.equal(st["999001"].name, "Saved Show");
    assert.deepEqual(st["999001"].providers, ["Example+"]);
    store.setWatchState(999001, "want");
    assert.equal(store.getWatchState()["999001"].name, "Saved Show");
    store.setWatchState(999001, "none");
    assert.equal(store.getWatchState()["999001"], undefined);
  });

  it("persists season progress independently from show status", () => {
    store.setSeasonProgress(999002, [2, 1, 2, 99], 3, {
      name: "Season Test",
      totalSeasons: 4,
    });
    let entry = store.getWatchState()["999002"];
    assert.deepEqual(entry.seasonsWatched, [1, 2]);
    assert.equal(entry.currentSeason, 3);
    assert.equal(entry.status, undefined);

    store.setWatchState(999002, "watching");
    store.setWatchState(999002, "none");
    assert.equal(
      store.getWatchState()["999002"],
      undefined,
      "clearing status without a reaction removes the season-only row"
    );

    store.setSeasonProgress(999002, [1, 2], 3, { totalSeasons: 4, name: "Season Test" });
    store.setShowReaction(999002, "like", { name: "Season Test" });
    store.setWatchState(999002, "watching");
    store.setWatchState(999002, "none");
    entry = store.getWatchState()["999002"];
    assert.equal(entry.reaction, "like");
    assert.equal(entry.seasonsWatched, undefined, "clearing status also clears season fields");
    assert.equal(entry.currentSeason, undefined);

    store.setSeasonProgress(999002, [1, 3], 3, { totalSeasons: 4 });
    entry = store.getWatchState()["999002"];
    assert.deepEqual(entry.seasonsWatched, [1], "current season cannot also be watched");
    assert.equal(entry.currentSeason, 3);

    store.setSeasonProgress(999002, [], null);
    store.setShowReaction(999002, "none");
    assert.equal(store.getWatchState()["999002"], undefined);
  });

  it("computes lastComplete without marking an airing or upcoming season", () => {
    assert.equal(
      store.lastCompleteSeason({
        releaseState: "releasing",
        seasonNumber: 3,
        nextSeasonNumber: 3,
        lastAiredSeasonNumber: 3,
        totalSeasons: 3,
      }),
      2
    );
    assert.equal(
      store.lastCompleteSeason({
        releaseState: "current_season_complete",
        seasonNumber: 2,
        nextSeasonNumber: 3,
        lastAiredSeasonNumber: 2,
        totalSeasons: 3,
      }),
      2
    );
    assert.equal(
      store.lastCompleteSeason({
        releaseState: "series_ended",
        lastAiredSeasonNumber: 5,
        totalSeasons: 5,
      }),
      5
    );
    assert.equal(
      store.lastCompleteSeason({
        releaseState: "upcoming",
        seasonNumber: 1,
        totalSeasons: 1,
      }),
      null
    );
    assert.equal(
      store.lastCompleteSeason({
        releaseState: "releasing",
        seasonNumber: 1,
        nextSeasonNumber: 1,
        totalSeasons: 1,
      }),
      null
    );
  });

  it("fills watched seasons through lastComplete on new Watched marks", () => {
    store.setWatchState(999003, "watched", {
      name: "Mid Run",
      releaseState: "releasing",
      seasonNumber: 3,
      nextSeasonNumber: 3,
      lastAiredSeasonNumber: 3,
      totalSeasons: 3,
    });
    let entry = store.getWatchState()["999003"];
    assert.deepEqual(entry.seasonsWatched, [1, 2]);
    assert.equal(entry.currentSeason, undefined);

    store.setWatchState(999003, "none");
    store.setSeasonProgress(999003, [], null);

    store.setWatchState(999004, "watched", {
      name: "Ended Show",
      releaseState: "series_ended",
      lastAiredSeasonNumber: 4,
      totalSeasons: 4,
    });
    entry = store.getWatchState()["999004"];
    assert.deepEqual(entry.seasonsWatched, [1, 2, 3, 4]);
    store.setWatchState(999004, "none");
  });

  it("lazily backfills legacy watched rows without overwriting edited seasons", () => {
    const all = store.getWatchState();
    all["999005"] = {
      status: "watched",
      name: "Legacy HotD",
      releaseState: "releasing",
      seasonNumber: 3,
      nextSeasonNumber: 3,
      lastAiredSeasonNumber: 2,
      totalSeasons: 3,
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    all["999006"] = {
      status: "watched",
      name: "User Edited",
      seasonsWatched: [1],
      releaseState: "series_ended",
      totalSeasons: 4,
      lastAiredSeasonNumber: 4,
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    store.writeJson("watch-state.json", all);

    store.hydrateWatchStateMetadata([
      {
        tmdbId: 999005,
        name: "Legacy HotD",
        releaseState: "releasing",
        seasonNumber: 3,
        nextSeasonNumber: 3,
        lastAiredSeasonNumber: 2,
        totalSeasons: 3,
      },
      {
        tmdbId: 999006,
        name: "User Edited",
        releaseState: "series_ended",
        totalSeasons: 4,
        lastAiredSeasonNumber: 4,
      },
    ]);

    assert.deepEqual(store.getWatchState()["999005"].seasonsWatched, [1, 2]);
    assert.deepEqual(store.getWatchState()["999006"].seasonsWatched, [1], "edited seasons must stick");
    store.setWatchState(999005, "none");
    store.setSeasonProgress(999005, [], null);
    store.setWatchState(999006, "none");
    store.setSeasonProgress(999006, [], null);
  });

  it("sets Want/Watching currentSeason defaults without inventing finished seasons", () => {
    store.setWatchState(999007, "want", { name: "Want Show", totalSeasons: 3 });
    assert.equal(store.getWatchState()["999007"].currentSeason, 1);
    assert.equal(store.getWatchState()["999007"].seasonsWatched, undefined);

    store.setWatchState(999007, "watching", { name: "Want Show", totalSeasons: 3 });
    assert.equal(store.getWatchState()["999007"].currentSeason, 1);
    assert.equal(store.getWatchState()["999007"].seasonsWatched, undefined);

    store.setWatchState(999007, "want", { name: "Want Show", totalSeasons: 3 });
    store.setSeasonProgress(999007, [1, 2], null, { totalSeasons: 3 });
    store.setWatchState(999007, "watching", { name: "Want Show", totalSeasons: 3 });
    assert.equal(store.getWatchState()["999007"].currentSeason, 3);

    store.setWatchState(999007, "not_for_us");
    assert.equal(store.getWatchState()["999007"].seasonsWatched, undefined);
    assert.equal(store.getWatchState()["999007"].currentSeason, undefined);
    store.setWatchState(999007, "none");
  });

  it("persists learning metadata and hydrates old entries safely", () => {
    store.setWatchState(999101, "watched", {
      name: "Taste Show",
      overview: "A space mystery.",
      genres: ["Sci-Fi & Fantasy", "Mystery"],
      providers: ["Apple TV+"],
      network: "Apple TV+",
      imdbRating: 8.4,
      imdbVotes: 12000,
      tmdbRating: 8.1,
      tmdbVotes: 900,
      totalSeasons: 2,
      isProcedural: false,
      inferredTags: ["space", "conspiracy"],
    });
    let entry = store.getWatchState()["999101"];
    assert.equal(entry.overview, "A space mystery.");
    assert.deepEqual(entry.genres, ["Sci-Fi & Fantasy", "Mystery"]);
    assert.equal(entry.imdbRating, 8.4);
    const markedAt = entry.updatedAt;

    store.hydrateWatchStateMetadata([{
      tmdbId: 999101,
      overview: "A richer space mystery synopsis.",
      genres: ["Sci-Fi & Fantasy"],
      providers: ["Apple TV+"],
      tmdbRating: 8.2,
      tmdbVotes: 1000,
    }]);
    entry = store.getWatchState()["999101"];
    assert.equal(entry.overview, "A richer space mystery synopsis.");
    assert.equal(entry.updatedAt, markedAt, "hydration must not turn old history into a new mark");
    store.setWatchState(999101, "none");
  });

  it("resets taste with a cutoff without deleting watch history", () => {
    store.setWatchState(999102, "watched", { name: "Keep History", genres: ["Drama"] });
    const state = store.resetTasteProfile();
    assert.ok(state.resetAt);
    assert.equal(store.getWatchState()["999102"].status, "watched");
    assert.equal(store.getTasteProfileState().resetAt, state.resetAt);
    store.setWatchState(999102, "none");
  });

  it("persists reactions independently from watch status", () => {
    store.setShowReaction(999201, "love", {
      name: "Loved Show",
      genres: ["Sci-Fi & Fantasy"],
      overview: "A space opera.",
    });
    let entry = store.getWatchState()["999201"];
    assert.equal(entry.reaction, "love");
    assert.ok(entry.reactionUpdatedAt);
    assert.equal(entry.status, undefined);

    store.setWatchState(999201, "watched", { name: "Loved Show" });
    entry = store.getWatchState()["999201"];
    assert.equal(entry.status, "watched");
    assert.equal(entry.reaction, "love");

    store.setWatchState(999201, "none");
    entry = store.getWatchState()["999201"];
    assert.ok(entry, "reaction-only entry must remain after clearing watch status");
    assert.equal(entry.reaction, "love");
    assert.equal(entry.status, undefined);

    store.setShowReaction(999201, "none");
    assert.equal(store.getWatchState()["999201"], undefined);
  });

  it("ignores reactions older than a taste reset cutoff", () => {
    store.setShowReaction(999202, "dislike", {
      name: "Old Reaction",
      genres: ["Reality"],
      overview: "A dating competition.",
    });
    const all = store.getWatchState();
    all["999202"].reactionUpdatedAt = "2026-07-01T12:00:00.000Z";
    store.writeJson("watch-state.json", all);
    store.writeJson("taste-profile-state.json", { resetAt: "2026-07-05T12:00:00.000Z" });

    const { buildTasteProfile } = require("../lib/taste-profile");
    const profile = buildTasteProfile(
      store.getWatchState(),
      null,
      store.getTasteProfileState()
    );
    assert.equal(profile.usefulMarks, 0);
    store.setShowReaction(999202, "none");
  });

  it("appends new watch marks and persists reordered lists", () => {
    store.setWatchState(991001, "want", { name: "First" });
    store.setWatchState(991002, "want", { name: "Second" });
    store.setWatchState(991003, "want", { name: "Third" });

    let state = store.getWatchState();
    assert.deepEqual(
      ["991001", "991002", "991003"].map((id) => state[id].sortIndex),
      [0, 1, 2]
    );

    store.reorderWatchState("want", [991003, 991001, 991002]);
    state = store.getWatchState();
    assert.deepEqual(
      ["991003", "991001", "991002"].map((id) => state[id].sortIndex),
      [0, 1, 2]
    );

    store.setWatchState(991001, "watching");
    store.setWatchState(991001, "want");
    state = store.getWatchState();
    assert.equal(state["991001"].sortIndex, 3);

    [991001, 991002, 991003].forEach((id) => store.setWatchState(id, "none"));
  });

  it("persists always-include favorites", () => {
    const saved = store.saveFavorites([
      { tmdbId: 93740, name: "Foundation" },
      { name: "Silo" },
    ]);
    assert.deepEqual(store.getFavorites(), saved);
    assert.equal(saved[0].tmdbId, 93740);
  });

  it("persists partial editable genre boosts while retaining defaults", () => {
    const saved = store.saveSettings({ genreBoosts: { Western: 27 } });
    assert.equal(saved.genreBoosts.Western, 27);
    assert.equal(store.getSettings().genreBoosts.Thriller, 18);
    store.saveSettings({ genreBoosts: { Western: 18 } });
  });

  it("migrates legacy 0–2 genreBoost multipliers to absolute points", () => {
    const legacy = {
      genreBoosts: {
        Western: 1.5,
        "Sci-Fi & Fantasy": 1.3,
        Drama: 1,
        Thriller: 1,
      },
    };
    fs.writeFileSync(path.join(tmp, "settings.json"), JSON.stringify(legacy), "utf8");
    const settings = store.getSettings();
    assert.equal(settings.genreBoosts.Western, 27);
    assert.equal(settings.genreBoosts["Sci-Fi & Fantasy"], 23.4);
    assert.equal(settings.genreBoosts.Drama, 8);
    assert.equal(settings.genreBoosts.Thriller, 18);
    assert.equal(settings.boostGenres, undefined);
  });

  it("merges favorite seeds ahead of discovered candidates", () => {
    const { mergeFavoriteCandidates } = require("../lib/sources/tmdb");
    const merged = mergeFavoriteCandidates(
      [{ id: 1, name: "Trending", listHits: 4, popularity: 100 }],
      [{ tmdbId: 93740, name: "Foundation" }]
    );
    assert.equal(merged[0].id, 93740);
    assert.equal(merged[0].favorite, true);
    assert.equal(merged.filter((candidate) => candidate.id === 93740).length, 1);
  });

  it("runs mock refresh and ranks shows", async () => {
    const { runRefresh, getDashboardPayload } = require("../lib/refresh");
    const payload = await runRefresh({ mock: true });
    assert.ok(payload.shows.length >= 3);
    assert.equal(payload.mock, true);
    assert.ok(payload.shows[0].rankScore >= payload.shows[payload.shows.length - 1].rankScore);
    const dash = getDashboardPayload();
    assert.ok(dash.shows.length);
    assert.ok(dash.sources.tmdb.ok);
  });

  it("mergeShows attaches imdb + trakt", () => {
    const { mergeShows } = require("../lib/refresh");
    const merged = mergeShows(
      [{ tmdbId: 1, name: "Severance", imdbId: "tt1" }],
      { byTmdbId: { "1": { score: 10, lists: 2, watchers: 5, plays: 1, excerpts: [], links: [] } }, byImdbId: {}, byName: {} },
      { tt1: { rating: 8.7, votes: 1000 } }
    );
    assert.equal(merged[0].imdbRating, 8.7);
    assert.equal(merged[0].trakt.lists, 2);
  });

  it("uses OMDb ratings only when the IMDb dataset is missing them", () => {
    const { enrichWithOmdb } = require("../lib/refresh");
    const enriched = enrichWithOmdb(
      [
        { imdbId: "tt1", imdbRating: 8.7, imdbVotes: 1000 },
        { imdbId: "tt2", imdbRating: null, imdbVotes: 0 },
      ],
      {
        tt1: { imdbRating: 4.2, imdbVotes: 5, rtScore: 90, metascore: 80 },
        tt2: { imdbRating: 7.5, imdbVotes: 500, rtScore: 75, metascore: 70 },
      }
    );
    assert.equal(enriched[0].imdbRating, 8.7);
    assert.equal(enriched[0].imdbVotes, 1000);
    assert.equal(enriched[0].rtScore, 90);
    assert.equal(enriched[1].imdbRating, 7.5);
    assert.equal(enriched[1].imdbVotes, 500);
    assert.equal(enriched[1].metascore, 70);
  });
});
