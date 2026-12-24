# Tring IVR Catalog & Collector Worker

Public, privacy-first phone menu catalog for **Tring** and **Tring++**.

## Privacy Rules (Enforced on Both Client & Server)

1. **Zero audio uploaded — ever.** Only structured DTMF menu JSON (`digit`, `label`, `action`) is ever shared.
2. **Public helplines only.** Toll-free numbers (`1800...` / `1860...`), public shortcodes (`139`, `198`, `1947`, `1930`, `1906`, ...), and verified public customer care landlines. Personal 10-digit mobile numbers are rejected on both the device and the server.
3. **Zero PII.** Any sequence of 4+ consecutive digits is stripped before storage.
4. **Anonymous & consensus-gated.** Contributors are deduplicated via a daily rotating SHA-256 hash (`installHash + UTC date`). Community updates require `>= 3` agreeing submissions and decay smoothly with a 60-day half-life plus `Worked / Changed` votes.

## Deploying the Free Cloudflare Worker + D1 Backend

```bash
node scripts/validate.mjs
node scripts/seed-sql.mjs > worker/seed.sql
cd worker
npx wrangler d1 create tring-ivr-catalog
# Paste the printed database_id into wrangler.toml
npx wrangler d1 execute tring-ivr-catalog --remote --file=./schema.sql
npx wrangler d1 execute tring-ivr-catalog --remote --file=./seed.sql
npx wrangler deploy
```

Once deployed, set `IVR_COLLECTOR_URL` in Tring's `app/build.gradle.kts` (or `IvrCatalog.kt`) to your Worker URL (`https://tring-ivr-catalog.<your-subdomain>.workers.dev`).

Until a collector URL is configured, Tring ships with the bundled `app/src/main/assets/ivr_catalog.json` and refreshes weekly via ETag from `https://raw.githubusercontent.com/jaswantk917/tring-ivr-catalog/main/catalog.json` whenever online.
