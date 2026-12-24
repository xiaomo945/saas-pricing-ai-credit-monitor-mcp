/**
 * 2027 Q1 B2B SaaS Price Hike & Hidden AI Credit Trap Monitor Engine.
 * Zero-PII, SSRF-hardened (manual redirects + per-hop CIDR guard + bounded reads).
 * Combines pricing-api.tryouraitools.com GEO/auto-renewal signals with Study #11 AI Credit Trap scoring.
 */

export const DEFAULT_UPSTREAM_GATEWAY = 'https://pricing-api.tryouraitools.com';
const MAX_REDIRECT_HOPS = 4;
const USER_AGENT = 'TryOurAITools-SaaS-Pricing-Monitor/1.0 (+https://pricing-api.tryouraitools.com/)';

export class SsrfValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SsrfValidationError';
    this.isSsrfError = true;
  }
}

function isPrivateOrReservedIpv4(host) {
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const parts = m.slice(1).map(Number);
  if (parts.some((n) => n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 192 && (b === 0 || b === 2)) return true;
  if (a === 198 && (b === 18 || b === 19 || b === 51)) return true;
  return false;
}

export function isDisallowedHost(rawHost) {
  const host = String(rawHost || '').toLowerCase().replace(/\.$/, '');
  if (!host || !host.includes('.')) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localdomain') ||
    host === 'metadata.google.internal' ||
    host.startsWith('[') ||
    host.includes(':') ||
    /^\d+$/.test(host) ||
    /^0x[0-9a-f]+$/i.test(host) ||
    /^0[0-7]+$/.test(host)
  ) {
    return true;
  }
  return isPrivateOrReservedIpv4(host);
}

export function validatePublicUrl(rawUrl) {
  let clean = String(rawUrl || '').trim();
  if (!clean) throw new SsrfValidationError('Domain or URL input cannot be empty.');
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(clean)) clean = `https://${clean}`;
  let parsed;
  try {
    parsed = new URL(clean);
  } catch {
    throw new SsrfValidationError('Invalid domain or URL format.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new SsrfValidationError(`Unsupported protocol "${parsed.protocol}". Only http and https are allowed.`);
  }
  if (parsed.username || parsed.password) {
    throw new SsrfValidationError('Embedded URL credentials are not allowed.');
  }
  if (parsed.port && parsed.port !== '80' && parsed.port !== '443') {
    throw new SsrfValidationError(`Non-standard port "${parsed.port}" is not allowed.`);
  }
  if (isDisallowedHost(parsed.hostname)) {
    throw new SsrfValidationError(`Host "${parsed.hostname}" is private, loopback, or non-public.`);
  }
  return parsed;
}

async function readTextBounded(response, maxBytes = 131072) {
  if (!response?.body || typeof response.body.getReader !== 'function') {
    const raw = typeof response?.text === 'function' ? await response.text() : '';
    const bytes = new TextEncoder().encode(raw);
    if (bytes.byteLength <= maxBytes) return { text: raw, byteSize: bytes.byteLength, truncated: false };
    return {
      text: new TextDecoder().decode(bytes.subarray(0, maxBytes)),
      byteSize: maxBytes,
      truncated: true,
    };
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  let truncated = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      const remaining = maxBytes - total;
      if (remaining <= 0) {
        truncated = true;
        break;
      }
      if (value.byteLength > remaining) {
        chunks.push(value.subarray(0, remaining));
        total += remaining;
        truncated = true;
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    if (truncated) {
      try {
        await reader.cancel();
      } catch {
        // ignore cancel error
      }
    }
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { text: new TextDecoder().decode(merged), byteSize: total, truncated };
}

export async function safeFetchPublic(urlInput, { fetchImpl = fetch, timeoutMs = 5500, maxBytes = 131072 } = {}) {
  let current = validatePublicUrl(urlInput);
  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(current.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'user-agent': USER_AGENT,
          accept: 'text/html,application/json,text/plain;q=0.9,*/*;q=0.8',
          'accept-language': 'en-US,en;q=0.9',
        },
      });
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers?.get('location');
        if (!location || hop === MAX_REDIRECT_HOPS) {
          return { finalUrl: current.toString(), status: response.status, headers: response.headers, text: '', byteSize: 0 };
        }
        current = validatePublicUrl(new URL(location, current).toString());
        continue;
      }
      const { text, byteSize, truncated } = await readTextBounded(response, maxBytes);
      return { finalUrl: current.toString(), status: response.status, headers: response.headers, text, byteSize, truncated };
    } finally {
      clearTimeout(timer);
    }
  }
  return { finalUrl: current.toString(), status: 0, headers: null, text: '', byteSize: 0 };
}

