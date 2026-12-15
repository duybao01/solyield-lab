import { isValidSolanaAddress } from "./solana.mjs";

const HOSTS = ["https://lite-api.jup.ag", "https://api.jup.ag"];
const cooldownUntil = new Map();

function retryAfterMs(value, now = Date.now()) {
  if (!value) return null;
  if (/^\d+$/.test(value.trim())) return Number(value.trim()) * 1000;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? Math.max(0, timestamp - now) : null;
}

export class UpstreamError extends Error {
  constructor(message, status = 503, code = "JUPITER_UNAVAILABLE") {
    super(message); this.name = "UpstreamError"; this.status = status; this.code = code;
  }
}

export async function fetchLiveJupiterRebalanceQuote({ inputMint, outputMint, amountRaw, slippageBps = 50 }, env = {}) {
  if (!isValidSolanaAddress(inputMint) || !isValidSolanaAddress(outputMint) || inputMint === outputMint) {
    throw new UpstreamError("inputMint and outputMint must be distinct valid Solana addresses", 400, "INVALID_MINT");
  }
  if (typeof amountRaw !== "string" || !/^[1-9]\d*$/.test(amountRaw) || BigInt(amountRaw) <= 0n) {
    throw new UpstreamError("amountRaw must be a positive integer string", 400, "INVALID_AMOUNT");
  }
  if (!Number.isInteger(slippageBps) || slippageBps < 1 || slippageBps > 5000) {
    throw new UpstreamError("slippageBps must be an integer in [1, 5000]", 400, "INVALID_SLIPPAGE");
  }
  let lastError;
  let longestRetryAfterMs = 0;
  for (const host of HOSTS) {
    const url = new URL(`${host}/swap/v1/quote`);
    url.search = new URLSearchParams({ inputMint, outputMint, amount: amountRaw, slippageBps: String(slippageBps) });
    if ((cooldownUntil.get(host) ?? 0) > Date.now()) {
      const error = new UpstreamError("Jupiter host is cooling down", 503);
      error.retryAfterMs = cooldownUntil.get(host) - Date.now();
      longestRetryAfterMs = Math.max(longestRetryAfterMs, error.retryAfterMs);
      lastError = error;
      continue;
    }
    let response;
    try { response = await fetch(url, { method: "GET", redirect: "manual", headers: { Accept: "application/json", ...(env.JUPITER_API_KEY ? { "x-api-key": env.JUPITER_API_KEY } : {}) } }); }
    catch { lastError = new UpstreamError("Jupiter quote request failed"); continue; }
    if (response.status >= 300 && response.status < 400) throw new UpstreamError("Jupiter redirect rejected", 502, "JUPITER_REDIRECT");
    if (!response.ok) {
      const now = Date.now();
      const delay = retryAfterMs(response.headers.get("Retry-After"), now);
      if ([429, 503].includes(response.status)) {
        const deadline = Math.max(cooldownUntil.get(host) ?? 0, now + (delay ?? 2000));
        cooldownUntil.set(host, deadline);
        lastError = new UpstreamError(`Jupiter returned HTTP ${response.status}`, response.status,
          response.status === 429 ? "JUPITER_RATE_LIMITED" : "JUPITER_UNAVAILABLE");
        lastError.retryAfterMs = Math.max(0, deadline - now);
        longestRetryAfterMs = Math.max(longestRetryAfterMs, lastError.retryAfterMs);
      }
      if ([429, 503].includes(response.status)) continue;
      continue;
    }
    let data;
    try { data = await response.json(); } catch { throw new UpstreamError("Malformed Jupiter quote JSON"); }
    if (!data || typeof data.inAmount !== "string" || !/^[1-9]\d*$/.test(data.inAmount) ||
        typeof data.outAmount !== "string" || !/^[1-9]\d*$/.test(data.outAmount) ||
        !(typeof data.priceImpactPct === "number" || (typeof data.priceImpactPct === "string" && data.priceImpactPct.trim() !== "")) ||
        !Number.isFinite(Number(data.priceImpactPct)) || !Array.isArray(data.routePlan) ||
        (data.contextSlot !== undefined && !Number.isSafeInteger(data.contextSlot))) throw new UpstreamError("Jupiter quote schema is invalid");
    if (data.inAmount !== amountRaw) throw new UpstreamError("Jupiter quote input amount does not match request", 502, "JUPITER_AMOUNT_MISMATCH");
    if (data.inputMint !== inputMint || data.outputMint !== outputMint) {
      throw new UpstreamError("Jupiter quote mints do not match request", 502, "JUPITER_MINT_MISMATCH");
    }
    return { inputMint, outputMint, inAmount: data.inAmount, outAmount: data.outAmount, priceImpactPct: data.priceImpactPct,
      priceImpactBps: Number((Math.abs(Number(data.priceImpactPct)) * 10000).toFixed(2)), routeLabels: data.routePlan.map((r) => r?.swapInfo?.label).filter((v) => typeof v === "string"), contextSlot: data.contextSlot ?? null };
  }
  if (lastError && longestRetryAfterMs > 0) lastError.retryAfterMs = Math.max(lastError.retryAfterMs ?? 0, longestRetryAfterMs);
  throw lastError ?? new UpstreamError("Jupiter quote unavailable");
}
