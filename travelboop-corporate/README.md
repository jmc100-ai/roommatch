# travelboop-corporate

Standalone **TravelBoop, LLC** corporate website for Cloudflare Pages.

Recovered from the preserved source in `jmc100-ai/roommatch` (`client/travelboop-company.html`, introduced in commit `3d2fdaa`), then made fully static so it does not depend on Render, Supabase, or the retired TravelByVibe application stack.

## Stack

- Static HTML / CSS only
- Cloudflare Pages project name: `travelboop-corporate`
- No Node server, no API calls, no environment secrets required at runtime

## Local preview

```bash
npx --yes serve .
# or: python3 -m http.server 8787
```

## Deploy (direct upload)

Requires Cloudflare account API token with **Cloudflare Pages — Edit** and the account ID:

```bash
export CLOUDFLARE_API_TOKEN=...
export CLOUDFLARE_ACCOUNT_ID=...
npx --yes wrangler@4 pages project create travelboop-corporate --production-branch=main
npx --yes wrangler@4 pages deploy . --project-name=travelboop-corporate --commit-dirty=true
```

Do **not** attach a custom domain until DNS cutover is explicitly approved.

## Pages

| Path | Content |
|------|---------|
| `/` | Corporate homepage (original design / copy, product section without live TravelByVibe dependency) |
| `/privacy/` | Corporate-site privacy policy |
| `/terms/` | Corporate-site terms |

See `IMAGE-LICENSING.md` for favicon rights.
