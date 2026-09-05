#!/usr/bin/env node
/**
 * Write sitemap index + marketing/stays XML sitemaps and HTML sitemap.
 * Run after adding marketing routes: node scripts/build-sitemap.js
 */
const fs = require("fs");
const path = require("path");
const { sitemapPaths, staysSitemapPaths, allMarketingRoutes } = require("./marketing-paths");

const ORIGIN = (
  process.env.SITE_PUBLIC_ORIGIN ||
  process.env.BETA_BASE_URL ||
  "https://www.travelbyvibe.com"
).replace(/\/$/, "");

const CLIENT = path.join(__dirname, "..", "client");
const lastmod = new Date().toISOString().slice(0, 10);

function urlEntry(loc, changefreq, priority) {
  return `  <url><loc>${loc}</loc><lastmod>${lastmod}</lastmod><changefreq>${changefreq}</changefreq><priority>${priority}</priority></url>`;
}

function writeUrlset(fileName, entries) {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries.join("\n")}
</urlset>
`;
  const out = path.join(CLIENT, fileName);
  fs.writeFileSync(out, xml, "utf8");
  return out;
}

const allPaths = sitemapPaths();
const stayMx = staysSitemapPaths("Mexico City");
const stayParis = staysSitemapPaths("Paris");
const stayLondon = staysSitemapPaths("London");
const stayTokyo = staysSitemapPaths("Tokyo");
const marketingOnly = allPaths.filter((p) => !p.startsWith("/stays/"));

// AdSense / quality: keep crawl focus on hubs + guides. Thin /stays/ landings are
// noindexed at serve time and intentionally omitted from sitemap index + legacy sitemap.
const coreEntries = [
  urlEntry(`${ORIGIN}/`, "weekly", "1.0"),
  ...marketingOnly.map((p) => urlEntry(`${ORIGIN}${p}`, "weekly", p === "/sitemap" ? "0.5" : "0.85")),
  urlEntry(`${ORIGIN}/about`, "monthly", "0.6"),
  urlEntry(`${ORIGIN}/how-it-works`, "monthly", "0.6"),
  urlEntry(`${ORIGIN}/contact`, "monthly", "0.5"),
  urlEntry(`${ORIGIN}/privacy`, "monthly", "0.4"),
  urlEntry(`${ORIGIN}/terms`, "monthly", "0.4"),
];

const stayMxEntries = stayMx.map((p) => urlEntry(`${ORIGIN}${p}`, "monthly", "0.7"));
const stayParisEntries = stayParis.map((p) => urlEntry(`${ORIGIN}${p}`, "monthly", "0.7"));
const stayLondonEntries = stayLondon.map((p) => urlEntry(`${ORIGIN}${p}`, "monthly", "0.7"));

const stayTokyoEntries = stayTokyo.map((p) => urlEntry(`${ORIGIN}${p}`, "monthly", "0.7"));

writeUrlset("sitemap-marketing.xml", coreEntries);
// Keep stay sitemap files on disk for debugging / optional re-include, but do not
// advertise them in sitemap-index (reduces mass thin-URL crawl).
if (stayMxEntries.length) writeUrlset("sitemap-stays-mexico-city.xml", stayMxEntries);
if (stayParisEntries.length) writeUrlset("sitemap-stays-paris.xml", stayParisEntries);
if (stayLondonEntries.length) writeUrlset("sitemap-stays-london.xml", stayLondonEntries);
if (stayTokyoEntries.length) writeUrlset("sitemap-stays-tokyo.xml", stayTokyoEntries);

const sitemapFiles = ["sitemap-marketing.xml"];

const indexXml = `<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${sitemapFiles
  .map((f) => `  <sitemap><loc>${ORIGIN}/${f}</loc><lastmod>${lastmod}</lastmod></sitemap>`)
  .join("\n")}
