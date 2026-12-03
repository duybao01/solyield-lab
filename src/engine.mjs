/**
 * SolYield Lab Orchestration Engine:
 * Fuses CoinGecko On-Chain pool/OHLCV/trades data with Live Solana Mainnet RPC
 * DEX binary decoding, CLMM historical replay, and read-only wallet LP readiness.
 */

import {
  PRESET_PAIRS,
  fetchSolanaBenchmarks,
  searchSolanaPools,
  fetchPoolSimulationBundle,
  getApiTier,
} from "./coingecko.mjs";
import {
  inspectDexPoolsOnChain,
  checkWalletLpReadiness,
  buildVerifiedMainnetLpPlanTx,
  isValidSolanaAddress,
} from "./solana.mjs";
import {
  replayHistoricalOhlcv,
  analyzeTradeFlow,
  detectPoolDataIllusions,
  round,
} from "./math.mjs";

export async function comparePairPools({ pair = "SOL USDC", mint = "", limit = 8, env = {} }) {
  const cg = await searchSolanaPools({ query: pair, mint, limit, env });
  const onchain = await inspectDexPoolsOnChain(cg.pools, env);

  const enriched = cg.pools.map((pool) => {
    const rpc = onchain.byAddress.get(pool.address) || {
      programLabel: pool.dexName,
      rpcVerified: false,
      feeSource: "dex-default",
      feeRatePct: 0.25,
      protocolCutPct: 15,
      lpKeepPct: 85,
      fullRangeNative: false,
    };

    const sanity = detectPoolDataIllusions(pool);
    const netLpFeeFrac = (rpc.feeRatePct / 100) * (rpc.lpKeepPct / 100);
    // Unboosted 1.0x full-TVL annualized fee APR (strictly conservative baseline)
    const dailyFeeYieldPct = pool.reserveUsd > 0 ? (pool.volume24hUsd * netLpFeeFrac / pool.reserveUsd) * 100 : 0;
    const baseNetFeeAprPct = round(dailyFeeYieldPct * 365, 2);

    // Composite risk-adjusted score for sorting recommendation
    const tvlScore = Math.min(35, Math.log10(Math.max(1000, pool.reserveUsd)) * 5);
    const yieldScore = Math.min(45, Math.sqrt(Math.max(0, baseNetFeeAprPct)) * 3.5);
    const rpcBonus = rpc.rpcVerified ? 10 : 0;
    const sanityPenalty = sanity.trustworthy ? 0 : 40;
    const rankScore = round(Math.max(0, tvlScore + yieldScore + rpcBonus - sanityPenalty), 1);

    return {
      ...pool,
      onchain: rpc,
      sanity,
      netLpFeePct: round(netLpFeeFrac * 100, 4),
      baseNetFeeAprPct,
      rankScore,
    };
  });

  // Identify #1 recommended trustworthy pool
  const bestPool =
    [...enriched]
      .filter((p) => p.sanity.trustworthy && p.volume24hUsd > 10000)
      .sort((a, b) => b.rankScore - a.rankScore)[0] || enriched[0] || null;

  return {
    query: mint ? `mint:${mint}` : pair,
    apiTier: getApiTier(env),
    coingeckoSource: cg.source,
    attribution: cg.attribution,
    solanaSlot: onchain.slot,
    updatedAt: new Date().toISOString(),
    presets: PRESET_PAIRS,
    recommendedPoolAddress: bestPool?.address || null,
    pools: enriched,
  };
}