async function sha256Short(text) {
  const bytes = new TextEncoder().encode(String(text || ''));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
}

export function parseRobotsAiPolicy(robotsTxt = '') {
  const bots = ['GPTBot', 'OAI-SearchBot', 'ClaudeBot', 'PerplexityBot', 'Google-Extended'];
  const lines = String(robotsTxt || '').split(/\r?\n/);
  const blocks = [];
  let currentAgents = [];
  let currentRules = [];

  for (const rawLine of lines) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) {
      if (currentAgents.length > 0) {
        blocks.push({ agents: currentAgents, rules: currentRules });
        currentAgents = [];
        currentRules = [];
      }
      continue;
    }
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const val = line.slice(idx + 1).trim();
    if (key === 'user-agent') {
      if (currentRules.length > 0) {
        blocks.push({ agents: currentAgents, rules: currentRules });
        currentAgents = [];
        currentRules = [];
      }
      currentAgents.push(val.toLowerCase());
    } else if (key === 'allow' || key === 'disallow') {
      currentRules.push({ key, val });
    }
  }
  if (currentAgents.length > 0) blocks.push({ agents: currentAgents, rules: currentRules });

  const policy = {};
  for (const bot of bots) {
    const lower = bot.toLowerCase();
    const specific = blocks.filter((b) => b.agents.includes(lower));
    const wildcard = blocks.filter((b) => b.agents.includes('*'));
    const applicable = specific.length > 0 ? specific : wildcard;
    let allowed = true;
    for (const blk of applicable) {
      for (const r of blk.rules) {
        if (r.key === 'disallow' && r.val === '/') allowed = false;
        if (r.key === 'allow' && r.val === '/') allowed = true;
      }
    }
    policy[bot] = allowed ? 'allow' : 'disallow';
  }
  return policy;
}

export function parseLlmsTxtSignal(status, contentType = '', text = '') {
  const ct = String(contentType || '').toLowerCase();
  const trimmed = String(text || '').trim();
  const looksLikeHtml = ct.includes('text/html') || /^<!doctype\s+html/i.test(trimmed) || /^<html\b/i.test(trimmed);
  const soft404 = status === 200 && (looksLikeHtml || trimmed.length < 20);
  const present = status === 200 && !soft404;
  return {
    httpStatus: status || 0,
    present,
    soft404,
    statusLabel: present ? 'valid_200' : soft404 ? 'soft_404_html' : status === 404 ? 'missing_404' : 'unavailable',
    byteLength: trimmed.length,
  };
}

export function parseJsonLdSignals(html = '') {
  const types = new Set();
  let hasGraph = false;
  const rx = /<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]{0,32000}?)<\/script>/gi;
  let match;
  let blockCount = 0;
  while ((match = rx.exec(html)) !== null && blockCount < 15) {
    blockCount += 1;
    try {
      const parsed = JSON.parse(match[1].trim());
      const visit = (node) => {
        if (!node || typeof node !== 'object') return;
        if (Array.isArray(node)) return node.forEach(visit);
        if (Array.isArray(node['@graph'])) {
          hasGraph = true;
          node['@graph'].forEach(visit);
        }
        if (typeof node['@type'] === 'string') types.add(node['@type']);
        if (Array.isArray(node['@type'])) {
          node['@type'].forEach((t) => typeof t === 'string' && types.add(t));
        }
      };
      visit(parsed);
    } catch {
      // ignore invalid JSON-LD
    }
  }
  return { blockCount, hasGraph, types: Array.from(types).sort() };
}

