"use strict";

/**
 * Cross-ref RT "Most popular" TV browse via /cnapi/browse pagination vs ranked.json.
 * Usage: node scripts/crossref-rt-popular.js [--max=500]
 */

const fs = require("fs");
const path = require("path");

const RT_BROWSE =
  "https://www.rottentomatoes.com/browse/tv_series_browse/sort:popular";
const CNAPI_BASE =
  "https://www.rottentomatoes.com/cnapi/browse/tv_series_browse/sort:popular";
const RANKED_PATH = path.join(__dirname, "..", "data", "ranked.json");
const OUT_DIR = path.join(__dirname, "..", "data");
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

const maxTitles = (() => {
  const arg = process.argv.find((a) => a.startsWith("--max="));
  return arg ? Number(arg.slice(6)) || 500 : 500;
})();

function normalizeTitle(name) {
  return String(name || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/&/g, " and ")
    .replace(/^#+/, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function bestMatch(rtName, byNorm, byLoose) {
  const key = normalizeTitle(rtName);
  if (!key || key.length < 2) return null;
  if (byNorm.has(key)) return { show: byNorm.get(key), how: "exact" };

  const stripped = key
    .replace(/^\d+\s+/, "")
    .replace(/\b(19|20)\d{2}\b/g, "")
    .trim();
  if (stripped && byNorm.has(stripped)) {
    return { show: byNorm.get(stripped), how: "stripped" };
  }

  if (key.length >= 4) {
    let best = null;
    for (const [norm, show] of byLoose) {
      if (!(norm.includes(key) || key.includes(norm))) continue;
      const shorter = Math.min(norm.length, key.length);
      const longer = Math.max(norm.length, key.length);
      const ratio = shorter / longer;
      if (ratio < 0.85) continue;
      if (!best || ratio > best.ratio) best = { show, how: "fuzzy", ratio };
    }
    if (best) return best;
  }
  return null;
}

async function fetchPage(after) {
  const url = after
    ? `${CNAPI_BASE}?after=${encodeURIComponent(after)}`
    : CNAPI_BASE;
  const res = await fetch(url, {
    headers: {
      "User-Agent": UA,
      Accept: "application/json",
      "Accept-Language": "en-US,en;q=0.9",
      Referer: RT_BROWSE,
    },
  });
  if (!res.ok) throw new Error(`${url} -> ${res.status}`);
  const json = await res.json();
  const list = json?.grid?.list || [];
  const pageInfo = json?.pageInfo || json?.grid?.pageInfo || null;
  const titles = list.map((item, idx) => ({
    name: String(item.title || "").trim(),
    href: item.mediaUrl || "",
    criticsScore: item?.criticsScore?.score ?? null,
    audienceScore: item?.audienceScore?.score ?? null,
    position: after ? null : idx + 1,
  }));
  return { titles, pageInfo, url };
}

async function main() {
  const ordered = [];
  const seen = new Set();
  let after = null;
  let pages = 0;
  let stagnant = 0;

  while (ordered.length < maxTitles && pages < 40) {
    const page = await fetchPage(after);
    pages += 1;
    if (pages === 1) {
      fs.writeFileSync(
        path.join(OUT_DIR, "_rt-cnapi-sample.json"),
        JSON.stringify(
          { pageInfo: page.pageInfo, first10: page.titles.slice(0, 10) },
          null,
          2
        ),
        "utf8"
      );
    }
    let added = 0;
    for (const row of page.titles) {
      const key = normalizeTitle(row.name);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      ordered.push({ ...row, rtIndex: ordered.length + 1 });
      added += 1;
    }
    console.log(
      `Page ${pages}: +${added} (total ${ordered.length}) end=${page.pageInfo?.endCursor} hasNext=${page.pageInfo?.hasNextPage}`
    );
    if (!added) {
      stagnant += 1;
      if (stagnant >= 2) break;
    } else {
      stagnant = 0;
    }
    if (!page.pageInfo?.hasNextPage || !page.pageInfo?.endCursor) break;
    // Detect A-Z dump takeover: if we suddenly get many "$" / "#" only titles after popular head
    after = page.pageInfo.endCursor;
    await new Promise((r) => setTimeout(r, 150));
  }

  // Cap analysis to first N that look like the popular lane (stop once A-Z symbols dominate)
  // Heuristic: popular head usually mixed titles; A-Z dump starts long runs of #/$/'/.
  let popularSlice = ordered;
  const azStart = ordered.findIndex((row, i) => {
    if (i < 20) return false;
    const head = row.name.trim()[0] || "";
    return "#$'.*.&(".includes(head) || head === "#";
  });
  // Better: find where 8 of 10 consecutive titles start with non-letter
  let takeoverAt = -1;
  for (let i = 15; i < ordered.length - 10; i++) {
    let weird = 0;
    for (let j = i; j < i + 10; j++) {
      const c = (ordered[j].name.trim()[0] || "").toLowerCase();
      if (c < "a" || c > "z") weird += 1;
    }
    if (weird >= 8) {
      takeoverAt = i;
      break;
    }
  }
  if (takeoverAt > 0) {
    popularSlice = ordered.slice(0, takeoverAt);
    console.log(
      `\nNote: A-Z catalog appears to start at RT index ${takeoverAt + 1}; analyzing first ${popularSlice.length} popular-lane titles.`
    );
  }

  const ranked = JSON.parse(fs.readFileSync(RANKED_PATH, "utf8"));
  const shows = ranked.shows || [];
  const byNorm = new Map();
  const byLoose = [];
  for (const show of shows) {
    const key = normalizeTitle(show.name);
    if (!key) continue;
    byNorm.set(key, show);
    byLoose.push([key, show]);
  }

  const matched = [];
  const missing = [];
  for (const rt of popularSlice) {
    const hit = bestMatch(rt.name, byNorm, byLoose);
    if (hit) {
      matched.push({
        rtIndex: rt.rtIndex,
        rtName: rt.name,
        ourName: hit.show.name,
        rank: hit.show.rank,
        how: hit.how,
        href: rt.href,
      });
    } else {
      missing.push({
        rtIndex: rt.rtIndex,
        rtName: rt.name,
        href: rt.href,
        criticsScore: rt.criticsScore,
        audienceScore: rt.audienceScore,
      });
    }
  }
  matched.sort((a, b) => a.rtIndex - b.rtIndex);
  missing.sort((a, b) => a.rtIndex - b.rtIndex);

  const report = {
    fetchedAt: new Date().toISOString(),
    rtUrl: RT_BROWSE,
    cnapi: CNAPI_BASE,
    note:
      "RT cnapi sort:popular paginates; after enough pages the feed drifts into full A-Z dump. Report focuses on popular-lane slice before that takeover.",
    pagesFetched: pages,
    totalFetched: ordered.length,
    popularLaneCount: popularSlice.length,
    aToZTakeoverAt: takeoverAt > 0 ? takeoverAt + 1 : null,
    matchedCount: matched.length,
    missingCount: missing.length,
    coveragePct: popularSlice.length
      ? Math.round((matched.length / popularSlice.length) * 1000) / 10
      : 0,
    missing,
    matched,
  };

  const outPath = path.join(OUT_DIR, "rt-popular-crossref.json");
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2), "utf8");
  fs.writeFileSync(
    path.join(OUT_DIR, "_rt-popular-titles.json"),
    JSON.stringify(
      popularSlice.map((r) => ({ i: r.rtIndex, name: r.name, href: r.href })),
      null,
      2
    ),
    "utf8"
  );

  console.log(
    `\nPopular-lane: matched ${matched.length}/${popularSlice.length} (${report.coveragePct}%)`
  );
  console.log(`Missing ${missing.length}`);
  console.log("Wrote", outPath);
  console.log("\n=== MISSING (true gaps vs catalog) ===");
  for (const row of missing) {
    console.log(
      `#${String(row.rtIndex).padStart(3)} ${row.rtName}${row.href ? `  ${row.href}` : ""}`
    );
  }
  console.log("\n=== MATCHED in our Top 100 ===");
  for (const row of matched.filter((m) => (m.rank ?? 9999) <= 100)) {
    console.log(
      `RT#${String(row.rtIndex).padStart(3)} → our #${String(row.rank).padStart(3)} ${row.ourName}`
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
