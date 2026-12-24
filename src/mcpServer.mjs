import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import {
  auditSaasPricingPage,
  diffPricingSnapshots,
  fetchCuratedPricingSample,
} from './pricingMonitorEngine.mjs';

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};

export const MCP_TOOLS = [
  {
    name: 'audit_saas_pricing_credit_trap',
    description:
      'Audit any public B2B SaaS pricing URL to extract pricing visibility, AI credit billing mechanics, AI add-on stacking, monthly credit expiration, auto-renewal risk, llms.txt health, and a deterministic 0-100 Hidden AI Credit Trap Score.',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        domain: { type: 'string', description: 'Target B2B SaaS domain or /pricing URL (e.g. "linear.app" or "https://linear.app/pricing").' },
        includeTermsScan: { type: 'boolean', default: true },
        includeAiCreditTrapScore: { type: 'boolean', default: true },
        includeLlmsTxtCheck: { type: 'boolean', default: true },
        useUpstreamGateway: { type: 'boolean', default: false },
      },
      required: ['domain'],
    },
  },
  {
    name: 'diff_saas_pricing_snapshots',
    description:
      'Compare a baseline and current SaaS pricing snapshot JSON to detect seat price inflation, new AI credit caps, overage fee introductions, and billing term changes.',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        baselineSnapshot: { type: 'object', description: 'Baseline snapshot object from audit_saas_pricing_credit_trap' },
        currentSnapshot: { type: 'object', description: 'Current snapshot object; if omitted and domain is set, fetches live.' },
        domain: { type: 'string', description: 'Optional SaaS domain to fetch live current snapshot before diffing.' },
      },
      required: ['baselineSnapshot'],
    },
  },
  {
    name: 'get_saas_pricing_sample_feed',
    description:
      'Return a free sample JSON benchmark of live SaaS pricing tiers, AI credit trap scores, and llms.txt readiness without requiring an API key.',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
];

export async function executeMonitorTool(toolName, args = {}, { ppeBilling = null, fetchImpl = fetch } = {}) {
  if (toolName === 'audit_saas_pricing_credit_trap') {
    if (ppeBilling?.isLimitReached?.()) {
      return { ok: false, error: 'APIFY_PPE_CHARGE_LIMIT_REACHED', billing: ppeBilling.getSummary() };
    }
    const result = await auditSaasPricingPage(args.domain || args.url, {
      fetchImpl,
      includeTermsScan: args.includeTermsScan !== false,
      includeAiCreditTrapScore: args.includeAiCreditTrapScore !== false,
      includeLlmsTxtCheck: args.includeLlmsTxtCheck !== false,
      useUpstreamGateway: Boolean(args.useUpstreamGateway),
    });
    // Zero Ghost Charges: charge $0.005 ONLY if valid structured pricing/credit data was extracted
    if (result.hasValidExtract && ppeBilling) {
      const charge = await ppeBilling.charge('saas-pricing-page-audited', 1);
      if (charge.eventChargeLimitReached && charge.count === 0) {
        return { ok: false, error: 'APIFY_PPE_CHARGE_LIMIT_REACHED', billing: ppeBilling.getSummary() };
      }
    }
    return result;
  }

  if (toolName === 'diff_saas_pricing_snapshots') {
    if (ppeBilling?.isLimitReached?.()) {
      return { ok: false, error: 'APIFY_PPE_CHARGE_LIMIT_REACHED', billing: ppeBilling.getSummary() };
    }
    const baseline = args.baselineSnapshot || args.previousSnapshot || null;
    let curr = args.currentSnapshot || null;
    if (!curr && args.domain) {
      curr = await auditSaasPricingPage(args.domain, { fetchImpl });
      if (!curr.hasValidExtract) {
        return { ok: false, error: 'CURRENT_SNAPSHOT_EXTRACTION_EMPTY', domain: args.domain };
      }
    }
    if (!curr || !baseline) {
      return { ok: false, error: 'baselineSnapshot and either currentSnapshot or domain are required.' };
    }
    if (ppeBilling) {
      const charge = await ppeBilling.charge('pricing-snapshot-diff', 1);
      if (charge.eventChargeLimitReached && charge.count === 0) {
        return { ok: false, error: 'APIFY_PPE_CHARGE_LIMIT_REACHED', billing: ppeBilling.getSummary() };
      }
    }
    return { ok: true, ...diffPricingSnapshots(baseline, curr) };
  }

  if (toolName === 'get_saas_pricing_sample_feed') {
    return fetchCuratedPricingSample({ fetchImpl });
  }

  return { ok: false, error: `Unknown tool: ${toolName}` };
}

