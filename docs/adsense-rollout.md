# AdSense rollout (TravelByVibe)

**Status:** Site tag + `ads.txt` live (`ca-pub-1676426360650922`). Ad unit **code** is wired and env-gated — waiting on Google site approval + ad unit slot IDs in Render.

**Units stay empty until you set slot env vars** (see below). Safe to deploy pre-approval.

## Placements (implemented)

| Surface | Where | Slot env | Notes |
|---------|-------|----------|-------|
| **Home (`/`)** | Fixed bottom banner on city step only | `ADSENSE_SLOT_HOME` | Hidden on Boop, results, hotel detail (`syncHomeAdBanner`) |
| **Marketing SEO** | In-content module before `<footer>` | `ADSENSE_SLOT_MARKETING` | All pages served by `serveMarketingHtml` |
| **Hotel stay landings** (`/stays/…`) | Same module, hotel slot preferred | `ADSENSE_SLOT_HOTEL` (falls back to marketing slot) | ~800 indexable stay pages |

## Skip for v1

- Search results, Boop wizard, in-app hotel detail (`/hotel/:id`) — no ad units.
- Privacy / terms — AdSense script OK; no ad units on legal pages.

## Render env (after AdSense approval)

Create three display ad units in AdSense (suggested names: `home_bottom_banner`, `marketing_incontent`, `hotel_landing_incontent`), then set on Render:

```
ADSENSE_CLIENT=ca-pub-1676426360650922
ADSENSE_SLOT_HOME=<numeric slot id>
ADSENSE_SLOT_MARKETING=<numeric slot id>
ADSENSE_SLOT_HOTEL=<numeric slot id>
ADSENSE_ADS_ENABLED=1
```

Optional: set `ADSENSE_ADS_ENABLED=0` to disable all filled units without removing slot IDs.

Restart / redeploy after env changes.

## Implementation checklist

- [x] Head loader on app + marketing + legal
- [x] `GET /ads.txt` → `google.com, pub-1676426360650922, DIRECT, f08c47fec0942fa0`
- [x] Home bottom banner (env-gated; city step only)
- [x] Marketing in-content inject (`injectMarketingAdModule`)
- [x] Hotel `/stays/` landings (hotel slot or marketing fallback)
- [x] Privacy copy — Google AdSense / advertising cookies (`/privacy`, in-app overlay)
- [ ] AdSense site status = **Ready** (Google dashboard)
- [ ] Create ad units + set Render slot env vars
- [ ] Spot-check live: [home](https://www.travelbyvibe.com/), a marketing page, a `/stays/` page
- [ ] Spot-check EEA CMP message (Google consent choices) if using Google CMP

## Spot-check URLs (after slots are set)

- Home city step: https://www.travelbyvibe.com/
- Marketing hub: https://www.travelbyvibe.com/mexico-city-hotels
- Stay landing: pick any URL from sitemap under `/stays/`
