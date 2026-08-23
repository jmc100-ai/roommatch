# AdSense rollout (TravelByVibe)

**Status (verified live):** Site tag + `ads.txt` live (`ca-pub-1676426360650922`). Ad **unit code** is deployed and env-gated. Privacy mentions Google AdSense. **Filled units are off** until slot env vars are set after Google marks the site Ready.

## Placements (code shipped)

| Surface | Where | Slot env | Notes |
|---------|-------|----------|-------|
| **Home (`/`)** | Fixed bottom banner on city step only | `ADSENSE_SLOT_HOME` | Hidden on Boop, results, hotel detail (`syncHomeAdBanner`) |
| **Marketing SEO** | In-content module before `<footer>` | `ADSENSE_SLOT_MARKETING` | All pages via `serveMarketingHtml` → `injectMarketingAdModule` |
| **Hotel stay landings** (`/stays/…`) | Same module; hotel slot preferred | `ADSENSE_SLOT_HOTEL` (falls back to marketing) | Same marketing HTML pipeline |

## Skip for v1

- Search results, Boop wizard, in-app hotel detail — no ad units.
- Privacy / terms — AdSense script OK; no ad units on legal pages.

## Render env (after you create ad units)

You can **create Display ad units in AdSense before the site shows Ready**. Ads won’t fill until Google approves, but we can wire slot IDs now so fills start automatically.

Suggested unit names: `home_bottom_banner`, `marketing_incontent`, `hotel_landing_incontent`. Copy each **slot ID** (digits only), then either paste them to the agent or run:

```bash
npm run adsense:slots -- --home=111 --marketing=222 --hotel=333
```

Set the printed values on Render service `roommatch`:

```
ADSENSE_CLIENT=ca-pub-1676426360650922
ADSENSE_SLOT_HOME=<slot id>
ADSENSE_SLOT_MARKETING=<slot id>
ADSENSE_SLOT_HOTEL=<slot id>
ADSENSE_ADS_ENABLED=1
```

Optional kill switch: `ADSENSE_ADS_ENABLED=0` (keeps slot IDs, hides units).

Redeploy / restart after env changes. Confirm with `GET /api/adsense-status` (`units_enabled: true`).

## Checklist

- [x] Head loader on app + marketing + legal
- [x] `GET /ads.txt` → `google.com, pub-1676426360650922, DIRECT, f08c47fec0942fa0`
- [x] Home bottom banner (env-gated; city step only)
- [x] Marketing in-content inject
- [x] Hotel `/stays/` landings (hotel or marketing slot)
- [x] Privacy copy — AdSense / advertising cookies (`/privacy` + in-app)
- [x] Smoke test: `npm run test:adsense`
- [x] E2E with fake slots: `npm run test:adsense-e2e` (home + marketing + `/stays/` inject)
- [x] `GET /api/adsense-status` — boolean readiness (no slot secrets)
- [ ] AdSense dashboard: site **Ready** *(or create units now and wire slots early)*
- [ ] Create 3 ad units + set Render slot env vars + restart
- [ ] Spot-check live: `/api/adsense-status` slots true; pages include `data-ad-slot`
- [ ] Spot-check EEA CMP (Google consent) if enabled

## Spot-check URLs (after slots are set)

- Home (city step): https://www.travelbyvibe.com/
- Marketing: https://www.travelbyvibe.com/mexico-city-hotels
- Stay: any `/stays/…` URL from the sitemap

## Not this goal

**Google Ads** (paid clicks *to* the site) is separate from **AdSense** (ads *on* the site).
