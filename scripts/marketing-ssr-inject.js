/**
 * Crawlable SSR helpers for marketing HTML (AdSense / Googlebot).
 * Injects hotel-pick text into empty data-preset blocks and company footer links.
 */
const fs = require("fs");
const path = require("path");
const { GENERATED } = require("./marketing-paths");

let _presetCache = null;
let _staySlugMap = null;

function staySlugToHotel() {
  if (_staySlugMap) return _staySlugMap;
  _staySlugMap = new Map();
  for (const r of GENERATED.staysRoutes || []) {
    const slug = String(r.path || "").replace(/^\/stays\//, "");
    if (slug && r.hotelId) {
      _staySlugMap.set(slug, { hotelId: r.hotelId, city: r.city || "Mexico City" });
    }
  }
  return _staySlugMap;
}

/**
 * On indexable guides, rewrite /stays/{slug} → /hotel/{id}?city=…
 * so crawlers are not funneled into thin noindex stay landings.
 */
function rewriteStaysLinksToHotels(html) {
  if (!html || !/\/stays\//i.test(html)) return html;
  const map = staySlugToHotel();
  return html
    .replace(
      /\s*<a class="mhotel-link" href="(?:__ORIGIN__|https:\/\/www\.travelbyvibe\.com)\/stays\/[^"]+">SEO stay page →<\/a>/gi,
      ""
    )
    .replace(
      /(https:\/\/www\.travelbyvibe\.com|__ORIGIN__)\/stays\/([a-z0-9-]+)/gi,
      (full, origin, slug) => {
        const hit = map.get(slug);
        if (!hit) return full;
        const q = encodeURIComponent(hit.city);
        return `${origin}/hotel/${encodeURIComponent(hit.hotelId)}?city=${q}`;
      }
    );
}

function loadMarketingHotelPresets() {
  if (_presetCache) return _presetCache;
  try {
    const fp = path.join(__dirname, "..", "client", "marketing", "marketing-hotels.json");
    _presetCache = JSON.parse(fs.readFileSync(fp, "utf8"));
  } catch {
    _presetCache = {};
  }
  return _presetCache;
}

function hotelsForPreset(all, preset, tier, sub) {
  if (!preset || !all[preset]) return [];
  const node = all[preset];
  if (tier && node[tier] && Array.isArray(node[tier])) return node[tier];
  if (sub && node[sub] && Array.isArray(node[sub])) return node[sub];
  if (Array.isArray(node)) return node;
  if (node && typeof node === "object") {
    return [].concat(...Object.values(node).filter(Array.isArray));
  }
  return [];
}

function escapeHtml(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Fill empty [data-preset] containers with a crawlable hotel list.
 * marketing.js still replaces the DOM when JS runs.
 */
function injectMarketingHotelPicks(html) {
  if (!html || !/data-preset=/i.test(html)) return html;
  const all = loadMarketingHotelPresets();
  return html.replace(
    /<div\b([^>]*\bdata-preset=(["'])([^"']+)\2[^>]*)>\s*<\/div>/gi,
    (full, attrs, _q, preset) => {
      const tierM = /\bdata-tier=(["'])([^"']*)\1/i.exec(attrs);
      const subM = /\bdata-sub=(["'])([^"']*)\1/i.exec(attrs);
      const cityM = /\bdata-city=(["'])([^"']*)\1/i.exec(attrs);
      const hotels = hotelsForPreset(all, preset, tierM && tierM[2], subM && subM[2]);
      if (!hotels.length) return full;
      const city = (cityM && cityM[2]) || "Mexico City";
      const cityQ = encodeURIComponent(city);
      const items = hotels
        .slice(0, 8)
        .map((h) => {
          const name = escapeHtml(h.fallbackName || h.id || "Hotel");
          const tag = h.tag ? ` — ${escapeHtml(h.tag)}` : "";
          const hid = encodeURIComponent(h.id || "");
          const href = hid
            ? `/hotel/${hid}?city=${cityQ}&amp;utm_source=travelbyvibe&amp;utm_medium=landing&amp;utm_campaign=ssr_hotel_pick`
            : `/?city=${cityQ}&amp;utm_source=travelbyvibe&amp;utm_medium=landing&amp;utm_campaign=ssr_hotel_pick`;
          return `<li><a href="${href}">${name}</a>${tag}</li>`;
        })
        .join("");
      return `<div${attrs}><ul class="mhotel-ssr" data-ssr="1">${items}</ul></div>`;
    }
  );
}

/** Ensure About / How / Contact appear in marketing footers (existing baked HTML). */
function injectMarketingCompanyLinks(html) {
  if (!html) return html;
  let out = html;
  if (!/href="(?:__ORIGIN__)?\/about"/i.test(out)) {
    const links =
      '<li><a href="__ORIGIN__/about">About</a></li>\n' +
      '            <li><a href="__ORIGIN__/how-it-works">How it works</a></li>\n' +
      '            <li><a href="__ORIGIN__/contact">Contact</a></li>\n' +
      "            ";
    if (/href="__ORIGIN__\/privacy"/i.test(out)) {
      out = out.replace(/<li><a href="__ORIGIN__\/privacy">Privacy<\/a><\/li>/i, links + "$&");
    } else if (/href="\/privacy"/i.test(out)) {
      out = out.replace(
        /<li><a href="\/privacy">Privacy<\/a><\/li>/i,
        '<li><a href="/about">About</a></li>\n' +
          '            <li><a href="/how-it-works">How it works</a></li>\n' +
          '            <li><a href="/contact">Contact</a></li>\n' +
          "            $&"
      );
    }
  } else if (!/href="(?:__ORIGIN__)?\/contact"/i.test(out)) {
    if (/href="__ORIGIN__\/privacy"/i.test(out)) {
      out = out.replace(
        /<li><a href="__ORIGIN__\/privacy">Privacy<\/a><\/li>/i,
        '<li><a href="__ORIGIN__/contact">Contact</a></li>\n            $&'
      );
    }
  }
  // Affiliate / partner disclosure once in marketing footers.
  if (!/may earn a commission/i.test(out) && /mfoot-credits/i.test(out)) {
    out = out.replace(
      /(<p class="mfoot-credits">)([\s\S]*?)(<\/p>)/i,
      "$1$2 TravelByVibe Editors publish neighborhood guides using our visual hotel index — no paid placements. We may earn a commission when you book via our partner (Nuitée / LiteAPI).$3"
    );
  }
  return out;
}

module.exports = {
  injectMarketingHotelPicks,
  injectMarketingCompanyLinks,
  rewriteStaysLinksToHotels,
  loadMarketingHotelPresets,
};
