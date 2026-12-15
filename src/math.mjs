/**
 * Pure Concentrated Liquidity (CLMM / DLMM) Math, Historical OHLCV Replay Engine,
 * Orderflow Toxicity (LVR) Analyzer & Anti-Illusion Pool Risk Guard.
 * Zero external dependencies — deterministic & auditable.
 */

export const MAX_METEORA_DLMM_BINS = 1400;
export const MIN_CLMM_TICK = -443636;
export const MAX_CLMM_TICK = 443636;
export const MIN_DLMM_BIN_ID = -443636;
export const MAX_DLMM_BIN_ID = 443636;
export const FULL_RANGE_ONLY_TICK_SPACING_THRESHOLD = 32768;
export const ORCA_SPLASH_TICK_SPACING = 32896;
export const MIN_IL_MATRIX_DEPOSIT_USD = 1e-6;
const FEE_MODEL_DISCLOSURE = "Estimated and 1x TVL pro-rata fees assume uniform competing depth across total pool TVL; actual CLMM/DLMM fees can be lower when competing LPs concentrate tighter around spot than your range.";

export class ReplayBlockedError extends Error {
  constructor(code, message, status, details = {}) {
    super(message);
    this.name = "ReplayBlockedError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export function clamp(val, min, max) {
  return Math.min(max, Math.max(min, val));
}

export function round(val, digits = 4) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

function fullRangeLiquidity(deposit, price) {
  return deposit / (2 * Math.sqrt(price));
}

/**
 * Compute exact Uniswap v3 / Raydium CLMM / Orca Whirlpool deposit split, liquidity L,
 * and capital efficiency multiplier for a USD deposit in range [minPrice, maxPrice].
 */
export function computeClmmDepositSplit({ currentPrice, minPrice, maxPrice, depositUsd, fullRange = false }) {
  const P = Number(currentPrice);
  const V = Number(depositUsd);
  if (!Number.isFinite(V) || V <= 0) throw new Error("depositUsd must be finite and positive");
  if (!Number.isFinite(P) || P <= 0) {
    throw new Error("currentPrice must be positive");
  }

  if (fullRange) {
    const baseAmount = (V * 0.5) / P;
    const quoteAmount = V * 0.5;
    // Constant-product invariant k = x * y; L = sqrt(x * y)
    const L = fullRangeLiquidity(V, P);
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
    // Rationalize the square-root differences to retain precision for narrow ranges.
    const basePerLiquidity = (Pb - P) / sb / (sp + sb) / sp;
    const quotePerLiquidity = (P - Pa) / (sp + sa);
    L = V / (P * basePerLiquidity + quotePerLiquidity);
    baseAmount = L * basePerLiquidity;
    quoteAmount = L * quotePerLiquidity;
  }

  const baseUsd = baseAmount * P;
  const quoteUsd = quoteAmount;
  const totalUsd = baseUsd + quoteUsd;
  const capitalEfficiency = L / fullRangeLiquidity(V, P);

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
export function evaluateClmmAtPrice({ split, targetPrice, basePriceUsd, quotePriceUsd = 1 }) {
  const P = Number(targetPrice);
  if (!Number.isFinite(P) || P <= 0) throw new Error("targetPrice must be finite and positive");
  const baseUsd = basePriceUsd ?? P * quotePriceUsd;
  const hodlUsd = split.baseAmount * baseUsd + split.quoteAmount * quotePriceUsd;

  let baseNow = 0;
  let quoteNow = 0;
  let positionState = "IN_RANGE";

  if (P === split.currentPrice) {
    ({ baseAmount: baseNow, quoteAmount: quoteNow } = split);
    positionState = split.fullRange ? "FULL_RANGE" :
      split.rangeStatus === "BELOW_RANGE" ? "BELOW_RANGE_100_BASE" :
      split.rangeStatus === "ABOVE_RANGE" ? "ABOVE_RANGE_100_QUOTE" : "IN_RANGE";
  } else if (split.dlmm) {
    ({ baseNow, quoteNow, positionState } = evaluateDlmmInventory(split.dlmm, P));
  } else if (split.fullRange) {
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

  const lpUsd = baseNow * baseUsd + quoteNow * quotePriceUsd;
  const ilUsd = lpUsd - hodlUsd; // <= 0 when price moved away from entry
  const ilPct = hodlUsd > 0 ? (ilUsd / hodlUsd) * 100 : 0;

  return {
    targetPrice: P,
    lpUsd,
    hodlUsd,
    ilUsd,
    ilPct,
    baseNow,
    quoteNow,
    positionState,
  };
}

function concentrationFeeBoost(split) {
  return split.fullRange ? 1 : round(Math.min(4, Math.sqrt(Math.max(1, split.capitalEfficiency))), 3);
}

export function computeClmmSensitivityMatrix({ depositUsd, baseAprPct }) {
  if (!Number.isFinite(depositUsd) || depositUsd < MIN_IL_MATRIX_DEPOSIT_USD || !Number.isFinite(baseAprPct) || baseAprPct <= 0) {
    throw new Error("depositUsd must be finite and at least 0.000001, and baseAprPct must be finite and positive");
  }
  return [3, 5, 10, 25, 100].map((rangePct) => {
    const fullRange = rangePct === 100;
    const width = rangePct / 100;
    const split = computeClmmDepositSplit({ currentPrice: 1, minPrice: fullRange ? 0 : 1 - width,
      maxPrice: fullRange ? null : 1 + width, depositUsd: 1, fullRange });
    const down20 = evaluateClmmAtPrice({ split, targetPrice: 0.8 });
    const effectiveFeeBoostX = concentrationFeeBoost(split);
    const rawInRangeAprPct = baseAprPct * effectiveFeeBoostX;
    const estInRangeAprPct = round(rawInRangeAprPct, 1);
    return {
      label: fullRange ? "Full Range (v2)" : `±${rangePct}% Range`,
      rangePct,
      capitalEfficiencyX: split.capitalEfficiency,
      effectiveFeeBoostX,
      estInRangeAprPct,
      estDailyFeeUsd: round(depositUsd * (rawInRangeAprPct / 100) / 365, 2),
      down20PctShockIlPct: round(down20.ilPct, 3),
      rebalanceRisk: fullRange ? "NONE" : rangePct <= 5 ? "HIGH" : rangePct <= 10 ? "MEDIUM" : "LOW",
    };
  });
}

function poolPrice(price, { priceDecimalShift, poolOrderReversed }) {
  return (poolOrderReversed ? 1 / price : price) * 10 ** priceDecimalShift;
}

function uiPrice(rawPrice, { priceDecimalShift, poolOrderReversed }) {
  const price = rawPrice / 10 ** priceDecimalShift;
  return poolOrderReversed ? 1 / price : price;
}

function nativePriceBounds(minPrice, maxPrice, grid) {
  return grid.poolOrderReversed ? [poolPrice(maxPrice, grid), poolPrice(minPrice, grid)]
    : [poolPrice(minPrice, grid), poolPrice(maxPrice, grid)];
}

function uiPriceBounds(rawMin, rawMax, grid) {
  return grid.poolOrderReversed ? { minPrice: uiPrice(rawMax, grid), maxPrice: uiPrice(rawMin, grid) }
    : { minPrice: uiPrice(rawMin, grid), maxPrice: uiPrice(rawMax, grid) };
}

function logPriceSpan(low, high) {
  const relativeChange = (high - low) / low;
  return Number.isFinite(relativeChange) ? Math.log1p(relativeChange) : Math.log(high) - Math.log(low);
}

function dlmmPriceOnUiGrid(price, { priceDecimalShift, poolOrderReversed }) {
  return price * 10 ** (poolOrderReversed ? -priceDecimalShift : priceDecimalShift);
}

function binIdAtPrice(model, price) {
  const bin = Math.round(Math.log(dlmmPriceOnUiGrid(price, model)) / model.logBinFactor);
  return model.poolOrderReversed ? 0 - bin : bin;
}

function nativeBinPrice({ logBinFactor, priceDecimalShift }, id) {
  return Math.exp(id * logBinFactor) / 10 ** priceDecimalShift;
}

function binHalfWidth(logBinFactor, binPrice, nativePrice) {
  const halfStep = logBinFactor / 2;
  return binPrice * (nativePrice < binPrice ? -Math.expm1(-halfStep) : Math.expm1(halfStep));
}

function evaluateDlmmInventory(model, price) {
  const { logBinFactor, minBinId, maxBinId, quoteLiquidityPerBin, poolOrderReversed } = model;
  const activeBin = binIdAtPrice(model, price);
  const firstBaseBin = Math.max(minBinId, activeBin + 1);
  const baseBins = Math.max(0, maxBinId - firstBaseBin + 1);
  const quoteBins = Math.max(0, Math.min(maxBinId + 1, activeBin) - minBinId);
  // Sum the reciprocal bin prices as a geometric series.
  let baseNow = baseBins ? quoteLiquidityPerBin / nativeBinPrice(model, firstBaseBin) *
    (Math.expm1(-baseBins * logBinFactor) / Math.expm1(-logBinFactor)) : 0;
  let quoteNow = quoteBins * quoteLiquidityPerBin;
  const inRange = activeBin >= minBinId && activeBin <= maxBinId;
  if (inRange) {
    const binPrice = nativeBinPrice(model, activeBin);
    const nativePrice = poolOrderReversed ? 1 / price : price;
    const halfWidth = binHalfWidth(logBinFactor, binPrice, nativePrice);
    const quoteFraction = clamp(0.5 + (nativePrice - binPrice) / (2 * halfWidth), 0, 1);
    baseNow += (1 - quoteFraction) * quoteLiquidityPerBin / binPrice;
    quoteNow += quoteFraction * quoteLiquidityPerBin;
  }
  const positionState = inRange ? "IN_RANGE" :
    (activeBin < minBinId) !== poolOrderReversed ? "BELOW_RANGE_100_BASE" : "ABOVE_RANGE_100_QUOTE";
  if (poolOrderReversed) [baseNow, quoteNow] = [quoteNow, baseNow];
  return { baseNow, quoteNow, positionState };
}

function dlmmBinBounds(minPrice, maxPrice, binStep, grid, {
  poolMinBinId = MIN_DLMM_BIN_ID, poolMaxBinId = MAX_DLMM_BIN_ID,
} = {}) {
  const logBinFactor = Math.log1p(binStep / 10_000);
  const binAt = (price) => {
    const bin = Math.log(dlmmPriceOnUiGrid(price, grid)) / logBinFactor;
    const nearest = Math.round(bin);
    const nativeBin = grid.poolOrderReversed ? -nearest : nearest;
    // A price already on the grid should not snap out due to floating-point logarithms.
    const exactPow = (1 + binStep / 10_000) ** nativeBin;
    return uiPrice(Math.exp(nativeBin * logBinFactor), grid) === price ||
      uiPrice(exactPow, grid) === price ? nearest : bin;
  };
  const lowerBin = Math.floor(binAt(minPrice));
  const upperBin = Math.max(lowerBin + 1, Math.ceil(binAt(maxPrice)));
  const [minBinId, maxBinId] = grid.poolOrderReversed ? [0 - upperBin, 0 - lowerBin] : [lowerBin, upperBin];
  if (!Number.isSafeInteger(minBinId) || !Number.isSafeInteger(maxBinId) ||
      !Number.isSafeInteger(poolMinBinId) || !Number.isSafeInteger(poolMaxBinId) || poolMinBinId >= poolMaxBinId ||
      minBinId < Math.max(MIN_DLMM_BIN_ID, poolMinBinId) || maxBinId > Math.min(MAX_DLMM_BIN_ID, poolMaxBinId) ||
      !Number.isFinite(Math.exp(maxBinId * logBinFactor)) || Math.exp(minBinId * logBinFactor) <= 0) {
    throw new ReplayBlockedError("GRID_BOUNDS_EXCEEDED", "Snapped range exceeds Meteora DLMM bin bounds.", 422,
      { binStep, minBinId: Number.isFinite(minBinId) ? minBinId : null, maxBinId: Number.isFinite(maxBinId) ? maxBinId : null,
        poolMinBinId, poolMaxBinId });
  }
  return { logBinFactor, minBinId, maxBinId, activeBinCount: maxBinId - minBinId + 1 };
}

function readConcentratedRangePct(rangePct) {
  const pct = Number(rangePct);
  if (!Number.isFinite(pct) || pct < 0.05 || pct > 95) {
    throw new RangeError("rangePct must be between 0.05 and 95");
  }
  return pct;
}

export function countDlmmBins(rangePct, binStep, {
  currentPrice, priceDecimalShift = 0, poolOrderReversed = false, poolMinBinId, poolMaxBinId,
} = {}) {
  const width = readConcentratedRangePct(rangePct) / 100;
  if (currentPrice === undefined) {
    // With no entry price, budget for both ends rounding out on the absolute bin grid.
    return Math.ceil((Math.log1p(width) - Math.log1p(-width)) / Math.log1p(binStep / 10_000)) + 2;
  }
  return dlmmBinBounds(currentPrice * (1 - width), currentPrice * (1 + width), binStep,
    { priceDecimalShift, poolOrderReversed }, { poolMinBinId, poolMaxBinId }).activeBinCount;
}

function computeDlmmDepositSplit({ currentPrice, minPrice, maxPrice, depositUsd, binStep, grid, poolMinBinId, poolMaxBinId }) {
  const { logBinFactor, minBinId, maxBinId, activeBinCount } = dlmmBinBounds(minPrice, maxPrice, binStep, grid,
    { poolMinBinId, poolMaxBinId });
  if (activeBinCount > MAX_METEORA_DLMM_BINS) {
    throw new ReplayBlockedError("DLMM_BIN_LIMIT_EXCEEDED",
      `Meteora DLMM range spans ${activeBinCount} bins. The protocol allows at most 1,400 bins.`, 422,
      { binStep, activeBinCount, maxBins: MAX_METEORA_DLMM_BINS });
  }
  const dlmm = { ...grid, logBinFactor, minBinId, maxBinId, quoteLiquidityPerBin: 1 };
  const unit = evaluateDlmmInventory(dlmm, currentPrice);
  // Fund equal quote liquidity per bin, scaled so the entry inventory is worth the deposit.
  dlmm.quoteLiquidityPerBin = depositUsd / (unit.baseNow * currentPrice + unit.quoteNow);
  const { baseNow, quoteNow, positionState } = evaluateDlmmInventory(dlmm, currentPrice);
  const bounds = uiPriceBounds(Math.exp(minBinId * logBinFactor), Math.exp(maxBinId * logBinFactor), grid);
  // Measure fee concentration in the same quote currency in either pool orientation.
  const feeGrid = grid.poolOrderReversed ? {
    ...dlmm, poolOrderReversed: false, priceDecimalShift: -grid.priceDecimalShift,
    minBinId: 0 - maxBinId, maxBinId: 0 - minBinId, quoteLiquidityPerBin: 1,
  } : dlmm;
  const feeUnit = grid.poolOrderReversed ? evaluateDlmmInventory(feeGrid, currentPrice) : unit;
  const feeLiquidityPerBin = depositUsd / (feeUnit.baseNow * currentPrice + feeUnit.quoteNow);
  const binPrice = nativeBinPrice(feeGrid, binIdAtPrice(feeGrid, currentPrice));
  const halfWidth = binHalfWidth(logBinFactor, binPrice, currentPrice);
  // Match the active bin's local inventory slope d(base)/d(price) to -L / (2 * price^(3/2)).
  const equivalentLiquidity = positionState === "IN_RANGE"
    ? currentPrice ** 1.5 * feeLiquidityPerBin / (binPrice * halfWidth) : 0;
  return {
    fullRange: false, currentPrice, ...bounds, depositUsd, dlmm, dlmmBinCount: activeBinCount,
    baseAmount: baseNow, quoteAmount: quoteNow,
    capitalEfficiency: round(equivalentLiquidity / fullRangeLiquidity(depositUsd, currentPrice), 2),
    rangeStatus: positionState === "IN_RANGE" ? positionState : positionState.split("_100_")[0],
  };
}

// Orca Whirlpool tick_math.rs uses Q96 multipliers for positive ticks and Q64 for negative ticks.
const ORCA_POSITIVE_TICK_FACTORS = [
  79232123823359799118286999567n, 79236085330515764027303304731n, 79244008939048815603706035061n,
  79259858533276714757314932305n, 79291567232598584799939703904n, 79355022692464371645785046466n,
  79482085999252804386437311141n, 79736823300114093921829183326n, 80248749790819932309965073892n,
  81282483887344747381513967011n, 83390072131320151908154831281n, 87770609709833776024991924138n,
  97234110755111693312479820773n, 119332217159966728226237229890n, 179736315981702064433883588727n,
  407748233172238350107850275304n, 2098478828474011932436660412517n, 55581415166113811149459800483533n,
  38992368544603139932233054999993551n,
];
const ORCA_NEGATIVE_TICK_FACTORS = [
  18445821805675392311n, 18444899583751176498n, 18443055278223354162n,
  18439367220385604838n, 18431993317065449817n, 18417254355718160513n,
  18387811781193591352n, 18329067761203520168n, 18212142134806087854n,
  17980523815641551639n, 17526086738831147013n, 16651378430235024244n,
  15030750278693429944n, 12247334978882834399n, 8131365268884726200n,
  3584323654723342297n, 696457651847595233n, 26294789957452057n, 37481735321082n,
];

export function sqrtPriceFromTickIndex(tick) {
  if (!Number.isInteger(tick) || tick < MIN_CLMM_TICK || tick > MAX_CLMM_TICK) throw new RangeError("Orca tick index is out of range");
  const factors = tick < 0 ? ORCA_NEGATIVE_TICK_FACTORS : ORCA_POSITIVE_TICK_FACTORS;
  const fractionalBits = tick < 0 ? 64n : 96n;
  let ratio = 1n << fractionalBits;
  const absoluteTick = Math.abs(tick);
  for (const [bit, factor] of factors.entries()) {
    if (absoluteTick & (1 << bit)) ratio = (ratio * factor) >> fractionalBits;
  }
  return ratio >> (fractionalBits - 64n);
}

function clmmTickPrice(tick) {
  return (Number(sqrtPriceFromTickIndex(tick)) / 2 ** 64) ** 2;
}

const RAYDIUM_MAX_TICK_PRICE = (Number(79226673521066979257578248091n) / 2 ** 64) ** 2;

function clmmUpperTickPrice(tick) {
  return tick === MAX_CLMM_TICK ? Math.max(clmmTickPrice(tick), RAYDIUM_MAX_TICK_PRICE) : clmmTickPrice(tick);
}

export function snapClmmRangeToTickGrid(uiMin, uiMax, tickSpacing, priceDecimalShift = 0, poolOrderReversed = false) {
  const grid = { priceDecimalShift, poolOrderReversed };
  let lowerTick, upperTick;
  if (Number.isInteger(tickSpacing) && tickSpacing >= FULL_RANGE_ONLY_TICK_SPACING_THRESHOLD) {
    upperTick = Math.floor(MAX_CLMM_TICK / tickSpacing) * tickSpacing;
    lowerTick = -upperTick;
    const fullBounds = uiPriceBounds(clmmTickPrice(lowerTick), clmmUpperTickPrice(upperTick), grid);
    if (uiMin < fullBounds.minPrice || uiMax > fullBounds.maxPrice) {
      throw new ReplayBlockedError("GRID_BOUNDS_EXCEEDED", "Requested range exceeds full-range-only CLMM tick bounds.", 422,
        { tickSpacing, lowerTick, upperTick });
    }
    return {
      ...fullBounds,
      lowerTick, upperTick, tickSpacing, ...grid,
      snappedTickStepSpan: (upperTick - lowerTick) / tickSpacing,
    };
  } else {
    const [rawMin, rawMax] = nativePriceBounds(uiMin, uiMax, grid);
    const minGridTick = Math.ceil(MIN_CLMM_TICK / tickSpacing) * tickSpacing;
    const maxGridTick = Math.floor(MAX_CLMM_TICK / tickSpacing) * tickSpacing;
    lowerTick = clamp(Math.floor((Math.log(rawMin) / Math.log(1.0001)) / tickSpacing) * tickSpacing, minGridTick, maxGridTick);
    upperTick = clamp(Math.max(lowerTick + tickSpacing,
      Math.ceil((Math.log(rawMax) / Math.log(1.0001)) / tickSpacing) * tickSpacing), minGridTick, maxGridTick);
    // Align snapped endpoints monotonically against exact protocol Q64.64 tick prices in UI space.
    if (poolOrderReversed) {
      while (lowerTick >= MIN_CLMM_TICK && uiPrice(clmmTickPrice(lowerTick), grid) < uiMax) {
        lowerTick -= tickSpacing;
      }
      while (lowerTick >= MIN_CLMM_TICK && lowerTick + tickSpacing <= MAX_CLMM_TICK &&
          uiPrice(clmmTickPrice(lowerTick + tickSpacing), grid) >= uiMax) {
        lowerTick += tickSpacing;
      }
    } else {
      while (lowerTick >= MIN_CLMM_TICK && uiPrice(clmmTickPrice(lowerTick), grid) > uiMin) {
        lowerTick -= tickSpacing;
      }
      while (lowerTick >= MIN_CLMM_TICK && lowerTick + tickSpacing <= MAX_CLMM_TICK &&
          uiPrice(clmmTickPrice(lowerTick + tickSpacing), grid) <= uiMin) {
        lowerTick += tickSpacing;
      }
    }
    upperTick = Math.max(lowerTick + tickSpacing, upperTick);
    if (upperTick >= MIN_CLMM_TICK && upperTick <= MAX_CLMM_TICK) {
      if (poolOrderReversed) {
        while (upperTick <= MAX_CLMM_TICK && uiPrice(clmmUpperTickPrice(upperTick), grid) > uiMin) {
          upperTick += tickSpacing;
        }
        while (upperTick <= MAX_CLMM_TICK && upperTick - tickSpacing >= lowerTick + tickSpacing &&
            uiPrice(clmmUpperTickPrice(upperTick - tickSpacing), grid) <= uiMin) {
          upperTick -= tickSpacing;
        }
      } else {
        while (upperTick <= MAX_CLMM_TICK && uiPrice(clmmUpperTickPrice(upperTick), grid) < uiMax) {
          upperTick += tickSpacing;
        }
        while (upperTick <= MAX_CLMM_TICK && upperTick - tickSpacing >= lowerTick + tickSpacing &&
            uiPrice(clmmUpperTickPrice(upperTick - tickSpacing), grid) >= uiMax) {
          upperTick -= tickSpacing;
        }
      }
    }
  }
  if (!(lowerTick >= MIN_CLMM_TICK && upperTick <= MAX_CLMM_TICK)) {
    throw new ReplayBlockedError("GRID_BOUNDS_EXCEEDED", "Snapped range exceeds CLMM tick bounds.", 422,
      { tickSpacing, lowerTick: Number.isFinite(lowerTick) ? lowerTick : null, upperTick: Number.isFinite(upperTick) ? upperTick : null });
  }
  return {
    ...uiPriceBounds(clmmTickPrice(lowerTick), clmmUpperTickPrice(upperTick), grid),
    lowerTick, upperTick, tickSpacing, ...grid,
    snappedTickStepSpan: (upperTick - lowerTick) / tickSpacing,
  };
}

function valueDepositSplit(split, depositUsd, basePriceUsd, quotePriceUsd) {
  const baseUsd = split.baseAmount * basePriceUsd;
  const quoteUsd = split.quoteAmount * quotePriceUsd;
  return { ...split, dlmmBinCount: split.dlmmBinCount ?? null,
    dlmmMinBinId: split.dlmm?.minBinId ?? null, dlmmMaxBinId: split.dlmm?.maxBinId ?? null,
    depositUsd, basePriceUsd, quotePriceUsd, baseUsd: round(baseUsd, 2), quoteUsd: round(quoteUsd, 2),
    basePct: round(baseUsd / (baseUsd + quoteUsd) * 100, 2), quotePct: round(quoteUsd / (baseUsd + quoteUsd) * 100, 2) };
}

/**
 * Generate a 31-point Concentrated IL vs Net Fee Payoff Curve (-50% to +100% price shock)
 * plus the first and last sampled shocks where (LP + Fees) >= HODL.
 */
export function generatePayoffCurve({
  split, centerPrice = split.currentPrice,
  centerQuoteUsd = split.quotePriceUsd ?? 1, centerBaseUsd = centerPrice * centerQuoteUsd,
  estimatedFeesUsd = 0,
}) {
  const shocks = [
    -50, -45, -40, -35, -30, -25, -20, -17.5, -15, -12.5, -10, -7.5, -5, -2.5, 0,
    2.5, 5, 7.5, 10, 12.5, 15, 20, 25, 30, 40, 50, 60, 70, 80, 90, 100,
  ];
  const fees = Math.max(0, Number(estimatedFeesUsd) || 0);
  const points = shocks.map((shockPct) => {
    const multiplier = 1 + shockPct / 100;
    const targetPrice = centerPrice * multiplier;
    const ev = evaluateClmmAtPrice({ split, targetPrice,
      basePriceUsd: centerBaseUsd * multiplier, quotePriceUsd: centerQuoteUsd });
    const lpWithFeesUsd = ev.lpUsd + fees;
    return {
      shockPct,
      price: round(targetPrice, targetPrice < 0.01 ? 8 : targetPrice < 1 ? 5 : 3),
      hodlUsd: round(ev.hodlUsd, 2),
      lpNoFeesUsd: round(ev.lpUsd, 2),
      lpWithFeesUsd: round(lpWithFeesUsd, 2),
      ilUsd: round(ev.ilUsd, 2),
      ilPct: round(ev.ilPct, 3),
      netVsHodlUsd: round(lpWithFeesUsd - ev.hodlUsd, 2),
      beatsHodl: lpWithFeesUsd >= ev.hodlUsd - 1e-9,
    };
  });

  // Find lower & upper shock bounds where LP + Fees beats HODL
  const positivePoints = points.filter((pt) => pt.beatsHodl);
  const lowerBreakevenShockPct = positivePoints[0]?.shockPct ?? null;
  const upperBreakevenShockPct = positivePoints.at(-1)?.shockPct ?? null;

  return {
    points,
    lowerBreakevenShockPct,
    upperBreakevenShockPct,
  };
}

function rawFeeInteger(value, name) {
  if (typeof value === "bigint") return value;
  if (Number.isSafeInteger(value) || (typeof value === "string" && /^\d+$/.test(value))) return BigInt(value);
  throw new Error(`Invalid ${name}: expected an exact base-unit integer`);
}

export function calibrateOrcaIntegerFee({
  inputAmountRaw,
  inputTransferFeeRaw = 0n,
  feeRateRaw,
  protocolFeeRateRaw,
  realizedLpFeeRaw,
  realizedProtocolFeeRaw,
}) {
  const input = rawFeeInteger(inputAmountRaw, "inputAmountRaw");
  const transferFee = rawFeeInteger(inputTransferFeeRaw, "inputTransferFeeRaw");
  const feeRate = rawFeeInteger(feeRateRaw, "feeRateRaw");
  const protocolRate = rawFeeInteger(protocolFeeRateRaw, "protocolFeeRateRaw");
  const realizedLp = rawFeeInteger(realizedLpFeeRaw, "realizedLpFeeRaw");
  const realizedProtocol = rawFeeInteger(realizedProtocolFeeRaw, "realizedProtocolFeeRaw");
  const effectiveInput = input - transferFee;
  if (transferFee < 0n || effectiveInput <= 0n || feeRate <= 0n || feeRate > 1_000_000n ||
      protocolRate < 0n || protocolRate > 10_000n || realizedLp < 0n || realizedProtocol < 0n) {
    throw new Error("Invalid Orca fee calibration amounts or rates");
  }

  const predictedGross = (effectiveInput * feeRate + 999_999n) / 1_000_000n;
  const predictedProtocol = (predictedGross * protocolRate) / 10_000n;
  const predictedLp = predictedGross - predictedProtocol;
  const realizedGross = realizedLp + realizedProtocol;
  const grossDelta = predictedGross - realizedGross;
  const lpDelta = predictedLp - realizedLp;
  const protocolDelta = predictedProtocol - realizedProtocol;
  return {
    effectiveInputRaw: effectiveInput.toString(),
    predicted: {
      grossFeeRaw: predictedGross.toString(), lpFeeRaw: predictedLp.toString(), protocolFeeRaw: predictedProtocol.toString(),
    },
    realized: {
      grossFeeRaw: realizedGross.toString(), lpFeeRaw: realizedLp.toString(), protocolFeeRaw: realizedProtocol.toString(),
    },
    delta: {
      grossFeeDeltaRaw: grossDelta.toString(), lpFeeDeltaRaw: lpDelta.toString(), protocolFeeDeltaRaw: protocolDelta.toString(),
      deltaBps: realizedGross === 0n ? null : Number(grossDelta) / Number(realizedGross) * 10_000,
    },
    exactIntegerMatch: grossDelta === 0n && lpDelta === 0n && protocolDelta === 0n,
  };
}

export function assertDualCurrencyOhlcvRatio(candle) {
  const matches = (baseUsd, quoteUsd, ratio) => Math.abs(baseUsd / quoteUsd - ratio) / ratio <= 1e-4;
  const width = candle.length;
  if ((width === 10 && !matches(candle[6], candle[7], candle[1])) ||
      ((width === 8 || width === 10) && !matches(candle[width - 2], candle[width - 1], candle[4]))) {
    throw new ReplayBlockedError("INCONSISTENT_OHLCV_RATIO",
      "Inconsistent dual-currency OHLCV candle: baseUsd / quoteUsd does not match pool ratio", 422);
  }
}

/**
 * Replay real CoinGecko OHLCV historical candles chronologically for a concentrated or full-range LP position.
 * Candles contain ratio OHLC, USD volume and optionally both USD closes.
 */
export function replayHistoricalOhlcv({
  candles,
  depositUsd = 10000,
  rangePct = 10,
  fullRange = false,
  poolTvlUsd,
  feeRatePct,
  protocolCutPct,
  timeframe = "hour",
  customMinPrice = null,
  customMaxPrice = null,
  binStep = null,
  poolMinBinId = MIN_DLMM_BIN_ID,
  poolMaxBinId = MAX_DLMM_BIN_ID,
  currentSpot = null,
  windowStartTs = null,
  windowEndTs = null,
  tickSpacing = null,
  priceDecimalShift = 0,
  poolOrderReversed = false,
  pricingModel = fullRange ? "amm-v2-constant-product" :
    binStep > 0 ? "meteora-dlmm-discrete-bins" : "clmm-continuous",
}) {
  if (fullRange && binStep > 0) {
    throw new ReplayBlockedError("DLMM_FULL_RANGE_UNSUPPORTED",
      "Meteora DLMM uses discrete bins (max 1,400 bins) and does not support constant-product full range.", 422);
  }
  const tvl = Number(poolTvlUsd);
  const feeRate = Number(feeRatePct);
  const protocolCut = Number(protocolCutPct);
  const deposit = Number(depositUsd);
  if (!Number.isFinite(tvl) || tvl <= 0) {
    throw new Error("Invalid or missing poolTvlUsd: live positive pool TVL is required (fail-closed)");
  }
  if (!Number.isFinite(feeRate) || feeRate <= 0 || feeRate > 100) {
    throw new Error("Invalid or missing feeRatePct: require 0 < feeRatePct <= 100 (fail-closed)");
  }
  if (!Number.isFinite(deposit) || deposit <= 0) throw new Error("Invalid depositUsd: require a positive deposit");
  if (protocolCutPct == null || protocolCutPct === "" || !Number.isFinite(protocolCut) || protocolCut < 0 || protocolCut > 100) {
    throw new Error("Invalid or missing protocolCutPct: require 0 <= protocolCutPct <= 100");
  }

  if (!Array.isArray(candles) || candles.length < 2) {
    throw new Error("Need at least 2 OHLCV candles to run historical LP replay");
  }
  if (!["day", "hour"].includes(timeframe)) throw new Error("Invalid OHLCV timeframe");
  const fixedTickRange = !(binStep > 0) && Number.isInteger(tickSpacing) &&
    tickSpacing >= FULL_RANGE_ONLY_TICK_SPACING_THRESHOLD;
  const effectiveFullRange = fullRange || fixedTickRange;
  const constantProduct = fullRange && !fixedTickRange;
  const fixedTickModel = tickSpacing === ORCA_SPLASH_TICK_SPACING ? "orca-splash-full-range" : "orca-full-range-only";
  const isDlmm = pricingModel === "meteora-dlmm-discrete-bins";
  const validModel = (fixedTickRange && pricingModel === fixedTickModel) ||
    (fullRange ? pricingModel === "amm-v2-constant-product" :
      pricingModel === "clmm-continuous" || (isDlmm && Number.isSafeInteger(binStep) && binStep > 0));
  if (!validModel) throw new Error("Invalid pricingModel or binStep for replay range");
  if (fixedTickRange) pricingModel = fixedTickModel;
  if (!Number.isInteger(priceDecimalShift) || Math.abs(priceDecimalShift) > 255 || typeof poolOrderReversed !== "boolean") {
    throw new Error("Invalid pool grid price orientation");
  }
  const width = candles[0]?.length;
  if (![6, 8, 10].includes(width) || candles.some((row) => !Array.isArray(row) || row.length !== width ||
    row.some((value) => !Number.isFinite(Number(value)) || value == null || value === "") ||
    !Number.isSafeInteger(Number(row[0])) || Number(row[5]) < 0 ||
    row.slice(1, 5).some((value) => Number(value) <= 0) || row.slice(6).some((value) => Number(value) <= 0))) {
    throw new Error("Invalid OHLCV candle in replay");
  }
  const sorted = candles.map((row) => row.map(Number)).sort((a, b) => a[0] - b[0]);
  sorted.forEach(assertDualCurrencyOhlcvRatio);
  if (sorted.some((row, i) => i > 0 && row[0] === sorted[i - 1][0])) throw new Error("Duplicate OHLCV timestamp");

  const first = sorted[0];
  const last = sorted.at(-1);
  const hasWindow = Number.isSafeInteger(windowStartTs) && Number.isSafeInteger(windowEndTs) && windowEndTs >= windowStartTs;
  if (hasWindow && (first[0] < windowStartTs || last[0] > windowEndTs)) {
    throw new Error("OHLCV candle timestamps must be within the declared replay window");
  }
  const entryPrice = first[1];
  const endPrice = last[4];
  const entryQuoteUsd = first[7] ?? 1;
  const entryBaseUsd = width === 10 ? first[6] : entryPrice * entryQuoteUsd;
  const closeBaseIndex = width === 10 ? 8 : 6;
  const closeQuoteIndex = closeBaseIndex + 1;
  const endBaseUsd = last[closeBaseIndex] ?? endPrice;
  const endQuoteUsd = last[closeQuoteIndex] ?? 1;
  const pct = readConcentratedRangePct(rangePct);
  const snapTicks = !effectiveFullRange && !isDlmm && Number.isInteger(tickSpacing) && tickSpacing > 0;
  const grid = { priceDecimalShift, poolOrderReversed };
  const fullMin = customMinPrice > 0 ? Math.min(entryPrice, Number(customMinPrice)) : entryPrice;
  const fullMax = customMaxPrice > 0 ? Math.max(entryPrice, Number(customMaxPrice)) : entryPrice;
  const fullRangeBounds = fixedTickRange
    ? snapClmmRangeToTickGrid(fullMin, fullMax, tickSpacing, priceDecimalShift, poolOrderReversed) : null;
  const splitAtPrice = (currentPrice, baseUsd, quoteUsd) => {
    const depositInQuote = deposit / quoteUsd;
    if (effectiveFullRange) {
      return valueDepositSplit(computeClmmDepositSplit({
        currentPrice, ...fullRangeBounds, depositUsd: depositInQuote, fullRange: constantProduct,
      }),
        deposit, baseUsd, quoteUsd);
    }
    const minPrice = customMinPrice > 0 ? Number(customMinPrice) : currentPrice * (1 - pct / 100);
    const maxPrice = customMaxPrice > minPrice ? Number(customMaxPrice) : currentPrice * (1 + pct / 100);
    if (isDlmm) {
      return valueDepositSplit(computeDlmmDepositSplit({
        currentPrice, minPrice, maxPrice, depositUsd: depositInQuote, binStep, grid, poolMinBinId, poolMaxBinId,
      }), deposit, baseUsd, quoteUsd);
    }
    const bounds = snapTicks ? snapClmmRangeToTickGrid(minPrice, maxPrice, tickSpacing, priceDecimalShift, poolOrderReversed)
      : { minPrice, maxPrice };
    return {
      ...valueDepositSplit(computeClmmDepositSplit({ currentPrice, ...bounds, depositUsd: depositInQuote }),
        deposit, baseUsd, quoteUsd),
      ...bounds,
    };
  };
  const splitAtEntry = splitAtPrice(entryPrice, entryBaseUsd, entryQuoteUsd);
  // Re-centering can fail even when the original position can still be valued at this price.
  const tryRecenterSplit = (price, baseUsd, quoteUsd) => {
    try {
      return { split: splitAtPrice(price, baseUsd, quoteUsd), blocked: null };
    } catch (err) {
      if (!(err instanceof ReplayBlockedError) ||
          !["GRID_BOUNDS_EXCEEDED", "DLMM_BIN_LIMIT_EXCEEDED"].includes(err.code)) throw err;
      return { split: null, blocked: { code: err.code, message: err.message, details: err.details } };
    }
  };
  const closeSizing = tryRecenterSplit(endPrice, endBaseUsd, endQuoteUsd);
  if (currentSpot && ![currentSpot.price, currentSpot.basePriceUsd, currentSpot.quotePriceUsd]
    .every((value) => Number.isFinite(value) && value > 0)) throw new Error("Invalid current pool spot");
  const { split: splitAtCurrent, blocked: currentSizingBlocked } = currentSpot
    ? tryRecenterSplit(currentSpot.price, currentSpot.basePriceUsd, currentSpot.quotePriceUsd) : closeSizing;
  const { minPrice, maxPrice } = splitAtEntry;
  const tickBounds = fullRangeBounds ?? (snapTicks ? splitAtEntry : null);
  const gridDetails = tickBounds ? {
    ...grid, tickSpacing, lowerTick: tickBounds.lowerTick, upperTick: tickBounds.upperTick,
    snappedTickStepSpan: tickBounds.snappedTickStepSpan,
  } : isDlmm ? { ...grid, binStep, minBinId: splitAtEntry.dlmm.minBinId, maxBinId: splitAtEntry.dlmm.maxBinId,
    dlmmBinCount: splitAtEntry.dlmmBinCount } : {};
  const candleSec = timeframe === "day" ? 86400 : 3600;
  const spanSeconds = hasWindow ? Math.max(candleSec, windowEndTs - windowStartTs + candleSec)
    : last[0] - first[0] + candleSec;
  const expectedCandles = Math.max(sorted.length, Math.round(spanSeconds / candleSec));
  const missingCandleCount = expectedCandles - sorted.length;
  const candleCoverage = {
    expectedCandles,
    missingCandleCount,
    unknownGapCandles: missingCandleCount,
    unknownGapPct: round((missingCandleCount / expectedCandles) * 100, 1),
    candleCoveragePct: round((sorted.length / expectedCandles) * 100, 1),
  };

  const grossFeeFrac = feeRate / 100;
  const lpKeepFrac = 1 - protocolCut / 100;
  const netLpFeeFrac = grossFeeFrac * lpKeepFrac;
  const tvlShare = 1 / (1 + tvl / deposit);

  // Apply a capped concentration multiplier to the TVL estimate and report the unboosted baseline.
  const effectiveConcentrationBoost = concentrationFeeBoost(splitAtEntry);
  const boostedDeposit = deposit * effectiveConcentrationBoost;
  const totalLiquidity = tvl + boostedDeposit;
  const effectiveFeeShare = Math.min(1 - Number.EPSILON, Number.isFinite(totalLiquidity)
    ? boostedDeposit / totalLiquidity : 1 / (1 + tvl / deposit / effectiveConcentrationBoost));

  let cumulativeFeesUsd = 0;
  let conservativeFeesUsd = 0;
  let totalVolumeUsd = 0;
  let inRangeVolumeUsd = 0;
  let inRangeCandlesWeighted = 0;
  let maxOutOfRangeStreak = 0;
  let curOutStreak = 0;
  let peakNetUsd = deposit;
  let maxDrawdownPct = 0;

  const scaledLogReturns = [];
  const timeline = [];
  let finalEval;

  for (let i = 0; i < sorted.length; i++) {
    const candle = sorted[i];
    const [ts, o, h, l, c, volUsd] = candle;
    const baseUsd = candle[closeBaseIndex] ?? c;
    const quoteUsd = candle[closeQuoteIndex] ?? 1;
    const high = Math.max(o, h, l, c);
    const low = Math.min(o, h, l, c);
    totalVolumeUsd += volUsd;

    if (i > 0) {
      const prev = sorted[i - 1];
      const dtSec = ts - prev[0];
      // Sorted timestamps are unique, so the elapsed time is always positive.
      scaledLogReturns.push(Math.log(c / prev[4]) / Math.sqrt(dtSec / candleSec));
    }

    let inRangeFraction = 1;
    if (isDlmm) {
      const { dlmm } = splitAtEntry;
      const b1 = binIdAtPrice(dlmm, low);
      const b2 = binIdAtPrice(dlmm, high);
      const lowBin = Math.min(b1, b2);
      const highBin = Math.max(b1, b2);
      const overlappingBins = Math.min(highBin, dlmm.maxBinId) - Math.max(lowBin, dlmm.minBinId) + 1;
      inRangeFraction = Math.max(0, overlappingBins) / (highBin - lowBin + 1);
    } else if (!constantProduct && high === low) {
      inRangeFraction = poolOrderReversed
        ? (low > minPrice && low <= maxPrice ? 1 : 0)
        : (low >= minPrice && low < maxPrice ? 1 : 0);
    } else if (!constantProduct) {
      if (high < minPrice || low > maxPrice) {
        inRangeFraction = 0;
      } else {
        const overlapLow = Math.max(low, minPrice);
        const overlapHigh = Math.min(high, maxPrice);
        inRangeFraction = clamp(logPriceSpan(overlapLow, overlapHigh) / logPriceSpan(low, high), 0, 1);
      }
    }

    inRangeVolumeUsd += volUsd * inRangeFraction;
    inRangeCandlesWeighted += inRangeFraction;
    if (inRangeFraction === 0) {
      // Keep the elapsed streak when out-of-range observations bracket a gap.
      if (curOutStreak > 0) curOutStreak += Math.max(0, Math.round((ts - sorted[i - 1][0]) / candleSec) - 1);
      curOutStreak++;
      if (curOutStreak > maxOutOfRangeStreak) maxOutOfRangeStreak = curOutStreak;
    } else {
      curOutStreak = 0;
    }

    const baseCandleFee = volUsd * netLpFeeFrac * tvlShare * inRangeFraction;
    conservativeFeesUsd += baseCandleFee;
    cumulativeFeesUsd += volUsd * netLpFeeFrac * effectiveFeeShare * inRangeFraction;

    const ev = evaluateClmmAtPrice({ split: splitAtEntry, targetPrice: c, basePriceUsd: baseUsd, quotePriceUsd: quoteUsd });
    finalEval = ev;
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
      lpValueUsd: round(ev.lpUsd, 2),
      hodlValueUsd: round(ev.hodlUsd, 2),
      netValueUsd: round(netValueUsd, 2),
      ilUsd: round(ev.ilUsd, 2),
      ilPct: round(ev.ilPct, 3),
    });
  }

  const spanDays = spanSeconds / 86400;
  const periodsPerYear = (365 * 86400) / candleSec;

  let realizedVolAnnPct = 0;
  const n = scaledLogReturns.length;
  if (n >= 2) {
    const mean = scaledLogReturns.reduce((a, b) => a + b, 0) / n;
    const variance = scaledLogReturns.reduce((a, r) => a + (r - mean) ** 2, 0) / Math.max(1, n - 1);
    realizedVolAnnPct = Math.sqrt(Math.max(0, variance) * periodsPerYear) * 100;
  }

  const observedTimeInRangePct = (inRangeCandlesWeighted / sorted.length) * 100;
  const timeInRangePct = (inRangeCandlesWeighted / expectedCandles) * 100;
  const endNetValueUsd = finalEval.lpUsd + cumulativeFeesUsd;
  const netPnlUsd = endNetValueUsd - deposit;
  const netPnlPct = (netPnlUsd / deposit) * 100;
  const netVsHodlUsd = finalEval.ilUsd + cumulativeFeesUsd;
  const netVsHodlPct = finalEval.hodlUsd > 0 ? (netVsHodlUsd / finalEval.hodlUsd) * 100 : 0;
  const annualizedFeeAprPct = (cumulativeFeesUsd / deposit) * (365 / spanDays) * 100;
  const conservativeFeeAprPct = (conservativeFeesUsd / deposit) * (365 / spanDays) * 100;
  const annualizedNetVsHodlAprPct = (netVsHodlUsd / deposit) * (365 / spanDays) * 100;

  const dailyFeeRunRate = cumulativeFeesUsd / spanDays;
  const realizedIlAbsUsd = Math.abs(Math.min(0, finalEval.ilUsd));
  const breakevenReached = cumulativeFeesUsd >= realizedIlAbsUsd;
  const breakevenDaysForIl = realizedIlAbsUsd <= 0.01 || breakevenReached ? 0 :
    dailyFeeRunRate <= 0 ? null : round(realizedIlAbsUsd / dailyFeeRunRate, 1);

  // Deterministic Risk Grade & Risk Warnings
  const warnings = [];
  if (!effectiveFullRange) {
    warnings.push("1x TVL pro-rata is a uniform-TVL baseline. Estimating an active-liquidity floor requires historical tick-array or bin liquidity.");
  }
  let riskScore = 20; // higher = riskier (0-100)
  if (timeInRangePct < 85) {
    const lowInRangeTime = timeInRangePct < 60;
    riskScore += lowInRangeTime ? 30 : 14;
    if (missingCandleCount > 0) {
      warnings.push(`Only ${timeInRangePct.toFixed(1)}% of the backtest window was confirmed in range.`);
    } else {
      const inactivePct = (100 - timeInRangePct).toFixed(1);
      warnings.push(lowInRangeTime
        ? `Price spent ${inactivePct}% of backtest out of range earning $0 fees.`
        : `Range went inactive for ${inactivePct}% of historical candles.`);
    }
  }
  const { candleCoveragePct } = candleCoverage;
  if (candleCoveragePct < 80) {
    warnings.push(`SPARSE_CANDLE_COVERAGE: Only ${sorted.length}/${expectedCandles} (${candleCoveragePct}%) expected ${timeframe} candles observed; ${missingCandleCount} gap periods have unknown price path.`);
    riskScore += candleCoveragePct < 50 ? 35 : 15;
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
    split: splitAtEntry,
    centerPrice: endPrice,
    centerBaseUsd: endBaseUsd,
    centerQuoteUsd: endQuoteUsd,
    estimatedFeesUsd: cumulativeFeesUsd,
  });
  const windowFeeRatePct = (realizedIlAbsUsd / deposit) * 100;
  const inRangeVolumeShare = totalVolumeUsd > 0 ? inRangeVolumeUsd / totalVolumeUsd : 0;
  const feePerDollarDailyVolume = netLpFeeFrac * effectiveFeeShare * inRangeVolumeShare;
  const breakevenFeeVsIl = {
    realizedIlAbsUsd: round(realizedIlAbsUsd, 2),
    earnedFeesUsd: round(cumulativeFeesUsd, 2),
    conservativeFeesUsd: round(conservativeFeesUsd, 2),
    feeShortfallOrSurplusUsd: round(cumulativeFeesUsd - realizedIlAbsUsd, 2),
    feeCoverageRatio: realizedIlAbsUsd > 0 ? round(cumulativeFeesUsd / realizedIlAbsUsd, 3) : null,
    breakevenReached,
    inRangeVolumeSharePct: round(inRangeVolumeShare * 100, 2),
    requiredWindowFeeRateOnDepositPct: round(windowFeeRatePct, 3),
    requiredAnnualizedFeeAprToBreakEvenPct: round(windowFeeRatePct * (365 / spanDays), 3),
    requiredDailyPoolVolumeUsd: feePerDollarDailyVolume > 0
      ? round(realizedIlAbsUsd / (spanDays * feePerDollarDailyVolume), 2)
      : null,
    shockLowerBreakevenPct: payoffCurve.lowerBreakevenShockPct,
    shockUpperBreakevenPct: payoffCurve.upperBreakevenShockPct,
  };

