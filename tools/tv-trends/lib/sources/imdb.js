"use strict";

const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const readline = require("readline");
const { DATA_DIR, ensureDataDir } = require("../config");

const RATINGS_URL = "https://datasets.imdbws.com/title.ratings.tsv.gz";
const CACHE_FILE = path.join(DATA_DIR, "imdb-ratings.tsv.gz");
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

async function ensureRatingsFile(force = false) {
  ensureDataDir();
  if (!force && fs.existsSync(CACHE_FILE)) {
    const age = Date.now() - fs.statSync(CACHE_FILE).mtimeMs;
    if (age < MAX_AGE_MS) return CACHE_FILE;
  }
  const res = await fetch(RATINGS_URL, { signal: AbortSignal.timeout(120000) });
  if (!res.ok) throw new Error(`IMDb dataset download failed: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const tmp = `${CACHE_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, buf);
  fs.renameSync(tmp, CACHE_FILE);
  return CACHE_FILE;
}

async function lookupRatings(imdbIds) {
  const wanted = new Set((imdbIds || []).filter(Boolean));
  if (!wanted.size) {
    return { ok: true, byId: {}, fetchedAt: new Date().toISOString(), skipped: true };
  }

  try {
    const file = await ensureRatingsFile(false);
    const byId = {};
    const stream = fs.createReadStream(file).pipe(zlib.createGunzip());
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
    let headerSkipped = false;
    let remaining = wanted.size;

    for await (const line of rl) {
      if (!headerSkipped) {
        headerSkipped = true;
        continue;
      }
      const [tconst, averageRating, numVotes] = line.split("\t");
      if (!wanted.has(tconst)) continue;
      byId[tconst] = {
        rating: Number(averageRating) || null,
        votes: Number(numVotes) || 0,
      };
      remaining -= 1;
      if (remaining <= 0) {
        rl.close();
        stream.destroy();
        break;
      }
    }

    return {
      ok: true,
      byId,
      fetchedAt: new Date().toISOString(),
      fileMtime: fs.statSync(file).mtime.toISOString(),
    };
  } catch (err) {
    return {
      ok: false,
      error: err.message,
      byId: {},
      fetchedAt: new Date().toISOString(),
    };
  }
}

module.exports = {
  ensureRatingsFile,
  lookupRatings,
  RATINGS_URL,
};
