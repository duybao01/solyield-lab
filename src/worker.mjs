/**
 * SolYield Lab — Cloudflare Workers Edge Server + Solana Actions / Blinks v2.1.3.
 */

import {
  ReplayBlockedError,
  comparePairPools,
  compareTwoPoolsHeadToHead,
  buildReproducibleAuditBundle,
  simulatePoolPosition,
  runWalletLpCheck,
  calibratePoolFees,
  buildLpPlanMemoText,
  fetchSolanaBenchmarks,
  buildVerifiedMainnetLpPlanTx,
} from "./engine.mjs";
import { getApiTier, fetchPoolMetadata, fetchMegafilterSolanaPools } from "./coingecko.mjs";
import { inspectDexPoolsOnChain } from "./solana.mjs";
import { fetchLiveJupiterRebalanceQuote } from "./jupiter.mjs";
import { computeClmmSensitivityMatrix, MIN_IL_MATRIX_DEPOSIT_USD } from "./math.mjs";
import { isValidSolanaAddress } from "./solana.mjs";
import { OWNERSHIP_DISCLOSURE, renderHomeHtml } from "./ui.mjs";

export const SERVICE_VERSION = "6.1.0";

const SOLANA_MAINNET_CHAIN = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const DEFAULT_SOL_USDC_ORCA = "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE";
const DEMO_FEE_PAYER = "vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg";
const MAX_DEPOSIT_USD = 1e12;
const MAX_BASE_APR_PCT = 100_000;
const RANGE_PCT_ERROR = "rangePct must be between 0.1 and 95.";

function decimalFraction(value) {
  const text = String(value);
  const match = /^(\d+)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(text);
  if (!match) throw new RangeError("Amount inputs must be finite non-negative decimals");
  const fraction = match[2] ?? "";
  const exponent = Number(match[3] ?? 0) - fraction.length;
  const numerator = BigInt(`${match[1]}${fraction}`);
  return exponent >= 0 ? [numerator * 10n ** BigInt(exponent), 1n] : [numerator, 10n ** BigInt(-exponent)];
}

export function usdToAtomicAmount(usd, priceUsd, decimals) {
  if (!Number.isFinite(usd) || usd <= 0 || !Number.isFinite(priceUsd) || priceUsd <= 0 ||
      !Number.isInteger(decimals) || decimals < 0 || decimals > 30) throw new RangeError("Invalid USD amount, price, or token decimals");
  const [usdN, usdD] = decimalFraction(usd);
  const [priceN, priceD] = decimalFraction(priceUsd);
  return (usdN * priceD * 10n ** BigInt(decimals) / (usdD * priceN)).toString();
}

export function validateDecodedPoolMints(pool, decoded) {
  if (!Array.isArray(decoded?.tokenMints) || decoded.tokenMints.length !== 2 ||
      !decoded.tokenMints.includes(pool?.baseMint) || !decoded.tokenMints.includes(pool?.quoteMint) ||
      decoded.tokenMints[0] === decoded.tokenMints[1] || pool.baseMint === pool.quoteMint) {
    throw Object.assign(new Error("CoinGecko pool token mints do not match the decoded on-chain pool"), { status: 422, code: "POOL_MINT_MISMATCH" });
  }
}

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, Accept-Encoding, X-Action-Version, X-Blockchain-Ids",
  "Access-Control-Expose-Headers": "X-Action-Version, X-Blockchain-Ids",
};

const ACTIONS_HEADERS = {
  ...CORS_HEADERS,
  "X-Action-Version": "2.1.3",
  "X-Blockchain-Ids": SOLANA_MAINNET_CHAIN,
};

function jsonRes(data, status = 200, extraHeaders = CORS_HEADERS) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...extraHeaders,
    },
  });
}

function isValidRangePct(rangePct) {
  return Number.isFinite(rangePct) && rangePct >= 0.1 && rangePct <= 95;
}

function readRangeMode(params) {
  if (params.getAll("timeframe").some((value) => !["hour", "day"].includes(value))) {
    return { error: 'timeframe must be "hour" or "day".' };
  }
  if (params.getAll("fullRange").some((value) => !["0", "1", "true", "false"].includes(value))) {
    return { error: 'fullRange must be "0", "1", "true", or "false".' };
  }
  return { timeframe: params.get("timeframe") ?? "hour", fullRange: ["1", "true"].includes(params.get("fullRange")) };
}

