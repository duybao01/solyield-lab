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
  fetchPoolTradeSignatures,
  findPresetPair,
  freezeOhlcvSnapshot,
  verifyFrozenOhlcvHash,
  getApiTier,
} from "./coingecko.mjs";
import {
  inspectDexPoolsOnChain,
  calibratePoolFeesFromFinalizedTx,
  DEX_PROGRAMS,
  RAYDIUM_CLMM_DISABLED_LP_MASK,
  RAYDIUM_CLMM_DISABLED_LP_REASON,
  checkWalletLpReadiness,
  buildVerifiedMainnetLpPlanTx,
  isValidSolanaAddress,
  base64ToBytes,
  decodeTradedEventBytes,
  decodeTradedEvents,
  calibrateOrcaTradedEvent,
  reconcileOrcaVaultDeltas,
  checkOrcaVaultDeltas,
  solanaRpc,
} from "./solana.mjs";
import {
  replayHistoricalOhlcv,
  analyzeTradeFlow,
  detectPoolDataIllusions,
  countDlmmBins,
  MIN_DLMM_BIN_ID,
  MAX_DLMM_BIN_ID,
  MAX_METEORA_DLMM_BINS,
  FULL_RANGE_ONLY_TICK_SPACING_THRESHOLD,
  ORCA_SPLASH_TICK_SPACING,
  ReplayBlockedError,
  round,
} from "./math.mjs";

const OWNERSHIP_DISCLOSURE = "Scores, rankings, breakeven fee thresholds, risk grades, and calibration metrics are computed by SolYield Lab, not CoinGecko API fields.";

export { ReplayBlockedError };

function isOrcaSplash(account) {
  return account.ownerProgram === DEX_PROGRAMS.ORCA_WHIRLPOOL && (account.isSplashPool === true ||
    account.tickSpacing === ORCA_SPLASH_TICK_SPACING);
}

function isOrcaFullRangeOnly(account) {
  return account.ownerProgram === DEX_PROGRAMS.ORCA_WHIRLPOOL &&
    account.tickSpacing >= FULL_RANGE_ONLY_TICK_SPACING_THRESHOLD;
}

function hasMatchingOnchainMints(rpc, pool) {
  return Array.isArray(rpc?.tokenMints) && rpc.tokenMints.length === 2 &&
    sameTokenPair(pool, { baseMint: rpc.tokenMints[0], quoteMint: rpc.tokenMints[1] });
}

function hasVerifiedOnchainFee(rpc) {
  return rpc?.rpcVerified === true && rpc.feeSource === "solana-rpc-onchain" && Number(rpc.feeRatePct) > 0 &&
    ((rpc.fullRangeNative === true && !isOrcaFullRangeOnly(rpc)) || (Array.isArray(rpc.decimals) && rpc.decimals.length === 2 &&
      rpc.decimals.every((decimal) => Number.isInteger(decimal) && decimal >= 0 && decimal <= 18)));
}

function isPoolCompatibleWithRange(pool, rangePct, fullRange) {
  const rpc = pool?.onchain;
  if (rpc?.ownerProgram === DEX_PROGRAMS.METEORA_DLMM) {
    const grid = poolPriceGrid(rpc, pool, pool.baseMint);
    if (fullRange || !grid || !Number.isInteger(rpc.binStep) || rpc.binStep <= 0) return false;
    const spot = pool.basePriceInQuote > 0 ? pool.basePriceInQuote : pool.basePriceUsd / pool.quotePriceUsd;
    const livePrice = onchainSpotPrice(rpc, grid);
    const bounds = { ...grid, poolMinBinId: rpc.minBinId, poolMaxBinId: rpc.maxBinId };
    try {
      return Number.isFinite(livePrice) && livePrice > 0 &&
        countDlmmBins(rangePct, rpc.binStep, { ...bounds, currentPrice: livePrice }) <= MAX_METEORA_DLMM_BINS &&
        (!(Number.isFinite(spot) && spot > 0) ||
          countDlmmBins(rangePct, rpc.binStep, { ...bounds, currentPrice: spot }) <= MAX_METEORA_DLMM_BINS);
    } catch (err) {
      if (err.code === "GRID_BOUNDS_EXCEEDED") return false;
      throw err;
    }
  }
  return true;
}

function rpcOutage() {
  return new ReplayBlockedError("SOLANA_RPC_UNAVAILABLE", "Solana Mainnet RPC endpoints are unavailable.", 503);
}

export async function comparePairPools({ pair = "SOL USDC", mint = "", limit = 8, rangePct = 10, fullRange = false, env = {} }) {
  const resultLimit = Number(limit);
  if (!Number.isInteger(resultLimit) || resultLimit < 1) throw new Error("Pool limit must be a positive integer");
  const candidateLimit = Math.min(20, Math.max(resultLimit * 2, 15));
  const cg = await searchSolanaPools({ query: pair, mint, limit: candidateLimit, env });
  const onchain = await inspectDexPoolsOnChain(cg.pools, env);
  const accounts = [...onchain.byAddress.values()];
  if ((onchain.slot === null && accounts.some((account) => account.rpcUnavailable)) ||
      (accounts.length && accounts.every((account) => account.rpcUnavailable))) throw rpcOutage();

  const enriched = [];
  const excludedPools = [];
  for (const pool of cg.pools) {
    const rpc = onchain.byAddress.get(pool.address);
    if (pool.volume24hUsd === null) {
      excludedPools.push({
        ...pool,
        onchain: rpc ?? null,
        rpcVerified: rpc?.rpcVerified ?? false,
        feeSource: rpc?.feeSource ?? "rpc-unavailable",
        feeRatePct: rpc?.feeRatePct ?? null,
        baseNetFeeAprPct: null,
        rankScore: null,
        code: "VOLUME_24H_UNAVAILABLE",
        excludedReason: "Missing 24h pool volume from CoinGecko",
      });
      continue;
    }
    const mintMismatch = rpc?.rpcVerified && !hasMatchingOnchainMints(rpc, pool);
    const verifiedFee = hasVerifiedOnchainFee(rpc);
    if (mintMismatch || !verifiedFee || !Number.isFinite(Number(pool.reserveUsd)) || Number(pool.reserveUsd) <= 0) {
      excludedPools.push({
        ...pool,
        onchain: rpc ?? null,
        rpcVerified: false,
        feeSource: mintMismatch ? "unverified-onchain-mint-mismatch" :
          verifiedFee ? "unverified-pool-tvl" : rpc?.feeSource ?? "rpc-unavailable",
        feeRatePct: null,
        baseNetFeeAprPct: null,
        rankScore: null,
        ...(mintMismatch ? { code: "ONCHAIN_MINT_MISMATCH" } : {}),
        excludedReason: mintMismatch ? "On-chain pool token mints do not match CoinGecko pool metadata" :
          rpc?.blockedReason || (verifiedFee
          ? "Positive live pool TVL is unavailable" : "On-chain binary fee verification failed"),
      });
      continue;
    }

    const sanity = detectPoolDataIllusions(pool);
    const netLpFeeFrac = (rpc.feeRatePct / 100) * (rpc.lpKeepPct / 100);
    // Unboosted 1x TVL pro-rata annualized fee APR estimate.
    const dailyFeeYieldPct = pool.reserveUsd > 0 ? (pool.volume24hUsd * netLpFeeFrac / pool.reserveUsd) * 100 : 0;
    const baseNetFeeAprPct = round(dailyFeeYieldPct * 365, 2);

    // Composite risk-adjusted score for sorting recommendation
    const tvlScore = Math.min(35, Math.log10(Math.max(1000, pool.reserveUsd)) * 5);
    const yieldScore = Math.min(45, Math.sqrt(Math.max(0, baseNetFeeAprPct)) * 3.5);
    const rpcBonus = rpc.rpcVerified ? 10 : 0;
    const sanityPenalty = sanity.trustworthy ? 0 : 40;
    const rankScore = round(Math.max(0, tvlScore + yieldScore + rpcBonus - sanityPenalty), 1);

    enriched.push({
      ...pool,
      onchain: rpc,
      sanity,
      netLpFeePct: round(netLpFeeFrac * 100, 4),
      baseNetFeeAprPct,
      rankScore,
    });
  }
  enriched.sort((a, b) => b.rankScore - a.rankScore);

  // Recommend a trustworthy pool that supports the requested range.
  const rankedPools = enriched.slice(0, resultLimit);
  const bestPool = rankedPools.find((p) => p.sanity.trustworthy && p.volume24hUsd > 10000 &&
    isPoolCompatibleWithRange(p, Number(rangePct), Boolean(fullRange))) ?? null;

  return {
    query: mint ? `mint:${mint}` : pair,
    apiTier: getApiTier(env),
    coingeckoSource: cg.source,
    attribution: cg.attribution,
    solanaSlot: onchain.slot,
    updatedAt: new Date().toISOString(),
    presets: PRESET_PAIRS,
    recommendedPoolAddress: bestPool?.address || null,
    pools: rankedPools,
    excludedPools,
    ownershipDisclosure: OWNERSHIP_DISCLOSURE,
  };
}

