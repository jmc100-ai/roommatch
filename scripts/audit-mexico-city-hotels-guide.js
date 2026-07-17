#!/usr/bin/env node
/**
 * Focused audit for the Mexico City "best hotels" editorial guide.
 * Usage:
 *   node scripts/audit-mexico-city-hotels-guide.js
 *   node scripts/audit-mexico-city-hotels-guide.js --url=http://localhost:3000/mexico-city-hotels
 */
const fs = require("fs");
const path = require("path");
const http = require("http");
const https = require("https");

const ROOT = path.join(__dirname, "..");
const PAGE = path.join(ROOT, "client", "marketing", "mexico-city-hotels.html");
const MANIFEST = path.join(ROOT, "client", "marketing", "stays-manifest.json");
const ROUTES = path.join(ROOT, "scripts", "marketing-routes-generated.json");

const errors = [];
const warnings = [];

function fail(msg) {
  errors.push(msg);
}
function warn(msg) {
  warnings.push(msg);
}

function extractAttr(html, attr) {
  const re = new RegExp(`${attr}="([^"]*)"`, "g");
  const out = [];
  let m;
  while ((m = re.exec(html))) out.push(m[1]);
  return out;
}

function fetchUrl(url) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith("https") ? https : http;
    const req = lib.get(url, { headers: { Accept: "text/html" } }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on("error", reject);
    req.setTimeout(20000, () => {
      req.destroy(new Error("timeout"));
    });
  });
}

function auditHtml(html, label) {
  if (!html.includes("<title>15 Best Hotels in Mexico City for 2026, Ranked by Vibe | TravelByVibe</title>")) {
    fail(`${label}: missing expected <title>`);
  }
  if (!/<h1>\s*Best Hotels in Mexico City\s*<\/h1>/.test(html)) {
    fail(`${label}: missing exact-match H1`);
  }
  if (!html.includes('rel="canonical"') || !html.includes("/mexico-city-hotels")) {
    fail(`${label}: missing canonical to /mexico-city-hotels`);
  }
  if (!html.includes('data-editorial-byline="TravelByVibe Editors"')) {
    fail(`${label}: missing TravelByVibe Editors byline`);
  }
  if (!html.includes('datetime="2026-07-17"') && !html.includes("Updated July")) {
    fail(`${label}: missing update date`);
  }
  if (!html.includes("Our methodology") && !html.includes('id="methodology"')) {
    fail(`${label}: missing methodology section`);
  }

  const ranks = extractAttr(html, "data-rank");
  const names = extractAttr(html, "data-hotel-name");
  const slugs = extractAttr(html, "data-stay-slug");
  const ids = extractAttr(html, "data-hotel-id");

  if (ranks.length !== 15) fail(`${label}: expected 15 data-rank items, got ${ranks.length}`);
  if (names.length !== 15) fail(`${label}: expected 15 data-hotel-name items, got ${names.length}`);
  if (slugs.length !== 15) fail(`${label}: expected 15 data-stay-slug items, got ${slugs.length}`);
  if (new Set(ranks).size !== ranks.length) fail(`${label}: duplicate data-rank values`);
  if (new Set(slugs).size !== slugs.length) fail(`${label}: duplicate stay slugs`);
  if (new Set(ids).size !== ids.length) fail(`${label}: duplicate hotel ids`);
  for (let i = 0; i < ranks.length; i++) {
    if (String(ranks[i]) !== String(i + 1)) fail(`${label}: rank order broken at index ${i} (got ${ranks[i]})`);
  }

  const scripts = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => {
    try {
      return JSON.parse(m[1]);
    } catch {
      return null;
    }
  }).filter(Boolean);

  const itemList = scripts.find((s) => s["@type"] === "ItemList");
  if (!itemList) {
    fail(`${label}: missing ItemList JSON-LD`);
  } else {
    const els = itemList.itemListElement || [];
    if (els.length !== 15) fail(`${label}: ItemList has ${els.length} items, expected 15`);
    if (itemList.numberOfItems !== 15) fail(`${label}: ItemList.numberOfItems !== 15`);
    const blob = JSON.stringify(itemList);
    if (blob.includes("aggregateRating")) fail(`${label}: ItemList must not include aggregateRating`);
    for (let i = 0; i < Math.min(15, els.length); i++) {
      const el = els[i];
      const hotel = el.item || {};
      if (el.position !== i + 1) fail(`${label}: ItemList position ${el.position} != ${i + 1}`);
      if (hotel.name !== names[i]) fail(`${label}: ItemList name mismatch at ${i + 1}: "${hotel.name}" vs "${names[i]}"`);
      const url = String(hotel.url || "");
      const expectedSlug = slugs[i];
      if (!url.includes(`/stays/${expectedSlug}`)) {
        fail(`${label}: ItemList url mismatch at ${i + 1}: ${url}`);
      }
      if (!html.includes(`href="__ORIGIN__/stays/${expectedSlug}"`) && !html.includes(`href="https://www.travelbyvibe.com/stays/${expectedSlug}"`) && !url.includes(expectedSlug)) {
        // visible link check below uses slug list
      }
    }
  }

  for (const slug of slugs) {
    if (!html.includes(`/stays/${slug}`)) fail(`${label}: visible HTML missing /stays/${slug}`);
  }

  // Guide page itself should not hard-code aggregateRating
  if (/aggregateRating/.test(html) && scripts.some((s) => s["@type"] === "ItemList" && JSON.stringify(s).includes("aggregateRating"))) {
    fail(`${label}: guide ItemList includes aggregateRating`);
  }

  return { names, slugs, ids };
}

