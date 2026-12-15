/**
 * CoinGecko Analyst/Pro API + Demo API + Public Fallback Client for SolYield Lab.
 * Market & on-chain DEX data provided by CoinGecko (https://www.coingecko.com).
 * Zero secrets hardcoded or logged.
 */

import { assertDualCurrencyOhlcvRatio } from "./math.mjs";
import { isValidSolanaAddress } from "./solana.mjs";

const CG_PRO_BASE = "https://pro-api.coingecko.com/api/v3";
const CG_DEMO_BASE = "https://api.coingecko.com/api/v3";
const GT_PUBLIC_BASE = "https://api.geckoterminal.com/api/v2";

const cache = new Map();
const providerCooldownUntilMs = new Map();
export const DEFAULT_COOLDOWN_MS = 2000;
const MAX_RETRY_WAIT_MS = 4000;
const RETRYABLE_STATUS = new Set([429, 502, 503, 504]);
const CANONICAL_OHLCV_FORMAT = "[[ts,open,high,low,close,volumeUsd],...]";
const LEGACY_DUAL_OHLCV_FORMAT = "[[ts,openRatio,highRatio,lowRatio,closeRatio,volumeUsd,baseCloseUsd,quoteCloseUsd],...]";
const DUAL_OHLCV_FORMAT = "[[ts,openRatio,highRatio,lowRatio,closeRatio,volumeUsd,baseOpenUsd,quoteOpenUsd,baseCloseUsd,quoteCloseUsd],...]";

const HTTP_DATE_MONTHS = new Map([
  ["Jan", 0], ["Feb", 1], ["Mar", 2], ["Apr", 3], ["May", 4], ["Jun", 5],
  ["Jul", 6], ["Aug", 7], ["Sep", 8], ["Oct", 9], ["Nov", 10], ["Dec", 11],
]);
const HTTP_DATE_DAYS = new Map([
  ["Sun", 0], ["Sunday", 0], ["Mon", 1], ["Monday", 1], ["Tue", 2], ["Tuesday", 2],
  ["Wed", 3], ["Wednesday", 3], ["Thu", 4], ["Thursday", 4], ["Fri", 5], ["Friday", 5],
  ["Sat", 6], ["Saturday", 6],
]);

function parseStrictUtcTimestamp(weekday, year, monthName, day, hour, minute, second) {
  const month = HTTP_DATE_MONTHS.get(monthName);
  const expectedDay = HTTP_DATE_DAYS.get(weekday);
  if (month === undefined || expectedDay === undefined || hour > 23 || minute > 59 || second > 60) return null;
  if (second === 60 && (hour !== 23 || minute !== 59)) return null;
  const leapMs = second === 60 ? 1000 : 0;
  const sec = second === 60 ? 59 : second;
  const ms = Date.UTC(year, month, day, hour, minute, sec);
  const check = new Date(ms);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month || check.getUTCDate() !== day ||
      check.getUTCDay() !== expectedDay) {
    return null;
  }
  return ms + leapMs;
}

export function retryAfterDelayMs(headerValue, nowMs) {
  const value = headerValue?.trim();
  if (!value) return null;
  if (/^\d+$/.test(value)) return Math.min(Number(value) * 1000, Number.MAX_SAFE_INTEGER);
  const asctime = /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun) ([A-Z][a-z]{2}) ( \d|\d{2}) (\d{2}):(\d{2}):(\d{2}) (\d{4})$/;
  const imf = /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), (\d{2}) ([A-Z][a-z]{2}) (\d{4}) (\d{2}):(\d{2}):(\d{2}) GMT$/;
  const rfc850 = /^(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), (\d{2})-([A-Z][a-z]{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2}) GMT$/;
  let date = null;
  let m;
  if ((m = imf.exec(value))) {
    date = parseStrictUtcTimestamp(m[1], Number(m[4]), m[3], Number(m[2]), Number(m[5]), Number(m[6]), Number(m[7]));
  } else if ((m = asctime.exec(value))) {
    date = parseStrictUtcTimestamp(m[1], Number(m[7]), m[2], Number(m[3].trim()), Number(m[4]), Number(m[5]), Number(m[6]));
  } else if ((m = rfc850.exec(value))) {
    const month = HTTP_DATE_MONTHS.get(m[3]);
    if (month === undefined) return null;
    const day = Number(m[2]);
    const hour = Number(m[5]);
    const minute = Number(m[6]);
    const second = Number(m[7]);
    const limit = new Date(nowMs);
    limit.setUTCFullYear(limit.getUTCFullYear() + 50);
    const lastYear = limit.getUTCFullYear();
    let year = lastYear - ((lastYear - Number(m[4]) + 100) % 100);
    const approxMs = Date.UTC(year, month, day, hour, minute, Math.min(second, 59)) + (second === 60 ? 1000 : 0);
    if (approxMs > limit.getTime()) year -= 100;
    date = parseStrictUtcTimestamp(m[1], year, m[3], day, hour, minute, second);
  }
  return Number.isFinite(date) ? Math.max(0, date - nowMs) : null;
}