function readReplayQuery(params, defaultRangePct = 10) {
  const depositUsd = Number(params.get("deposit") ?? 10000);
  const rangePct = Number(params.get("rangePct") ?? defaultRangePct);
  const feeOverridePct = params.has("feePct") ? Number(params.get("feePct")) : null;
  const mode = readRangeMode(params);
  if (mode.error) return mode;
  if (!isValidRangePct(rangePct)) return { error: RANGE_PCT_ERROR };
  for (const [name, value, max] of [
    ["deposit", depositUsd, MAX_DEPOSIT_USD], ["feePct", feeOverridePct, 100],
  ]) {
    if (value !== null && (!Number.isFinite(value) || value <= 0 || value > max)) {
      return { error: `${name} must be a finite number greater than 0 and at most ${max}.` };
    }
  }
  return {
    depositUsd,
    rangePct,
    feeOverridePct,
    ...mode,
  };
}

async function withAuditBundle(result) {
  try {
    return { ...result, auditBundle: await buildReproducibleAuditBundle(result) };
  } catch (err) {
    if (!(err instanceof ReplayBlockedError) ||
        !["AUDIT_ORCA_PROOF_REQUIRED", "AUDIT_FEE_OVERRIDE_UNSUPPORTED"].includes(err.code)) throw err;
    return { ...result, auditBundle: null, auditError: { code: err.code, message: err.message, details: err.details } };
  }
}

