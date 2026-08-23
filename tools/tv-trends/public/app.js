(() => {
  "use strict";

  const $ = (sel) => document.querySelector(sel);
  const SORT_STORAGE_KEY = "tv-trends-sort";
  const LIMIT_STORAGE_KEY = "tv-trends-limit";
  const MINCONF_STORAGE_KEY = "tv-trends-min-confidence";
  const SORT_OPTIONS = new Set([
    "rank",
    "released",
    "lastAired",
    "imdb",
    "tmdb",
    "name",
    "confidence",
    "rt",
  ]);
  const LIMIT_OPTIONS = new Set(["25", "50", "100", "all"]);
  let settings = null;
  let genreBoostDefaults = {};
  let favorites = [];
  let lastNotifyIds = new Set();
  let cachedShows = [];
  let cachedWatchlist = [];
  let cachedWatchedHistory = [];
  let cachedSubscriptions = {
    notifyEmail: "",
    subscriptions: [],
    catalog: [],
    cards: [],
    payingMonthlyCents: 0,
    reminders: [],
    mail: {},
  };
  let _subsEditingId = null;
  let _subsMailOpen = false;
  let _datePop = null;

  function loadSortPreference() {
    try {
      const saved = localStorage.getItem(SORT_STORAGE_KEY);
      if (saved && SORT_OPTIONS.has(saved)) return saved;
    } catch (_) {
      /* ignore */
    }
    return "rank";
  }

  function saveSortPreference(value) {
    try {
      localStorage.setItem(SORT_STORAGE_KEY, value);
    } catch (_) {
      /* ignore */
    }
  }

  function loadLimitPreference() {
    try {
      const saved = localStorage.getItem(LIMIT_STORAGE_KEY);
      if (saved && LIMIT_OPTIONS.has(saved)) return saved;
    } catch (_) {
      /* ignore */
    }
    return "50";
  }

  function saveLimitPreference(value) {
    try {
      localStorage.setItem(LIMIT_STORAGE_KEY, value);
    } catch (_) {
      /* ignore */
    }
  }

  function loadMinConfidencePreference() {
    try {
      const saved = Number(localStorage.getItem(MINCONF_STORAGE_KEY));
      if (Number.isFinite(saved) && saved >= 0 && saved <= 1) return saved;
    } catch (_) {
      /* ignore */
    }
    return 0;
  }

  function saveMinConfidencePreference(value) {
    try {
      localStorage.setItem(MINCONF_STORAGE_KEY, String(value));
    } catch (_) {
      /* ignore */
    }
  }

  function parseLimit(value) {
    if (value === "all" || value == null || value === "") return null;
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : null;
  }

  function applyLimit(shows, limitKey) {
    const n = parseLimit(limitKey);
    if (n == null) return [...(shows || [])];
    return (shows || []).slice(0, n);
  }

  function updateResultsCount(shown, total) {
    const el = $("#results-count");
    if (!el) return;
    if (!total) {
      el.textContent = "";
      return;
    }
    el.textContent =
      shown < total ? `Showing ${shown} of ${total}` : `${total} show${total === 1 ? "" : "s"}`;
  }

  function parseDateMs(value) {
    const ms = Date.parse(value || "");
    return Number.isFinite(ms) ? ms : null;
  }

  function todayISODateLocal() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }

  /**
   * Most recent episode that has already aired.
   * Uses TMDB lastAirDate only — never nextEpisodeDate / scheduled finaleDate
   * (those are often in the future and were floating upcoming shows to the top).
   */
  function lastAiredSortMs(show) {
    const today = todayISODateLocal();
    const iso = String(show?.lastAirDate || "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(iso) || iso > today) return null;
    return parseDateMs(iso);
  }

  function cmpNullableDesc(a, b) {
    if (a == null && b == null) return 0;
    if (a == null) return 1;
    if (b == null) return -1;
    return b - a;
  }

  function sortShows(shows, sortKey) {
    const list = [...(shows || [])];
    const key = SORT_OPTIONS.has(sortKey) ? sortKey : "rank";
    list.sort((a, b) => {
      let cmp = 0;
      switch (key) {
        case "released":
          cmp = cmpNullableDesc(parseDateMs(a.firstAirDate), parseDateMs(b.firstAirDate));
          break;
        case "lastAired":
          cmp = cmpNullableDesc(lastAiredSortMs(a), lastAiredSortMs(b));
          break;
        case "imdb":
          cmp = cmpNullableDesc(a.imdbRating, b.imdbRating);
          break;
        case "tmdb":
          cmp = cmpNullableDesc(a.tmdbRating, b.tmdbRating);
          break;
        case "name":
          cmp = String(a.name || "").localeCompare(String(b.name || ""), undefined, {
            sensitivity: "base",
          });
          break;
        case "confidence":
          cmp = cmpNullableDesc(a.confidence, b.confidence);
          break;
        case "rt":
          cmp = cmpNullableDesc(a.rtScore, b.rtScore);
          break;
        case "rank":
        default:
          cmp = cmpNullableDesc(a.rankScore, b.rankScore);
          break;
      }
      if (cmp !== 0) return cmp;
      // Stable tiebreakers
      cmp = cmpNullableDesc(a.rankScore, b.rankScore);
      if (cmp !== 0) return cmp;
      return String(a.name || "").localeCompare(String(b.name || ""), undefined, {
        sensitivity: "base",
      });
    });
    return list;
  }

  function applySortAndRender(opts = {}) {
    // Never rebuild the results grid while a watchlist drag is in progress — a
    // full re-render would steal main-thread time from the sidebar DnD. User-
    // driven changes (sort/limit/search) pass { force: true } and always render.
    // The quiet window is intentionally NOT checked here: it gates loadDashboard
    // only, and must never block the incremental paint or the next drag.
    if (!opts.force && _watchlistDragActive) return;
    const sortKey = $("#f-sort")?.value || "rank";
    const limitKey = $("#f-limit")?.value || loadLimitPreference();
    const genreFiltered = applyGenreFilter(cachedShows);
    const filtered = filterShowsByKeyword(genreFiltered, $("#f-search")?.value || "");
    const sorted = sortShows(filtered, sortKey);
    const limited = applyLimit(sorted, limitKey);
    updateResultsCount(limited.length, sorted.length);
    const preserve = captureScrollPreserve(opts);
    renderShows(limited, {
      ensureId: opts.anchorId || preserve?.id || null,
      scrollPreserve: preserve,
    });
    restoreScrollPreserve(preserve);
    if (opts.syncSidebar) {
      renderWatchSidebar();
      renderWatchedHistory();
    }
  }

  function captureScrollPreserve(opts = {}) {
    const scroller = document.scrollingElement || document.documentElement;
    const y = scroller.scrollTop;
    const anchorId = opts.anchorId != null ? String(opts.anchorId) : null;
    if (anchorId) {
      const el = document.querySelector(
        `#show-list .card[data-id="${CSS.escape(anchorId)}"]`
      );
      if (el) {
        return {
          type: "anchor",
          id: anchorId,
          top: el.getBoundingClientRect().top,
          y,
        };
      }
    }
    if (opts.preserveScroll) {
      return { type: "y", y };
    }
    return null;
  }

  function restoreScrollPreserve(state) {
    if (!state) return;
    const scroller = document.scrollingElement || document.documentElement;
    const apply = () => {
      if (state.type === "anchor") {
        const el = document.querySelector(
          `#show-list .card[data-id="${CSS.escape(state.id)}"]`
        );
        if (el) {
          const delta = el.getBoundingClientRect().top - state.top;
          if (Math.abs(delta) > 1) scroller.scrollTop += delta;
          return;
        }
        if (Number.isFinite(state.y)) scroller.scrollTop = state.y;
        return;
      }
      if (state.type === "y") scroller.scrollTop = state.y;
    };
    apply();
    requestAnimationFrame(() => {
      apply();
      requestAnimationFrame(apply);
    });
    setTimeout(apply, 0);
    setTimeout(apply, 80);
    setTimeout(apply, 250);
  }

  function filterShowsByKeyword(shows, rawQuery) {
    const query = String(rawQuery || "").trim().toLowerCase();
    if (!query) return shows;
    return shows.filter((show) =>
      String(show.name || "").toLowerCase().includes(query)
    );
  }

  function displayMatchScore(show) {
    // Always prefer the server matchScore (normalized against the full ranked
    // catalog). Never recompute from the filtered on-screen list — that made
    // e.g. Dutton Ranch jump to 100% when higher-ranked watched shows were hidden.
    if (Number.isFinite(Number(show.matchScore))) {
      return Math.round(Number(show.matchScore));
    }
    return Math.round(Number(show.rankScore) || 0);
  }

  function syncSearchClearButton() {
    const input = $("#f-search");
    const clear = $("#f-search-clear");
    if (!input || !clear) return;
    clear.hidden = !String(input.value || "").trim();
  }

  function clearSearchFilter() {
    const input = $("#f-search");
    if (!input) return;
    input.value = "";
    syncSearchClearButton();
    applySortAndRender({ force: true, syncSidebar: true });
    input.focus();
  }

  function upcomingSeasonNumber(show) {
    const nextSeason = Number(show?.nextSeasonNumber);
    if (Number.isFinite(nextSeason) && nextSeason > 0) return Math.round(nextSeason);
    const lastSeason = Number(show?.lastAiredSeasonNumber);
    if (Number.isFinite(lastSeason) && lastSeason > 0) return Math.round(lastSeason) + 1;
    // Between seasons we often enrich against the empty upcoming season payload.
    const season = Number(show?.seasonNumber);
    if (
      Number.isFinite(season) &&
      season > 0 &&
      Number(show?.episodesAired) === 0 &&
      show?.releaseState === "current_season_complete"
    ) {
      return Math.round(season);
    }
    const total = Number(show?.totalSeasons);
    if (Number.isFinite(total) && total > 0) return Math.round(total);
    return null;
  }

  /**
   * Only for seasons that have not started airing yet (between seasons / announced
   * premiere). Mid-run shows have a future nextEpisodeDate too — that is the next
   * episode, not "season starts" (House of the Dragon S3 was mislabeled this way).
   */
  function upcomingSeasonStartLabel(show) {
    const nextMs = Date.parse(show?.nextEpisodeDate || "");
    if (!Number.isFinite(nextMs) || nextMs <= Date.now()) return null;

    const aired = Number(show?.episodesAired);
    if (Number.isFinite(aired) && aired > 0) return null;

    const nextSeason = Number(show?.nextSeasonNumber);
    const lastSeason = Number(show?.lastAiredSeasonNumber);
    const newSeasonAnnounced =
      Number.isFinite(nextSeason) &&
      Number.isFinite(lastSeason) &&
      nextSeason > lastSeason;
    const betweenSeasons =
      show?.releaseState === "current_season_complete" ||
      (aired === 0 &&
        (show?.releaseState === "releasing" || newSeasonAnnounced));

    if (!betweenSeasons && !newSeasonAnnounced) return null;

    const date = formatNumericDate(show.nextEpisodeDate);
    if (!date) return null;
    const seasonNum = upcomingSeasonNumber(show);
    return {
      text: seasonNum
        ? `Next season ${seasonNum} starts ${date}`
        : `Next season starts ${date}`,
      cls: "warn",
    };
  }

  function releaseLabel(show) {
    const upcoming = upcomingSeasonStartLabel(show);
    switch (show.releaseState) {
      case "series_ended":
        return { text: "Series complete", cls: "good" };
      case "current_season_complete":
        if (upcoming) return upcoming;
        return { text: `S${show.seasonNumber || "?"} complete`, cls: "good" };
      case "releasing": {
        if (upcoming) return upcoming;
        const finale = show.finaleDate ? formatNumericDate(show.finaleDate) : null;
        const next = show.nextEpisodeDate ? formatNumericDate(show.nextEpisodeDate) : null;
        const finaleMs = Date.parse(show.finaleDate || "");
        const finaleFuture = Number.isFinite(finaleMs) && finaleMs > Date.now();
        const season = Number(show.seasonNumber);
        const seasonBit = Number.isFinite(season) && season > 0 ? `S${Math.round(season)} ` : "";
        return {
          text: finale && finaleFuture
            ? `${seasonBit}ends ${finale}`
            : next
              ? `Next ep ${next}`
              : finale
                ? `${seasonBit}ended ${finale}`
                : "Releasing",
          cls: "warn",
        };
      }
      case "upcoming":
        return {
          text: show.firstAirDate
            ? `Starts ${formatNumericDate(show.firstAirDate)}`
            : "Upcoming",
          cls: "warn",
        };
      default:
        if (upcoming) return upcoming;
        return { text: "Release unknown", cls: "" };
    }
  }

  function compactReleaseLabel(show) {
    const upcoming = upcomingSeasonStartLabel(show);
    if (upcoming) return upcoming.text;
    if (show.releaseState === "series_ended") return "Series complete";
    if (show.releaseState === "current_season_complete") return "Season complete";
    if (show.releaseState === "upcoming") {
      return show.firstAirDate
        ? `Starts ${formatNumericDate(show.firstAirDate)}`
        : "Upcoming";
    }
    if (show.releaseState === "releasing") {
      const finaleMs = Date.parse(show.finaleDate || "");
      const season = Number(show.seasonNumber);
      const seasonBit = Number.isFinite(season) && season > 0 ? `S${Math.round(season)} ` : "";
      if (Number.isFinite(finaleMs) && finaleMs > Date.now()) {
        return `${seasonBit}ends ${formatNumericDate(show.finaleDate)}`;
      }
      if (show.nextEpisodeDate) {
        return `Next ep ${formatNumericDate(show.nextEpisodeDate)}`;
      }
      if (show.finaleDate) return `${seasonBit}ended ${formatNumericDate(show.finaleDate)}`;
      return "Releasing now";
    }
    if (show.nextEpisodeDate) {
      return `Next ep ${formatNumericDate(show.nextEpisodeDate)}`;
    }
    return "Release unknown";
  }

  /** Friendly short date like 9/23/26. */
  function formatNumericDate(value) {
    const date = new Date(`${String(value).slice(0, 10)}T12:00:00`);
    if (Number.isNaN(date.getTime())) return String(value || "");
    const m = date.getMonth() + 1;
    const d = date.getDate();
    const y = String(date.getFullYear()).slice(-2);
    return `${m}/${d}/${y}`;
  }

  /** Best-effort RT TV URL from scraped slug or title + premiere year. */
  function rottenTomatoesUrl(show) {
    if (show?.rtUrl) return show.rtUrl;
    if (show?.rtSlug) return `https://www.rottentomatoes.com/tv/${show.rtSlug}`;
    const name = String(show?.name || "").trim();
    if (!name) return null;
    const slug = name
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/&/g, " and ")
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .replace(/_+/g, "_");
    if (!slug) {
      return `https://www.rottentomatoes.com/search?search=${encodeURIComponent(name)}`;
    }
    // Prefer title_year when known — bare slugs often hit older namesakes
    // (e.g. /tv/the_boys → 1993, not the 2019 Amazon series).
    const year = String(show?.firstAirDate || "").slice(0, 4);
    if (/^\d{4}$/.test(year)) return `https://www.rottentomatoes.com/tv/${slug}_${year}`;
    return `https://www.rottentomatoes.com/tv/${slug}`;
  }

  function formatShortDate(value) {
    return formatNumericDate(value);
  }

  function formatAirDate(value) {
    const date = new Date(`${value}T12:00:00`);
    if (Number.isNaN(date.getTime())) return String(value || "");
    return date.toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
  }

  function lastAiredDate(show) {
    const raw = show?.lastAirDate || show?.finaleDate || null;
    if (!raw) return null;
    const formatted = formatAirDate(raw);
    return formatted || null;
  }

  /** Shorter provider labels for card chips; title attr keeps the full name. */
  function providerDisplayName(name) {
    return String(name || "")
      .replace(/^Amazon Prime Video with Ads$/i, "Prime Video (Ads)")
      .replace(/^Amazon Prime Video$/i, "Prime Video")
      .replace(/\bParamount Plus\b/i, "Paramount+")
      .replace(/\bDisney Plus\b/i, "Disney+")
      .trim();
  }

  function isForeignLanguageShow(show) {
    const language = String(show?.originalLanguage || "").trim().toLowerCase();
    if (language) return language !== "en";
    const englishMarkets = new Set(["US", "GB", "CA", "AU", "NZ", "IE"]);
    const countries = (show?.originCountry || [])
      .map((country) => String(country || "").trim().toUpperCase())
      .filter(Boolean);
    return countries.length > 0 && countries.every((country) => !englishMarkets.has(country));
  }

  function languageDisplayName(code) {
    const lang = String(code || "").trim().toLowerCase();
    if (!lang) return null;
    try {
      const name = new Intl.DisplayNames(["en"], { type: "language" }).of(lang);
      if (name && name.toLowerCase() !== lang) return name;
    } catch {
      /* ignore */
    }
    return lang.toUpperCase();
  }

  function foreignLanguageChip(show) {
    if (!isForeignLanguageShow(show)) return "";
    const langName = languageDisplayName(show.originalLanguage);
    const label = langName ? `Foreign · ${langName}*` : "Foreign language*";
    const title = langName
      ? `Original language: ${langName} (${String(show.originalLanguage).trim().toLowerCase()})`
      : "Derived from origin country (language code missing)";
    return `<span class="chip inferred-theme" title="${escapeAttr(title)}">${escapeHtml(label)}</span>`;
  }

  function posterEl(show) {
    if (show.posterUrl) {
      return `<img class="poster" src="${escapeAttr(show.posterUrl)}" alt="" loading="lazy" />`;
    }
    return `<div class="poster placeholder">No poster</div>`;
  }

  function escapeHtml(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }
  function escapeAttr(s) {
    return escapeHtml(s).replace(/'/g, "&#39;");
  }

  function synopsisText(show) {
    return String(show.overview || "").trim();
  }

  function premiereYear(show) {
    const raw = String(show?.firstAirDate || "").slice(0, 4);
    return /^\d{4}$/.test(raw) ? raw : null;
  }

  function seasonCount(show) {
    const n = Number(show?.totalSeasons ?? show?.seasonNumber);
    return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
  }

  function isMiniseries(show) {
    return String(show?.type || "").toLowerCase() === "miniseries";
  }

  function formatSeasonLabel(show, { titleCase = false } = {}) {
    if (isMiniseries(show)) {
      const eps = Number(show.totalEpisodes ?? show.episodesTotal);
      const epsBit =
        Number.isFinite(eps) && eps > 0
          ? ` · ${Math.round(eps)} ep${Math.round(eps) === 1 ? "" : "s"}`
          : "";
      return titleCase ? `Miniseries${epsBit}` : `miniseries${epsBit}`;
    }
    const seasons = seasonCount(show);
    if (seasons == null) return null;
    return seasons === 1 ? "1 season" : `${seasons} seasons`;
  }

  function latestSeasonEpisodeLabel(show) {
    const season = Number(show?.seasonNumber);
    const aired = Number(show?.episodesAired);
    const total = Number(show?.episodesTotal);
    if (
      !Number.isFinite(season) ||
      season <= 0 ||
      !Number.isFinite(aired) ||
      aired < 0 ||
      !Number.isFinite(total) ||
      total <= 0 ||
      aired > total
    ) {
      return null;
    }
    // Older cache rows could pair an empty announced season with the total
    // episode count for the entire series. Suppress that known-bad shape.
    if (aired === 0 && show.releaseState === "current_season_complete") return null;
    const count = Math.round(total);
    return `S${Math.round(season)} · ${Math.round(aired)} of ${count} episode${count === 1 ? "" : "s"}`;
  }

  /**
   * TMDB series status → short renewal note for the aired-line.
   * Returning Series / In Production after a finished season ≈ renewed.
   */
  function seriesRenewalLabel(show) {
    const status = String(show?.status || "").toLowerCase();
    if (!status) return null;

    if (/cancel/.test(status)) return "Canceled";
    if (/ended/.test(status)) {
      if (
        show.releaseState === "series_ended" ||
        show.releaseState === "current_season_complete"
      ) {
        return "Ended";
      }
      return null;
    }

    const continuing =
      /returning/.test(status) ||
      /in production/.test(status) ||
      /planned/.test(status) ||
      show?.inProduction === true;
    if (!continuing) return null;

    const nextSeason = Number(show?.nextSeasonNumber);
    const lastSeason = Number(show?.lastAiredSeasonNumber);
    const nextSeasonAnnounced =
      Number.isFinite(nextSeason) &&
      Number.isFinite(lastSeason) &&
      nextSeason > lastSeason;

    // Mid-run: already airing — "Renewed" is noise next to episode progress.
    if (show.releaseState === "releasing" && Number(show.episodesAired) > 0) {
      return null;
    }

    if (nextSeasonAnnounced) {
      return `Renewed for S${Math.round(nextSeason)}`;
    }
    if (
      show.releaseState === "current_season_complete" ||
      show.releaseState === "series_ended" ||
      (Number(show.episodesAired) === 0 && show.releaseState !== "upcoming")
    ) {
      return "Renewed";
    }
    return null;
  }

  function titleMetaHtml(show, { includeLastAired = true } = {}) {
    const parts = [];
    const year = premiereYear(show);
    const seasonLabel = formatSeasonLabel(show);
    const lastAired = includeLastAired ? lastAiredDate(show) : null;
    if (year) parts.push(`<span class="year">(${escapeHtml(year)})</span>`);
    if (seasonLabel) {
      parts.push(`<span class="seasons${isMiniseries(show) ? " miniseries" : ""}">${escapeHtml(seasonLabel)}</span>`);
    }
    if (lastAired) {
      parts.push(`<span class="last-aired" title="Last episode aired">last aired ${escapeHtml(lastAired)}</span>`);
    }
    return parts.length ? ` <span class="title-meta">${parts.join('<span class="title-meta-sep">·</span>')}</span>` : "";
  }

  function cardHtml(show) {
    const rel = releaseLabel(show);
    const bd = show.scoreBreakdown || {};
    const providers = (show.providers || []).slice(0, 3).map((p) =>
      `<span class="chip provider-chip" title="${escapeAttr(p)}">${escapeHtml(providerDisplayName(p))}</span>`
    ).join("");
    const genreList = show.genres || [];
    const themeList = show.inferredThemes || [];
    const genres = genreList.slice(0, 3).map((g) => `<span class="chip">${escapeHtml(g)}</span>`).join("");
    const inferredThemes = themeList.slice(0, 2).map((theme) =>
      `<span class="chip inferred-theme" title="Inferred from synopsis/keywords">${escapeHtml(theme.label)}*</span>`
    ).join("");
    const foreignChip = foreignLanguageChip(show);
    const overflow = Math.max(0, genreList.length - 3) + Math.max(0, themeList.length - 2);
    const overflowNames = [...genreList.slice(3), ...themeList.slice(2).map((t) => `${t.label}*`)].join(", ");
    const moreChip = overflow > 0
      ? `<span class="chip chip-more" title="${escapeAttr(overflowNames)}">+${overflow}</span>`
      : "";
    const why = (show.why || show.reasons || []).map((r) => `<li>${escapeHtml(r)}</li>`).join("");
    const imdbHref = show.imdbId
      ? `https://www.imdb.com/title/${show.imdbId}/`
      : null;
    const tmdbHref = show.tmdbId
      ? `https://www.themoviedb.org/tv/${show.tmdbId}`
      : null;
    const rtHref = rottenTomatoesUrl(show);
    const traktHref = show.trakt?.links?.[0] || null;
    const imdbLink = imdbHref
      ? `<a href="${escapeAttr(imdbHref)}" target="_blank" rel="noopener">IMDb</a>`
      : "";
    const tmdbLink = tmdbHref
      ? `<a href="${escapeAttr(tmdbHref)}" target="_blank" rel="noopener">TMDB</a>`
      : "";
    const rtLink = rtHref
      ? `<a href="${escapeAttr(rtHref)}" target="_blank" rel="noopener">RT</a>`
      : "";
    const traktLink = traktHref
      ? `<a href="${escapeAttr(traktHref)}" target="_blank" rel="noopener">Trakt</a>`
      : "";

    const metric = (inner, href, label) =>
      href
        ? `<a class="metric metric-link" href="${escapeAttr(href)}" target="_blank" rel="noopener" title="${escapeAttr(`Open on ${label}`)}">${inner}</a>`
        : `<span class="metric">${inner}</span>`;

    const imdbMetric = metric(
      `<span class="m-ico m-star" aria-hidden="true">★</span><strong>${show.imdbRating ?? "—"}</strong> IMDb${show.imdbVotes ? ` (${fmt(show.imdbVotes)})` : ""}`,
      imdbHref,
      "IMDb"
    );
    const tmdbMetric = metric(
      `<span class="m-ico m-tmdb" aria-hidden="true">${ICONS.tmdb}</span><strong>${show.tmdbRating ?? "—"}</strong> TMDB`,
      tmdbHref,
      "TMDB"
    );
    const rtMetric =
      show.rtScore != null
        ? metric(
            `🍅 <strong>${escapeHtml(show.rtScore)}%</strong> RT`,
            rtHref,
            "Rotten Tomatoes"
          )
        : show.rtAudienceScore != null
          ? metric(
              `🍿 <strong>${escapeHtml(show.rtAudienceScore)}%</strong> RT audience`,
              rtHref,
              "Rotten Tomatoes"
            )
          : "";
    const traktMetric = metric(
      `<span class="m-ico m-trakt" aria-hidden="true">${ICONS.trakt}</span><strong>${show.trakt?.watchers || 0}</strong> Trakt`,
      traktHref,
      "Trakt"
    );

    const lastAired = lastAiredDate(show);
    const episodeProgress = latestSeasonEpisodeLabel(show);
    const renewal = seriesRenewalLabel(show);
    const upcomingStart = upcomingSeasonStartLabel(show)?.text || null;
    const airingDetails = [
      upcomingStart,
      !upcomingStart && lastAired ? `last aired ${lastAired}` : null,
      episodeProgress,
      renewal,
    ].filter(Boolean);
    const synopsis = synopsisText(show);
    const consensusBox = show.discrepancy
      ? '<div class="stat-box stat-plain bad">Sources disagree</div>'
      : '<div class="stat-box stat-plain good">Consensus OK</div>';

    return `
      <article class="card" data-id="${escapeAttr(show.tmdbId)}">
        <div class="card-main">
          ${posterEl(show)}
          <div class="card-head-zone">
            <div class="card-head">
              <h2>${escapeHtml(show.rank)}. ${escapeHtml(show.name)}${titleMetaHtml(show, { includeLastAired: false })}</h2>
            </div>
            ${airingDetails.length ? `<p class="aired-line" title="Latest season progress and series status">${airingDetails.map((item) => escapeHtml(item)).join('<span class="title-meta-sep">·</span>')}</p>` : ""}
            <div class="stat-row">
              <div class="stat-box score-box">
                <strong title="Underlying ranking score: ${escapeAttr(show.rankScore)}">${escapeHtml(displayMatchScore(show))}%</strong>
                <span>Match Score</span>
              </div>
              <div class="stat-box stat-plain ${rel.cls}">${escapeHtml(rel.text).replace(" · ", "<br>")}</div>
              ${consensusBox}
            </div>
            <div class="meta provider-row">
              ${show.favorite ? '<span class="chip good">★ On your list</span>' : ""}
              ${show.isProcedural ? '<span class="chip warn">Procedural lean</span>' : ""}
              ${providers}
            </div>
          </div>
          <div class="card-rest">
            <div class="meta genre-row">
              ${genres}
              ${inferredThemes}
              ${foreignChip}
              ${moreChip}
            </div>
            <div class="metrics">
              ${imdbMetric}
              ${tmdbMetric}
              ${rtMetric}
              ${show.metascore != null ? `<span class="metric">Metascore <strong>${escapeHtml(show.metascore)}</strong></span>` : ""}
              ${traktMetric}
              <span class="metric">Confidence <strong>${Math.round((show.confidence || 0) * 100)}%</strong></span>
              <span class="links">${tmdbLink}${imdbLink}${rtLink}${traktLink}</span>
            </div>
            ${synopsis ? `<div class="synopsis-wrap"><p class="synopsis clamped">${escapeHtml(synopsis)}</p></div>` : ""}
            <div class="foot-row">
              ${synopsis ? '<button type="button" class="synopsis-toggle" data-synopsis-toggle>More <span aria-hidden="true">›</span></button>' : ""}
              <details class="why-details">
                <summary>Why this ranks here</summary>
                <div class="breakdown">
                  <div><span>Trakt</span><strong>${bd.trakt ?? "—"}</strong></div>
                  <div><span>Quality</span><strong>${bd.quality ?? "—"}</strong></div>
                  <div><span>Consensus</span><strong>${bd.consensus ?? "—"}</strong></div>
                  <div><span>Preference</span><strong>${bd.preference ?? "—"}</strong></div>
                  <div><span>Taste match</span><strong>${bd.taste ?? "—"}</strong></div>
                  <div><span>Completion</span><strong>${bd.completion ?? "—"}</strong></div>
                  <div><span>Newness</span><strong>${bd.freshness ?? "—"}</strong></div>
                  <div><span>Age factor</span><strong>${bd.agePenalty != null ? `${bd.agePenalty}%` : "—"}</strong></div>
                </div>
                <ul class="why">${why}</ul>
              </details>
            </div>
          </div>
        </div>
        <div class="control-bar">
          <div class="control-group" role="group" aria-label="Watch status">
            <span class="control-group-label">Watch status</span>
            <div class="seg-wrap">
              <div class="seg">
                ${watchBtn(show, "want", "Want to Watch", ICONS.eye)}
                ${watchBtn(show, "watching", "Watching", ICONS.play)}
                ${watchBtn(show, "watched", "Watched", ICONS.check)}
                ${seasonMenuToggleHtml(show)}
              </div>
              ${seasonMenuHtml(show)}
            </div>
          </div>
          <div class="control-group" role="group" aria-label="Reaction">
            <span class="control-group-label">Reaction</span>
            <div class="seg">
              ${reactionBtn(show, "dislike", "Didn't Like", "👎")}
              ${reactionBtn(show, "like", "Liked", "👍")}
              ${reactionBtn(show, "love", "Loved", "❤️")}
            </div>
          </div>
          <div class="control-group" role="group" aria-label="Other">
            <span class="control-group-label">Other</span>
            <div class="seg-other">
              <span class="seg">${watchBtn(show, "not_for_us", "Not for Us", ICONS.ban)}</span>
              <button type="button" class="clear-link" data-clear-all data-id="${escapeAttr(show.tmdbId)}">
                <span class="btn-ico" aria-hidden="true">${ICONS.refresh}</span>Clear
              </button>
            </div>
          </div>
        </div>
      </article>`;
  }

  const ICONS = {
    eye: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/></svg>',
    play: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg>',
    ban: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M5.8 5.8l12.4 12.4"/></svg>',
    refresh: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>',
    tmdb: '<svg viewBox="0 0 24 24" fill="none" stroke="#3ecf8e" stroke-width="2.5"><circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="3.2" fill="#3ecf8e" stroke="none"/></svg>',
    trakt: '<svg viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="4" fill="#ed1c24"/><path d="M7.5 8.2h3.1c1.9 0 3.1 1 3.1 2.55 0 1.05-.55 1.85-1.45 2.25L15 15.8h-2.35l-2.2-2.55H9.7V15.8H7.5V8.2zm2.2 1.7v2.15h.85c.85 0 1.35-.4 1.35-1.1s-.5-1.05-1.35-1.05H9.7z" fill="#fff"/></svg>',
  };

  function watchBtn(show, status, label, icon) {
    const active = (show.watchStatus || "none") === status;
    return `<button type="button" class="btn seg-btn ${active ? "primary" : ""}" data-watch="${status}" data-active="${active ? "1" : "0"}" data-id="${escapeAttr(show.tmdbId)}" aria-pressed="${active}">
      <span class="btn-ico" aria-hidden="true">${icon}</span>${label}
    </button>`;
  }

  function seasonCount(show) {
    const total = Number(show?.totalSeasons ?? show?.seasonNumber);
    return Number.isInteger(total) && total > 0 ? total : 0;
  }

  function watchedSeasons(show) {
    const total = seasonCount(show);
    return [...new Set((show?.seasonsWatched || []).map(Number))]
      .filter((season) => Number.isInteger(season) && season > 0 && season <= total)
      .sort((a, b) => a - b);
  }

  /** Season you are up to = lowest season not yet ticked (null once all are done). */
  function upNextSeason(show) {
    const total = seasonCount(show);
    const watched = new Set(watchedSeasons(show));
    for (let season = 1; season <= total; season += 1) {
      if (!watched.has(season)) return season;
    }
    return null;
  }

  function seasonProgressSummary(show) {
    const watched = watchedSeasons(show);
    const total = seasonCount(show);
    if (!watched.length) return "No seasons ticked yet";
    if (total > 0 && watched.length === total) return "All seasons watched";
    const contiguous = watched.every((season, index) => season === index + 1);
    const done = contiguous ? `Done S1–S${watched.at(-1)}` : `Done S${watched.join(", S")}`;
    const next = upNextSeason(show);
    return next ? `${done} · up next S${next}` : done;
  }

  /** Compact label for sidebar / history — empty string when no season detail. */
  function seasonSidebarLabel(show) {
    const watched = watchedSeasons(show);
    const total = seasonCount(show);
    const current = Number(show.currentSeason);
    const status = show.watchStatus || show.status || "none";
    if (status === "want") {
      if (Number.isInteger(current) && current > 0) {
        return watched.length ? `Continue S${current}` : `Start at S${current}`;
      }
      return "";
    }
    if (status === "watching") {
      const on = Number.isInteger(current) && current > 0 ? current : upNextSeason(show);
      if (!on && !watched.length) return "";
      if (on && watched.length) {
        const contiguous = watched.every((season, index) => season === index + 1);
        const done = contiguous ? `done 1–${watched.at(-1)}` : `done ${watched.join(", ")}`;
        return `On S${on} · ${done}`;
      }
      if (on) return `On S${on}`;
      return "";
    }
    if (status === "watched") {
      if (!watched.length) return "";
      if (total > 0 && watched.length === total) return "All seasons";
      const contiguous = watched.every((season, index) => season === index + 1);
      return contiguous ? `S1–S${watched.at(-1)}` : `S${watched.join(", S")}`;
    }
    return "";
  }

  function lastCompleteSeason(show) {
    if (!show) return null;
    const releaseState = String(show.releaseState || "");
    const lastAired = Number(show.lastAiredSeasonNumber);
    const next = Number(show.nextSeasonNumber);
    const season = Number(show.seasonNumber);
    const total = Number(show.totalSeasons);
    const status = String(show.status || "").toLowerCase();
    if (releaseState === "upcoming") return null;
    if (releaseState === "releasing") {
      const airing = Number.isInteger(next) && next > 0 ? next : Number.isInteger(season) && season > 0 ? season : null;
      return airing > 1 ? airing - 1 : null;
    }
    if (releaseState === "series_ended" || /^(ended|canceled|cancelled)$/.test(status)) {
      if (Number.isInteger(lastAired) && lastAired > 0) return lastAired;
      if (Number.isInteger(total) && total > 0) return total;
      if (Number.isInteger(season) && season > 0) return season;
      return null;
    }
    if (releaseState === "current_season_complete") {
      if (Number.isInteger(lastAired) && lastAired > 0) return lastAired;
      if (Number.isInteger(season) && season > 0) return season;
      return null;
    }
    if (/ended|canceled|cancelled/.test(status)) {
      if (Number.isInteger(lastAired) && lastAired > 0) return lastAired;
      if (Number.isInteger(total) && total > 0) return total;
    }
    return null;
  }

  function seasonsThrough(last) {
    const n = Number(last);
    if (!Number.isInteger(n) || n < 1) return [];
    return Array.from({ length: n }, (_, index) => index + 1);
  }

  function seasonDefaultsForStatus(show, status) {
    if (status === "not_for_us" || status === "none") {
      return { seasonsWatched: [], currentSeason: null };
    }
    if (status === "watched") {
      const last = lastCompleteSeason(show);
      if (last == null) return {};
      return { seasonsWatched: seasonsThrough(last), currentSeason: null };
    }
    if (status === "want" || status === "watching") {
      return { currentSeason: upNextSeason(show) || 1 };
    }
    return {};
  }

  function seasonMenuToggleHtml(show) {
    if (seasonCount(show) < 1) return "";
    const watched = watchedSeasons(show);
    const badge = watched.length ? `${watched.length}/${seasonCount(show)}` : "";
    return `<button type="button" class="btn seg-btn season-toggle" data-season-menu="${escapeAttr(show.tmdbId)}"
      aria-label="Choose watched seasons" aria-haspopup="true" aria-expanded="false" title="Choose watched seasons">
      ${badge ? `<span class="season-toggle-badge">${escapeHtml(badge)}</span>` : ""}<span class="season-caret" aria-hidden="true">▾</span>
    </button>`;
  }

  // `.card` uses content-visibility:auto, which applies paint containment: it
  // clips descendants to the card box AND acts as a containing block for
  // position:fixed. Only the top layer escapes that, so the picker is a popover.
  const SUPPORTS_POPOVER =
    typeof HTMLElement !== "undefined" && typeof HTMLElement.prototype.showPopover === "function";

  function seasonMenuInnerHtml(show) {
    const total = seasonCount(show);
    const watched = new Set(watchedSeasons(show));
    const next = upNextSeason(show);
    const rows = Array.from({ length: total }, (_, index) => {
      const season = index + 1;
      const done = watched.has(season);
      const tag = !done && season === next ? '<span class="season-row-tag">Up next</span>' : "";
      return `<button type="button" class="season-row ${done ? "done" : ""}" role="menuitemcheckbox"
        aria-checked="${done}" data-season="${season}" data-id="${escapeAttr(show.tmdbId)}">
        <span class="season-row-tick" aria-hidden="true">${done ? "✓" : ""}</span>
        <span class="season-row-label">Season ${season}</span>
        ${tag}
      </button>`;
    }).join("");
    return `<div class="season-menu-head">${escapeHtml(seasonProgressSummary(show))}</div>
      <div class="season-menu-list">${rows}</div>
      <div class="season-menu-foot">
        <button type="button" class="season-menu-action" data-season-all="${escapeAttr(show.tmdbId)}">All seasons</button>
        <button type="button" class="season-menu-action" data-season-clear="${escapeAttr(show.tmdbId)}">Clear</button>
      </div>`;
  }

  function seasonMenuHtml(show) {
    if (seasonCount(show) < 1) return "";
    const attrs = SUPPORTS_POPOVER ? 'popover="manual"' : "hidden";
    return `<div class="season-menu" data-season-panel="${escapeAttr(show.tmdbId)}" role="menu" ${attrs}>${seasonMenuInnerHtml(show)}</div>`;
  }

  function panelIsOpen(panel) {
    if (!panel) return false;
    return SUPPORTS_POPOVER ? panel.matches(":popover-open") : !panel.hidden;
  }

  function seasonMenuOpen() {
    return [...document.querySelectorAll("[data-season-panel]")].some(panelIsOpen);
  }

  function toggleForPanel(panel) {
    const id = panel?.dataset?.seasonPanel;
    if (!id) return null;
    return document.querySelector(`[data-season-menu="${CSS.escape(String(id))}"]`);
  }

  /** Anchor the top-layer panel to its caret, flipping up when short on room. */
  function positionSeasonMenu(panel) {
    const toggle = toggleForPanel(panel);
    if (!toggle) return;
    const anchor = toggle.getBoundingClientRect();
    const width = panel.offsetWidth || 240;
    const height = panel.offsetHeight || 200;
    const margin = 8;
    let left = anchor.right - width;
    left = Math.max(margin, Math.min(left, window.innerWidth - width - margin));
    let top = anchor.bottom + 6;
    if (top + height > window.innerHeight - margin) {
      top = anchor.top - height - 6 >= margin ? anchor.top - height - 6 : Math.max(margin, window.innerHeight - height - margin);
    }
    panel.style.left = `${Math.round(left)}px`;
    panel.style.top = `${Math.round(top)}px`;
  }

  function openSeasonMenu(panel) {
    if (!panel) return;
    closeSeasonMenus(panel);
    if (SUPPORTS_POPOVER) {
      if (!panel.matches(":popover-open")) panel.showPopover();
    } else {
      panel.hidden = false;
    }
    positionSeasonMenu(panel);
    toggleForPanel(panel)?.setAttribute("aria-expanded", "true");
  }

  function closeSeasonMenus(except = null) {
    const wasOpen = seasonMenuOpen();
    document.querySelectorAll("[data-season-panel]").forEach((panel) => {
      if (panel === except) return;
      if (SUPPORTS_POPOVER) {
        if (panel.matches(":popover-open")) panel.hidePopover();
      } else {
        panel.hidden = true;
      }
      toggleForPanel(panel)?.setAttribute("aria-expanded", "false");
    });
    // A reload deferred while the picker was open (e.g. "hide watched" would
    // have pulled the card out from under it) runs once the menu is dismissed.
    if (wasOpen && !seasonMenuOpen() && _deferredReloadAnchorId !== undefined) {
      const anchorId = _deferredReloadAnchorId;
      _deferredReloadAnchorId = undefined;
      scheduleDashboardReload(anchorId);
    }
  }

  /** Repaint one card's picker in place so the grid never re-renders on a tick. */
  function refreshSeasonMenu(id, show) {
    const panel = document.querySelector(`[data-season-panel="${CSS.escape(String(id))}"]`);
    if (panel) {
      panel.innerHTML = seasonMenuInnerHtml(show);
      if (panelIsOpen(panel)) positionSeasonMenu(panel);
    }
    const toggle = document.querySelector(`[data-season-menu="${CSS.escape(String(id))}"]`);
    if (toggle) {
      const expanded = toggle.getAttribute("aria-expanded") || "false";
      toggle.outerHTML = seasonMenuToggleHtml(show);
      document
        .querySelector(`[data-season-menu="${CSS.escape(String(id))}"]`)
        ?.setAttribute("aria-expanded", expanded);
    }
  }

  function saveSeasons(id, show, seasonsWatched) {
    const patch = { seasonsWatched, currentSeason: null };
    const nextShow = { ...show, ...patch };
    patch.currentSeason = upNextSeason(nextShow);
    nextShow.currentSeason = patch.currentSeason;
    applyOptimisticWatch(id, patch);
    refreshSeasonMenu(id, nextShow);
    void setSeasonProgress(id, seasonsWatched, patch.currentSeason, nextShow);
    noteUserBrowsing();
  }

  function reactionBtn(show, reaction, label, icon) {
    const active = (show.reaction || "none") === reaction;
    const tone =
      reaction === "love" ? "reaction-love" :
      reaction === "like" ? "reaction-like" :
      reaction === "dislike" ? "reaction-dislike" : "";
    return `<button type="button" class="btn seg-btn ${tone} ${active ? "primary" : ""}" data-reaction="${reaction}" data-active="${active ? "1" : "0"}" data-id="${escapeAttr(show.tmdbId)}" aria-pressed="${active}">
      <span class="btn-ico btn-ico-emoji" aria-hidden="true">${icon}</span>${label}
    </button>`;
  }

  function watchMetadata(show) {
    return {
      name: show.name,
      posterUrl: show.posterUrl,
      providers: show.providers,
      network: show.network,
      overview: show.overview,
      genres: show.genres,
      keywords: show.keywords,
      inferredThemes: show.inferredThemes,
      inferredTags: show.inferredTags || show.tags,
      releaseState: show.releaseState,
      nextEpisodeDate: show.nextEpisodeDate,
      firstAirDate: show.firstAirDate,
      seasonNumber: show.seasonNumber,
      nextSeasonNumber: show.nextSeasonNumber,
      lastAiredSeasonNumber: show.lastAiredSeasonNumber,
      episodesAired: show.episodesAired,
      totalSeasons: show.totalSeasons,
      totalEpisodes: show.totalEpisodes,
      type: show.type,
      imdbRating: show.imdbRating,
      imdbVotes: show.imdbVotes,
      tmdbRating: show.tmdbRating,
      tmdbVotes: show.tmdbVotes,
      isProcedural: show.isProcedural,
    };
  }

  async function setWatchStatus(tmdbId, status, show) {
    await fetch("/api/watch-state", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        tmdbId,
        status,
        ...(show ? { show: watchMetadata(show) } : {}),
      }),
    });
  }

  async function setSeasonProgress(tmdbId, seasonsWatched, currentSeason, show) {
    await fetch("/api/watch-state", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        tmdbId,
        seasonsWatched,
        currentSeason,
        ...(show ? { show: watchMetadata(show) } : {}),
      }),
    });
  }

  async function setReaction(tmdbId, reaction, show) {
    await fetch("/api/reaction", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        tmdbId,
        reaction,
        ...(show ? { show: watchMetadata(show) } : {}),
      }),
    });
  }

  function overallRankNumber(show) {
    const direct = Number(show?.rank);
    if (Number.isFinite(direct) && direct > 0) return Math.round(direct);
    const id = String(show?.tmdbId || "");
    if (!id) return null;
    const cached = cachedShows.find((row) => String(row.tmdbId) === id);
    const fallback = Number(cached?.rank);
    return Number.isFinite(fallback) && fallback > 0 ? Math.round(fallback) : null;
  }

  function sidebarItemHtml(show) {
    const provider = show.network || show.providers?.[0] || "Provider unknown";
    const poster = show.posterUrl
      ? `<img src="${escapeAttr(show.posterUrl)}" alt="" loading="lazy" />`
      : `<div class="watch-quick-poster placeholder">No poster</div>`;
    const seasonLabel = seasonSidebarLabel(show);
    const rank = overallRankNumber(show);
    const rankHtml = rank
      ? `<span class="watch-rank" title="Overall rank #${rank}">#${rank}</span>`
      : "";
    const title = show.name || `TMDB #${show.tmdbId}`;
    return `
      <article class="watch-quick-card" data-watchlist-id="${escapeAttr(show.tmdbId)}"
        role="button" tabindex="0" aria-label="Find ${escapeAttr(title)} in ranked shows${rank ? `, overall rank ${rank}` : ""}">
        <span class="watch-drag-handle" role="button" tabindex="0" draggable="true"
          aria-label="Drag to reorder ${escapeAttr(show.name || "show")}" title="Drag to reorder">⋮⋮</span>
        ${poster}
        <div class="watch-quick-copy">
          <strong>${rankHtml}${escapeHtml(title)}${titleMetaHtml(show)}</strong>
          <span>${escapeHtml(provider)}</span>
          <small>${escapeHtml(compactReleaseLabel(show))}</small>
          ${seasonLabel ? `<small class="season-sidebar-label">${escapeHtml(seasonLabel)}</small>` : ""}
        </div>
        <button class="watch-quick-remove" type="button" aria-label="Remove ${escapeAttr(show.name || "show")} from list"
          data-watch-remove="${escapeAttr(show.tmdbId)}">✕</button>
      </article>`;
  }

  function visibleSidebarItems(items) {
    return filterShowsByKeyword(applyGenreFilter(items || []), $("#f-search")?.value || "");
  }

  function renderWatchSidebar(items) {
    if (items) cachedWatchlist = items;
    const visible = visibleSidebarItems(cachedWatchlist);
    const root = $("#watch-sidebar-content");
    const count = $("#watch-sidebar-count");
    if (!root || !count) return;
    const wanted = visible.filter((show) => show.watchStatus === "want");
    const watching = visible.filter((show) => show.watchStatus === "watching");
    count.textContent = String(wanted.length + watching.length);
    root.innerHTML = [
      ["Want to watch", "want", wanted],
      ["Watching", "watching", watching],
    ]
      .map(
        ([label, status, shows]) => `
          <section class="watch-quick-section" data-watch-section="${status}">
            <div class="watch-quick-heading"><h2>${label}</h2><span>${shows.length}</span></div>
            ${
              shows.length
                ? `<div class="watch-quick-list" data-watch-list="${status}">${shows.map(sidebarItemHtml).join("")}</div>`
                : `<p class="watch-sidebar-empty">Nothing here yet.</p>`
            }
          </section>`
      )
      .join("");

    root.querySelectorAll(".watch-quick-card").forEach((item) => {
      const activate = (event) => {
        if (event.target.closest("[data-watch-remove], .watch-drag-handle")) return;
        if (event.type === "keydown" && !["Enter", " "].includes(event.key)) return;
        // HTML5 DnD fires a click after drop — ignore it or we scroll the main
        // grid and fight chunked card painting right when the user re-drags.
        if (Date.now() < _suppressWatchlistClickUntil) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        event.preventDefault();
        const id = String(item.dataset.watchlistId || "");
        const card = id
          ? document.querySelector(`#show-list .card[data-id="${CSS.escape(id)}"]`)
          : null;
        if (card) {
          card.scrollIntoView({ behavior: "smooth", block: "center" });
          card.classList.remove("watchlist-highlight");
          requestAnimationFrame(() => card.classList.add("watchlist-highlight"));
          setTimeout(() => card.classList.remove("watchlist-highlight"), 1800);
        } else if (id) {
          window.open(
            `https://www.themoviedb.org/tv/${encodeURIComponent(id)}`,
            "_blank",
            "noopener"
          );
        }
      };
      item.addEventListener("click", activate);
      item.addEventListener("keydown", activate);
    });
    bindWatchlistDragAndDrop(root);
    root.querySelectorAll("[data-watch-remove]").forEach((button) => {
      button.addEventListener("click", async (event) => {
        event.stopPropagation();
        button.disabled = true;
        await setWatchStatus(button.dataset.watchRemove, "none");
        await loadDashboard();
      });
    });
  }

  function historyItemHtml(show) {
    const poster = show.posterUrl
      ? `<img src="${escapeAttr(show.posterUrl)}" alt="" loading="lazy" />`
      : `<div class="watch-quick-poster placeholder">No poster</div>`;
    const reaction = show.reaction || "none";
    const seasonLabel = seasonSidebarLabel({ ...show, watchStatus: "watched" });
    return `
      <article class="history-card" data-history-id="${escapeAttr(show.tmdbId)}">
        ${poster}
        <div class="watch-quick-copy">
          <strong>${escapeHtml(show.name || `TMDB #${show.tmdbId}`)}${titleMetaHtml(show)}</strong>
          <span>${escapeHtml(show.network || show.providers?.[0] || "Metadata unavailable")}</span>
          ${seasonLabel ? `<small class="season-sidebar-label">${escapeHtml(seasonLabel)}</small>` : ""}
        </div>
        <select data-history-status="${escapeAttr(show.tmdbId)}" aria-label="Change status for ${escapeAttr(show.name || "show")}">
          <option value="watched" selected>Watched</option>
          <option value="watching">Watching</option>
          <option value="want">Want</option>
          <option value="not_for_us">Not for us</option>
          <option value="none">Clear</option>
        </select>
        <select data-history-reaction="${escapeAttr(show.tmdbId)}" aria-label="Change reaction for ${escapeAttr(show.name || "show")}">
          <option value="none"${reaction === "none" ? " selected" : ""}>No reaction</option>
          <option value="dislike"${reaction === "dislike" ? " selected" : ""}>Didn't like</option>
          <option value="like"${reaction === "like" ? " selected" : ""}>Liked</option>
          <option value="love"${reaction === "love" ? " selected" : ""}>Loved</option>
        </select>
      </article>`;
  }

  function renderWatchedHistory(items) {
    if (items) cachedWatchedHistory = items;
    const visible = visibleSidebarItems(cachedWatchedHistory);
    const root = $("#watched-history-content");
    const count = $("#watched-history-count");
    if (!root || !count) return;
    count.textContent = String(visible.length);
    root.innerHTML = visible.length
      ? `<div class="history-list">${visible.map(historyItemHtml).join("")}</div>`
      : `<p class="watch-sidebar-empty">No watched shows yet.</p>`;
    root.querySelectorAll("[data-history-status]").forEach((select) => {
      select.addEventListener("change", async () => {
        select.disabled = true;
        const show = cachedWatchedHistory.find(
          (item) => String(item.tmdbId) === select.dataset.historyStatus
        );
        await setWatchStatus(select.dataset.historyStatus, select.value, show);
        await loadDashboard();
      });
    });
    root.querySelectorAll("[data-history-reaction]").forEach((select) => {
      select.addEventListener("change", async () => {
        select.disabled = true;
        const show = cachedWatchedHistory.find(
          (item) => String(item.tmdbId) === select.dataset.historyReaction
        );
        await setReaction(select.dataset.historyReaction, select.value, show);
        await loadDashboard();
      });
    });
  }

  function formatCents(cents) {
    const n = Number(cents) || 0;
    return `$${(n / 100).toFixed(2)}`;
  }

  function todayInputDate() {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  }

  function parseISODateValue(iso) {
    const match = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) return null;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const date = new Date(year, month - 1, day);
    if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
      return null;
    }
    return date;
  }

  function formatDateLabel(iso) {
    const date = parseISODateValue(iso);
    if (!date) return "";
    return date.toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
  }

  function datePickerHtml(name, value, { optional = false, emptyLabel = "Pick a date" } = {}) {
    const hasValue = Boolean(parseISODateValue(value));
    return `
      <div class="subs-datepicker" data-date-picker data-optional="${optional ? "1" : "0"}" data-empty-label="${escapeAttr(emptyLabel)}">
        <input type="hidden" name="${escapeAttr(name)}" value="${escapeAttr(hasValue ? value : "")}" />
        <button type="button" class="subs-control subs-date-btn" data-date-toggle aria-haspopup="dialog" aria-label="${escapeAttr(emptyLabel)}">
          <span data-date-label class="${hasValue ? "" : "subs-date-placeholder"}">${escapeHtml(hasValue ? formatDateLabel(value) : emptyLabel)}</span>
        </button>
      </div>`;
  }

  function closeDatePicker() {
    if (!_datePop) return;
    _datePop.remove();
    _datePop = null;
    document.removeEventListener("mousedown", onDatePickerOutside, true);
    document.removeEventListener("keydown", onDatePickerKey);
  }

  function onDatePickerOutside(event) {
    if (_datePop?.contains(event.target)) return;
    if (event.target.closest?.("[data-date-toggle]")) return;
    closeDatePicker();
  }

  function onDatePickerKey(event) {
    if (event.key === "Escape") closeDatePicker();
  }

  function setDatePickerValue(wrap, iso) {
    const hidden = wrap.querySelector('input[type="hidden"]');
    const label = wrap.querySelector("[data-date-label]");
    const emptyLabel = wrap.dataset.emptyLabel || "Pick a date";
    hidden.value = iso || "";
    if (iso) {
      label.textContent = formatDateLabel(iso);
      label.classList.remove("subs-date-placeholder");
    } else {
      label.textContent = emptyLabel;
      label.classList.add("subs-date-placeholder");
    }
  }

  function calendarMonthHtml(viewYear, viewMonth, selectedIso, todayIso, optional) {
    const first = new Date(viewYear, viewMonth - 1, 1);
    const startPad = first.getDay();
    const daysInMonth = new Date(viewYear, viewMonth, 0).getDate();
    const title = first.toLocaleDateString(undefined, { month: "long", year: "numeric" });
    const cells = [];
    for (let i = 0; i < startPad; i += 1) {
      cells.push('<span class="subs-cal-day is-pad"></span>');
    }
    for (let day = 1; day <= daysInMonth; day += 1) {
      const iso = `${viewYear}-${String(viewMonth).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      const cls = [
        "subs-cal-day",
        iso === selectedIso ? "is-selected" : "",
        iso === todayIso ? "is-today" : "",
      ].filter(Boolean).join(" ");
      cells.push(`<button type="button" class="${cls}" data-cal-day="${iso}">${day}</button>`);
    }
    return `
      <div class="subs-cal-head">
        <button type="button" class="subs-cal-nav" data-cal-nav="-1" aria-label="Previous month">‹</button>
        <strong>${escapeHtml(title)}</strong>
        <button type="button" class="subs-cal-nav" data-cal-nav="1" aria-label="Next month">›</button>
      </div>
      <div class="subs-cal-week" aria-hidden="true">
        <span>Su</span><span>Mo</span><span>Tu</span><span>We</span><span>Th</span><span>Fr</span><span>Sa</span>
      </div>
      <div class="subs-cal-grid">${cells.join("")}</div>
      <div class="subs-cal-foot">
        <button type="button" class="btn small ghost" data-cal-today>Today</button>
        ${optional ? `<button type="button" class="btn small ghost" data-cal-clear>Clear</button>` : ""}
      </div>`;
  }

  function placeDatePicker(anchor) {
    if (!_datePop) return;
    const rect = anchor.getBoundingClientRect();
    const width = _datePop.offsetWidth || 252;
    const height = _datePop.offsetHeight || 300;
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    const below = rect.bottom + 6;
    const top = below + height > window.innerHeight - 8
      ? Math.max(8, rect.top - height - 6)
      : below;
    _datePop.style.left = `${left}px`;
    _datePop.style.top = `${top}px`;
  }

  function openDatePicker(wrap) {
    closeDatePicker();
    const hidden = wrap.querySelector('input[type="hidden"]');
    const optional = wrap.dataset.optional === "1";
    const today = todayInputDate();
    const selected = hidden.value || "";
    const seed = parseISODateValue(selected) || new Date();
    let viewYear = seed.getFullYear();
    let viewMonth = seed.getMonth() + 1;
    const pop = document.createElement("div");
    pop.className = "subs-cal";
    pop.setAttribute("role", "dialog");
    pop.setAttribute("aria-label", "Choose a date");
    const render = () => {
      pop.innerHTML = calendarMonthHtml(
        viewYear,
        viewMonth,
        wrap.querySelector('input[type="hidden"]').value || "",
        today,
        optional
      );
      placeDatePicker(wrap.querySelector("[data-date-toggle]"));
    };
    pop.addEventListener("click", (event) => {
      const nav = event.target.closest("[data-cal-nav]");
      if (nav) {
        const next = new Date(viewYear, viewMonth - 1 + Number(nav.dataset.calNav), 1);
        viewYear = next.getFullYear();
        viewMonth = next.getMonth() + 1;
        render();
        return;
      }
      if (event.target.closest("[data-cal-today]")) {
        setDatePickerValue(wrap, today);
        closeDatePicker();
        return;
      }
      if (event.target.closest("[data-cal-clear]")) {
        setDatePickerValue(wrap, "");
        closeDatePicker();
        return;
      }
      const day = event.target.closest("[data-cal-day]");
      if (day) {
        setDatePickerValue(wrap, day.dataset.calDay);
        closeDatePicker();
      }
    });
    _datePop = pop;
    pop._wrap = wrap;
    document.body.appendChild(pop);
    render();
    document.addEventListener("mousedown", onDatePickerOutside, true);
    document.addEventListener("keydown", onDatePickerKey);
  }

  function bindDatePickers(root) {
    root.querySelectorAll("[data-date-picker]").forEach((wrap) => {
      wrap.querySelector("[data-date-toggle]")?.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (_datePop && _datePop._wrap === wrap) {
          closeDatePicker();
          return;
        }
        openDatePicker(wrap);
      });
    });
  }

  function cycleLabel(cycle) {
    if (cycle === "year") return "year";
    if (cycle === "prepaid") return "prepaid";
    return "mo";
  }

  function billingShort(path) {
    if (path === "amazon") return "Amazon";
    if (path === "apple") return "Apple";
    if (path === "other") return "Other";
    return "Direct";
  }

  function providerColor(key) {
    return (
      {
        netflix: "#e50914",
        max: "#5271ff",
        "apple-tv": "#a2aaad",
        "prime-video": "#00a8e1",
        "disney-plus": "#113ccf",
        "paramount-plus": "#0064ff",
        hulu: "#1ce783",
        peacock: "#f4ad2f",
        starz: "#e5b13a",
        "amc-plus": "#e31c23",
        "mgm-plus": "#c5a572",
        britbox: "#5b8def",
        showtime: "#e31837",
        "youtube-tv": "#ff4d4d",
        fubo: "#f68b1f",
        crunchyroll: "#f47521",
        other: "#6ecbff",
      }[key] || "#6ecbff"
    );
  }

  function subsRadio(name, value, current, label) {
    return `<label class="subs-opt"><input type="radio" name="${escapeAttr(name)}" value="${escapeAttr(value)}"${value === current ? " checked" : ""} /><span>${escapeHtml(label)}</span></label>`;
  }

  function urgencyLabel(urgency) {
    if (urgency === "today") return "Cancel today";
    if (urgency === "overdue") return "Past due";
    if (urgency === "soon") return "Due soon";
    if (urgency === "week") return "This week";
    return "";
  }

  function blankSubscription() {
    const catalog = cachedSubscriptions.catalog || [];
    const first = catalog.find((row) => row.key !== "other") || catalog[0];
    return {
      id: "new",
      providerKey: first?.key || "netflix",
      customName: "",
      billingThrough: "direct",
      startedAt: todayInputDate(),
      amountCents: first?.suggestedCents || 0,
      cycle: "month",
      expiresOn: "",
      cancelBy: "",
      cardLast4: "",
      status: "active",
      notes: "",
      remind: true,
      remindDays: [7, 1],
    };
  }

  function subscriptionFormHtml(sub) {
    const catalog = cachedSubscriptions.catalog || [];
    const cards = cachedSubscriptions.cards || [];
    const providerOptions = catalog
      .map((row) =>
        `<option value="${escapeAttr(row.key)}"${row.key === sub.providerKey ? " selected" : ""}>${escapeHtml(row.name)}</option>`
      )
      .join("");
    const cardOptions = cards
      .map((last4) => `<option value="${escapeAttr(last4)}"></option>`)
      .join("");
    const isNew = sub.id === "new";
    return `
      <form class="subs-form" data-subs-form="${escapeAttr(sub.id)}">
        <label class="subs-field">
          <span>Service</span>
          <select class="subs-control" name="providerKey">${providerOptions}</select>
        </label>
        <label class="subs-custom-name subs-field"${sub.providerKey === "other" ? "" : " hidden"}>
          <span>Name</span>
          <input class="subs-control" name="customName" value="${escapeAttr(sub.customName || (sub.providerKey === "other" ? "" : ""))}" placeholder="Uses the service you picked" />
        </label>
        <div class="subs-price-row">
          <label class="subs-field subs-amount">
            <span>Price</span>
            <span class="subs-amount-input">
              <span aria-hidden="true">$</span>
              <input class="subs-control" name="amount" type="number" min="0" step="0.01" inputmode="decimal" value="${escapeAttr(((sub.amountCents || 0) / 100).toFixed(2))}" />
            </span>
          </label>
          <fieldset class="subs-seg">
            <legend>How often</legend>
            <div class="subs-opts">
              ${subsRadio("cycle", "month", sub.cycle, "Monthly")}
              ${subsRadio("cycle", "year", sub.cycle, "Yearly")}
              ${subsRadio("cycle", "prepaid", sub.cycle, "Prepaid")}
            </div>
          </fieldset>
        </div>
        <fieldset class="subs-seg">
          <legend>Billed through</legend>
          <div class="subs-opts">
            ${subsRadio("billingThrough", "direct", sub.billingThrough, "Direct")}
            ${subsRadio("billingThrough", "amazon", sub.billingThrough, "Amazon")}
            ${subsRadio("billingThrough", "apple", sub.billingThrough, "Apple")}
            ${subsRadio("billingThrough", "other", sub.billingThrough, "Other")}
          </div>
        </fieldset>
        ${
          isNew
            ? `<input type="hidden" name="status" value="active" />`
            : `<fieldset class="subs-seg">
          <legend>Status</legend>
          <div class="subs-opts">
            ${subsRadio("status", "active", sub.status, "Active")}
            ${subsRadio("status", "cancel_pending", sub.status, "Ending")}
            ${subsRadio("status", "cancelled", sub.status, "Cancelled")}
          </div>
        </fieldset>`
        }
        <div class="subs-dates">
          <label class="subs-field">
            <span>Started</span>
            ${datePickerHtml("startedAt", sub.startedAt || todayInputDate(), { emptyLabel: "Start date" })}
          </label>
          <label class="subs-field">
            <span>Cancel by</span>
            ${datePickerHtml("cancelBy", sub.cancelBy || "", { optional: true, emptyLabel: "Optional" })}
          </label>
        </div>
        <div class="subs-expires">
          <fieldset class="subs-seg">
            <legend>Expires</legend>
            <div class="subs-opts">
              ${subsRadio("expireMode", "ongoing", sub.expiresOn ? "dated" : "ongoing", "Ongoing")}
              ${subsRadio("expireMode", "dated", sub.expiresOn ? "dated" : "ongoing", "On a date")}
            </div>
          </fieldset>
          <div class="subs-expires-date"${sub.expiresOn ? "" : " hidden"}>
            ${datePickerHtml("expiresOn", sub.expiresOn || "", { optional: true, emptyLabel: "End date" })}
          </div>
        </div>
        <label class="subs-field">
          <span>Card last 4</span>
          <span class="subs-last4-input">
            <span aria-hidden="true">••••</span>
            <input class="subs-control" name="cardLast4" list="subs-card-list" maxlength="4" inputmode="numeric" placeholder="4242" value="${escapeAttr(sub.cardLast4 || "")}" />
          </span>
          <datalist id="subs-card-list">${cardOptions}</datalist>
          ${
            cards.length
              ? `<div class="subs-opts">${cards.map((last4) =>
                  `<button type="button" class="subs-last4-chip${last4 === sub.cardLast4 ? " is-selected" : ""}" data-card-chip="${escapeAttr(last4)}">•${escapeHtml(last4)}</button>`
                ).join("")}</div>`
              : ""
          }
        </label>
        <label class="subs-switch">
          <input name="remind" type="checkbox"${sub.remind !== false ? " checked" : ""} />
          <span>Email me before that cancel date</span>
        </label>
        <details class="subs-more">
          <summary>Notes & reminder days</summary>
          <label class="subs-field">
            <span>Remind days before</span>
            <input class="subs-control" name="remindDays" value="${escapeAttr((sub.remindDays || [7, 1]).join(", "))}" />
          </label>
          <label class="subs-field">
            <span>Notes</span>
            <textarea class="subs-control" name="notes" rows="2" placeholder="Promo, household, whatever helps">${escapeHtml(sub.notes || "")}</textarea>
          </label>
        </details>
        <div class="subs-form-actions">
          <button type="submit" class="btn small primary">Save</button>
          <button type="button" class="btn small ghost" data-subs-cancel>Cancel</button>
          ${!isNew ? `<button type="button" class="btn small ghost" data-subs-delete="${escapeAttr(sub.id)}">Remove</button>` : ""}
        </div>
      </form>`;
  }

  function subscriptionCardHtml(sub) {
    const chip = urgencyLabel(sub.urgency);
    const bits = [];
    if (sub.cycle === "prepaid") {
      bits.push(sub.expiresOn ? `Ends ${sub.expiresOn}` : "Ongoing");
    } else {
      if (sub.nextCharge) bits.push(`Next ${sub.nextCharge}`);
      if (sub.expiresOn) bits.push(`ends ${sub.expiresOn}`);
      else if (!sub.nextCharge) bits.push("Ongoing");
    }
    const next = bits.join(" · ");
    const cancel = sub.cancelBy ? ` · cancel by ${sub.cancelBy}` : "";
    const editing = _subsEditingId === sub.id;
    return `
      <article class="subs-card${editing ? " is-editing" : ""}" data-subs-id="${escapeAttr(sub.id)}" tabindex="0" role="button">
        <div class="subs-card-title">
          <span class="subs-card-name">
            <span class="subs-pip" style="background:${escapeAttr(providerColor(sub.providerKey))}"></span>
            ${escapeHtml(sub.displayName || sub.name)}
          </span>
          <span>${escapeHtml(formatCents(sub.amountCents))}/${escapeHtml(cycleLabel(sub.cycle))}</span>
        </div>
        <div class="subs-card-meta">
          ${escapeHtml(billingShort(sub.billingThrough))}
          ${sub.cardLast4 ? ` · •${escapeHtml(sub.cardLast4)}` : ""}
          ${chip ? ` <span class="subs-chip ${escapeAttr(sub.urgency)}">${escapeHtml(chip)}</span>` : ""}
        </div>
        <div class="subs-card-dates">${escapeHtml(next + cancel)}</div>
      </article>
      ${editing ? subscriptionFormHtml(sub) : ""}`;
  }

  function readSubscriptionForm(form) {
    const data = new FormData(form);
    const remindDays = String(data.get("remindDays") || "")
      .split(/[,\s]+/)
      .map(Number)
      .filter((n) => Number.isInteger(n) && n >= 0);
    return {
      id: form.dataset.subsForm === "new" ? undefined : form.dataset.subsForm,
      providerKey: String(data.get("providerKey") || "other"),
      customName: String(data.get("customName") || ""),
      billingThrough: String(data.get("billingThrough") || "direct"),
      status: String(data.get("status") || "active"),
      cycle: String(data.get("cycle") || "month"),
      startedAt: String(data.get("startedAt") || todayInputDate()),
      expiresOn:
        String(data.get("expireMode") || "ongoing") === "dated"
          ? String(data.get("expiresOn") || "")
          : "",
      cancelBy: String(data.get("cancelBy") || ""),
      cardLast4: String(data.get("cardLast4") || ""),
      remind: form.querySelector('[name="remind"]')?.checked !== false,
      remindDays,
      notes: String(data.get("notes") || ""),
      amountCents: Math.round(Number(data.get("amount") || 0) * 100),
    };
  }

  async function persistSubscriptions(nextList, notifyEmail, { keepEditing = false } = {}) {
    const res = await fetch("/api/subscriptions", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        notifyEmail: notifyEmail ?? cachedSubscriptions.notifyEmail,
        subscriptions: nextList,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "save_failed");
    cachedSubscriptions = data;
    if (!keepEditing) _subsEditingId = null;
    renderSubscriptions();
  }

  function renderSubscriptions(payload) {
    closeDatePicker();
    if (payload) cachedSubscriptions = payload;
    const root = $("#subs-content");
    const count = $("#subs-count");
    if (!root || !count) return;
    const all = cachedSubscriptions.subscriptions || [];
    const active = all.filter((row) => row.status !== "cancelled");
    const past = all.filter((row) => row.status === "cancelled");
    count.textContent = String(active.length);
    const mail = cachedSubscriptions.mail || {};
    const adding = _subsEditingId === "new";
    const notifyEmail = String(cachedSubscriptions.notifyEmail || "").trim();
    const mailLabel = notifyEmail
      ? notifyEmail.length > 28
        ? `${notifyEmail.slice(0, 26)}…`
        : notifyEmail
      : "Add email";
    root.innerHTML = `
      <div class="subs-head">
        <span class="subs-total">Paying ${formatCents(cachedSubscriptions.payingMonthlyCents || 0)}/mo</span>
        <button type="button" class="btn small ghost" data-subs-add>${adding ? "Close" : "+ Add"}</button>
      </div>
      <div class="subs-mail${_subsMailOpen ? " is-open" : ""}">
        <div class="subs-mail-summary">
          <span class="subs-mail-label">Send reminders to:</span>
          <button type="button" class="btn small ghost subs-mail-toggle" data-subs-mail-toggle title="${escapeAttr(notifyEmail || "Set reminder emails")}">${escapeHtml(mailLabel)}</button>
        </div>
        <div class="subs-mail-popover" data-subs-mail-popover${_subsMailOpen ? "" : " hidden"}>
          <label class="subs-field" for="subs-notify-email"><span>Email addresses</span></label>
          <input class="subs-control" type="text" id="subs-notify-email" placeholder="you@email.com, other@email.com" value="${escapeAttr(notifyEmail)}" />
          <div class="subs-mail-row">
            <button type="button" class="btn small ghost" data-subs-test-email>Test</button>
            <button type="button" class="btn small primary" data-subs-mail-done>Done</button>
          </div>
          <p class="subs-hint">${escapeHtml(mail.message || "Reminders send only while this dashboard is running.")}</p>
        </div>
      </div>
      ${adding ? subscriptionFormHtml(blankSubscription()) : ""}
      <div class="subs-list">
        ${
          active.length
            ? active.map(subscriptionCardHtml).join("")
            : adding
              ? ""
              : `<p class="subs-empty">Tap + Add, pick a service, set the price. Cancel-by is the date you care about.</p>`
        }
      </div>
      ${
        past.length
          ? `<details class="subs-past"><summary>Past (${past.length})</summary><div class="subs-list">${past.map(subscriptionCardHtml).join("")}</div></details>`
          : ""
      }`;
    bindSubscriptionPanel(root);
  }

  function bindSubscriptionPanel(root) {
    root.querySelector("[data-subs-add]")?.addEventListener("click", () => {
      _subsEditingId = _subsEditingId === "new" ? null : "new";
      renderSubscriptions();
    });
    const mailPopover = root.querySelector("[data-subs-mail-popover]");
    const openMailPopover = () => {
      _subsMailOpen = true;
      root.querySelector(".subs-mail")?.classList.add("is-open");
      if (mailPopover) mailPopover.hidden = false;
      $("#subs-notify-email")?.focus();
    };
    const closeMailPopover = async ({ save = true } = {}) => {
      _subsMailOpen = false;
      if (save) {
        const nextEmail = $("#subs-notify-email")?.value.trim() ?? cachedSubscriptions.notifyEmail;
        cachedSubscriptions.notifyEmail = nextEmail;
        await persistSubscriptions(
          cachedSubscriptions.subscriptions || [],
          nextEmail,
          { keepEditing: true }
        );
        return;
      }
      renderSubscriptions();
    };
    root.querySelector("[data-subs-mail-toggle]")?.addEventListener("click", () => {
      if (_subsMailOpen) void closeMailPopover({ save: true });
      else openMailPopover();
    });
    root.querySelector("[data-subs-mail-done]")?.addEventListener("click", () => {
      void closeMailPopover({ save: true });
    });
    $("#subs-notify-email")?.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        void closeMailPopover({ save: true });
      } else if (event.key === "Escape") {
        event.preventDefault();
        _subsMailOpen = false;
        if (mailPopover) mailPopover.hidden = true;
        root.querySelector(".subs-mail")?.classList.remove("is-open");
      }
    });
    root.querySelector("[data-subs-test-email]")?.addEventListener("click", async (event) => {
      const btn = event.currentTarget;
      btn.disabled = true;
      try {
        const email = $("#subs-notify-email")?.value.trim() || cachedSubscriptions.notifyEmail;
        const res = await fetch("/api/subscriptions/test-email", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ notifyEmail: email }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "send_failed");
        btn.textContent = "Sent";
        const hint = root.querySelector(".subs-hint");
        if (hint) hint.textContent = `Sent to ${Array.isArray(data.to) ? data.to.join(", ") : email}`;
        cachedSubscriptions.notifyEmail = email;
      } catch (err) {
        btn.textContent = "Failed";
        const hint = root.querySelector(".subs-hint");
        if (hint) hint.textContent = err.message;
        console.warn("[tv-trends] test email failed:", err.message);
      } finally {
        setTimeout(() => {
          btn.disabled = false;
          btn.textContent = "Test";
        }, 1800);
      }
    });
    root.querySelectorAll("[data-subs-id]").forEach((card) => {
      const open = () => {
        _subsEditingId = card.dataset.subsId;
        renderSubscriptions();
      };
      card.addEventListener("click", open);
      card.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          open();
        }
      });
    });
    const form = root.querySelector("[data-subs-form]");
    if (!form) return;
    const provider = form.querySelector('[name="providerKey"]');
    const amount = form.querySelector('[name="amount"]');
    const customWrap = form.querySelector(".subs-custom-name");
    const expiresDate = form.querySelector(".subs-expires-date");
    const last4 = form.querySelector('[name="cardLast4"]');
    const syncExpireDate = () => {
      const dated = form.querySelector('[name="expireMode"]:checked')?.value === "dated";
      if (expiresDate) expiresDate.hidden = !dated;
      if (!dated) {
        const wrap = expiresDate?.querySelector("[data-date-picker]");
        if (wrap) setDatePickerValue(wrap, "");
      }
    };
    let lastSuggested = Number(amount?.value || 0);
    const customName = form.querySelector('[name="customName"]');
    let lastProviderName = (cachedSubscriptions.catalog || []).find((item) => item.key === provider?.value)?.name || "";
    provider?.addEventListener("change", () => {
      const row = (cachedSubscriptions.catalog || []).find((item) => item.key === provider.value);
      customWrap.hidden = provider.value !== "other";
      if (customName) {
        const typed = customName.value.trim();
        if (!typed || typed === lastProviderName) {
          customName.value = provider.value === "other" ? lastProviderName : (row?.name || "");
        }
      }
      lastProviderName = row?.name || lastProviderName;
      const suggested = ((row?.suggestedCents || 0) / 100);
      if (amount && (Number(amount.value) === lastSuggested || Number(amount.value) === 0)) {
        amount.value = suggested.toFixed(2);
        lastSuggested = suggested;
      }
    });
    form.querySelectorAll('[name="cycle"]').forEach((input) => {
      input.addEventListener("change", syncExpireDate);
    });
    form.querySelectorAll('[name="expireMode"]').forEach((input) => {
      input.addEventListener("change", syncExpireDate);
    });
    form.querySelectorAll("[data-card-chip]").forEach((chip) => {
      chip.addEventListener("click", () => {
        if (last4) last4.value = chip.dataset.cardChip || "";
        form.querySelectorAll("[data-card-chip]").forEach((btn) => {
          btn.classList.toggle("is-selected", btn === chip);
        });
      });
    });
    form.querySelector("[data-subs-cancel]")?.addEventListener("click", () => {
      _subsEditingId = null;
      renderSubscriptions();
    });
    form.querySelector("[data-subs-delete]")?.addEventListener("click", async (event) => {
      const id = event.currentTarget.dataset.subsDelete;
      closeDatePicker();
      const next = (cachedSubscriptions.subscriptions || []).filter((row) => row.id !== id);
      await persistSubscriptions(next);
    });
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      closeDatePicker();
      const row = readSubscriptionForm(form);
      const current = cachedSubscriptions.subscriptions || [];
      const next = row.id
        ? current.map((item) => (item.id === row.id ? { ...item, ...row } : item))
        : [...current, row];
      await persistSubscriptions(next);
    });
    bindDatePickers(form);
  }

  function renderTasteProfile(profile) {
    const confidence = Math.round((profile?.confidence || 0) * 100);
    $("#taste-confidence").textContent = `${confidence}%`;
    $("#taste-summary").textContent = profile?.summary || "Mark shows to start learning.";
    const groups = [
      ["Likes", [...(profile?.likedGenres || []), ...(profile?.likedProviders || []), ...(profile?.likedThemes || [])].slice(0, 6)],
      ["Avoids", (profile?.disliked || []).slice(0, 5)],
    ];
    $("#taste-signals").innerHTML = groups
      .filter(([, rows]) => rows.length)
      .map(([label, rows]) => `<div><strong>${label}</strong>${rows.map((row) => `<span class="chip">${escapeHtml(row.key)}</span>`).join("")}</div>`)
      .join("");
    const counts = profile?.counts || {};
    const reactionBits = [
      counts.love ? `${counts.love} loved` : null,
      counts.like ? `${counts.like} liked` : null,
      counts.dislike ? `${counts.dislike} disliked` : null,
    ].filter(Boolean);
    $("#taste-meta").textContent =
      `${profile?.usefulMarks || 0} marked shows used · ${counts.watched || 0} watched, ` +
      `${counts.watching || 0} watching, ${counts.want || 0} want, ${counts.not_for_us || 0} skipped` +
      `${reactionBits.length ? ` · ${reactionBits.join(", ")}` : ""} · ` +
      `${Math.round((profile?.configuredWeight || 0) * 100)}% configured influence`;
  }

  function bindWatchlistDragAndDrop(root) {
    let draggedCard = null;
    let sourceList = null;
    let dropLine = null;
    let ghostEl = null;

    function ensureDropLine() {
      if (!dropLine) {
        dropLine = document.createElement("div");
        dropLine.className = "watch-drop-line";
        dropLine.setAttribute("aria-hidden", "true");
      }
      return dropLine;
    }

    function clearDropLine() {
      dropLine?.remove();
    }

    function clearGhost() {
      ghostEl?.remove();
      ghostEl = null;
    }

    function clearDragUi() {
      draggedCard?.classList.remove("is-dragging");
      sourceList?.classList.remove("is-drag-target");
      root.querySelectorAll(".watch-quick-card.is-dragging").forEach((card) => {
        card.classList.remove("is-dragging");
      });
      root.querySelectorAll(".watch-quick-list.is-drag-target").forEach((list) => {
        list.classList.remove("is-drag-target");
      });
      clearDropLine();
      clearGhost();
      draggedCard = null;
      sourceList = null;
      _suppressWatchlistClickUntil = Date.now() + 450;
      _watchlistDragActive = false;
      resumePaintAfterDrag();
    }

    function applyLocalWatchlistOrder(status, orderedIds) {
      const byId = new Map(cachedWatchlist.map((show) => [String(show.tmdbId), show]));
      const reordered = orderedIds
        .map((id, sortIndex) => {
          const show = byId.get(String(id));
          return show
            ? { ...show, sortIndex, status, watchStatus: status }
            : null;
        })
        .filter(Boolean);
      const want =
        status === "want"
          ? reordered
          : cachedWatchlist.filter((show) => show.watchStatus === "want");
      const watching =
        status === "watching"
          ? reordered
          : cachedWatchlist.filter((show) => show.watchStatus === "watching");
      cachedWatchlist = [...want, ...watching];
    }

    function persistListOrder(list) {
      if (!list) return;
      const status = list.dataset.watchList;
      const orderedIds = [...list.querySelectorAll(".watch-quick-card")]
        .map((card) => card.dataset.watchlistId)
        .filter(Boolean);
      if (!status || !orderedIds.length) return;
      applyLocalWatchlistOrder(status, orderedIds);
      // Block poll/dashboard from rebuilding the sidebar (felt like a full
      // refresh). This quiet window gates loadDashboard ONLY — it must not gate
      // the incremental results paint or the next drag.
      _watchlistQuietUntil = Date.now() + 12_000;
      void fetch("/api/watch-state/order", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status, orderedIds }),
      }).catch((err) => {
        console.warn("[tv-trends] watchlist reorder save failed:", err?.message || err);
      });
    }

    function placeDropLine(list, clientY) {
      const line = ensureDropLine();
      const cards = [...list.querySelectorAll(".watch-quick-card")].filter(
        (card) => card !== draggedCard
      );
      let insertBefore = null;
      for (const card of cards) {
        const rect = card.getBoundingClientRect();
        if (clientY < rect.top + rect.height / 2) {
          insertBefore = card;
          break;
        }
      }
      if (insertBefore) list.insertBefore(line, insertBefore);
      else list.appendChild(line);
    }

    root.querySelectorAll(".watch-drag-handle").forEach((handle) => {
      handle.addEventListener("click", (event) => event.stopPropagation());
      handle.addEventListener("keydown", (event) => event.stopPropagation());
      handle.addEventListener("dragstart", (event) => {
        draggedCard = handle.closest(".watch-quick-card");
        sourceList = draggedCard?.closest("[data-watch-list]") || null;
        if (!draggedCard || !sourceList) {
          event.preventDefault();
          return;
        }
        _watchlistDragActive = true;
        cancelScheduledDashboardReload();
        // Stop results painting for a long idle window so multi-reorder stays snappy.
        pausePaintForWatchlist(PAINT_IDLE_BEFORE_RESUME_MS);

        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData(
          "text/plain",
          draggedCard.dataset.watchlistId || ""
        );

        // Light drag preview (title + poster only) — cloning the full card
        // repeatedly was getting expensive across several reorders.
        clearGhost();
        const posterSrc = draggedCard.querySelector("img")?.getAttribute("src") || "";
        const title =
          draggedCard.querySelector(".watch-quick-copy strong")?.textContent?.trim() ||
          "Show";
        ghostEl = document.createElement("div");
        ghostEl.className = "watch-drag-ghost watch-drag-ghost--lite";
        ghostEl.innerHTML = posterSrc
          ? `<img src="${posterSrc}" alt="" /><strong></strong>`
          : `<div class="watch-quick-poster placeholder"></div><strong></strong>`;
        ghostEl.querySelector("strong").textContent = title;
        ghostEl.style.width = `${Math.min(260, draggedCard.getBoundingClientRect().width)}px`;
        document.body.appendChild(ghostEl);
        event.dataTransfer.setDragImage(ghostEl, 24, 28);
        requestAnimationFrame(() => {
          requestAnimationFrame(() => clearGhost());
        });

        requestAnimationFrame(() => {
          draggedCard?.classList.add("is-dragging");
          sourceList?.classList.add("is-drag-target");
        });
      });
      handle.addEventListener("dragend", () => {
        clearDragUi();
      });
    });

    root.querySelectorAll("[data-watch-list]").forEach((list) => {
      list.addEventListener("dragover", (event) => {
        if (!draggedCard || list !== sourceList) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        list.classList.add("is-drag-target");
        placeDropLine(list, event.clientY);
      });
      list.addEventListener("dragleave", (event) => {
        if (!list.contains(event.relatedTarget)) {
          list.classList.remove("is-drag-target");
          clearDropLine();
        }
      });
      list.addEventListener("drop", (event) => {
        if (!draggedCard || list !== sourceList) return;
        event.preventDefault();
        event.stopPropagation();
        const line = dropLine;
        if (line?.parentNode === list) {
          list.insertBefore(draggedCard, line);
        }
        clearDropLine();
        draggedCard.classList.remove("is-dragging");
        list.classList.remove("is-drag-target");
        persistListOrder(list);
        // dragend still runs and clears flags; keep quiet window from persist.
        _suppressWatchlistClickUntil = Date.now() + 450;
      });
    });
  }

  function fmt(n) {
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
    if (n >= 1000) return `${Math.round(n / 1000)}k`;
    return String(n);
  }

  function queryParams() {
    const p = new URLSearchParams();
    const provider = $("#f-provider").value;
    const genre = $("#f-genre").value;
    if (provider) p.set("provider", provider);
    // Foreign language* is derived client/server-side from originalLanguage /
    // originCountry. Always apply it in the browser so a stale server process
    // (which treated "Foreign" as a TMDB genre string) cannot empty the list.
    if (genre && !isForeignGenreFilter(genre)) p.set("genre", genre);
    if ($("#f-complete").checked) p.set("complete", "1");
    if ($("#f-hide-watched").checked) p.set("hideWatched", "1");
    const conf = Number($("#f-confidence").value);
    if (conf > 0) p.set("minConfidence", String(conf));
    return p.toString();
  }

  function isForeignGenreFilter(value = $("#f-genre")?.value) {
    const g = String(value || "").toLowerCase().trim();
    return g === "foreign" || g.startsWith("foreign language");
  }

  function applyGenreFilter(shows) {
    if (!isForeignGenreFilter()) return shows;
    return shows.filter(isForeignLanguageShow);
  }

  function renderHealth(data) {
    $("#h-status").textContent = data.refreshStatus?.running ? "Refreshing…" : "Ready";
    $("#h-refresh").textContent = data.generatedAt
      ? new Date(data.generatedAt).toLocaleString()
      : "—";
    $("#h-mode").textContent = data.mock ? "Mock data" : "Live APIs";
    $("#h-mode").className = data.mock ? "warn" : "ok";
    renderConnections(data.connections);
  }

  function renderConnections(connections) {
    const mode = $("#connections-mode");
    if (!connections) {
      mode.textContent = "Status unavailable";
      mode.className = "mode-badge error";
      return;
    }

    mode.textContent = connections.mode === "live" ? "Live data" : "Mock data";
    mode.className = `mode-badge ${connections.mode === "live" ? "connected" : "mock"}`;

    for (const name of ["tmdb", "trakt", "imdb", "omdb", "rt"]) {
      const card = $(`#connection-${name}`);
      const connection = connections[name];
      if (!card || !connection) continue;
      card.dataset.status = connection.status;
      card.querySelector(".connection-status").textContent = connection.message;
      const desc = card.querySelector("small")?.textContent?.trim() || "";
      const checked = connection.lastCheckedAt
        ? ` · checked ${new Date(connection.lastCheckedAt).toLocaleString()}`
        : "";
      card.title = [connection.message + checked, connection.details, desc]
        .filter(Boolean)
        .join(" — ");
    }

    const missing = ["tmdb", "trakt", "omdb"].filter(
      (name) => connections[name]?.status === "missing_credentials"
    );
    const errors = ["tmdb", "trakt", "imdb", "omdb", "rt"].filter(
      (name) => connections[name]?.status === "error"
    );

    // Roll the individual statuses up into one dot on the collapsed summary.
    const statuses = ["tmdb", "trakt", "imdb", "omdb", "rt"].map((name) => connections[name]?.status);
    const panel = $("#health-panel");
    if (panel) {
      panel.dataset.status = statuses.some((s) => s === "error" || s === "missing_credentials")
        ? "error"
        : statuses.some((s) => s === "not_checked")
          ? "not_checked"
          : "connected";
    }
    const help = $("#connection-help");
    if (missing.length) {
      const required = missing.filter((name) => name !== "omdb");
      help.textContent = required.length
        ? `Missing ${required.map((x) => x.toUpperCase()).join(" and ")} credentials. Paste them into ${connections.envFile}, then restart the server.`
        : `OMDb enrichment is optional. Add OMDB_API_KEY to ${connections.envFile}, then restart the server to enable RT and Metascore.`;
    } else if (errors.length) {
      help.textContent =
        `${errors.map((x) => x.toUpperCase()).join(" and ")} could not connect. ` +
        "Hover the connection card for the latest error, then refresh again.";
    } else if (connections.mode === "mock") {
      help.textContent =
        `Credentials were found, but this result is still mock data. Restart the server, then click Refresh now.`;
    } else if (statuses.some((s) => s === "not_checked")) {
      help.textContent =
        "Credentials are set, but this dashboard is still serving a cached ranking from before Trakt was wired in. Click Refresh now (not just reload the page) to pull Trakt charts.";
    } else {
      help.textContent = "";
    }
  }

  const DISMISSED_SUB_REMINDERS_KEY = "tv-trends-dismissed-sub-reminders";

  function reminderDismissKey(row) {
    return `${row.id || row.name}:${row.deadline || ""}`;
  }

  function loadDismissedSubReminders() {
    try {
      const raw = JSON.parse(localStorage.getItem(DISMISSED_SUB_REMINDERS_KEY) || "[]");
      return new Set(Array.isArray(raw) ? raw.map(String) : []);
    } catch {
      return new Set();
    }
  }

  function saveDismissedSubReminders(keys) {
    localStorage.setItem(DISMISSED_SUB_REMINDERS_KEY, JSON.stringify([...keys]));
  }

  function renderAlerts(notify, subscriptionReminders) {
    const banner = $("#alert-banner");
    if (!banner) return;
    const pending = notify?.alerts || [];
    const dismissed = loadDismissedSubReminders();
    const allSubs = Array.isArray(subscriptionReminders)
      ? subscriptionReminders
      : cachedSubscriptions.reminders || [];
    // Only prune dismissals when we actually have the current reminder set.
    // An empty/missing payload must not wipe saved dismissals (or the banner
    // pops right back after refresh).
    if (allSubs.length) {
      const activeKeys = new Set(allSubs.map(reminderDismissKey));
      for (const key of [...dismissed]) {
        if (!activeKeys.has(key)) dismissed.delete(key);
      }
      saveDismissedSubReminders(dismissed);
    }
    const subs = allSubs.filter((row) => !dismissed.has(reminderDismissKey(row)));
    if (!pending.length && !subs.length) {
      banner.classList.add("hidden");
      banner.innerHTML = "";
      return;
    }
    const showItems = pending
      .slice(0, 5)
      .map((a) => `<li><strong>${escapeHtml(a.name)}</strong> — ${escapeHtml(a.reason)}</li>`)
      .join("");
    const subItems = subs
      .slice(0, 5)
      .map((row) => {
        const when =
          row.daysLeft === 0
            ? "today"
            : row.daysLeft === 1
              ? "tomorrow"
              : `in ${row.daysLeft} days`;
        return `<li><strong>${escapeHtml(row.displayName || row.name)}</strong> — cancel by ${escapeHtml(row.deadline)} (${escapeHtml(when)})</li>`;
      })
      .join("");
    const bits = [];
    if (pending.length) bits.push(`${pending.length} show${pending.length > 1 ? "s" : ""} to consider`);
    if (subs.length) bits.push(`${subs.length} subscription reminder${subs.length > 1 ? "s" : ""}`);
    banner.classList.remove("hidden");
    banner.innerHTML = `
      <button type="button" class="alert-banner-close" id="alert-banner-close" title="Dismiss" aria-label="Dismiss reminders">×</button>
      <strong>${bits.join(" · ")}</strong>
      <ul>${subItems}${showItems}</ul>
      <div class="alert-banner-actions">
        <button type="button" class="btn small ghost" id="alert-banner-dismiss">Dismiss</button>
      </div>`;

    const dismissBanner = async () => {
      if (allSubs.length) {
        for (const row of allSubs) dismissed.add(reminderDismissKey(row));
        saveDismissedSubReminders(dismissed);
      }
      if (pending.length) {
        try {
          await fetch("/api/alerts/ack", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ all: true }),
          });
        } catch (err) {
          console.warn("[tv-trends] alert dismiss failed:", err.message);
        }
      }
      banner.classList.add("hidden");
      banner.innerHTML = "";
    };
    $("#alert-banner-close")?.addEventListener("click", () => {
      void dismissBanner();
    });
    $("#alert-banner-dismiss")?.addEventListener("click", () => {
      void dismissBanner();
    });
  }

  async function maybeBrowserNotify(notify) {
    if (!notify?.notify || !notify.alerts?.length) return;
    if (!("Notification" in window)) return;
    if (Notification.permission !== "granted") return;

    const ids = notify.alerts.map((a) => a.id).join(",");
    if (lastNotifyIds.has(ids)) return;
    lastNotifyIds.add(ids);

    const top = notify.alerts[0];
    new Notification("TV Trend Dashboard", {
      body: `${top.name}: ${top.reason}`,
      tag: "tv-trends-daily",
    });
    await fetch("/api/alerts/notified", { method: "POST" });
  }

  let _renderShowsToken = 0;
  let _showListDelegated = false;

  /** One listener on #show-list — never per-card bind (that locked DnD for seconds). */
  function ensureShowListDelegation() {
    const root = $("#show-list");
    if (!root || _showListDelegated) return;
    _showListDelegated = true;
    root.addEventListener("click", (event) => {
      const synopsisBtn = event.target.closest("[data-synopsis-toggle]");
      if (synopsisBtn && root.contains(synopsisBtn)) {
        const card = synopsisBtn.closest(".card");
        const p = card?.querySelector(".synopsis");
        if (!p) return;
        const clamped = p.classList.toggle("clamped");
        synopsisBtn.innerHTML = clamped
          ? 'More <span aria-hidden="true">›</span>'
          : 'Less <span aria-hidden="true">‹</span>';
        return;
      }

      const seasonMenuBtn = event.target.closest("[data-season-menu]");
      if (seasonMenuBtn && root.contains(seasonMenuBtn)) {
        const id = seasonMenuBtn.dataset.seasonMenu;
        const panel = document.querySelector(`[data-season-panel="${CSS.escape(String(id))}"]`);
        if (!panel) return;
        if (panelIsOpen(panel)) closeSeasonMenus();
        else openSeasonMenu(panel);
        // Same click also reaches the document-level outside-click handler.
        event._seasonMenuHandled = true;
        return;
      }

      const seasonBtn = event.target.closest("[data-season]");
      if (seasonBtn && root.contains(seasonBtn)) {
        event._seasonMenuHandled = true;
        const id = seasonBtn.dataset.id;
        const show = cachedShows.find((item) => String(item.tmdbId) === id);
        if (!show) return;
        const season = Number(seasonBtn.dataset.season);
        const watched = new Set(watchedSeasons(show));
        if (watched.has(season)) watched.delete(season);
        else watched.add(season);
        saveSeasons(id, show, [...watched].sort((a, b) => a - b));
        return;
      }

      const seasonAllBtn = event.target.closest("[data-season-all]");
      if (seasonAllBtn && root.contains(seasonAllBtn)) {
        event._seasonMenuHandled = true;
        const id = seasonAllBtn.dataset.seasonAll;
        const show = cachedShows.find((item) => String(item.tmdbId) === id);
        if (!show) return;
        const all = Array.from({ length: seasonCount(show) }, (_, index) => index + 1);
        saveSeasons(id, show, all);
        return;
      }

      const seasonClearBtn = event.target.closest("[data-season-clear]");
      if (seasonClearBtn && root.contains(seasonClearBtn)) {
        event._seasonMenuHandled = true;
        const id = seasonClearBtn.dataset.seasonClear;
        const show = cachedShows.find((item) => String(item.tmdbId) === id);
        if (!show) return;
        saveSeasons(id, show, []);
        return;
      }

      const watchBtn = event.target.closest("[data-watch]");
      if (watchBtn && root.contains(watchBtn)) {
        const show = cachedShows.find((item) => String(item.tmdbId) === watchBtn.dataset.id);
        const next = watchBtn.dataset.active === "1" ? "none" : watchBtn.dataset.watch;
        const seasonPatch = seasonDefaultsForStatus(show || {}, next);
        applyOptimisticWatch(watchBtn.dataset.id, { watchStatus: next, ...seasonPatch });
        const card = watchBtn.closest("article");
        (card || root).querySelectorAll(`[data-watch][data-id="${watchBtn.dataset.id}"]`).forEach((b) => {
          const on = b.dataset.watch === next && next !== "none";
          b.dataset.active = on ? "1" : "0";
          b.setAttribute("aria-pressed", on ? "true" : "false");
          b.classList.toggle("primary", on);
        });
        const nextShow = show ? { ...show, watchStatus: next, ...seasonPatch } : null;
        if (nextShow) refreshSeasonMenu(watchBtn.dataset.id, nextShow);
        void setWatchStatus(watchBtn.dataset.id, next, nextShow || show);
        // Marking Watched is where season detail matters — open the picker with it.
        const panel = next === "watched" && nextShow && seasonCount(nextShow) > 1
          ? card?.querySelector(`[data-season-panel="${CSS.escape(String(watchBtn.dataset.id))}"]`)
          : null;
        if (panel) {
          openSeasonMenu(panel);
          event._seasonMenuHandled = true;
        } else {
          closeSeasonMenus();
        }
        noteUserBrowsing();
        scheduleDashboardReload(watchBtn.dataset.id);
        return;
      }

      const reactionBtn = event.target.closest("[data-reaction]");
      if (reactionBtn && root.contains(reactionBtn)) {
        const show = cachedShows.find((item) => String(item.tmdbId) === reactionBtn.dataset.id);
        const next = reactionBtn.dataset.active === "1" ? "none" : reactionBtn.dataset.reaction;
        applyOptimisticWatch(reactionBtn.dataset.id, { reaction: next });
        const card = reactionBtn.closest("article");
        (card || root).querySelectorAll(`[data-reaction][data-id="${reactionBtn.dataset.id}"]`).forEach((b) => {
          const on = b.dataset.reaction === next && next !== "none";
          b.dataset.active = on ? "1" : "0";
          b.setAttribute("aria-pressed", on ? "true" : "false");
          b.classList.toggle("primary", on);
        });
        void setReaction(reactionBtn.dataset.id, next, show);
        noteUserBrowsing();
        scheduleDashboardReload(reactionBtn.dataset.id);
        return;
      }

      const clearBtn = event.target.closest("[data-clear-all]");
      if (clearBtn && root.contains(clearBtn)) {
        const show = cachedShows.find((item) => String(item.tmdbId) === clearBtn.dataset.id);
        applyOptimisticWatch(clearBtn.dataset.id, {
          watchStatus: "none",
          reaction: "none",
          seasonsWatched: [],
          currentSeason: null,
        });
        if (show) refreshSeasonMenu(clearBtn.dataset.id, { ...show, seasonsWatched: [], currentSeason: null });
        void (async () => {
          await setWatchStatus(clearBtn.dataset.id, "none", show);
          await setReaction(clearBtn.dataset.id, "none", show);
          await setSeasonProgress(clearBtn.dataset.id, [], null, show);
        })();
        closeSeasonMenus();
        noteUserBrowsing();
        scheduleDashboardReload(clearBtn.dataset.id);
        return;
      }

      if (!event.target.closest("[data-season-panel]")) closeSeasonMenus();
    });

    document.addEventListener("click", (event) => {
      if (event._seasonMenuHandled) return;
      if (event.target.closest("[data-season-panel], [data-season-menu]")) return;
      closeSeasonMenus();
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") closeSeasonMenus();
    });
    // Top-layer panels do not scroll with their anchor — keep them attached.
    const reanchor = () => {
      document.querySelectorAll("[data-season-panel]").forEach((panel) => {
        if (panelIsOpen(panel)) positionSeasonMenu(panel);
      });
    };
    window.addEventListener("scroll", reanchor, { passive: true, capture: true });
    window.addEventListener("resize", reanchor, { passive: true });
  }

  // Resumable paint job. Watchlist DnD owns the main thread: any sidebar
  // interaction debounces results painting until the user has been idle.
  let _paintJob = null;
  let _paintTimer = null;
  let _paintIdleTimer = null;
  let _paintResumeAfter = 0;
  const PAINT_CHUNK = 2;
  const PAINT_GAP_MS = 200;
  const PAINT_FIRST_WAVE = 24;
  const PAINT_REST_DELAY_MS = 2500;
  /** Must stay paused across a burst of reorders (3–4 back-to-back). */
  const PAINT_IDLE_BEFORE_RESUME_MS = 12_000;

  function cancelPaintTimer() {
    if (_paintTimer) {
      clearTimeout(_paintTimer);
      _paintTimer = null;
    }
  }

  function cancelPaintIdleTimer() {
    if (_paintIdleTimer) {
      clearTimeout(_paintIdleTimer);
      _paintIdleTimer = null;
    }
  }

  function paintBlocked() {
    return _watchlistDragActive || Date.now() < _paintResumeAfter;
  }

  function schedulePaint() {
    if (!_paintJob || _paintTimer) return;
    if (paintBlocked()) return;
    _paintTimer = setTimeout(() => {
      _paintTimer = null;
      paintTick();
    }, PAINT_GAP_MS);
  }

  function paintTick() {
    const job = _paintJob;
    if (!job || job.token !== _renderShowsToken) return;
    if (paintBlocked()) return;
    const root = $("#show-list");
    if (!root) {
      _paintJob = null;
      return;
    }
    const slice = job.shows.slice(job.offset, job.offset + PAINT_CHUNK);
    root.insertAdjacentHTML("beforeend", slice.map(cardHtml).join(""));
    job.offset += PAINT_CHUNK;
    if (job.scrollPreserve) restoreScrollPreserve(job.scrollPreserve);
    if (job.offset < job.shows.length) {
      schedulePaint();
    } else {
      if (job.scrollPreserve) restoreScrollPreserve(job.scrollPreserve);
      _paintJob = null;
    }
  }

  /** Pause results paint and only resume after a long watchlist idle stretch. */
  function pausePaintForWatchlist(ms = PAINT_IDLE_BEFORE_RESUME_MS) {
    if (!_paintJob) {
      // Still push the idle deadline so a pending first-wave delay can't start mid-reorder.
      _paintResumeAfter = Math.max(_paintResumeAfter, Date.now() + ms);
      cancelPaintTimer();
      cancelPaintIdleTimer();
      armPaintIdleResume();
      return;
    }
    _paintResumeAfter = Math.max(_paintResumeAfter, Date.now() + ms);
    cancelPaintTimer();
    cancelPaintIdleTimer();
    armPaintIdleResume();
  }

  function armPaintIdleResume() {
    if (!_paintJob) return;
    const wait = Math.max(0, _paintResumeAfter - Date.now());
    _paintIdleTimer = setTimeout(() => {
      _paintIdleTimer = null;
      if (_watchlistDragActive) {
        pausePaintForWatchlist(PAINT_IDLE_BEFORE_RESUME_MS);
        return;
      }
      if (Date.now() < _paintResumeAfter) {
        armPaintIdleResume();
        return;
      }
      schedulePaint();
    }, wait);
  }

  function resumePaintAfterDrag() {
    // Same path as pause: wait for a full idle window, don't paint between drops.
    pausePaintForWatchlist(PAINT_IDLE_BEFORE_RESUME_MS);
  }

  function renderShows(shows, opts = {}) {
    const root = $("#show-list");
    const token = ++_renderShowsToken;
    cancelPaintTimer();
    cancelPaintIdleTimer();
    _paintJob = null;
    ensureShowListDelegation();
    if (!shows?.length) {
      root.innerHTML = `<div class="empty">No shows match these filters. Try clearing filters or refresh.</div>`;
      return;
    }
    let firstWave = PAINT_FIRST_WAVE;
    // After a watch/reaction click we re-rank ~2s later. If we only paint 24
    // cards, scrollY clamps to a short document and the page jumps upward.
    // Ensure the anchored card is in the first wave so place can be restored.
    if (opts.ensureId) {
      const idx = shows.findIndex((s) => String(s.tmdbId) === String(opts.ensureId));
      if (idx >= 0) firstWave = Math.max(firstWave, Math.min(shows.length, idx + 6));
    }
    if (shows.length <= firstWave) {
      root.innerHTML = shows.map(cardHtml).join("");
      return;
    }
    // First wave immediately; hold the rest until the user is idle on the watchlist.
    root.innerHTML = shows.slice(0, firstWave).map(cardHtml).join("");
    _paintJob = {
      shows,
      offset: firstWave,
      token,
      scrollPreserve: opts.scrollPreserve || null,
    };
    _paintResumeAfter = Date.now() + PAINT_REST_DELAY_MS;
    armPaintIdleResume();
  }

  let _dashboardReqId = 0;
  let _deferredReloadAnchorId;
  let _dashboardReloadTimer = null;
  let _dashboardLateReloadTimer = null;
  let _watchlistDragActive = false;
  let _suppressWatchlistClickUntil = 0;
  let _watchlistQuietUntil = 0;
  let _userBrowseQuietUntil = 0;

  function noteUserBrowsing() {
    // Soft polls skip while the user is actively scrolling/reading.
    _userBrowseQuietUntil = Date.now() + 90_000;
  }

  function cancelScheduledDashboardReload() {
    if (_dashboardReloadTimer) clearTimeout(_dashboardReloadTimer);
    if (_dashboardLateReloadTimer) clearTimeout(_dashboardLateReloadTimer);
    _dashboardReloadTimer = null;
    _dashboardLateReloadTimer = null;
  }

  function scheduleDashboardReload(anchorId = null) {
    // Optimistic UI already updated buttons. One delayed reload picks up the
    // worker re-rank — avoid a 200ms full ~3MB dashboard fetch that felt laggy.
    if (_watchlistDragActive || Date.now() < _watchlistQuietUntil) return;
    // Never repaint the grid under an open season picker — "hide watched"
    // would remove the card the user is mid-way through ticking.
    if (seasonMenuOpen()) {
      _deferredReloadAnchorId = anchorId != null ? String(anchorId) : null;
      return;
    }
    cancelScheduledDashboardReload();
    const id = anchorId != null ? String(anchorId) : null;
    _dashboardLateReloadTimer = setTimeout(() => {
      _dashboardLateReloadTimer = null;
      if (_watchlistDragActive || Date.now() < _watchlistQuietUntil) return;
      if (seasonMenuOpen()) {
        _deferredReloadAnchorId = id;
        return;
      }
      loadDashboard({ preserveScroll: true, anchorId: id });
    }, 2200);
  }

  function applyOptimisticWatch(tmdbId, patch) {
    const id = String(tmdbId);
    const apply = (show) =>
      String(show.tmdbId) === id ? { ...show, ...patch } : show;
    cachedShows = cachedShows.map(apply);
    cachedWatchlist = cachedWatchlist.map(apply);
    cachedWatchedHistory = cachedWatchedHistory.map(apply);
    if (Object.prototype.hasOwnProperty.call(patch, "watchStatus")) {
      const show = cachedShows.find((row) => String(row.tmdbId) === id);
      const status = patch.watchStatus;
      if (show && ["want", "watching"].includes(status)) {
        const idx = cachedWatchlist.findIndex((row) => String(row.tmdbId) === id);
        const entry = { ...show, watchStatus: status, status };
        if (idx >= 0) cachedWatchlist[idx] = { ...cachedWatchlist[idx], ...entry };
        else cachedWatchlist = [...cachedWatchlist, entry];
      } else {
        cachedWatchlist = cachedWatchlist.filter((row) => String(row.tmdbId) !== id);
      }
      renderWatchSidebar(cachedWatchlist);
    }
  }

  async function loadDashboard(opts = {}) {
    const soft = opts.soft === true;
    const preserveScroll = opts.preserveScroll === true || soft;
    // Never start a fetch mid-drag — it races drop handlers.
    if (_watchlistDragActive) return;
    if (seasonMenuOpen()) return;
    // After reorder, skip the heavy dashboard rebuild entirely for a while so
    // the sidebar order (and the rest of the page) do not flash/reload.
    if (Date.now() < _watchlistQuietUntil) return;
    // Soft background polls: don't yank the page while the user is reading.
    if (soft && Date.now() < _userBrowseQuietUntil) return;
    const reqId = ++_dashboardReqId;
    const res = await fetch(`/api/dashboard?${queryParams()}`);
    if (reqId !== _dashboardReqId) return;
    if (_watchlistDragActive || Date.now() < _watchlistQuietUntil) return;
    if (res.status === 503) {
      $("#show-list").innerHTML = `<div class="empty">Waiting for first refresh…</div>`;
      return;
    }
    const data = await res.json();
    if (reqId !== _dashboardReqId) return;
    if (_watchlistDragActive || Date.now() < _watchlistQuietUntil) return;
    settings = data.settings || settings;
    genreBoostDefaults = data.genreBoostDefaults || genreBoostDefaults;
    favorites = data.favorites || favorites;
    cachedShows = data.shows || [];

    // Background poll: refresh chrome + in-memory cache only. Rebuilding the
    // card grid / sidebar every minute was resetting scroll to the top.
    if (soft) {
      renderHealth(data);
      renderAlerts(data.notify, data.subscriptions?.reminders);
      renderTasteProfile(data.tasteProfile);
      await maybeBrowserNotify(data.notify);
      return;
    }

    renderSubscriptions(data.subscriptions);
    renderWatchSidebar(data.watchlist || []);
    renderWatchedHistory(data.watchedHistory || []);
    renderTasteProfile(data.tasteProfile);
    renderHealth(data);
    renderAlerts(data.notify, data.subscriptions?.reminders);
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve))
    );
    if (reqId !== _dashboardReqId) return;
    if (_watchlistDragActive || Date.now() < _watchlistQuietUntil) return;
    applySortAndRender({
      preserveScroll,
      anchorId: opts.anchorId || null,
    });
    await maybeBrowserNotify(data.notify);
  }

  function fillSettingsForm() {
    if (!settings) return;
    $("#s-exclude-animation").checked = settings.excludeAnimation !== false;
    $("#s-exclude-procedurals").checked = settings.excludeProcedurals !== false;
    $("#s-procedural").value = settings.proceduralPenalty ?? 0.35;
    $("#s-exclude-foreign").checked = settings.excludeForeignLanguage === true;
    $("#s-foreign").value = settings.foreignLanguagePenalty ?? 0;
    $("#s-recent-years").value = settings.recentShowYears ?? 2;
    $("#s-old-penalty").value = settings.oldShowPenaltyRate ?? 0.15;
    $("#s-hide-idle").value = settings.hideIdleYears ?? 4;
    $("#s-quality-floor").value = settings.qualityFloor ?? settings.minImdbForTop ?? 7.0;
    $("#s-min-imdb").value = settings.minImdbRating ?? 6.0;
    $("#s-alert-threshold").value = settings.alertScoreThreshold ?? 62;
    $("#s-taste-weight").value = settings.tasteWeight ?? 0.18;
    $("#f-confidence").value = loadMinConfidencePreference();
    $("#s-favorites").value = favorites
      .map((favorite) =>
        favorite.tmdbId
          ? `${favorite.tmdbId}${favorite.name ? ` | ${favorite.name}` : ""}`
          : favorite.name
      )
      .join("\n");
    const w = settings.weights || {};
    $("#s-w-trakt").value = w.trakt ?? 0.28;
    $("#s-w-quality").value = w.quality ?? 0.28;
    $("#s-w-consensus").value = w.consensus ?? 0.16;
    $("#s-w-preference").value = w.preference ?? 0.18;
    $("#s-w-completion").value = w.completion ?? 0.1;
    $("#s-w-freshness").value = w.freshness ?? 0.12;
    renderGenreBoostInputs(settings.genreBoosts || genreBoostDefaults);
  }

  function renderGenreBoostInputs(values) {
    const root = $("#s-genre-boosts");
    if (!root) return;
    const max = Number(settings?.genreBoostMax) || 30;
    root.innerHTML = Object.keys(genreBoostDefaults).map((key) => {
      const value = Number(values?.[key] ?? genreBoostDefaults[key] ?? 0);
      return `<label><span>${escapeHtml(key)}</span><input type="number" min="0" max="${max}" step="1" value="${escapeAttr(value)}" data-genre-boost="${escapeAttr(key)}" /></label>`;
    }).join("");
  }

  async function saveSettings(ev) {
    ev.preventDefault();
    // Dashboard-side filter, not a server setting — persist locally.
    const minConf = Math.max(0, Math.min(1, Number($("#f-confidence").value) || 0));
    $("#f-confidence").value = minConf;
    saveMinConfidencePreference(minConf);
    const body = {
      excludeAnimation: $("#s-exclude-animation").checked,
      excludeProcedurals: $("#s-exclude-procedurals").checked,
      proceduralPenalty: Number($("#s-procedural").value),
      excludeForeignLanguage: $("#s-exclude-foreign").checked,
      foreignLanguagePenalty: Number($("#s-foreign").value),
      recentShowYears: Number($("#s-recent-years").value),
      oldShowPenaltyRate: Number($("#s-old-penalty").value),
      hideIdleYears: Number($("#s-hide-idle").value),
      qualityFloor: Number($("#s-quality-floor").value),
      minImdbForTop: Number($("#s-quality-floor").value),
      minImdbRating: Number($("#s-min-imdb").value),
      alertScoreThreshold: Number($("#s-alert-threshold").value),
      tasteWeight: Number($("#s-taste-weight").value),
      genreBoosts: Object.fromEntries(
        [...document.querySelectorAll("[data-genre-boost]")].map((input) => [
          input.dataset.genreBoost,
          Math.max(0, Math.min(Number(settings?.genreBoostMax) || 30, Number(input.value) || 0)),
        ])
      ),
      weights: {
        trakt: Number($("#s-w-trakt").value),
        quality: Number($("#s-w-quality").value),
        consensus: Number($("#s-w-consensus").value),
        preference: Number($("#s-w-preference").value),
        completion: Number($("#s-w-completion").value),
        freshness: Number($("#s-w-freshness").value),
      },
    };
    const res = await fetch("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    settings = data.settings;
    genreBoostDefaults = data.genreBoostDefaults || genreBoostDefaults;
    const favoriteRows = $("#s-favorites").value
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [left, ...rest] = line.split("|");
        const tmdbId = Number(left.trim());
        return Number.isFinite(tmdbId) && tmdbId > 0
          ? { tmdbId, name: rest.join("|").trim() || undefined }
          : { name: line };
      });
    const favoritesRes = await fetch("/api/favorites", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ favorites: favoriteRows }),
    });
    favorites = (await favoritesRes.json()).favorites || favoriteRows;
    $("#settings-dialog").close();
    loadDashboard();
  }

  async function bulkResolve() {
    const status = $("#s-bulk-status");
    const titles = $("#s-bulk-add").value
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    if (!titles.length) {
      status.textContent = "Add one title per line first.";
      return;
    }
    status.textContent = "Resolving…";
    try {
      const res = await fetch("/api/favorites/resolve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ titles }),
      });
      const data = await res.json();
      const resolved = (data.resolved || []).filter((r) => r.match);
      const unresolved = (data.resolved || []).filter((r) => !r.match).map((r) => r.input);
      const existing = new Set(
        $("#s-favorites").value
          .split(/\r?\n/)
          .map((line) => Number(line.split("|")[0].trim()))
          .filter((n) => Number.isFinite(n) && n > 0)
      );
      const additions = resolved
        .filter((r) => !existing.has(r.match.tmdbId))
        .map((r) => `${r.match.tmdbId} | ${r.match.name}`);
      if (additions.length) {
        const current = $("#s-favorites").value.trim();
        $("#s-favorites").value = (current ? current + "\n" : "") + additions.join("\n");
      }
      $("#s-bulk-add").value = "";
      status.textContent =
        `Added ${additions.length} · ${resolved.length - additions.length} already listed` +
        (unresolved.length ? ` · no match: ${unresolved.join(", ")}` : "") +
        ". Click Save to persist.";
    } catch (err) {
      status.textContent = `Error: ${err.message}`;
    }
  }

  function bind() {
    // Safety net: HTML5 `dragend` always fires on the drag source, but if a drop
    // lands outside a watch-list (or a browser quirk skips the per-handle
    // handler) we must still clear the flag so the next drag works and the
    // paused results paint resumes. Capture phase so stopPropagation can't hide it.
    document.addEventListener(
      "dragend",
      () => {
        if (!_watchlistDragActive) return;
        _watchlistDragActive = false;
        _suppressWatchlistClickUntil = Date.now() + 450;
        document
          .querySelectorAll(".watch-drop-line, .watch-drag-ghost")
          .forEach((el) => el.remove());
        document
          .querySelectorAll(".watch-quick-card.is-dragging")
          .forEach((el) => el.classList.remove("is-dragging"));
        document
          .querySelectorAll(".watch-quick-list.is-drag-target")
          .forEach((el) => el.classList.remove("is-drag-target"));
        resumePaintAfterDrag();
      },
      true
    );

    // Any watchlist interaction resets the paint-idle clock (covers bursts of
    // 3–4 reorders without letting results paint sneak back in between).
    document.querySelector(".watch-sidebar")?.addEventListener(
      "pointerdown",
      () => pausePaintForWatchlist(PAINT_IDLE_BEFORE_RESUME_MS),
      true
    );

    const sidebarPanel = $("#watch-sidebar-panel");
    if (sidebarPanel && window.matchMedia("(max-width: 900px)").matches) {
      sidebarPanel.removeAttribute("open");
    }
    const sortEl = $("#f-sort");
    if (sortEl) {
      sortEl.value = loadSortPreference();
      sortEl.addEventListener("change", () => {
        saveSortPreference(sortEl.value);
        applySortAndRender({ force: true });
      });
    }
    const limitEl = $("#f-limit");
    if (limitEl) {
      limitEl.value = loadLimitPreference();
      limitEl.addEventListener("change", () => {
        saveLimitPreference(limitEl.value);
        applySortAndRender({ force: true });
      });
    }
    const searchEl = $("#f-search");
    if (searchEl) {
      searchEl.addEventListener("input", () => {
        syncSearchClearButton();
        applySortAndRender({ force: true, syncSidebar: true });
      });
      searchEl.addEventListener("keydown", (event) => {
        if (event.key === "Escape" && searchEl.value) {
          event.preventDefault();
          clearSearchFilter();
        }
      });
    }
    $("#f-search-clear")?.addEventListener("click", clearSearchFilter);
    syncSearchClearButton();
    ["f-provider", "f-genre", "f-complete", "f-hide-watched"].forEach((id) => {
      $(`#${id}`).addEventListener("change", loadDashboard);
    });
    // Min confidence lives in the settings dialog now; restore the saved value
    // so buildQuery picks it up on the first load.
    $("#f-confidence").value = loadMinConfidencePreference();
    $("#btn-refresh").addEventListener("click", async () => {
      $("#btn-refresh").disabled = true;
      $("#btn-refresh").textContent = "Refreshing…";
      try {
        await fetch("/api/refresh", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        });
        await loadDashboard();
      } finally {
        $("#btn-refresh").disabled = false;
        $("#btn-refresh").textContent = "Refresh now";
      }
    });
    $("#btn-notify").addEventListener("click", async () => {
      if (!("Notification" in window)) {
        alert("This browser does not support notifications.");
        return;
      }
      const perm = await Notification.requestPermission();
      $("#btn-notify").textContent =
        perm === "granted" ? "Alerts enabled" : "Alerts blocked";
    });
    $("#btn-settings").addEventListener("click", () => {
      fillSettingsForm();
      $("#settings-dialog").showModal();
    });
    // Close the API status dropdown when clicking anywhere else.
    document.addEventListener("click", (event) => {
      const panel = $("#health-panel");
      if (panel?.open && !panel.contains(event.target)) panel.open = false;
    });
    $("#s-cancel").addEventListener("click", () => $("#settings-dialog").close());
    $("#settings-form").addEventListener("submit", saveSettings);
    $("#s-genre-boosts-reset")?.addEventListener("click", () => {
      renderGenreBoostInputs(genreBoostDefaults);
    });
    $("#s-bulk-resolve")?.addEventListener("click", bulkResolve);
    $("#taste-reset")?.addEventListener("click", async () => {
      if (!confirm("Reset learned taste? Watched history stays visible, but old marks stop influencing recommendations.")) return;
      await fetch("/api/taste-profile/reset", { method: "POST" });
      await loadDashboard();
    });
  }

  bind();
  // Track browsing so background polls never yank scroll mid-read.
  window.addEventListener("scroll", noteUserBrowsing, { passive: true });
  document.addEventListener("pointerdown", noteUserBrowsing, { passive: true });
  loadDashboard();
  setInterval(() => {
    if (document.visibilityState === "hidden") return;
    loadDashboard({ soft: true });
  }, 60_000);
})();