export function parseRetryAfterMs(headerValue, nowMs = Date.now()) {
  const delay = retryAfterDelayMs(headerValue, nowMs);
  return delay === null ? null : Math.min(MAX_RETRY_WAIT_MS, delay);
}

function apiError(message, status, code) {
  return Object.assign(new Error(message), { status, code });
}

function providerError(provider, status) {
  return apiError(`HTTP ${status} from ${provider}`, status,
    status === 429 ? "COINGECKO_RATE_LIMITED" : "COINGECKO_UNAVAILABLE");
}

export const PRESET_PAIRS = [
  { id: "sol-usdc", label: "SOL / USDC", query: "SOL USDC", baseSymbol: "SOL", quoteSymbol: "USDC", baseMint: "So11111111111111111111111111111111111111112", quoteMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" },
  { id: "jup-sol", label: "JUP / SOL", query: "JUP SOL", baseSymbol: "JUP", quoteSymbol: "SOL", baseMint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", quoteMint: "So11111111111111111111111111111111111111112" },
  { id: "jup-usdc", label: "JUP / USDC", query: "JUP USDC", baseSymbol: "JUP", quoteSymbol: "USDC", baseMint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", quoteMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" },
  { id: "ray-usdc", label: "RAY / USDC", query: "RAY USDC", baseSymbol: "RAY", quoteSymbol: "USDC", baseMint: "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R", quoteMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" },
  { id: "jto-sol", label: "JTO / SOL", query: "JTO SOL", baseSymbol: "JTO", quoteSymbol: "SOL", baseMint: "jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL", quoteMint: "So11111111111111111111111111111111111111112" },
  { id: "bonk-sol", label: "BONK / SOL", query: "BONK SOL", baseSymbol: "BONK", quoteSymbol: "SOL", baseMint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", quoteMint: "So11111111111111111111111111111111111111112" },
  { id: "wif-usdc", label: "WIF / USDC", query: "WIF USDC", baseSymbol: "WIF", quoteSymbol: "USDC", baseMint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm", quoteMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" },
];

export const BENCHMARK_COINS = [
  { id: "solana", symbol: "SOL" },
  { id: "usd-coin", symbol: "USDC" },
  { id: "jupiter-exchange-solana", symbol: "JUP" },
  { id: "raydium", symbol: "RAY" },
  { id: "jito-governance-token", symbol: "JTO" },
  { id: "bonk", symbol: "BONK" },
  { id: "dogwifcoin", symbol: "WIF" },
  { id: "pyth-network", symbol: "PYTH" },
];

function pairSymbols(query) {
  return String(query).toUpperCase().split(/[\s/,-]+/).filter(Boolean).sort().join(" ");
}

export function findPresetPair(query) {
  const symbols = pairSymbols(query);
  return PRESET_PAIRS.find((preset) => pairSymbols(preset.query) === symbols);
}

function getCached(key) {
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    cache.delete(key);
    return null;
  }
  return hit.value;
}

function setCached(key, value, ttlMs) {
  cache.set(key, { value, expiresAt: Date.now() + ttlMs });
  if (cache.size > 200) {
    const firstKey = cache.keys().next().value;
    if (firstKey) cache.delete(firstKey);
  }
}

export function getApiTier(env = {}) {
  if (env.COINGECKO_API_KEY) return "coingecko-pro";
  if (env.COINGECKO_DEMO_API_KEY) return "coingecko-demo";
  return "coingecko-public";
}

async function fetchJson(url, headers = {}, timeoutMs = 10000) {
  const provider = new URL(url).hostname;
  const cooldown = providerCooldownUntilMs.get(provider);
  if (cooldown?.until > Date.now()) throw providerError(provider, cooldown.status);
  providerCooldownUntilMs.delete(provider);

  for (let retry = 0; ; retry++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let delayMs;
    let nowMs;
    try {
      const res = await fetch(url, {
        redirect: "manual",
        headers: {
          Accept: "application/json",
          "User-Agent": "SolYieldLab/1.0 (+https://github.com/duybao01/solyield-lab)",
          ...headers,
        },
        signal: ctrl.signal,
      });
      if (res.ok) {
        const json = await res.json();
        if (!json || typeof json !== "object") throw providerError(provider, 503);
        return json;
      }

      nowMs = Date.now();
      const retryAfter = res.headers.get("Retry-After");
      const advertisedMs = retryAfterDelayMs(retryAfter, nowMs);
      const hostLimited = res.status === 429 || res.status === 503;
      const cooldownMs = advertisedMs ?? (hostLimited ? DEFAULT_COOLDOWN_MS : 0);
      if (hostLimited && cooldownMs > 0) {
        const until = nowMs + cooldownMs;
        if (until > (providerCooldownUntilMs.get(provider)?.until ?? 0)) {
          providerCooldownUntilMs.set(provider, { until, status: res.status });
        }
      }
      await res.body?.cancel();
      if (!RETRYABLE_STATUS.has(res.status) || retry >= 2 || cooldownMs > MAX_RETRY_WAIT_MS) {
        throw providerError(provider, res.status);
      }
      delayMs = advertisedMs ?? Math.max(cooldownMs, 500 * 2 ** retry);
    } catch (err) {
      if (err.code === "COINGECKO_RATE_LIMITED" || err.code === "COINGECKO_UNAVAILABLE") throw err;
      throw providerError(provider, 503);
    } finally {
      clearTimeout(timer);
    }
    const retryDeadline = nowMs + delayMs;
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, retryDeadline - Date.now())));
    const activeCooldown = providerCooldownUntilMs.get(provider);
    // The requested delay already covers this response; honor any newer cooldown that extends it.
    if (activeCooldown?.until > Math.max(retryDeadline, Date.now())) throw providerError(provider, activeCooldown.status);
  }
}