export async function calibratePoolFees({ poolAddress, onchainPool, candidateSignatures, env = {} }) {
  const hints = candidateSignatures ??
    await fetchPoolTradeSignatures({ poolAddress, env, limit: 12 }).catch(() => []);
  return calibratePoolFeesFromFinalizedTx({ poolAddress, onchainPool, candidateSignatures: hints, env });
}

export async function simulatePoolPosition(options) {
  return replayPoolPosition(options, await loadPoolReplayData(options));
}

async function loadPoolReplayData({
  poolAddress,
  timeframe = "hour",
  ohlcvToken,
  beforeTimestamp,
  windowStartTs,
  windowEndTs,
  env = {},
}) {
  if (!isValidSolanaAddress(poolAddress)) {
    throw new ReplayBlockedError("INVALID_POOL_ADDRESS", "Invalid Solana pool address", 422, { poolAddress });
  }
  poolAddress = poolAddress.trim();
  const onchain = await inspectDexPoolsOnChain([{ address: poolAddress }], env, { fresh: true, includeSpot: true });
  const rpc = onchain.byAddress.get(poolAddress);
  if (rpc?.rpcUnavailable) throw rpcOutage();
  if (!hasVerifiedOnchainFee(rpc)) {
    throw new ReplayBlockedError(
      "ONCHAIN_FEE_UNVERIFIED",
      "On-chain binary DEX fee decoding failed or pool program is unsupported; replay blocked (fail-closed).",
      422,
      { poolAddress, feeSource: rpc?.feeSource || "unavailable", programLabel: rpc?.programLabel ?? null,
        blockedReason: rpc?.blockedReason ?? null },
    );
  }

  const bundle = await fetchPoolSimulationBundle({ poolAddress, timeframe, ohlcvToken, beforeTimestamp, env }).catch((err) => {
    const code = ["COINGECKO_RATE_LIMITED", "POOL_METADATA_UNAVAILABLE", "POOL_PAIR_MISMATCH"].includes(err.code)
      ? err.code : "OHLCV_UNAVAILABLE";
    const status = code === "COINGECKO_RATE_LIMITED" ? 429 : code === "POOL_PAIR_MISMATCH" ? 422 : 503;
    throw new ReplayBlockedError(code, err.message, status, { poolAddress });
  });
  const { pool } = bundle;
  if (!hasMatchingOnchainMints(rpc, pool)) {
    throw new ReplayBlockedError("ONCHAIN_MINT_MISMATCH",
      "On-chain pool token mints do not match CoinGecko pool metadata.", 422, {
        poolAddress: pool.address, expectedMints: [pool.baseMint, pool.quoteMint], onchainMints: rpc.tokenMints ?? null,
      });
  }
  if (windowStartTs == null && windowEndTs == null && bundle.candles.length < 2) {
    throw new ReplayBlockedError(
      "OHLCV_UNAVAILABLE",
      "Real CoinGecko OHLCV candles are unavailable; synthetic fallback is disabled (fail-closed).",
      503,
      { poolAddress, ohlcvSource: bundle.ohlcvSource },
    );
  }
  if (!(bundle.pool?.reserveUsd > 0) || !Number.isFinite(bundle.pool.reserveUsd)) {
    throw new ReplayBlockedError("POOL_TVL_UNAVAILABLE", "Positive live pool TVL is required for replay (fail-closed).",
      422, { poolAddress });
  }
  const candles = bundle.candles.filter(([ts]) => ts >= (windowStartTs ?? 0) && ts <= (windowEndTs ?? Infinity));
  return { bundle, candles, rpc, solanaSlot: onchain.slot, poolAddress, priceTokenMint: ohlcvToken ?? bundle.pool.baseMint };
}

