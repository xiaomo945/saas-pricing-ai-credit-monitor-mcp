import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  analyzePricingAndCreditTraps,
  auditSaasPricingPage,
  diffPricingSnapshots,
  extractAutoRenewalSignals,
  parseLlmsTxtSignal,
  SsrfValidationError,
  validatePublicUrl,
} from '../src/pricingMonitorEngine.mjs';
import {
  createMonitorHttpServer,
  handleMcpJsonRpc,
  MCP_TOOLS,
} from '../src/mcpServer.mjs';
import { createPpeBilling } from '../src/ppeBilling.mjs';
import { runPricingMonitorActor } from '../src/main.mjs';

function makeMockFetch(routes) {
  return async (url) => {
    const key = String(url);
    const hit = routes[key];
    if (!hit) {
      return new Response('Not Found', { status: 404, headers: { 'content-type': 'text/plain' } });
    }
    return new Response(hit.body || '', {
      status: hit.status || 200,
      headers: { 'content-type': hit.contentType || 'text/html; charset=utf-8', ...(hit.headers || {}) },
    });
  };
}

test('auditSaasPricingPage extracts pricing tiers, Hidden AI Credit Trap score, terms risk, and llms.txt status', async () => {
  const mockFetch = makeMockFetch({
    'https://acme-ai.example/pricing': {
      status: 200,
      body: `
        <html><body>
          <h1>Acme AI Pricing</h1>
          <p>Starter $29/mo includes 1,000 AI credits per month. Unused credits expire at the end of the month.</p>
          <p>Pro $99/mo + $25 AI add-on for Copilot assistant. Overage billed via pay-as-you-go top-up.</p>
          <p>Enterprise plan: Contact sales for custom pricing.</p>
        </body></html>
      `,
    },
    'https://acme-ai.example/terms': {
      status: 200,
      body: `
        <html><body>
          <p>Subscriptions automatically renew unless cancelled with at least 60 days prior written notice before the renewal date. Fees are non-refundable and we reserve the right to increase fees upon renewal.</p>
        </body></html>
      `,
    },
    'https://acme-ai.example/robots.txt': {
      status: 200,
      contentType: 'text/plain',
      body: 'User-agent: GPTBot\nAllow: /\nUser-agent: ClaudeBot\nDisallow: /\n',
    },
    'https://acme-ai.example/llms.txt': {
      status: 200,
      contentType: 'text/html',
      body: '<!doctype html><html><body>SPA shell Soft-404</body></html>',
    },
  });

  const res = await auditSaasPricingPage('https://acme-ai.example/pricing', { fetchImpl: mockFetch });
  assert.equal(res.ok, true);
  assert.equal(res.hasValidExtract, true);
  assert.equal(res.pricing_public, true);
  assert.equal(res.lowestPublicPrice, 29);
  assert.equal(res.highestPublicPrice, 99);
  assert.equal(res.ai_credit_billing_detected, true);
  assert.equal(res.implied_unit_price_disclosed, false);
  assert.equal(res.ai_addon_stacking, true);
  assert.equal(res.monthly_credit_expiry, true);
  assert.equal(res.credit_trap_score_0_100, 90);
  assert.equal(res.auto_renewal_detected, true);
  assert.equal(res.cancellationNoticeDays, 60);
  assert.equal(res.llms_txt_status, 'soft_404_html');
  assert.equal(res.robotsPolicy.GPTBot, 'allow');
  assert.equal(res.robotsPolicy.ClaudeBot, 'disallow');
});

test('SSRF defense rejects localhost, private CIDRs, metadata endpoints, and embedded credentials', () => {
  for (const bad of [
    'http://127.0.0.1/pricing',
    'http://169.254.169.254/latest/meta-data',
    'https://localhost:3000/pricing',
    'https://10.0.0.5/pricing',
    'https://user:pass@stripe.com/pricing',
    'file:///etc/passwd',
  ]) {
    assert.throws(() => validatePublicUrl(bad), SsrfValidationError);
  }
});