async function fetchOnchain(pathWithQuery, env = {}, ttlMs = 60000) {
  const tier = getApiTier(env);
  const cacheKey = `onchain:${tier}:${pathWithQuery}`;
  const cached = getCached(cacheKey);
  if (cached) return cached;

  const attempts = [];
  if (env.COINGECKO_API_KEY) {
    attempts.push({
      url: `${CG_PRO_BASE}/onchain${pathWithQuery}`,
      headers: { "x-cg-pro-api-key": env.COINGECKO_API_KEY },
      source: "coingecko-pro-onchain",
    });
  }
  if (env.COINGECKO_DEMO_API_KEY) {
    attempts.push({
      url: `${CG_DEMO_BASE}/onchain${pathWithQuery}`,
      headers: { "x-cg-demo-api-key": env.COINGECKO_DEMO_API_KEY },
      source: "coingecko-demo-onchain",
    });
  }
  attempts.push({
    url: `${GT_PUBLIC_BASE}${pathWithQuery}`,
    headers: {},
    source: "geckoterminal-public",
  });

  let lastErr;
  let rateLimitErr;
  for (const att of attempts) {
    try {
      const data = await fetchJson(att.url, att.headers);
      const out = { source: att.source, data, fetchedAt: new Date().toISOString() };
      setCached(cacheKey, out, ttlMs);
      return out;
    } catch (err) {
      lastErr = err;
      if (err.status === 429) rateLimitErr = err;
    }
  }
  throw rateLimitErr ?? lastErr;
}

