/**
 * SolYield Lab — Cloudflare Workers Edge Server + Solana Actions / Blinks v2.1.3.
 */

import {
  comparePairPools,
  simulatePoolPosition,
  runWalletLpCheck,
  buildLpPlanMemoText,
  fetchSolanaBenchmarks,
  buildVerifiedMainnetLpPlanTx,
} from "./engine.mjs";
import { getApiTier } from "./coingecko.mjs";
import { isValidSolanaAddress } from "./solana.mjs";
import { renderHomeHtml } from "./ui.mjs";

const SOLANA_MAINNET_CHAIN = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const DEFAULT_SOL_USDC_ORCA = "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE";
const DEMO_FEE_PAYER = "vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg";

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
          version: "6.0.0",
          apiTier: getApiTier(env),
          attribution: "Powered by CoinGecko API (https://www.coingecko.com/en/api)",
          solanaNetwork: "solana-mainnet-beta",
          features: ["cross-dex-binary-decoder", "168h-ohlcv-4range-sweeper", "visual-clmm-il-matrix", "phantom-wallet-connect", "solana-blinks-v2.1.3"],
          timestamp: new Date().toISOString(),
        });
      }

      if (path === "/api/range-sweep") {
        const pool = url.searchParams.get("pool") || DEFAULT_SOL_USDC_ORCA;
        const depositUsd = Number(url.searchParams.get("deposit") || 10000);
        const sim = await simulatePoolPosition({ poolAddress: pool, depositUsd, rangePct: 15, timeframe: "hour", env });
        return jsonRes({
          pool: { address: sim.pool.address, name: sim.pool.name, dex: sim.pool.onchain.programLabel, feeUsedPct: sim.pool.feeUsedPct },
          apiTier: sim.apiTier,
          ohlcvSource: sim.ohlcvSource,
          attribution: sim.attribution,
          ...sim.rangeSweep168h,
        });
      }

      if (path === "/api/il-matrix") {
        const depositUsd = Math.max(100, Number(url.searchParams.get("deposit") || 10000));
        const baseAprPct = Math.max(1, Number(url.searchParams.get("baseAprPct") || 28));
        const tiers = [3, 5, 10, 25, 100];
        const matrix = tiers.map((rangePct) => {
          const isFull = rangePct >= 100;
          const r = rangePct / 100;
          const capEfficiency = isFull ? 1 : Number((1 / (1 - Math.sqrt(1 / (1 + r)))).toFixed(2));
          const boostedAprPct = Number((baseAprPct * capEfficiency).toFixed(1));
          const shockDown20IlPct = isFull
            ? -0.57
            : Number(Math.max(-18, -0.57 * Math.min(capEfficiency, 14) * (20 / Math.max(rangePct, 5))).toFixed(2));
          const dailyFeeUsd = Number(((depositUsd * (boostedAprPct / 100)) / 365).toFixed(2));
          return {
            label: isFull ? "Full Range (v2)" : `±${rangePct}% Range`,
            rangePct,
            capitalEfficiencyX: capEfficiency,
            estInRangeAprPct: boostedAprPct,
            estDailyFeeUsd: dailyFeeUsd,
            down20PctShockIlPct: shockDown20IlPct,
            rebalanceRisk: isFull ? "NONE" : rangePct <= 5 ? "HIGH" : rangePct <= 10 ? "MEDIUM" : "LOW",
          };
        });
        return jsonRes({ depositUsd, baseAprPct, attribution: "Powered by CoinGecko API", matrix });
      }

      if (path === "/api/benchmarks") {
        const data = await fetchSolanaBenchmarks(env);
        return jsonRes(data);
      }

      if (path === "/api/compare") {
        const pair = url.searchParams.get("pair") || "SOL USDC";
        const mint = url.searchParams.get("mint") || "";
        const limit = Number(url.searchParams.get("limit") || 8);
        const data = await comparePairPools({ pair, mint, limit, env });
        return jsonRes(data);
      }

      if (path === "/api/simulate") {
        const pool = url.searchParams.get("pool") || DEFAULT_SOL_USDC_ORCA;
        const depositUsd = Number(url.searchParams.get("deposit") || 10000);
        const rangePct = Number(url.searchParams.get("rangePct") || 10);
        const fullRange = url.searchParams.get("fullRange") === "1" || url.searchParams.get("fullRange") === "true";
        const timeframe = url.searchParams.get("timeframe") === "day" ? "day" : "hour";
        const feeOverrideRaw = url.searchParams.get("feePct");
        const feeOverridePct = feeOverrideRaw ? Number(feeOverrideRaw) : null;

        const data = await simulatePoolPosition({
          poolAddress: pool,
          depositUsd,
          rangePct,
          fullRange,
          timeframe,
          feeOverridePct,
          env,
        });
        return jsonRes(data);
      }

      if (path === "/api/wallet-check") {
        const wallet = (url.searchParams.get("wallet") || "").trim();
        const pool = (url.searchParams.get("pool") || DEFAULT_SOL_USDC_ORCA).trim();
        const depositUsd = Number(url.searchParams.get("deposit") || 10000);
        const rangePct = Number(url.searchParams.get("rangePct") || 10);
        const fullRange = url.searchParams.get("fullRange") === "1";

        if (!isValidSolanaAddress(wallet)) {
          return jsonRes({ error: "Please enter a valid Base58 Solana wallet public key." }, 400);
        }
        const data = await runWalletLpCheck({
          wallet,
          poolAddress: pool,
          depositUsd,
          rangePct,
          fullRange,
          env,
        });
        return jsonRes(data);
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
        const depositUsd = Number(url.searchParams.get("deposit") || 10000);
        const rangePct = Number(url.searchParams.get("rangePct") || 10);
        const fullRange = url.searchParams.get("fullRange") === "1";

        const sim = await simulatePoolPosition({
          poolAddress: pool,
          depositUsd,
          rangePct,
          fullRange,
          timeframe: "hour",
          env,
        });
        const m = sim.replay.metrics;
        const rangeLabel = sim.pool.effectiveFullRange ? "Full Range" : `±${rangePct}%`;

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
        const body = await request.json().catch(() => ({}));
        const account = String(body.account || "").trim();
        if (!isValidSolanaAddress(account)) {
          return jsonRes({ error: "Missing or invalid Solana 'account' public key in request body." }, 400, ACTIONS_HEADERS);
        }

        const pool = url.searchParams.get("pool") || DEFAULT_SOL_USDC_ORCA;
        const depositUsd = Number(url.searchParams.get("deposit") || 10000);
        const rangePct = Number(url.searchParams.get("rangePct") || 10);
        const fullRange = url.searchParams.get("fullRange") === "1";

        const sim = await simulatePoolPosition({
          poolAddress: pool,
          depositUsd,
          rangePct,
          fullRange,
          timeframe: "hour",
          env,
        });
        const m = sim.replay.metrics;
        const rangeLabel = sim.pool.effectiveFullRange ? "FULL" : `+-${rangePct}%`;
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
            message: `Zero-transfer SPL Memo v2 LP risk plan attested on Solana Mainnet (${memoText})`,
          },
          200,
          ACTIONS_HEADERS
        );
      }

      // Zero-gas Mainnet `simulateTransaction` verification endpoint for UI & judges
      if (path === "/api/actions/simulate") {
        const pool = url.searchParams.get("pool") || DEFAULT_SOL_USDC_ORCA;
        const depositUsd = Number(url.searchParams.get("deposit") || 10000);
        const rangePct = Number(url.searchParams.get("rangePct") || 10);
        const fullRange = url.searchParams.get("fullRange") === "1";
        const account = isValidSolanaAddress(url.searchParams.get("account") || "")
          ? url.searchParams.get("account")
          : DEMO_FEE_PAYER;

        const sim = await simulatePoolPosition({
          poolAddress: pool,
          depositUsd,
          rangePct,
          fullRange,
          timeframe: "hour",
          env,
        });
        const m = sim.replay.metrics;
        const rangeLabel = sim.pool.effectiveFullRange ? "FULL" : `+-${rangePct}%`;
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

        return jsonRes({
          ok: verified.simulation?.err === null,
          blinkUrl: `solana-action:${url.origin}/api/actions/lp-plan?pool=${encodeURIComponent(pool)}&deposit=${depositUsd}&rangePct=${rangePct}&fullRange=${sim.pool.effectiveFullRange ? 1 : 0}`,
          poolName: sim.pool.name,
          dexProgram: sim.pool.onchain.programLabel,
          ...verified,
        });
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