  return {
    timeframe,
    candleCount: sorted.length,
    ...candleCoverage,
    spanDays,
    entryPrice,
    endPrice,
    priceChangePct: round(((endPrice - entryPrice) / entryPrice) * 100, 2),
    backtestRange: { minPrice, maxPrice, fullRange: effectiveFullRange,
      rangePct: effectiveFullRange ? null : pct, ...gridDetails },
    splitAtEntry,
    splitAtClose: closeSizing.split,
    splitAtCurrent,
    currentSizingBlocked,
    currentSpotSource: currentSpot ? "live-pool-state" : "last-closed-candle",
    assumptions: {
      poolTvlUsd: round(tvl, 2),
      feeRatePct: round(feeRate, 4),
      protocolCutPct: round(protocolCut, 2),
      netLpFeePct: round(netLpFeeFrac * 100, 4),
      tvlSharePct: round(tvlShare * 100, 4),
      effectiveConcentrationBoost,
      effectiveFeeSharePct: effectiveFeeShare * 100,
      feeShareModel: "tvl-pro-rata-estimate-not-active-liquidity-floor",
      feeModelDisclosure: FEE_MODEL_DISCLOSURE,
      pricingModel,
      ...gridDetails,
      ...(isDlmm ? {
        activeBinCount: gridDetails.dlmmBinCount,
        variableFeeNote: "On-chain baseFactor*binStep models Meteora DLMM base fee floor only (dynamic volatility fee excluded).",
      } : {}),
      formula: "candleFee = candleVolumeUsd * feeRate * (1 - protocolCut) * (boostedDeposit / (TVL + boostedDeposit)) * inRangeFraction",
    },
    metrics: {
      ...candleCoverage,
      totalPoolVolumeUsd: round(totalVolumeUsd, 2),
      timeInRangePct: round(timeInRangePct, 1),
      observedTimeInRangePct: round(observedTimeInRangePct, 1),
      maxOutOfRangeStreak,
      estimatedFeesUsd: round(cumulativeFeesUsd, 2),
      conservativeFeesUsd: round(conservativeFeesUsd, 2),
      endingLpValueUsd: round(finalEval.lpUsd, 2),
      endingHodlValueUsd: round(finalEval.hodlUsd, 2),
      endingNetValueUsd: round(endNetValueUsd, 2),
      impermanentLossUsd: round(finalEval.ilUsd, 2),
      impermanentLossPct: round(finalEval.ilPct, 3),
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
      breakevenFeeVsIl,
      riskScore,
      riskGrade,
      warnings,
    },
    breakevenFeeVsIl,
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
  const effectiveUniqueTraders = Number.isFinite(pool.uniqueTraders24h) && pool.uniqueTraders24h >= 0
    ? pool.uniqueTraders24h : Math.max(Number(pool.buyers24h) || 0, Number(pool.sellers24h) || 0);
  const dexId = String(pool.dexId || "").toLowerCase();

  if (PROPRIETARY_DEX_IDS.has(dexId) || (tvl > 0 && vol24 / tvl > 40)) {
    flags.push("PROPRIETARY_OR_EXTREME_TURNOVER: Likely proprietary market-maker AMM (not open for public LP deposits)");
  }
  if (tvl > 50_000_000 && effectiveUniqueTraders > 0 && effectiveUniqueTraders < 250) {
    flags.push("INFLATED_TVL_ILLUSION: >$50M reported reserve with <250 measured unique daily traders or a lower bound below 250");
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
