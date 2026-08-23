# TV Trend Dashboard

Local-only dashboard that ranks currently trending TV shows using:

- **TMDB** — trending, genres, US watch providers, reviews, episode schedules
- **Trakt** — trending / watched / played chart buzz (replaces Reddit)
- **IMDb** — official daily non-commercial ratings dataset
- **OMDb** (optional) — Metascore / extra ratings
- **Rotten Tomatoes** — Tomatometer scraped from RT TV pages (cached; no API key)

Preferences favor sci-fi, fantasy, suspense, and thrillers; animation and non-scripted shows are hidden by default; procedurals are excluded; Apple TV+ and fully released seasons are boosted. Discovery combines deep TMDB editorial/airing lists, quality and returning-series queries, genre searches, and a dynamically resolved set of major US streaming providers. Set `TV_TRENDS_ENRICH_LIMIT` (default `1200`) and `TV_TRENDS_ENRICH_CONCURRENCY` (default `8`, max `12`) to tune the daily detail-enrichment pass.

Watch statuses also train a deterministic, local-only taste profile. Watched choices
carry the strongest positive signal, Watching and Want carry smaller signals, and
Not for us is negative. The ranker normalizes all existing base weights, reserves
18% for taste by default, then scales that share by history confidence. Quality
floors and hard exclusions still apply afterward, so taste cannot rescue a proven
low-quality title. Settings can reduce the share to 0 or reset learning without
deleting watched history.

## Setup

```powershell
cd tools/tv-trends
copy .env.example .env
# fill in TMDB_API_KEY + TRAKT_CLIENT_ID
npm install
npm start
```

Create a Trakt API app at https://trakt.tv/oauth/applications (Redirect URI can be `urn:ietf:wg:oauth:2.0:oob`). Put the **Client ID** in `.env` as `TRAKT_CLIENT_ID` — no secret needed for public trending endpoints.

Open **http://127.0.0.1:4177**

From the repo root you can also run:

```powershell
npm run tv:start
npm run tv:test
```

## Notes

- Binds to loopback only (`127.0.0.1`). Not deployed with TravelByVibe.
- Caches live under `data/` (gitignored).
- Watch history and learned-profile reset state remain local under `data/`.
- Always-include shows are stored in `data/favorites.json` and can be edited in Settings. Foundation is seeded by default.
- Daily browser notifications require the dashboard tab to be open (or appear as an in-app alert next visit).
