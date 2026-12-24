# EXP-008 Publish & Deployment Checklist: Apify Store + RapidAPI Hub

## 1. Apify Store (`flyinghippo/saas-pricing-ai-credit-monitor-mcp`)
1. Run `apify push` inside `E:\hippo-next-venture\apify-saas-pricing-monitor\`.
2. In Apify Console -> **Publication & Monetization**:
   - Select **Pay Per Event (PPE)** (`80%` developer revenue share).
   - Import `.actor/pay_per_event.json`:
     - `saas-pricing-page-audited`: `$0.005`
     - `pricing-snapshot-diff`: `$0.005`
   - Enable **Standby mode** (`APIFY_META_ORIGIN=STANDBY`, MCP server endpoint `POST /mcp`, OpenAPI `GET /openapi.json`, health `GET /health`).
   - Copy `.actor/actor.json` `seoTitle` (58 chars) and `seoDescription` (156 chars) and 12 keywords into Apify Store SEO fields.

## 2. RapidAPI Hub (`SaaS Pricing Change & AI Credit Trap Monitor API + MCP`, `$29/mo`)
1. Import `openapi-rapidapi.json` into RapidAPI Studio (server base: `https://pricing-api.tryouraitools.com` or deployed Apify Standby URL).
2. Enable **RapidAPI Origin Security** by setting environment variable `RAPIDAPI_PROXY_SECRET` on the hosted standby gateway (never commit real secrets to source files).
3. Configure Plans (monthly/annual recurring, zero indefinite lock-in claims):
   - **Basic (Free Sandbox)**: `$0/mo` (`3 requests/day`)
   - **Pro (Monitor + MCP)**: `$29/mo` (`1,500 requests/mo`, overage `$0.02/req`)
   - **Scale / Agency**: `$99/mo` (`10,000 requests/mo`)
4. Toggle RapidAPI **MCP Server Publishing** on `openapi-rapidapi.json` endpoints (`auditSaasPricingAndAiCreditTrap`, `diffSaasPricingSnapshots`, `getSaasPricingBenchmarkSample`, `getPricingMonitorHealth`).

## 3. Post-Launch Verification Gate
- After both Apify Store URL and RapidAPI Hub listing return live `HTTP 200`, report both URLs to `GEO v1` to append verified store references to `tryouraitools.com/llms.txt`.
