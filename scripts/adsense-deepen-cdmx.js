/**
 * One-shot editorial deepen for top CDMX AdSense guides.
 * Idempotent: skips files that already contain data-adsense-deepen="1".
 * Run: node scripts/adsense-deepen-cdmx.js
 */
const fs = require("fs");
const path = require("path");

const DIR = path.join(__dirname, "..", "client", "marketing");
const MARKER = 'data-adsense-deepen="1"';

const BLOCKS = {
  "where-to-stay-in-mexico-city.html": `
    <section class="msec" ${MARKER}>
      <p class="msec-kicker">By TravelByVibe Editors</p>
      <h2 class="msec-title">How to choose where to stay in Mexico City</h2>
      <p class="msec-lead">Mexico City rewards a neighborhood-first decision. The “right” hotel depends less on star count than on whether you want park walks after dinner, museum mornings in Polanco, or Zócalo sightseeing on foot. Use this page to pick a barrio, then open a district guide to see hotels whose <strong>real room photos</strong> match your style.</p>
      <h3 class="hotel-tier-title">Practical tradeoffs travellers ask about</h3>
      <ul class="msec-lead" style="padding-left:1.2em">
        <li><strong>Noise vs energy</strong> — Roma Norte and Centro feel lively after dark; Condesa and quieter Polanco side streets suit light sleepers if you pick a room orientation carefully.</li>
        <li><strong>Walkability</strong> — Condesa, Roma Norte, and much of Polanco work without a car for cafés, parks, and dinner. Juárez and Reforma towers trade street-level café culture for metro and ride-share convenience.</li>
        <li><strong>Trip length</strong> — Short sightseeing trips often land in Centro or Juárez; week-long creative trips usually prefer Condesa/Roma as a home base.</li>
        <li><strong>Budget vs polish</strong> — Polanco and Reforma luxury towers cost more; Condesa/Roma mix boutiques and mid-range stays with stronger neighborhood immersion.</li>
      </ul>
      <p class="msec-lead">We do not claim a firsthand stay at every property we mention. Guides combine neighborhood character, our visual hotel index, and publicly available hotel positioning — with honest tradeoffs called out where we can. No paid placements.</p>
      <p class="msec-lead">Next steps: pick a barrio below, or run the <a href="__ORIGIN__/?city=Mexico%20City">vibe wizard</a> to rank rooms by photography across 3,400+ indexed CDMX hotels.</p>
    </section>`,

  "hotels-in-condesa.html": `
    <section class="msec" ${MARKER}>
      <p class="msec-kicker">By TravelByVibe Editors</p>
      <h2 class="msec-title">What a Condesa hotel stay actually feels like</h2>
      <p class="msec-lead">Condesa sits between Chapultepec’s edge and Roma Norte’s restaurant corridor. Days often start with a park loop around Parque México, coffee on Avenida Amsterdam, and an easy walk to galleries or Roma for dinner. Hotels here skew residential: smaller lobbies, leafy street views, and rooms that photograph warmer than Reforma towers.</p>
      <h3 class="hotel-tier-title">Who should book Condesa</h3>
      <p class="msec-lead"><strong>Good fit:</strong> first-timers who want a walkable, photogenic base; couples; remote workers who need café density; travellers who prefer boutique scale over butler towers.</p>
      <p class="msec-lead"><strong>Consider elsewhere:</strong> if you need flagship spa/suite scale every night, compare <a href="__ORIGIN__/hotels-in-polanco">Polanco</a>; if nightlife is the trip’s center of gravity, peek at <a href="__ORIGIN__/hotels-in-roma-norte">Roma Norte</a> before you commit.</p>
      <h3 class="hotel-tier-title">How we shortlist Condesa hotels</h3>
      <p class="msec-lead">We prioritize properties whose indexed bedroom and bathroom photos show clear light quality, layout, and design mood — then note tradeoffs (social lobbies vs quiet houses, park proximity vs avenue noise). Confirm live rates and cancellation on our booking partner when you add dates. See also <a href="__ORIGIN__/condesa-vs-polanco">Condesa vs Polanco</a> and <a href="__ORIGIN__/roma-norte-vs-condesa">Roma Norte vs Condesa</a>.</p>
    </section>`,

  "hotels-in-roma-norte.html": `
    <section class="msec" ${MARKER}>
      <p class="msec-kicker">By TravelByVibe Editors</p>
      <h2 class="msec-title">Roma Norte hotels: food, design, and evening energy</h2>
      <p class="msec-lead">Roma Norte is CDMX’s creative and dining magnet — art deco façades, gallery walks, and restaurants that fill early. Staying here means you can walk to dinner most nights, but it also means more foot traffic and later street energy than leafy Condesa side streets.</p>
      <h3 class="hotel-tier-title">Who should book Roma Norte</h3>
      <p class="msec-lead"><strong>Good fit:</strong> food-led trips, design-forward travellers, longer stays that treat the barrio as the entertainment. <strong>Tradeoff:</strong> ask about quieter room orientations if you are a light sleeper; compare <a href="__ORIGIN__/hotels-in-condesa">Condesa</a> for a calmer park-side rhythm.</p>
      <p class="msec-lead">Our picks emphasize hotels whose room photography shows personality — warm materials, interesting bathrooms, suite layouts — not only a stylish lobby. Use TravelByVibe search to filter for rainfall showers, balconies, or sleek suites across the wider CDMX index after you lock the neighborhood.</p>
    </section>`,

  "hotels-in-polanco.html": `
    <section class="msec" ${MARKER}>
      <p class="msec-kicker">By TravelByVibe Editors</p>
      <h2 class="msec-title">Polanco hotels: polished residential luxury</h2>
      <p class="msec-lead">Polanco pairs tree-lined avenues with museums (Soumaya, Jumex), Masaryk dining, and some of CDMX’s most consistent luxury hotels. The vibe is quieter and more formal than Roma or Condesa — think residential polish, chauffeured evenings, and suite-scale rooms.</p>
      <h3 class="hotel-tier-title">Who should book Polanco</h3>
      <p class="msec-lead"><strong>Good fit:</strong> luxury travellers, museum-heavy itineraries, celebrations, and anyone who wants spa/amenity depth. <strong>Tradeoff:</strong> less spontaneous café-hopping than Condesa; dinners may involve a short ride. Compare <a href="__ORIGIN__/condesa-vs-polanco">Condesa vs Polanco</a> if you are torn between immersion and polish.</p>
      <p class="msec-lead">We shortlist properties using indexed room and bathroom photography plus neighborhood fit — intimate boutiques like house-scale stays versus grand towers on Reforma’s edge. Always verify current rates and policies at checkout.</p>
    </section>`,

  "hotels-in-juarez.html": `
    <section class="msec" ${MARKER}>
      <p class="msec-kicker">By TravelByVibe Editors</p>
      <h2 class="msec-title">Juárez &amp; Reforma: central, connected hotel bases</h2>
      <p class="msec-lead">Juárez sits between Roma’s creative edge and Reforma’s skyline corridor. Staying here often means easier access to business districts, Angel de la Independencia photo stops, and ride-shares across the city — with a more urban, avenue-facing energy than park-side Condesa.</p>
      <h3 class="hotel-tier-title">Who should book Juárez</h3>
      <p class="msec-lead"><strong>Good fit:</strong> travellers who prioritize connectivity, value relative to Polanco, or a mix of sightseeing and meetings. <strong>Tradeoff:</strong> some blocks feel transitional; street noise can run higher near Reforma. If you want café immersion first, start with <a href="__ORIGIN__/hotels-in-condesa">Condesa</a> or <a href="__ORIGIN__/hotels-in-roma-norte">Roma Norte</a>.</p>
      <p class="msec-lead">Use room-photo search to separate glass-tower suites with views from quieter boutique rooms a few blocks off the avenue — the neighborhood contains both.</p>
    </section>`,

  "hotels-in-centro-historico.html": `
    <section class="msec" ${MARKER}>
      <p class="msec-kicker">By TravelByVibe Editors</p>
      <h2 class="msec-title">Centro Histórico hotels: culture density on foot</h2>
      <p class="msec-lead">Centro puts the Zócalo, Templo Mayor, Bellas Artes, and classic cantinas within walking distance. It is the strongest sightseeing base in CDMX — and also the busiest, with daytime crowds and a louder evening streetscape than residential Condesa.</p>
      <h3 class="hotel-tier-title">Who should book Centro</h3>
      <p class="msec-lead"><strong>Good fit:</strong> short culture-heavy trips, architecture lovers, travellers who want museums outside the door. <strong>Tradeoff:</strong> expect more noise and tourist density; for leafy evenings after sightseeing days, many visitors day-trip Centro while sleeping in Condesa/Roma.</p>
      <p class="msec-lead">Historic grand hotels and boutique conversions sit side by side — room photography varies a lot by category, so open galleries before you book and confirm which wing or renovation tier you are getting.</p>
    </section>`,

  "safe-neighborhoods-mexico-city.html": `
    <section class="msec" ${MARKER}>
      <p class="msec-kicker">By TravelByVibe Editors</p>
      <h2 class="msec-title">Tourist-friendly CDMX neighborhoods — with context</h2>
      <p class="msec-lead">“Safe” in a megacity is relative. The visitor districts we highlight — Condesa, Roma Norte, Polanco, Juárez, and well-trafficked Centro blocks — are popular because they combine walkability, hospitality density, and familiar tourist patterns. That does not mean zero risk: use normal big-city habits (aware evenings, registered ride-shares, hotel safes for passports).</p>
      <p class="msec-lead">We are not a security service. This guide reflects neighborhood character for hotel planning — not crime statistics or guarantees. Pair it with current local advice, then choose hotels whose rooms and locations match how you actually travel. Continue with <a href="__ORIGIN__/where-to-stay-in-mexico-city">where to stay in Mexico City</a> or the <a href="__ORIGIN__/best-area-to-stay-in-mexico-city-first-time">first-time area guide</a>.</p>
    </section>`,

  "best-area-to-stay-in-mexico-city-first-time.html": `
    <section class="msec" ${MARKER}>
      <p class="msec-kicker">By TravelByVibe Editors</p>
      <h2 class="msec-title">First-time Mexico City: our default recommendation</h2>
      <p class="msec-lead">If it is your first CDMX trip and you want one base that balances beauty, food, and walkability, start with <strong>Condesa</strong> or the Condesa/Roma Norte border. You get parks, cafés, and dinner options without needing a car for most evenings. Move to <strong>Polanco</strong> if luxury amenities and museums lead the itinerary; choose <strong>Centro</strong> only if sightseeing density beats quiet nights.</p>
      <p class="msec-lead">After you pick the barrio, use TravelByVibe to confirm the room: first-timers often care about natural light, a usable bathroom, and a layout that does not feel like a surprise downgrade from the lobby photo. Read the full neighborhood map on <a href="__ORIGIN__/where-to-stay-in-mexico-city">where to stay</a>, then open district hotel pages for photo-led picks.</p>
    </section>`,

  "condesa-vs-polanco.html": `
    <section class="msec" ${MARKER}>
      <p class="msec-kicker">By TravelByVibe Editors</p>
      <h2 class="msec-title">Condesa vs Polanco — decision framework</h2>
      <p class="msec-lead"><strong>Choose Condesa</strong> when you want leafy walks, terrace dining, and a boutique residential feel. <strong>Choose Polanco</strong> when you want polished luxury, museum access, and more formal hotel amenities. Both are strong for international visitors; the difference is pace and polish, not a simple “better/worse.”</p>
      <p class="msec-lead">If you are still unsure, run two short photo searches — one biased to warm residential rooms, one to sleek suite bathrooms — and see which shortlist feels like your trip. Hotel pages: <a href="__ORIGIN__/hotels-in-condesa">Condesa</a> · <a href="__ORIGIN__/hotels-in-polanco">Polanco</a>.</p>
    </section>`,

  "roma-norte-vs-condesa.html": `
    <section class="msec" ${MARKER}>
      <p class="msec-kicker">By TravelByVibe Editors</p>
      <h2 class="msec-title">Roma Norte vs Condesa — decision framework</h2>
      <p class="msec-lead"><strong>Roma Norte</strong> wins for restaurants, galleries, and evening buzz. <strong>Condesa</strong> wins for parks, slower mornings, and a slightly more residential overnight feel. Many travellers split the difference by staying near the shared border so both barrios are a short walk.</p>
      <p class="msec-lead">Light sleepers should compare room orientations and street types carefully in Roma; design-forward travellers should open room galleries in both districts before deciding on vibe alone. Guides: <a href="__ORIGIN__/hotels-in-roma-norte">Roma Norte hotels</a> · <a href="__ORIGIN__/hotels-in-condesa">Condesa hotels</a>.</p>
    </section>`,
};

function inject(file, block) {
  const fp = path.join(DIR, file);
  if (!fs.existsSync(fp)) {
    console.warn("skip missing", file);
    return;
  }
  let html = fs.readFileSync(fp, "utf8");
  if (html.includes(MARKER)) {
    console.log("skip already deepened", file);
    return;
  }
  const trimmed = block.trim();
  // Prefer insert before FAQ section, else before <main class="wrap">, else before footer.
  if (/<section class="msec faq-sec"/i.test(html)) {
    html = html.replace(/<section class="msec faq-sec"/i, `${trimmed}\n    $&`);
  } else if (/<main class="wrap">/i.test(html)) {
    html = html.replace(/<main class="wrap">/i, `${trimmed}\n  $&`);
  } else if (/<footer class="mfoot">/i.test(html)) {
    html = html.replace(/<footer class="mfoot">/i, `${trimmed}\n  $&`);
  } else {
    console.warn("no insert point", file);
    return;
  }
  fs.writeFileSync(fp, html, "utf8");
  console.log("deepened", file);
}

for (const [file, block] of Object.entries(BLOCKS)) inject(file, block);
console.log("done", Object.keys(BLOCKS).length, "targets");