async function replayPoolPosition({
  depositUsd = 10000, rangePct = 10, fullRange = false, feeOverridePct = null, includeCalibration = true, env = {},
  windowStartTs, windowEndTs, maxSignatures,
}, { bundle, candles, rpc, solanaSlot, poolAddress, priceTokenMint }) {
  const frozenOhlcv = await freezeOhlcvSnapshot({ poolAddress, timeframe: bundle.timeframe,
    source: bundle.ohlcvSource, candles, fetchedAt: bundle.ohlcvFetchedAt });
  const effectiveFullRange = Boolean(fullRange) || Boolean(rpc.fullRangeNative);
  const isSplash = isOrcaSplash(rpc);
  const orcaFullRangeOnly = isOrcaFullRangeOnly(rpc);
  const feeRatePct = feeOverridePct === null ? rpc.feeRatePct : Number(feeOverridePct);
  const binStep = rpc.ownerProgram === DEX_PROGRAMS.METEORA_DLMM ? rpc.binStep : null;
  if (effectiveFullRange && binStep > 0) {
    throw new ReplayBlockedError("DLMM_FULL_RANGE_UNSUPPORTED",
      "Meteora DLMM uses discrete bins (max 1,400 bins) and does not support constant-product full range.", 422);
  }
  const grid = poolPriceGrid(rpc, bundle.pool, priceTokenMint);
  if ((!effectiveFullRange || orcaFullRangeOnly || rpc.spotPriceRaw > 0) && !grid) {
    throw new ReplayBlockedError("ONCHAIN_PRICE_GRID_UNVERIFIED",
      "On-chain mint order or decimals could not be verified for the pool price grid.", 422, { poolAddress });
  }
  const pricingModel = (isFull) => orcaFullRangeOnly ? (isSplash ? "orca-splash-full-range" : "orca-full-range-only") :
    isFull ? "amm-v2-constant-product" : binStep > 0 ? "meteora-dlmm-discrete-bins" : "clmm-continuous";
  const replayInputs = {
    depositUsd: Number(depositUsd),
    rangePct: Number(rangePct),
    fullRange: effectiveFullRange,
    poolTvlUsd: bundle.pool.reserveUsd,
    feeRatePct,
    protocolCutPct: rpc.protocolCutPct,
    timeframe: frozenOhlcv.timeframe,
    windowStartTs: windowStartTs ?? bundle.windowStartTs,
    windowEndTs: windowEndTs ?? bundle.windowEndTs,
    binStep,
    ...(binStep > 0 ? { poolMinBinId: rpc.minBinId, poolMaxBinId: rpc.maxBinId } : {}),
    tickSpacing: rpc.tickSpacing,
    pricingModel: pricingModel(effectiveFullRange),
    ...grid,
  };
  const reversed = priceTokenMint === bundle.pool.quoteMint;
  const currentSpot = livePoolSpot(rpc, bundle.pool, grid, reversed);
  const replay = replayHistoricalOhlcv({ candles: frozenOhlcv.candles, ...replayInputs, currentSpot });
  if (currentSpot === null) {
    replay.splitAtCurrent = null;
    replay.currentSpotSource = null;
    replay.currentSizingBlocked = {
      code: "LIVE_SPOT_UNAVAILABLE",
      message: "Live pool spot price is unavailable for wallet sizing.",
      details: {},
    };
  }

  const tradeFlow = analyzeTradeFlow(bundle.trades);
  const sanity = detectPoolDataIllusions(bundle.pool);

  const sweepSpecs = binStep > 0 ? [2, 5, 10, 15, 30]
    .map((width) => ({ label: `±${width}% DLMM`, rangePct: width, fullRange: false })) : rpc.fullRangeNative ? [
    { label: isSplash ? "Splash Full Range (±427,648 ticks)" :
      orcaFullRangeOnly ? "Orca Full Range" : "Full Range (v2 Constant-Product)", rangePct: 100, fullRange: true },
  ] : [
    { label: "±5% Tight", rangePct: 5, fullRange: false },
    { label: "±15% Balanced", rangePct: 15, fullRange: false },
    { label: "±30% Wide", rangePct: 30, fullRange: false },
    { label: "Full Range (v2)", rangePct: 100, fullRange: true },
  ];
  const sweepRows = sweepSpecs.flatMap((sp) => {
    let r;
    try {
      r = rpc.fullRangeNative ? replay : replayHistoricalOhlcv({
        ...replayInputs,
        candles: frozenOhlcv.candles,
        rangePct: sp.fullRange ? replayInputs.rangePct : sp.rangePct,
        fullRange: sp.fullRange,
        pricingModel: pricingModel(sp.fullRange),
      });
    } catch (error) {
      // Omit optional widths outside the protocol grid while keeping the requested replay.
      if (error instanceof ReplayBlockedError &&
          ["GRID_BOUNDS_EXCEEDED", "DLMM_BIN_LIMIT_EXCEEDED"].includes(error.code)) return [];
      throw error;
    }
    return [{
      label: sp.label,
      rangePct: sp.rangePct,
      fullRange: sp.fullRange,
      timeInRangePct: r.metrics.timeInRangePct,
      estimatedFeesUsd: r.metrics.estimatedFeesUsd,
      impermanentLossUsd: r.metrics.impermanentLossUsd,
      netVsHodlUsd: r.metrics.netVsHodlUsd,
      annualizedFeeAprPct: r.metrics.annualizedFeeAprPct,
      riskGrade: r.metrics.riskGrade,
    }];
  });
  const [bestSweep] = [...sweepRows].sort((a, b) => b.netVsHodlUsd - a.netVsHodlUsd);

  const candidateSignatures = [...new Set((bundle.trades || []).map((trade) => trade?.attributes?.tx_hash).filter(Boolean))];
  const calibration = includeCalibration && rpc.ownerProgram === DEX_PROGRAMS.ORCA_WHIRLPOOL
    ? await calibratePoolFeesFromFinalizedTx({ poolAddress, onchainPool: rpc, candidateSignatures, env, maxSignatures })
    : null;

  return {
    apiTier: getApiTier(env),
    coingeckoSource: bundle.source,
    ohlcvSource: bundle.ohlcvSource,
    ratioOhlcvSource: bundle.ratioOhlcvSource,
    tradesSource: bundle.tradesSource,
    tradesError: bundle.tradesError,
    attribution: bundle.attribution,
    ownershipDisclosure: OWNERSHIP_DISCLOSURE,
    priceTokenMint,
    solanaSlot,
    updatedAt: new Date().toISOString(),
    pool: {
      ...bundle.pool,
      onchain: rpc,
      sanity,
      effectiveFullRange,
      feeUsedPct: feeRatePct,
      feeOverrideApplied: feeOverridePct !== null,
    },
    currentSpotUnavailable: currentSpot === null,
    currentSizingBlocked: replay.currentSizingBlocked,
    requiredTokensAtCurrent: replay.splitAtCurrent === null ? null : {
      baseSymbol: reversed ? bundle.pool.quoteSymbol : bundle.pool.baseSymbol,
      baseMint: reversed ? bundle.pool.quoteMint : bundle.pool.baseMint,
      baseAmount: replay.splitAtCurrent.baseAmount,
      baseUsd: replay.splitAtCurrent.baseUsd,
      quoteSymbol: reversed ? bundle.pool.baseSymbol : bundle.pool.quoteSymbol,
      quoteMint: reversed ? bundle.pool.baseMint : bundle.pool.quoteMint,
      quoteAmount: replay.splitAtCurrent.quoteAmount,
      quoteUsd: replay.splitAtCurrent.quoteUsd,
    },
    replay,
    replayInputs,
    frozenOhlcv,
    breakevenFeeVsIl: replay.breakevenFeeVsIl,
    calibration,
    rangeSweep168h: {
      candleCount: replay.candleCount,
      optimalRange: bestSweep?.label ?? null,
      ...(binStep > 0 ? {
        modelNote: `Meteora DLMM sweep uses discrete bins (binStep=${binStep} bps, protocol max 1,400 bins; v2 full-range N/A).`,
      } : rpc.fullRangeNative ? {
        modelNote: orcaFullRangeOnly ? "This Orca Whirlpool supports native full-range liquidity only." :
          "Constant-product AMM v4 only supports native full-range liquidity; concentrated width sweep is N/A.",
      } : {}),
      rows: sweepRows,
    },
    tradeFlow,
  };
}

function sameTokenPair(a, b) {
  return Boolean(a.baseMint && a.quoteMint && a.baseMint !== a.quoteMint) && (
    (a.baseMint === b.baseMint && a.quoteMint === b.quoteMint) ||
    (a.baseMint === b.quoteMint && a.quoteMint === b.baseMint)
  );
}

function poolPriceGrid(account, pool, priceTokenMint) {
  const { tokenMintA, tokenMintB, decimals } = account;
  if (!sameTokenPair(pool, { baseMint: tokenMintA, quoteMint: tokenMintB }) ||
      (priceTokenMint !== tokenMintA && priceTokenMint !== tokenMintB) ||
      !Array.isArray(decimals) || decimals.length !== 2 ||
      !decimals.every((dec) => Number.isInteger(dec) && dec >= 0 && dec <= 18)) return null;
  const [decA, decB] = decimals;
  return { priceDecimalShift: decB - decA, poolOrderReversed: priceTokenMint === tokenMintB };
}

function onchainSpotPrice(rpc, { priceDecimalShift, poolOrderReversed }) {
  const nativeUi = rpc.spotPriceRaw / 10 ** priceDecimalShift;
  return poolOrderReversed ? 1 / nativeUi : nativeUi;
}

