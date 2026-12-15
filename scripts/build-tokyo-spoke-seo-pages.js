#!/usr/bin/env node
/**
 * Generate Tokyo tier-3 SEO spoke pages (first-time, travel, safe areas, Shibuya Crossing).
 * Run: node scripts/build-tokyo-spoke-seo-pages.js
 */
const fs = require("fs");
const path = require("path");
const seo = require("./marketing-seo");
const { seoField } = require("./marketing-keywords");
const { searchableLabel } = require("./marketing-city-stats");

const TOKYO_COUNT = searchableLabel("Tokyo");
const OUT = path.join(__dirname, "..", "client", "marketing");
const IMG = JSON.parse(fs.readFileSync(path.join(OUT, "city-marketing-images.json"), "utf8")).tokyo;

function amp(url) {
  return String(url).replace(/&/g, "&amp;");
}

const TOKYO_HERO = amp(IMG.hero["1920"]);
const TOKYO_OG = amp(IMG.hero["1280"]);
const SHINJUKU = amp(IMG.shinjuku["960"]);
const SHIBUYA = amp(IMG.shibuya["960"]);
const GINZA = amp(IMG.ginza["960"]);
const ASAKUSA = amp(IMG.asakusa["960"]);
const UENO = amp(IMG.ueno["960"]);

function tokyoUtm(content) {
  return `__ORIGIN__/?city=Tokyo&amp;utm_source=travelbyvibe&amp;utm_medium=landing&amp;utm_campaign=tokyo_seo_2026&amp;utm_content=${content}`;
}

function tokyoHeader(utmContent) {
  return `<header class="mhead">
    <div class="mhead-inner">
      <a class="mbrand" href="__ORIGIN__/">
        <svg width="34" height="34" viewBox="0 0 36 36" fill="none" aria-hidden="true"><circle cx="18" cy="18" r="15" stroke="#c9a96e" stroke-width="1.85" opacity=".88"/><circle cx="18" cy="18" r="6.5" fill="#c9a96e"/></svg>
        TravelByVibe
      </a>
      <nav class="mnav" aria-label="Marketing">
        <a href="__ORIGIN__/tokyo-hotels">Tokyo hotels</a>
        <a href="__ORIGIN__/where-to-stay-in-tokyo">Where to stay in Tokyo</a>
        <a href="__ORIGIN__/tokyo-hotel-finder">Tokyo hotel finder</a>
        <a href="__ORIGIN__/destinations">Destinations</a>
        <a class="mcta" href="${tokyoUtm(utmContent)}">Try Tokyo →</a>
      </nav>
    </div>
  </header>`;
}

function hero({ kicker, h1, lead, image, ctaHref, ctaLabel }) {
  return `<section class="hero" style="background-image:url('${image}')">
    <div class="hero-inner">
      <p class="hero-kicker">${kicker}</p>
      <h1>${h1}</h1>
      <p class="hero-lead">${lead}</p>
      <div class="hero-cta-row"><a class="mcta" href="${ctaHref}">${ctaLabel}</a></div>
      <div class="social-proof" aria-label="Product scale">
        <span>Real room photos</span>
        <span>Neighborhood vibe matching</span>
        <span>Free to explore</span>
      </div>
    </div>
  </section>`;
}

function embedTokyo(utmContent) {
  return `<div class="embed-search">
      <h3>Find your Tokyo hotel match</h3>
      <p>Describe the room you want — rainfall shower, minimalist Japanese light, Tokyo Bay view — and we rank real Tokyo hotel photos.</p>
      <form class="embed-search-row" action="__ORIGIN__/" method="get" data-marketing-search>
        <input type="hidden" name="city" value="Tokyo" />
        <input type="hidden" name="utm_source" value="travelbyvibe" />
        <input type="hidden" name="utm_medium" value="landing" />
        <input type="hidden" name="utm_campaign" value="tokyo_seo_2026" />
        <input type="hidden" name="utm_content" value="${utmContent}" />
        <input type="search" name="q" placeholder="e.g. boutique hotel, rainfall shower, Shinjuku" aria-label="Describe your ideal room" />
        <button type="submit">Search by vibe →</button>
      </form>
    </div>
    <script>
      document.querySelectorAll('[data-marketing-search]').forEach(function(f){
        f.addEventListener('submit', function(e){
          var q = (f.querySelector('[name=q]')||{}).value;
          if (!q || !String(q).trim()) { e.preventDefault(); window.location.href = '${tokyoUtm(utmContent + "-quiz")}'; }
        });
      });
    </script>`;
}

