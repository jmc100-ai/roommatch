"use strict";

/**
 * Match a filter/preference label against a TMDB watch-provider name.
 *
 * TMDB lists channel add-ons like "Paramount Plus Apple TV Channel" separately
 * from native "Apple TV" / "Apple TV+". A naive substring match makes Tulsa King
 * look like an Apple TV show. Prefer service-identity matching instead:
 * the provider name must *be* that service (or a distribution of it), not merely
 * mention it as a channel host.
 */
function normalizeProvider(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/\+/g, " plus ")
    .replace(/\s+/g, " ")
    .trim();
}

function providerMatches(filter, providerName) {
  const f = normalizeProvider(filter).replace(/ plus$/, "").trim();
  const p = normalizeProvider(providerName);
  if (!f || !p) return false;

  // Apple TV / Apple TV+: native catalog only (plus Apple's own Amazon channel).
  // Rejects "Paramount Plus Apple TV Channel", "Starz Apple TV Channel", etc.
  if (f === "apple tv" || f === "apple") {
    return /^apple tv( plus)?( amazon channel)?$/.test(p);
  }

  // Amazon Prime Video — not "Starz Amazon Channel" / "Apple TV Amazon Channel"
  if (f === "prime video" || f === "amazon prime video" || f === "amazon") {
    return /^amazon prime video( with ads)?$/.test(p);
  }

  // Max / HBO Max
  if (f === "max" || f === "hbo max" || f === "hbo") {
    return /^(hbo )?max\b/.test(p);
  }

  // Paramount+ family, including its Apple/Amazon/Roku channel add-ons
  if (f === "paramount" || f === "paramount plus") {
    return /^paramount( plus)?\b/.test(p);
  }

  // Starz / AMC+ / MGM+ / BritBox / Showtime / Peacock / Disney / Hulu / Netflix
  if (f === "starz") return /^starz\b/.test(p);
  if (f === "amc" || f === "amc plus") return /^amc( plus)?\b/.test(p);
  if (f === "mgm" || f === "mgm plus") return /^mgm( plus)?\b/.test(p);
  if (f === "britbox") return /^britbox\b/.test(p);
  if (f === "showtime") return /^showtime\b/.test(p);
  if (f === "peacock") return /^peacock\b/.test(p);
  if (f === "disney" || f === "disney plus") return /^disney( plus)?\b/.test(p);
  if (f === "hulu") return /^hulu\b/.test(p);
  if (f === "netflix") return /^netflix\b/.test(p);

  // Fallback: provider must start with the filter as a whole-word service name
  const escaped = f.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${escaped}\\b`).test(p);
}

function showOnProvider(show, filter) {
  return (show?.providers || []).some((name) => providerMatches(filter, name));
}

function showOnAnyPreferredProvider(show, preferredProviders) {
  const preferred = preferredProviders || [];
  if (!preferred.length) return false;
  return (show?.providers || []).some((name) =>
    preferred.some((pp) => providerMatches(pp, name))
  );
}

/**
 * TMDB US watch providers dump every storefront that carries a title:
 * vMVPDs (fuboTV, YouTube TV), Prime's channel storefront, cable VOD, free AVOD.
 * Cards only show the first 3 names, so Fubo/Prime steal the "where to watch"
 * slot from the actual home service (Paramount+ for The Agency / Lioness).
 *
 * Prefer native SVOD + collapse add-on variants; drop live/cable/AVOD when a
 * home service is known. Amazon Prime Video is kept only when it *is* the home
 * (or co-home with Netflix), not when it is hosting another service's channel.
 */
const HOME_LABELS = {
  paramount: "Paramount+",
  apple: "Apple TV+",
  netflix: "Netflix",
  max: "HBO Max",
  prime: "Amazon Prime Video",
  peacock: "Peacock",
  disney: "Disney+",
  hulu: "Hulu",
  starz: "Starz",
  amc: "AMC+",
  mgm: "MGM+",
  britbox: "BritBox",
  showtime: "Showtime",
  crunchyroll: "Crunchyroll",
  discovery: "Discovery+",
};

const HOME_ORDER = Object.keys(HOME_LABELS);

/** Services commonly sold as an Amazon Channel — Prime is the storefront, not the home. */
const PRIME_IS_STOREFRONT_FOR = new Set([
  "paramount",
  "max",
  "apple",
  "disney",
  "hulu",
  "peacock",
  "starz",
  "amc",
  "mgm",
  "britbox",
  "showtime",
  "discovery",
]);

function stripChannelHost(normalized) {
  return normalized
    .replace(/ amazon channel$/, "")
    .replace(/ apple tv channel\s*$/, "")
    .replace(/ roku (premium )?channel\s*$/, "")
    .replace(/ with ads$/, "")
    .trim();
}

function isChannelAddon(normalized) {
  return / amazon channel$| apple tv channel| roku (premium )?channel/.test(normalized);
}

function isLiveOrCable(normalized) {
  return (
    /^fubo(tv)?$/.test(normalized) ||
    /^youtube tv$/.test(normalized) ||
    /^sling( tv)?\b/.test(normalized) ||
    /^directv\b/.test(normalized) ||
    /^philo$/.test(normalized) ||
    /^hulu (\+|with )live/.test(normalized) ||
    /^spectrum\b/.test(normalized) ||
    /^xfinity\b/.test(normalized) ||
    /^cox\b/.test(normalized) ||
    /^vidgo$/.test(normalized) ||
    /^frndly\b/.test(normalized) ||
    /^local now$/.test(normalized) ||
    /^dish\b/.test(normalized) ||
    /^optimum\b/.test(normalized)
  );
}

function isFreeAvod(normalized) {
  return (
    /^the roku channel$/.test(normalized) ||
    /^tubi\b/.test(normalized) ||
    /^pluto tv$/.test(normalized) ||
    /^(amazon )?freevee$/.test(normalized) ||
    /^plex$/.test(normalized) ||
    /^crackle$/.test(normalized) ||
    /^fawesome$/.test(normalized) ||
    /^distro ?tv$/.test(normalized)
  );
}

function inferHomeKeyFromProvider(normalized) {
  const core = stripChannelHost(normalized);
  if (/^paramount( plus)?( (premium|essential|with showtime))?$/.test(core)) {
    return "paramount";
  }
  if (/^apple tv( plus)?$/.test(core)) return "apple";
  if (/^amazon prime video\b/.test(core) || core === "prime video") return "prime";
  if (/^(hbo )?max$/.test(core) || core === "hbo") return "max";
  if (core === "netflix") return "netflix";
  if (/^disney( plus)?$/.test(core)) return "disney";
  if (core === "hulu") return "hulu";
  if (/^peacock\b/.test(core)) return "peacock";
  if (/^starz\b/.test(core)) return "starz";
  if (/^amc( plus)?$/.test(core)) return "amc";
  if (/^mgm( plus)?$/.test(core)) return "mgm";
  if (core === "britbox") return "britbox";
  if (core === "showtime") return "showtime";
  if (core === "crunchyroll") return "crunchyroll";
  if (/^discovery( plus)?$/.test(core)) return "discovery";
  return null;
}

function inferHomeKeyFromNetwork(name) {
  const n = normalizeProvider(name);
  if (!n || n === "paramount network") return null;
  if (/^paramount( plus)?( with showtime)?$/.test(n)) return "paramount";
  if (/^apple tv/.test(n)) return "apple";
  if (n === "netflix") return "netflix";
  if (n === "max" || n === "hbo" || n === "hbo max") return "max";
  if (/prime video/.test(n) || n === "amazon studios") return "prime";
  if (/^peacock/.test(n)) return "peacock";
  if (/^disney/.test(n)) return "disney";
  if (n === "hulu") return "hulu";
  if (/^starz/.test(n)) return "starz";
  if (/^amc/.test(n)) return "amc";
  if (/^mgm/.test(n)) return "mgm";
  if (n === "showtime") return "showtime";
  return null;
}

function classifyProvider(name) {
  const normalized = normalizeProvider(name);
  if (isLiveOrCable(normalized)) return { kind: "live", home: null };
  const home = inferHomeKeyFromProvider(normalized);
  if (home) {
    return { kind: isChannelAddon(normalized) ? "addon" : "home", home };
  }
  if (isFreeAvod(normalized)) return { kind: "avod", home: null };
  return { kind: "other", home: null };
}

function networkHomeKeys(opts = {}) {
  const names = [
    ...(Array.isArray(opts.networks) ? opts.networks : []),
    opts.network,
  ].filter(Boolean);
  const keys = new Set();
  for (const name of names) {
    const key = inferHomeKeyFromNetwork(name);
    if (key) keys.add(key);
  }
  return keys;
}

function labelsForHomeKeys(keys) {
  return HOME_ORDER.filter((key) => keys.has(key)).map((key) => HOME_LABELS[key]);
}

function curateWatchProviders(names, opts = {}) {
  const list = [...new Set((names || []).map((name) => String(name || "").trim()).filter(Boolean))];
  const netKeys = networkHomeKeys(opts);

  if (!list.length) {
    return labelsForHomeKeys(netKeys);
  }

  const classified = list.map((name) => ({ name, ...classifyProvider(name) }));
  const listedHomes = new Set(
    classified.filter((row) => row.home).map((row) => row.home)
  );
  const svodKeys = new Set([...listedHomes, ...netKeys]);
  const dropLive = svodKeys.size > 0;
  const dropPrimeHome = [...svodKeys].some((key) => PRIME_IS_STOREFRONT_FOR.has(key));

  const kept = classified.filter((row) => {
    if ((row.kind === "live" || row.kind === "avod") && dropLive) return false;
    if (row.kind === "home" && row.home === "prime" && dropPrimeHome) return false;
    return true;
  });

  const byHome = new Map();
  const others = [];
  const lives = [];
  for (const row of kept) {
    if (row.home) {
      const prev = byHome.get(row.home);
      if (!prev || (prev.kind === "addon" && row.kind === "home")) {
        byHome.set(row.home, row);
      }
    } else if (row.kind === "live") {
      lives.push(row.name);
    } else {
      others.push(row.name);
    }
  }

  for (const key of netKeys) {
    if (!byHome.has(key) && HOME_LABELS[key]) {
      byHome.set(key, { kind: "home", home: key, name: HOME_LABELS[key] });
    }
  }

  const homes = HOME_ORDER.filter((key) => byHome.has(key)).map(
    (key) => HOME_LABELS[key]
  );
  const result = [...new Set([...homes, ...others, ...lives])];
  if (result.length) return result;
  return list;
}

function curateShowProviders(show) {
  if (!show || typeof show !== "object") return show;
  const network =
    show.network ||
    (Array.isArray(show.networks) && show.networks[0]) ||
    undefined;
  return {
    ...show,
    providers: curateWatchProviders(show.providers, {
      networks: show.networks,
      network: show.network || network,
    }),
    ...(network && !show.network ? { network } : {}),
  };
}

module.exports = {
  normalizeProvider,
  providerMatches,
  showOnProvider,
  showOnAnyPreferredProvider,
  curateWatchProviders,
  curateShowProviders,
};