export function analyzePricingAndCreditTraps(html = '') {
  const plain = String(html || '')
    .replace(/<script\b[\s\S]{0,65536}?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]{0,65536}?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ');

  const priceMatches = [];
  const priceRx = /(?:\$|USD\s*|EUR\s*|€)\s*(\d{1,5}(?:,\d{3})*(?:\.\d{1,2})?)\s*(?:\/\s*(?:mo|month|yr|year|user|seat)|per\s+(?:month|year|user|seat))/gi;
  const loosePriceRx = /\$\s*[0-9]{1,4}(?:\.[0-9]{2})?|\€\s*[0-9]{1,4}/;
  let m;
  const seen = new Set();
  while ((m = priceRx.exec(plain)) !== null && priceMatches.length < 12) {
    const raw = m[0].trim();
    const amount = Number(m[1].replace(/,/g, ''));
    const period = /yr|year/i.test(raw) ? 'annual' : 'monthly';
    const key = `${amount}:${period}`;
    if (!seen.has(key) && Number.isFinite(amount)) {
      seen.add(key);
      priceMatches.push({ raw, amount, period });
    }
  }

  const amounts = priceMatches.map((p) => p.amount).sort((a, b) => a - b);
  const hasNumericPrice = priceMatches.length > 0 || loosePriceRx.test(plain);
  const hasContactSalesGate = /\b(?:contact\s+sales|talk\s+to\s+sales|book\s+a\s+demo|request\s+pricing|custom\s+pricing|get\s+a\s+quote|enterprise\s+plan)\b/i.test(plain);
  const hiddenTopTierOnly = hasNumericPrice && hasContactSalesGate;
  const fullyGatedPricing = !hasNumericPrice && hasContactSalesGate;

  const creditMatch = plain.match(/\b([0-9,]+\s+(?:ai\s+)?credits?|ai\s+credits?|fast\s+requests?|premium\s+requests?|compute\s+units?|agent\s+runs?|tasks?\s*\/\s*mo|operations?|resolutions?)\b/i);
  const usesAiCreditsOrTokens = Boolean(creditMatch);
  const creditTermSample = creditMatch ? creditMatch[0].slice(0, 48) : '';

  const hasPaidAiAddOn =
    /\b(?:ai\s+add-on|add-on|per\s+resolution|per\s+active\s+user|copilot|ai\s+assistant|\+\s*\$[0-9]+)\b/i.test(plain) &&
    /\b(?:ai|credit|assistant|copilot|agent|resolution)\b/i.test(plain);
  const hasOverageOrTopUp = /\b(?:overage|pay-as-you-go|additional\s+credits|extra\s+credits|top[- ]?up|usage-based|exceed(?:s|ed)?|rate\s+limit)\b/i.test(plain);
  const hasRolloverOrExpiryFaq = /\b(?:roll\s*over|rollover|unused\s+credits|reset(?:s)?\s+(?:every|each)?\s*month|expire(?:s)?\s+at\s+the\s+end)\b/i.test(plain);
  const hasExplicitUnitRate =
    /\$\s*0\.[0-9]{1,4}\s*(?:per|\/)|\$[0-9]+\s*(?:per|\/)\s*(?:1,?000|100|credit|task|resolution|run|minute)/i.test(plain);
  const lacksClearUnitCost = usesAiCreditsOrTokens && !hasExplicitUnitRate;

  const jsonLd = parseJsonLdSignals(html);
  const hasPricingJsonLd = /<script[^>]*application\/ld\+json[^>]*>[\s\S]*?(?:SoftwareApplication|Offer|PriceSpecification|"@graph")/i.test(html);

  let aiPricingTrapScore = 0;
  const trapFlags = [];
  if (usesAiCreditsOrTokens) {
    aiPricingTrapScore += 25;
    trapFlags.push('AI_CREDIT_METERING');
  }
  if (fullyGatedPricing) {
    aiPricingTrapScore += 25;
    trapFlags.push('FULLY_GATED_PRICING');
  } else if (hiddenTopTierOnly) {
    aiPricingTrapScore += 15;
    trapFlags.push('ENTERPRISE_TIER_GATED');
  }
  if (lacksClearUnitCost) {
    aiPricingTrapScore += 20;
    trapFlags.push('MISSING_UNIT_CREDIT_RATE');
  }
  if (hasPaidAiAddOn) {
    aiPricingTrapScore += 15;
    trapFlags.push('SEPARATE_AI_ADDON_TAX');
  }
  if (hasOverageOrTopUp && !hasExplicitUnitRate) {
    aiPricingTrapScore += 10;
    trapFlags.push('OPAQUE_OVERAGE_TERMS');
  }
  if (!hasPricingJsonLd) {
    aiPricingTrapScore += 5;
    trapFlags.push('NO_PRICING_JSON_LD');
  }
  if (hasRolloverOrExpiryFaq) {
    trapFlags.push('MONTHLY_CREDIT_RESET_POLICY');
  }

  return {
    plainLength: plain.trim().length,
    ssrPricesVisible: hasNumericPrice,
    extractedPrices: priceMatches,
    lowestPublicPrice: amounts.length > 0 ? amounts[0] : null,
    highestPublicPrice: amounts.length > 0 ? amounts[amounts.length - 1] : null,
    hasFreeTier: /\bfree\s+(?:plan|tier|edition|starter|sandbox)\b|\$0\s*\/?\s*(?:mo|month)/i.test(plain),
    hasAnnualDiscount: /\b(?:save\s+\d{1,2}%|billed\s+annually|annual\s+billing|2\s+months\s+free)\b/i.test(plain),
    hasContactSalesGate,
    fullyGatedPricing,
    usesAiCreditsOrTokens,
    creditTermSample,
    hasPaidAiAddOn,
    hasOverageOrTopUp,
    hasRolloverOrExpiryFaq,
    hasExplicitUnitRate,
    lacksClearUnitCost,
    hasPricingJsonLd,
    jsonLd,
    aiPricingTrapScore: Math.min(100, aiPricingTrapScore),
    trapFlags,
  };
}

