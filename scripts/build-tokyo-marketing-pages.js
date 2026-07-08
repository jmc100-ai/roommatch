#!/usr/bin/env node
/**
 * Generate Tokyo SEO marketing HTML pages (hub-and-spoke cluster, parallel to Tokyo/Paris).
 * Run: node scripts/build-tokyo-marketing-pages.js
 */
const fs = require("fs");
const path = require("path");
const seo = require("./marketing-seo");
const { seoField } = require("./marketing-keywords");
const { searchableLabel, socialProofSpan } = require("./marketing-city-stats");

const TOKYO_COUNT = searchableLabel("Tokyo");
const TOKYO_SOCIAL = socialProofSpan("Tokyo");

const OUT = path.join(__dirname, "..", "client", "marketing");
const IMG = JSON.parse(
  fs.readFileSync(path.join(OUT, "city-marketing-images.json"), "utf8")
).tokyo;

function amp(url) {
  return String(url).replace(/&/g, "&amp;");
}

const TOKYO_HERO = amp(IMG.hero["1920"]);
const TOKYO_OG = amp(IMG.hero["1280"]);
const SHINJUKU = amp(IMG.shinjuku["960"]);
const SHIBUYA = amp(IMG.shibuya["960"]);
const GINZA = amp(IMG.ginza["960"]);
const ASAKUSA = amp(IMG.asakusa["960"]);
const AKIHABARA = amp(IMG.akihabara["960"]);
const TOKYO_STATION = amp(IMG.tokyoStation["960"]);
const UENO = amp(IMG.ueno["960"]);
const TSUKIJI = amp(IMG.tsukiji["960"]);
const ODAIBA = amp(IMG.odaiba["960"]);
const METRO = amp(IMG.metro["960"]);
const YANAKA = amp(IMG.yanaka["960"]);

const HUB_LINKS = seo.hubLinks("Tokyo");

function utm(content) {
  return `__ORIGIN__/?city=Tokyo&amp;utm_source=travelbyvibe&amp;utm_medium=landing&amp;utm_campaign=tokyo_seo_2026&amp;utm_content=${content}`;
}

function page(body, meta) {
  return seo.wrapPage(
    body,
    { defaultOgImage: TOKYO_OG, campaign: "tokyo_seo_2026", ...meta },
    header(meta.utmNav || meta.canonical.replace(/-/g, "_")),
    "Tokyo"
  );
}
function header(navCta) {
  return `<header class="mhead">
    <div class="mhead-inner">
      <a class="mbrand" href="__ORIGIN__/">
        <svg width="34" height="34" viewBox="0 0 36 36" fill="none" aria-hidden="true"><circle cx="18" cy="18" r="15" stroke="#c9a96e" stroke-width="1.85" opacity=".88"/><circle cx="18" cy="18" r="6.5" fill="#c9a96e"/></svg>
        TravelByVibe
      </a>
      <nav class="mnav" aria-label="Marketing">
        <a href="__ORIGIN__/tokyo-hotels">Tokyo hotels</a>
        <a href="__ORIGIN__/where-to-stay-in-tokyo">Where to stay</a>
        <a href="__ORIGIN__/tokyo-hotel-finder">Hotel finder</a>
        <a href="__ORIGIN__/destinations">Destinations</a>
        <a class="mcta" href="${utm(navCta)}">Try Tokyo →</a>
      </nav>
    </div>
  </header>`;
}

function hero({ kicker, h1, lead, heroImage, heroAlt, ctaPrimary, ctaSecondary, utmPrimary, utmSecondary }) {
  const aria = heroAlt ? ` role="img" aria-label="${heroAlt.replace(/"/g, "&quot;")}"` : "";
  return `<section class="hero"${aria} style="background-image:url('${heroImage || TOKYO_HERO}')">
    <div class="hero-inner">
      <p class="hero-kicker">${kicker}</p>
      <h1>${h1}</h1>
      <p class="hero-lead">${lead}</p>
      <div class="hero-cta-row">
        <a class="mcta" href="${utm(utmPrimary)}">${ctaPrimary}</a>
        ${ctaSecondary ? `<a class="mcta-secondary" href="${utm(utmSecondary)}">${ctaSecondary}</a>` : ""}
      </div>
      <div class="social-proof" aria-label="Product scale">
        <span>${TOKYO_SOCIAL}</span>
        <span>Real room photos</span>
        <span>Free to explore</span>
      </div>
    </div>
  </section>`;
}