function hotelTiers(preset, utmBase) {
  return `
      <h3 class="hotel-tier-title">Luxury picks</h3>
      <div data-preset="${preset}" data-tier="luxury" data-city="Tokyo" data-utm="${utmBase}-luxury" aria-live="polite"></div>
      <h3 class="hotel-tier-title">Boutique picks</h3>
      <div data-preset="${preset}" data-tier="boutique" data-city="Tokyo" data-utm="${utmBase}-boutique" aria-live="polite"></div>
      <h3 class="hotel-tier-title">Value picks</h3>
      <div data-preset="${preset}" data-tier="value" data-city="Tokyo" data-utm="${utmBase}-value" aria-live="polite"></div>`;
}

function writePage(file, html) {
  fs.writeFileSync(path.join(OUT, file), html, "utf8");
  console.log("wrote", file);
}

{
  const canonical = "best-area-to-stay-in-tokyo-first-time";
  const h1 = seoField(canonical, "h1", "Best Area to Stay in Tokyo for First-Time Visitors");
  writePage(
    `${canonical}.html`,
    seo.wrapPage(
      hero({
        kicker: "Tokyo · First visit",
        h1,
        lead:
          "First trip to Tokyo? <strong>Shinjuku</strong> and <strong>Shibuya</strong> are the easiest bases — walkable, central, and full of icons. <strong>Ginza</strong> suits museum-heavy days. Compare areas, then match hotels by real room photos.",
        image: SHINJUKU,
        ctaHref: tokyoUtm("tokyo-first-time-hero"),
        ctaLabel: "Find hotels that match your vibe →",
      }) +
        `<div class="wrap-wide">
    <section class="msec" style="padding-top:36px;margin-top:0;border-top:none">
      <p class="msec-kicker">Quick picks</p>
      <h2 class="msec-title">${seoField(canonical, "h2Featured", "Best Tokyo neighborhoods for first-time visitors")}</h2>
      <div class="fgrid">
        <div class="fcard"><h3>Shinjuku</h3><p>Shibuya Crossing, Shinjuku Abbey, and St James&apos;s Park — postcard Tokyo on foot.</p><p><a href="__ORIGIN__/hotels-in-shinjuku">Hotels in Shinjuku →</a></p></div>
        <div class="fcard"><h3>Shibuya</h3><p>Shibuya nightlife theatre, street performers, and buzzy pedestrian streets — the default first-timer pick.</p><p><a href="__ORIGIN__/hotels-in-shibuya">Hotels in Shibuya →</a></p></div>
        <div class="fcard"><h3>Ginza</h3><p>V&amp;A, Natural History Museum, and refined minimalist Japanese streets near Hyde Park.</p><p><a href="__ORIGIN__/hotels-in-ginza">Hotels in Ginza →</a></p></div>
      </div>
      <p class="msec-lead" style="margin-top:20px">Still deciding? Read <a href="__ORIGIN__/shinjuku-vs-shibuya">Shinjuku vs Shibuya</a> or the full <a href="__ORIGIN__/where-to-stay-in-tokyo">where to stay in Tokyo</a> guide.</p>
    </section>
    <section class="msec">
      <p class="msec-kicker">Hotel picks</p>
      <h2 class="msec-title">${seoField(canonical, "h2Hotels", "Best Tokyo hotels for first-time visitors")}</h2>
      ${hotelTiers("tokyo-shinjuku", "tokyo-first-time-shinjuku")}
    </section>
    ${embedTokyo("tokyo-first-time-search")}
  </div>`,
      { canonical, city: "Tokyo", pageCategory: "guide", defaultOgImage: "__ORIGIN__/apple-touch-icon.png", campaign: "tokyo_seo_2026" },
      tokyoHeader("tokyo-first-time-nav"),
      "Tokyo"
    )
  );
}