test('diffPricingSnapshots detects price hikes, new AI credit gating, obscured unit rate, and renewal window increases', () => {
  const prev = {
    domain: 'saas.example',
    lowestPublicPrice: 20,
    extractedPrices: [{ raw: '$20/mo', amount: 20, period: 'monthly' }],
    usesAiCreditsOrTokens: false,
    hasExplicitUnitRate: true,
    hasPaidAiAddOn: false,
    hasOverageOrTopUp: false,
    aiPricingTrapScore: 20,
    cancellationNoticeDays: 30,
    llmsTxtPresent: true,
  };
  const curr = {
    domain: 'saas.example',
    lowestPublicPrice: 29,
    extractedPrices: [{ raw: '$29/mo', amount: 29, period: 'monthly' }],
    usesAiCreditsOrTokens: true,
    hasExplicitUnitRate: false,
    hasPaidAiAddOn: true,
    hasOverageOrTopUp: true,
    aiPricingTrapScore: 85,
    cancellationNoticeDays: 60,
    llmsTxtPresent: false,
  };

  const diff = diffPricingSnapshots(prev, curr);
  assert.equal(diff.hasChanges, true);
  assert.equal(diff.price_delta_pct, 45);
  assert.equal(diff.new_ai_credit_caps, true);
  assert.equal(diff.overage_clause_changes, true);
  assert.equal(diff.severity, 'CRITICAL');
  assert.ok(diff.changes.some((c) => c.eventType === 'PRICE_HIKE_DETECTED'));
  assert.ok(diff.changes.some((c) => c.eventType === 'AI_CREDIT_GATING_INTRODUCED'));
  assert.ok(diff.changes.some((c) => c.eventType === 'UNIT_CREDIT_RATE_OBSCURED'));
});

