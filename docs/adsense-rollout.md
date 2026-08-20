# AdSense rollout (TravelByVibe)

**Status:** Site tag + `ads.txt` live (`ca-pub-1676426360650922`). Waiting on Google site approval + CMP.

**Do not ship ad units until AdSense marks the site Ready to show ads.**

## Planned placements (after approval)

1. **Home (`/`)** — bottom banner on `#home-v2` only; hide on wizard, results, hotel detail.
2. **Marketing SEO pages** — one labeled in-content module (inject via `serveMarketingHtml`, same pattern as PostHog).
3. **Hotel landing / stay pages** — include the same (or a dedicated) ad module on indexable hotel stay landings under `/stays/…` and any other hotel SEO landing templates. *Explicitly requested 2026-08-20 — do not skip these when wiring units.*

## Skip for v1

- Search results, Boop wizard, in-app hotel detail conversion surfaces (optional later).
- Privacy / terms (script OK; no ad units required).

## Implementation checklist

- [ ] AdSense site status = ready
- [ ] Create units: `home_bottom_banner`, `marketing_incontent` (reuse or add `hotel_landing_incontent` if slots should differ)
- [ ] Env: `ADSENSE_CLIENT`, slot IDs
- [ ] Home banner + marketing inject
- [ ] **Hotel landing / stay pages ad module**
- [ ] Privacy copy mentions Google advertising / cookies
- [ ] Spot-check EEA CMP message appears for EU VPN if using Google CMP

## Already done

- Head loader on app + marketing + legal
- `GET /ads.txt` → `google.com, pub-1676426360650922, DIRECT, f08c47fec0942fa0`
