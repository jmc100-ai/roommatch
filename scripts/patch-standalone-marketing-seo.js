#!/usr/bin/env node
/** Patch hand-maintained marketing pages with shared SEO (FAQ, footer, JSON-LD, keyword titles). */
const fs = require("fs");
const path = require("path");
const seo = require("./marketing-seo");
const { applySeoMeta } = require("./marketing-keywords");

const DIR = path.join(__dirname, "..", "client", "marketing");

function attrEsc(s) {
  return String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;");
}

/** Extract ItemList (and other non-standard) JSON-LD blocks so headJsonLd replace does not drop them. */
function extractPreservedJsonLd(html) {
  const scripts = [];
  const re = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/g;
  let m;
  while ((m = re.exec(html))) {
    const raw = m[1].trim();
    let obj;
    try {
      obj = JSON.parse(raw);
    } catch {
      continue;
    }
    const type = obj && obj["@type"];
    const types = Array.isArray(type) ? type : [type];
    // Preserve custom schemas the shared headJsonLd helper does not regenerate.
    if (types.includes("ItemList") || types.includes("Hotel")) {
      scripts.push(`  <script type="application/ld+json">\n  ${JSON.stringify(obj)}\n  </script>`);
    }
  }
  return scripts.join("\n");
}

const STANDALONE = [
  { file: "mexico-city-hotels.html", canonical: "mexico-city-hotels" },
  { file: "mexico-city-visual-search.html", canonical: "mexico-city-visual-search" },
];

for (const p of STANDALONE) {
  const fp = path.join(DIR, p.file);
  let html = fs.readFileSync(fp, "utf8");
  const preserved = extractPreservedJsonLd(html);
  const m = applySeoMeta({
    canonical: p.canonical,
    city: "Mexico City",
    pageCategory: "hub",
    faqs: seo.HUB_FAQS[p.canonical],
    title: "",
    desc: "",
  });

  html = html.replace(/<title>[^<]+<\/title>/, `<title>${m.title}</title>`);
  html = html.replace(/name="description" content="[^"]*"/, `name="description" content="${attrEsc(m.desc)}"`);
  html = html.replace(/property="og:title" content="[^"]*"/, `property="og:title" content="${attrEsc(m.title)}"`);
  html = html.replace(/property="og:description" content="[^"]*"/, `property="og:description" content="${attrEsc(m.desc)}"`);
  if (!html.includes('property="og:site_name"')) {
    html = html.replace(
      /<meta property="og:type" content="website" \/>/,
      `<meta property="og:type" content="website" />\n  <meta property="og:site_name" content="TravelByVibe" />`
    );
  }
  if (!html.includes('name="twitter:title"')) {
    html = html.replace(
      /<meta name="twitter:card" content="summary_large_image" \/>/,
      `<meta name="twitter:card" content="summary_large_image" />\n  <meta name="twitter:title" content="${attrEsc(m.title)}" />\n  <meta name="twitter:description" content="${attrEsc(m.desc)}" />`
    );
  } else {
    html = html.replace(/name="twitter:title" content="[^"]*"/, `name="twitter:title" content="${attrEsc(m.title)}"`);
    html = html.replace(/name="twitter:description" content="[^"]*"/, `name="twitter:description" content="${attrEsc(m.desc)}"`);
  }

  html = html.replace(
    /(?:\s*<link rel="icon"[^>]*\/>\s*)+/,
    `\n${seo.FAVICON_HEAD}\n`
  );

  const headBlock = `${seo.headJsonLd(m).trim()}${preserved ? `\n${preserved}` : ""}`;
  html = html.replace(
    /(<link rel="stylesheet" href="\/marketing\/marketing\.css" \/>)\s*(?:<script type="application\/ld\+json">[\s\S]*?<\/script>\s*)+/,
    `$1\n${headBlock}\n`
  );

  if (m.faqs && !html.includes("faq-sec")) {
    html = html.replace(/(\s*)<\/main>/, `\n${seo.faqSection(m.faqs)}\n  </main>`);
  }

  const foot = String(seo.footer("Mexico City")).replace(/\s*<\/html>\s*$/i, "").trim();
  html = html.replace(/<footer class="mfoot">[\s\S]*?<\/footer>/, foot);
  if (!html.includes('src="/marketing/marketing.js"')) {
    html = html.replace("</body>", '  <script src="/marketing/marketing.js" defer></script>\n</body>');
  }
  if (!/<\/html>\s*$/i.test(html)) {
    html = html.replace(/\s*<\/body>\s*$/i, "\n</body>\n</html>\n");
  }

  if (!html.includes('data-marketing-city="Mexico City"')) {
    html = html.replace("<body>", '<body data-marketing-city="Mexico City" data-marketing-campaign="cdmx_seo_2026">');
  }

  fs.writeFileSync(fp, html, "utf8");
  console.log("patched", p.file, preserved ? "(preserved custom JSON-LD)" : "");
}
