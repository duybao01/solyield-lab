/**
 * Pure Concentrated Liquidity (CLMM / DLMM) Math, Historical OHLCV Replay Engine,
 * Orderflow Toxicity (LVR) Analyzer & Anti-Illusion Pool Risk Guard.
 * Zero external dependencies — deterministic & auditable.
 */

export function clamp(val, min, max) {
  return Math.min(max, Math.max(min, val));
}

export function round(val, digits = 4) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

/**
 * Compute exact Uniswap v3 / Raydium CLMM / Orca Whirlpool deposit split, liquidity L,
 * and capital efficiency multiplier for a USD deposit in range [minPrice, maxPrice].
 */
export function computeClmmDepositSplit({ currentPrice, minPrice, maxPrice, depositUsd, fullRange = false }) {
  const P = Number(currentPrice);
  const V = Math.max(1, Number(depositUsd) || 10000);
  if (!Number.isFinite(P) || P <= 0) {
    throw new Error("currentPrice must be positive");
  }

  if (fullRange) {
    const baseAmount = (V * 0.5) / P;
    const quoteAmount = V * 0.5;
    // Constant-product invariant k = x * y; L = sqrt(x * y)
    const L = Math.sqrt(baseAmount * quoteAmount);
    return {
      fullRange: true,
      currentPrice: P,
      minPrice: 0,
      maxPrice: null,
      depositUsd: V,
      liquidityL: L,
      baseAmount,
      quoteAmount,
      baseUsd: V * 0.5,
      quoteUsd: V * 0.5,
      basePct: 50,
      quotePct: 50,
      capitalEfficiency: 1,
      rangeStatus: "FULL_RANGE",
    };
  }

  const Pa = Number(minPrice);
  const Pb = Number(maxPrice);
  if (!Number.isFinite(Pa) || !Number.isFinite(Pb) || Pa <= 0 || Pb <= Pa) {
    throw new Error("Invalid price range: require 0 < minPrice < maxPrice");
  }

  const sa = Math.sqrt(Pa);
  const sb = Math.sqrt(Pb);
  const sp = Math.sqrt(P);

  let L = 0;
  let baseAmount = 0;
  let quoteAmount = 0;
  let rangeStatus = "IN_RANGE";

  if (P <= Pa) {
    // Entire deposit is in base token (token0)
    rangeStatus = "BELOW_RANGE";
    baseAmount = V / P;
    quoteAmount = 0;
    L = baseAmount / (1 / sa - 1 / sb);
  } else if (P >= Pb) {
    // Entire deposit is in quote token (token1 / USD)
    rangeStatus = "ABOVE_RANGE";
    baseAmount = 0;
    quoteAmount = V;
    L = quoteAmount / (sb - sa);
  } else {
    // Active concentrated range: V = L * (P * (1/sp - 1/sb) + (sp - sa)) = L * (2*sp - P/sb - sa)
    const denom = 2 * sp - P / sb - sa;
    L = V / Math.max(denom, 1e-12);
    baseAmount = L * (1 / sp - 1 / sb);
    quoteAmount = L * (sp - sa);
  }

  const baseUsd = baseAmount * P;
  const quoteUsd = quoteAmount;
  const totalUsd = Math.max(1e-9, baseUsd + quoteUsd);
  const capitalEfficiency = 1 / Math.max(1e-6, 1 - Math.sqrt(Pa / Pb));

  return {
    fullRange: false,
    currentPrice: P,
    minPrice: Pa,
    maxPrice: Pb,
    depositUsd: V,
    liquidityL: L,
    baseAmount,
    quoteAmount,
    baseUsd: round(baseUsd, 2),
    quoteUsd: round(quoteUsd, 2),
    basePct: round((baseUsd / totalUsd) * 100, 2),
    quotePct: round((quoteUsd / totalUsd) * 100, 2),
    capitalEfficiency: round(capitalEfficiency, 2),
    rangeStatus,
  };
}

/**
 * Evaluate exact CLMM / Full-Range LP inventory, USD value, HODL value, and Impermanent Loss
 * at any targetPrice (quote-denominated USD price of base token).
 */
