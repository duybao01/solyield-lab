/**
 * CoinGecko Analyst/Pro API + Demo API + Public Fallback Client for SolYield Lab.
 * Market & on-chain DEX data provided by CoinGecko (https://www.coingecko.com).
 * Zero secrets hardcoded or logged.
 */

const CG_PRO_BASE = "https://pro-api.coingecko.com/api/v3";
const CG_DEMO_BASE = "https://api.coingecko.com/api/v3";
const GT_PUBLIC_BASE = "https://api.geckoterminal.com/api/v2";

const cache = new Map();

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
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: {
        Accept: "application/json",
        "User-Agent": "SolYieldLab/1.0 (+https://github.com/duybao01/solyield-lab)",
        ...headers,
      },
      signal: ctrl.signal,
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    if (!res.ok || !json) {
      throw new Error(`HTTP ${res.status} from ${new URL(url).hostname}: ${text.slice(0, 140)}`);
    }
    return json;
  } finally {
    clearTimeout(timer);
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

  let lastErr = null;
  for (const att of attempts) {
    try {
      const data = await fetchJson(att.url, att.headers);
      const out = { source: att.source, data };
      setCached(cacheKey, out, ttlMs);
      return out;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error("All CoinGecko On-Chain endpoints failed");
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
  const vol24 = Number(a.volume_usd?.h24) || 0;
  const vol6 = Number(a.volume_usd?.h6) || 0;
  const vol1 = Number(a.volume_usd?.h1) || 0;
  const tx24 = a.transactions?.h24 || {};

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
    reserveUsd,
    volume24hUsd: vol24,
    volume6hUsd: vol6,
    volume1hUsd: vol1,
    turnoverRatio24h: reserveUsd > 0 ? Number((vol24 / reserveUsd).toFixed(3)) : 0,
    priceChange24hPct: Number(a.price_change_percentage?.h24) || 0,
    priceChange1hPct: Number(a.price_change_percentage?.h1) || 0,
    buys24h: Number(tx24.buys) || 0,
    sells24h: Number(tx24.sells) || 0,
    uniqueTraders24h: Number(tx24.unique_traders || (Number(tx24.buyers || 0) + Number(tx24.sellers || 0))) || 0,
    poolCreatedAt: a.pool_created_at || null,
  };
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
  let res;
  if (cleanMint && cleanMint.length >= 32) {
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

  // If searching a preset pair like "SOL USDC", prioritize exact pair symbols to avoid unrelated scam pairs
  if (!cleanMint) {
    const tokens = String(query || "").toUpperCase().split(/[\s/,-]+/).filter(Boolean);
    if (tokens.length === 2) {
      const exact = pools.filter((p) => {
        const b = p.baseSymbol.toUpperCase();
        const q = p.quoteSymbol.toUpperCase();
        return (b === tokens[0] && q === tokens[1]) || (b === tokens[1] && q === tokens[0]);
      });
      if (exact.length >= 2) pools = exact;
    }
  }

  // Sort by 24h volume descending for genuine active liquidity comparison
  pools.sort((a, b) => b.volume24hUsd - a.volume24hUsd);

  return {
    source: res.source,
    attribution: "Data provided by CoinGecko",
    pools: pools.slice(0, Math.max(1, Math.min(15, Number(limit) || 10))),
  };
}

/**
 * Fetch a single Solana pool's live metadata + OHLCV candles + recent swap trades in parallel.
 */
export async function fetchPoolSimulationBundle({ poolAddress, timeframe = "hour", env = {} }) {
  const addr = String(poolAddress || "").trim();
  const tf = timeframe === "day" ? "day" : "hour";
  const limit = tf === "day" ? 30 : 168;

  const [poolRes, ohlcvRes, tradesRes] = await Promise.all([
    fetchOnchain(`/networks/solana/pools/${encodeURIComponent(addr)}?include=base_token,quote_token,dex`, env, 60000),
    fetchOnchain(`/networks/solana/pools/${encodeURIComponent(addr)}/ohlcv/${tf}?aggregate=1&limit=${limit}&currency=usd`, env, 90000),
    fetchOnchain(`/networks/solana/pools/${encodeURIComponent(addr)}/trades`, env, 45000).catch(() => ({
      source: "unavailable",
      data: { data: [] },
    })),
  ]);

  const includedMap = indexIncluded(poolRes.data?.included);
  const pool = normalizePool(poolRes.data?.data, includedMap);
  const candles = ohlcvRes.data?.data?.attributes?.ohlcv_list || [];
  const trades = tradesRes.data?.data || [];

  return {
    source: poolRes.source,
    ohlcvSource: ohlcvRes.source,
    tradesSource: tradesRes.source,
    attribution: "Data provided by CoinGecko",
    pool,
    candles,
    trades,
  };
}