function indexIncluded(included = []) {
  const map = new Map();
  for (const item of included || []) {
    if (item?.type && item?.id) {
      map.set(`${item.type}:${item.id}`, item.attributes || {});
    }
  }
  return map;
}

function stripNetworkPrefix(id) {
  const s = String(id || "");
  return s.startsWith("solana_") ? s.slice("solana_".length) : s;
}

export function normalizePool(rawPool, includedMap = new Map()) {
  const a = rawPool?.attributes || {};
  const rel = rawPool?.relationships || {};
  const dexId = rel?.dex?.data?.id || "unknown";
  const baseId = rel?.base_token?.data?.id || "";
  const quoteId = rel?.quote_token?.data?.id || "";

  const dexAttr = includedMap.get(`dex:${dexId}`) || {};
  const baseAttr = includedMap.get(`token:${baseId}`) || {};
  const quoteAttr = includedMap.get(`token:${quoteId}`) || {};

  const reserveUsd = Number(a.reserve_in_usd) || 0;
  const rawVol24 = a.volume_usd?.h24;
  const vol24 = typeof rawVol24 === "number" || (typeof rawVol24 === "string" && rawVol24.trim() !== "")
    ? Number(rawVol24) : NaN;
  const vol6 = Number(a.volume_usd?.h6) || 0;
  const vol1 = Number(a.volume_usd?.h1) || 0;
  const tx24 = a.transactions?.h24 || {};
  const buyers24h = Number(tx24.buyers) || 0;
  const sellers24h = Number(tx24.sellers) || 0;
  const uniqueTraders24h = tx24.unique_traders == null ? null : Number(tx24.unique_traders);

  return {
    address: a.address || stripNetworkPrefix(rawPool?.id),
    name: a.name || `${baseAttr.symbol || "BASE"} / ${quoteAttr.symbol || "QUOTE"}`,
    dexId,
    dexName: dexAttr.name || dexId,
    baseMint: baseAttr.address || stripNetworkPrefix(baseId),
    quoteMint: quoteAttr.address || stripNetworkPrefix(quoteId),
    baseSymbol: baseAttr.symbol || (a.name ? a.name.split("/")[0]?.trim() : "BASE"),
    quoteSymbol: quoteAttr.symbol || (a.name ? a.name.split("/")[1]?.trim() : "QUOTE"),
    basePriceUsd: Number(a.base_token_price_usd) || 0,
    quotePriceUsd: Number(a.quote_token_price_usd) || 0,
    basePriceInQuote: Number(a.base_token_price_quote_token) || 0,
    basePriceQuote: Number(a.base_token_price_quote_token) || 0,
    quotePriceBase: Number(a.quote_token_price_base_token) || 0,
    reserveUsd,
    volume24hUsd: Number.isFinite(vol24) ? vol24 : null,
    volume6hUsd: vol6,
    volume1hUsd: vol1,
    turnoverRatio24h: reserveUsd > 0 ? Number((vol24 / reserveUsd).toFixed(3)) : 0,
    priceChange24hPct: Number(a.price_change_percentage?.h24) || 0,
    priceChange1hPct: Number(a.price_change_percentage?.h1) || 0,
    buys24h: Number(tx24.buys) || 0,
    sells24h: Number(tx24.sells) || 0,
    buyers24h,
    sellers24h,
    uniqueTraders24h: Number.isFinite(uniqueTraders24h) ? uniqueTraders24h : null,
    minUniqueTraders24h: Math.max(buyers24h, sellers24h),
    poolCreatedAt: a.pool_created_at || null,
  };
}