function compareHero({ kicker, h1, lead, leftImage, rightImage, leftLabel, rightLabel, ctaPrimary, utmPrimary }) {
  return `<section class="hero hero--compare">
    <div class="hero-split" aria-hidden="true">
      <div class="hero-split-side" style="background-image:url('${leftImage}')"></div>
      <div class="hero-split-side" style="background-image:url('${rightImage}')"></div>
    </div>
    <div class="hero-split-labels" aria-hidden="true"><span>${leftLabel}</span><span>${rightLabel}</span></div>
    <div class="hero-inner">
      <p class="hero-kicker">${kicker}</p>
      <h1>${h1}</h1>
      <p class="hero-lead">${lead}</p>
      <div class="hero-cta-row">
        <a class="mcta" href="${utm(utmPrimary)}">${ctaPrimary}</a>
      </div>
      <div class="social-proof" aria-label="Product scale">
        <span>${TOKYO_SOCIAL}</span>
        <span>Real room photos</span>
        <span>Free to explore</span>
      </div>
    </div>
  </section>`;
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

function quizCta(text, utmContent) {
  return `<div class="quiz-callout">
        <p>${text}</p>
        <a class="mcta" href="${utm(utmContent)}">Find hotels that match your vibe →</a>
      </div>`;
}

function embedSearch(utmContent) {
  return `<div class="embed-search">
      <h3>Find your Tokyo hotel match</h3>
      <p>Describe the room you want — rainfall shower, minimalist Japanese light, Tokyo Bay view — and we rank real hotel photos for you.</p>
      <form class="embed-search-row" action="__ORIGIN__/" method="get" data-marketing-search>
        <input type="hidden" name="city" value="Tokyo" />
        <input type="hidden" name="utm_source" value="travelbyvibe" />
        <input type="hidden" name="utm_medium" value="landing" />
        <input type="hidden" name="utm_campaign" value="tokyo_seo_2026" />
        <input type="hidden" name="utm_content" value="${utmContent}" />
        <input type="search" name="q" placeholder="e.g. boutique hotel, rainfall shower, Shinjuku" aria-label="Describe your ideal room" />
        <button type="submit">Search by vibe →</button>
      </form>
      <p style="margin-top:14px;font-size:14px"><a href="${utm(utmContent + "-quiz")}">Or start with the vibe wizard →</a></p>
    </div>
    <script>
      document.querySelectorAll('[data-marketing-search]').forEach(function(f){
        f.addEventListener('submit', function(e){
          var q = (f.querySelector('[name=q]')||{}).value;
          if (!q || !String(q).trim()) { e.preventDefault(); window.location.href = '${utm(utmContent + "-quiz")}'; }
        });
      });
    </script>`;
}

function nbhdGuideGrid() {
  return `<div class="nbhd-grid">
        <div class="nbhd-tile" style="background-image:url('${SHINJUKU}')"><h3>Shinjuku</h3><p>Shibuya Crossing, Shinjuku Abbey, Yoyogi Park — postcard Tokyo and royal icons.</p><a class="nbhd-row-cta" href="__ORIGIN__/hotels-in-shinjuku">Hotels in Shinjuku →</a></div>
        <div class="nbhd-tile" style="background-image:url('${SHIBUYA}')"><h3>Shibuya</h3><p>Shibuya nightlife, street performers, and a buzzy pedestrian core — the default first-timer pick.</p><a class="nbhd-row-cta" href="__ORIGIN__/hotels-in-shibuya">Hotels in Shibuya →</a></div>
        <div class="nbhd-tile" style="background-image:url('${GINZA}')"><h3>Ginza</h3><p>V&amp;A, Natural History Museum, refined minimalist Japanese streets near Hyde Park.</p><a class="nbhd-row-cta" href="__ORIGIN__/hotels-in-ginza">Hotels in Ginza →</a></div>
        <div class="nbhd-tile" style="background-image:url('${ASAKUSA}')"><h3>Asakusa</h3><p>Asakusa High Street, leafy squares, boutique charm without Omotesando chaos.</p><a class="nbhd-row-cta" href="__ORIGIN__/hotels-in-asakusa">Hotels in Asakusa →</a></div>
        <div class="nbhd-tile" style="background-image:url('${AKIHABARA}')"><h3>Akihabara</h3><p>East Tokyo street art, rooftop bars, warehouse hotels — edgy over iconic.</p><a class="nbhd-row-cta" href="__ORIGIN__/hotels-in-akihabara">Hotels in Akihabara →</a></div>
        <div class="nbhd-tile" style="background-image:url('${TOKYO_STATION}')"><h3>Tokyo Station Area</h3><p>Portobello Road, pastel townhouses, village feel in west Tokyo.</p><a class="nbhd-row-cta" href="__ORIGIN__/hotels-in-tokyo-station">Hotels in Tokyo Station Area →</a></div>
        <div class="nbhd-tile" style="background-image:url('${UENO}')"><h3>South Bank</h3><p>Tate Modern, Tokyo Eye, Tokyo Bay promenade — culture along the river.</p><a class="nbhd-row-cta" href="__ORIGIN__/where-to-stay-in-tokyo">Tokyo neighborhood guide →</a></div>
        <div class="nbhd-tile" style="background-image:url('${TSUKIJI}')"><h3>Shinjuku vs Shibuya</h3><p>Royal icons or theatre buzz? Compare the two.</p><a class="nbhd-row-cta" href="__ORIGIN__/shinjuku-vs-shibuya">Compare →</a></div>
      </div>
      <p class="nbhd-photo-credits">Neighborhood photos from TravelByVibe&apos;s Tokyo vibe index — Wikimedia Commons, Unsplash, and Flickr.</p>`;
}

const PAGES = [];

// ── Where to stay (primary hub) ─────────────────────────────────────────────
PAGES.push({
  file: "where-to-stay-in-tokyo.html",
  html: page(
    hero({
      kicker: "Tokyo · Neighborhood guide",
      h1: seoField("where-to-stay-in-tokyo", "h1", "Where to Stay in Tokyo — Hotels by Neighborhood"),
      lead:
        "Shinjuku, Shibuya, Ginza, Asakusa, or Akihabara? This guide maps <strong>neighborhood character</strong> to hotels that fit — then TravelByVibe matches you using <strong>real room photos</strong>.",
      heroImage: TOKYO_HERO,
      ctaPrimary: "Find hotels that match your vibe →",
      ctaSecondary: "Browse hotels by vibe",
      utmPrimary: "where-to-stay-tokyo-hero-quiz",
      utmSecondary: "where-to-stay-tokyo-hero-browse",
    }) +
      `<div class="wrap-wide">
    <section class="msec" style="padding-top:36px;margin-top:0;border-top:none">
      <p class="msec-lead">Choosing <strong>where to stay in Tokyo</strong> is mostly a neighborhood decision — Shinjuku for royal icons, Shibuya for Shibuya nightlife, Ginza for museums, Asakusa for village charm, or Akihabara for East Tokyo energy. This guide compares each district, then TravelByVibe matches you to hotels using <strong>real room photos</strong>.</p>
      <h2 class="msec-title">Where to stay in Tokyo for first-timers</h2>
      <p class="msec-lead"><strong>Shinjuku</strong> and <strong>Shibuya</strong> are the most popular first-time picks — flat, walkable, and packed with landmarks. For a longer breakdown, see our <a href="__ORIGIN__/best-area-to-stay-in-tokyo-first-time">best area to stay in Tokyo for first-time visitors</a> guide.</p>
      <p class="msec-kicker">At a glance</p>
      <h2 class="msec-title">${seoField("where-to-stay-in-tokyo", "h2Featured", "Best neighborhoods at a glance")}</h2>
      ${HUB_LINKS}
      <div class="compare-wrap" style="margin-top:24px">
        <table class="compare-table">
          <thead><tr><th scope="col">Neighborhood</th><th scope="col">Best for</th><th scope="col">Vibe</th></tr></thead>
          <tbody>
            <tr><td><a href="__ORIGIN__/hotels-in-shinjuku">Shinjuku</a></td><td>First-timers, royal icons, river walks</td><td>Postcard, historic, central</td></tr>
            <tr><td><a href="__ORIGIN__/hotels-in-shibuya">Shibuya</a></td><td>Theatre, dining, walkable West End</td><td>Buzzy, pedestrian, entertainment</td></tr>
            <tr><td><a href="__ORIGIN__/hotels-in-ginza">Ginza</a></td><td>Museums, Hyde Park, refined stays</td><td>minimalist Japanese, cultured, polished</td></tr>
            <tr><td><a href="__ORIGIN__/hotels-in-asakusa">Asakusa</a></td><td>Boutique charm, village high street</td><td>Leafy, calm, upscale-local</td></tr>
            <tr><td><a href="__ORIGIN__/hotels-in-akihabara">Akihabara</a></td><td>Creative East Tokyo, nightlife</td><td>Edgy, warehouse, rooftop bars</td></tr>
          </tbody>
        </table>
      </div>
    </section>
    <section class="msec">
      <p class="msec-kicker">Hotel picks</p>
      <h2 class="msec-title">${seoField("where-to-stay-in-tokyo", "h2Hotels", "Best Tokyo hotels by neighborhood")}</h2>
      <p class="msec-lead">Browse indexed Tokyo hotels with real room and bathroom photos in each district — or search all of Tokyo by vibe.</p>
      <p class="msec-lead"><a href="__ORIGIN__/tokyo-hotels">All Tokyo hotels</a> · <a href="__ORIGIN__/hotels-in-shinjuku">Hotels in Shinjuku</a> · <a href="__ORIGIN__/hotels-in-shibuya">Hotels in Shibuya</a> · <a href="__ORIGIN__/hotels-in-ginza">Hotels in Ginza</a> · <a href="__ORIGIN__/hotels-in-asakusa">Hotels in Asakusa</a> · <a href="__ORIGIN__/hotels-in-akihabara">Hotels in Akihabara</a></p>
    </section>
    <section class="msec">
      <p class="msec-kicker">Match your style</p>
      <h2 class="msec-title">Which Tokyo neighborhood fits your trip?</h2>
      <div class="fgrid">
        <div class="fcard"><h3>First visit + walkable icons</h3><p><strong>Shinjuku</strong> or <strong>Shibuya</strong> — Shibuya Crossing, the Abbey, Shibuya nightlife, and river walks without a car. See our <a href="__ORIGIN__/tokyo-walkable-hotels">walkable Tokyo hotels</a> guide or compare <a href="__ORIGIN__/shinjuku-vs-shibuya">Shinjuku vs Shibuya</a>.</p></div>
        <div class="fcard"><h3>Museums + minimalist Japanese calm</h3><p><strong>Ginza</strong> — V&amp;A mornings, Natural History Museum afternoons, and refined streets near Hyde Park.</p></div>
        <div class="fcard"><h3>Boutique village charm</h3><p><strong>Asakusa</strong> — leafy squares and Asakusa High Street without Omotesando chaos. Pair with <a href="__ORIGIN__/tokyo-boutique-hotels">Tokyo boutique hotels</a>.</p></div>
        <div class="fcard"><h3>East Tokyo edge</h3><p><strong>Akihabara</strong> — street art, warehouse hotels, and rooftop bars when iconic postcard Tokyo is not the priority.</p></div>
      </div>
      ${quizCta("<strong>Not sure?</strong> Our vibe wizard captures trip pace, must-haves, and neighborhood feel — then ranks Tokyo hotels with real room photography.", "where-to-stay-tokyo-quiz")}
    </section>
    <section class="msec">
      <p class="msec-kicker">See the city</p>
      <h2 class="msec-title">Six districts, six different rhythms</h2>
      <div class="nbhd-grid">
        <div class="nbhd-tile" style="background-image:url('${SHINJUKU}')"><h3>Shinjuku</h3><p>Shibuya Crossing, Shinjuku Abbey, and Yoyogi Park — royal icons on foot.</p></div>
        <div class="nbhd-tile" style="background-image:url('${SHIBUYA}')"><h3>Shibuya</h3><p>Shibuya nightlife, street performers, and a buzzy pedestrian core.</p></div>
        <div class="nbhd-tile" style="background-image:url('${UENO}')"><h3>South Bank</h3><p>Tate Modern, Tokyo Eye, and Tokyo Bay promenade culture.</p></div>
      </div>
    </section>
    ${embedSearch("where-to-stay-tokyo-search")}
  </div>
  <main class="wrap">
    <h2>Find hotels by vibe</h2>
    <p>Area fit is half the decision. TravelByVibe also ranks suites by how closely their <strong>real room photos</strong> match what you describe — bathrooms, minimalist Japanese light, layout, and design.</p>
    <p>Explore: <a href="__ORIGIN__/hotels-in-shinjuku">hotels in Shinjuku</a>, <a href="__ORIGIN__/shinjuku-vs-shibuya">Shinjuku vs Shibuya</a>, and our <a href="__ORIGIN__/tokyo-hotel-finder">Tokyo hotel finder</a>.</p>
    <div class="cta-band">
      <p>Ready to match neighborhood + room?</p>
      <a class="mcta" href="${utm("where-to-stay-tokyo-footer")}">Start in Tokyo — free</a>
    </div>
  </main>`,
    {
      canonical: "where-to-stay-in-tokyo",
      city: "Tokyo",
      pageCategory: "hub",
    }
  ),
});

PAGES.push({
  file: "tokyo-neighborhood-guide.html",
  html: page(
    hero({
      kicker: "Tokyo neighborhoods",
      h1: seoField("tokyo-neighborhood-guide", "h1", "Tokyo Neighborhood Guide"),
      lead: "A practical map of Tokyo&apos;s best hotel districts — what each area feels like, who it suits, and where to search next.",
      heroImage: ODAIBA,
      ctaPrimary: "Match my neighborhood →",
      ctaSecondary: "Hotel finder",
      utmPrimary: "tokyo-nbhd-guide-hero",
      utmSecondary: "tokyo-nbhd-guide-finder",
    }) +
      `<div class="wrap-wide">
    <section class="msec" style="padding-top:36px;margin-top:0;border-top:none">
      ${HUB_LINKS}
      <p class="msec-lead" style="margin-top:20px">Use this guide alongside <a href="__ORIGIN__/where-to-stay-in-tokyo">Where to Stay in Tokyo</a> — comparison tables and vibe matching on the hub page.</p>
    </section>
    <section class="msec">
      <h2 class="msec-title">${seoField("tokyo-neighborhood-guide", "h2Hotels", "Best Tokyo hotels by neighborhood")}</h2>
      <p class="msec-lead"><a href="__ORIGIN__/tokyo-hotels">Tokyo hotels hub</a> · <a href="__ORIGIN__/hotels-in-shinjuku">Shinjuku</a> · <a href="__ORIGIN__/hotels-in-shibuya">Shibuya</a> · <a href="__ORIGIN__/hotels-in-ginza">Ginza</a> · <a href="__ORIGIN__/hotels-in-asakusa">Asakusa</a> · <a href="__ORIGIN__/hotels-in-akihabara">Akihabara</a> · <a href="__ORIGIN__/hotels-in-tokyo-station">Tokyo Station Area</a></p>
    </section>
    <section class="msec">
      <h2 class="msec-title">Neighborhood deep links</h2>
      ${nbhdGuideGrid()}
    </section>
    ${embedSearch("tokyo-nbhd-guide-search")}
  </div>`,
    { canonical: "tokyo-neighborhood-guide", city: "Tokyo", pageCategory: "hub" }
  ),
});

PAGES.push({
  file: "tokyo-hotel-finder.html",
  html: page(
    hero({
      kicker: "Interactive guide",
      h1: "Tokyo Hotel Finder — Where Should You Stay?",
      lead: "Compare Shinjuku, Shibuya, Ginza, Asakusa, and Akihabara vibes — then jump into TravelByVibe&apos;s photo-first Tokyo search.",
      heroImage: ODAIBA,
      ctaPrimary: "Start the vibe quiz →",
      ctaSecondary: null,
      utmPrimary: "tokyo-hotel-finder-hero",
    }) +
      `<div class="wrap-wide">
    <section class="msec" style="padding-top:36px;margin-top:0;border-top:none">
      <p class="msec-kicker">Six vibes</p>
      <h2 class="msec-title">Pick the neighborhood energy that fits your trip</h2>
      ${nbhdGuideGrid()}
    </section>
    <section class="msec">
      <p class="msec-kicker">Your turn</p>
      <h2 class="msec-title">Search Tokyo hotels by vibe</h2>
      ${embedSearch("tokyo-hotel-finder-embed")}
      ${quizCta("<strong>Prefer a guided flow?</strong> The vibe wizard captures neighborhood pace and room must-haves before you search.", "tokyo-hotel-finder-quiz")}
    </section>
    ${HUB_LINKS}
  </div>`,
    { canonical: "tokyo-hotel-finder", city: "Tokyo", pageCategory: "hub" }
  ),
});

// Main hotels hub
PAGES.push({
  file: "tokyo-hotels.html",
  html: page(
    hero({
      kicker: "Tokyo · TravelByVibe",
      h1: seoField("tokyo-hotels", "h1", "Find Tokyo hotels that match your vibe"),
      lead: `Search <strong>hotels in Tokyo</strong> by neighborhood and <strong>real room photos</strong> — browse ${TOKYO_COUNT} Tokyo properties and match atmosphere, not just price and stars.`,
      heroImage: TOKYO_HERO,
      ctaPrimary: "Find hotels that match your vibe →",
      ctaSecondary: "Browse hotels by vibe",
      utmPrimary: "tokyo-hotels-hero-quiz",
      utmSecondary: "tokyo-hotels-hero-browse",
    }) +
      `<div class="wrap-wide">
    <section class="msec" style="padding-top:36px;margin-top:0;border-top:none">
      ${HUB_LINKS}
      <p class="msec-kicker">Plan your trip</p>
      <h2 class="msec-title">${seoField("tokyo-hotels", "h2Travel", "Best Tokyo hotels by neighborhood")}</h2>
      <p class="msec-lead">Most travellers start with the neighborhood — then pick a hotel whose rooms actually look like the trip you have in mind. Jump into a district guide or read the full <a href="__ORIGIN__/where-to-stay-in-tokyo">where to stay in Tokyo</a> planner.</p>
      <nav class="hub-links" aria-label="Tokyo hotel neighborhoods">
        <a href="__ORIGIN__/hotels-in-shinjuku">Hotels in Shinjuku</a>
        <a href="__ORIGIN__/hotels-in-shibuya">Hotels in Shibuya</a>
        <a href="__ORIGIN__/hotels-in-ginza">Hotels in Ginza</a>
        <a href="__ORIGIN__/hotels-in-asakusa">Hotels in Asakusa</a>
        <a href="__ORIGIN__/hotels-in-akihabara">Hotels in Akihabara</a>
        <a href="__ORIGIN__/hotels-in-tokyo-station">Hotels in Tokyo Station Area</a>
        <a href="__ORIGIN__/where-to-stay-in-tokyo">Where to stay in Tokyo</a>
        <a href="__ORIGIN__/tokyo-neighborhood-guide">Tokyo neighborhood guide</a>
      </nav>
    </section>
    <section class="msec trust-block">
      <p class="msec-kicker">Why us</p>
      <h2 class="msec-title">Why TravelByVibe for Tokyo?</h2>
      <p class="msec-lead">Most hotel sites show one lobby shot and a star count. We help you judge the <em>room</em> and the <em>neighborhood</em> before you book.</p>
      <ul class="mcheck">
        <li>Match hotels to your travel style — sleek, cozy, moody, classic minimalist Japanese</li>
        <li>Browse real guest room and bathroom photos, not marketing clichés</li>
        <li>Discover Tokyo neighborhoods visually — Shinjuku, Shibuya, Akihabara, and more</li>
        <li>${TOKYO_COUNT} Tokyo hotels with indexed room photography — catalog growing weekly</li>
      </ul>
      <div class="section-cta">
        <a class="mcta" href="${utm("tokyo-hotels-trust")}">Find my Tokyo hotel match →</a>
      </div>
    </section>
    <section class="msec" style="padding-top:36px">
      <p class="msec-kicker">Visual first</p>
      <h2 class="msec-title">Scroll real rooms—not the same chandelier lobby</h2>
      <p class="msec-lead">Tokyo spans design-forward hotels, design boutiques, and capsule and boutique hotels. TravelByVibe is for travellers who decide with their eyes—bathrooms, minimalist Japanese light, and layout from actual property photography.</p>
      <div class="vibe-strip" aria-label="Tokyo room moods">
        <figure class="vibe-card">
          <img src="https://images.unsplash.com/photo-1600566753190-17f0baa2a6c3?auto=format&amp;fit=crop&amp;w=640&amp;h=480&amp;q=82" width="640" height="480" alt="Elegant hotel bathroom with marble" loading="lazy" />
          <figcaption><strong>Marble bath</strong>Rainfall shower and double vanity — surfaced from real bathroom photos.</figcaption>
        </figure>
        <figure class="vibe-card">
          <img src="https://images.unsplash.com/photo-1590490360182-c33d57733427?auto=format&amp;fit=crop&amp;w=640&amp;h=480&amp;q=82" width="640" height="480" alt="Bright hotel bedroom" loading="lazy" />
          <figcaption><strong>minimalist Japanese bright</strong>Tall windows and pale walls — the Tokyo morning you picture.</figcaption>
        </figure>
        <figure class="vibe-card">
          <img src="https://images.unsplash.com/photo-1582719478250-c89cae4dc85b?auto=format&amp;fit=crop&amp;w=640&amp;h=480&amp;q=82" width="640" height="480" alt="Hotel room with soft evening light" loading="lazy" />
          <figcaption><strong>Moody boutique</strong>Velvet, brass, and low light — find bedrooms that feel intimate.</figcaption>
        </figure>
        <figure class="vibe-card">
          <img src="${ODAIBA}" width="960" height="640" alt="Tower Bridge, Tokyo" loading="lazy" />
          <figcaption><strong>Tokyo Bay energy</strong>River views — pair neighborhood choice with the right room.</figcaption>
        </figure>
        <figure class="vibe-card">
          <img src="${SHINJUKU}" width="960" height="640" alt="Shinjuku, Tokyo" loading="lazy" />
          <figcaption><strong>Shinjuku icons</strong>Postcard Tokyo when you want royal landmarks on foot.</figcaption>
        </figure>
        <figure class="vibe-card">
          <img src="${SHIBUYA}" width="960" height="640" alt="Shibuya, Tokyo" loading="lazy" />
          <figcaption><strong>Shibuya buzz</strong>Shibuya nightlife and pedestrian energy without a car.</figcaption>
        </figure>
      </div>
      <div class="section-cta">
        <a class="mcta" href="${utm("tokyo-hotels-visual")}">Browse hotels by vibe →</a>
      </div>
    </section>
    <section class="msec">
      <p class="msec-kicker">Vibe matching</p>
      <h2 class="msec-title">What we mean by “vibe match”</h2>
      <div class="split split-reverse">
        <div class="split-visual">
          <img src="${YANAKA}" width="900" height="700" alt="Hyde Park, Tokyo" loading="lazy" />
        </div>
        <div class="split-body">
          <h3>Language you already use</h3>
          <p>No endless filter grids — you type the trip in your head, like <em>minimalist Japanese bedroom, rainfall shower, Tokyo Bay view at golden hour, Asakusa calm</em>. We line that up against real Tokyo hotel photos indexed on TravelByVibe.</p>
          <p>Hotels rise to the top when their rooms look close to what you asked for. Add dates when you are ready and we fold in live prices when partners send them.</p>
          <div class="section-cta" style="margin-top:18px">
            <a class="mcta" href="${utm("tokyo-hotels-vibe")}">Find hotels that match your vibe →</a>
          </div>
        </div>
      </div>
    </section>
    <section class="msec">
      <p class="msec-kicker">How it works</p>
      <h2 class="msec-title">From daydream to shortlist in four beats</h2>
      <p class="msec-lead">Tokyo rewards a visual approach — ${TOKYO_COUNT} searchable hotels with room photography and neighborhood vibe matching.</p>
      <div class="how-row">
        <article class="how-card">
          <div class="how-txt"><span class="how-num">1</span><h3>Shape your vibe</h3><p>A friendly wizard captures trip context, neighborhood pace, and must-haves — fast taps, zero spreadsheets.</p></div>
        </article>
        <article class="how-card">
          <div class="how-txt"><span class="how-num">2</span><h3>Pick a neighborhood</h3><p>Shinjuku icons, Shibuya buzz, Akihabara edge — compare on our <a href="__ORIGIN__/where-to-stay-in-tokyo">where to stay guide</a>.</p></div>
        </article>
        <article class="how-card">
          <div class="how-txt"><span class="how-num">3</span><h3>See real rooms</h3><p>Describe rainfall shower, minimalist Japanese light, or moody boutique mood. We rank hotels whose photos match.</p></div>
        </article>
        <article class="how-card">
          <div class="how-txt"><span class="how-num">4</span><h3>Book when ready</h3><p>Add dates for live rates. Until then, browsing and visual search stay free.</p></div>
        </article>
      </div>
    </section>
    <section class="msec">
      <p class="msec-kicker">City + room</p>
      <h2 class="msec-title">Tokyo on the map—then inside the suite</h2>
      ${nbhdGuideGrid()}
    </section>
    ${embedSearch("tokyo-hotels-search")}
  </div>
  <main class="wrap">
    <h2>Plan Tokyo with both eyes open</h2>
    <p>Guides: <a href="__ORIGIN__/where-to-stay-in-tokyo">Where to stay in Tokyo</a> · <a href="__ORIGIN__/tokyo-visual-search">Visual room search</a> · <a href="__ORIGIN__/tokyo-walkable-hotels">Walkable Tokyo hotels</a> · <a href="__ORIGIN__/tokyo-boutique-hotels">Tokyo boutique hotels</a></p>
    <p>Popular searches: minimalist Japanese light · rainfall shower · romantic soaking tub · Tokyo Bay view · Asakusa boutique</p>
    <div class="cta-band">
      <p>Describe your Tokyo room—see matches in seconds.</p>
      <a class="mcta" href="${utm("tokyo-hotels-footer")}">Search Tokyo hotels</a>
    </div>
  </main>`,
    { canonical: "tokyo-hotels", city: "Tokyo", pageCategory: "hub" }
  ),
});

// Neighborhood stays (vibe-focused spoke)
PAGES.push({
  file: "tokyo-neighborhood-stays.html",
  html: page(
    hero({
      kicker: "Tokyo · Neighborhoods",
      h1: seoField("tokyo-neighborhood-stays", "h1", "Tokyo Hotels by Neighborhood"),
      lead: "TravelByVibe connects <strong>neighborhood energy</strong> with <strong>hotel room reality</strong>. Tell us if you want icons-and-buzz, museum calm, village high streets, or East Tokyo edge.",
      heroImage: TOKYO_HERO,
      ctaPrimary: "Start in Tokyo →",
      ctaSecondary: "Neighborhood guide",
      utmPrimary: "tokyo-nbhd-stays-hero",
      utmSecondary: "tokyo-nbhd-stays-guide",
    }) +
      `<div class="wrap-wide">
    <section class="msec" style="padding-top:36px;margin-top:0;border-top:none">
      <p class="msec-kicker">Feel the city first</p>
      <h2 class="msec-title">Tokyo is dozens of villages in one capital</h2>
      <div class="vibe-strip" aria-label="Tokyo neighborhoods">
        <figure class="vibe-card"><img src="${METRO}" width="960" height="640" alt="Tokyo Underground sign" loading="lazy" /><figcaption><strong>Tube rhythm</strong>Every borough has a different pulse.</figcaption></figure>
        <figure class="vibe-card"><img src="${TSUKIJI}" width="960" height="640" alt="Soho, Tokyo" loading="lazy" /><figcaption><strong>Soho nights</strong>Chinatown, nightlife, creative dining core.</figcaption></figure>
        <figure class="vibe-card"><img src="${GINZA}" width="960" height="640" alt="Ginza, Tokyo" loading="lazy" /><figcaption><strong>Museum mornings</strong>V&amp;A and Natural History within easy reach.</figcaption></figure>
        <figure class="vibe-card"><img src="${AKIHABARA}" width="960" height="640" alt="Akihabara, Tokyo" loading="lazy" /><figcaption><strong>Akihabara edge</strong>Street art and warehouse hotel moods.</figcaption></figure>
        <figure class="vibe-card"><img src="${TOKYO_STATION}" width="960" height="640" alt="Tokyo Station Area, Tokyo" loading="lazy" /><figcaption><strong>Tokyo Station Area village</strong>Portobello Road and pastel townhouses.</figcaption></figure>
      </div>
    </section>
    <section class="msec">
      <h2 class="msec-title">Which Tokyo neighborhood sounds like you?</h2>
      ${nbhdGuideGrid()}
    </section>
    ${embedSearch("tokyo-nbhd-stays-search")}
  </div>`,
    { canonical: "tokyo-neighborhood-stays", city: "Tokyo", pageCategory: "hub" }
  ),
});

// Visual search
PAGES.push({
  file: "tokyo-visual-search.html",
  html: page(
    hero({
      kicker: "Tokyo · Visual search",
      h1: seoField("tokyo-visual-search", "h1", "Search the room you can picture—not the brochure cliché"),
      lead: "Type the scene: <strong>minimalist Japanese bedroom, rainfall shower, Tokyo Bay view, warehouse boutique suite</strong>. We line up <strong>real Tokyo hotel room photos</strong> so you judge with your eyes.",
      heroImage: TOKYO_HERO,
      ctaPrimary: "Search Tokyo hotels →",
      ctaSecondary: "Find hotels that match your vibe",
      utmPrimary: "tokyo-visual-search-hero",
      utmSecondary: "tokyo-visual-search-quiz",
    }) +
      `<div class="wrap-wide">
    <div class="query-board" style="background-image:url('${SHIBUYA}');margin-top:36px" role="img" aria-label="Shibuya, Tokyo">
      <div class="query-board-inner">
        <h3>Drop a sentence—see hotels that look the part</h3>
        <div class="query-chips">
          <span class="query-chip">minimalist Japanese light, soaking tub, quiet street</span>
          <span class="query-chip">Rainfall shower, marble bathroom</span>
          <span class="query-chip">Moody boutique, velvet and brass</span>
          <span class="query-chip">Tokyo Bay view, tall windows at golden hour</span>
        </div>
      </div>
    </div>
    <section class="msec">
      <p class="msec-kicker">Visual vocabulary</p>
      <h2 class="msec-title">Tokyo textures that echo what you ask for</h2>
      <div class="vibe-strip">
        <figure class="vibe-card"><img src="${SHINJUKU}" width="960" height="640" alt="Shinjuku, Tokyo" loading="lazy" /><figcaption><strong>Shinjuku grandeur</strong>Classic Tokyo drama in your room search.</figcaption></figure>
        <figure class="vibe-card"><img src="${ASAKUSA}" width="960" height="640" alt="Asakusa, Tokyo" loading="lazy" /><figcaption><strong>Asakusa calm</strong>Boutique village moods in central Tokyo.</figcaption></figure>
        <figure class="vibe-card"><img src="https://images.unsplash.com/photo-1600566753190-17f0baa2a6c3?auto=format&amp;fit=crop&amp;w=640&amp;h=480&amp;q=82" width="640" height="480" alt="Luxury hotel bathroom" loading="lazy" /><figcaption><strong>Marble bath</strong>Search rain shower and see real tile.</figcaption></figure>
        <figure class="vibe-card"><img src="${ODAIBA}" width="960" height="640" alt="Tower Bridge, Tokyo" loading="lazy" /><figcaption><strong>View requests</strong>Tokyo Bay glimpses with neighborhood fit.</figcaption></figure>
      </div>
    </section>
    ${embedSearch("tokyo-visual-search-embed")}
  </div>
  <main class="wrap">
    <h2>Popular Tokyo visual searches</h2>
    <ul>
      <li>minimalist Japanese hotel room, tall windows, classic mouldings</li>
      <li>Boutique hotel, rainfall shower, marble bathroom</li>
      <li>Romantic Tokyo suite, moody lighting, soaking tub</li>
      <li>Warehouse conversion, exposed brick, Akihabara edge</li>
    </ul>
    <p>Pair with the <a href="__ORIGIN__/where-to-stay-in-tokyo">neighborhood guide</a> when location matters as much as the bathroom.</p>
    <div class="cta-band"><p>Describe your Tokyo room.</p><a class="mcta" href="${utm("tokyo-visual-search-footer")}">Search Tokyo hotels</a></div>
  </main>`,
    { canonical: "tokyo-visual-search", city: "Tokyo", pageCategory: "hub" }
  ),
});

const nbhdPages = [
  {
    file: "hotels-in-shinjuku.html",
    slug: "hotels-in-shinjuku",
    preset: "tokyo-shinjuku",
    h1: "Best Hotels in Shinjuku Tokyo",
    lead: "Shinjuku is postcard Tokyo — <strong>Shibuya Crossing, Shinjuku Abbey, and Yoyogi Park</strong> within walking distance of royal icons.",
    hero: SHINJUKU,
    why: "The political and royal heart of the city. Mornings in Yoyogi Park, afternoons at the Abbey, evenings along the Tokyo Bay. Ideal when you want the Tokyo of guidebook covers without leaving Zone 1.",
    who: "First-timers, royal landmark seekers, and travellers who picture Shibuya Crossing from the hotel window over East Tokyo warehouse vibes.",
    compare: '<a href="__ORIGIN__/shinjuku-vs-shibuya">Shinjuku vs Shibuya</a> · <a href="__ORIGIN__/asakusa-vs-shibuya">Akihabara vs Shinjuku</a>',
  },
  {
    file: "hotels-in-shibuya.html",
    slug: "hotels-in-shibuya",
    preset: "tokyo-shibuya",
    h1: "Best Hotels in Shibuya Tokyo",
    lead: "Shibuya is the <strong>default first-timer pick</strong> — Shibuya nightlife, street performers, and a buzzy pedestrian core.",
    hero: SHIBUYA,
    why: "Theatreland on foot, restaurant density, and energy without needing a car. Less formal than Shinjuku; more entertainment-led than Asakusa.",
    who: "First-time visitors, theatre trips, food lovers, and anyone who wants maximum walkability in the West End.",
    compare: '<a href="__ORIGIN__/shinjuku-vs-shibuya">Shinjuku vs Shibuya</a> · <a href="__ORIGIN__/where-to-stay-in-tokyo">Soho &amp; West End guide</a>',
  },
  {
    file: "hotels-in-ginza.html",
    slug: "hotels-in-ginza",
    preset: "tokyo-ginza",
    h1: "Best Hotels in Ginza Tokyo",
    lead: "Ginza pairs <strong>V&amp;A, Natural History Museum, and refined minimalist Japanese streets</strong> near Hyde Park.",
    hero: GINZA,
    why: "Museum mornings, leafy squares, and a polished residential feel. Quieter than Shibuya; more cultured than Akihabara.",
    who: "Families, museum lovers, couples who want minimalist Japanese calm, and travellers who prefer Ginza&apos;s residential polish.",
    compare: '<a href="__ORIGIN__/ginza-vs-asakusa">Ginza vs Asakusa</a> · <a href="__ORIGIN__/tokyo-classic-hotels">Tokyo classic hotels</a>',
  },
  {
    file: "hotels-in-asakusa.html",
    slug: "hotels-in-asakusa",
    preset: "tokyo-asakusa",
    h1: "Best Hotels in Asakusa Tokyo",
    lead: "Asakusa offers <strong>Asakusa High Street, leafy squares, and boutique charm</strong> without Omotesando chaos.",
    hero: ASAKUSA,
    why: "Village high street energy inside Zone 1. Independent shops, quiet squares, and boutique hotels that feel residential rather than tourist-packed.",
    who: "Boutique hotel fans, repeat visitors, and travellers who want upscale calm steps from Regent&apos;s Park.",
    compare: '<a href="__ORIGIN__/ginza-vs-asakusa">Ginza vs Asakusa</a> · <a href="__ORIGIN__/tokyo-boutique-hotels">Tokyo boutique hotels</a>',
  },
  {
    file: "hotels-in-akihabara.html",
    slug: "hotels-in-akihabara",
    preset: "tokyo-akihabara",
    h1: "Best Hotels in Akihabara Tokyo",
    lead: "Akihabara trades royal icons for <strong>East Tokyo street art, rooftop bars, and warehouse hotels</strong> — edgy over iconic.",
    hero: AKIHABARA,
    why: "Creative East Tokyo energy. Converted warehouses, rooftop cocktails, and a younger nightlife pulse than Shinjuku or Shibuya.",
    who: "Creative travellers, nightlife seekers, and guests who prefer warehouse boutique moods over postcard landmarks.",
    compare: '<a href="__ORIGIN__/asakusa-vs-shibuya">Akihabara vs Shinjuku</a> · <a href="__ORIGIN__/where-to-stay-in-tokyo">All neighborhoods</a>',
  },
  {
    file: "hotels-in-tokyo-station.html",
    slug: "hotels-in-tokyo-station",
    preset: "tokyo-tokyo-station",
    h1: "Best Hotels in Tokyo Station Area Tokyo",
    lead: "Tokyo Station Area brings <strong>Portobello Road, pastel townhouses, and village feel</strong> to west Tokyo.",
    hero: TOKYO_STATION,
    why: "Colourful terraces, market mornings, and a residential village mood farther west than the central tourist core.",
    who: "Romantic trips, market lovers, and travellers who want west Tokyo charm without staying in the city centre.",
    compare: '<a href="__ORIGIN__/hotels-in-asakusa">Asakusa</a> · <a href="__ORIGIN__/tokyo-romantic-hotels">Tokyo romantic hotels</a>',
  },
];

for (const n of nbhdPages) {
  const nbhdName = n.h1.replace(/^Best Hotels in | Tokyo$/g, "").replace(/&amp;/g, "&");
  PAGES.push({
    file: n.file,
    html: page(
      hero({
        kicker: "Tokyo hotels",
        h1: seoField(n.slug, "h1", n.h1),
        lead: n.lead,
        heroImage: n.hero,
        heroAlt: seoField(n.slug, "heroAlt", ""),
        ctaPrimary: "Find more hotels by vibe →",
        ctaSecondary: "Find hotels that match your vibe",
        utmPrimary: `${n.slug}-hero`,
        utmSecondary: `${n.slug}-quiz`,
      }) +
        `<div class="wrap-wide">
    <section class="msec" style="padding-top:36px;margin-top:0;border-top:none">
      <p class="msec-kicker">Why stay here</p>
      <h2 class="msec-title">Why stay in ${nbhdName}?</h2>
      <p class="msec-lead">${n.why}</p>
      <p class="msec-lead"><strong>Who it&apos;s best for:</strong> ${n.who}</p>
      ${HUB_LINKS}
    </section>
    <section class="msec">
      <p class="msec-kicker">Top picks</p>
      <h2 class="msec-title">${seoField(n.slug, "h2Featured", "Hotel recommendations")}</h2>
      <p class="msec-lead">Cards load live names and photos from our indexed Tokyo catalog. Open any hotel for room galleries.</p>
      ${hotelTiers(n.preset, n.slug)}
      <div class="section-cta"><a class="mcta" href="${utm(n.slug + "-more")}">Find more hotels by vibe →</a></div>
      <p style="margin-top:16px;font-size:14px">Also compare: ${n.compare}</p>
    </section>
    ${quizCta("Want hotels ranked to your room description? TravelByVibe searches real Tokyo room photos.", n.slug + "-quiz-block")}
  </div>
  <main class="wrap">
    <h2>How we pick hotels</h2>
    <p>We index Tokyo room photos and match them to plain-language searches — bathrooms, light, and layout first.</p>
    <div class="cta-band"><p>Explore ${n.kw || n.h1.toLowerCase()} with real photography.</p><a class="mcta" href="${utm(n.slug + "-footer")}">Search Tokyo hotels</a></div>
  </main>`,
      {
        canonical: n.slug,
        city: "Tokyo",
        pageCategory: "neighborhood",
        breadcrumbLabel: seoField(n.slug, "h2Featured", n.h1.replace(/^Best Hotels in /, "Hotels in ").replace(/ Tokyo$/, "")),
      }
    ),
  });
}

const comparisons = [
  {
    file: "shinjuku-vs-shibuya.html",
    slug: "shinjuku-vs-shibuya",
    leftImage: SHINJUKU,
    rightImage: SHIBUYA,
    leftLabel: "Shinjuku",
    rightLabel: "Shibuya",
    h1: "Shinjuku vs Shibuya: Which Tokyo Neighborhood Is Better?",
    lead: "Royal icons or West End buzz? Two of Tokyo&apos;s most loved central districts — here is how to choose.",
    rows: [
      ["Atmosphere", "Postcard, historic, royal landmarks", "Theatre-led, buzzy, pedestrian core"],
      ["Walkability", "Excellent — parks and Tokyo Bay paths", "Excellent — flat West End streets"],
      ["Restaurants", "Classic pubs, hotel dining", "Dense terraces, global dining"],
      ["Nightlife", "Earlier evenings, pub culture", "Theatre, bars, late West End energy"],
      ["Luxury", "Grand dame hotels near Parliament", "Boutique design near theatreland"],
      ["Price", "Premium central", "Mid to upper-mid"],
    ],
    leftWho: "First-timers who want Shibuya Crossing, Shinjuku Abbey, and Yoyogi Park within walking distance.",
    rightWho: "Travellers who want Shibuya nightlife, street performers, and a buzzy pedestrian core as the default first-timer pick.",
    verdict: "Choose <strong>Shinjuku</strong> for royal icons and Tokyo Bay walks. Choose <strong>Shibuya</strong> for theatre buzz and dining density. Either way, match the <em>room</em> on TravelByVibe.",
    links: '<a href="__ORIGIN__/hotels-in-shinjuku">Hotels in Shinjuku</a> · <a href="__ORIGIN__/hotels-in-shibuya">Hotels in Shibuya</a>',
    whoBLabel: "Who should stay in Shibuya?",
    whoBKey: "rightWho",
    whoALabel: "Who should stay in Shinjuku?",
    whoAKey: "leftWho",
  },
  {
    file: "ginza-vs-asakusa.html",
    slug: "ginza-vs-asakusa",
    leftImage: GINZA,
    rightImage: ASAKUSA,
    leftLabel: "Ginza",
    rightLabel: "Asakusa",
    h1: "Ginza vs Asakusa: Where to Stay in Tokyo",
    lead: "Museum mornings versus village high street charm — two polished central neighborhoods with different rhythms.",
    rows: [
      ["Atmosphere", "Museum-led, minimalist Japanese, cultured", "Village high street, leafy, boutique"],
      ["Walkability", "Excellent — Hyde Park and museums", "Excellent — quiet squares and shops"],
      ["Restaurants", "Classic brasseries, hotel dining", "Independent cafés, local tables"],
      ["Nightlife", "Quieter evenings", "Wine bars, relaxed nights"],
      ["Luxury", "Grand hotels near museums", "Boutique townhouses"],
      ["Price", "Upper-mid to luxury", "Mid to upper-mid"],
    ],
    leftWho: "Museum lovers, families, and travellers who want V&amp;A and Natural History mornings near Hyde Park.",
    rightWho: "Boutique fans who want Asakusa High Street calm without Omotesando chaos.",
    verdict: "<strong>Ginza</strong> for museums and minimalist Japanese polish. <strong>Asakusa</strong> for village charm and boutique hotels. Both reward walkers — pick the room aesthetic on TravelByVibe after you pick the neighborhood.",
    links: '<a href="__ORIGIN__/hotels-in-ginza">Ginza hotels</a> · <a href="__ORIGIN__/hotels-in-asakusa">Asakusa hotels</a>',
    whoBLabel: "Who should stay in Asakusa?",
    whoBKey: "rightWho",
    whoALabel: "Who should stay in Ginza?",
    whoAKey: "leftWho",
  },
  {
    file: "asakusa-vs-shibuya.html",
    slug: "asakusa-vs-shibuya",
    leftImage: AKIHABARA,
    rightImage: SHINJUKU,
    leftLabel: "Akihabara",
    rightLabel: "Shinjuku",
    h1: "Akihabara vs Shinjuku: Which Tokyo Fit Is Yours?",
    lead: "East Tokyo edge versus royal postcard Tokyo — warehouse hotels and rooftop bars or Shibuya Crossing and the Abbey.",
    rows: [
      ["Atmosphere", "Edgy, creative, warehouse-led", "Historic, royal, landmark-led"],
      ["Walkability", "Good — flatter East Tokyo grid", "Excellent — central icons on foot"],
      ["Restaurants", "Trendy terraces, global street food", "Classic pubs, hotel dining"],
      ["Nightlife", "Rooftop bars, late creative scene", "Earlier evenings, pub culture"],
      ["Luxury", "Design boutiques, conversions", "Grand dame hotels"],
      ["Price", "Mid-range to upper-mid", "Premium central"],
    ],
    leftWho: "Creative travellers, nightlife seekers, and guests who prefer warehouse boutique moods over royal landmarks.",
    rightWho: "First-timers who want Shibuya Crossing, Shinjuku Abbey, and postcard Tokyo within walking distance.",
    verdict: "<strong>Akihabara</strong> for East Tokyo edge and rooftop bars. <strong>Shinjuku</strong> for royal icons and Tokyo Bay walks. If you will taxi everywhere anyway, Akihabara&apos;s creative energy wins; if you walk all day among landmarks, Shinjuku is hard to beat.",
    links: '<a href="__ORIGIN__/hotels-in-akihabara">Akihabara hotels</a> · <a href="__ORIGIN__/hotels-in-shinjuku">Shinjuku hotels</a>',
    whoBLabel: "Who should stay in Shinjuku?",
    whoBKey: "rightWho",
    whoALabel: "Who should stay in Akihabara?",
    whoAKey: "leftWho",
  },
];

for (const c of comparisons) {
  PAGES.push({
    file: c.file,
    html: page(
      compareHero({
        kicker: "Compare neighborhoods",
        h1: c.h1,
        lead: c.lead,
        leftImage: c.leftImage,
        rightImage: c.rightImage,
        leftLabel: c.leftLabel,
        rightLabel: c.rightLabel,
        ctaPrimary: "Find matching hotels →",
        utmPrimary: `${c.slug}-hero`,
      }) +
        `<div class="wrap-wide">
    <section class="msec" style="padding-top:36px;margin-top:0;border-top:none">
      <p class="msec-kicker">Quick compare</p>
      <h2 class="msec-title">At a glance</h2>
      <div class="compare-wrap">
        <table class="compare-table">
          <thead><tr><th scope="col">Factor</th><th scope="col">${c.leftLabel}</th><th scope="col">${c.rightLabel}</th></tr></thead>
          <tbody>${c.rows.map((r) => `<tr><td>${r[0]}</td><td>${r[1]}</td><td>${r[2]}</td></tr>`).join("")}</tbody>
        </table>
      </div>
    </section>
    <section class="msec">
      <h2 class="msec-title">${c.whoALabel}</h2>
      <p class="msec-lead">${c[c.whoAKey]}</p>
      <h2 class="msec-title">${c.whoBLabel}</h2>
      <p class="msec-lead">${c[c.whoBKey]}</p>
      <div class="verdict-box"><p><strong>Our verdict:</strong> ${c.verdict}</p></div>
      <p style="font-size:14px">${c.links}</p>
      ${quizCta("Let TravelByVibe rank hotels for your neighborhood vibe and room description.", c.slug + "-quiz")}
    </section>
    ${HUB_LINKS}
  </div>`,
      {
        canonical: c.slug,
        ogImage: c.leftImage,
        city: "Tokyo",
        pageCategory: "comparison",
        breadcrumbLabel: c.h1.split(":")[0],
      }
    ),
  });
}

const vibePages = [
  {
    file: "tokyo-boutique-hotels.html",
    slug: "tokyo-boutique-hotels",
    preset: "tokyo-boutique",
    h1: "Best Boutique Hotels in Tokyo",
    lead: "Boutique in Tokyo means townhouses, design-forward small hotels, and rooms with minimalist Japanese mouldings — not anonymous tower blocks.",
    sections: [
      { sub: "shinjuku", title: "Best boutique hotels in Shinjuku" },
      { sub: "shibuya", title: "Best boutique hotels in Shibuya" },
      { sub: "asakusa", title: "Best boutique hotels in Asakusa" },
      { sub: "romantic", title: "Best romantic boutique hotels" },
    ],
    intro: "We index real room photos and rank properties by how closely they match your description.",
  },
  {
    file: "tokyo-luxury-hotels.html",
    slug: "tokyo-luxury-hotels",
    preset: "tokyo-luxury",
    h1: "Best Luxury Hotels in Tokyo",
    lead: "Grand dame hotels in Shinjuku, Mayfair flagships, and suites with real marble baths — search by what the room actually looks like.",
    array: true,
    intro: "Shinjuku, Shibuya, and Asakusa lead for five-star stays; TravelByVibe surfaces bathrooms and suites that match your brief.",
  },
  {
    file: "tokyo-romantic-hotels.html",
    slug: "tokyo-romantic-hotels",
    preset: "tokyo-romantic",
    h1: "Best Romantic Hotels in Tokyo",
    lead: "Soaking tubs, moody lighting, Tokyo Station Area townhouses — Tokyo romance is as much the room as the neighborhood.",
    array: true,
    intro: "Tokyo Station Area and Asakusa lead for intimate stays; match cosy, moody, or classic room moods in search.",
  },
  {
    file: "tokyo-classic-hotels.html",
    slug: "tokyo-classic-hotels",
    preset: "tokyo-classic",
    h1: "Best Classic &amp; minimalist Japanese Hotels in Tokyo",
    lead: "Tall windows, plaster mouldings, and pale Tokyo light — search minimalist Japanese classic intent and see real room photography.",
    array: true,
    intro: "Ginza and Shinjuku skew classic; design-forward hotels add formal luxury when you want the full minimalist Japanese drama.",
  },
  {
    file: "tokyo-cafe-vibe-hotels.html",
    slug: "tokyo-cafe-vibe-hotels",
    preset: "tokyo-cafe-vibe",
    h1: seoField("tokyo-cafe-vibe-hotels", "h1", "Best Café Culture Hotels in Tokyo"),
    lead: "Terrace mornings and Asakusa coffee rituals are part of the Tokyo stay. These hotels put you within walking distance of the city&apos;s best café culture.",
    array: true,
    intro: "Asakusa and Shibuya dominate café culture — look for hotels near village high streets or West End courtyard calm.",
  },
  {
    file: "tokyo-walkable-hotels.html",
    slug: "tokyo-walkable-hotels",
    preset: "tokyo-walkable",
    h1: seoField("tokyo-walkable-hotels", "h1", "Best Walkable Hotels in Tokyo"),
    lead: "Flat, central neighborhoods where museums, theatres, and Tokyo Bay walks happen on foot — Shinjuku, Shibuya, and Ginza lead.",
    sections: [
      { sub: "shinjuku", title: "Walkable hotels in Shinjuku" },
      { sub: "shibuya", title: "Walkable hotels in Shibuya" },
      { sub: "ginza", title: "Walkable hotels in Ginza" },
    ],
    intro: "Tokyo rewards walkers in the centre — pick Shinjuku or Shibuya if minimizing tube hops is the priority.",
  },
];

for (const v of vibePages) {
  const vm = seo.applySeoMeta({
    canonical: v.slug,
    city: "Tokyo",
    pageCategory: "vibe",
    title: `${v.h1} | TravelByVibe`,
    breadcrumbLabel: v.h1.replace(/&amp;/g, "&"),
  });
  let hotelBlocks = "";
  if (v.sections) {
    hotelBlocks = v.sections
      .map(
        (s) =>
          `<h3 class="hotel-tier-title">${s.title}</h3><div data-preset="${v.preset}" data-sub="${s.sub}" data-city="Tokyo" data-utm="${v.slug}-${s.sub}" aria-live="polite"></div>`
      )
      .join("\n");
  } else if (v.array) {
    hotelBlocks = `<div data-preset="${v.preset}" data-city="Tokyo" data-utm="${v.slug}-grid" aria-live="polite"></div>`;
  }
  PAGES.push({
    file: v.file,
    html: page(
      hero({
        kicker: "TravelByVibe picks",
        h1: vm.h1 || v.h1,
        lead: v.lead,
        heroImage: ASAKUSA,
        ctaPrimary: "Discover more by vibe →",
        ctaSecondary: "Find hotels that match your vibe",
        utmPrimary: `${v.slug}-hero`,
        utmSecondary: `${v.slug}-quiz`,
      }) +
        `<div class="wrap-wide">
    <section class="msec" style="padding-top:36px;margin-top:0;border-top:none">
      <p class="msec-kicker">What makes a match</p>
      <h2 class="msec-title">${vm.h2Intro || "What we mean by vibe match"}</h2>
      <p class="msec-lead">${v.intro}</p>
      ${HUB_LINKS}
    </section>
    <section class="msec">
      <p class="msec-kicker">Featured stays</p>
      <h2 class="msec-title">${vm.h2Featured || "Hotels to start with"}</h2>
      ${hotelBlocks}
      <div class="section-cta"><a class="mcta" href="${utm(v.slug + "-more")}">Discover more Tokyo hotels →</a></div>
    </section>
    ${embedSearch(v.slug + "-search")}
  </div>`,
      vm,
    ),
  });
}

for (const p of PAGES) {
  const fp = path.join(OUT, p.file);
  fs.writeFileSync(fp, p.html, "utf8");
  console.log("wrote", p.file);
}

console.log(`Done — ${PAGES.length} Tokyo marketing pages.`);