export async function handleMcpJsonRpc(request, { ppeBilling = null, fetchImpl = fetch } = {}) {
  if (!request || typeof request !== 'object') {
    return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid JSON-RPC request' } };
  }
  const id = request.id ?? null;
  const method = request.method;

  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        serverInfo: { name: 'saas-pricing-ai-credit-monitor-mcp', version: '1.0.0' },
        capabilities: { tools: {} },
      },
    };
  }

  if (method === 'notifications/initialized') {
    return null;
  }

  if (method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: { tools: MCP_TOOLS },
    };
  }

  if (method === 'tools/call') {
    const toolName = request.params?.name;
    const args = request.params?.arguments || {};
    if (!MCP_TOOLS.some((t) => t.name === toolName)) {
      return { jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown MCP tool: ${toolName}` } };
    }
    let output;
    try {
      output = await executeMonitorTool(toolName, args, { ppeBilling, fetchImpl });
    } catch (err) {
      output = { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
    return {
      jsonrpc: '2.0',
      id,
      result: {
        content: [{ type: 'text', text: JSON.stringify(output, null, 2) }],
        isError: output?.ok === false,
      },
    };
  }

  return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
}

export function startMcpStdioServer({ ppeBilling = null, fetchImpl = fetch } = {}) {
  const rl = readline.createInterface({ input: process.stdin, terminal: false });
  rl.on('line', async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const req = JSON.parse(trimmed);
      const res = await handleMcpJsonRpc(req, { ppeBilling, fetchImpl });
      if (res) process.stdout.write(JSON.stringify(res) + '\n');
    } catch (err) {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: err.message } }) + '\n');
    }
  });
  return rl;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try {
        const txt = Buffer.concat(chunks).toString('utf8').trim();
        resolve(txt ? JSON.parse(txt) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, payload) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'content-type, authorization, x-rapidapi-proxy-secret',
  });
  res.end(JSON.stringify(payload, null, 2));
}

export function createMonitorHttpServer({
  ppeBilling = null,
  fetchImpl = fetch,
  rapidApiProxySecret = process.env.RAPIDAPI_PROXY_SECRET || '',
} = {}) {
  const openApiPath = path.join(PACKAGE_ROOT, 'openapi-rapidapi.json');
  const llmsPath = path.join(PACKAGE_ROOT, 'llms.txt');

  return http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');

    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'content-type, authorization, x-rapidapi-proxy-secret',
      });
      res.end();
      return;
    }

    if (req.method === 'GET' && (reqUrl.pathname === '/' || reqUrl.pathname === '/health')) {
      sendJson(res, 200, {
        status: 'ok',
        ok: true,
        actor: 'saas-pricing-ai-credit-monitor-mcp',
        version: '1.0.0',
        timestamp: new Date().toISOString(),
        mcpReady: true,
        rapidApiReady: true,
        pricing: { apifyPpePerPageUsd: 0.005, developerRevenueSharePct: 80, rapidApiProMonthlyUsd: 29, freeSandboxDailyQuota: 3 },
        upstreamGateway: 'https://pricing-api.tryouraitools.com',
        tools: MCP_TOOLS.map((t) => t.name),
      });
      return;
    }

    if (req.method === 'GET' && reqUrl.pathname === '/openapi.json') {
      const raw = fs.existsSync(openApiPath) ? JSON.parse(fs.readFileSync(openApiPath, 'utf8')) : { openapi: '3.1.0' };
      sendJson(res, 200, raw);
      return;
    }

    if (req.method === 'GET' && reqUrl.pathname === '/llms.txt') {
      const txt = fs.existsSync(llmsPath) ? fs.readFileSync(llmsPath, 'utf8') : '# SaaS Pricing Monitor\n';
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(txt);
      return;
    }

    if (rapidApiProxySecret && reqUrl.pathname.startsWith('/v1/')) {
      const supplied = String(req.headers['x-rapidapi-proxy-secret'] || '');
      if (supplied !== rapidApiProxySecret) {
        sendJson(res, 403, { ok: false, error: 'FORBIDDEN_RAPIDAPI_PROXY_SECRET_MISMATCH' });
        return;
      }
    }

    if (req.method === 'POST' && reqUrl.pathname === '/mcp') {
      try {
        const body = await readJsonBody(req);
        const rpcRes = await handleMcpJsonRpc(body, { ppeBilling, fetchImpl });
        sendJson(res, 200, rpcRes ?? {});
      } catch (err) {
        sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: err.message } });
      }
      return;
    }

    if (req.method === 'GET' && reqUrl.pathname === '/v1/feed/sample') {
      const data = await executeMonitorTool('get_saas_pricing_sample_feed', {}, { ppeBilling, fetchImpl });
      sendJson(res, data.ok === false ? 502 : 200, data);
      return;
    }

    if (req.method === 'POST' && reqUrl.pathname === '/v1/audit/domain') {
      try {
        const body = await readJsonBody(req);
        const data = await executeMonitorTool('audit_saas_pricing_credit_trap', body, { ppeBilling, fetchImpl });
        const status = data.error === 'APIFY_PPE_CHARGE_LIMIT_REACHED' ? 402 : data.ok === false ? 422 : 200;
        sendJson(res, status, data);
      } catch (err) {
        sendJson(res, err?.isSsrfError ? 400 : 500, { ok: false, error: err.message });
      }
      return;
    }

    if (req.method === 'POST' && reqUrl.pathname === '/v1/diff/snapshots') {
      try {
        const body = await readJsonBody(req);
        const data = await executeMonitorTool('diff_saas_pricing_snapshots', body, { ppeBilling, fetchImpl });
        sendJson(res, data.ok === false ? 400 : 200, data);
      } catch (err) {
        sendJson(res, err?.isSsrfError ? 400 : 500, { ok: false, error: err.message });
      }
      return;
    }

    sendJson(res, 404, { ok: false, error: 'Not Found' });
  });
}