export function validateMegafilterRows(rows, included = []) {
  const includedMap = indexIncluded(included);
  if (!Array.isArray(rows)) throw apiError("CoinGecko Megafilter response is invalid", 503, "MEGAFILTER_UNAVAILABLE");
  for (const row of rows) {
    const a = row?.attributes;
    const rel = row?.relationships;
    const baseId = rel?.base_token?.data?.id;
    const quoteId = rel?.quote_token?.data?.id;
    const base = includedMap.get(`token:${baseId}`);
    const quote = includedMap.get(`token:${quoteId}`);
    const rawReserve = a?.reserve_in_usd;
    const rawVolume = a?.volume_usd?.h24;
    const reserve = typeof rawReserve === "number" || (typeof rawReserve === "string" && rawReserve.trim() !== "") ? Number(rawReserve) : NaN;
    const volume = typeof rawVolume === "number" || (typeof rawVolume === "string" && rawVolume.trim() !== "") ? Number(rawVolume) : NaN;
    if (!a || typeof a.address !== "string" || !isValidSolanaAddress(a.address) ||
        typeof a.name !== "string" || a.name.trim() === "" ||
        !base || !quote || !isValidSolanaAddress(base.address) || !isValidSolanaAddress(quote.address) || base.address === quote.address ||
        !Number.isFinite(reserve) || reserve < 0 || !Number.isFinite(volume) || volume < 0) {
      throw apiError("CoinGecko Megafilter contains a malformed pool row", 503, "MEGAFILTER_UNAVAILABLE");
    }
  }
  return includedMap;
}

export async function fetchPoolMetadata(poolAddress, env = {}) {
  if (!isValidSolanaAddress(poolAddress)) throw apiError("Invalid Solana pool address", 400, "INVALID_POOL_ADDRESS");
  const result = await fetchOnchain(`/networks/solana/pools/${encodeURIComponent(poolAddress)}?include=base_token,quote_token,dex`, env, 60000);
  const pool = normalizePool(result.data?.data, indexIncluded(result.data?.included));
  if (pool.address !== poolAddress || !isValidSolanaAddress(pool.baseMint) || !isValidSolanaAddress(pool.quoteMint) || pool.baseMint === pool.quoteMint) {
    throw apiError("CoinGecko pool identity or token metadata is invalid", 503, "POOL_METADATA_UNAVAILABLE");
  }
  return { pool, source: result.source };
}

export async function fetchMegafilterSolanaPools({ minReserveUsd = 50000, minVolume24hUsd = 25000, sort = "h24_volume_usd_desc", limit = 12 } = {}, env = {}) {
  if (!Number.isFinite(minReserveUsd) || minReserveUsd < 0 || minReserveUsd > 1e12 ||
      !Number.isFinite(minVolume24hUsd) || minVolume24hUsd < 0 || minVolume24hUsd > 1e12 ||
      !Number.isInteger(limit) || limit < 1 || limit > 100 || sort !== "h24_volume_usd_desc") {
    throw apiError("Megafilter bounds or sort are invalid", 400, "INVALID_MEGAFILTER");
  }
  if (!env.COINGECKO_API_KEY) throw apiError("CoinGecko OnChain Megafilter requires an Analyst/Pro API key", 503, "COINGECKO_PRO_REQUIRED");
  const qs = new URLSearchParams({ include: "base_token,quote_token,dex", networks: "solana", sort, reserve_in_usd_min: String(minReserveUsd), h24_volume_usd_min: String(minVolume24hUsd), page: "1" });
  const cacheKey = `onchain:coingecko-pro:megafilter:${qs}`;
  const cached = getCached(cacheKey);
  const result = cached ?? await (async () => {
    const data = await fetchJson(`${CG_PRO_BASE}/onchain/pools/megafilter?${qs}`, { "x-cg-pro-api-key": env.COINGECKO_API_KEY });
    const value = { source: "coingecko-pro-onchain", data, fetchedAt: new Date().toISOString() };
    setCached(cacheKey, value, 30000);
    return value;
  })();
  const rows = result.data?.data;
  const includedMap = validateMegafilterRows(rows, result.data?.included);
  return { source: result.source, pools: rows.slice(0, limit).map((row) => normalizePool(row, includedMap)), attribution: "Data provided by CoinGecko" };
}

/**
 * Fetch live Solana ecosystem spot benchmarks via CoinGecko `/simple/price`.
 */