export default {
  async fetch(request, env = {}) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: ACTIONS_HEADERS });
    }

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    try {
      if (path === "/" && request.method === "GET") {
        return new Response(renderHomeHtml({ origin: url.origin, apiTier: getApiTier(env) }), {
          status: 200,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "no-store",
          },
        });
      }

      if (path === "/health") {
        return jsonRes({
          ok: true,
          service: "solyield-lab",
          version: SERVICE_VERSION,
          buildCommit: env.BUILD_COMMIT || "local",
          failClosed: true,
          ownershipDisclosure: OWNERSHIP_DISCLOSURE,
          apiTier: getApiTier(env),
          attribution: "Powered by CoinGecko API (https://www.coingecko.com/en/api)",
          solanaNetwork: "solana-mainnet-beta",
          features: [
            "cross-dex-binary-decoder", "dex-aware-ohlcv-range-sweeper", "visual-clmm-il-matrix",
            "phantom-wallet-connect", "solana-blinks-v2.1.3", "frozen-ohlcv-sha256",
            "finalized-orca-fee-calibration", "breakeven-fee-vs-il", "two-pool-head-to-head", "reproducible-audit-export",
          ],
          timestamp: new Date().toISOString(),
        });
      }

      if (path === "/api/range-sweep") {
        const pool = url.searchParams.get("pool") || DEFAULT_SOL_USDC_ORCA;
        const settings = readReplayQuery(url.searchParams, 15);
        if (settings.error) return jsonRes(settings, 400);
        const sim = await simulatePoolPosition({
          ...settings, poolAddress: pool, timeframe: "hour", includeCalibration: false, env,
        });
        return jsonRes({
          pool: { address: sim.pool.address, name: sim.pool.name, dex: sim.pool.onchain.programLabel, feeUsedPct: sim.pool.feeUsedPct },
          apiTier: sim.apiTier,
          ohlcvSource: sim.ohlcvSource,
          attribution: sim.attribution,
          ...sim.rangeSweep168h,
        });
      }

      if (path === "/api/il-matrix") {
        const depositUsd = Number(url.searchParams.get("deposit") ?? 10000);
        const baseAprPct = Number(url.searchParams.get("baseAprPct"));
        if (!Number.isFinite(depositUsd) || depositUsd < MIN_IL_MATRIX_DEPOSIT_USD || depositUsd > MAX_DEPOSIT_USD ||
            !Number.isFinite(baseAprPct) || baseAprPct <= 0 || baseAprPct > MAX_BASE_APR_PCT) {
          return jsonRes({ error: `deposit must be between ${MIN_IL_MATRIX_DEPOSIT_USD} and ${MAX_DEPOSIT_USD}. baseAprPct must be positive and at most ${MAX_BASE_APR_PCT}.` }, 400);
        }
        const matrix = computeClmmSensitivityMatrix({ depositUsd, baseAprPct });
        return jsonRes({
          depositUsd, baseAprPct, attribution: "Powered by CoinGecko API",
          ownershipDisclosure: "SolYield Lab computes this analytical sensitivity matrix. Its values are not CoinGecko API fields.",
          matrix,
        });
      }

      if (path === "/api/benchmarks") {
        const data = await fetchSolanaBenchmarks(env);
        return jsonRes(data);
      }

      if (path === "/api/megafilter" && request.method === "GET") {
        const p = url.searchParams;
        const number = (key, fallback) => p.has(key) && p.get(key).trim() !== "" ? Number(p.get(key)) : p.has(key) ? NaN : fallback;
        const data = await fetchMegafilterSolanaPools({ minReserveUsd: number("minReserveUsd", 50000), minVolume24hUsd: number("minVolume24hUsd", 25000), sort: p.get("sort") ?? "h24_volume_usd_desc", limit: number("limit", 12) }, env);
        return jsonRes({ ...data, ownershipDisclosure: OWNERSHIP_DISCLOSURE });
      }

      if (path === "/api/rebalance-quote" && request.method === "GET") {
        const poolAddress = (url.searchParams.get("pool") ?? "").trim();
        const depositUsd = Number(url.searchParams.get("depositUsd"));
        const rawSlippage = url.searchParams.get("slippageBps");
        const slippageBps = rawSlippage === null ? 50 : Number(rawSlippage);
        if (!isValidSolanaAddress(poolAddress)) return jsonRes({ error: "pool must be a valid Solana address" }, 400);
        if (!Number.isFinite(depositUsd) || depositUsd <= 0 || depositUsd > 10_000_000) return jsonRes({ error: "depositUsd must be in (0, 10000000]" }, 400);
        if (!Number.isInteger(slippageBps) || slippageBps < 1 || slippageBps > 5000) return jsonRes({ error: "slippageBps must be an integer in [1, 5000]" }, 400);
        const { pool, source } = await fetchPoolMetadata(poolAddress, env);
        const decoded = (await inspectDexPoolsOnChain([{ address: poolAddress }], env, { fresh: true })).byAddress.get(poolAddress);
        if (!decoded?.rpcVerified || !Number.isFinite(decoded.feeRatePct) || !Array.isArray(decoded.decimals) || decoded.decimals.length !== 2) throw Object.assign(new Error("Live pool fee or mint decimals could not be verified"), { status: 503, code: "ONCHAIN_POOL_UNVERIFIED" });
        validateDecodedPoolMints(pool, decoded);
        const oriented = decoded.tokenMints?.[0] === pool.baseMint ? [decoded.decimals[0], decoded.decimals[1]] : decoded.tokenMints?.[1] === pool.baseMint ? [decoded.decimals[1], decoded.decimals[0]] : null;
        if (!oriented || !Number.isFinite(pool.basePriceUsd) || pool.basePriceUsd <= 0) throw Object.assign(new Error("Live CoinGecko base token price or matching mint decimals unavailable"), { status: 503, code: "POOL_PRICE_UNAVAILABLE" });
        const rebalanceLegUsd = depositUsd / 2;
        const amountRaw = usdToAtomicAmount(rebalanceLegUsd, pool.basePriceUsd, oriented[0]);
        if (amountRaw === "0") throw Object.assign(new Error("Rebalance leg is below one base token atomic unit"), { status: 422, code: "AMOUNT_TOO_SMALL" });
        const jupiterQuote = await fetchLiveJupiterRebalanceQuote({ inputMint: pool.baseMint, outputMint: pool.quoteMint, amountRaw, slippageBps }, env);
        const poolFeeBps = Number((decoded.feeRatePct * 100).toFixed(6));
        const executionVsPoolFeeBps = Number((jupiterQuote.priceImpactBps - poolFeeBps).toFixed(2));
        return jsonRes({ poolAddress, rebalanceLegUsd, inputMint: pool.baseMint, outputMint: pool.quoteMint, amountRaw, poolFeeBps, jupiterQuote,
          executionVsPoolFeeBps, executableVerdict: executionVsPoolFeeBps <= 0 ? "WITHIN_POOL_FEE" : "EXCEEDS_POOL_FEE",
          ownershipDisclosure: OWNERSHIP_DISCLOSURE, attribution: "Data provided by CoinGecko", coinGeckoSource: source });
      }

      const params = url.searchParams;
      const rawMint = (params.get("mint") ?? "").trim();
      if (["/api/compare", "/api/head-to-head", "/api/audit-export"].includes(path) &&
          params.has("mint") && !isValidSolanaAddress(rawMint)) {
        return jsonRes({ error: "Please enter a valid Base58 Solana mint address." }, 400);
      }

      if (path === "/api/compare") {
        const pair = params.get("pair") || "SOL USDC";
        const mint = rawMint;
        const rawLimit = params.get("limit");
        const limit = rawLimit === null || rawLimit === "" ? 8 : Number(rawLimit);
        if (!Number.isInteger(limit) || limit < 1 || limit > 20) {
          return jsonRes({ error: "limit must be an integer between 1 and 20." }, 400);
        }
        const rangePct = Number(url.searchParams.get("rangePct") ?? 10);
        const { fullRange, error } = readRangeMode(params);
        if (error) return jsonRes({ error }, 400);
        if (!isValidRangePct(rangePct)) return jsonRes({ error: RANGE_PCT_ERROR }, 400);
        const data = await comparePairPools({ pair, mint, limit, rangePct, fullRange, env });
        return jsonRes(data);
      }

      if (path === "/api/simulate") {
        const pool = url.searchParams.get("pool") || DEFAULT_SOL_USDC_ORCA;
        const settings = readReplayQuery(url.searchParams);
        if (settings.error) return jsonRes(settings, 400);

        const sim = await simulatePoolPosition({
          ...settings,
          poolAddress: pool,
          includeCalibration: url.searchParams.get("calibrate") !== "0",
          env,
        });
        return jsonRes(await withAuditBundle(sim));
      }

      if (path === "/api/calibrate" && request.method === "GET") {
        const pool = (url.searchParams.get("pool") ?? "").trim();
        if (!isValidSolanaAddress(pool)) {
          return jsonRes({ error: "Please enter a valid Base58 Solana pool address." }, 400);
        }
        const result = await calibratePoolFees({ poolAddress: pool, env });
        const metadata = { attribution: "Data provided by CoinGecko", ownershipDisclosure: OWNERSHIP_DISCLOSURE };
        if (result.verified) return jsonRes({ ...result, ...metadata });
        const rpcUnavailable = ["RPC_UNAVAILABLE", "TX_LOOKUP_INCOMPLETE"].includes(result.status);
        return jsonRes({
          ...result, ...metadata, error: result.reason, code: result.status, blocked: true, path,
        }, rpcUnavailable ? 503 : 422);
      }

      if ((path === "/api/head-to-head" || path === "/api/audit-export") && request.method === "GET") {
        const isExport = path === "/api/audit-export";
        if (!isExport && params.has("mode")) {
          return jsonRes({ error: "/api/head-to-head does not accept mode." }, 400);
        }
        const settings = readReplayQuery(params);
        if (settings.error) return jsonRes(settings, 400);
        const mode = params.get("mode");
        const poolAddress = (params.get("pool") ?? "").trim();
        const hasPool = params.has("pool") && poolAddress !== "";
        const hasPoolA = params.has("poolA");
        const hasPoolB = params.has("poolB");
        const pair = (params.get("pair") ?? "").trim();
        const mint = rawMint;
        const hasPair = params.has("pair") && pair !== "";
        const hasMint = params.has("mint") && mint !== "";
        if (hasPair && hasMint) {
          return jsonRes({ error: "Provide either pair or mint, not both." }, 400);
        }
        if ((hasPoolA || hasPoolB) && (hasPair || hasMint)) {
          return jsonRes({ error: "Do not combine poolA/poolB with pair or mint." }, 400);
        }
        const poolAAddress = (params.get("poolA") ?? "").trim();
        const poolBAddress = (params.get("poolB") ?? "").trim();
        if (hasPoolA !== hasPoolB || (hasPoolA && (!poolAAddress || !poolBAddress))) {
          return jsonRes({ error: "Provide both poolA and poolB, or omit both." }, 400);
        }
        if (isExport && mode === "simulate" && (hasPoolA || hasPoolB)) {
          return jsonRes({ error: "mode=simulate cannot be combined with poolA/poolB." }, 400);
        }
        const headToHead = !isExport || mode === "head-to-head" || (hasPoolA && hasPoolB);
        if (!headToHead && (mode === null || mode === "simulate") && (hasPair || hasMint)) {
          return jsonRes({ error: "mode=simulate does not accept pair or mint; use pool." }, 400);
        }
        if (headToHead && hasPool) {
          return jsonRes({ error: "head-to-head mode does not accept pool; use pair or poolA+poolB." }, 400);
        }
        if (isExport && settings.feeOverridePct !== null) {
          throw new ReplayBlockedError("AUDIT_FEE_OVERRIDE_UNSUPPORTED",
            "Audit export requires the verified on-chain fee tier. Omit feePct.", 422);
        }
        if (isExport && mode !== null && !["simulate", "head-to-head"].includes(mode)) {
          return jsonRes({ error: "mode must be simulate or head-to-head." }, 400);
        }
        if (headToHead && settings.feeOverridePct !== null) {
          return jsonRes({ error: "Head-to-head comparison uses on-chain fee tiers. Omit feePct." }, 400);
        }
        const result = headToHead
          ? await compareTwoPoolsHeadToHead({
            ...settings, pair: pair || "SOL USDC", mint,
            poolAAddress, poolBAddress, env,
          })
          : await simulatePoolPosition({
            ...settings, poolAddress: poolAddress || DEFAULT_SOL_USDC_ORCA, includeCalibration: true, env,
          });
        if (!isExport) return jsonRes(await withAuditBundle(result));
        const auditBundle = await buildReproducibleAuditBundle(result);
        if (params.get("download") === "1") {
          const filename = `solyield-audit-${headToHead ? "head-to-head" : "simulate"}.json`;
          return jsonRes(auditBundle, 200, { ...CORS_HEADERS, "Content-Disposition": `attachment; filename="${filename}"` });
        }
        return jsonRes(auditBundle);
      }

      if (path === "/api/wallet-check") {
        const wallet = (url.searchParams.get("wallet") || "").trim();
        const pool = (url.searchParams.get("pool") || DEFAULT_SOL_USDC_ORCA).trim();
        const settings = readReplayQuery(url.searchParams);
        if (settings.error) return jsonRes(settings, 400);
        const { depositUsd, rangePct, fullRange } = settings;

        if (!isValidSolanaAddress(wallet)) {
          return jsonRes({ error: "Please enter a valid Base58 Solana wallet public key." }, 400);
        }
        return jsonRes(await runWalletLpCheck({
          wallet,
          poolAddress: pool,
          depositUsd,
          rangePct,
          fullRange,
          env,
        }));
      }

      // Spec-compliant Solana Actions / Blinks discovery
      if (path === "/actions.json") {
        return jsonRes(
          {
            rules: [
              { pathPattern: "/api/actions/lp-plan", apiPath: "/api/actions/lp-plan" },
              { pathPattern: "/plan/*", apiPath: "/api/actions/lp-plan" },
            ],
          },
          200,
          ACTIONS_HEADERS
        );
      }

      // Solana Actions / Blinks GET metadata
      if (path === "/api/actions/lp-plan" && request.method === "GET") {
        const pool = url.searchParams.get("pool") || DEFAULT_SOL_USDC_ORCA;
        const settings = readReplayQuery(url.searchParams);
        if (settings.error) return jsonRes(settings, 400, ACTIONS_HEADERS);
        const { depositUsd, rangePct, fullRange } = settings;

        const sim = await simulatePoolPosition({
          poolAddress: pool,
          depositUsd,
          rangePct,
          fullRange,
          timeframe: "hour",
          includeCalibration: false,
          env,
        });
        const m = sim.replay.metrics;
        const rangeLabel = sim.pool.effectiveFullRange ? "Full Range" : `±${sim.replay.backtestRange.rangePct}%`;

        return jsonRes(
          {
            type: "action",
            icon: `${url.origin}/icon.svg`,
            title: `SolYield Lab: Commit ${sim.pool.name} LP Risk Plan`,
            description: `${sim.pool.onchain.programLabel} (${sim.pool.feeUsedPct}% fee, ${sim.pool.onchain.lpKeepPct}% LP keep) · $${depositUsd.toLocaleString()} @ ${rangeLabel} · 7D Backtest Fee APR ${m.annualizedFeeAprPct}% · Net vs HODL ${m.netVsHodlUsd >= 0 ? "+" : ""}$${m.netVsHodlUsd} · Risk ${m.riskGrade}. Records a zero-transfer SPL Memo v2 commitment on Solana Mainnet. Data provided by CoinGecko.`,
            label: `Attest ${sim.pool.name} Plan (${m.riskGrade})`,
            links: {
              actions: [
                {
                  type: "transaction",
                  label: `Sign On-Chain LP Plan Memo (${rangeLabel})`,
                  href: `${url.origin}/api/actions/lp-plan?pool=${encodeURIComponent(pool)}&deposit=${depositUsd}&rangePct=${rangePct}&fullRange=${sim.pool.effectiveFullRange ? 1 : 0}`,
                },
              ],
            },
          },
          200,
          ACTIONS_HEADERS
        );
      }

      // Solana Actions / Blinks POST transaction builder
      if (path === "/api/actions/lp-plan" && request.method === "POST") {
        const rawBody = await request.json().catch(() => null);
        const body = rawBody && typeof rawBody === "object" && !Array.isArray(rawBody) ? rawBody : {};
        const account = String(body.account || "").trim();
        if (!isValidSolanaAddress(account)) {
          return jsonRes({ error: "Missing or invalid Solana 'account' public key in request body." }, 400, ACTIONS_HEADERS);
        }

        const pool = url.searchParams.get("pool") || DEFAULT_SOL_USDC_ORCA;
        const settings = readReplayQuery(url.searchParams);
        if (settings.error) return jsonRes(settings, 400, ACTIONS_HEADERS);
        const { depositUsd, rangePct, fullRange } = settings;

        const sim = await simulatePoolPosition({
          poolAddress: pool,
          depositUsd,
          rangePct,
          fullRange,
          timeframe: "hour",
          includeCalibration: false,
          env,
        });
        const m = sim.replay.metrics;
        const rangeLabel = sim.pool.effectiveFullRange ? "FULL" : `+-${sim.replay.backtestRange.rangePct}%`;
        const memoText = buildLpPlanMemoText({
          poolName: sim.pool.name,
          poolAddress: sim.pool.address,
          dexLabel: sim.pool.onchain.programLabel.replace(/\s+/g, "_"),
          depositUsd,
          rangeLabel,
          netVsHodlUsd: m.netVsHodlUsd,
          feeAprPct: m.annualizedFeeAprPct,
          riskGrade: m.riskGrade,
        });

        const built = await buildVerifiedMainnetLpPlanTx({
          feePayerBase58: account,
          memoText,
          simulate: false,
          env,
        });

        return jsonRes(
          {
            type: "transaction",
            transaction: built.transactionBase64,
            message: "Unsigned SPL Memo v2 LP plan transaction prepared. Sign and submit in your wallet to confirm on Solana Mainnet.",
          },
          200,
          ACTIONS_HEADERS
        );
      }

      // Zero-gas Mainnet `simulateTransaction` verification endpoint for UI & judges
      if (path === "/api/actions/verify-tx" || path === "/api/actions/simulate") {
        const pool = url.searchParams.get("pool") || DEFAULT_SOL_USDC_ORCA;
        const settings = readReplayQuery(url.searchParams);
        if (settings.error) return jsonRes(settings, 400, ACTIONS_HEADERS);
        const { depositUsd, rangePct, fullRange } = settings;
        let account = DEMO_FEE_PAYER;
        if (url.searchParams.has("account")) {
          const rawAccount = (url.searchParams.get("account") || "").trim();
          if (!isValidSolanaAddress(rawAccount)) {
            return jsonRes({ error: "Invalid Solana 'account' public key." }, 400, ACTIONS_HEADERS);
          }
          account = rawAccount;
        }

        const sim = await simulatePoolPosition({
          poolAddress: pool,
          depositUsd,
          rangePct,
          fullRange,
          timeframe: "hour",
          includeCalibration: false,
          env,
        });
        const m = sim.replay.metrics;
        const rangeLabel = sim.pool.effectiveFullRange ? "FULL" : `+-${sim.replay.backtestRange.rangePct}%`;
        const memoText = buildLpPlanMemoText({
          poolName: sim.pool.name,
          poolAddress: sim.pool.address,
          dexLabel: sim.pool.onchain.programLabel.replace(/\s+/g, "_"),
          depositUsd,
          rangeLabel,
          netVsHodlUsd: m.netVsHodlUsd,
          feeAprPct: m.annualizedFeeAprPct,
          riskGrade: m.riskGrade,
        });

        const verified = await buildVerifiedMainnetLpPlanTx({
          feePayerBase58: account,
          memoText,
          simulate: true,
          env,
        });

        const ok = verified.simulation?.ok === true;
        return jsonRes({
          ok,
          blinkUrl: `solana-action:${url.origin}/api/actions/lp-plan?pool=${encodeURIComponent(pool)}&deposit=${depositUsd}&rangePct=${rangePct}&fullRange=${sim.pool.effectiveFullRange ? 1 : 0}`,
          poolName: sim.pool.name,
          dexProgram: sim.pool.onchain.programLabel,
          ...verified,
        }, ok ? 200 : 502, ACTIONS_HEADERS);
      }

      if (path === "/icon.svg") {
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><rect width="128" height="128" rx="28" fill="#070b14"/><rect x="8" y="8" width="112" height="112" rx="22" fill="none" stroke="#10b981" stroke-width="4"/><path d="M24 88 L48 56 L72 68 L102 34" fill="none" stroke="#10b981" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/><path d="M24 96 Q64 46 104 90" fill="none" stroke="#22d3ee" stroke-width="4" stroke-dasharray="6 5"/><circle cx="102" cy="34" r="7" fill="#10b981"/></svg>`;
        return new Response(svg, {
          status: 200,
          headers: { "Content-Type": "image/svg+xml", ...CORS_HEADERS },
        });
      }

      return jsonRes({ error: "Not found", path }, 404);
    } catch (err) {
      const headers = path.startsWith("/api/actions/") ? ACTIONS_HEADERS : CORS_HEADERS;
      if (err instanceof ReplayBlockedError) {
        return jsonRes({ error: err.message, code: err.code, blocked: true, details: err.details, path }, err.status || 422, headers);
      }
      if (err?.status === 429 || err?.code === "COINGECKO_RATE_LIMITED") {
        return jsonRes({ error: err.message, code: err.code || "COINGECKO_RATE_LIMITED", retryAfterMs: err.retryAfterMs ?? null, blocked: true, path }, 429, headers);
      }
      if (err?.code === "COINGECKO_UNAVAILABLE" || err?.code === "SOLANA_RPC_UNAVAILABLE" || err?.code === "MEGAFILTER_UNAVAILABLE" || err?.code === "COINGECKO_PRO_REQUIRED" || err?.code === "ONCHAIN_POOL_UNVERIFIED" || err?.code === "POOL_PRICE_UNAVAILABLE") {
        return jsonRes({ error: err.message, code: err.code, blocked: true, path }, 503, headers);
      }
      if (err?.code === "JUPITER_REDIRECT") return jsonRes({ error: err.message, code: err.code, blocked: true, path }, 502, headers);
      if (err?.code?.startsWith("JUPITER_") && err.status) return jsonRes({ error: err.message, code: err.code, retryAfterMs: err.retryAfterMs ?? null, blocked: true, path }, err.status, headers);
      if (Number.isInteger(err?.status) && err.status >= 400 && err.status < 500) return jsonRes({ error: err.message, code: err.code, blocked: true, path }, err.status, headers);
      return jsonRes(
        {
          error: err?.message || "Internal server error",
          path,
        },
        500
      );
    }
  },
};