export function evaluateClmmAtPrice({ split, targetPrice }) {
  const P = Math.max(1e-12, Number(targetPrice));
  const hodlUsd = split.baseAmount * P + split.quoteAmount;

  let baseNow = 0;
  let quoteNow = 0;
  let positionState = "IN_RANGE";

  if (split.fullRange) {
    // Constant product: x = L / sqrt(P), y = L * sqrt(P)
    const sp = Math.sqrt(P);
    baseNow = split.liquidityL / sp;
    quoteNow = split.liquidityL * sp;
    positionState = "FULL_RANGE";
  } else {
    const sa = Math.sqrt(split.minPrice);
    const sb = Math.sqrt(split.maxPrice);
    if (P <= split.minPrice) {
      baseNow = split.liquidityL * (1 / sa - 1 / sb);
      quoteNow = 0;
      positionState = "BELOW_RANGE_100_BASE";
    } else if (P >= split.maxPrice) {
      baseNow = 0;
      quoteNow = split.liquidityL * (sb - sa);
      positionState = "ABOVE_RANGE_100_QUOTE";
    } else {
      const sp = Math.sqrt(P);
      baseNow = split.liquidityL * (1 / sp - 1 / sb);
      quoteNow = split.liquidityL * (sp - sa);
      positionState = "IN_RANGE";
    }
  }

  const lpUsd = baseNow * P + quoteNow;
  const ilUsd = lpUsd - hodlUsd; // <= 0 when price moved away from entry
  const ilPct = hodlUsd > 0 ? (ilUsd / hodlUsd) * 100 : 0;

  return {
    targetPrice: P,
    lpUsd: round(lpUsd, 2),
    hodlUsd: round(hodlUsd, 2),
    ilUsd: round(ilUsd, 2),
    ilPct: round(ilPct, 3),
    baseNow,
    quoteNow,
    positionState,
  };
}

/**
 * Generate a 31-point Concentrated IL vs Net Fee Payoff Curve (-50% to +100% price shock)
 * plus exact lower/upper breakeven shocks where (LP + Fees) >= HODL.
 */
export function generatePayoffCurve({ split, estimatedFeesUsd = 0 }) {
  const shocks = [
    -50, -45, -40, -35, -30, -25, -20, -17.5, -15, -12.5, -10, -7.5, -5, -2.5, 0,
    2.5, 5, 7.5, 10, 12.5, 15, 20, 25, 30, 40, 50, 60, 70, 80, 90, 100,
  ];
  const fees = Math.max(0, Number(estimatedFeesUsd) || 0);
  const points = shocks.map((shockPct) => {
    const targetPrice = split.currentPrice * (1 + shockPct / 100);
    const ev = evaluateClmmAtPrice({ split, targetPrice });
    const lpWithFeesUsd = round(ev.lpUsd + fees, 2);
    const netVsHodlUsd = round(lpWithFeesUsd - ev.hodlUsd, 2);
    return {
      shockPct,
      price: round(targetPrice, targetPrice < 0.01 ? 8 : targetPrice < 1 ? 5 : 3),
      hodlUsd: ev.hodlUsd,
      lpNoFeesUsd: ev.lpUsd,
      lpWithFeesUsd,
      ilUsd: ev.ilUsd,
      ilPct: ev.ilPct,
      netVsHodlUsd,
      beatsHodl: netVsHodlUsd >= 0,
    };
  });

  // Find lower & upper shock bounds where LP + Fees beats HODL
  const positivePoints = points.filter((pt) => pt.beatsHodl);
  const lowerBreakevenShockPct = positivePoints.length ? positivePoints[0].shockPct : 0;
  const upperBreakevenShockPct = positivePoints.length ? positivePoints[positivePoints.length - 1].shockPct : 0;

  return {
    points,
    lowerBreakevenShockPct,
    upperBreakevenShockPct,
  };
}

/**
 * Replay real CoinGecko OHLCV historical candles chronologically for a concentrated or full-range LP position.
 * Candles: [[timestampSec, open, high, low, close, volumeUsd], ...]
 */
