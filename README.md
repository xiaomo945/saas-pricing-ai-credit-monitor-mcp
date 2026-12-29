# SaaS Pricing Change & AI Credit Trap Monitor (REST + MCP)

> **Founder Quick-Start Compliance Starter Pack ($9 on Gumroad)**: Prefer 1-click templates, checklists, and pre-built audit sheets? Grab the [$9 Starter Pack on Gumroad](https://9062378722276.gumroad.com/l/2027-founder-quickstart-compliance-starter-pack) or explore zero-upload tools at [TryOurAITools](https://tryouraitools.com/kit/?utm_source=github&utm_medium=readme&utm_campaign=exp1).

Zero-Playwright Apify Pay-Per-Event Actor (`$0.005/page`, 80% developer revenue share), Standby MCP Server, and RapidAPI OpenAPI 3.1 gateway powered by [https://pricing-api.tryouraitools.com/](https://pricing-api.tryouraitools.com/).

Built for AI FinOps teams, SaaS procurement leads, competitive intelligence pipelines, and autonomous AI agents checking vendor pricing before recommending tools.

## What It Audits Per SaaS Domain
1. **Live SSR Pricing & Tiers (`/pricing`, `/plans`)**: `pricing_public`, lowest/highest extracted monthly & annual prices, free tier availability, annual discount flags, and Contact Sales enterprise gating.
2. **Hidden AI Credit Trap Detector (`credit_trap_score_0_100`)**: Detects `ai_credit_billing_detected` (credits, fast requests, compute units, agent runs, resolutions), `implied_unit_price_disclosed` (missing per-credit dollar rate), `ai_addon_stacking`, `monthly_credit_expiry` (unused credit reset rules), `OPAQUE_OVERAGE_TERMS`, and missing Pricing JSON-LD.
3. **Auto-Renewal & Cancellation Risk (`/terms`)**: `auto_renewal_detected`, 30/60/90-day advance cancellation `cancellationNoticeDays`, unilateral price increase clauses, and deterministic `buyerRiskScore`.
4. **AI Search Readiness (`/robots.txt`, `/llms.txt`)**: AI crawler permissions (`GPTBot`, `ClaudeBot`, `PerplexityBot`, `OAI-SearchBot`, `Google-Extended`) and true `HTTP 200` vs SPA Soft-404 status (`llms_txt_status`).
5. **Deterministic Price Hike Diffs (`diff_saas_pricing_snapshots`)**: Flags `PRICE_HIKE_DETECTED`, `price_delta_pct`, `AI_CREDIT_GATING_INTRODUCED`, `UNIT_CREDIT_RATE_OBSCURED`, `SEPARATE_AI_ADDON_ADDED`, `RENEWAL_NOTICE_WINDOW_CHANGED`, and overall `severity`.

## Transparent Budget Table (No Ghost Charges)
Zero Ghost Charges rule: Apify PPE event `saas-pricing-page-audited` (`$0.005/page`) is **never** billed for invalid URLs, SSRF blocks, 403/404 responses, timeouts, or empty SPA shells (`$0` charged on failed extracts).

| Tier / Channel | Price (USD) | Typical Volume & Included Access |
|---|---|---|
| **Apify PPE (100 SaaS Audits)** | `$0.50` | 100 valid `/pricing` + `/terms` + `/llms.txt` audits (`$0.005/page`) |
| **Apify PPE (1,000 SaaS Audits)** | `$5.00` | 1,000 valid audits (`~75%+` compute margin via lightweight HTTP, no browser overhead) |
| **RapidAPI MCP Pro Plan** | `$29/mo` | Predictable monthly REST + MCP quota via `openapi-rapidapi.json` (`cancel anytime`) |
| **Free No-Signup Sandbox** | `$0` (`3/day`) | Live sandbox at [https://pricing-api.tryouraitools.com/docs](https://pricing-api.tryouraitools.com/docs) |

## MCP Tools (`tools/list`, Read-Only Annotated)
- `audit_saas_pricing_credit_trap` : Live audit any B2B SaaS `/pricing` URL for pricing tiers and 0-100 AI Credit Trap Score.
- `diff_saas_pricing_snapshots` : Compare baseline and current pricing snapshots to flag price hikes and AI credit policy regressions.
- `get_saas_pricing_sample_feed` : Fetch sample B2B SaaS benchmark data from `pricing-api.tryouraitools.com`.

## Claude Code / Cursor MCP Quickstart (stdio)
```json
{
  "mcpServers": {
    "saas-pricing-monitor": {
      "command": "node",
      "args": ["src/main.mjs", "--mcp-stdio"]
    }
  }
}
```

## HTTP Standby & RapidAPI Quickstart
```bash
# Start local HTTP + MCP Standby server (port 8080 by default)
PORT=8080 node src/main.mjs --http

# Optional RapidAPI origin protection: set env var before launch
# RAPIDAPI_PROXY_SECRET=your_configured_proxy_secret
```

- **2027 CA AB 2863 Auto-Renewal Consent & Click-to-Cancel Free Checklist (DP-38)**: [View Checklist Gist](https://gist.github.com/xiaomo945/ae02669e5e12058ead492bb5459dfca6) · [Download Top 26 Free PDF Bundle ZIP (52 Files)](https://github.com/xiaomo945/us-compliance-validator-mcp/releases/download/v2027.1-free-compliance-bundle/Top26-Free-2027-Compliance-CheatSheets-PDF-Bundle.zip) · [All 37 Free Checklists](https://gist.github.com/xiaomo945/1f9313d6413dcced0ee33b0f5e3bfce5)
- **Production n8n Compliance & SaaS Pricing Blueprints (EXP-001)**: [Download n8n Blueprint Vault ($19/$49/$129)](https://9062378722276.gumroad.com/l/2027-production-n8n-compliance-saas-pricing-blueprints?utm_source=github_readme) · [34 Free 2027 PDF Cheat Sheets ($0+ PWYW)](https://9062378722276.gumroad.com/l/34-free-2027-compliance-cheat-sheets-pdf-bundle?utm_source=github_readme)