function livePoolSpot(rpc, pool, grid, reversed) {
  if (rpc.ownerProgram === DEX_PROGRAMS.RAYDIUM_AMM_V4) {
    if (!grid || !(rpc.spotPriceRaw > 0)) return null;
    // Anchor the CoinGecko quote token in USD in either replay orientation.
    const price = onchainSpotPrice(rpc, { ...grid, poolOrderReversed: grid.poolOrderReversed !== reversed });
    const quotePriceUsd = pool.quotePriceUsd > 0 ? pool.quotePriceUsd : pool.basePriceUsd / price;
    const basePriceUsd = price * quotePriceUsd;
    if (![price, quotePriceUsd, basePriceUsd].every((value) => Number.isFinite(value) && value > 0)) return null;
    return reversed ? { price: 1 / price, basePriceUsd: quotePriceUsd, quotePriceUsd: basePriceUsd }
      : { price, basePriceUsd, quotePriceUsd };
  }
  const baseUsd = reversed ? pool.quotePriceUsd : pool.basePriceUsd;
  const quoteUsd = reversed ? pool.basePriceUsd : pool.quotePriceUsd;
  const hasOnchainSpot = grid && rpc.spotPriceRaw > 0;
  const positive = (value) => Number.isFinite(value) && value > 0;
  const hasBaseUsd = positive(baseUsd);
  const hasQuoteUsd = positive(quoteUsd);
  if (!hasBaseUsd && !hasQuoteUsd) return null;
  let price;
  if (hasOnchainSpot) {
    price = onchainSpotPrice(rpc, grid);
  } else if (hasBaseUsd && hasQuoteUsd) {
    price = baseUsd / quoteUsd;
  } else if (reversed && positive(pool.quotePriceBase)) {
    price = pool.quotePriceBase;
  } else if (positive(pool.basePriceQuote)) {
    price = reversed ? 1 / pool.basePriceQuote : pool.basePriceQuote;
  } else {
    return null;
  }
  const quotePriceUsd = hasQuoteUsd ? quoteUsd : baseUsd / price;
  const basePriceUsd = hasOnchainSpot || !hasBaseUsd ? price * quotePriceUsd : baseUsd;
  return [price, basePriceUsd, quotePriceUsd].every(positive) ? { price, basePriceUsd, quotePriceUsd } : null;
}

function compareReplayMetrics(addressA, a, addressB, b, sanityA, sanityB) {
  const beA = a.breakevenFeeVsIl;
  const beB = b.breakevenFeeVsIl;
  const winner = (diff) => diff > 0 ? addressA : diff < 0 ? addressB : null;
  const netVsHodlDiffUsd = round(a.netVsHodlUsd - b.netVsHodlUsd, 2);
  const breakevenCoverageDiff = beA.feeCoverageRatio === null || beB.feeCoverageRatio === null
    ? null : round(beA.feeCoverageRatio - beB.feeCoverageRatio, 3);
  return {
    winnerByNetVsHodl: winner(netVsHodlDiffUsd),
    winnerByBreakevenCoverage: winner(breakevenCoverageDiff),
    netVsHodlDiffUsd,
    feeDiffUsd: round(a.estimatedFeesUsd - b.estimatedFeesUsd, 2),
    ilDiffUsd: round(beA.realizedIlAbsUsd - beB.realizedIlAbsUsd, 2),
    breakevenCoverageDiff,
    breakevenRequiredAprDiffPct: round(beA.requiredAnnualizedFeeAprToBreakEvenPct - beB.requiredAnnualizedFeeAprToBreakEvenPct, 3),
    ...(sanityA?.trustworthy === false || sanityB?.trustworthy === false ? {
      poolATrustworthy: sanityA.trustworthy,
      poolBTrustworthy: sanityB.trustworthy,
      poolAFlags: sanityA.flags,
      poolBFlags: sanityB.flags,
      flaggedPoolWarning: "One or both pools failed market-data sanity checks.",
    } : {}),
  };
}

export async function compareTwoPoolsHeadToHead({
  pair = "SOL USDC",
  mint = "",
  poolAAddress = "",
  poolBAddress = "",
  depositUsd = 10000,
  rangePct = 10,
  fullRange = false,
  timeframe = "hour",
  env = {},
} = {}) {
  let addressA = poolAAddress.trim();
  let addressB = poolBAddress.trim();
  let priceTokenMint;
  if (!addressA || !addressB) {
    const { pools } = await comparePairPools({ pair, mint, limit: 20, rangePct, fullRange, env });
    const safePools = pools.filter((p) =>
      p.sanity.trustworthy === true && p.volume24hUsd > 10000 && isPoolCompatibleWithRange(p, Number(rangePct), Boolean(fullRange)));
    const comparable = (pool, peer) => pool.address !== peer.address && sameTokenPair(pool, peer) &&
      (Boolean(fullRange) || pool.onchain.fullRangeNative === peer.onchain.fullRangeNative);
    const first = safePools.find((pool) => safePools.some((peer) => comparable(pool, peer)));
    const peers = first ? safePools.filter((pool) => comparable(first, pool)) : [];
    const second = peers.find((pool) => pool.onchain.ownerProgram !== first.onchain.ownerProgram) ?? peers[0];
    if (!first || !second) {
      throw new ReplayBlockedError("INSUFFICIENT_TRUSTWORTHY_POOLS",
        "Two trustworthy on-chain fee-verified pools for the same pair with over $10,000 in daily volume are required.",
        422, { pair, trustworthyPoolCount: safePools.length });
    }
    addressA = first.address;
    addressB = second.address;
    priceTokenMint = mint ? first.baseMint : findPresetPair(pair)?.baseMint ?? first.baseMint;
  }
  if (addressA === addressB) {
    throw new ReplayBlockedError("DUPLICATE_POOL_ADDRESS", "Head-to-head replay requires two distinct pool addresses.", 422,
      { poolAddress: addressA });
  }

  const candleSec = timeframe === "day" ? 86400 : 3600;
  const maxBars = timeframe === "day" ? 30 : 168;
  const currentBarStartTs = Math.floor(Date.now() / 1000 / candleSec) * candleSec;
  const windowEndTs = currentBarStartTs - candleSec;
  const beforeTimestamp = currentBarStartTs - 1;
  const windowStartTs = windowEndTs - (maxBars - 1) * candleSec;
  const settings = { depositUsd: Number(depositUsd), rangePct: Number(rangePct), fullRange: Boolean(fullRange),
    timeframe: timeframe === "day" ? "day" : "hour", windowStartTs, windowEndTs, beforeTimestamp };
  const dataA = await loadPoolReplayData({ ...settings, poolAddress: addressA, ohlcvToken: priceTokenMint, env });
  const dataB = await loadPoolReplayData({ ...settings, poolAddress: addressB, ohlcvToken: dataA.priceTokenMint, env });
  if (!sameTokenPair(dataA.bundle.pool, dataB.bundle.pool)) {
    throw new ReplayBlockedError("POOL_PAIR_MISMATCH", "Both pools must contain the same two token mints.", 422,
      { poolAAddress: addressA, poolBAddress: addressB });
  }
  if (!settings.fullRange && dataA.rpc.fullRangeNative !== dataB.rpc.fullRangeNative) {
    throw new ReplayBlockedError("INCOMPATIBLE_HEAD_TO_HEAD_RANGE",
      "Both pools must support the same range. Select full range to include a native full-range pool.", 422);
  }
  settings.fullRange ||= dataA.rpc.fullRangeNative;

  const barsA = dataA.candles.filter(([ts]) => ts % candleSec === 0);
  const barsB = dataB.candles.filter(([ts]) => ts % candleSec === 0);
  const byTimestampB = new Map(barsB.map((row) => [row[0], row]));
  const commonA = barsA.filter(([ts]) => byTimestampB.has(ts));
  const commonB = commonA.map(([ts]) => byTimestampB.get(ts));
  const windowCoverageRatio = { poolA: round(barsA.length / maxBars, 4), poolB: round(barsB.length / maxBars, 4),
    shared: round(commonA.length / maxBars, 4) };
  if (commonA.length < 2 || windowCoverageRatio.shared < 0.5) {
    throw new ReplayBlockedError("INSUFFICIENT_OVERLAPPING_WINDOW", "At least half the closed candle timestamps must be shared by both pools.",
      422, { windowStartTs, windowEndTs, windowCoverageRatio });
  }
  const [poolA, poolB] = await Promise.all([
    replayPoolPosition({ ...settings, env, maxSignatures: 4 }, { ...dataA, candles: commonA }),
    replayPoolPosition({ ...settings, env, maxSignatures: 4 }, { ...dataB, candles: commonB }),
  ]);

  const { baseMint, baseSymbol, quoteSymbol } = poolA.pool;
  return {
    pair: poolA.priceTokenMint === baseMint ? `${baseSymbol} / ${quoteSymbol}` : `${quoteSymbol} / ${baseSymbol}`,
    settings: { ...settings, commonStartTs: commonA[0][0], commonEndTs: commonA.at(-1)[0], windowCoverageRatio },
    priceTokenMint: poolA.priceTokenMint,
    poolA,
    poolB,
    attribution: poolA.attribution,
    ownershipDisclosure: OWNERSHIP_DISCLOSURE,
    comparison: compareReplayMetrics(addressA, poolA.replay.metrics, addressB, poolB.replay.metrics,
      poolA.pool.sanity, poolB.pool.sanity),
  };
}