export function replayHistoricalOhlcv({
  candles,
  depositUsd = 10000,
  rangePct = 10,
  fullRange = false,
  poolTvlUsd = 1000000,
  feeRatePct = 0.04,
  protocolCutPct = 13,
  timeframe = "hour",
  customMinPrice = null,
  customMaxPrice = null,
}) {
  const sorted = [...(candles || [])]
    .filter((c) => Array.isArray(c) && c.length >= 6 && Number(c[4]) > 0)
    .sort((a, b) => Number(a[0]) - Number(b[0]));

  if (sorted.length < 2) {
    throw new Error("Need at least 2 OHLCV candles to run historical LP replay");
  }

  const entryPrice = Number(sorted[0][1]) > 0 ? Number(sorted[0][1]) : Number(sorted[0][4]);
  const endPrice = Number(sorted[sorted.length - 1][4]);
  const pct = clamp(Number(rangePct) || 10, 1, 95);

  // Center the simulated entry range around entryPrice (or use custom bounds if provided)
  const minPrice = fullRange
    ? 0
    : customMinPrice && customMinPrice > 0
      ? Number(customMinPrice)
      : entryPrice * (1 - pct / 100);
  const maxPrice = fullRange
    ? null
    : customMaxPrice && customMaxPrice > minPrice
      ? Number(customMaxPrice)
      : entryPrice * (1 + pct / 100);

  const splitAtEntry = computeClmmDepositSplit({
    currentPrice: entryPrice,
    minPrice,
    maxPrice,
    depositUsd,
    fullRange,
  });

  // Also compute current-price deposit split (what the user would deposit TODAY around live spot)
  const liveMinPrice = fullRange
    ? 0
    : customMinPrice && customMinPrice > 0
      ? Number(customMinPrice)
      : endPrice * (1 - pct / 100);
  const liveMaxPrice = fullRange
    ? null
    : customMaxPrice && customMaxPrice > liveMinPrice
      ? Number(customMaxPrice)
      : endPrice * (1 + pct / 100);
  const splitAtCurrent = computeClmmDepositSplit({
    currentPrice: endPrice,
    minPrice: liveMinPrice,
    maxPrice: liveMaxPrice,
    depositUsd,
    fullRange,
  });

  const tvl = Math.max(1000, Number(poolTvlUsd) || 100000);
  const grossFeeFrac = Math.max(0.00001, (Number(feeRatePct) || 0.04) / 100);
  const lpKeepFrac = clamp(1 - (Number(protocolCutPct) || 0) / 100, 0.5, 1.0);
  const netLpFeeFrac = grossFeeFrac * lpKeepFrac;
  const tvlShare = depositUsd / (tvl + depositUsd);

  // Conservative, transparent concentration fee multiplier:
  // Real CLMM pools have competing active LPs clustered near spot, so we bound effective
  // fee capture at min(4.0, sqrt(capitalEfficiency)) and ALSO report the 1.0x unboosted floor.
  const effectiveConcentrationBoost = fullRange
    ? 1.0
    : round(Math.min(4.0, Math.sqrt(Math.max(1, splitAtEntry.capitalEfficiency))), 3);

  let cumulativeFeesUsd = 0;
  let conservativeFeesUsd = 0;
  let totalVolumeUsd = 0;
  let inRangeCandlesWeighted = 0;
  let maxOutOfRangeStreak = 0;
  let curOutStreak = 0;
  let peakNetUsd = depositUsd;
  let maxDrawdownPct = 0;

  const logReturns = [];
  const timeline = [];

  for (let i = 0; i < sorted.length; i++) {
    const [ts, o, h, l, c, vol] = sorted[i].map(Number);
    const high = Math.max(o, h, l, c);
    const low = Math.min(o, h, l, c);
    const volUsd = Math.max(0, vol || 0);
    totalVolumeUsd += volUsd;

    if (i > 0) {
      const prevClose = Number(sorted[i - 1][4]);
      if (prevClose > 0 && c > 0) {
        logReturns.push(Math.log(c / prevClose));
      }
    }

    let inRangeFraction = 1;
    if (!fullRange) {
      if (high < minPrice || low > maxPrice) {
        inRangeFraction = 0;
      } else if (high === low) {
        inRangeFraction = c >= minPrice && c <= maxPrice ? 1 : 0;
      } else {
        const overlapLow = Math.max(low, minPrice);
        const overlapHigh = Math.min(high, maxPrice);
        inRangeFraction = clamp((overlapHigh - overlapLow) / Math.max(1e-12, high - low), 0, 1);
      }
    }

    inRangeCandlesWeighted += inRangeFraction;
    if (inRangeFraction === 0) {
      curOutStreak++;
      if (curOutStreak > maxOutOfRangeStreak) maxOutOfRangeStreak = curOutStreak;
    } else {
      curOutStreak = 0;
    }

    const baseCandleFee = volUsd * netLpFeeFrac * tvlShare * inRangeFraction;
    conservativeFeesUsd += baseCandleFee;
    cumulativeFeesUsd += baseCandleFee * effectiveConcentrationBoost;

    const ev = evaluateClmmAtPrice({ split: splitAtEntry, targetPrice: c });
    const netValueUsd = ev.lpUsd + cumulativeFeesUsd;
    if (netValueUsd > peakNetUsd) peakNetUsd = netValueUsd;
    const ddPct = peakNetUsd > 0 ? ((netValueUsd - peakNetUsd) / peakNetUsd) * 100 : 0;
    if (ddPct < maxDrawdownPct) maxDrawdownPct = ddPct;

    timeline.push({
      ts,
      open: o,
      high,
      low,
      close: c,
      volumeUsd: round(volUsd, 2),
      inRangeFraction: round(inRangeFraction, 3),
      inRange: inRangeFraction > 0,
      cumulativeFeesUsd: round(cumulativeFeesUsd, 2),
      lpValueUsd: ev.lpUsd,
      hodlValueUsd: ev.hodlUsd,
      netValueUsd: round(netValueUsd, 2),
      ilUsd: ev.ilUsd,
    });
  }

  const finalEval = evaluateClmmAtPrice({ split: splitAtEntry, targetPrice: endPrice });
  const spanSec = Math.max(3600, Number(sorted[sorted.length - 1][0]) - Number(sorted[0][0]));
  const spanDays = spanSec / 86400;
  const periodsPerYear = timeframe === "day" ? 365 : 8760;

  let realizedVolAnnPct = 0;
  if (logReturns.length >= 2) {
    const mean = logReturns.reduce((a, b) => a + b, 0) / logReturns.length;
    const variance = logReturns.reduce((a, r) => a + (r - mean) ** 2, 0) / (logReturns.length - 1);
    realizedVolAnnPct = Math.sqrt(Math.max(0, variance) * periodsPerYear) * 100;
  }

  const timeInRangePct = (inRangeCandlesWeighted / sorted.length) * 100;
  const endNetValueUsd = finalEval.lpUsd + cumulativeFeesUsd;
  const netPnlUsd = endNetValueUsd - depositUsd;
  const netPnlPct = (netPnlUsd / depositUsd) * 100;
  const netVsHodlUsd = endNetValueUsd - finalEval.hodlUsd;
  const netVsHodlPct = finalEval.hodlUsd > 0 ? (netVsHodlUsd / finalEval.hodlUsd) * 100 : 0;
  const annualizedFeeAprPct = (cumulativeFeesUsd / depositUsd) * (365 / spanDays) * 100;
  const conservativeFeeAprPct = (conservativeFeesUsd / depositUsd) * (365 / spanDays) * 100;
  const annualizedNetVsHodlAprPct = (netVsHodlUsd / depositUsd) * (365 / spanDays) * 100;

  const dailyFeeRunRate = cumulativeFeesUsd / Math.max(0.25, spanDays);
  const breakevenDaysForIl =
    finalEval.ilUsd < -0.01 && dailyFeeRunRate > 0
      ? round(Math.abs(finalEval.ilUsd) / dailyFeeRunRate, 1)
      : 0;

  // Deterministic Risk Grade & Risk Warnings
  const warnings = [];
  let riskScore = 20; // higher = riskier (0-100)
  if (timeInRangePct < 60) {
    riskScore += 30;
    warnings.push(`Price spent ${(100 - timeInRangePct).toFixed(1)}% of backtest out of range earning $0 fees.`);
  } else if (timeInRangePct < 85) {
    riskScore += 14;
    warnings.push(`Range went inactive for ${(100 - timeInRangePct).toFixed(1)}% of historical candles.`);
  }
  if (realizedVolAnnPct > 120) {
    riskScore += 25;
    warnings.push(`Extreme realized annualized volatility (${realizedVolAnnPct.toFixed(0)}%) amplifies CLMM impermanent loss.`);
  } else if (realizedVolAnnPct > 75) {
    riskScore += 12;
    warnings.push(`Elevated realized volatility (${realizedVolAnnPct.toFixed(0)}% ann.) — consider wider range.`);
  }
  if (Math.abs(finalEval.ilUsd) > cumulativeFeesUsd && Math.abs(finalEval.ilUsd) > 1) {
    riskScore += 20;
    warnings.push(`Impermanent loss ($${Math.abs(finalEval.ilUsd).toFixed(2)}) exceeded earned fees ($${cumulativeFeesUsd.toFixed(2)}) over this window.`);
  }
  if (tvl < 250000) {
    riskScore += 18;
    warnings.push(`Thin pool TVL ($${Math.round(tvl).toLocaleString()}) creates higher dilution & liquidity-exit slippage.`);
  }
  if (depositUsd / tvl > 0.05) {
    riskScore += 12;
    warnings.push(`Your deposit represents ${((depositUsd / tvl) * 100).toFixed(1)}% of pool TVL — fee dilution modeled explicitly.`);
  }
  riskScore = clamp(Math.round(riskScore), 5, 98);
  const riskGrade =
    riskScore >= 75 ? "EXTREME" : riskScore >= 55 ? "HIGH" : riskScore >= 35 ? "MODERATE" : "LOW";

  const payoffCurve = generatePayoffCurve({
    split: splitAtCurrent,
    estimatedFeesUsd: cumulativeFeesUsd,
  });

  return {
    timeframe,
    candleCount: sorted.length,
    spanDays: round(spanDays, 2),
    entryPrice,
    endPrice,
    priceChangePct: round(((endPrice - entryPrice) / entryPrice) * 100, 2),
    backtestRange: { minPrice, maxPrice, fullRange, rangePct: fullRange ? null : pct },
    splitAtEntry,
    splitAtCurrent,
    assumptions: {
      poolTvlUsd: round(tvl, 2),
      feeRatePct: round(feeRatePct, 4),
      protocolCutPct: round(protocolCutPct, 2),
      netLpFeePct: round(netLpFeeFrac * 100, 4),
      tvlSharePct: round(tvlShare * 100, 4),
      effectiveConcentrationBoost,
      formula: "candleFee = candleVolumeUsd * (feeRate * (1 - protocolCut)) * (deposit / (TVL + deposit)) * min(4, sqrt(capEff)) * inRangeFraction",
    },
    metrics: {
      totalPoolVolumeUsd: round(totalVolumeUsd, 2),
      timeInRangePct: round(timeInRangePct, 1),
      maxOutOfRangeStreak,
      estimatedFeesUsd: round(cumulativeFeesUsd, 2),
      conservativeFeesUsd: round(conservativeFeesUsd, 2),
      endingLpValueUsd: finalEval.lpUsd,
      endingHodlValueUsd: finalEval.hodlUsd,
      endingNetValueUsd: round(endNetValueUsd, 2),
      impermanentLossUsd: finalEval.ilUsd,
      impermanentLossPct: finalEval.ilPct,
      netPnlUsd: round(netPnlUsd, 2),
      netPnlPct: round(netPnlPct, 2),
      netVsHodlUsd: round(netVsHodlUsd, 2),
      netVsHodlPct: round(netVsHodlPct, 2),
      beatsHodl: netVsHodlUsd >= 0,
      annualizedFeeAprPct: round(annualizedFeeAprPct, 2),
      conservativeFeeAprPct: round(conservativeFeeAprPct, 2),
      annualizedNetVsHodlAprPct: round(annualizedNetVsHodlAprPct, 2),
      realizedVolAnnPct: round(realizedVolAnnPct, 1),
      maxDrawdownPct: round(maxDrawdownPct, 2),
      breakevenDaysForIl,
      riskScore,
      riskGrade,
      warnings,
    },
    payoffCurve,
    timeline,
  };
}