export function extractAutoRenewalSignals(termsHtml = '') {
  const plain = String(termsHtml || '')
    .replace(/<script\b[\s\S]{0,65536}?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]{0,65536}?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ');

  if (!plain.trim()) {
    return {
      termsFetched: false,
      autoRenewalDetected: false,
      cancellationNoticeDays: null,
      unilateralPriceChangeClause: false,
      nonRefundableClause: false,
      buyerRiskScore: 0,
    };
  }

  const autoRenewalDetected = /\b(?:automatically\s+renew|auto-?renew(?:al|s)?|successive\s+renewal\s+terms?)\b/i.test(plain);
  const noticeMatch = plain.match(
    /(?:at\s+least|minimum\s+of|prior\s+to|written\s+notice\s+of)?\s*(\d{1,3})\s*(?:calendar\s+|business\s+)?days?(?:\s+prior|\s+advance)?\s+(?:written\s+)?(?:notice|before\s+(?:the\s+)?(?:end|renewal))/i,
  );
  const cancellationNoticeDays = noticeMatch ? Number(noticeMatch[1]) : null;
  const unilateralPriceChangeClause = /\b(?:reserve\s+the\s+right\s+to\s+(?:change|modify|increase)\s+(?:our\s+)?(?:fees|prices|pricing)|increase\s+fees?\s+(?:upon|at)\s+renewal)\b/i.test(plain);
  const nonRefundableClause = /\b(?:non-?refundable|no\s+refunds?|fees\s+paid\s+are\s+final)\b/i.test(plain);

  let buyerRiskScore = 0;
  if (autoRenewalDetected) buyerRiskScore += 25;
  if (cancellationNoticeDays && cancellationNoticeDays >= 30) buyerRiskScore += 30;
  if (cancellationNoticeDays && cancellationNoticeDays >= 60) buyerRiskScore += 15;
  if (unilateralPriceChangeClause) buyerRiskScore += 20;
  if (nonRefundableClause) buyerRiskScore += 10;

  return {
    termsFetched: true,
    autoRenewalDetected,
    cancellationNoticeDays,
    unilateralPriceChangeClause,
    nonRefundableClause,
    buyerRiskScore: Math.min(100, buyerRiskScore),
  };
}