{
  const canonical = "tokyo-hotels-near-shibuya-crossing";
  const h1 = seoField(canonical, "h1", "Tokyo Hotels Near Shibuya Crossing & Shinjuku");
  writePage(
    `${canonical}.html`,
    seo.wrapPage(
      hero({
        kicker: "Tokyo · Shibuya",
        h1,
        lead:
          "Hotels near <strong>Shibuya Crossing</strong> and <strong>Shinjuku</strong> put Tokyo&apos;s most iconic districts on your doorstep — neon nights, izakaya lanes, and indexed room photos you can verify before booking.",
        image: SHIBUYA,
        ctaHref: tokyoUtm("tokyo-shibuya-crossing-hero"),
        ctaLabel: "Search Shibuya rooms →",
      }) +
        `<div class="wrap-wide">
    <section class="msec" style="padding-top:36px;margin-top:0;border-top:none">
      <p class="msec-kicker">Best areas</p>
      <h2 class="msec-title">${seoField(canonical, "h2Featured", "Best areas near Shibuya Crossing")}</h2>
      <div class="nbhd-grid">
        <div class="nbhd-tile nbhd-tile--brand"><h3>Shibuya</h3><p>Closest to the scramble crossing — youth culture, fashion, and late-night energy.</p><a class="nbhd-row-cta" href="__ORIGIN__/hotels-in-shibuya">Hotels in Shibuya →</a></div>
        <div class="nbhd-tile nbhd-tile--brand"><h3>Shinjuku</h3><p>Neon towers and ramen alleys — one metro stop west of Shibuya.</p><a class="nbhd-row-cta" href="__ORIGIN__/hotels-in-shinjuku">Hotels in Shinjuku →</a></div>
        <div class="nbhd-tile nbhd-tile--brand"><h3>Ginza</h3><p>Short metro ride east — luxury shopping and polished boulevards.</p><a class="nbhd-row-cta" href="__ORIGIN__/hotels-in-ginza">Hotels in Ginza →</a></div>
      </div>
      <p class="msec-lead" style="margin-top:20px">Try visual search: <a href="__ORIGIN__/tokyo-visual-search">Tokyo hotels by room photos</a> — query <em>city view, minimalist Japanese room</em>.</p>
    </section>
    <section class="msec">
      <h2 class="msec-title">Hotel picks near Shibuya Crossing</h2>
      ${hotelTiers("tokyo-shibuya", "tokyo-shibuya-crossing-shibuya")}
    </section>
    ${embedTokyo("tokyo-shibuya-crossing-search")}
  </div>`,
      { canonical, city: "Tokyo", pageCategory: "guide", defaultOgImage: "__ORIGIN__/apple-touch-icon.png", campaign: "tokyo_seo_2026" },
      tokyoHeader("tokyo-shibuya-crossing-nav"),
      "Tokyo"
    )
  );
}

{
  const canonical = "travel-tokyo-hotels";
  const h1 = seoField(canonical, "h1", "Travel Tokyo Hotels");
  writePage(
    `${canonical}.html`,
    seo.wrapPage(
      hero({
        kicker: "Tokyo · Travel planning",
        h1,
        lead:
          `Planning <strong>travel to Tokyo</strong>? Pick a district that fits your trip, run the vibe quiz, then search <strong>${TOKYO_COUNT} Tokyo hotels</strong> by real room and bathroom photos — before you commit on a booking site.`,
        image: TOKYO_HERO,
        ctaHref: tokyoUtm("tokyo-travel-hotels-hero"),
        ctaLabel: "Find hotels that match your vibe →",
      }) +
        `<div class="wrap-wide">
    <section class="msec" style="padding-top:36px;margin-top:0;border-top:none">
      <p class="msec-kicker">Start here</p>
      <h2 class="msec-title">${seoField(canonical, "h2Featured", "How to plan travel to Tokyo hotels")}</h2>
      <div class="how-row">
        <article class="how-card"><div class="how-txt"><span class="how-num">1</span><h3>Pick your neighborhood</h3><p>Shinjuku and Shibuya for first trips; Ginza for museums; Asakusa for boutique calm. Read <a href="__ORIGIN__/where-to-stay-in-tokyo">where to stay in Tokyo</a>.</p></div></article>
        <article class="how-card"><div class="how-txt"><span class="how-num">2</span><h3>Shape your vibe</h3><p>Our wizard captures trip pace, must-haves, and room mood — sleek, cozy, minimalist Japanese, or design-forward.</p></div></article>
        <article class="how-card"><div class="how-txt"><span class="how-num">3</span><h3>See real rooms</h3><p>Describe rainfall shower, bright suite, or Tokyo Bay view. We rank hotels whose indexed photos match.</p></div></article>
      </div>
    </section>
    <section class="msec">
      <h2 class="msec-title">${seoField(canonical, "h2Neighborhoods", "Travel Tokyo hotels by neighborhood")}</h2>
      <nav class="hub-links" aria-label="Tokyo hotel neighborhoods">
        <a href="__ORIGIN__/hotels-in-shinjuku">Hotels in Shinjuku</a>
        <a href="__ORIGIN__/hotels-in-shibuya">Hotels in Shibuya</a>
        <a href="__ORIGIN__/hotels-in-ginza">Hotels in Ginza</a>
        <a href="__ORIGIN__/hotels-in-asakusa">Hotels in Asakusa</a>
        <a href="__ORIGIN__/hotels-in-akihabara">Hotels in Akihabara</a>
      </nav>
    </section>
    <section class="msec">
      <h2 class="msec-title">${seoField(canonical, "h2Hotels", "Best Tokyo hotels for travellers")}</h2>
      ${hotelTiers("tokyo-shibuya", "tokyo-travel-covent")}
    </section>
    ${embedTokyo("tokyo-travel-hotels-search")}
  </div>`,
      { canonical, city: "Tokyo", pageCategory: "guide", defaultOgImage: "__ORIGIN__/apple-touch-icon.png", campaign: "tokyo_seo_2026" },
      tokyoHeader("tokyo-travel-hotels-nav"),
      "Tokyo"
    )
  );
}

