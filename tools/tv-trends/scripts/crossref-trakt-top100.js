"use strict";

const fs = require("fs");
const path = require("path");

const ranked = require("../data/ranked.json");
const trakt = require("../data/_trakt-trending-filtered.json");
const shows = ranked.shows || [];

const byTmdb = new Map();
const byImdb = new Map();
const byName = new Map();
for (const s of shows) {
  if (s.tmdbId != null) byTmdb.set(String(s.tmdbId), s);
  if (s.imdbId) byImdb.set(s.imdbId, s);
  byName.set(
    String(s.name || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim(),
    s
  );
}

function findOurs(row) {
  const ids = row.show?.ids || {};
  if (ids.tmdb != null && byTmdb.has(String(ids.tmdb))) return byTmdb.get(String(ids.tmdb));
  if (ids.imdb && byImdb.has(ids.imdb)) return byImdb.get(ids.imdb);
  const key = String(row.show?.title || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  return byName.get(key) || null;
}

const rows = trakt.map((row, i) => {
  const ours = findOurs(row);
  return {
    traktRank: i + 1,
    title: row.show.title,
    year: row.show.year,
    watchers: row.watchers,
    tmdb: row.show.ids?.tmdb ?? null,
    imdb: row.show.ids?.imdb ?? null,
    inCatalog: !!ours,
    ourRank: ours?.rank ?? null,
    ourScore: ours?.rankScore ?? null,
    ourName: ours?.name ?? null,
    inTop100: ours ? ours.rank <= 100 : false,
    watchStatus: ours?.watchStatus || null,
    providers: ours?.providers || [],
    genres: ours?.genres || [],
    isAnimation: !!ours?.isAnimation,
    excludeReason: !ours
      ? "missing"
      : ours.rank <= 100
        ? null
        : "below_top_100",
  };
});

const topTrakt = rows.slice(0, 50);
const notInTop100 = topTrakt.filter((r) => !r.inTop100);
const missing = notInTop100.filter((r) => !r.inCatalog);
const buried = notInTop100.filter((r) => r.inCatalog);

console.log(`Trakt filtered trending: ${rows.length}`);
console.log(`Our catalog size: ${shows.length}`);
console.log(`\n=== Trakt Top 50 NOT in our Top 100 (${notInTop100.length}) ===\n`);

console.log("--- In catalog but ranked >100 ---");
for (const r of buried) {
  console.log(
    `Trakt #${String(r.traktRank).padStart(2)}  ${r.watchers}w  ${r.title} (${r.year})  →  our #${r.ourRank}  [${(r.providers || []).slice(0, 2).join("/") || "no-prov"}] ${r.watchStatus && r.watchStatus !== "none" ? r.watchStatus : ""}`
  );
}

console.log("\n--- Missing from catalog entirely ---");
for (const r of missing) {
  console.log(
    `Trakt #${String(r.traktRank).padStart(2)}  ${r.watchers}w  ${r.title} (${r.year})  tmdb=${r.tmdb}`
  );
}

console.log("\n=== Trakt Top 25 coverage ===");
const t25 = rows.slice(0, 25);
console.log(
  `in top100: ${t25.filter((r) => r.inTop100).length}/25 | buried: ${t25.filter((r) => r.inCatalog && !r.inTop100).length} | missing: ${t25.filter((r) => !r.inCatalog).length}`
);

const out = {
  fetchedNote: "Trakt /shows/trending?years=2020-2029&ratings=69-100",
  comparedAt: new Date().toISOString(),
  traktCount: rows.length,
  top50NotInOurTop100: notInTop100,
  buried,
  missing,
};
fs.writeFileSync(
  path.join(__dirname, "..", "data", "trakt-vs-top100.json"),
  JSON.stringify(out, null, 2)
);
console.log("\nWrote data/trakt-vs-top100.json");