export async function fetchSolanaBenchmarks(env = {}) {
  const tier = getApiTier(env);
  const cacheKey = `benchmarks:${tier}`;
  const cached = getCached(cacheKey);
  if (cached) return cached;

  const ids = BENCHMARK_COINS.map((c) => c.id).join(",");
  const qs = `/simple/price?ids=${ids}&vs_currencies=usd&include_24hr_change=true`;

  const attempts = [];
  if (env.COINGECKO_API_KEY) {
    attempts.push({
      url: `${CG_PRO_BASE}${qs}`,
      headers: { "x-cg-pro-api-key": env.COINGECKO_API_KEY },
      source: "coingecko-pro-v3",
    });
  }
  if (env.COINGECKO_DEMO_API_KEY) {
    attempts.push({
      url: `${CG_DEMO_BASE}${qs}`,
      headers: { "x-cg-demo-api-key": env.COINGECKO_DEMO_API_KEY },
      source: "coingecko-demo-v3",
    });
  }
  attempts.push({
    url: `${CG_DEMO_BASE}${qs}`,
    headers: {},
    source: "coingecko-public-v3",
  });

  let lastErr = null;
  for (const att of attempts) {
    try {
      const json = await fetchJson(att.url, att.headers);
      const items = BENCHMARK_COINS.map((c) => ({
        id: c.id,
        symbol: c.symbol,
        priceUsd: Number(json?.[c.id]?.usd) || 0,
        change24hPct: Number(json?.[c.id]?.usd_24h_change) || 0,
      })).filter((i) => i.priceUsd > 0);
      const out = {
        source: att.source,
        attribution: "Data provided by CoinGecko",
        updatedAt: new Date().toISOString(),
        items,
      };
      setCached(cacheKey, out, 90000);
      return out;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error("Failed to fetch CoinGecko Solana benchmarks");
}

/**
 * Search same-pair Solana DEX pools across Orca, Raydium CLMM, Meteora, Raydium AMM, etc.
 */
export async function searchSolanaPools({ query = "SOL USDC", mint = "", limit = 10, env = {} }) {
  const cleanMint = String(mint || "").trim();
  if (cleanMint && !isValidSolanaAddress(cleanMint)) {
    throw Object.assign(new Error("Invalid Solana mint address"), { status: 400, code: "INVALID_MINT" });
  }
  let res;
  if (cleanMint) {
    res = await fetchOnchain(
      `/networks/solana/tokens/${encodeURIComponent(cleanMint)}/pools?include=base_token,quote_token,dex&sort=h24_volume_usd_desc&page=1`,
      env,
      60000
    );
  } else {
    const cleanQuery = String(query || "SOL USDC").trim();
    res = await fetchOnchain(
      `/search/pools?query=${encodeURIComponent(cleanQuery)}&network=solana&include=base_token,quote_token,dex&page=1`,
      env,
      60000
    );
  }

  const includedMap = indexIncluded(res.data?.included);
  const rawPools = Array.isArray(res.data?.data) ? res.data.data : [];
  let pools = rawPools
    .map((p) => normalizePool(p, includedMap))
    .filter((p) => p.address && p.reserveUsd > 1000 && p.basePriceUsd > 0);

  // Match preset pairs by mint and other pair queries by symbol in either order.
  if (!cleanMint) {
    const preset = findPresetPair(query);
    if (preset) {
      pools = pools.filter((p) => (
        (p.baseMint === preset.baseMint && p.quoteMint === preset.quoteMint) ||
        (p.baseMint === preset.quoteMint && p.quoteMint === preset.baseMint)
      ));
    } else {
      const symbols = pairSymbols(query);
      if (symbols.split(" ").length >= 2) {
        pools = pools.filter((p) => pairSymbols(`${p.baseSymbol} ${p.quoteSymbol}`) === symbols);
      }
    }
  }

  // Sort by 24h volume descending for genuine active liquidity comparison
  pools.sort((a, b) => b.volume24hUsd - a.volume24hUsd);

  return {
    source: res.source,
    attribution: "Data provided by CoinGecko",
    pools: pools.slice(0, Math.max(1, Math.min(20, Number(limit) || 10))),
  };
}

function canonicalizeCandles(candles) {
  if (!Array.isArray(candles)) return [];
  const rows = candles
    .filter((row) => Array.isArray(row) && [6, 8, 10].includes(row.length) &&
      row.every((value) => typeof value === "number" || (typeof value === "string" && value.trim())))
    .map((row) => row.map(Number))
    .filter(([ts, open, high, low, close, volumeUsd, ...usdPrices]) =>
      Number.isSafeInteger(ts) && ts > 0 &&
      [open, high, low, close].every((price) => Number.isFinite(price) && price > 0) &&
      high >= Math.max(open, low, close) && low <= Math.min(open, close) &&
      Number.isFinite(volumeUsd) && volumeUsd >= 0 &&
      usdPrices.every((price) => Number.isFinite(price) && price > 0))
    .sort((a, b) => a[0] - b[0]);
  if (rows.some((row, index) => index > 0 && row[0] === rows[index - 1][0])) {
    throw apiError("Duplicate candle timestamps in CoinGecko OHLCV", 503, "OHLCV_UNAVAILABLE");
  }
  return rows;
}

async function hashCandles(candles) {
  const payload = new TextEncoder().encode(JSON.stringify(candles));
  const digest = await crypto.subtle.digest("SHA-256", payload);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function freezeOhlcvSnapshot({ poolAddress, timeframe, source, candles, fetchedAt = new Date().toISOString() }) {
  const canonicalCandles = canonicalizeCandles(candles);
  const width = canonicalCandles[0]?.length;
  if (canonicalCandles.some((row) => row.length !== width)) {
    throw apiError("Mixed candle formats in OHLCV snapshot", 503, "OHLCV_UNAVAILABLE");
  }
  canonicalCandles.forEach(assertDualCurrencyOhlcvRatio);
  return {
    poolAddress,
    timeframe,
    source,
    fetchedAt,
    candleCount: canonicalCandles.length,
    firstCandleTs: canonicalCandles[0]?.[0] ?? null,
    lastCandleTs: canonicalCandles.at(-1)?.[0] ?? null,
    sha256: await hashCandles(canonicalCandles),
    canonicalFormat: width === 10 ? DUAL_OHLCV_FORMAT : width === 8 ? LEGACY_DUAL_OHLCV_FORMAT : CANONICAL_OHLCV_FORMAT,
    candles: canonicalCandles,
  };
}

export async function verifyFrozenOhlcvHash(frozenOhlcv) {
  const expectedSha256 = frozenOhlcv?.sha256 ?? null;
  if (!Array.isArray(frozenOhlcv?.candles)) return { valid: false, expectedSha256, computedSha256: null };
  let snapshot;
  try {
    snapshot = await freezeOhlcvSnapshot(frozenOhlcv);
  } catch (err) {
    if (err?.code === "INCONSISTENT_OHLCV_RATIO") throw err;
    return { valid: false, expectedSha256, computedSha256: null };
  }
  return {
    valid: expectedSha256 === snapshot.sha256 && snapshot.candleCount >= 2 &&
      JSON.stringify(frozenOhlcv.candles) === JSON.stringify(snapshot.candles) &&
      ["canonicalFormat", "candleCount", "firstCandleTs", "lastCandleTs"].every((key) => frozenOhlcv[key] === snapshot[key]),
    expectedSha256,
    computedSha256: snapshot.sha256,
  };
}

export async function fetchPoolTradeSignatures({ poolAddress, env = {}, limit = 12 }) {
  const addr = String(poolAddress || "").trim();
  const res = await fetchOnchain(`/networks/solana/pools/${encodeURIComponent(addr)}/trades`, env, 45000);
  const trades = res.data?.data;
  if (!Array.isArray(trades)) return [];
  const signatures = trades.map((trade) => trade?.attributes?.tx_hash)
    .filter((hash) => typeof hash === "string" && /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(hash));
  return [...new Set(signatures)].slice(0, limit);
}

/**
 * Fetch live pool metadata, timestamp-aligned ratio and USD candles, and recent swaps.
 */
export async function fetchPoolSimulationBundle({ poolAddress, timeframe = "hour", ohlcvToken, beforeTimestamp, env = {} }) {
  const addr = String(poolAddress || "").trim();
  const tf = timeframe === "day" ? "day" : "hour";
  const limit = tf === "day" ? 30 : 168;
  const candleSec = tf === "day" ? 86400 : 3600;
  const currentBarStart = Math.floor(Date.now() / 1000 / candleSec) * candleSec;
  const effectiveBeforeTs = beforeTimestamp ?? (currentBarStart - 1);
  const maxClosedTs = Math.min(currentBarStart - candleSec, Math.floor(effectiveBeforeTs / candleSec) * candleSec);
  const minClosedTs = maxClosedTs - (limit - 1) * candleSec;

  const path = `/networks/solana/pools/${encodeURIComponent(addr)}`;
  const poolRes = await fetchOnchain(`${path}?include=base_token,quote_token,dex`, env, 60000).catch((err) => {
    if (err.status === 429) throw err;
    throw apiError("CoinGecko pool metadata is unavailable", 503, "POOL_METADATA_UNAVAILABLE");
  });
  const includedMap = indexIncluded(poolRes.data?.included);
  const pool = normalizePool(poolRes.data?.data, includedMap);
  if (pool.address !== addr || !pool.baseMint || !pool.quoteMint || pool.baseMint === pool.quoteMint) {
    throw apiError("CoinGecko pool identity or token metadata is invalid", 503, "POOL_METADATA_UNAVAILABLE");
  }
  if (ohlcvToken && ohlcvToken !== pool.baseMint && ohlcvToken !== pool.quoteMint) {
    throw apiError("Required OHLCV token is absent from the pool", 422, "POOL_PAIR_MISMATCH");
  }
  const token = ohlcvToken === pool.quoteMint ? "quote" : "base";
  const params = new URLSearchParams({ aggregate: "1", limit: String(limit), token, before_timestamp: effectiveBeforeTs });
  const [ratioRes, usdRes] = await Promise.all(["token", "usd"].map((currency) =>
    fetchOnchain(`${path}/ohlcv/${tf}?${params}&currency=${currency}`, env, 90000)));
  const readSeries = (response) => canonicalizeCandles(response.data?.data?.attributes?.ohlcv_list)
    .filter(([ts, ...values]) => values.length === 5 && ts % candleSec === 0 && ts >= minClosedTs && ts <= maxClosedTs);
  const usdByTimestamp = new Map(readSeries(usdRes).map((row) => [row[0], row]));
  const candles = [];
  for (const [ts, open, high, low, close] of readSeries(ratioRes)) {
    const usd = usdByTimestamp.get(ts);
    if (!usd) continue;
    const [, baseOpenUsd, , , baseCloseUsd, volumeUsd] = usd;
    const quoteOpenUsd = baseOpenUsd / open;
    const quoteCloseUsd = baseCloseUsd / close;
    if ([baseOpenUsd, quoteOpenUsd, baseCloseUsd, quoteCloseUsd].every((price) => Number.isFinite(price) && price > 0)) {
      candles.push([ts, open, high, low, close, volumeUsd, baseOpenUsd, quoteOpenUsd, baseCloseUsd, quoteCloseUsd]);
    }
  }
  const tradesRes = await fetchOnchain(`${path}/trades`, env, 45000).catch((err) => ({
    source: "unavailable",
    error: { status: err.status, code: err.code },
  }));
  const trades = tradesRes.data?.data || [];

  return {
    source: poolRes.source,
    ohlcvSource: usdRes.source,
    ratioOhlcvSource: ratioRes.source,
    ohlcvFetchedAt: ratioRes.fetchedAt > usdRes.fetchedAt ? ratioRes.fetchedAt : usdRes.fetchedAt,
    timeframe: tf,
    windowStartTs: minClosedTs,
    windowEndTs: maxClosedTs,
    tradesSource: tradesRes.source,
    tradesError: tradesRes.error ?? null,
    attribution: "Data provided by CoinGecko",
    pool,
    candles,
    trades,
  };
}
