"use strict";

const ENGLISH_SPEAKING_COUNTRIES = new Set(["US", "GB", "CA", "AU", "NZ", "IE"]);

function isForeignLanguageShow(show) {
  const language = String(show?.originalLanguage || "").trim().toLowerCase();
  if (language) return language !== "en";

  // Older cached rows predate originalLanguage. Use a conservative fallback:
  // only classify when every known origin is outside the main English markets.
  const countries = (show?.originCountry || [])
    .map((country) => String(country || "").trim().toUpperCase())
    .filter(Boolean);
  return countries.length > 0 && countries.every(
    (country) => !ENGLISH_SPEAKING_COUNTRIES.has(country)
  );
}

module.exports = { isForeignLanguageShow };