{
  const canonical = "safe-neighborhoods-tokyo";
  const h1 = seoField(canonical, "h1", "Best Areas to Stay in Tokyo for Tourists");
  writePage(
    `${canonical}.html`,
    seo.wrapPage(
      hero({
        kicker: "Tokyo · Visitor areas",
        h1,
        lead:
          "<strong>Shinjuku</strong>, <strong>Shibuya</strong>, <strong>Ginza</strong>, and <strong>Asakusa</strong> are the most common tourist hotel districts in Tokyo — walkable, well served, and familiar to international visitors. Pick your vibe, then see real room photos.",
        image: ASAKUSA,
        ctaHref: tokyoUtm("tokyo-safe-hero"),
        ctaLabel: "Find hotels by vibe →",
      }) +
        `<div class="wrap-wide">
    <section class="msec" style="padding-top:36px;margin-top:0;border-top:none">
      <p class="msec-kicker">Visitor districts</p>
      <h2 class="msec-title">${seoField(canonical, "h2Featured", "Best Tokyo neighborhoods for visitors")}</h2>
      <div class="fgrid">
        <div class="fcard"><h3>Shinjuku</h3><p>Icons, parks, and river walks — the postcard Tokyo most first-timers expect.</p><p><a href="__ORIGIN__/hotels-in-shinjuku">Hotels in Shinjuku →</a></p></div>
        <div class="fcard"><h3>Shibuya</h3><p>Central, flat, and theatre-dense — lively without needing a car.</p><p><a href="__ORIGIN__/hotels-in-shibuya">Hotels in Shibuya →</a></p></div>
        <div class="fcard"><h3>Ginza</h3><p>Museum mornings and refined minimalist Japanese streets near Hyde Park.</p><p><a href="__ORIGIN__/hotels-in-ginza">Hotels in Ginza →</a></p></div>
        <div class="fcard"><h3>Asakusa</h3><p>Upscale village calm on Asakusa High Street — minutes from Oxford Street.</p><p><a href="__ORIGIN__/hotels-in-asakusa">Hotels in Asakusa →</a></p></div>
      </div>
      <p class="msec-lead" style="margin-top:20px">Compare: <a href="__ORIGIN__/shinjuku-vs-shibuya">Shinjuku vs Shibuya</a> · <a href="__ORIGIN__/where-to-stay-in-tokyo">Where to stay in Tokyo</a></p>
    </section>
    <section class="msec">
      <h2 class="msec-title">${seoField(canonical, "h2Hotels", "Best hotels in visitor-friendly Tokyo neighborhoods")}</h2>
      ${hotelTiers("tokyo-shinjuku", "tokyo-safe-shinjuku")}
    </section>
    ${embedTokyo("tokyo-safe-search")}
  </div>`,
      { canonical, city: "Tokyo", pageCategory: "guide", defaultOgImage: "__ORIGIN__/apple-touch-icon.png", campaign: "tokyo_seo_2026" },
      tokyoHeader("tokyo-safe-nav"),
      "Tokyo"
    )
  );
}

console.log("Done — 4 Tokyo spoke pages.");
