import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createMonitorHttpServer,
  executeMonitorTool,
  startMcpStdioServer,
} from './mcpServer.mjs';
import { createPpeBilling, resolveApifySdk } from './ppeBilling.mjs';

function writeLocalStorage(storageDir, results, ppeSummary) {
  const datasetDir = path.join(storageDir, 'datasets', 'default');
  const kvsDir = path.join(storageDir, 'key_value_stores', 'default');
  fs.mkdirSync(datasetDir, { recursive: true });
  fs.mkdirSync(kvsDir, { recursive: true });

  results.forEach((row, idx) => {
    fs.writeFileSync(
      path.join(datasetDir, `${String(idx + 1).padStart(9, '0')}.json`),
      JSON.stringify(row, null, 2),
      'utf8',
    );
  });
  fs.writeFileSync(path.join(kvsDir, 'PPE_SUMMARY.json'), JSON.stringify(ppeSummary, null, 2), 'utf8');
}

export async function runPricingMonitorActor({
  input = undefined,
  storageDir = process.env.APIFY_LOCAL_STORAGE_DIR || path.resolve('storage'),
  fetchImpl = fetch,
  actorSdk = undefined,
} = {}) {
  const sdk = await resolveApifySdk(actorSdk);
  if (sdk && typeof sdk.init === 'function') {
    await sdk.init();
  }

  const ppe = createPpeBilling({ actorSdk: sdk });

  if (process.argv.includes('--mcp-stdio')) {
    startMcpStdioServer({ ppeBilling: ppe, fetchImpl });
    return { mcpStdioActive: true };
  }

  if (process.env.APIFY_META_ORIGIN === 'STANDBY' || process.argv.includes('--http')) {
    const port = Number(process.env.ACTOR_STANDBY_PORT || process.env.APIFY_ACTOR_STANDBY_PORT || process.env.PORT || 8080);
    const server = createMonitorHttpServer({ ppeBilling: ppe, fetchImpl });
    await new Promise((resolve) => server.listen(port, resolve));
    return { httpPort: port, server };
  }

  let payload = input;
  if (!payload && sdk && typeof sdk.getInput === 'function') {
    payload = await sdk.getInput();
  }
  if (!payload) {
    const cliArg = process.argv[2];
    if (cliArg && cliArg.trim().startsWith('{')) {
      payload = JSON.parse(cliArg);
    } else {
      const inputPath = path.join(storageDir, 'key_value_stores', 'default', 'INPUT.json');
      payload = fs.existsSync(inputPath)
        ? JSON.parse(fs.readFileSync(inputPath, 'utf8'))
        : { mode: 'audit', urls: ['https://linear.app/pricing', 'https://vercel.com/pricing'], maxPages: 10 };
    }
  }

  const mode = payload.mode || 'audit';
  const results = [];

  if (mode === 'sample') {
    results.push(await executeMonitorTool('get_saas_pricing_sample_feed', {}, { ppeBilling: ppe, fetchImpl }));
  } else {
    const maxPages = Math.max(1, Math.min(500, Number(payload.maxPages) || 25));
    const rawTargets = Array.isArray(payload.urls)
      ? payload.urls
      : Array.isArray(payload.domains)
        ? payload.domains
        : [];
    const targets = rawTargets.slice(0, maxPages);
    const prevMap = payload.previousSnapshots && typeof payload.previousSnapshots === 'object' ? payload.previousSnapshots : {};

    for (const target of targets) {
      if (ppe.isLimitReached()) break;
      try {
        const auditRes = await executeMonitorTool(
          'audit_saas_pricing_credit_trap',
          {
            domain: target,
            includeTermsScan: payload.includeTermsScan !== false,
            includeAiCreditTrapScore: payload.includeAiCreditTrapScore !== false,
            includeLlmsTxtCheck: payload.includeLlmsTxtCheck !== false,
            useUpstreamGateway: Boolean(payload.useUpstreamGateway),
          },
          { ppeBilling: ppe, fetchImpl },
        );
        if (auditRes?.error === 'APIFY_PPE_CHARGE_LIMIT_REACHED') break;

        if ((mode === 'diff' || prevMap[auditRes.domain] || prevMap[target]) && auditRes.hasValidExtract) {
          const prev = prevMap[auditRes.domain] || prevMap[target] || null;
          if (prev) {
            const diffRes = await executeMonitorTool(
              'diff_saas_pricing_snapshots',
              { baselineSnapshot: prev, currentSnapshot: auditRes },
              { ppeBilling: ppe, fetchImpl },
            );
            if (diffRes?.error === 'APIFY_PPE_CHARGE_LIMIT_REACHED') {
              results.push(auditRes);
              break;
            }
            auditRes.weeklyDiff = diffRes;
          }
        }
        results.push(auditRes);
      } catch (err) {
        results.push({ ok: false, hasValidExtract: false, target, error: err instanceof Error ? err.message : String(err) });
      }
    }
  }

  const ppeSummary = ppe.getSummary();
  writeLocalStorage(storageDir, results, ppeSummary);

  if (sdk && typeof sdk.pushData === 'function') {
    if (results.length > 0) await sdk.pushData(results);
    if (typeof sdk.setValue === 'function') await sdk.setValue('PPE_SUMMARY', ppeSummary);
    if (typeof sdk.exit === 'function') await sdk.exit();
  }

  return { results, ppeSummary };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  runPricingMonitorActor()
    .then((out) => {
      if (out?.results) console.log(JSON.stringify(out, null, 2));
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
