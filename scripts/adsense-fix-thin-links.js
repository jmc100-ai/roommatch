/**
 * AdSense compliance: stop linking indexable guides into thin /stays/ pages.
 * - Rewrite /stays/{slug} → /hotel/{id}?city=…
 * - Strip "SEO stay page →" links
 * - Improve generic fallbackName in marketing-hotels.json from stay titles
 *
 * Run: node scripts/adsense-fix-thin-links.js
 */
const fs = require("fs");
const path = require("path");
const { GENERATED } = require("./marketing-paths");

const MARKETING_DIR = path.join(__dirname, "..", "client", "marketing");
const HOTELS_JSON = path.join(MARKETING_DIR, "marketing-hotels.json");

const slugToStay = new Map();
for (const r of GENERATED.staysRoutes || []) {
  const slug = String(r.path || "").replace(/^\/stays\//, "");
  if (slug && r.hotelId) {
    slugToStay.set(slug, {
      hotelId: r.hotelId,
      city: r.city || "Mexico City",
      title: r.title || "",
    });
  }
}

function hotelHref(hotelId, city) {
  const q = encodeURIComponent(city || "Mexico City");
  return `__ORIGIN__/hotel/${encodeURIComponent(hotelId)}?city=${q}`;
}

function rewriteHtml(html) {
  let out = html;
  // Remove secondary "SEO stay page" CTAs entirely.
  out = out.replace(
    /\s*<a class="mhotel-link" href="__ORIGIN__\/stays\/[^"]+">SEO stay page →<\/a>/gi,
    ""
  );
  // Rewrite any remaining /stays/{slug} hrefs to hotel detail pages.
  out = out.replace(
    /(__ORIGIN__|https:\/\/www\.travelbyvibe\.com)\/stays\/([a-z0-9-]+)/gi,
    (full, origin, slug) => {
      const hit = slugToStay.get(slug);
      if (!hit) return full;
      const q = encodeURIComponent(hit.city);
      const prefix = origin === "__ORIGIN__" ? "__ORIGIN__" : "https://www.travelbyvibe.com";
      return `${prefix}/hotel/${encodeURIComponent(hit.hotelId)}?city=${q}`;
    }
  );
  // Soften CTA copy that still says "See room photos" pointing at hotel page.
  out = out.replace(/>See room photos →</g, ">View hotel →<");
  return out;
}

function walkHtmlFiles(dir, out = []) {
  for (const name of fs.readdirSync(dir)) {
    const fp = path.join(dir, name);
    const st = fs.statSync(fp);
    if (st.isDirectory()) {
      if (name === "stays") continue; // leave stay files alone (already noindex)
      walkHtmlFiles(fp, out);
    } else if (name.endsWith(".html")) {
      out.push(fp);
    }
  }
  return out;
}

let rewritten = 0;
for (const fp of walkHtmlFiles(MARKETING_DIR)) {
  const before = fs.readFileSync(fp, "utf8");
  if (!/\/stays\//i.test(before) && !/SEO stay page/i.test(before)) continue;
  const after = rewriteHtml(before);
  if (after !== before) {
    fs.writeFileSync(fp, after, "utf8");
    rewritten++;
    console.log("rewrote", path.relative(MARKETING_DIR, fp));
  }
}

// Improve placeholder hotel names in marketing-hotels.json
const idToTitle = new Map();
for (const r of GENERATED.staysRoutes || []) {
  if (r.hotelId && r.title) idToTitle.set(r.hotelId, r.title);
}

function looksGeneric(name) {
  const n = String(name || "").trim();
  if (!n || n.length < 10) return true;
  if (/area hotel/i.test(n)) return true;
  if (/\b(value pick|design stay|design hotel)\b/i.test(n)) return true;
  if (/^Boutique stay\b/i.test(n)) return true;
  if (
    /^(Roma Norte|Polanco|Condesa|Juárez|Centro Histórico|Centro)\b/i.test(n) &&
    /\b(hotel|boutique|stay|pick)\b/i.test(n)
  ) {
    return true;
  }
  return false;
}

function fixNames(node) {
  if (Array.isArray(node)) {
    for (const h of node) {
      if (!h || typeof h !== "object") continue;
      const real = idToTitle.get(h.id);
      if (real && looksGeneric(h.fallbackName)) h.fallbackName = real;
    }
    return;
  }
  if (node && typeof node === "object") {
    for (const v of Object.values(node)) fixNames(v);
  }
}

if (fs.existsSync(HOTELS_JSON)) {
  const hotels = JSON.parse(fs.readFileSync(HOTELS_JSON, "utf8"));
  fixNames(hotels);
  fs.writeFileSync(HOTELS_JSON, JSON.stringify(hotels, null, 2) + "\n", "utf8");
  console.log("updated marketing-hotels.json names");
}

console.log("done. files rewritten:", rewritten, "slug map:", slugToStay.size);