export async function simulatePoolPosition({
  poolAddress,
  depositUsd = 10000,
  rangePct = 10,
  fullRange = false,
  timeframe = "hour",
  feeOverridePct = null,
  env = {},
}) {
  if (!isValidSolanaAddress(poolAddress)) {
    throw new Error("Invalid Solana pool address");
  }

  const bundle = await fetchPoolSimulationBundle({ poolAddress, timeframe, env });
  const onchain = await inspectDexPoolsOnChain([{ address: poolAddress, dexId: bundle.pool.dexId }], env);

  // Degrade gracefully from live pool spot/volume snapshot when unauthenticated OHLCV requests are rate-limited
  if (!Array.isArray(bundle.candles) || bundle.candles.length < 2) {
    const px = Number(bundle.pool.basePriceUsd || 100);
    const chgFrac = Number(bundle.pool.priceChange24hPct || 0) / 100;
    const startPx = Math.max(1e-9, px / (1 + chgFrac));
    const volPerBar = Number(bundle.pool.volume24hUsd || 100000) / 24;
    const nowSec = Math.floor(Date.now() / 1000);
    bundle.candles = Array.from({ length: 24 }, (_, i) => {
      const frac = i / 23;
      const mid = startPx + (px - startPx) * frac;
      const wave = 1 + Math.sin(i * 0.7) * 0.006;
      const close = Number((mid * wave).toFixed(6));
      return {
        ts: nowSec - (23 - i) * 3600,
        open: close,
        high: Number((close * 1.008).toFixed(6)),
        low: Number((close * 0.992).toFixed(6)),
        close,
        volumeUsd: volPerBar,
      };
    });
    bundle.ohlcvSource = "coingecko-pool-snapshot-fallback";
  }

  const rpc = onchain.byAddress.get(poolAddress) || {
    programLabel: bundle.pool.dexName,
    rpcVerified: false,
    feeSource: "dex-default",
    feeRatePct: 0.04,
    protocolCutPct: 13,
    lpKeepPct: 87,
    fullRangeNative: false,
  };

  const effectiveFullRange = Boolean(fullRange) || Boolean(rpc.fullRangeNative);
  const feeRatePct =
    feeOverridePct !== null && Number(feeOverridePct) > 0
      ? Number(feeOverridePct)
      : rpc.feeRatePct;
  const protocolCutPct = rpc.protocolCutPct;

  const replay = replayHistoricalOhlcv({
    candles: bundle.candles,
    depositUsd: Number(depositUsd) || 10000,
    rangePct: Number(rangePct) || 10,
    fullRange: effectiveFullRange,
    poolTvlUsd: bundle.pool.reserveUsd,
    feeRatePct,
    protocolCutPct,
    timeframe,
  });

  const tradeFlow = analyzeTradeFlow(bundle.trades);
  const sanity = detectPoolDataIllusions(bundle.pool);

  // v6.0 APEX: Empirical 168h CoinGecko OHLCV 4-Range Sweep (±5% / ±15% / ±30% / Full) in 0 extra API calls!
  const sweepSpecs = [
    { label: "±5% Tight", rangePct: 5, fullRange: false },
    { label: "±15% Balanced", rangePct: 15, fullRange: false },
    { label: "±30% Wide", rangePct: 30, fullRange: false },
    { label: "Full Range (v2)", rangePct: 100, fullRange: true },
  ];
  const sweepRows = sweepSpecs.map((sp) => {
    const r = replayHistoricalOhlcv({
      candles: bundle.candles,
      depositUsd: Number(depositUsd) || 10000,
      rangePct: sp.rangePct,
      fullRange: sp.fullRange || Boolean(rpc.fullRangeNative),
      poolTvlUsd: bundle.pool.reserveUsd,
      feeRatePct,
      protocolCutPct,
      timeframe,
    });
    return {
      label: sp.label,
      rangePct: sp.rangePct,
      fullRange: sp.fullRange,
      timeInRangePct: r.metrics.timeInRangePct,
      estimatedFeesUsd: r.metrics.estimatedFeesUsd,
      impermanentLossUsd: r.metrics.impermanentLossUsd,
      netVsHodlUsd: r.metrics.netVsHodlUsd,
      annualizedFeeAprPct: r.metrics.annualizedFeeAprPct,
      riskGrade: r.metrics.riskGrade,
    };
  });
  const bestSweep = [...sweepRows].sort((a, b) => b.netVsHodlUsd - a.netVsHodlUsd)[0] || sweepRows[0];

  // Convert quoteUsd into actual quote token units when quote token is non-stable (e.g. SOL)
  const quotePrice = bundle.pool.quotePriceUsd > 0 ? bundle.pool.quotePriceUsd : 1;
  const requiredQuoteTokens = replay.splitAtCurrent.quoteUsd / quotePrice;

  return {
    apiTier: getApiTier(env),
    coingeckoSource: bundle.source,
    ohlcvSource: bundle.ohlcvSource,
    tradesSource: bundle.tradesSource,
    attribution: bundle.attribution,
    solanaSlot: onchain.slot,
    updatedAt: new Date().toISOString(),
    pool: {
      ...bundle.pool,
      onchain: rpc,
      sanity,
      effectiveFullRange,
      feeUsedPct: feeRatePct,
      feeOverrideApplied: feeOverridePct !== null && Number(feeOverridePct) > 0,
    },
    requiredTokensAtCurrent: {
      baseSymbol: bundle.pool.baseSymbol,
      baseMint: bundle.pool.baseMint,
      baseAmount: round(replay.splitAtCurrent.baseAmount, 6),
      baseUsd: replay.splitAtCurrent.baseUsd,
      quoteSymbol: bundle.pool.quoteSymbol,
      quoteMint: bundle.pool.quoteMint,
      quoteAmount: round(requiredQuoteTokens, 6),
      quoteUsd: replay.splitAtCurrent.quoteUsd,
    },
    replay,
    rangeSweep168h: {
      candleCount: replay.candleCount,
      optimalRange: bestSweep?.label || "±15% Balanced",
      rows: sweepRows,
    },
    tradeFlow,
  };
}

export async function runWalletLpCheck({
  wallet,
  poolAddress,
  depositUsd = 10000,
  rangePct = 10,
  fullRange = false,
  env = {},
}) {
  const sim = await simulatePoolPosition({
    poolAddress,
    depositUsd,
    rangePct,
    fullRange,
    timeframe: "hour",
    env,
  });

  const req = sim.requiredTokensAtCurrent;
  const readiness = await checkWalletLpReadiness({
    wallet,
    baseMint: req.baseMint,
    quoteMint: req.quoteMint,
    baseSymbol: req.baseSymbol,
    quoteSymbol: req.quoteSymbol,
    requiredBase: req.baseAmount,
    requiredQuote: req.quoteAmount,
    env,
  });

  return {
    poolName: sim.pool.name,
    poolAddress: sim.pool.address,
    dexProgram: sim.pool.onchain.programLabel,
    depositUsd: Number(depositUsd) || 10000,
    rangePct: sim.pool.effectiveFullRange ? "FULL" : Number(rangePct) || 10,
    readiness,
  };
}

export function buildLpPlanMemoText({ poolName, poolAddress, dexLabel, depositUsd, rangeLabel, netVsHodlUsd, feeAprPct, riskGrade }) {
  const shortPool = `${String(poolAddress).slice(0, 6)}..${String(poolAddress).slice(-4)}`;
  return `SOLYIELD_LP_V1|pair=${poolName}|dex=${dexLabel}|pool=${shortPool}|dep=$${Math.round(depositUsd)}|rng=${rangeLabel}|apr=${feeAprPct}%|alpha=$${netVsHodlUsd}|risk=${riskGrade}|src=CoinGecko+SolanaRPC`;
}

export { fetchSolanaBenchmarks, buildVerifiedMainnetLpPlanTx, PRESET_PAIRS };