export function diffPricingSnapshots(prev, curr) {
  if (!prev || !curr) {
    return {
      domain: curr?.domain || prev?.domain || '',
      hasChanges: false,
      changeCount: 0,
      price_delta_pct: 0,
      added_tiers: [],
      removed_tiers: [],
      new_ai_credit_caps: false,
      overage_clause_changes: false,
      severity: 'NONE',
      changes: [],
    };
  }
  const changes = [];

  const prevLow = prev.lowestPublicPrice ?? prev.pricingSummary?.lowestPublicPrice ?? null;
  const currLow = curr.lowestPublicPrice ?? curr.pricingSummary?.lowestPublicPrice ?? null;
  let priceDeltaPct = 0;
  if (typeof prevLow === 'number' && typeof currLow === 'number' && prevLow > 0 && prevLow !== currLow) {
    priceDeltaPct = Number((((currLow - prevLow) / prevLow) * 100).toFixed(1));
  }
  if (prevLow !== currLow) {
    const isHike = typeof prevLow === 'number' && typeof currLow === 'number' && currLow > prevLow;
    changes.push({
      field: 'lowestPublicPrice',
      severity: isHike ? 'CRITICAL' : 'HIGH',
      eventType: isHike ? 'PRICE_HIKE_DETECTED' : 'ENTRY_PRICE_CHANGED',
      before: prevLow,
      after: currLow,
    });
  }

  const prevSet = new Set((prev.extractedPrices || []).map((p) => p.raw));
  const currSet = new Set((curr.extractedPrices || []).map((p) => p.raw));
  const addedTiers = [...currSet].filter((x) => !prevSet.has(x));
  const removedTiers = [...prevSet].filter((x) => !currSet.has(x));

  const prevCredits = Boolean(prev.usesAiCreditsOrTokens ?? prev.ai_credit_billing_detected);
  const currCredits = Boolean(curr.usesAiCreditsOrTokens ?? curr.ai_credit_billing_detected);
  const newAiCreditCaps = !prevCredits && currCredits;
  if (prevCredits !== currCredits) {
    changes.push({
      field: 'usesAiCreditsOrTokens',
      severity: currCredits ? 'CRITICAL' : 'MEDIUM',
      eventType: currCredits ? 'AI_CREDIT_GATING_INTRODUCED' : 'AI_CREDIT_GATING_REMOVED',
      before: prevCredits,
      after: currCredits,
    });
  }

  const prevUnit = Boolean(prev.hasExplicitUnitRate ?? prev.implied_unit_price_disclosed);
  const currUnit = Boolean(curr.hasExplicitUnitRate ?? curr.implied_unit_price_disclosed);
  if (prevUnit && !currUnit && currCredits) {
    changes.push({
      field: 'hasExplicitUnitRate',
      severity: 'HIGH',
      eventType: 'UNIT_CREDIT_RATE_OBSCURED',
      before: true,
      after: false,
    });
  }

  if (Boolean(prev.hasPaidAiAddOn ?? prev.ai_addon_stacking) !== Boolean(curr.hasPaidAiAddOn ?? curr.ai_addon_stacking)) {
    changes.push({
      field: 'hasPaidAiAddOn',
      severity: curr.hasPaidAiAddOn ? 'HIGH' : 'MEDIUM',
      eventType: curr.hasPaidAiAddOn ? 'SEPARATE_AI_ADDON_ADDED' : 'SEPARATE_AI_ADDON_REMOVED',
      before: Boolean(prev.hasPaidAiAddOn ?? prev.ai_addon_stacking),
      after: Boolean(curr.hasPaidAiAddOn ?? curr.ai_addon_stacking),
    });
  }

  const overageClauseChanges = Boolean(prev.hasOverageOrTopUp) !== Boolean(curr.hasOverageOrTopUp);
  if (overageClauseChanges) {
    changes.push({
      field: 'hasOverageOrTopUp',
      severity: curr.hasOverageOrTopUp ? 'HIGH' : 'INFO',
      eventType: 'OVERAGE_CLAUSE_CHANGED',
      before: Boolean(prev.hasOverageOrTopUp),
      after: Boolean(curr.hasOverageOrTopUp),
    });
  }

  const prevTrap = prev.aiPricingTrapScore ?? prev.credit_trap_score_0_100 ?? null;
  const currTrap = curr.aiPricingTrapScore ?? curr.credit_trap_score_0_100 ?? null;
  if (typeof prevTrap === 'number' && typeof currTrap === 'number' && Math.abs(currTrap - prevTrap) >= 10) {
    changes.push({
      field: 'aiPricingTrapScore',
      severity: currTrap > prevTrap ? 'HIGH' : 'INFO',
      eventType: currTrap > prevTrap ? 'TRAP_SCORE_INCREASED' : 'TRAP_SCORE_IMPROVED',
      before: prevTrap,
      after: currTrap,
    });
  }

  const prevNotice = prev.cancellationNoticeDays ?? prev.autoRenewalSignals?.cancellationNoticeDays ?? null;
  const currNotice = curr.cancellationNoticeDays ?? curr.autoRenewalSignals?.cancellationNoticeDays ?? null;
  if (prevNotice !== currNotice) {
    changes.push({
      field: 'cancellationNoticeDays',
      severity: 'CRITICAL',
      eventType: 'RENEWAL_NOTICE_WINDOW_CHANGED',
      before: prevNotice,
      after: currNotice,
    });
  }

  const prevLlms = prev.llmsTxtPresent ?? prev.llmsTxtStatus?.present ?? null;
  const currLlms = curr.llmsTxtPresent ?? curr.llmsTxtStatus?.present ?? null;
  if (prevLlms !== null && currLlms !== null && prevLlms !== currLlms) {
    changes.push({
      field: 'llmsTxtPresent',
      severity: 'MEDIUM',
      eventType: 'LLMS_TXT_CHANGED',
      before: prevLlms,
      after: currLlms,
    });
  }

  const severities = changes.map((c) => c.severity);
  const overallSeverity = severities.includes('CRITICAL')
    ? 'CRITICAL'
    : severities.includes('HIGH')
      ? 'HIGH'
      : severities.includes('MEDIUM')
        ? 'MEDIUM'
        : changes.length > 0
          ? 'INFO'
          : 'NONE';

  return {
    domain: curr.domain || prev.domain,
    hasChanges: changes.length > 0,
    changeCount: changes.length,
    price_delta_pct: priceDeltaPct,
    added_tiers: addedTiers,
    removed_tiers: removedTiers,
    new_ai_credit_caps: newAiCreditCaps,
    overage_clause_changes: overageClauseChanges,
    severity: overallSeverity,
    changes,
  };
}