// These checks also run in Workers, where Node's assert module is unavailable.
function assertAudit(condition, field) {
  if (!condition) throw new Error(`Audit verification failed: ${field}`);
}

function assertAuditEqual(actual, expected, field) {
  if (actual === expected) return;
  assertAudit(actual !== null && expected !== null && typeof actual === "object" && typeof expected === "object" &&
    Array.isArray(actual) === Array.isArray(expected), field);
  const keys = Object.keys(actual);
  assertAudit(keys.length === Object.keys(expected).length, field);
  for (const key of keys) {
    assertAudit(Object.hasOwn(expected, key), `${field}.${key}`);
    assertAuditEqual(actual[key], expected[key], `${field}.${key}`);
  }
}

function assertOrcaCalibrationScope(proof) {
  assertAudit(proof?.verified === true && proof.calibrationScope === "fixed-fee-single-tick-step" &&
    proof.allEventsSingleTickStep === true, "mandatory fixed-fee single-tick-step Orca calibration");
}

function verifyRecordedCalibration(p) {
  const proof = p.finalizedTxCalibration;
  if (p.onchain.ownerProgram === DEX_PROGRAMS.ORCA_WHIRLPOOL) assertOrcaCalibrationScope(proof);
  if (!proof) return;
  if (proof.verified === false && proof.events === undefined && proof.signature === undefined) return;
  assertAudit(proof.verified === true && proof.vaultDeltaVerified === true && proof.allEventsExactMatch === true &&
    proof.exactIntegerMatch === true && Array.isArray(proof.events) && proof.events.length > 0 &&
    proof.poolAddress === p.poolAddress && proof.commitment === "finalized" &&
    /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(proof.signature) && Number.isSafeInteger(proof.slot) && proof.slot > 0,
  "finalizedTxCalibration summary");
  const account = p.onchain;
  assertAudit(account.ownerProgram === DEX_PROGRAMS.ORCA_WHIRLPOOL && proof.ownerProgram === account.ownerProgram &&
    Number.isSafeInteger(account.slot) && account.slot > 0 && Number.isInteger(account.tickSpacing) &&
    account.tickSpacing > 0 && account.tickSpacing <= 65_535 && account.adaptiveFee !== true &&
    (account.feeTierIndex == null || account.feeTierIndex === account.tickSpacing),
  "Orca pool state");
  for (const key of ["feeRateRaw", "protocolFeeRateRaw"]) assertAuditEqual(proof[key], account[key], key);
  assertAudit(Number.isInteger(proof.feeRateRaw) && proof.feeRateRaw > 0 && proof.feeRateRaw <= 65_535 &&
    Number.isInteger(proof.protocolFeeRateRaw) && proof.protocolFeeRateRaw >= 0 && proof.protocolFeeRateRaw <= 10_000,
  "Orca raw fee rates");
  const rawFeePct = Number((proof.feeRateRaw / 10_000).toFixed(4));
  const rawProtoPct = Number((proof.protocolFeeRateRaw / 100).toFixed(2));
  assertAuditEqual(account.feeRatePct, rawFeePct, "Orca on-chain feeRatePct from feeRateRaw");
  assertAuditEqual(account.protocolCutPct, rawProtoPct, "Orca on-chain protocolCutPct from protocolFeeRateRaw");
  assertAuditEqual(p.replayInputs.feeRatePct, rawFeePct, "Orca replay feeRatePct from feeRateRaw");
  assertAuditEqual(p.replayInputs.protocolCutPct, rawProtoPct, "Orca replay protocolCutPct from protocolFeeRateRaw");
  assertAuditEqual(proof.poolStateSlot, account.slot, "poolStateSlot");
  assertAuditEqual(proof.slotDelta, Math.abs(account.slot - proof.slot), "slotDelta");

  const decoded = proof.events.map((record, i) => {
    assertAudit(Number.isSafeInteger(record.logIndex) && record.logIndex >= 0 &&
      (i === 0 || record.logIndex > proof.events[i - 1].logIndex), "Orca event log indices");
    const event = decodeTradedEventBytes(base64ToBytes(record.tradedEventDataBase64));
    assertAudit(event?.whirlpool === p.poolAddress, "Orca Traded event pool");
    const indexedEvent = { ...event, logIndex: record.logIndex };
    const recalculated = calibrateOrcaTradedEvent(indexedEvent, account);
    assertAudit(record.singleTickStep === true && recalculated.singleTickStep === true, "Orca event singleTickStep");
    assertAudit(recalculated.exactIntegerMatch === true, "Orca event exactIntegerMatch");
    assertAuditEqual(record, recalculated, `events[${i}]`);
    return indexedEvent;
  });

  const [first] = proof.events;
  for (const key of Object.keys(first)) assertAuditEqual(proof[key], first[key], `first event summary.${key}`);
  assertAuditEqual(proof.eventLogIndex, first.logIndex, "eventLogIndex");
  assertAuditEqual(proof.direction, first.aToB ? "A_TO_B" : "B_TO_A", "direction");
  assertAuditEqual(proof.inputMint, first.aToB ? account.tokenMintA : account.tokenMintB, "inputMint");
  assertAuditEqual(proof.outputMint, first.aToB ? account.tokenMintB : account.tokenMintA, "outputMint");

  const vault = proof.vaultBalanceCheck;
  assertAudit(vault?.vaultDeltaVerified === true &&
    [vault.observedDeltaARaw, vault.observedDeltaBRaw].every((value) => typeof value === "string" && /^-?\d+$/.test(value)),
  "vaultBalanceCheck");
  const recalculated = reconcileOrcaVaultDeltas(account, decoded, BigInt(vault.observedDeltaARaw), BigInt(vault.observedDeltaBRaw));
  assertAudit(recalculated.vaultDeltaVerified === true, "vault deltas reconcile");
  assertAuditEqual(vault, recalculated, "vaultBalanceCheck");
}

function canonicalJson(value) {
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  if (value !== null && typeof value === "object") {
    return "{" + Object.keys(value).sort().map((key) => JSON.stringify(key) + ":" + canonicalJson(value[key])).join(",") + "}";
  }
  assertAudit(value === null || typeof value === "string" || typeof value === "boolean" || Number.isFinite(value),
    "canonical JSON value");
  return JSON.stringify(value);
}