</sitemapindex>
`;

fs.writeFileSync(path.join(CLIENT, "sitemap-index.xml"), indexXml, "utf8");

// Legacy single file — marketing + company pages only (no thin stays).
writeUrlset("sitemap.xml", coreEntries);

console.log(
  `Sitemaps: marketing=${coreEntries.length} urls (stays omitted from index), stays on disk MX=${stayMx.length} Paris=${stayParis.length} London=${stayLondon.length} Tokyo=${stayTokyo.length}`
);

// HTML sitemap for humans + crawl discovery (editorial guides only — no thin vibe/stays).
function routesByCity() {
  const groups = { hub: [], Paris: [], "Mexico City": [], London: [], Tokyo: [] };
  const seen = new Set();
  for (const r of allMarketingRoutes()) {
    if (r.alias || seen.has(r.path) || r.path === "/sitemap") continue;
    if (r.category === "vibe") continue;
    if (String(r.path || "").startsWith("/stays/")) continue;
    seen.add(r.path);
    if (r.path === "/destinations") groups.hub.push(r);
    else if (r.city === "Paris") groups.Paris.push(r);
    else if (r.city === "Mexico City") groups["Mexico City"].push(r);
    else if (r.city === "London") groups.London.push(r);
    else if (r.city === "Tokyo") groups.Tokyo.push(r);
    else groups.hub.push(r);
  }
  return groups;
}

function linkList(routes, max = 200) {
  return routes
    .slice(0, max)
    .map((r) => `        <li><a href="__ORIGIN__${r.path}">${r.title}</a></li>`)
    .join("\n");
}

const g = routesByCity();
const htmlSitemap = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="robots" content="index,follow" />
  <title>Site Map — All TravelByVibe Destination Guides</title>
  <meta name="description" content="Site map of TravelByVibe destination guides: Paris, Mexico City, London, and Tokyo where-to-stay hubs, neighborhood comparisons, and visual hotel search." />
  <link rel="canonical" href="__ORIGIN__/sitemap" />
  <link rel="icon" href="/favicon.ico" sizes="48x48" />
  <link rel="stylesheet" href="/marketing/marketing.css" />
</head>
<body>
  <header class="mhead">
    <div class="mhead-inner">
      <a class="mbrand" href="__ORIGIN__/">
        TravelByVibe
      </a>
      <nav class="mnav" aria-label="Marketing">
        <a href="__ORIGIN__/destinations">Destinations</a>
        <a class="mcta" href="__ORIGIN__/">Open search →</a>
      </nav>
    </div>
  </header>
  <main class="wrap" style="max-width:var(--max-wide);padding-top:48px">
    <h1>Site map</h1>
    <p class="msec-lead">Editorial destination guides — where-to-stay hubs, neighborhood comparisons, and visual search landings that support our hotel search tool.</p>
    <section class="sitemap-sec">
      <h2>Hub pages</h2>
      <ul class="sitemap-list">
${linkList(g.hub)}
      </ul>
    </section>
    <section class="sitemap-sec">
      <h2>Paris guides</h2>
      <ul class="sitemap-list">
${linkList(g.Paris)}
      </ul>
    </section>
    <section class="sitemap-sec">
      <h2>Mexico City guides</h2>
      <ul class="sitemap-list">
${linkList(g["Mexico City"])}
      </ul>
    </section>
    <section class="sitemap-sec">
      <h2>London guides</h2>
      <ul class="sitemap-list">
${linkList(g.London)}
      </ul>
    </section>
    <section class="sitemap-sec">
      <h2>Tokyo guides</h2>
      <ul class="sitemap-list">
${linkList(g.Tokyo)}
      </ul>
    </section>
    <section class="sitemap-sec">
      <h2>Company</h2>
      <ul class="sitemap-list">
        <li><a href="__ORIGIN__/about">About TravelByVibe</a></li>
        <li><a href="__ORIGIN__/how-it-works">How it works</a></li>
        <li><a href="__ORIGIN__/contact">Contact</a></li>
        <li><a href="__ORIGIN__/privacy">Privacy</a></li>
        <li><a href="__ORIGIN__/terms">Terms</a></li>
      </ul>
    </section>
    <p style="margin-top:32px"><a href="__ORIGIN__/sitemap-index.xml">Sitemap index (XML)</a></p>
  </main>
</body>
</html>
`;

const htmlOut = path.join(CLIENT, "marketing", "sitemap.html");
fs.writeFileSync(htmlOut, htmlSitemap, "utf8");
console.log(`Wrote ${htmlOut}`);