test('Apify Actor enforces Zero Ghost Charges ($0 on 404/empty) and halts cleanly on PPE charge limit ($0.005/page)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pricing-mon-'));
  const mockFetch = makeMockFetch({
    'https://good1.example/pricing': {
      status: 200,
      body: '<html><body><p>Starter $19/mo plan with 500 AI credits included and Contact sales enterprise tier.</p></body></html>',
    },
    'https://good2.example/pricing': {
      status: 200,
      body: '<html><body><p>Growth $49/mo plan with 1,000 AI credits included.</p></body></html>',
    },
  });

  // 1) Zero Ghost Charges on missing/404 domain
  const emptyOut = await runPricingMonitorActor({
    input: { mode: 'audit', urls: ['https://missing404.example/pricing'] },
    storageDir: path.join(tmpDir, 'ghost-check'),
    fetchImpl: mockFetch,
    actorSdk: {
      init: async () => {},
      charge: async () => {
        throw new Error('Must not charge on 404 empty extract');
      },
      pushData: async () => {},
      setValue: async () => {},
      exit: async () => {},
    },
  });
  assert.equal(emptyOut.ppeSummary.totalEstimatedUsd, 0);
  assert.equal(emptyOut.ppeSummary.events.length, 0);

  // 2) PPE $0.005/page limit reached after first valid audit
  let chargeCalls = 0;
  const pushed = [];
  const ppeOut = await runPricingMonitorActor({
    input: { mode: 'audit', urls: ['https://good1.example/pricing', 'https://good2.example/pricing'] },
    storageDir: path.join(tmpDir, 'limit-check'),
    fetchImpl: mockFetch,
    actorSdk: {
      init: async () => {},
      charge: async ({ eventName }) => {
        chargeCalls += 1;
        assert.equal(eventName, 'saas-pricing-page-audited');
        return { eventChargeLimitReached: chargeCalls >= 1, chargedCount: 1 };
      },
      pushData: async (rows) => pushed.push(...rows),
      setValue: async () => {},
      exit: async () => {},
    },
  });
  assert.equal(ppeOut.ppeSummary.totalEstimatedUsd, 0.005);
  assert.equal(ppeOut.ppeSummary.haltedByChargeLimit, true);
  assert.equal(pushed.length, 1);
  assert.ok(fs.existsSync(path.join(tmpDir, 'limit-check', 'key_value_stores', 'default', 'PPE_SUMMARY.json')));
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('MCP JSON-RPC 2.0 and HTTP Standby server enforce RapidAPI secret, tool annotations, and OpenAPI schema', async () => {
  assert.equal(MCP_TOOLS.length, 3);
  for (const t of MCP_TOOLS) {
    assert.equal(t.annotations.readOnlyHint, true);
    assert.equal(t.annotations.destructiveHint, false);
  }

  const initRes = await handleMcpJsonRpc({ jsonrpc: '2.0', id: 1, method: 'initialize' });
  assert.equal(initRes.result.serverInfo.name, 'saas-pricing-ai-credit-monitor-mcp');

  const listRes = await handleMcpJsonRpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.deepEqual(
    listRes.result.tools.map((t) => t.name),
    ['audit_saas_pricing_credit_trap', 'diff_saas_pricing_snapshots', 'get_saas_pricing_sample_feed'],
  );

  const mockFetch = makeMockFetch({
    'https://demo.example/pricing': {
      status: 200,
      body: '<html><body><p>Pro $49/mo includes 2,000 AI credits. Contact sales for enterprise.</p></body></html>',
    },
  });
  const ppe = createPpeBilling();
  const server = createMonitorHttpServer({
    ppeBilling: ppe,
    fetchImpl: mockFetch,
    rapidApiProxySecret: 'unit-test-env-proxy-token',
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const health = await (await fetch(`${baseUrl}/health`)).json();
    assert.equal(health.ok, true);
    assert.equal(health.pricing.apifyPpePerPageUsd, 0.005);
    assert.equal(health.pricing.rapidApiProMonthlyUsd, 29);

    const openApi = await (await fetch(`${baseUrl}/openapi.json`)).json();
    assert.equal(openApi.openapi, '3.1.0');
    assert.equal(openApi.paths['/v1/audit/domain'].post.operationId, 'auditSaasPricingAndAiCreditTrap');
    assert.equal(openApi.paths['/v1/diff/snapshots'].post.operationId, 'diffSaasPricingSnapshots');

    // Unauthorized without RapidAPI secret
    const blocked = await fetch(`${baseUrl}/v1/audit/domain`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ domain: 'https://demo.example/pricing' }),
    });
    assert.equal(blocked.status, 403);

    // Authorized with RapidAPI secret
    const okRes = await fetch(`${baseUrl}/v1/audit/domain`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-rapidapi-proxy-secret': 'unit-test-env-proxy-token',
      },
      body: JSON.stringify({ domain: 'https://demo.example/pricing' }),
    });
    assert.equal(okRes.status, 200);
    const body = await okRes.json();
    assert.equal(body.credit_trap_score_0_100, 65);
    assert.equal(ppe.getSummary().totalEstimatedUsd, 0.005);

    // MCP HTTP /mcp endpoint
    const mcpRpc = await (
      await fetch(`${baseUrl}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 9,
          method: 'tools/call',
          params: { name: 'audit_saas_pricing_credit_trap', arguments: { domain: 'https://demo.example/pricing' } },
        }),
      })
    ).json();
    assert.equal(mcpRpc.result.isError, false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('Hygiene guard: zero Track A leaks, zero em-dashes, zero banned words, zero real secrets across package', () => {
  const pkgRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')), '..');
  const checkFiles = [
    'package.json',
    'Dockerfile',
    'README.md',
    'llms.txt',
    'server.json',
    'smithery.yaml',
    'openapi-rapidapi.json',
    'RAPIDAPI_APIFY_PUBLISH_GUIDE.md',
    '.actor/actor.json',
    '.actor/input_schema.json',
    '.actor/output_schema.json',
    '.actor/pay_per_event.json',
    'src/main.mjs',
    'src/mcpServer.mjs',
    'src/ppeBilling.mjs',
    'src/pricingMonitorEngine.mjs',
  ];

  for (const rel of checkFiles) {
    const content = fs.readFileSync(path.join(pkgRoot, rel), 'utf8');
    assert.equal(/useaitools\.me|#160/i.test(content), false, `Track A leak in ${rel}`);
    assert.equal(/[—–]/.test(content), false, `Em-dash found in ${rel}`);
    assert.equal(/\b(permanent|permanently|perpetual|forever|lifetime|paypal)\b|永久/i.test(content), false, `Banned pricing/wallet term in ${rel}`);
    assert.equal(/(creem_live_|creem_test_|sk_live_|apify_api_|ghp_[A-Za-z0-9]{10}|AIza[0-9A-Za-z_-]{10})/i.test(content), false, `Hardcoded secret pattern in ${rel}`);
  }
});