/**
 * Analyze live recent pool trades from CoinGecko On-Chain `/trades` for LVR / orderflow toxicity.
 */
export function analyzeTradeFlow(trades = []) {
  const valid = (trades || [])
    .map((t) => t?.attributes || t)
    .filter((a) => a && Number(a.volume_in_usd) > 0);

  if (!valid.length) {
    return {
      tradeCount: 0,
      buyCount: 0,
      sellCount: 0,
      buyVolumeUsd: 0,
      sellVolumeUsd: 0,
      totalVolumeUsd: 0,
      buySharePct: 50,
      imbalancePct: 0,
      medianTradeUsd: 0,
      p90TradeUsd: 0,
      whaleTradeCount: 0,
      whaleVolumeSharePct: 0,
      anomalousCount: 0,
      lvrToxicity: "UNKNOWN",
      sampleTrades: [],
    };
  }

  let buyCount = 0;
  let sellCount = 0;
  let buyVol = 0;
  let sellVol = 0;
  let whaleCount = 0;
  let whaleVol = 0;
  let anomalousCount = 0;
  const sizes = [];

  for (const a of valid) {
    const v = Number(a.volume_in_usd) || 0;
    sizes.push(v);
    if (a.kind === "buy") {
      buyCount++;
      buyVol += v;
    } else {
      sellCount++;
      sellVol += v;
    }
    if (v >= 10000) {
      whaleCount++;
      whaleVol += v;
    }
    if (a.is_anomalous) anomalousCount++;
  }

  sizes.sort((a, b) => a - b);
  const totalVol = buyVol + sellVol;
  const median = sizes[Math.floor(sizes.length / 2)] || 0;
  const p90 = sizes[Math.min(sizes.length - 1, Math.floor(sizes.length * 0.9))] || 0;
  const buySharePct = totalVol > 0 ? (buyVol / totalVol) * 100 : 50;
  const imbalancePct = Math.abs(buySharePct - 50) * 2; // 0 = balanced, 100 = completely one-sided
  const whaleVolumeSharePct = totalVol > 0 ? (whaleVol / totalVol) * 100 : 0;

  let lvrToxicity = "LOW";
  if (imbalancePct >= 55 || whaleVolumeSharePct >= 75 || anomalousCount >= 3) {
    lvrToxicity = "HIGH";
  } else if (imbalancePct >= 30 || whaleVolumeSharePct >= 45) {
    lvrToxicity = "MODERATE";
  }

  return {
    tradeCount: valid.length,
    buyCount,
    sellCount,
    buyVolumeUsd: round(buyVol, 2),
    sellVolumeUsd: round(sellVol, 2),
    totalVolumeUsd: round(totalVol, 2),
    buySharePct: round(buySharePct, 1),
    imbalancePct: round(imbalancePct, 1),
    medianTradeUsd: round(median, 2),
    p90TradeUsd: round(p90, 2),
    whaleTradeCount: whaleCount,
    whaleVolumeSharePct: round(whaleVolumeSharePct, 1),
    anomalousCount,
    lvrToxicity,
    sampleTrades: valid.slice(0, 8).map((a) => ({
      timestamp: a.block_timestamp,
      kind: a.kind,
      volumeUsd: round(Number(a.volume_in_usd), 2),
      txHash: a.tx_hash,
      isAnomalous: Boolean(a.is_anomalous),
    })),
  };
}