export async function auditSaasPricingPage(
  targetInput,
  {
    fetchImpl = fetch,
    timeoutMs = 5500,
    includeTermsScan = true,
    includeAiCreditTrapScore = true,
    includeLlmsTxtCheck = true,
    useUpstreamGateway = false,
    upstreamBaseUrl = DEFAULT_UPSTREAM_GATEWAY,
    upstreamApiKey = process.env.UPSTREAM_PRICING_API_KEY || '',
    now = new Date(),
  } = {},
) {
  const parsed = validatePublicUrl(targetInput);
  const origin = parsed.origin;
  const domain = parsed.hostname.replace(/^www\./, '');
  const hasExplicitPricingPath = /\/(pricing|plans|prices)\b/i.test(parsed.pathname);
  const pricingCandidates = hasExplicitPricingPath
    ? [parsed.toString()]
    : [`${origin}/pricing`, `${origin}/plans`];

  const probe = async (url, maxBytes = 131072) => {
    try {
      return await safeFetchPublic(url, { fetchImpl, timeoutMs, maxBytes });
    } catch (err) {
      if (err && (err.isSsrfError || err instanceof SsrfValidationError)) throw err;
      return null;
    }
  };

  let pricingRes = null;
  for (const pUrl of pricingCandidates) {
    const res = await probe(pUrl, 131072);
    if (res && res.status >= 200 && res.status < 300 && res.text.trim().length > 40) {
      pricingRes = res;
      break;
    }
  }

  const [robotsRes, llmsRes, termsRes] = await Promise.all([
    includeLlmsTxtCheck ? probe(`${origin}/robots.txt`, 32768) : Promise.resolve(null),
    includeLlmsTxtCheck ? probe(`${origin}/llms.txt`, 65536) : Promise.resolve(null),
    includeTermsScan ? probe(`${origin}/terms`, 131072) : Promise.resolve(null),
  ]);

  const pricingAnalysis = analyzePricingAndCreditTraps(pricingRes?.text || '');
  const robotsPolicy = parseRobotsAiPolicy(robotsRes?.status >= 200 && robotsRes?.status < 300 ? robotsRes.text : '');
  const llmsTxtStatus = parseLlmsTxtSignal(
    llmsRes?.status || 0,
    llmsRes?.headers?.get('content-type') || '',
    llmsRes?.text || '',
  );
  const autoRenewalSignals = extractAutoRenewalSignals(termsRes?.status >= 200 && termsRes?.status < 300 ? termsRes.text : '');

  const hasValidExtract = Boolean(
    pricingRes &&
      pricingRes.status >= 200 &&
      pricingRes.status < 300 &&
      pricingAnalysis.plainLength >= 40 &&
      (pricingAnalysis.ssrPricesVisible || pricingAnalysis.hasContactSalesGate || pricingAnalysis.usesAiCreditsOrTokens),
  );

  let upstreamEnrichment = null;
  if (useUpstreamGateway && hasValidExtract) {
    try {
      const headers = { 'content-type': 'application/json', accept: 'application/json' };
      if (upstreamApiKey) headers.authorization = `Bearer ${upstreamApiKey}`;
      const r = await fetchImpl(`${upstreamBaseUrl.replace(/\/$/, '')}/v1/audit/domain`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ domain, includeTermsScan }),
      });
      if (r.ok) upstreamEnrichment = await r.json();
    } catch {
      upstreamEnrichment = null;
    }
  }

  const pricingFingerprint = await sha256Short(
    JSON.stringify({
      lowest: pricingAnalysis.lowestPublicPrice,
      highest: pricingAnalysis.highestPublicPrice,
      credits: pricingAnalysis.usesAiCreditsOrTokens,
      flags: pricingAnalysis.trapFlags,
      noticeDays: autoRenewalSignals.cancellationNoticeDays,
    }),
  );

  const trapScore = includeAiCreditTrapScore ? pricingAnalysis.aiPricingTrapScore : null;

  return {
    ok: hasValidExtract,
    hasValidExtract,
    domain,
    pricingUrl: pricingRes?.finalUrl || pricingCandidates[0],
    httpStatus: pricingRes?.status || 0,
    auditedAt: now.toISOString(),
    // Normalized OpenAPI 3.1 contract fields (per GEO spec)
    pricing_public: pricingAnalysis.ssrPricesVisible,
    ai_credit_billing_detected: pricingAnalysis.usesAiCreditsOrTokens,
    implied_unit_price_disclosed: pricingAnalysis.hasExplicitUnitRate,
    ai_addon_stacking: pricingAnalysis.hasPaidAiAddOn,
    monthly_credit_expiry: pricingAnalysis.hasRolloverOrExpiryFaq,
    credit_trap_score_0_100: trapScore,
    auto_renewal_detected: autoRenewalSignals.autoRenewalDetected,
    llms_txt_status: llmsTxtStatus.statusLabel,
    // Detailed structured telemetry
    aiPricingTrapScore: trapScore,
    trapFlags: pricingAnalysis.trapFlags,
    lowestPublicPrice: pricingAnalysis.lowestPublicPrice,
    highestPublicPrice: pricingAnalysis.highestPublicPrice,
    extractedPrices: pricingAnalysis.extractedPrices,
    usesAiCreditsOrTokens: pricingAnalysis.usesAiCreditsOrTokens,
    creditTermSample: pricingAnalysis.creditTermSample,
    hasExplicitUnitRate: pricingAnalysis.hasExplicitUnitRate,
    lacksClearUnitCost: pricingAnalysis.lacksClearUnitCost,
    hasPaidAiAddOn: pricingAnalysis.hasPaidAiAddOn,
    hasOverageOrTopUp: pricingAnalysis.hasOverageOrTopUp,
    hasRolloverOrExpiryFaq: pricingAnalysis.hasRolloverOrExpiryFaq,
    hasContactSalesGate: pricingAnalysis.hasContactSalesGate,
    fullyGatedPricing: pricingAnalysis.fullyGatedPricing,
    hasFreeTier: pricingAnalysis.hasFreeTier,
    hasAnnualDiscount: pricingAnalysis.hasAnnualDiscount,
    hasPricingJsonLd: pricingAnalysis.hasPricingJsonLd,
    cancellationNoticeDays: autoRenewalSignals.cancellationNoticeDays,
    buyerRiskScore: autoRenewalSignals.buyerRiskScore,
    autoRenewalSignals,
    llmsTxtPresent: llmsTxtStatus.present,
    llmsTxtStatus,
    robotsPolicy,
    pricingFingerprint,
    sourceGateway: upstreamEnrichment ? DEFAULT_UPSTREAM_GATEWAY : 'direct-ssrf-hardened-monitor',
    ...(upstreamEnrichment ? { upstreamSummary: { grade: upstreamEnrichment.grade, aiReadinessScore: upstreamEnrichment.aiReadinessScore } } : {}),
  };
}

export async function fetchCuratedPricingSample({
  fetchImpl = fetch,
  upstreamBaseUrl = DEFAULT_UPSTREAM_GATEWAY,
} = {}) {
  const r = await fetchImpl(`${upstreamBaseUrl.replace(/\/$/, '')}/v1/feed/sample`, {
    method: 'GET',
    headers: { accept: 'application/json', 'user-agent': USER_AGENT },
  });
  if (!r.ok) {
    return { ok: false, status: r.status, error: 'Upstream pricing sample feed unavailable' };
  }
  const data = await r.json();
  return { ok: true, upstream: upstreamBaseUrl, ...data };
}