async function hashAuditBundle({ schemaVersion, network, ownershipDisclosure, attribution, settings, comparison, pools }) {
  const payload = canonicalJson({ schemaVersion, network, ownershipDisclosure, attribution, settings, comparison, pools });
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function latestSnapshotTime(pools) {
  return pools.map((pool) => pool.frozenOhlcv.fetchedAt).sort().at(-1);
}

function verifyAuditReplayInputs(p, account) {
  const inputs = p.replayInputs;
  const { fullRange, pricingModel } = inputs;
  assertAudit(isValidSolanaAddress(p.priceTokenMint) &&
    (p.priceTokenMint === account.tokenMintA || p.priceTokenMint === account.tokenMintB), "priceTokenMint must match an on-chain pool mint");
  assertAudit(p.feeOverrideApplied !== true, "feeOverrideApplied");
  assertAuditEqual(inputs.feeRatePct, account.feeRatePct, "replay feeRatePct");
  assertAuditEqual(inputs.protocolCutPct, account.protocolCutPct, "replay protocolCutPct");
  assertAudit(typeof fullRange === "boolean" && inputs.customMinPrice == null && inputs.customMaxPrice == null,
    "replay range");
  assertAudit(!Object.hasOwn(inputs, "currentSpot"), "historical replay inputs");
  assertAudit(!account.fullRangeNative || fullRange, "replay native full range");
  const orcaFullRangeOnly = isOrcaFullRangeOnly(account);
  const { ownerProgram, status, spotPriceRaw, sqrtPriceX64 } = account;
  if (account.ownerProgram === DEX_PROGRAMS.RAYDIUM_AMM_V4) {
    assertAudit(status === "1" || status === "6", "Raydium AMM v4 on-chain status");
    assertAudit(fullRange && pricingModel === "amm-v2-constant-product", "Raydium AMM v4 pricingModel");
    return;
  }
  if (ownerProgram === DEX_PROGRAMS.RAYDIUM_CLMM || ownerProgram === DEX_PROGRAMS.ORCA_WHIRLPOOL) {
    if (ownerProgram === DEX_PROGRAMS.RAYDIUM_CLMM) {
      assertAudit(Number.isInteger(status) && status >= 0 && status <= 255 &&
        (status & RAYDIUM_CLMM_DISABLED_LP_MASK) === 0,
      `Raydium CLMM on-chain status: ${RAYDIUM_CLMM_DISABLED_LP_REASON}`);
    } else if (Object.hasOwn(account, "status")) {
      assertAudit(status === 0, "Orca Whirlpool on-chain status");
    }
    assertAudit(typeof sqrtPriceX64 === "string" && /^\d+$/.test(sqrtPriceX64) && BigInt(sqrtPriceX64) > 0n,
      "on-chain sqrtPriceX64");
    const expected = (Number(BigInt(sqrtPriceX64)) / 2 ** 64) ** 2;
    assertAudit(Number.isFinite(spotPriceRaw) && spotPriceRaw > 0 && Math.abs(spotPriceRaw - expected) / spotPriceRaw <= 1e-9,
      "on-chain spotPriceRaw");
  }
  if (orcaFullRangeOnly) {
    const isSplash = isOrcaSplash(account);
    const expectedModel = isSplash ? "orca-splash-full-range" : "orca-full-range-only";
    assertAudit(fullRange && account.fullRangeNative === true && pricingModel === expectedModel &&
      account.feeTierIndex === account.tickSpacing && inputs.tickSpacing === account.tickSpacing,
    isSplash ? "Orca Splash pricingModel and tickSpacing" : "Orca full-range-only pricingModel and tickSpacing");
  } else if (account.ownerProgram === DEX_PROGRAMS.METEORA_DLMM) {
    assertAudit(status === 0, "Meteora DLMM on-chain status");
    assertAudit(!fullRange && pricingModel === "meteora-dlmm-discrete-bins" &&
      inputs.binStep === account.binStep, "Meteora DLMM pricingModel and binStep");
    const { minBinId, maxBinId, activeId } = account;
    assertAudit([minBinId, maxBinId, activeId].every(Number.isSafeInteger) &&
      minBinId >= MIN_DLMM_BIN_ID && maxBinId <= MAX_DLMM_BIN_ID && minBinId < maxBinId &&
      activeId >= minBinId && activeId <= maxBinId, "Meteora DLMM on-chain bin bounds");
    const expected = Math.pow(1 + account.binStep / 10_000, activeId);
    assertAudit(Number.isFinite(spotPriceRaw) && spotPriceRaw > 0 && Math.abs(spotPriceRaw - expected) / expected <= 1e-9,
      "Meteora DLMM on-chain spotPriceRaw");
    assertAuditEqual(inputs.poolMinBinId, minBinId, "Meteora DLMM replay poolMinBinId");
    assertAuditEqual(inputs.poolMaxBinId, maxBinId, "Meteora DLMM replay poolMaxBinId");
  } else {
    assertAudit(account.ownerProgram === DEX_PROGRAMS.ORCA_WHIRLPOOL || account.ownerProgram === DEX_PROGRAMS.RAYDIUM_CLMM,
      "supported ownerProgram");
    assertAudit(pricingModel === (fullRange ? "amm-v2-constant-product" : "clmm-continuous") &&
      (fullRange || (Number.isInteger(account.tickSpacing) && account.tickSpacing > 0 &&
        inputs.tickSpacing === account.tickSpacing)), "CLMM pricingModel and tickSpacing");
  }
  if (!fullRange || orcaFullRangeOnly) {
    const grid = poolPriceGrid(account, p, p.priceTokenMint);
    assertAudit(grid && inputs.priceDecimalShift === grid.priceDecimalShift &&
      inputs.poolOrderReversed === grid.poolOrderReversed, "replay on-chain price grid");
  }
}

export async function verifyAuditBundleOffline(audit) {
  assertAudit(audit?.schemaVersion === "1.0.0" && audit.network === "solana-mainnet-beta" &&
    audit.attribution === "Data provided by CoinGecko" &&
    typeof audit.ownershipDisclosure === "string" && audit.ownershipDisclosure.trim().length > 0, "top-level schema");
  const { settings } = audit;
  assertAudit(Object.hasOwn(audit, "settings") && settings !== null && typeof settings === "object" &&
    [Object.prototype, null].includes(Object.getPrototypeOf(settings)), "audit settings");
  assertAudit(Array.isArray(audit.pools) && [1, 2].includes(audit.pools.length), "pool count");
  assertAudit(audit.pools.length === 1 ? audit.comparison === null :
    audit.comparison !== null && typeof audit.comparison === "object" && !Array.isArray(audit.comparison), "comparison schema");
  assertAuditEqual(Object.keys(audit).sort(), [
    "attribution", "bundleSha256", "comparison", "generatedAt", "network", "ownershipDisclosure", "pools",
    "schemaVersion", "settings", "verification",
  ], "top-level keys");
  assertAudit(typeof audit.bundleSha256 === "string" && /^[0-9a-f]{64}$/.test(audit.bundleSha256) &&
    await hashAuditBundle(audit) === audit.bundleSha256, "bundleSha256");
  assertAuditEqual(audit.verification, AUDIT_VERIFICATION, "verification instructions");
  const nowMs = Date.now();
  const generatedAtMs = Date.parse(audit.generatedAt);
  assertAudit(typeof audit.generatedAt === "string" && Number.isFinite(generatedAtMs) &&
    generatedAtMs <= nowMs, "generatedAt");
  const headToHead = audit.pools.length === 2;
  const { timeframe, windowStartTs, windowEndTs, beforeTimestamp, windowCoverageRatio } = settings;
  const candleSec = timeframe === "day" ? 86400 : 3600;
  const maxBars = timeframe === "day" ? 30 : 168;
  assertAudit(["hour", "day"].includes(timeframe) &&
    ["windowStartTs", "windowEndTs", "beforeTimestamp"].every((key) =>
      Object.hasOwn(settings, key) && Number.isSafeInteger(settings[key])) &&
    windowStartTs <= windowEndTs && windowEndTs <= beforeTimestamp, "window settings");
  const windowSpan = windowEndTs - windowStartTs;
  assertAudit(windowStartTs % candleSec === 0 && windowEndTs % candleSec === 0 &&
    windowSpan === (maxBars - 1) * candleSec, "window settings must describe a full replay window");
  if (headToHead) {
    assertAudit(beforeTimestamp === windowEndTs + candleSec - 1, "window settings");
    assertAudit(Object.hasOwn(settings, "windowCoverageRatio") && windowCoverageRatio !== null &&
      typeof windowCoverageRatio === "object" && !Array.isArray(windowCoverageRatio), "windowCoverageRatio");
  }
  const pools = [];
  for (const p of audit.pools) {
    assertAudit(isValidSolanaAddress(p.poolAddress) && p.poolAddress === p.frozenOhlcv?.poolAddress &&
      p.replayInputs?.timeframe === p.frozenOhlcv.timeframe && hasVerifiedOnchainFee(p.onchain), "pool identity and fee source");
    for (const key of ["depositUsd", "rangePct", "fullRange", "timeframe"]) {
      assertAudit(Object.hasOwn(settings, key) && p.replayInputs[key] === settings[key],
        `${headToHead ? "comparison" : "replay"} settings.${key}`);
    }
    for (const key of ["windowStartTs", "windowEndTs"]) {
      assertAudit(Object.hasOwn(p.replayInputs, key) && p.replayInputs[key] === settings[key], `replay settings.${key}`);
    }
    verifyAuditReplayInputs(p, p.onchain);
    assertAudit(Array.isArray(p.frozenOhlcv.candles) &&
      p.frozenOhlcv.candles.every((c) => Array.isArray(c) && c.length === 10),
      "Audit bundle requires 10-field dual-currency OHLCV candles with verified USD valuation");
    const snapshot = await verifyFrozenOhlcvHash(p.frozenOhlcv);
    assertAudit(snapshot.valid, "verifyFrozenOhlcvHash");
    const fetchedAtMs = Date.parse(p.frozenOhlcv.fetchedAt);
    assertAudit(typeof p.frozenOhlcv.fetchedAt === "string" && Number.isFinite(fetchedAtMs) &&
      fetchedAtMs <= nowMs && fetchedAtMs <= generatedAtMs, "frozenOhlcv.fetchedAt");
    const maxVerifiedClosedSec = Math.floor(fetchedAtMs / 1000);
    assertAudit(p.frozenOhlcv.candles.every(([ts]) => Number.isInteger(ts) && ts % candleSec === 0 &&
      ts >= windowStartTs && ts <= windowEndTs), "window candle timestamps");
    assertAudit(p.frozenOhlcv.candles.every(([ts]) => ts + candleSec <= maxVerifiedClosedSec),
      "frozenOhlcv candle timestamps must be closed");
    assertAudit(windowEndTs + candleSec <= maxVerifiedClosedSec && beforeTimestamp <= maxVerifiedClosedSec,
      "window settings must describe a closed window");
    verifyRecordedCalibration(p);
    const replay = replayHistoricalOhlcv({ ...p.replayInputs, candles: p.frozenOhlcv.candles });
    assertAuditEqual(replay.breakevenFeeVsIl, p.breakevenFeeVsIl, "breakevenFeeVsIl");
    assertAuditEqual(replay.metrics.netVsHodlUsd, p.netVsHodlUsd, "netVsHodlUsd");
    pools.push({ poolAddress: p.poolAddress, sha256: snapshot.computedSha256, metrics: replay.metrics });
  }
  assertAuditEqual(audit.generatedAt, latestSnapshotTime(audit.pools), "generatedAt");
  if (headToHead) {
    assertAudit(pools[0].poolAddress !== pools[1].poolAddress, "comparison pool identities");
    const [poolA, poolB] = audit.pools;
    assertAudit(sameTokenPair(poolA, poolB) && poolA.priceTokenMint === poolB.priceTokenMint &&
      [poolA.baseMint, poolA.quoteMint].includes(poolA.priceTokenMint) &&
      poolA.replayInputs.timeframe === poolB.replayInputs.timeframe, "comparison token pair and timeframe");
    const timestampsA = poolA.frozenOhlcv.candles.map(([ts]) => ts);
    const timestampsB = poolB.frozenOhlcv.candles.map(([ts]) => ts);
    assertAuditEqual(timestampsA, timestampsB, "shared candle timestamps");
    const sharedCoverage = round(timestampsA.length / maxBars, 4);
    const ratio = settings.windowCoverageRatio;
    assertAudit(sharedCoverage >= 0.5 && sharedCoverage <= 1, "shared window coverage");
    assertAudit(ratio.shared === sharedCoverage, "windowCoverageRatio.shared");
    for (const key of ["poolA", "poolB"]) {
      assertAudit(Number.isFinite(ratio[key]) && ratio[key] >= sharedCoverage && ratio[key] <= 1, `windowCoverageRatio.${key}`);
    }
    if (Object.hasOwn(settings, "commonStartTs")) assertAuditEqual(settings.commonStartTs, timestampsA[0], "commonStartTs");
    if (Object.hasOwn(settings, "commonEndTs")) assertAuditEqual(settings.commonEndTs, timestampsA.at(-1), "commonEndTs");
    const [a, b] = pools;
    assertAuditEqual(audit.comparison, compareReplayMetrics(a.poolAddress, a.metrics, b.poolAddress, b.metrics,
      poolA.sanity, poolB.sanity), "comparison");
  }
  return { offlineIntegrityVerified: true, onChainVerified: false, bundleSha256: audit.bundleSha256,
    pools: pools.map(({ poolAddress, sha256, metrics }) => ({ poolAddress, sha256, netVsHodlUsd: metrics.netVsHodlUsd })) };
}

export async function verifyAuditBundleOnChain(audit, env = {}) {
  await verifyAuditBundleOffline(audit);
  const rpc = await inspectDexPoolsOnChain(audit.pools.map(({ poolAddress: address }) => ({ address })), env, { fresh: true });
  const pools = [];
  for (const p of audit.pools) {
    const account = rpc.byAddress.get(p.poolAddress);
    assertAudit(hasVerifiedOnchainFee(account), account?.blockedReason ?? "live pool RPC fee verification");
    assertAuditEqual([p.baseMint, p.quoteMint].sort(), [account.tokenMintA, account.tokenMintB].sort(), "live pool mint pair");
    assertAuditEqual(p.replayInputs.protocolCutPct, account.protocolCutPct, "live replay protocolCutPct");
    assertAuditEqual(p.replayInputs.feeRatePct, account.feeRatePct, "live replay feeRatePct");
    for (const key of ["ownerProgram", "feeSource", "feeRatePct", "protocolCutPct", "binStep", "tickSpacing", "fullRangeNative"]) {
      assertAuditEqual(account[key], p.onchain[key], `live pool ${key}`);
    }
    assertAuditEqual(p.replayInputs.tickSpacing, account.tickSpacing, "live replay tickSpacing");
    assertAuditEqual(p.replayInputs.binStep, account.binStep, "live replay binStep");
    assertAudit(!account.fullRangeNative || p.replayInputs.fullRange === true, "live replay native full range");
    verifyAuditReplayInputs(p, account);
    const proof = p.finalizedTxCalibration;
    if (account.ownerProgram === DEX_PROGRAMS.ORCA_WHIRLPOOL) {
      assertOrcaCalibrationScope(proof);
      for (const key of ["tokenVaultA", "tokenVaultB", "tokenMintA", "tokenMintB", "feeRateRaw", "protocolFeeRateRaw"]) {
        assertAuditEqual(account[key], p.onchain[key], `live Whirlpool ${key}`);
      }
      const tx = await solanaRpc("getTransaction", [proof.signature,
        { commitment: "finalized", encoding: "jsonParsed", maxSupportedTransactionVersion: 1 }], env);
      assertAudit(tx?.slot === proof.slot && tx.transaction?.signatures?.[0] === proof.signature && tx.meta?.err === null &&
        Array.isArray(tx.meta.logMessages),
        "finalized transaction identity and status");
      const liveEvents = decodeTradedEvents(tx.meta.logMessages, p.poolAddress);
      assertAuditEqual(liveEvents.map((event) => [event.logIndex, event.dataBase64]),
        proof.events.map((event) => [event.logIndex, event.tradedEventDataBase64]), "finalized transaction event indices and bytes");
      for (const [i, event] of liveEvents.entries()) {
        const recalculated = calibrateOrcaTradedEvent(event, account);
        assertAudit(recalculated.singleTickStep === true && recalculated.exactIntegerMatch === true,
          "live Orca single-tick-step exact integer fees");
        assertAuditEqual(recalculated, proof.events[i], `live Orca event[${i}]`);
      }
      const liveVaultCheck = checkOrcaVaultDeltas(tx, account, liveEvents);
      assertAudit(liveVaultCheck.vaultDeltaVerified === true, "live vault deltas");
      assertAuditEqual(liveVaultCheck, proof.vaultBalanceCheck, "live vaultBalanceCheck");
    }
    pools.push({ poolAddress: p.poolAddress, accountSlot: account.slot, signature: proof?.signature ?? null,
      transactionSlot: proof?.slot ?? null });
  }
  return { offlineIntegrityVerified: true, onChainVerified: true, bundleSha256: audit.bundleSha256, pools };
}

const VERIFY_AUDIT_REPLAY = [
  "import { readFileSync } from \"node:fs\"",
  "import { verifyAuditBundleOffline } from \"./src/engine.mjs\"",
  "const audit = JSON.parse(readFileSync(process.argv[1], \"utf8\"))",
  "console.log(JSON.stringify({ verifyFrozenOhlcvHash: await verifyAuditBundleOffline(audit) }))",
].join("; ");

const VERIFY_AUDIT_RPC = [
  "import { readFileSync } from \"node:fs\"",
  "import { verifyAuditBundleOnChain } from \"./src/engine.mjs\"",
  "const audit = JSON.parse(readFileSync(process.argv[1], \"utf8\"))",
  "console.log(JSON.stringify({ getTransaction: await verifyAuditBundleOnChain(audit, process.env) }))",
].join("; ");

const AUDIT_VERIFICATION = Object.freeze({
  instructions: "Save this JSON as audit.json and run both commands from the solyield-lab checkout. The RPC command compares current fee parameters and re-reads mandatory finalized Orca proofs.",
  replayCommand: `node --input-type=module -e '${VERIFY_AUDIT_REPLAY}' audit.json`,
  rpcCommand: `node --input-type=module -e '${VERIFY_AUDIT_RPC}' audit.json`,
});

export async function buildReproducibleAuditBundle(simOrH2H) {
  const simulations = simOrH2H.poolA && simOrH2H.poolB ? [simOrH2H.poolA, simOrH2H.poolB] : [simOrH2H];
  for (const sim of simulations) {
    if (sim.pool.feeOverrideApplied === true) {
      throw new ReplayBlockedError("AUDIT_FEE_OVERRIDE_UNSUPPORTED",
        "Audit export requires the verified on-chain fee tier. Omit feePct.", 422,
        { poolAddress: sim.frozenOhlcv.poolAddress });
    }
    if (sim.pool.onchain.ownerProgram === DEX_PROGRAMS.ORCA_WHIRLPOOL && sim.calibration?.verified !== true) {
      throw new ReplayBlockedError("AUDIT_ORCA_PROOF_REQUIRED",
        "Audit export requires a finalized Orca fixed-fee single-tick-step proof.", 422,
        { poolAddress: sim.frozenOhlcv.poolAddress, calibrationStatus: sim.calibration?.status ?? null });
    }
  }
  const { depositUsd, rangePct, fullRange, timeframe, windowStartTs, windowEndTs } = simulations[0].replayInputs;
  const audit = {
    schemaVersion: "1.0.0",
    ownershipDisclosure: OWNERSHIP_DISCLOSURE,
    attribution: "Data provided by CoinGecko",
    network: "solana-mainnet-beta",
    settings: { depositUsd, rangePct, fullRange, timeframe, windowStartTs, windowEndTs,
      beforeTimestamp: windowEndTs, ...simOrH2H.settings },
    comparison: simOrH2H.comparison ?? null,
    pools: simulations.map((sim) => ({
      poolAddress: sim.frozenOhlcv.poolAddress,
      baseMint: sim.pool.baseMint,
      quoteMint: sim.pool.quoteMint,
      priceTokenMint: sim.priceTokenMint,
      frozenOhlcv: sim.frozenOhlcv,
      onchain: sim.pool.onchain,
      sanity: sim.pool.sanity ?? null,
      finalizedTxCalibration: sim.calibration ?? null,
      feeOverrideApplied: sim.pool.feeOverrideApplied === true,
      replayInputs: sim.replayInputs,
      netVsHodlUsd: sim.replay.metrics.netVsHodlUsd,
      breakevenFeeVsIl: sim.breakevenFeeVsIl,
    })),
  };
  return { ...audit, bundleSha256: await hashAuditBundle(audit), generatedAt: latestSnapshotTime(audit.pools),
    verification: { ...AUDIT_VERIFICATION } };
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
    includeCalibration: false,
    env,
  });

  const req = sim.requiredTokensAtCurrent;
  if (!req) {
    const { code, message, details } = sim.currentSizingBlocked ?? {};
    throw new ReplayBlockedError(code ?? "LIVE_SPOT_UNAVAILABLE",
      message ?? "Live pool spot sizing is blocked or unavailable.", 422, details ?? {});
  }
  const readiness = await checkWalletLpReadiness({
    wallet,
    baseMint: req.baseMint,
    quoteMint: req.quoteMint,
    baseSymbol: req.baseSymbol,
    quoteSymbol: req.quoteSymbol,
    requiredBase: req.baseAmount,
    requiredQuote: req.quoteAmount,
    ownerProgram: sim.pool.onchain.ownerProgram,
    dlmmBinCount: sim.replay.splitAtCurrent?.dlmmBinCount ?? sim.replay.backtestRange?.dlmmBinCount ?? null,
    dlmmMinBinId: sim.replay.splitAtCurrent?.dlmmMinBinId ?? sim.replay.backtestRange?.minBinId ?? null,
    dlmmMaxBinId: sim.replay.splitAtCurrent?.dlmmMaxBinId ?? sim.replay.backtestRange?.maxBinId ?? null,
    env,
  });

  return {
    poolName: sim.pool.name,
    poolAddress: sim.pool.address,
    dexProgram: sim.pool.onchain.programLabel,
    depositUsd: Number(depositUsd) || 10000,
    rangePct: sim.pool.effectiveFullRange ? "FULL" : sim.replay.backtestRange.rangePct,
    readiness,
  };
}

export function buildLpPlanMemoText({ poolName, poolAddress, dexLabel, depositUsd, rangeLabel, netVsHodlUsd, feeAprPct, riskGrade }) {
  const shortPool = `${String(poolAddress).slice(0, 6)}..${String(poolAddress).slice(-4)}`;
  return `SOLYIELD_LP_V1|pair=${poolName}|dex=${dexLabel}|pool=${shortPool}|dep=$${Math.round(depositUsd)}|rng=${rangeLabel}|apr=${feeAprPct}%|alpha=$${netVsHodlUsd}|risk=${riskGrade}|src=CoinGecko+SolanaRPC`;
}

export { fetchSolanaBenchmarks, buildVerifiedMainnetLpPlanTx, PRESET_PAIRS };