function auditManifest(slugs) {
  const manifest = JSON.parse(fs.readFileSync(MANIFEST, "utf8"));
  const routes = JSON.parse(fs.readFileSync(ROUTES, "utf8"));
  const slugSet = new Set([
    ...Object.values(manifest.slugByHotelId || {}),
    ...(manifest.hotels || []).map((h) => h.slug),
    ...(routes.staysRoutes || []).map((r) => (r.path || "").replace(/^\/stays\//, "")),
  ]);
  for (const slug of slugs) {
    if (!slugSet.has(slug)) fail(`stay slug not in manifest/routes: ${slug}`);
    const file = path.join(ROOT, "client", "marketing", "stays", `${slug}.html`);
    if (!fs.existsSync(file)) fail(`missing stay HTML file: stays/${slug}.html`);
  }
}

async function main() {
  const urlArg = process.argv.find((a) => a.startsWith("--url="));
  const url = urlArg ? urlArg.slice("--url=".length) : null;

  const fileHtml = fs.readFileSync(PAGE, "utf8");
  const { slugs } = auditHtml(fileHtml, "file");
  auditManifest(slugs);

  if (fileHtml.includes("__ORIGIN__") === false) {
    warn("file has no __ORIGIN__ placeholders (unexpected for source HTML)");
  }

  if (url) {
    const res = await fetchUrl(url);
    if (res.status !== 200) fail(`HTTP ${res.status} for ${url}`);
    if (String(res.body).includes("__ORIGIN__")) fail(`server-rendered HTML still contains __ORIGIN__`);
    const robots = String(res.headers["x-robots-tag"] || "");
    if (robots && /noindex/i.test(robots)) fail(`X-Robots-Tag contains noindex: ${robots}`);
    auditHtml(res.body, "http");
    if (!res.body.includes("https://www.travelbyvibe.com/mexico-city-hotels") && !res.body.includes('rel="canonical"')) {
      warn("could not confirm absolute canonical in live HTML");
    }
  }

  if (warnings.length) {
    console.log("Warnings:");
    for (const w of warnings) console.log("  -", w);
  }
  if (errors.length) {
    console.error("FAIL: mexico-city-hotels guide audit");
    for (const e of errors) console.error("  -", e);
    process.exit(1);
  }
  console.log("OK: mexico-city-hotels guide audit passed" + (url ? ` (file + ${url})` : " (file)"));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