const PROPRIETARY_DEX_IDS = new Set(["humidifi", "solfi", "zerofi", "obric", "tessera", "goonfi"]);

/**
 * Anti-Illusion Pool Sanity Filter: flags pools with inflated virtual TVL,
 * proprietary non-public AMMs (where retail LPs cannot deposit), zero-sell honeypots,
 * or extreme TVL/volume distortion.
 */
export function detectPoolDataIllusions(pool) {
  const flags = [];
  const tvl = Number(pool.reserveUsd) || 0;
  const vol24 = Number(pool.volume24hUsd) || 0;
  const buys24 = Number(pool.buys24h) || 0;
  const sells24 = Number(pool.sells24h) || 0;
  const uniqueTraders = Number(pool.uniqueTraders24h) || 0;
  const dexId = String(pool.dexId || "").toLowerCase();

  if (PROPRIETARY_DEX_IDS.has(dexId) || (tvl > 0 && vol24 / tvl > 40)) {
    flags.push("PROPRIETARY_OR_EXTREME_TURNOVER: Likely proprietary market-maker AMM (not open for public LP deposits)");
  }
  if (tvl > 50_000_000 && uniqueTraders > 0 && uniqueTraders < 250) {
    flags.push("INFLATED_TVL_ILLUSION: >$50M reported reserve with <250 unique daily traders");
  }
  if (tvl > 10_000_000 && vol24 > 0 && tvl / vol24 > 300) {
    flags.push("DORMANT_OR_VIRTUAL_RESERVE: TVL/24h volume ratio exceeds 300x");
  }
  if (buys24 >= 20 && sells24 === 0) {
    flags.push("ZERO_SELL_HONEYPOT: 20+ buys with 0 sells in 24h");
  }
  if (tvl < 15_000) {
    flags.push("MICRO_LIQUIDITY: Pool TVL below $15K");
  }

  return {
    trustworthy: flags.length === 0,
    flags,
  };
}
