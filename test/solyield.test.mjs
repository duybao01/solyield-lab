import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";

import {
  computeClmmDepositSplit,
  evaluateClmmAtPrice,
  replayHistoricalOhlcv,
  detectPoolDataIllusions,
  analyzeTradeFlow,
  calibrateOrcaIntegerFee,
  countDlmmBins,
  MAX_METEORA_DLMM_BINS,
  MAX_DLMM_BIN_ID,
  MIN_DLMM_BIN_ID,
  MAX_CLMM_TICK,
  MIN_CLMM_TICK,
  snapClmmRangeToTickGrid,
} from "../src/math.mjs";
import {
  fetchPoolSimulationBundle, fetchSolanaBenchmarks, freezeOhlcvSnapshot, normalizePool, parseRetryAfterMs, retryAfterDelayMs,
  searchSolanaPools, verifyFrozenOhlcvHash,
} from "../src/coingecko.mjs";
import {
  decodeBase58,
  encodeBase58,
  isValidSolanaAddress,
  deriveAssociatedTokenAddress,
  inspectDexPoolsOnChain,
  buildVerifiedMainnetLpPlanTx,
  calibrateOrcaTradedEvent,
  calibratePoolFeesFromFinalizedTx,
  checkWalletLpReadiness,
  decodeTradedEventBytes,
  DEX_PROGRAMS,
  reconcileOrcaVaultDeltas,
  solanaRpc,
  sqrtPriceFromTickIndex,
  sqrtPriceToTickIndex,
  SOLANA_MAINNET_GENESIS_HASH,
  SOLANA_MAINNET_RPC,
  SPL_TOKEN_PROGRAM,
  TOKEN_2022_PROGRAM,
  WSOL_MINT,
} from "../src/solana.mjs";
import {
  buildReproducibleAuditBundle, comparePairPools, compareTwoPoolsHeadToHead, simulatePoolPosition,
  runWalletLpCheck, verifyAuditBundleOffline, verifyAuditBundleOnChain,
} from "../src/engine.mjs";
import { renderHomeHtml } from "../src/ui.mjs";
import worker from "../src/worker.mjs";

test("1. Pure CLMM & Constant-Product Impermanent Loss math matches analytical formula", () => {
  // Full-range constant-product at 2x price move: exact IL = 2*sqrt(2)/(1+2) - 1 = -5.7191%
  const full = computeClmmDepositSplit({ currentPrice: 100, depositUsd: 10000, fullRange: true });
  assert.equal(full.basePct, 50);
  assert.equal(full.quotePct, 50);
  const ev2x = evaluateClmmAtPrice({ split: full, targetPrice: 200 });
  assert.ok(Math.abs(ev2x.ilPct - -5.719) < 0.02, `Expected ~-5.719% IL, got ${ev2x.ilPct}%`);

  // Concentrated +-10% range must have capital efficiency > 10x and go 100% quote above maxPrice
  const conc = computeClmmDepositSplit({ currentPrice: 100, minPrice: 90, maxPrice: 110, depositUsd: 10000 });
  assert.ok(conc.capitalEfficiency > 10, `Expected capEff > 10, got ${conc.capitalEfficiency}`);
  const evAbove = evaluateClmmAtPrice({ split: conc, targetPrice: 130 });
  assert.equal(evAbove.positionState, "ABOVE_RANGE_100_QUOTE");
  assert.equal(evAbove.baseNow, 0);
  assert.ok(evAbove.ilUsd < 0, "Moving above range incurs negative IL vs HODL");
});

test("2. Historical OHLCV replay enforces out-of-range $0 fees & protocol fee cuts", () => {
  // 4 candles: 2 inside [90, 110], 2 completely outside [120, 130]
  const candles = [
    [1700000000, 100, 102, 98, 100, 1_000_000],
    [1700003600, 100, 105, 99, 104, 1_000_000],
    [1700007200, 122, 130, 120, 128, 5_000_000], // out of range -> $0 fees
    [1700010800, 128, 135, 125, 130, 5_000_000], // out of range -> $0 fees
  ];
  const rep = replayHistoricalOhlcv({
    candles,
    depositUsd: 10000,
    rangePct: 10,
    poolTvlUsd: 1_000_000,
    feeRatePct: 0.1,
    protocolCutPct: 20, // LP keeps 80%
  });
  assert.equal(rep.metrics.timeInRangePct, 50);
  assert.equal(rep.metrics.maxOutOfRangeStreak, 2);
  assert.equal(rep.assumptions.netLpFeePct, 0.08);
  assert.ok(rep.metrics.estimatedFeesUsd > 0 && rep.metrics.estimatedFeesUsd < 100);
  assert.ok(rep.payoffCurve.points.length === 31);
  assert.deepEqual(rep.metrics.breakevenFeeVsIl, rep.breakevenFeeVsIl);
  assert.equal(rep.breakevenFeeVsIl.realizedIlAbsUsd, Math.abs(rep.metrics.impermanentLossUsd));
  assert.equal(rep.breakevenFeeVsIl.earnedFeesUsd, rep.metrics.estimatedFeesUsd);
  assert.equal(rep.breakevenFeeVsIl.breakevenReached, false);
  assert.ok(rep.breakevenFeeVsIl.requiredDailyPoolVolumeUsd > 0);
});

test("3. Anti-Illusion Pool Guard & TradeFlow LVR Toxicity analyzer catch anomalies", () => {
  const scam = detectPoolDataIllusions({ reserveUsd: 2_300_000_000, volume24hUsd: 1_500_000, buys24h: 14, sells24h: 134, uniqueTraders24h: 130 });
  assert.equal(scam.trustworthy, false);
  assert.ok(scam.flags.some((f) => f.includes("INFLATED_TVL_ILLUSION")));

  const tf = analyzeTradeFlow([
    { attributes: { kind: "buy", volume_in_usd: "45000", block_timestamp: "2026-12-02T00:00:00Z", tx_hash: "abc", is_anomalous: false } },
    { attributes: { kind: "buy", volume_in_usd: "25000", block_timestamp: "2026-12-02T00:01:00Z", tx_hash: "def", is_anomalous: false } },
    { attributes: { kind: "sell", volume_in_usd: "2000", block_timestamp: "2026-12-02T00:02:00Z", tx_hash: "ghi", is_anomalous: false } },
  ]);
  assert.equal(tf.lvrToxicity, "HIGH");
  assert.equal(tf.whaleTradeCount, 2);
});

test("4. Base58 roundtrip, Ed25519 ATA PDA derivation & UI inline script pass cleanly", async () => {
  const addr = "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE";
  assert.equal(isValidSolanaAddress(addr), true);
  assert.equal(encodeBase58(decodeBase58(addr)), addr);
  assert.equal(encodeBase58(decodeBase58("11111111111111111111111111111111")), "11111111111111111111111111111111");

  const usdcAta = await deriveAssociatedTokenAddress(
    "vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg",
    "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
  );
  assert.equal(usdcAta, "9jrTvdU2Am3UmgSAX8EKS9wwrSufkWRbZzEukDogqpQg");

  const html = renderHomeHtml({ origin: "https://solyield-lab.tranduybaocloud2026.workers.dev", apiTier: "coingecko-pro" });
  assert.ok(html.includes("Data provided by CoinGecko"));
  assert.ok(html.includes("not CoinGecko API fields"));
  assert.ok(html.includes("Export Reproducible Audit JSON"));
  assert.ok(html.includes('id="btn-export-json"'));
  const m = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(m && m[1].length > 500, "Expected inline script in UI HTML");
  assert.doesNotThrow(() => new Function(m[1]), "UI inline JS must parse with zero syntax errors");
});

test("Unreported unique traders use the buyer/seller lower bound for the TVL guard", () => {
  const tx24 = { buyers: 130, sellers: 130, unique_traders: null };
  const attributes = { reserve_in_usd: 60_000_000, volume_usd: { h24: 1_000_000 }, transactions: { h24: tx24 } };
  const pool = normalizePool({ attributes });
  assert.equal(pool.buyers24h, 130);
  assert.equal(pool.sellers24h, 130);
  assert.equal(pool.uniqueTraders24h, null);
  assert.equal(pool.minUniqueTraders24h, 130);
  const sanity = detectPoolDataIllusions(pool);
  assert.ok(sanity.flags.some((flag) => flag.startsWith("INFLATED_TVL_ILLUSION:")));
  assert.equal(sanity.trustworthy, false);

  tx24.unique_traders = "260";
  const reported = normalizePool({ attributes });
  assert.equal(reported.uniqueTraders24h, 260);
  assert.equal(detectPoolDataIllusions(reported).trustworthy, true);
  tx24.unique_traders = 0;
  assert.equal(normalizePool({ attributes }).uniqueTraders24h, 0);
});

test("5. Live Solana Mainnet binary DEX decoding reads Orca, Raydium CLMM (+AmmConfig), Meteora DLMM & Raydium AMM v4", async () => {
  const pools = [
    { address: "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE", dexId: "orca" },
    { address: "3ucNos4NbumPLZNWztqGHNFFgkHeRMBQAVemeeomsUxv", dexId: "raydium-clmm" },
    { address: "5rCf1DM8LjKTw4YqhnoLcngyZYeNnQqztScTogYHAS6", dexId: "meteora" },
    { address: "58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2", dexId: "raydium" },
  ];
  const res = await inspectDexPoolsOnChain(pools, process.env);
  assert.ok(res.slot > 300_000_000, `Expected live Mainnet slot, got ${res.slot}`);

  const orca = res.byAddress.get(pools[0].address);
  assert.equal(orca.feeSource, "solana-rpc-onchain");
  assert.equal(orca.feeRatePct, 0.04);
  assert.equal(orca.protocolCutPct, 13);
  assert.equal(orca.spotPriceRaw, (Number(BigInt(orca.sqrtPriceX64)) / 2 ** 64) ** 2);
  assert.ok(orca.spotPriceRaw > 0);

  const rayClmm = res.byAddress.get(pools[1].address);
  assert.equal(rayClmm.feeSource, "solana-rpc-onchain");
  assert.equal(rayClmm.feeRatePct, 0.04);
  assert.equal(rayClmm.protocolCutPct, 16);
  assert.equal(rayClmm.spotPriceRaw, (Number(BigInt(rayClmm.sqrtPriceX64)) / 2 ** 64) ** 2);
  assert.ok(rayClmm.spotPriceRaw > 0);

  const meteora = res.byAddress.get(pools[2].address);
  assert.equal(meteora.feeSource, "solana-rpc-onchain");
  assert.equal(meteora.feeRatePct, 0.04);
  assert.equal(meteora.binStep, 4);
  assert.deepEqual([meteora.minBinId, meteora.maxBinId], [-109192, 109192]);
  assert.equal(meteora.spotPriceRaw, 1.0004 ** meteora.activeId);

  const rayAmm = res.byAddress.get(pools[3].address);
  assert.equal(rayAmm.fullRangeNative, true);
  assert.equal(rayAmm.feeRatePct, 0.25);
  assert.equal(rayAmm.rpcVerified, true);
  assert.equal(rayAmm.feeSource, "solana-rpc-onchain");
  assert.deepEqual([rayAmm.tokenMintA, rayAmm.tokenMintB].sort(),
    [WSOL_MINT, "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"].sort());
  assert.ok(BigInt(rayAmm.swapFeeNumerator) > 0n);
  assert.ok(BigInt(rayAmm.swapFeeDenominator) > 0n);
});

test("6. End-to-end live CoinGecko + Solana RPC Compare, Replay & Mainnet Blink Simulation pass", async () => {
  const cmp = await comparePairPools({ pair: "SOL USDC", limit: 5, env: process.env });
  assert.ok(cmp.pools.length >= 3, "Expected >=3 live SOL/USDC pools across DEXs");
  assert.equal(cmp.attribution, "Data provided by CoinGecko");
  assert.ok(cmp.pools.every(({ onchain }) => onchain.rpcVerified && onchain.feeSource === "solana-rpc-onchain"));

  const sim = await simulatePoolPosition({
    poolAddress: "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",
    depositUsd: 10000,
    rangePct: 10,
    timeframe: "hour",
    env: process.env,
  });
  assert.ok(sim.replay.candleCount >= 50, `Expected >=50 live hourly candles, got ${sim.replay.candleCount}`);
  assert.equal(sim.rangeSweep168h.rows.length, 4, "Expected 4-width live 168h OHLCV range sweep");
  assert.equal(sim.pool.onchain.feeSource, "solana-rpc-onchain");
  assert.ok(sim.tradeFlow.tradeCount >= 10, "Expected live CoinGecko pool trades");
  assert.equal((await verifyFrozenOhlcvHash(sim.frozenOhlcv)).valid, true);
  assert.deepEqual(sim.breakevenFeeVsIl, sim.replay.metrics.breakevenFeeVsIl);

  const tx = await buildVerifiedMainnetLpPlanTx({
    feePayerBase58: "vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg",
    memoText: "SOLYIELD_LP_V1|pair=SOL/USDC|dex=Orca|dep=$10000|rng=+-10%",
    simulate: true,
    env: process.env,
  });
  assert.equal(tx.simulation.err, null, "Live Mainnet SPL Memo v2 simulation must pass with err: null");
  assert.ok(tx.simulation.logs.some((l) => l.includes("SOLYIELD_LP_V1")));

  // Verify Worker HTTP router `/health` and `/actions.json`
  const hRes = await worker.fetch(new Request("https://solyield-lab.test/health"));
  assert.equal(hRes.status, 200);
  const aRes = await worker.fetch(new Request("https://solyield-lab.test/actions.json"));
  assert.equal(aRes.status, 200);
  assert.equal(aRes.headers.get("X-Action-Version"), "2.1.3");
});

test("7. Retry-After supports delta seconds and HTTP dates with a bounded wait", () => {
  const now = Date.parse("Mon, 14 Dec 2026 00:00:00 GMT");
  assert.equal(parseRetryAfterMs("2", now), 2000);
  assert.equal(parseRetryAfterMs("Mon, 14 Dec 2026 00:00:03 GMT", now), 3000);
  assert.equal(parseRetryAfterMs("60", now), 4000);
  assert.equal(parseRetryAfterMs("Mon, 14 Dec 2026 00:01:00 GMT", now), 4000);
  assert.equal(parseRetryAfterMs("Sun, 13 Dec 2026 23:59:59 GMT", now), 0);
  for (const header of [null, "", "-1", "1.5", "bad"]) assert.equal(parseRetryAfterMs(header, now), null);
});

test("8. Replay rejects missing or invalid TVL, fees, deposit and protocol cut", () => {
  const inputs = { poolTvlUsd: 1_000_000, feeRatePct: 0.1, protocolCutPct: 20, depositUsd: 10_000 };
  for (const value of [undefined, null, 0, -1, Infinity, NaN]) {
    assert.throws(() => replayHistoricalOhlcv({ ...inputs, poolTvlUsd: value }), /Invalid or missing poolTvlUsd/);
    assert.throws(() => replayHistoricalOhlcv({ ...inputs, feeRatePct: value }), /Invalid or missing feeRatePct/);
  }
  assert.throws(() => replayHistoricalOhlcv({ ...inputs, feeRatePct: 100.01 }), /feeRatePct/);
  assert.throws(() => replayHistoricalOhlcv({ ...inputs, depositUsd: 0 }), /depositUsd/);
  assert.throws(() => replayHistoricalOhlcv({ ...inputs, protocolCutPct: 100.01 }), /protocolCutPct/);
});

test("9. Orca integer calibration rounds gross up and protocol fees down", () => {
  const inputs = { inputAmountRaw: 2575628324n, feeRateRaw: 400, protocolFeeRateRaw: 1300,
    realizedLpFeeRaw: 896320n, realizedProtocolFeeRaw: 133932n };
  const receipt = calibrateOrcaIntegerFee(inputs);
  assert.equal(receipt.exactIntegerMatch, true);
  assert.deepEqual(receipt.predicted, { grossFeeRaw: "1030252", protocolFeeRaw: "133932", lpFeeRaw: "896320" });
  assert.deepEqual(receipt.realized, receipt.predicted);
  assert.deepEqual(receipt.delta, { grossFeeDeltaRaw: "0", lpFeeDeltaRaw: "0", protocolFeeDeltaRaw: "0", deltaBps: 0 });
  assert.deepEqual(calibrateOrcaIntegerFee({ ...inputs, inputAmountRaw: 2575628325n, inputTransferFeeRaw: 1n }), receipt);
  const different = calibrateOrcaIntegerFee({ ...inputs, realizedLpFeeRaw: 896321n });
  assert.equal(different.exactIntegerMatch, false);
  assert.equal(different.delta.grossFeeDeltaRaw, "-1");
  assert.doesNotThrow(() => JSON.stringify(receipt));
});

test("10. Frozen OHLCV has a canonical SHA-256 and detects candle tampering", async () => {
  const candles = [
    [1700003600, 100, 102, 99, 101, 350_000.25],
    [1700000000, 99, 101, 98, 100, 500_000],
  ];
  const args = { poolAddress: "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE", source: "unit",
    timeframe: "hour", fetchedAt: "2026-12-14T00:00:00.000Z" };
  const snapshot = await freezeOhlcvSnapshot({ ...args, candles });
  const chronological = [...candles].reverse();
  assert.deepEqual(snapshot.candles, chronological);
  assert.equal(snapshot.candleCount, 2);
  assert.equal(snapshot.sha256, createHash("sha256").update(JSON.stringify(chronological)).digest("hex"));
  assert.deepEqual(await freezeOhlcvSnapshot({ ...args, candles: chronological }), snapshot);
  assert.deepEqual(await verifyFrozenOhlcvHash(snapshot), { valid: true, expectedSha256: snapshot.sha256, computedSha256: snapshot.sha256 });
  const tampered = structuredClone(snapshot);
  tampered.candles[0][5] += 1;
  const check = await verifyFrozenOhlcvHash(tampered);
  assert.equal(check.valid, false);
  assert.notEqual(check.computedSha256, check.expectedSha256);
});

test("11. Worker rejects invalid replay parameters before any upstream call", async () => {
  for (const path of ["/api/simulate", "/api/range-sweep", "/api/head-to-head", "/api/audit-export"]) {
    for (const key of ["deposit", "rangePct", "feePct"]) {
      for (const value of ["", "abc", "0", "-1", "Infinity"]) {
        const url = new URL(path, "https://solyield.test");
        url.searchParams.set(key, value);
        const response = await worker.fetch(new Request(url), {});
        assert.equal(response.status, 400, url.pathname + url.search);
        assert.match((await response.json()).error, new RegExp(key));
      }
    }
  }
  const response = await worker.fetch(new Request("https://solyield.test/api/calibrate?pool=invalid"), {});
  assert.equal(response.status, 400);
});

test("12. Worker health reports build metadata and discloses analytics ownership", async () => {
  const base = "https://solyield.test";
  const response = await worker.fetch(new Request(base + "/health"), { BUILD_COMMIT: "test-commit" });
  assert.equal(response.status, 200);
  const health = await response.json();
  assert.equal(health.version, "6.1.0");
  assert.equal(health.buildCommit, "test-commit");
  assert.equal(health.failClosed, true);
  assert.match(health.ownershipDisclosure, /not CoinGecko API fields/);

  const missingApr = await worker.fetch(new Request(base + "/api/il-matrix"));
  assert.equal(missingApr.status, 400);
  assert.match((await missingApr.json()).error, /baseAprPct/);

  const matrixResponse = await worker.fetch(new Request(base + "/api/il-matrix?deposit=10000&baseAprPct=28"));
  assert.equal(matrixResponse.status, 200);
  const matrix = await matrixResponse.json();
  assert.match(matrix.ownershipDisclosure, /SolYield Lab.*not CoinGecko API fields/);
  assert.equal(matrix.matrix.find(({ rangePct }) => rangePct === 3).down20PctShockIlPct, -10.567);
  // Constant-product IL at price ratio 0.8 is (2 * sqrt(0.8) / 1.8 - 1) * 100.
  assert.equal(matrix.matrix.find(({ rangePct }) => rangePct === 100).down20PctShockIlPct, -0.619);
  assert.ok(matrix.matrix.every(({ effectiveFeeBoostX }) => effectiveFeeBoostX <= 4));
  assert.equal(matrix.matrix.find(({ rangePct }) => rangePct === 25).capitalEfficiencyX, 8.35);
  assert.equal(matrix.matrix.find(({ rangePct }) => rangePct === 25).effectiveFeeBoostX, 2.89);
  assert.equal(matrix.matrix.find(({ rangePct }) => rangePct === 100).effectiveFeeBoostX, 1);
});

const unitDay = 1_700_006_400;
const unitCandles = [
  [unitDay, 2, 2, 2, 2, 55_000],
  [unitDay + 86_400, 2, 2, 2, 2, 55_000],
];
const unitDualCurrencyCandles = unitCandles.map(([ts, o, h, l, c, vol]) => [ts, o, h, l, c, vol, o, 1, c, 1]);
const unitReplay = { poolTvlUsd: 100_000, depositUsd: 10_000, feeRatePct: 0.04, protocolCutPct: 13, timeframe: "day" };
const unitDailyWindow = { windowStartTs: unitDay - 28 * 86_400, windowEndTs: unitDay + 86_400 };
const fixtureRpc = "https://solana-rpc.test";
const fixtureEnv = { SOLANA_MAINNET_RPC: fixtureRpc };
const fixtureAddress = (byte) => encodeBase58(Buffer.alloc(32, byte));
const unitQuoteMint = fixtureAddress(9);

function mockFixtureFetch(t, fetchResponse) {
  t.mock.method(globalThis, "fetch", (input, init) => {
    if (input === fixtureRpc && JSON.parse(init.body).method === "getGenesisHash") {
      return Response.json({ result: SOLANA_MAINNET_GENESIS_HASH });
    }
    return fetchResponse(input, init);
  });
}

function mintFixture(decimals, owner = SPL_TOKEN_PROGRAM, length = 82) {
  const bytes = Buffer.alloc(length);
  bytes[44] = decimals;
  bytes[45] = 1;
  if (length > 165) bytes[165] = 1;
  return { owner, data: [bytes.toString("base64"), "base64"] };
}

function parsedMintFixture(decimals, owner = SPL_TOKEN_PROGRAM, extensions = []) {
  return { owner, data: { parsed: { type: "mint", info: { decimals, extensions } } } };
}

function meteoraFixture(binStep, mintA = WSOL_MINT, mintB = unitQuoteMint, {
  activeId = 0, status = 0, minBinId = binStep === 4 ? -109192 : MIN_DLMM_BIN_ID,
  maxBinId = binStep === 4 ? 109192 : MAX_DLMM_BIN_ID,
} = {}) {
  const bytes = Buffer.alloc(904);
  Buffer.from("210b3162b565b10d", "hex").copy(bytes);
  bytes.writeUInt16LE(10_000, 8);
  bytes.writeInt32LE(minBinId, 24);
  bytes.writeInt32LE(maxBinId, 28);
  bytes.writeUInt16LE(1_300, 32);
  bytes.writeInt32LE(activeId, 76);
  bytes.writeUInt16LE(binStep, 80);
  bytes[82] = status;
  for (const [offset, mint] of [[88, mintA], [120, mintB]]) Buffer.from(decodeBase58(mint)).copy(bytes, offset);
  return { owner: DEX_PROGRAMS.METEORA_DLMM, data: [bytes.toString("base64"), "base64"] };
}

function rehashAudit(audit) {
  const { schemaVersion, network, ownershipDisclosure, attribution, settings, comparison, pools } = audit;
  const canonical = (value) => {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === "object") {
      return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
    }
    return value;
  };
  audit.bundleSha256 = createHash("sha256")
    .update(JSON.stringify(canonical({ schemaVersion, network, ownershipDisclosure, attribution, settings, comparison, pools })))
    .digest("hex");
  return audit;
}

async function buildUnitAmmAudit(candles, fetchedAt) {
  const replayInputs = { ...unitReplay, ...unitDailyWindow, fullRange: true, pricingModel: "amm-v2-constant-product", rangePct: 10 };
  const onchain = {
    ownerProgram: DEX_PROGRAMS.RAYDIUM_AMM_V4, status: "6", fullRangeNative: true, rpcVerified: true,
    tokenMintA: WSOL_MINT, tokenMintB: unitQuoteMint,
    feeSource: "solana-rpc-onchain", feeRatePct: unitReplay.feeRatePct, protocolCutPct: unitReplay.protocolCutPct,
  };
  const frozenOhlcv = await freezeOhlcvSnapshot({
    poolAddress: fixtureAddress(109), timeframe: "day", source: "unit", candles, fetchedAt,
  });
  const replay = replayHistoricalOhlcv({ ...replayInputs, candles });
  return buildReproducibleAuditBundle({
    pool: { baseMint: WSOL_MINT, quoteMint: unitQuoteMint, onchain },
    priceTokenMint: WSOL_MINT, frozenOhlcv, replayInputs, replay, breakevenFeeVsIl: replay.breakevenFeeVsIl,
  });
}

test("Reversing Meteora mints preserves DLMM candle overlap and fees", () => {
  const overlap = (replay) => replay.timeline.map((bar) => bar.inRangeFraction);
  for (const [rangePct, binStep, shift] of [[3, 4, -3], [40, 100, 0]]) {
    const opts = { ...unitReplay, rangePct, pricingModel: "meteora-dlmm-discrete-bins", binStep,
      candles: [[unitDay, 2, 3, 0.95, 2, 500_000], [unitDay + 86_400, 2, 2.02, 1.98, 2, 500_000]] };
    const forward = replayHistoricalOhlcv({ ...opts, priceDecimalShift: shift });
    const reversed = replayHistoricalOhlcv({ ...opts, priceDecimalShift: -shift, poolOrderReversed: true });
    assert.ok(overlap(forward)[0] > 0 && overlap(forward)[0] < 1);
    assert.equal(overlap(forward)[1], 1);
    assert.deepEqual(overlap(reversed), overlap(forward));
    assert.ok(forward.metrics.estimatedFeesUsd > 0);
    assert.equal(reversed.metrics.estimatedFeesUsd, forward.metrics.estimatedFeesUsd);
    assert.equal(reversed.metrics.conservativeFeesUsd, forward.metrics.conservativeFeesUsd);
  }
});

test("A flat micro-cap price has zero IL and sub-picodollar candle ranges retain their full overlap", () => {
  const price = 1e-13;
  for (const fullRange of [false, true]) {
    const split = computeClmmDepositSplit({ currentPrice: price, minPrice: 0.9 * price, maxPrice: 1.1 * price,
      depositUsd: 10_000, fullRange });
    assert.equal(evaluateClmmAtPrice({ split, targetPrice: price }).ilUsd, 0);
    for (const invalid of [NaN, 0, -price, Infinity]) {
      assert.throws(() => evaluateClmmAtPrice({ split, targetPrice: invalid }), /targetPrice must be finite and positive/);
    }
    const replay = replayHistoricalOhlcv({ ...unitReplay, fullRange,
      candles: unitCandles.map(([ts]) => [ts, price, 1.05 * price, 0.95 * price, price, 55_000]) });
    assert.equal(replay.metrics.impermanentLossUsd, 0);
    assert.ok(replay.timeline.every((bar) => bar.inRangeFraction === 1));
  }
});

test("CLMM and DLMM reject snapped ranges outside their grid bounds", () => {
  const min = 1.0001 ** MIN_CLMM_TICK;
  const max = 1.0001 ** MAX_CLMM_TICK;
  const error = { code: "GRID_BOUNDS_EXCEEDED", status: 422 };
  const edge = snapClmmRangeToTickGrid(min, max, 1);
  assert.deepEqual([edge.lowerTick, edge.upperTick], [MIN_CLMM_TICK, MAX_CLMM_TICK]);
  assert.throws(() => snapClmmRangeToTickGrid(max / 2, max, 64), error);
  assert.throws(() => snapClmmRangeToTickGrid(min / 2, min * 2, 1), error);
  assert.throws(() => countDlmmBins(10, 1, { currentPrice: 2, priceDecimalShift: 400 }), error);
  assert.throws(() => countDlmmBins(10, 1, { currentPrice: 2, priceDecimalShift: -400 }), error);
  const belowMin = Math.exp((MIN_DLMM_BIN_ID - 1) * Math.log1p(1 / 10_000));
  assert.throws(() => replayHistoricalOhlcv({ ...unitReplay, binStep: 1, rangePct: 1,
    candles: unitCandles.map(([ts]) => [ts, belowMin, belowMin, belowMin, belowMin, 100]) }), error);
  const binPrice = (id) => Math.exp(id * Math.log1p(3 / 10_000));
  const current = binPrice(MAX_DLMM_BIN_ID - 1);
  const dlmm = replayHistoricalOhlcv({ ...unitReplay, binStep: 3,
    customMinPrice: binPrice(MAX_DLMM_BIN_ID - 2), customMaxPrice: binPrice(MAX_DLMM_BIN_ID),
    candles: unitCandles.map(([ts]) => [ts, current, current, current, current, 100]) });
  assert.equal(dlmm.backtestRange.maxBinId, MAX_DLMM_BIN_ID);
});

test("CLMM replay values the original position when the closing price cannot re-center", () => {
  const end = 1.0001 ** 443000;
  const entry = 0.8 * end;
  const candles = unitCandles.map(([ts], i) => {
    const price = i === 0 ? entry : end;
    return [ts, price, price, price, price, 55_000];
  });
  const options = { ...unitReplay, candles, tickSpacing: 64, rangePct: 10 };
  const replay = replayHistoricalOhlcv(options);
  assert.equal(replay.splitAtClose, null);
  assert.equal(replay.splitAtCurrent, null);
  assert.equal(replay.currentSizingBlocked.code, "GRID_BOUNDS_EXCEEDED");
  const valuation = evaluateClmmAtPrice({ split: replay.splitAtEntry, targetPrice: end });
  assert.equal(valuation.positionState, "ABOVE_RANGE_100_QUOTE");
  assert.equal(replay.metrics.endingLpValueUsd, Number(valuation.lpUsd.toFixed(2)));
  assert.ok(replay.metrics.estimatedFeesUsd > 0 && replay.metrics.impermanentLossUsd < 0);

  const live = replayHistoricalOhlcv({ ...options, currentSpot: { price: entry, basePriceUsd: entry, quotePriceUsd: 1 } });
  assert.equal(live.splitAtClose, null);
  assert.equal(live.splitAtCurrent.currentPrice, entry);
  assert.equal(live.splitAtCurrent.dlmmBinCount, null);
  assert.deepEqual([live.splitAtCurrent.dlmmMinBinId, live.splitAtCurrent.dlmmMaxBinId], [null, null]);
  assert.equal(live.currentSizingBlocked, null);
  assert.deepEqual(live.metrics, replay.metrics);
});

test("DLMM replay keeps a valid entry position when re-centering at the close exceeds 1,400 bins", () => {
  const candles = [1, 1.0004 ** 0.5].map((price, i) =>
    [unitCandles[i][0], price, price, price, price, 55_000]);
  const replay = replayHistoricalOhlcv({ ...unitReplay, candles, binStep: 4, rangePct: 27.26 });
  assert.equal(replay.splitAtEntry.dlmmBinCount, 1400);
  assert.equal(replay.splitAtClose, null);
  assert.equal(replay.splitAtCurrent, null);
  assert.equal(replay.currentSizingBlocked.code, "DLMM_BIN_LIMIT_EXCEEDED");
  assert.equal(replay.currentSizingBlocked.details.activeBinCount, 1401);
  assert.ok(replay.metrics.endingLpValueUsd > 0);
});

test("A valid CLMM replay near the maximum tick excludes optional widths beyond the grid", async (t) => {
  t.mock.method(Date, "now", () => (unitDay + 2 * 86_400) * 1000);
  const address = fixtureAddress(102);
  const configAddress = fixtureAddress(103);
  const { pool, state, config } = raydiumClmmFixture(address, configAddress);
  const price = 0.97 * 1.0001 ** MAX_CLMM_TICK * 1000;
  const candles = unitCandles.map(([ts]) => [ts, price, price, price, price, 55_000]);
  mockFixtureFetch(t, async (input, init) => {
    const url = new URL(input);
    if (url.origin === fixtureRpc) {
      const { params } = JSON.parse(init.body);
      const key = params[0][0];
      assert.ok([address, configAddress].includes(key));
      return raydiumAccountResponse(input, init, key, key === address ? state : config);
    }
    if (url.pathname.endsWith("/trades")) return Response.json({ data: [] });
    if (url.pathname.endsWith("/ohlcv/day")) return Response.json({ data: { attributes: { ohlcv_list: candles } } });
    assert.ok(url.pathname.endsWith(address));
    return Response.json({ data: pool });
  });
  const opts = { poolAddress: address, timeframe: "day", env: fixtureEnv };
  const { replay, rangeSweep168h } = await simulatePoolPosition({ ...opts, rangePct: 1 });
  assert.ok(replay.backtestRange.upperTick <= MAX_CLMM_TICK);
  assert.deepEqual(rangeSweep168h.rows.map((row) => row.rangePct), [100]);
  await assert.rejects(simulatePoolPosition({ ...opts, rangePct: 5 }), { code: "GRID_BOUNDS_EXCEEDED", status: 422 });
});

test("13. Dual-currency replay has zero IL when both USD prices double at a constant ratio", () => {
  const candles = [[...unitCandles[0], 20, 10], [...unitCandles[1], 40, 20]];
  for (const fullRange of [true, false]) {
    const { metrics } = replayHistoricalOhlcv({ ...unitReplay, candles, fullRange });
    assert.equal(metrics.impermanentLossUsd, 0);
    assert.equal(metrics.impermanentLossPct, 0);
    assert.equal(metrics.endingLpValueUsd, 20_000);
    assert.equal(metrics.endingHodlValueUsd, 20_000);
  }
});

test("Dual-currency OHLCV rejects inconsistent USD opens and closes even with matching hashes", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", () => assert.fail("Unexpected RPC request"));
  const rows = unitCandles.map(([ts, , , , , volume]) => [ts, 4, 4, 4, 4, volume]);
  const mismatch = /Inconsistent dual-currency OHLCV candle: baseUsd \/ quoteUsd does not match pool ratio/;
  for (const [usdPrices, index] of [[[4, 1], 6], [[4, 1, 4, 1], 6], [[4, 1, 4, 1], 8]]) {
    const audit = await buildUnitAmmAudit(rows.map((row) => [...row, ...usdPrices]));
    const snapshot = audit.pools[0].frozenOhlcv;
    snapshot.candles[1][index] = 1;
    snapshot.sha256 = createHash("sha256").update(JSON.stringify(snapshot.candles)).digest("hex");
    rehashAudit(audit);
    assert.throws(() => replayHistoricalOhlcv({ ...unitReplay, candles: snapshot.candles }), mismatch);
    await assert.rejects(freezeOhlcvSnapshot(snapshot), mismatch);
    await assert.rejects(verifyFrozenOhlcvHash(snapshot), mismatch);
    const auditError = usdPrices.length === 2
      ? /Audit bundle requires 10-field dual-currency OHLCV candles with verified USD valuation/ : mismatch;
    await assert.rejects(verifyAuditBundleOffline(audit), auditError);
    await assert.rejects(verifyAuditBundleOnChain(audit, fixtureEnv), auditError);
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test("Audit verifiers reject stripped USD columns before RPC, even after rehashing and replay", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", () => assert.fail("Unexpected RPC request"));
  const valid = await buildUnitAmmAudit(unitDualCurrencyCandles.map((row) => [...row.slice(0, 6), 200, 100, 200, 100]));
  assert.equal((await verifyAuditBundleOffline(valid)).offlineIntegrityVerified, true);
  for (const width of [6, 8]) {
    const forged = structuredClone(valid);
    const pool = forged.pools[0];
    const snapshot = pool.frozenOhlcv;
    pool.frozenOhlcv = await freezeOhlcvSnapshot({ ...snapshot, candles: snapshot.candles.map((row) => row.slice(0, width)) });
    const replay = replayHistoricalOhlcv({ ...pool.replayInputs, candles: pool.frozenOhlcv.candles });
    pool.breakevenFeeVsIl = replay.breakevenFeeVsIl;
    pool.netVsHodlUsd = replay.metrics.netVsHodlUsd;
    rehashAudit(forged);
    const expected = /Audit bundle requires 10-field dual-currency OHLCV candles with verified USD valuation/;
    await assert.rejects(verifyAuditBundleOffline(forged), expected);
    await assert.rejects(verifyAuditBundleOnChain(forged, fixtureEnv), expected);
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test("14. A deposit equal to TVL with a 4x boost captures less than the total LP fee pot", () => {
  const depositUsd = 100_000;
  const { assumptions, metrics } = replayHistoricalOhlcv({ ...unitReplay, candles: unitCandles,
    depositUsd, rangePct: 3 });
  const volumeUsd = unitCandles.reduce((sum, candle) => sum + candle[5], 0);
  const netLpFeeFrac = (unitReplay.feeRatePct / 100) * (1 - unitReplay.protocolCutPct / 100);
  assert.equal(assumptions.effectiveConcentrationBoost, 4);
  assert.ok(metrics.estimatedFeesUsd > 0 && metrics.estimatedFeesUsd < volumeUsd * netLpFeeFrac);
});

test("15. Two consecutive daily candles count both days in the replay span", () => {
  assert.equal(replayHistoricalOhlcv({ ...unitReplay, candles: unitCandles }).spanDays, 2);
});

function raydiumAmmFixture(address, transactions = { buys: 20, sells: 20 }, [mintA, mintB] = [WSOL_MINT, unitQuoteMint], status = 6n) {
  const bytes = Buffer.alloc(752);
  bytes.writeBigUInt64LE(status, 0);
  for (const [offset, value] of [[144, 25n], [152, 10_000n], [160, 12n], [168, 100n], [176, 25n], [184, 10_000n]]) {
    bytes.writeBigUInt64LE(value, offset);
  }
  for (const [offset, mint] of [[400, mintA], [432, mintB]]) Buffer.from(decodeBase58(mint)).copy(bytes, offset);
  return {
    account: { owner: DEX_PROGRAMS.RAYDIUM_AMM_V4, data: [bytes.toString("base64"), "base64"] },
    pool: {
      attributes: {
        address, name: "SOL / TEST", reserve_in_usd: unitReplay.poolTvlUsd, base_token_price_usd: 2,
        volume_usd: { h24: 55_000 }, transactions: { h24: transactions },
      },
      relationships: {
        base_token: { data: { id: `solana_${WSOL_MINT}` } },
        quote_token: { data: { id: `solana_${unitQuoteMint}` } },
        dex: { data: { id: "raydium" } },
      },
    },
  };
}

function raydiumAccountResponse(input, init, address, account) {
  assert.equal(input, fixtureRpc);
  const request = JSON.parse(init.body);
  assert.equal(request.method, "getMultipleAccounts");
  assert.deepEqual(request.params[0], [address]);
  return Response.json({ result: { context: { slot: 400_000_000 }, value: [account] } });
}

function withAmmV4Vaults({ account }, quoteAmount) {
  const bytes = Buffer.from(account.data[0], "base64");
  const vaults = [fixtureAddress(231), fixtureAddress(232)];
  bytes.writeBigUInt64LE(9n, 32);
  bytes.writeBigUInt64LE(6n, 40);
  const vaultAccounts = [1_000_000_019n, quoteAmount + 23n].map((amount, i) => {
    Buffer.from(decodeBase58(vaults[i])).copy(bytes, 336 + i * 32);
    bytes.writeBigUInt64LE(i === 0 ? 19n : 23n, 192 + i * 8);
    const vault = Buffer.alloc(165);
    bytes.copy(vault, 0, 400 + i * 32, 432 + i * 32);
    vault.writeBigUInt64LE(amount, 64);
    vault[108] = 1;
    return { owner: SPL_TOKEN_PROGRAM, data: [vault.toString("base64"), "base64"] };
  });
  account.data[0] = bytes.toString("base64");
  return (input, init, address, poolAccount = account) => {
    const { params } = JSON.parse(init.body);
    if (params[0].length === 1) return raydiumAccountResponse(input, init, address, poolAccount);
    assert.deepEqual(params[0], [address, ...vaults]);
    return Response.json({ result: { context: { slot: 400_000_001 }, value: [poolAccount, ...vaultAccounts] } });
  };
}

test("16. Meteora snaps replay bounds to bins and Raydium AMM v4 sweeps only native full range", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: (unitDay + 2 * 86_400) * 1000 });
  const dlmm = replayHistoricalOhlcv({ ...unitReplay, candles: unitCandles, rangePct: 3,
    pricingModel: "meteora-dlmm-discrete-bins", binStep: 4 });
  const { minBinId, maxBinId } = dlmm.splitAtEntry.dlmm;
  assert.equal(dlmm.assumptions.pricingModel, "meteora-dlmm-discrete-bins");
  assert.equal(dlmm.assumptions.binStep, 4);
  assert.ok(dlmm.assumptions.activeBinCount > 0);
  assert.match(dlmm.assumptions.variableFeeNote, /dynamic volatility fee excluded/);
  assert.ok(dlmm.backtestRange.minPrice < 2 * 0.97);
  assert.ok(dlmm.backtestRange.maxPrice > 2 * 1.03);
  assert.ok(Math.abs(dlmm.backtestRange.minPrice - 1.0004 ** minBinId) < 1e-12);
  assert.ok(Math.abs(dlmm.backtestRange.maxPrice - 1.0004 ** maxBinId) < 1e-12);

  const address = fixtureAddress(10);
  let { account, pool } = raydiumAmmFixture(address);
  Object.assign(pool.attributes, { base_token_price_usd: 4, quote_token_price_usd: 1 });
  const accountResponse = withAmmV4Vaults({ account }, 4_000_000n);
  mockFixtureFetch(t, async (input, init) => {
    const url = new URL(input);
    if (url.origin === fixtureRpc) return accountResponse(input, init, address, account);
    const path = `/api/v2/networks/solana/pools/${address}`;
    assert.equal(url.origin, "https://api.geckoterminal.com");
    if (url.pathname === path) return Response.json({ data: pool });
    if (url.pathname === path + "/trades") return Response.json({ data: [] });
    assert.equal(url.pathname, path + "/ohlcv/day");
    assert.ok(["token", "usd"].includes(url.searchParams.get("currency")));
    return Response.json({ data: { attributes: { ohlcv_list: unitCandles } } });
  });
  const sim = await simulatePoolPosition({ poolAddress: address, timeframe: "day", rangePct: 5, env: fixtureEnv });
  assert.equal(sim.pool.onchain.fullRangeNative, true);
  assert.equal(sim.replay.assumptions.pricingModel, "amm-v2-constant-product");
  assert.equal(sim.replay.splitAtCurrent.currentPrice, 4);
  assert.equal(sim.replay.currentSpotSource, "live-pool-state");
  assert.equal(sim.replay.endPrice, 2);
  assert.deepEqual(sim.rangeSweep168h.rows.map(({ label, fullRange, rangePct }) => ({ label, fullRange, rangePct })),
    [{ label: "Full Range (v2 Constant-Product)", fullRange: true, rangePct: 100 }]);
  const audit = await buildReproducibleAuditBundle(sim);
  assert.deepEqual([sim.pool.onchain.tokenMintA, sim.pool.onchain.tokenMintB], [WSOL_MINT, unitQuoteMint]);
  assert.equal((await verifyAuditBundleOnChain(audit, fixtureEnv)).onChainVerified, true);
  const forged = structuredClone(audit);
  forged.pools[0].quoteMint = fixtureAddress(96);
  assert.equal((await verifyAuditBundleOffline(rehashAudit(forged))).offlineIntegrityVerified, true);
  await assert.rejects(verifyAuditBundleOnChain(forged, fixtureEnv), /live pool mint pair/);
  const forgedPrice = structuredClone(audit);
  forgedPrice.pools[0].onchain.tokenMintA = forgedPrice.pools[0].priceTokenMint = fixtureAddress(96);
  assert.equal((await verifyAuditBundleOffline(rehashAudit(forgedPrice))).offlineIntegrityVerified, true);
  await assert.rejects(verifyAuditBundleOnChain(forgedPrice, fixtureEnv), /priceTokenMint/);
  for (const invalid of [[WSOL_MINT, WSOL_MINT], [WSOL_MINT, "11111111111111111111111111111111"]]) {
    account = raydiumAmmFixture(address, undefined, invalid).account;
    const { byAddress } = await inspectDexPoolsOnChain([{ address }], fixtureEnv, { fresh: true });
    assert.equal(byAddress.get(address).rpcVerified, false);
  }
});

test("DEX decoders reject a disabled DLMM, out-of-bounds active bins and a withdraw-only AMM v4", async (t) => {
  const address = fixtureAddress(104);
  const cases = [
    [meteoraFixture(4, WSOL_MINT, unitQuoteMint, { status: 1 }), "unverified-meteora-disabled"],
    ...[{ activeId: MIN_DLMM_BIN_ID - 1 }, { activeId: MAX_DLMM_BIN_ID + 1 }, { activeId: 109193 },
      { minBinId: MIN_DLMM_BIN_ID - 1 }, { maxBinId: MAX_DLMM_BIN_ID + 1 }, { minBinId: 0, maxBinId: 0 }].map((bounds) =>
      [meteoraFixture(4, WSOL_MINT, unitQuoteMint, bounds), "unverified-meteora-bin-bounds"]),
    [raydiumAmmFixture(address, undefined, undefined, 3n).account, "unverified-raydium-amm-status"],
  ];
  let account;
  mockFixtureFetch(t, async (input, init) => raydiumAccountResponse(input, init, address, account));
  for (const [fixture, feeSource] of cases) {
    account = fixture;
    const { byAddress } = await inspectDexPoolsOnChain([{ address }], fixtureEnv, { fresh: true });
    assert.equal(byAddress.get(address).rpcVerified, false);
    assert.equal(byAddress.get(address).feeSource, feeSource);
  }
});

async function buildUnitHeadToHeadAudit(windowHours = 168) {
  const poolA = fixtureAddress(11);
  const poolB = fixtureAddress(12);
  const onchain = {
    ownerProgram: DEX_PROGRAMS.ORCA_WHIRLPOOL, feeRateRaw: 400, protocolFeeRateRaw: 1_300, tickSpacing: 8, slot: 100,
    sqrtPriceX64: (1n << 64n).toString(), spotPriceRaw: 1,
    decimals: [9, 6],
    tokenMintA: WSOL_MINT, tokenMintB: unitQuoteMint, tokenVaultA: fixtureAddress(13), tokenVaultB: fixtureAddress(14),
  };
  const bytes = Buffer.alloc(121);
  createHash("sha256").update("event:Traded").digest().copy(bytes, 0, 0, 8);
  Buffer.from(decodeBase58(poolA)).copy(bytes, 8);
  bytes[40] = 1;
  for (const [offset, value] of [[49, 1n], [65, 1n], [73, 100_000n], [81, 50_000n], [105, 35n], [113, 5n]]) {
    bytes.writeBigUInt64LE(value, offset);
  }
  const event = { ...decodeTradedEventBytes(bytes), logIndex: 3 };
  const calibrated = calibrateOrcaTradedEvent(event, onchain);
  const vaultBalanceCheck = reconcileOrcaVaultDeltas(onchain, [event], 100_000n, -50_000n);
  const calibration = {
    ...calibrated, verified: true, ownerProgram: onchain.ownerProgram, poolAddress: poolA, commitment: "finalized",
    signature: encodeBase58(Buffer.alloc(64, 11)), slot: 99, poolStateSlot: onchain.slot, slotDelta: 1,
    feeRateRaw: onchain.feeRateRaw, protocolFeeRateRaw: onchain.protocolFeeRateRaw, eventLogIndex: event.logIndex,
    direction: "A_TO_B", inputMint: WSOL_MINT, outputMint: unitQuoteMint,
    allEventsExactMatch: true, allEventsSingleTickStep: true, calibrationScope: "fixed-fee-single-tick-step",
    vaultDeltaVerified: true, events: [calibrated], vaultBalanceCheck,
  };
  const windowStartTs = unitDay;
  const windowEndTs = windowStartTs + (windowHours - 1) * 3600;
  const candles = Array.from({ length: 84 }, (_, i) => [windowStartTs + i * 3600, 2, 2, 2, 2, i < 2 ? 55_000 : 0, 2, 1, 2, 1]);
  const buildSim = async (poolAddress, feeRatePct, account, proof) => {
    const replayInputs = { ...unitReplay, timeframe: "hour", feeRatePct, rangePct: 10,
      fullRange: true, pricingModel: "amm-v2-constant-product", windowStartTs, windowEndTs };
    const frozenOhlcv = await freezeOhlcvSnapshot({ poolAddress, timeframe: "hour", source: "unit",
      candles, fetchedAt: new Date((windowEndTs + 3600) * 1000).toISOString() });
    const replay = replayHistoricalOhlcv({ ...replayInputs, candles: frozenOhlcv.candles });
    return {
      pool: { baseMint: WSOL_MINT, quoteMint: unitQuoteMint, onchain: {
        tokenMintA: WSOL_MINT, tokenMintB: unitQuoteMint, ...account,
        rpcVerified: true, feeSource: "solana-rpc-onchain", feeRatePct, protocolCutPct: 13,
      } },
      priceTokenMint: WSOL_MINT, frozenOhlcv, replayInputs, replay, calibration: proof, breakevenFeeVsIl: replay.breakevenFeeVsIl,
    };
  };
  return buildReproducibleAuditBundle({
    poolA: await buildSim(poolA, 0.04, onchain, calibration),
    poolB: await buildSim(poolB, 0.08, { ownerProgram: DEX_PROGRAMS.RAYDIUM_AMM_V4, fullRangeNative: true, status: "6" }, null),
    settings: { depositUsd: unitReplay.depositUsd, rangePct: 10, fullRange: true, timeframe: "hour",
      windowStartTs, windowEndTs, beforeTimestamp: windowEndTs + 3599, windowCoverageRatio: { poolA: 0.5, poolB: 0.5, shared: 0.5 } },
    comparison: { winnerByNetVsHodl: poolB, winnerByBreakevenCoverage: null, netVsHodlDiffUsd: -3.48,
      feeDiffUsd: -3.48, ilDiffUsd: 0, breakevenCoverageDiff: null, breakevenRequiredAprDiffPct: 0 },
  });
}

test("Audit verifiers reject an 84-hour head-to-head window before RPC", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", () => assert.fail("Unexpected RPC request"));
  const forged = await buildUnitHeadToHeadAudit(84);
  await assert.rejects(verifyAuditBundleOffline(forged), /full replay window/);
  await assert.rejects(verifyAuditBundleOnChain(forged, fixtureEnv), /full replay window/);
  assert.equal(fetch.mock.callCount(), 0);
});

test("17. Offline audit verification rejects a tampered winner or Orca fee or vault proof", async () => {
  const audit = await buildUnitHeadToHeadAudit();
  const [{ poolAddress: poolA }] = audit.pools;
  const offline = await verifyAuditBundleOffline(audit);
  assert.equal(offline.offlineIntegrityVerified, true);
  assert.equal(offline.onChainVerified, false);
  assert.match(offline.bundleSha256, /^[0-9a-f]{64}$/);

  const forgedBounds = structuredClone(audit);
  forgedBounds.pools[0].replayInputs.windowStartTs += 3600;
  await assert.rejects(verifyAuditBundleOffline(rehashAudit(forgedBounds)), /replay settings\.windowStartTs/);

  const wrongWinner = structuredClone(audit);
  wrongWinner.comparison.winnerByNetVsHodl = poolA;
  await assert.rejects(verifyAuditBundleOffline(rehashAudit(wrongWinner)), /comparison\.winnerByNetVsHodl/);
  const wrongVaultProof = structuredClone(audit);
  wrongVaultProof.pools[0].finalizedTxCalibration.vaultBalanceCheck.vaultDeltaVerified = false;
  await assert.rejects(verifyAuditBundleOffline(rehashAudit(wrongVaultProof)), /vaultBalanceCheck/);
  const wrongFeeProof = structuredClone(audit);
  wrongFeeProof.pools[0].finalizedTxCalibration.exactIntegerMatch = false;
  await assert.rejects(verifyAuditBundleOffline(rehashAudit(wrongFeeProof)), /finalizedTxCalibration summary/);

  const reordered = Object.fromEntries(Object.entries(audit).reverse());
  assert.equal((await verifyAuditBundleOffline(reordered)).bundleSha256, audit.bundleSha256);
  for (const mutate of [
    (value) => { value.ownershipDisclosure += " edited"; },
    (value) => { value.settings = { rangePct: 20 }; },
    (value) => { value.comparison.winnerByNetVsHodl = poolA; },
    (value) => { value.pools[0].onchain.slot++; },
    (value) => { value.pools[0].frozenOhlcv.fetchedAt = "2026-12-15T00:00:00.000Z"; },
    (value) => { value.pools[0].frozenOhlcv.candles[0][5]++; },
    (value) => { value.bundleSha256 = "0".repeat(64); },
  ]) {
    const tampered = structuredClone(audit);
    mutate(tampered);
    await assert.rejects(verifyAuditBundleOffline(tampered), /bundleSha256/);
  }

  for (const key of ["schemaVersion", "network", "attribution", "ownershipDisclosure", "generatedAt"]) {
    await assert.rejects(verifyAuditBundleOffline({ ...audit, [key]: "" }), /top-level schema|generatedAt/);
  }
  const changedCommand = structuredClone(audit);
  changedCommand.verification.rpcCommand += " changed";
  await assert.rejects(verifyAuditBundleOffline(changedCommand), /verification instructions/);
  for (const evidence of [null, undefined]) {
    const stripped = structuredClone(audit);
    if (evidence === undefined) delete stripped.pools[0].finalizedTxCalibration;
    else stripped.pools[0].finalizedTxCalibration = evidence;
    await assert.rejects(verifyAuditBundleOffline(stripped), /bundleSha256/);
    await assert.rejects(verifyAuditBundleOffline(rehashAudit(stripped)), /mandatory fixed-fee single-tick-step/);
  }
  for (const [index, edit, expected] of [
    [0, { depositUsd: 5_000 }, /comparison settings\.depositUsd/],
    [1, { rangePct: 20 }, /comparison settings\.rangePct/],
    [1, { fullRange: false }, /comparison settings\.fullRange/],
    [0, { pricingModel: "clmm-continuous" }, /CLMM pricingModel/],
    [1, { pricingModel: "meteora-dlmm-discrete-bins" }, /Raydium AMM v4 pricingModel/],
    [1, { feeRatePct: 0.09 }, /replay feeRatePct/],
    [0, { protocolCutPct: 10 }, /replay protocolCutPct/],
  ]) {
    const altered = structuredClone(audit);
    Object.assign(altered.pools[index].replayInputs, edit);
    await assert.rejects(verifyAuditBundleOffline(rehashAudit(altered)), expected);
  }
  const override = structuredClone(audit);
  override.pools[1].feeOverrideApplied = true;
  await assert.rejects(verifyAuditBundleOffline(rehashAudit(override)), /feeOverrideApplied/);
  const splash = structuredClone(audit);
  Object.assign(splash.pools[0].onchain, { isSplashPool: true, fullRangeNative: true, tickSpacing: 32896, feeTierIndex: 32896 });
  await assert.rejects(verifyAuditBundleOffline(rehashAudit(splash)), /Orca Splash pricingModel/);
  await assert.rejects(verifyAuditBundleOffline(rehashAudit({ ...audit, settings: null })), /audit settings/);
  for (const key of ["windowStartTs", "windowEndTs", "beforeTimestamp", "windowCoverageRatio"]) {
    const missing = structuredClone(audit);
    delete missing.settings[key];
    await assert.rejects(verifyAuditBundleOffline(rehashAudit(missing)), /window settings|windowCoverageRatio/);
  }
  const short = structuredClone(audit);
  short.settings.windowCoverageRatio.shared = 0.494;
  for (const p of short.pools) {
    const snap = p.frozenOhlcv;
    p.frozenOhlcv = await freezeOhlcvSnapshot({ ...snap, candles: snap.candles.slice(0, 83) });
    const replay = replayHistoricalOhlcv({ ...p.replayInputs, candles: p.frozenOhlcv.candles });
    p.breakevenFeeVsIl = replay.breakevenFeeVsIl;
    p.netVsHodlUsd = replay.metrics.netVsHodlUsd;
  }
  await assert.rejects(verifyAuditBundleOffline(rehashAudit(short)), /shared window coverage/);
});

test("18. simulateTransaction fails closed when value.err is missing", async (t) => {
  const methods = [];
  const rpcUrl = "https://memo-simulation.test";
  t.mock.method(globalThis, "fetch", async (input, init) => {
    assert.equal(input, rpcUrl);
    const { method } = JSON.parse(init.body);
    methods.push(method);
    if (method === "getGenesisHash") return Response.json({ result: SOLANA_MAINNET_GENESIS_HASH });
    if (method === "getLatestBlockhash") {
      return Response.json({ result: { value: { blockhash: fixtureAddress(15) } } });
    }
    assert.equal(method, "simulateTransaction");
    return Response.json({ result: { value: { logs: ["test memo"] } } });
  });
  const { simulation } = await buildVerifiedMainnetLpPlanTx({
    feePayerBase58: fixtureAddress(16), memoText: "unit-test", simulate: true, env: { SOLANA_MAINNET_RPC: rpcUrl },
  });
  assert.deepEqual(methods, ["getGenesisHash", "getLatestBlockhash", "simulateTransaction"]);
  assert.equal(simulation.ok, false);
  assert.equal(simulation.err, "MALFORMED_SIMULATION_RESPONSE");
});

test("Mainnet Memo rejects named and disguised Devnet RPCs and expires genesis verification after ten minutes", async (t) => {
  const devnetGenesis = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
  const customRpc = "https://memo-genesis.test";
  const mainnetRpc = "https://memo-genesis.test/mainnet";
  const start = Date.UTC(2025, 0, 1);
  let now = start;
  t.mock.method(Date, "now", () => now);
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const { method, params } = JSON.parse(init.body);
    calls.push([url, method]);
    assert.ok(url === customRpc || url === mainnetRpc);
    if (method === "getGenesisHash") {
      assert.deepEqual(params, []);
      return Response.json({ result: url === mainnetRpc && now < start + 600_000
        ? SOLANA_MAINNET_GENESIS_HASH : devnetGenesis });
    }
    assert.equal(url, mainnetRpc);
    assert.equal(method, "getLatestBlockhash");
    return Response.json({ result: { value: { blockhash: fixtureAddress(15) } } });
  });
  const build = (env) => buildVerifiedMainnetLpPlanTx({ feePayerBase58: fixtureAddress(16), memoText: "unit-test", env });
  for (const url of ["https://api.devnet.solana.com", "https://rpc.example.com/solana/%74estnet"]) {
    await assert.rejects(build({ SOLANA_MAINNET_RPC: url }), { code: "RPC_NON_MAINNET_URL" });
  }
  assert.deepEqual(calls, []);
  const mismatch = { message: "RPC endpoint is not Solana Mainnet-Beta (genesis hash mismatch)" };
  await assert.rejects(build({ SOLANA_MAINNET_RPC: customRpc }), mismatch);
  await assert.rejects(solanaRpc("getSlot", [], { HELIUS_MAINNET_RPC: customRpc }), mismatch);
  assert.deepEqual(calls.splice(0), [[customRpc, "getGenesisHash"], [customRpc, "getGenesisHash"]]);

  const env = { HELIUS_MAINNET_RPC: mainnetRpc };
  assert.equal((await build(env)).network, "solana-mainnet-beta");
  now += 599_999;
  assert.equal((await build(env)).recentBlockhash, fixtureAddress(15));
  now++;
  await assert.rejects(build(env), mismatch);
  assert.deepEqual(calls, ["getGenesisHash", "getLatestBlockhash", "getLatestBlockhash", "getGenesisHash"]
    .map((method) => [mainnetRpc, method]));
});

test("19. A 20-buy, zero-sell pool is untrustworthy and cannot be recommended", async (t) => {
  const address = fixtureAddress(17);
  const { account, pool } = raydiumAmmFixture(address, { buys: 20, sells: 0 });
  const sanity = detectPoolDataIllusions({ dexId: "raydium", reserveUsd: unitReplay.poolTvlUsd,
    volume24hUsd: 55_000, buys24h: 20, sells24h: 0 });
  assert.equal(sanity.trustworthy, false);
  assert.ok(sanity.flags.some((flag) => flag.startsWith("ZERO_SELL_HONEYPOT:")));
  mockFixtureFetch(t, async (input, init) => {
    const url = new URL(input);
    if (url.origin === fixtureRpc) return raydiumAccountResponse(input, init, address, account);
    assert.equal(url.origin, "https://api.geckoterminal.com");
    assert.equal(url.pathname, "/api/v2/search/pools");
    return Response.json({ data: [pool] });
  });
  const result = await comparePairPools({ pair: "SOL TEST", env: fixtureEnv });
  assert.equal(result.pools.length, 1);
  assert.equal(result.pools[0].onchain.rpcVerified, true);
  assert.deepEqual(result.pools[0].sanity, sanity);
  assert.equal(result.recommendedPoolAddress, null);
});

test("Pair discovery keeps a single exact match and blocks automatic head-to-head replay", async (t) => {
  const addresses = [131, 132, 133].map(fixtureAddress);
  const fixtures = addresses.map((address) => raydiumAmmFixture(address));
  fixtures[0].pool.attributes.name = "ALPHA / BETA";
  for (const { pool } of fixtures.slice(1)) pool.attributes.name = "OTHER / TOKEN";
  mockFixtureFetch(t, async (input, init) => {
    if (input === fixtureRpc) {
      const { method, params } = JSON.parse(init.body);
      assert.equal(method, "getMultipleAccounts");
      const value = params[0].map((address) => fixtures[addresses.indexOf(address)].account);
      return Response.json({ result: { context: { slot: 400_000_000 }, value } });
    }
    const url = new URL(input);
    assert.equal(url.pathname, "/api/v2/search/pools");
    assert.equal(url.searchParams.get("query"), "ALPHA BETA");
    return Response.json({ data: fixtures.map(({ pool }) => pool) });
  });

  const call = (path) => worker.fetch(new Request(`https://solyield.test/api/${path}`), fixtureEnv);
  const compare = await call("compare?pair=ALPHA%20BETA");
  assert.equal(compare.status, 200);
  const ranking = await compare.json();
  assert.deepEqual(ranking.pools.map(({ address, name }) => [address, name]), [[addresses[0], "ALPHA / BETA"]]);
  assert.equal(ranking.recommendedPoolAddress, addresses[0]);
  assert.deepEqual(ranking.excludedPools, []);
  for (const path of ["head-to-head?pair=ALPHA%20BETA", "audit-export?mode=head-to-head&pair=ALPHA%20BETA"]) {
    const response = await call(path);
    assert.equal(response.status, 422, path);
    const { code, details } = await response.json();
    assert.equal(code, "INSUFFICIENT_TRUSTWORTHY_POOLS");
    assert.equal(details.trustworthyPoolCount, 1);
  }
});

test("Pool ranking excludes unavailable 24h volume and preserves explicit zero volume", async (t) => {
  for (const h24 of [undefined, null, "", " ", "NaN", "Infinity", Infinity]) {
    assert.equal(normalizePool({ attributes: { volume_usd: { h24 } } }).volume24hUsd, null);
  }
  const addresses = [134, 135, 136, 137].map(fixtureAddress);
  const volumes = [undefined, null, "0", 0];
  const fixtures = addresses.map((address, i) => {
    const fixture = raydiumAmmFixture(address);
    Object.assign(fixture.pool.attributes, { name: "VOLUME / TEST", volume_usd: { h24: volumes[i] } });
    return fixture;
  });
  mockFixtureFetch(t, async (input, init) => {
    if (input === fixtureRpc) {
      const { method, params } = JSON.parse(init.body);
      assert.equal(method, "getMultipleAccounts");
      assert.deepEqual(params[0], addresses);
      return Response.json({ result: { context: { slot: 400_000_000 }, value: fixtures.map(({ account }) => account) } });
    }
    assert.equal(new URL(input).pathname, "/api/v2/search/pools");
    return Response.json({ data: fixtures.map(({ pool }) => pool) });
  });
  const { pools, excludedPools } = await comparePairPools({ pair: "VOLUME TEST", env: fixtureEnv });
  assert.deepEqual(pools.map(({ address, volume24hUsd, baseNetFeeAprPct }) => [address, volume24hUsd, baseNetFeeAprPct]),
    addresses.slice(2).map((address) => [address, 0, 0]));
  assert.deepEqual(excludedPools.map(({ address, volume24hUsd, baseNetFeeAprPct, code, excludedReason }) =>
    [address, volume24hUsd, baseNetFeeAprPct, code, excludedReason]), addresses.slice(0, 2).map((address) =>
    [address, null, null, "VOLUME_24H_UNAVAILABLE", "Missing 24h pool volume from CoinGecko"]));
});

test("10-field snapshots value entry at the USD open and every candle at its USD close", async () => {
  const candles = [[...unitCandles[0], 200, 100, 400, 200], [...unitCandles[1], 400, 200, 400, 200]];
  const frozen = await freezeOhlcvSnapshot({ poolAddress: fixtureAddress(20), timeframe: "day", source: "unit", candles });
  assert.match(frozen.canonicalFormat, /baseOpenUsd,quoteOpenUsd,baseCloseUsd,quoteCloseUsd/);
  assert.equal((await verifyFrozenOhlcvHash(frozen)).valid, true);
  for (const fullRange of [false, true]) {
    const { metrics, timeline } = replayHistoricalOhlcv({ ...unitReplay, candles, fullRange });
    assert.equal(timeline[0].lpValueUsd, 20_000);
    assert.equal(metrics.endingLpValueUsd, 20_000);
    assert.equal(metrics.endingHodlValueUsd, 20_000);
    assert.equal(metrics.impermanentLossUsd, 0);
  }
});

test("Replay annualizes each observed log return using its actual elapsed time", () => {
  for (const [hours, expectedPct] of [[[0, 48, 96], 18.9], [[0, 1, 2], 131.1], [[0, 1, 49], 18.9]]) {
    const candles = [1, 1, 1.02].map((price, i) =>
      [unitDay + hours[i] * 3600, price, price, price, price, 55_000]);
    const replay = replayHistoricalOhlcv({ ...unitReplay, timeframe: "hour", candles });
    assert.equal(replay.metrics.realizedVolAnnPct, expectedPct);
  }
});

test("Replay counts timestamp gaps and weights required breakeven volume by active liquidity", () => {
  const bar = (day, price, volume) => [unitDay + 86400 * day, price, price, price, price, volume];
  const gap = replayHistoricalOhlcv({ ...unitReplay, candles: [bar(0, 100, 100), bar(2, 200, 0), bar(5, 200, 900)] });
  for (const data of [gap, gap.metrics]) {
    assert.equal(data.expectedCandles, 6);
    assert.equal(data.missingCandleCount, 3);
    assert.equal(data.candleCoveragePct, 50);
  }
  assert.equal(gap.metrics.timeInRangePct, 16.7);
  assert.equal(gap.metrics.observedTimeInRangePct, 33.3);
  assert.equal(gap.metrics.maxOutOfRangeStreak, 4);

  const skewed = replayHistoricalOhlcv({ ...unitReplay, candles: [bar(0, 100, 100), bar(1, 200, 900)] });
  const equal = replayHistoricalOhlcv({ ...unitReplay, candles: [bar(0, 100, 500), bar(1, 200, 500)] });
  assert.equal(skewed.metrics.timeInRangePct, 50);
  assert.equal(skewed.breakevenFeeVsIl.inRangeVolumeSharePct, 10);
  assert.equal(equal.breakevenFeeVsIl.inRangeVolumeSharePct, 50);
  assert.ok(Math.abs(skewed.breakevenFeeVsIl.requiredDailyPoolVolumeUsd - 5 * equal.breakevenFeeVsIl.requiredDailyPoolVolumeUsd) < 0.04);

  const unpaid = replayHistoricalOhlcv({ ...unitReplay, candles: [bar(0, 100, 0), bar(1, 200, 1000)] });
  assert.ok(unpaid.metrics.impermanentLossUsd < 0);
  assert.equal(unpaid.metrics.estimatedFeesUsd, 0);
  assert.equal(unpaid.metrics.breakevenDaysForIl, null);
  assert.equal(unpaid.breakevenFeeVsIl.breakevenReached, false);
  assert.equal(unpaid.breakevenFeeVsIl.requiredDailyPoolVolumeUsd, null);
  assert.match(renderHomeHtml(), /breakevenReached \? "Covered"[\s\S]+Uncovered \(\$0 fees\)/);
});

test("Replay snaps CLMM ranges and limits Meteora DLMM to native ranges of at most 1,400 bins", async (t) => {
  t.mock.method(Date, "now", () => (unitDay + 2 * 86_400) * 1000);
  const options = { ...unitReplay, candles: unitCandles };
  const tickSpacing = 64;
  const clmm = replayHistoricalOhlcv({ ...options, tickSpacing });
  const lower = Math.floor(Math.log(2 * 0.9) / Math.log(1.0001) / tickSpacing);
  const upper = Math.ceil(Math.log(2 * 1.1) / Math.log(1.0001) / tickSpacing);
  assert.equal(clmm.backtestRange.minPrice, (Number(24681977536509328623n) / 2 ** 64) ** 2);
  assert.equal(clmm.backtestRange.maxPrice, (Number(27430843164986658787n) / 2 ** 64) ** 2);
  for (const data of [clmm.backtestRange, clmm.assumptions]) {
    assert.equal(data.tickSpacing, tickSpacing);
    assert.equal(data.lowerTick / tickSpacing, lower);
    assert.equal(data.upperTick / tickSpacing, upper);
    assert.equal(data.snappedTickStepSpan, upper - lower);
  }
  const binStep = 4;
  const fullRangeError = { code: "DLMM_FULL_RANGE_UNSUPPORTED", status: 422 };
  const binLimitError = { code: "DLMM_BIN_LIMIT_EXCEEDED", status: 422 };
  assert.throws(() => replayHistoricalOhlcv({ ...options, binStep, fullRange: true }), fullRangeError);
  assert.throws(() => replayHistoricalOhlcv({ ...options, binStep, rangePct: 30 }), binLimitError);
  assert.ok(countDlmmBins(30, binStep) > MAX_METEORA_DLMM_BINS);

  const address = fixtureAddress(21);
  const { pool } = raydiumAmmFixture(address);
  pool.relationships.dex.data.id = "meteora";
  const account = meteoraFixture(binStep, unitQuoteMint, WSOL_MINT);
  mockFixtureFetch(t, async (input, init) => {
    const url = new URL(input);
    if (url.origin === fixtureRpc) {
      const { params } = JSON.parse(init.body);
      if (params[0][0] === address) return raydiumAccountResponse(input, init, address, account);
      assert.deepEqual(params[0], [unitQuoteMint, WSOL_MINT]);
      return Response.json({ result: { context: { slot: 400_000_000 }, value: [mintFixture(6, TOKEN_2022_PROGRAM, 166), mintFixture(9)] } });
    }
    if (url.pathname.endsWith("/trades")) return Response.json({ data: [] });
    if (url.pathname.endsWith("/ohlcv/day")) return Response.json({ data: { attributes: { ohlcv_list: unitCandles } } });
    assert.ok(url.pathname.endsWith(address));
    return Response.json({ data: pool });
  });
  const simulation = { poolAddress: address, timeframe: "day", env: fixtureEnv };
  await assert.rejects(simulatePoolPosition({ ...simulation, fullRange: true }), fullRangeError);
  await assert.rejects(simulatePoolPosition({ ...simulation, rangePct: 30 }), binLimitError);
  const sim = await simulatePoolPosition({ ...simulation, rangePct: 10 });
  assert.deepEqual(sim.pool.onchain.decimals, [6, 9]);
  assert.equal(sim.replayInputs.poolOrderReversed, true);
  assert.equal(sim.replayInputs.priceDecimalShift, 3);
  const logBinFactor = Math.log1p(binStep / 10_000);
  const minBinId = Math.floor(Math.log(1_000 / 2.2) / logBinFactor);
  const maxBinId = Math.ceil(Math.log(1_000 / 1.8) / logBinFactor);
  const { backtestRange } = sim.replay;
  assert.equal(backtestRange.minBinId, minBinId);
  assert.equal(backtestRange.maxBinId, maxBinId);
  assert.equal(backtestRange.minPrice, 1 / (Math.exp(maxBinId * logBinFactor) / 1_000));
  assert.equal(backtestRange.maxPrice, 1 / (Math.exp(minBinId * logBinFactor) / 1_000));
  assert.match(sim.rangeSweep168h.modelNote, /binStep=4 bps, protocol max 1,400 bins/);
  assert.deepEqual(sim.rangeSweep168h.rows.map(({ rangePct, fullRange }) => [rangePct, fullRange]),
    [[2, false], [5, false], [10, false], [15, false]]);
});

function whirlpoolAccount({ tickSpacing = 8, feeTierIndex = tickSpacing, vaultA, vaultB, sqrtPriceX64 = 1n << 60n }) {
  const bytes = Buffer.alloc(653);
  Buffer.from("3f95d10ce1806309", "hex").copy(bytes);
  for (const [offset, value] of [[41, tickSpacing], [43, feeTierIndex], [45, 400], [47, 1_300]]) {
    bytes.writeUInt16LE(value, offset);
  }
  bytes.writeBigUInt64LE(BigInt.asUintN(64, sqrtPriceX64), 65);
  bytes.writeBigUInt64LE(sqrtPriceX64 >> 64n, 73);
  for (const [offset, key] of [[101, WSOL_MINT], [133, vaultA], [181, unitQuoteMint], [213, vaultB]]) {
    Buffer.from(decodeBase58(key)).copy(bytes, offset);
  }
  return { owner: DEX_PROGRAMS.ORCA_WHIRLPOOL, data: [bytes.toString("base64"), "base64"] };
}

function orcaTransaction({ address, signature, vaultA, vaultB, crossTickBoundary = false }) {
  const event = Buffer.alloc(121);
  createHash("sha256").update("event:Traded").digest().copy(event, 0, 0, 8);
  Buffer.from(decodeBase58(address)).copy(event, 8);
  const postSqrtPrice = crossTickBoundary ? BigInt(Math.round(1.0001 ** (-9 / 2) * 2 ** 64)) : 0n;
  // Move from tick 0 to a negative tick for the multi-step fixture.
  event[40] = 1;
  for (const [offset, value] of [[49, 1n], [57, postSqrtPrice], [65, crossTickBoundary ? 0n : 1n],
    [73, 100_000n], [81, 50_000n], [105, 35n], [113, 5n]]) event.writeBigUInt64LE(value, offset);
  const balance = (accountIndex, mint, amount) => ({ accountIndex, mint, uiTokenAmount: { amount } });
  const program = DEX_PROGRAMS.ORCA_WHIRLPOOL;
  return {
    slot: 399_999_999,
    transaction: { signatures: [signature], message: { accountKeys: [vaultA, vaultB] } },
    meta: {
      err: null,
      logMessages: [`Program ${program} invoke [1]`, `Program data: ${event.toString("base64")}`, `Program ${program} success`],
      preTokenBalances: [balance(0, WSOL_MINT, "1000"), balance(1, unitQuoteMint, "60000")],
      postTokenBalances: [balance(0, WSOL_MINT, "101000"), balance(1, unitQuoteMint, "10000")],
    },
  };
}

test("Orca rejects adaptive tiers, verifies static Splash Pools and rejects a multi-step finalized swap with matching fees", async (t) => {
  t.mock.method(Date, "now", () => (unitDay + 2 * 86_400) * 1000);
  const address = fixtureAddress(22);
  const { pool: metadata } = raydiumAmmFixture(address);
  const nearUpperTick = 1.0001 ** 420000 * 1000;
  const splashCandles = unitCandles.map(([ts]) => [ts, nearUpperTick, nearUpperTick, nearUpperTick, nearUpperTick, 500]);
  const vaultA = fixtureAddress(23);
  const vaultB = fixtureAddress(24);
  const signature = encodeBase58(Buffer.alloc(64, 22));
  let account = whirlpoolAccount({ vaultA, vaultB, tickSpacing: 64, feeTierIndex: 32896 });
  let mintsAvailable = true;
  const tx = orcaTransaction({ address, signature, vaultA, vaultB, crossTickBoundary: true });
  mockFixtureFetch(t, async (input, init) => {
    if (new URL(input).origin !== fixtureRpc) {
      const path = new URL(input).pathname;
      if (path.endsWith("/trades")) return Response.json({ data: [] });
      if (path.endsWith("/ohlcv/day")) return Response.json({ data: { attributes: { ohlcv_list: splashCandles } } });
      assert.ok(path.endsWith(address));
      return Response.json({ data: metadata });
    }
    const { method, params } = JSON.parse(init.body);
    if (method === "getMultipleAccounts") {
      if (params[0][0] === address) return raydiumAccountResponse(input, init, address, account);
      assert.deepEqual(params[0], [WSOL_MINT, unitQuoteMint]);
      return Response.json({ result: { context: { slot: 400_000_000 },
        value: [mintFixture(9), mintsAvailable ? mintFixture(6) : null] } });
    }
    if (method === "getSignaturesForAddress") return Response.json({ result: [] });
    assert.equal(method, "getTransaction");
    assert.equal(params[1].commitment, "finalized");
    return Response.json({ result: tx });
  });
  const inspect = async () => (await inspectDexPoolsOnChain([{ address }], fixtureEnv, { fresh: true })).byAddress.get(address);
  const assertAdaptive = async () => {
    const pool = await inspect();
    assert.equal(pool.rpcVerified, false);
    assert.equal(pool.feeSource, "unverified-orca-adaptive-fee");
    assert.equal(pool.adaptiveFee, true);
  };
  await assertAdaptive();
  account = whirlpoolAccount({ vaultA, vaultB, tickSpacing: 8, feeTierIndex: 32768 });
  await assertAdaptive();
  const sqrtPriceX64 = sqrtPriceFromTickIndex(420000);
  account = whirlpoolAccount({ vaultA, vaultB, tickSpacing: 32768, sqrtPriceX64 });
  const fullRangeOnly = await inspect();
  assert.equal(fullRangeOnly.rpcVerified, true);
  assert.equal(fullRangeOnly.fullRangeNative, true);
  assert.equal(fullRangeOnly.fullRangeOnly, true);
  assert.equal(fullRangeOnly.supportsConcentrated, false);
  assert.equal(fullRangeOnly.feeModel, "orca-full-range-only-static");
  const thresholdSim = await simulatePoolPosition({
    poolAddress: address, timeframe: "day", env: fixtureEnv, includeCalibration: false,
  });
  assert.equal(thresholdSim.pool.effectiveFullRange, true);
  assert.equal(thresholdSim.replayInputs.pricingModel, "orca-full-range-only");
  assert.deepEqual([thresholdSim.replay.backtestRange.lowerTick, thresholdSim.replay.backtestRange.upperTick],
    [-425984, 425984]);

  account = whirlpoolAccount({ vaultA, vaultB, tickSpacing: 32896, feeTierIndex: 32896, sqrtPriceX64 });
  const splash = await inspect();
  assert.equal(splash.rpcVerified, true);
  assert.equal(splash.feeSource, "solana-rpc-onchain");
  assert.equal(splash.programLabel, "Orca Splash Pool (Full-Range)");
  assert.equal(splash.fullRangeNative, true);
  assert.equal(splash.fullRangeOnly, true);
  assert.equal(splash.supportsConcentrated, false);
  assert.equal(splash.feeModel, "orca-splash-static");
  assert.equal(splash.isSplashPool, true);
  assert.equal(splash.tickSpacing, 32896);
  assert.equal(splash.feeTierIndex, 32896);
  assert.deepEqual(splash.decimals, [9, 6]);
  assert.equal(splash.sqrtPriceX64, sqrtPriceX64.toString());
  const sim = await simulatePoolPosition({ poolAddress: address, timeframe: "day", env: fixtureEnv, includeCalibration: false });
  const { backtestRange, splitAtCurrent } = sim.replay;
  assert.equal(sim.replayInputs.pricingModel, "orca-splash-full-range");
  assert.equal(splitAtCurrent.basePct, 24.11);
  assert.equal(splitAtCurrent.currentPrice, splash.spotPriceRaw * 1000);
  assert.deepEqual([backtestRange.lowerTick, backtestRange.upperTick], [-427648, 427648]);
  assert.deepEqual(sim.rangeSweep168h.rows.map(({ label }) => label), ["Splash Full Range (±427,648 ticks)"]);
  const outside = 1.0001 ** 430000 * 1000;
  const finite = replayHistoricalOhlcv({ ...sim.replayInputs,
    candles: [splashCandles[0], [unitCandles[1][0], outside, outside, outside, outside, 500]] });
  assert.equal(finite.timeline[1].inRangeFraction, 0);
  assert.ok(finite.metrics.impermanentLossUsd < 0);
  mintsAvailable = false;
  assert.equal((await inspect()).feeSource, "unverified-mint-decimals");
  mintsAvailable = true;
  account = whirlpoolAccount({ vaultA, vaultB });
  const onchainPool = await inspect();
  assert.equal(onchainPool.rpcVerified, true);
  const proof = await calibratePoolFeesFromFinalizedTx({ poolAddress: address, onchainPool,
    candidateSignatures: [signature], env: fixtureEnv });
  assert.equal(proof.verified, false);
  assert.equal(proof.skippedMismatches[0].allEventsExactMatch, true);
  assert.equal(proof.skippedMismatches[0].allEventsSingleTickStep, false);
  assert.equal(proof.skippedMismatches[0].vaultBalanceCheck.vaultDeltaVerified, true);
});

test("RPC audit re-reads the account, revalidates replay fees and checks every finalized Orca log and vault", async (t) => {
  const address = fixtureAddress(25);
  const vaultA = fixtureAddress(26);
  const vaultB = fixtureAddress(27);
  const signature = encodeBase58(Buffer.alloc(64, 25));
  let account = whirlpoolAccount({ vaultA, vaultB });
  let tx = orcaTransaction({ address, signature, vaultA, vaultB });
  let accountReads = 0;
  mockFixtureFetch(t, async (input, init) => {
    const { method, params } = JSON.parse(init.body);
    if (method === "getMultipleAccounts") {
      if (params[0][0] === WSOL_MINT) {
        assert.deepEqual(params[0], [WSOL_MINT, unitQuoteMint]);
        return Response.json({ result: { context: { slot: 400_000_000 }, value: [mintFixture(9), mintFixture(6)] } });
      }
      accountReads++;
      return raydiumAccountResponse(input, init, address, account);
    }
    assert.equal(method, "getTransaction");
    assert.equal(params[0], signature);
    assert.equal(params[1].commitment, "finalized");
    return Response.json({ result: tx });
  });
  const onchain = (await inspectDexPoolsOnChain([{ address }], fixtureEnv)).byAddress.get(address);
  const calibration = await calibratePoolFeesFromFinalizedTx({ poolAddress: address, onchainPool: onchain,
    candidateSignatures: [signature], env: fixtureEnv });
  assert.equal(calibration.allEventsSingleTickStep, true);
  const frozenOhlcv = await freezeOhlcvSnapshot({ poolAddress: address, timeframe: "day", source: "unit", candles: unitDualCurrencyCandles });
  const build = async (feeRatePct, feeOverrideApplied = false) => {
    const replayInputs = { ...unitReplay, ...unitDailyWindow, rangePct: 10, feeRatePct, fullRange: false,
      binStep: onchain.binStep, tickSpacing: onchain.tickSpacing,
      pricingModel: "clmm-continuous", priceDecimalShift: -3, poolOrderReversed: false };
    const replay = replayHistoricalOhlcv({ ...replayInputs, candles: frozenOhlcv.candles });
    return buildReproducibleAuditBundle({
      pool: { baseMint: WSOL_MINT, quoteMint: unitQuoteMint, onchain, feeOverrideApplied },
      calibration, priceTokenMint: WSOL_MINT, frozenOhlcv, replayInputs, replay, breakevenFeeVsIl: replay.breakevenFeeVsIl,
    });
  };
  const audit = await build(onchain.feeRatePct);
  const verified = await verifyAuditBundleOnChain(audit, fixtureEnv);
  assert.equal(accountReads, 2);
  assert.equal(verified.onChainVerified, true);
  assert.equal(verified.bundleSha256, audit.bundleSha256);
  await assert.rejects(verifyAuditBundleOffline(await build(0.08)), /replay feeRatePct/);
  for (const [key, pct] of [["feeRatePct", 0.08], ["protocolCutPct", 20]]) {
    const forged = structuredClone(audit);
    const pool = forged.pools[0];
    pool.onchain[key] = pool.replayInputs[key] = pct;
    const replay = replayHistoricalOhlcv({ ...pool.replayInputs, candles: pool.frozenOhlcv.candles });
    pool.breakevenFeeVsIl = replay.breakevenFeeVsIl;
    pool.netVsHodlUsd = replay.metrics.netVsHodlUsd;
    await assert.rejects(verifyAuditBundleOffline(rehashAudit(forged)), new RegExp(`Orca on-chain ${key} from`));
  }
  await assert.rejects(build(0.08, true), { code: "AUDIT_FEE_OVERRIDE_UNSUPPORTED", status: 422 });
  const originalAccount = account;
  const updated = Buffer.from(account.data[0], "base64");
  updated.writeUInt16LE(800, 45);
  account = { ...account, data: [updated.toString("base64"), "base64"] };
  await assert.rejects(verifyAuditBundleOnChain(audit, fixtureEnv), /live replay feeRatePct/);
  account = originalAccount;
  tx.meta.postTokenBalances[0].uiTokenAmount.amount = "101001";
  await assert.rejects(verifyAuditBundleOnChain(audit, fixtureEnv), /live vault deltas/);
  tx = orcaTransaction({ address, signature, vaultA, vaultB, crossTickBoundary: true });
  await assert.rejects(verifyAuditBundleOnChain(audit, fixtureEnv), /finalized transaction event indices and bytes/);
});

test("Automatic head-to-head excludes flagged pools and manual replay uses only shared closed candles", async (t) => {
  const flagged = fixtureAddress(28);
  const safeA = fixtureAddress(29);
  const safeB = fixtureAddress(30);
  const fixtures = new Map([
    [flagged, raydiumAmmFixture(flagged, { buys: 20, sells: 0 })],
    [safeA, raydiumAmmFixture(safeA)],
    [safeB, raydiumAmmFixture(safeB)],
  ]);
  const currentBarStart = 1_730_001_600;
  t.mock.timers.enable({ apis: ["Date"], now: (currentBarStart + 10) * 1000 });
  assert.equal(currentBarStart % 3600, 0);
  const candles = Array.from({ length: 169 }, (_, index) => [currentBarStart - 3600 * index, 2, 2, 2, 2, 500]);
  const ohlcvQueries = [];
  mockFixtureFetch(t, async (input, init) => {
    const url = new URL(input);
    if (url.origin === fixtureRpc) {
      const { method, params } = JSON.parse(init.body);
      assert.equal(method, "getMultipleAccounts");
      return Response.json({ result: { context: { slot: 400_000_000 }, value: params[0].map((address) => fixtures.get(address).account) } });
    }
    if (url.pathname.endsWith("/search/pools")) {
      const select = url.searchParams.get("query") === "SOL TEST" ? [flagged, safeA] : [flagged, safeA, safeB];
      return Response.json({ data: select.map((address) => fixtures.get(address).pool) });
    }
    const address = url.pathname.split("/")[6];
    if (url.pathname.endsWith("/trades")) return Response.json({ data: [] });
    if (url.pathname.endsWith("/ohlcv/hour")) {
      ohlcvQueries.push(url.searchParams.get("before_timestamp"));
      const usd = url.searchParams.get("currency") === "usd";
      const poolCandles = address === safeB ? candles.slice(0, 101) : candles;
      return Response.json({ data: { attributes: { ohlcv_list: usd ?
        poolCandles.map(([ts, o, h, l, c, vol]) => [ts, o * 100, h * 200, l * 100, c * 200, vol]) : poolCandles } } });
    }
    return Response.json({ data: fixtures.get(address).pool });
  });
  await assert.rejects(compareTwoPoolsHeadToHead({ pair: "SOL TEST", env: fixtureEnv }),
    { code: "INSUFFICIENT_TRUSTWORTHY_POOLS", status: 422 });
  const auto = await compareTwoPoolsHeadToHead({ pair: "TEST SOL", env: fixtureEnv });
  assert.deepEqual([auto.poolA.pool.address, auto.poolB.pool.address].sort(), [safeA, safeB].sort());
  const audit = await buildReproducibleAuditBundle(auto);
  assert.equal(audit.settings.windowEndTs - audit.settings.windowStartTs, 167 * 3600);
  assert.equal(audit.settings.windowCoverageRatio.shared, 0.5952);
  assert.equal(auto.poolA.replay.metrics.expectedCandles, 168);
  assert.equal(auto.poolB.replay.metrics.unknownGapCandles, 68);
  assert.equal((await verifyAuditBundleOffline(audit)).offlineIntegrityVerified, true);
  for (const [key, value] of [["shared", 1], ["poolA", 0.4], ["poolB", 1.01]]) {
    const forgedCoverage = structuredClone(audit);
    forgedCoverage.settings.windowCoverageRatio[key] = value;
    await assert.rejects(verifyAuditBundleOffline(rehashAudit(forgedCoverage)), new RegExp(`windowCoverageRatio\\.${key}`));
  }
  for (const ts of [audit.settings.windowStartTs - 3600, audit.settings.windowEndTs + 3600, audit.settings.windowStartTs + 1]) {
    const forgedWindow = structuredClone(audit);
    const snap = forgedWindow.pools[0].frozenOhlcv;
    snap.candles[0][0] = ts;
    forgedWindow.pools[0].frozenOhlcv = await freezeOhlcvSnapshot(snap);
    await assert.rejects(verifyAuditBundleOffline(rehashAudit(forgedWindow)), /window candle timestamps/);
  }
  const manual = await compareTwoPoolsHeadToHead({ poolAAddress: flagged, poolBAddress: safeA, env: fixtureEnv });
  assert.equal(manual.settings.fullRange, true);
  assert.equal(manual.comparison.poolATrustworthy, false);
  assert.equal(manual.comparison.poolBTrustworthy, true);
  assert.ok(manual.comparison.poolAFlags.some((flag) => flag.startsWith("ZERO_SELL_HONEYPOT:")));
  assert.deepEqual(manual.comparison.poolBFlags, []);
  assert.match(manual.comparison.flaggedPoolWarning, /failed market-data sanity checks/);
  assert.ok(ohlcvQueries.length >= 4);
  assert.ok(ohlcvQueries.every((value) => value === String(currentBarStart - 1)));
  assert.equal(manual.settings.windowEndTs, currentBarStart - 3600);
  assert.equal(manual.poolA.frozenOhlcv.candleCount, 168);
  assert.equal(manual.poolA.frozenOhlcv.lastCandleTs, currentBarStart - 3600);
  assert.deepEqual(manual.poolA.frozenOhlcv.candles[0].slice(6), [200, 100, 400, 200]);
  assert.equal((await verifyAuditBundleOffline(await buildReproducibleAuditBundle(manual))).offlineIntegrityVerified, true);
  assert.match(renderHomeHtml(), /class="pill rose"[^\n]+Flagged pool/);
});

test("Wallet derives Token-2022 ATA from the mint owner and reserves 0.02 native SOL", async (t) => {
  const wallet = fixtureAddress(31);
  const baseAta = await deriveAssociatedTokenAddress(wallet, unitQuoteMint, TOKEN_2022_PROGRAM);
  const quoteAta = await deriveAssociatedTokenAddress(wallet, WSOL_MINT);
  assert.notEqual(baseAta, await deriveAssociatedTokenAddress(wallet, unitQuoteMint, SPL_TOKEN_PROGRAM));
  const tokenBalance = (amount, state) => ({ data: { parsed: { info: { tokenAmount: { amount }, state } } } });
  let state = "initialized";
  const reads = [];
  let extensions = [];
  mockFixtureFetch(t, async (input, init) => {
    assert.equal(input, fixtureRpc);
    const { method, params } = JSON.parse(init.body);
    reads.push(params);
    assert.equal(method, "getMultipleAccounts");
    const value = params[0][0] === unitQuoteMint
      ? [parsedMintFixture(6, TOKEN_2022_PROGRAM, extensions), parsedMintFixture(9)] :
      [{ lamports: 50_000_000 }, tokenBalance("4000000", state), tokenBalance("10000000", state)];
    return Response.json({ result: { context: { slot: 400_000_000 }, value } });
  });
  const result = await checkWalletLpReadiness({
    wallet, baseMint: unitQuoteMint, quoteMint: WSOL_MINT, requiredBase: 3, requiredQuote: 0.05, env: fixtureEnv,
  });
  assert.deepEqual(reads, [[[unitQuoteMint, WSOL_MINT], { encoding: "jsonParsed", commitment: "finalized" }],
    [[wallet, baseAta, quoteAta], { encoding: "jsonParsed" }]]);
  assert.equal(result.nativeSol, 0.05);
  assert.equal(result.gasReserveSol, 0.02);
  assert.equal(result.deployableNativeSol, 0.03);
  assert.equal(result.base.balance, 4);
  assert.equal(result.quote.balance, 0.04);
  assert.equal(result.quote.deficit, 0.01);
  assert.equal(result.readyToDeploy, false);
  state = "frozen";
  const frozen = await checkWalletLpReadiness({
    wallet, baseMint: unitQuoteMint, quoteMint: WSOL_MINT, requiredBase: 0, requiredQuote: 0.02, env: fixtureEnv,
  });
  assert.equal(frozen.base.accountFrozen, true);
  assert.equal(frozen.base.frozenBalance, 4);
  assert.equal(frozen.base.balance, 0);
  assert.equal(frozen.base.ready, false);
  assert.equal(frozen.quote.accountFrozen, true);
  assert.equal(frozen.quote.frozenBalance, 0.01);
  assert.equal(frozen.quote.balance, 0.03);
  assert.equal(frozen.quote.ready, false);
  assert.equal(frozen.readyToDeploy, false);
  state = "initialized";
  for (const extension of ["pausable", "pausableConfig", "nonTransferable"]) {
    extensions = [{ extension, state: { paused: true } }];
    const blocked = await checkWalletLpReadiness({
      wallet, baseMint: unitQuoteMint, quoteMint: WSOL_MINT, requiredBase: 0, requiredQuote: 0.02, env: fixtureEnv,
    });
    assert.equal(blocked.base.mintPaused, extension !== "nonTransferable");
    assert.equal(blocked.base.mintNonTransferable, extension === "nonTransferable");
    assert.equal(blocked.base.balance, 0);
    assert.equal(blocked.base.ready, false);
    assert.equal(blocked.quote.ready, true);
    assert.equal(blocked.readyToDeploy, false);
  }
  extensions = [{ extension: "pausableConfig", state: { paused: false } }];
  const unpaused = await checkWalletLpReadiness({
    wallet, baseMint: unitQuoteMint, quoteMint: WSOL_MINT, requiredBase: 3, requiredQuote: 0.02, env: fixtureEnv,
  });
  assert.equal(unpaused.base.balance, 4);
  assert.equal(unpaused.readyToDeploy, true);
});

test("Wallet uses raw balances under Token-2022 scaling and reserves SOL down to the last lamport", async (t) => {
  const wallet = fixtureAddress(116);
  let lamports = 20_000_000;
  let decimals = 6;
  let amount = "1000000";
  mockFixtureFetch(t, async (input, init) => {
    assert.equal(input, fixtureRpc);
    const { params } = JSON.parse(init.body);
    const value = params[0][0] === wallet
      ? [{ lamports }, { data: { parsed: { info: { tokenAmount: { amount, uiAmount: 1000 } } } } }, null]
      : [parsedMintFixture(decimals, TOKEN_2022_PROGRAM, [{ extension: "scaledUiAmount" }]), parsedMintFixture(9)];
    return Response.json({ result: { value } });
  });
  const check = (requiredBase, requiredQuote) => checkWalletLpReadiness({
    wallet, baseMint: unitQuoteMint, quoteMint: WSOL_MINT, requiredBase, requiredQuote, env: fixtureEnv,
  });
  const dust = await check(0, 1e-9);
  assert.equal(dust.hasGasSol, true);
  assert.equal(dust.quote.deficit, 1e-9);
  assert.equal(dust.readyToDeploy, false);
  lamports++;
  assert.equal((await check(1, 1e-9)).readyToDeploy, true);
  const scaled = await check(100, 0);
  assert.equal(scaled.base.balance, 1);
  assert.equal(scaled.readyToDeploy, false);
  decimals = 18;
  amount = "1000045776367187456";
  const short = await check(1.0000457763671875, 0);
  assert.equal(short.base.deficit, 44e-18);
  assert.equal(short.readyToDeploy, false);
  amount = "1000045776367187500";
  assert.equal((await check(1.0000457763671875, 0)).readyToDeploy, true);
  amount = "0";
  assert.equal((await check(Number.MIN_VALUE, 0)).base.deficit, 1e-18);
  decimals = undefined;
  await assert.rejects(check(0, 0), /Token mint decimals could not be verified/);
});

test("Wallet readiness uses the finalized Token-2022 fee schedule and gross raw amount", async (t) => {
  const wallet = fixtureAddress(105);
  let rawAmount = "1000000";
  let epoch = 10;
  let absoluteSlot = 1000;
  let numericCap = false;
  let decimals = 6;
  const newerTransferFee = { epoch: "10", transferFeeBasisPoints: 100, maximumFee: "100000" };
  mockFixtureFetch(t, async (input, init) => {
    const { method, params } = JSON.parse(init.body);
    if (method === "getEpochInfo") {
      assert.deepEqual(params, [{ commitment: "finalized" }]);
      return epoch === null ? new Response(null, { status: 500 }) : Response.json({ result: { epoch, absoluteSlot } });
    }
    assert.equal(input, fixtureRpc);
    assert.equal(method, "getMultipleAccounts");
    const olderTransferFee = { ...newerTransferFee, epoch: 0, transferFeeBasisPoints: 0 };
    const extensions = [{ extension: "transferFeeConfig", state: { olderTransferFee, newerTransferFee } }];
    const value = params[0][0] === wallet ? [{ lamports: 50_000_000 },
      { data: { parsed: { info: { tokenAmount: { amount: rawAmount, uiAmount: Number(rawAmount) / 10 ** decimals } } } } }, null] :
      [{ owner: TOKEN_2022_PROGRAM, data: { parsed: { type: "mint", info: { decimals, extensions } } } },
        parsedMintFixture(9)];
    const result = { context: { slot: 1000 }, value };
    if (numericCap) {
      return new Response(JSON.stringify({ result }).replace(/"maximumFee":"(\d+)"/g, '"maximumFee":$1'));
    }
    return Response.json({ result });
  });
  const check = (requiredBase = 1) => checkWalletLpReadiness({
    wallet, baseMint: unitQuoteMint, quoteMint: WSOL_MINT, requiredBase, requiredQuote: 0, env: fixtureEnv,
  });
  const netOnly = await check();
  assert.equal(netOnly.base.transferFeeBps, 100);
  assert.equal(netOnly.base.grossRequired, 1.010102);
  assert.equal(netOnly.readyToDeploy, false);
  rawAmount = "1010101";
  assert.equal((await check()).readyToDeploy, false);
  rawAmount = "1010102";
  assert.equal((await check()).readyToDeploy, true);
  newerTransferFee.maximumFee = "10";
  rawAmount = "1000010";
  assert.equal((await check()).base.grossRequired, 1.00001);
  assert.equal((await check()).readyToDeploy, true);
  rawAmount = "1000000";
  epoch = 9;
  assert.equal((await check()).readyToDeploy, true);
  epoch = 10;
  newerTransferFee.transferFeeBasisPoints = 10_000;
  const capped = await check();
  assert.equal(capped.base.mintNonTransferable, false);
  assert.equal(capped.base.maximumFeeRaw, "10");
  assert.equal(capped.base.grossRequired, 1.00001);
  assert.equal(capped.readyToDeploy, false);
  rawAmount = "1000010";
  assert.equal((await check()).readyToDeploy, true);
  newerTransferFee.maximumFee = "18446744073709551615";
  for (const usesNumericCap of [false, true]) {
    numericCap = usesNumericCap;
    const overflow = await check();
    assert.equal(overflow.base.maximumFeeRaw, newerTransferFee.maximumFee);
    assert.equal(overflow.base.overflowsU64, true);
    assert.equal(overflow.base.transferFeeUnverified, false);
    assert.equal(overflow.base.grossRequired, null);
    assert.equal(overflow.readyToDeploy, false);
  }
  const zeroNet = await check(0);
  assert.equal(zeroNet.base.overflowsU64, false);
  assert.equal(zeroNet.base.grossRequired, 0);
  assert.equal(zeroNet.readyToDeploy, true);
  newerTransferFee.maximumFee = "0";
  assert.equal((await check()).base.grossRequired, 1);
  assert.equal((await check()).readyToDeploy, true);
  decimals = 2;
  rawAmount = "7";
  const exactUnits = await check(0.07);
  assert.equal(exactUnits.base.grossRequired, 0.07);
  assert.equal(exactUnits.readyToDeploy, true);
  assert.equal((await check(0.07000000000000002)).readyToDeploy, false);
  newerTransferFee.epoch = "11";
  newerTransferFee.transferFeeBasisPoints = 100;
  newerTransferFee.maximumFee = "100000";
  decimals = 0;
  rawAmount = "100";
  for (absoluteSlot of [900, undefined, -1, 1000.5]) {
    await assert.rejects(check(100), { status: 503, code: "SOLANA_RPC_UNAVAILABLE" });
  }
  absoluteSlot = 1000;
  epoch = 11;
  const activeFee = await check(100);
  assert.equal(activeFee.base.grossRequired, 102);
  assert.equal(activeFee.readyToDeploy, false);
  epoch = null;
  await assert.rejects(check(100), { status: 503, code: "SOLANA_RPC_UNAVAILABLE" });
});

test("RPC 429 cooldown honors delta seconds and HTTP dates per hostname and fails over", async (t) => {
  let now = 1_800_000_000_000;
  const originalTime = now;
  t.mock.method(Date, "now", () => now);
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    const { hostname } = new URL(url);
    calls.push(hostname);
    if (hostname === "rpc-seconds.test") return new Response(null, { status: 429, headers: { "Retry-After": "3" } });
    if (hostname === "rpc-long.test") return new Response(null, { status: 429, headers: { "Retry-After": "90" } });
    if (hostname === "rpc-date.test") {
      return new Response(null, { status: 429, headers: { "Retry-After": new Date(originalTime + 90_000).toUTCString() } });
    }
    assert.equal(url, SOLANA_MAINNET_RPC);
    return Response.json({ result: 400_000_000 });
  });
  const getSlot = async (host, path) => {
    assert.equal(await solanaRpc("getSlot", [], { SOLANA_MAINNET_RPC: `https://${host}/${path}` }), 400_000_000);
  };
  for (const host of ["rpc-seconds.test", "rpc-date.test", "rpc-long.test"]) {
    await getSlot(host, "first");
    await getSlot(host, "other");
    assert.equal(calls.filter((value) => value === host).length, 1);
  }
  now += 3_000;
  await getSlot("rpc-seconds.test", "next");
  await getSlot("rpc-date.test", "next");
  assert.equal(calls.filter((value) => value === "rpc-seconds.test").length, 2);
  assert.equal(calls.filter((value) => value === "rpc-date.test").length, 1);
  now = originalTime + 60_000;
  for (const host of ["rpc-date.test", "rpc-long.test"]) {
    await getSlot(host, "still-cooling");
    assert.equal(calls.filter((value) => value === host).length, 1);
  }
  now = originalTime + 90_000;
  for (const host of ["rpc-date.test", "rpc-long.test"]) {
    await getSlot(host, "cooldown-ended");
    assert.equal(calls.filter((value) => value === host).length, 2);
  }
});

test("CLI compare exits 1 when Solana RPC account verification is unavailable", async (t) => {
  const { pool } = raydiumAmmFixture(fixtureAddress(32));
  const originalArgv = process.argv;
  t.after(() => { process.argv = originalArgv; });
  process.argv = [process.execPath, "bin/solyield-cli.mjs", "compare", "SOL TEST"];
  t.mock.method(globalThis, "fetch", async (input) => new URL(input).pathname.endsWith("/search/pools")
    ? Response.json({ data: [pool] }) : Response.json({ error: { code: -32603 } }));
  const exit = t.mock.method(process, "exit", () => {});
  const error = t.mock.method(console, "error", () => {});
  const log = t.mock.method(console, "log", () => {});
  await import("../bin/solyield-cli.mjs");
  assert.deepEqual(exit.mock.calls.map(({ arguments: args }) => args), [[1]]);
  assert.match(error.mock.calls[0].arguments[0], /Pool comparison blocked.*Solana Mainnet RPC/);
  assert.equal(log.mock.callCount(), 0);
});

test("CLI forwards the Helius mainnet RPC binding", async () => {
  const cli = await readFile(new URL("../bin/solyield-cli.mjs", import.meta.url), "utf8");
  assert.match(cli, /const env = \{[^}]*HELIUS_MAINNET_RPC: process\.env\.HELIUS_MAINNET_RPC/);
});

test("Single-pool OHLCV queries use the last closed bar and discard open and future bars", async (t) => {
  const address = fixtureAddress(33);
  const { pool } = raydiumAmmFixture(address);
  const midnight = 1_728_000_000;
  const now = midnight + 3_615;
  t.mock.method(Date, "now", () => now * 1000);
  const queries = [];
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = new URL(input);
    if (url.pathname.endsWith("/trades")) return Response.json({ data: [] });
    if (url.pathname.endsWith(address)) return Response.json({ data: pool });
    const day = url.pathname.endsWith("/day");
    const step = day ? 86_400 : 3_600;
    const open = Math.floor(now / step) * step;
    const oldest = open - (day ? 30 : 168) * step;
    queries.push([day, url.searchParams.get("currency"), Number(url.searchParams.get("before_timestamp"))]);
    const rows = [open + step, open, open - 1, open - step, open - step * 2, oldest - step]
      .map((ts) => [ts, 2, 2, 2, 2, 500]);
    return Response.json({ data: { attributes: { ohlcv_list: rows } } });
  });
  for (const [timeframe, open, step] of [["hour", midnight + 3_600, 3_600], ["day", midnight, 86_400]]) {
    const snapshot = await fetchPoolSimulationBundle({ poolAddress: address, timeframe });
    assert.equal(snapshot.windowStartTs, open - (timeframe === "day" ? 30 : 168) * step);
    assert.equal(snapshot.windowEndTs, open - step);
    assert.deepEqual(snapshot.candles.map(([ts]) => ts), [open - step * 2, open - step]);
    assert.deepEqual(queries.splice(0), [[timeframe === "day", "token", open - 1], [timeframe === "day", "usd", open - 1]]);
    const future = await fetchPoolSimulationBundle({ poolAddress: address, timeframe, beforeTimestamp: open + step });
    assert.deepEqual(future.candles.map(([ts]) => ts), [open - step * 2, open - step]);
    assert.deepEqual(queries.splice(0), [[timeframe === "day", "token", open + step], [timeframe === "day", "usd", open + step]]);
  }
});

test("Orca and Meteora resolve shared mint decimals in one batch and preserve absolute price orientation", async (t) => {
  const orca = fixtureAddress(34);
  const meteora = fixtureAddress(35);
  const account = whirlpoolAccount({ vaultA: fixtureAddress(36), vaultB: fixtureAddress(37) });
  const readings = [];
  mockFixtureFetch(t, async (input, init) => {
    assert.equal(input, fixtureRpc);
    const { method, params } = JSON.parse(init.body);
    assert.equal(method, "getMultipleAccounts");
    readings.push(params[0]);
    const value = params[0][0] === orca ? [account, meteoraFixture(4, unitQuoteMint, WSOL_MINT)] :
      [mintFixture(9), mintFixture(6, TOKEN_2022_PROGRAM, 166)];
    return Response.json({ result: { context: { slot: 400_000_000 }, value } });
  });
  const pools = [{ address: orca }, { address: meteora }];
  const { byAddress } = await inspectDexPoolsOnChain(pools, fixtureEnv);
  assert.deepEqual(readings, [[orca, meteora], [WSOL_MINT, unitQuoteMint]]);
  assert.deepEqual(byAddress.get(orca).decimals, [9, 6]);
  assert.deepEqual(byAddress.get(meteora).decimals, [6, 9]);
  assert.deepEqual((await inspectDexPoolsOnChain(pools, fixtureEnv)).byAddress, byAddress);
  assert.equal(readings.length, 2);
  for (const [poolOrderReversed, priceDecimalShift, rawMin, rawMax] of [
    [false, -3, 1.8 * 0.001, 2.2 * 0.001],
    [true, 3, 1_000 / 2.2, 1_000 / 1.8],
  ]) {
    const tickSpacing = 64;
    const { backtestRange, assumptions } = replayHistoricalOhlcv({ ...unitReplay, candles: unitCandles,
      tickSpacing, priceDecimalShift, poolOrderReversed });
    const lower = Math.floor(Math.log(rawMin) / Math.log(1.0001) / tickSpacing);
    const upper = Math.ceil(Math.log(rawMax) / Math.log(1.0001) / tickSpacing);
    for (const result of [backtestRange, assumptions]) {
      assert.equal(result.lowerTick / tickSpacing, lower);
      assert.equal(result.upperTick / tickSpacing, upper);
      assert.equal(result.priceDecimalShift, priceDecimalShift);
      assert.equal(result.poolOrderReversed, poolOrderReversed);
    }
    assert.ok(backtestRange.minPrice <= 1.8 && backtestRange.maxPrice >= 2.2);
  }
});

test("A trustworthy 1-bps DLMM pool cannot be recommended for an incompatible range", async (t) => {
  const address = fixtureAddress(38);
  const { pool } = raydiumAmmFixture(address);
  pool.attributes.name = "ONLY / DLMM";
  const account = meteoraFixture(1);
  mockFixtureFetch(t, async (input, init) => {
    if (new URL(input).pathname.endsWith("/search/pools")) return Response.json({ data: [pool] });
    const { params } = JSON.parse(init.body);
    if (params[0][0] === address) return raydiumAccountResponse(input, init, address, account);
    assert.deepEqual(params[0], [WSOL_MINT, unitQuoteMint]);
    return Response.json({ result: { context: { slot: 400_000_000 }, value: [mintFixture(9), mintFixture(6)] } });
  });
  const compare = (rangePct, fullRange = false) => comparePairPools({ pair: "ONLY DLMM", rangePct, fullRange, env: fixtureEnv });
  const wide = await compare(10);
  assert.equal(wide.pools.length, 1);
  assert.equal(wide.pools[0].sanity.trustworthy, true);
  assert.equal(wide.recommendedPoolAddress, null);
  assert.equal((await compare(3)).recommendedPoolAddress, address);
  assert.equal((await compare(3, true)).recommendedPoolAddress, null);
  const outOfBounds = fixtureAddress(106);
  const { pool: extreme } = raydiumAmmFixture(outOfBounds);
  extreme.attributes.name = "EDGE / DLMM";
  extreme.attributes.base_token_price_quote_token = 1000 * Math.exp(MIN_DLMM_BIN_ID * Math.log1p(1 / 10_000));
  const fetch = globalThis.fetch;
  mockFixtureFetch(t, async (input, init) => {
    if (new URL(input).pathname.endsWith("/search/pools")) return Response.json({ data: [extreme] });
    if (JSON.parse(init.body).params[0][0] === outOfBounds) return raydiumAccountResponse(input, init, outOfBounds, account);
    return fetch(input, init);
  });
  const result = await comparePairPools({ pair: "DLMM EDGE", rangePct: 3, env: fixtureEnv });
  assert.equal(result.pools[0].sanity.trustworthy, true);
  assert.equal(result.recommendedPoolAddress, null);
});

test("Orca Q64.64 conversion distinguishes adjacent prices on either side of tick zero", () => {
  const zero = 1n << 64n;
  assert.equal(sqrtPriceToTickIndex(zero - 1n), -1);
  assert.equal(sqrtPriceToTickIndex(zero), 0);
  assert.equal(sqrtPriceFromTickIndex(-443636), 4295048016n);
  assert.equal(sqrtPriceFromTickIndex(443636), 79226673515401279992447579055n);
  for (const tick of [-443636, -300_123, -8, -1, 0, 8, 300_123, 443636]) {
    const atTick = sqrtPriceFromTickIndex(tick);
    assert.equal(sqrtPriceToTickIndex(atTick), tick);
    if (tick > -443636) assert.equal(sqrtPriceToTickIndex(atTick - 1n), tick - 1);
  }
  const event = { preSqrtPrice: zero - 1n, postSqrtPrice: zero, inputAmount: 100_000n, outputAmount: 50_000n,
    inputTransferFee: 0n, outputTransferFee: 0n, lpFee: 35n, protocolFee: 5n };
  const receipt = calibrateOrcaTradedEvent(event, { feeRateRaw: 400, protocolFeeRateRaw: 1_300, tickSpacing: 8 });
  assert.equal(receipt.singleTickStep, false);
  assert.equal(receipt.crossedTickSpacingBoundary, true);
});

function raydiumClmmFixture(address, configAddress, {
  configLength = 117, configByte, poolByte = 237, poolValue = 0x10, sqrtPriceX64 = 1n << 60n,
} = {}) {
  const { pool } = raydiumAmmFixture(address);
  const state = Buffer.alloc(1544);
  Buffer.from("f7ede3f5d7c3de46", "hex").copy(state);
  for (const [offset, mint] of [[9, configAddress], [73, WSOL_MINT], [105, unitQuoteMint]]) {
    Buffer.from(decodeBase58(mint)).copy(state, offset);
  }
  state[233] = 9;
  state[234] = 6;
  state.writeUInt16LE(8, 235);
  state.writeBigUInt64LE(BigInt.asUintN(64, sqrtPriceX64), 253);
  state.writeBigUInt64LE(sqrtPriceX64 >> 64n, 261);
  state[poolByte] = poolValue;
  const config = Buffer.alloc(configLength);
  Buffer.from("daf42168cbcb2b6f", "hex").copy(config);
  config.writeUInt32LE(100_000, 43);
  config.writeUInt32LE(400, 47);
  config.writeUInt16LE(8, 51);
  config.writeUInt32LE(30_000, 53);
  if (configByte !== undefined) config[configByte] = 1;
  const account = (bytes) => ({ owner: DEX_PROGRAMS.RAYDIUM_CLMM, data: [bytes.toString("base64"), "base64"] });
  return { pool, state: account(state), config: account(config) };
}

test("Raydium CLMM verifies static fees and fails closed for extensions, dynamic state and paused swaps", async (t) => {
  const accounts = new Map();
  const variants = [{}, { configByte: 57 }, { configByte: 93 }, { configLength: 118 },
    { poolByte: 389 }, { poolByte: 1096 }, { poolByte: 389, poolValue: 0x01 }];
  const pools = variants.map((opts, index) => {
    const address = fixtureAddress(40 + index);
    const configAddress = fixtureAddress(50 + index);
    const { state, config } = raydiumClmmFixture(address, configAddress, opts);
    accounts.set(address, state);
    accounts.set(configAddress, config);
    return { address };
  });
  const reads = [];
  mockFixtureFetch(t, async (input, init) => {
    assert.equal(input, fixtureRpc);
    const { method, params } = JSON.parse(init.body);
    assert.equal(method, "getMultipleAccounts");
    reads.push(params[0]);
    return Response.json({ result: { context: { slot: 400_000_000 }, value: params[0].map((key) => accounts.get(key)) } });
  });
  const { byAddress } = await inspectDexPoolsOnChain(pools, fixtureEnv);
  assert.deepEqual(reads[1], [50, 51, 52, 53].map(fixtureAddress));
  const staticPool = byAddress.get(pools[0].address);
  assert.equal(staticPool.rpcVerified, true);
  assert.equal(staticPool.feeMode, "static-ammconfig");
  assert.equal(staticPool.status, 0);
  assert.equal(staticPool.feeRatePct, 0.04);
  assert.equal(staticPool.protocolCutPct, 13);
  assert.deepEqual(staticPool.decimals, [9, 6]);
  assert.deepEqual([staticPool.tokenMintA, staticPool.tokenMintB], [WSOL_MINT, unitQuoteMint]);
  for (const [index, { address }] of pools.entries()) {
    if (index === 0) continue;
    assert.equal(byAddress.get(address).rpcVerified, false);
    assert.equal(byAddress.get(address).feeSource, "unverified-raydium-dynamic-or-paused");
    assert.equal(byAddress.get(address).feeRatePct, null);
    assert.equal(byAddress.get(address).blockedReason, variants[index].poolByte === 389
      ? "Raydium CLMM pool has LP open/withdraw/fee-collection or swap disabled"
      : "Raydium CLMM pool uses non-static fee config or has swaps paused");
  }
});

test("Payoff at zero shock equals closing IL and reports absent breakeven bounds", () => {
  const candles = [
    [unitDay, 2, 2, 2, 2, 0, 10, 5, 10, 5],
    [unitDay + 86_400, 2.5, 5, 2.5, 5, 0, 25, 10, 50, 10],
  ];
  const replay = replayHistoricalOhlcv({ ...unitReplay, candles });
  const zero = replay.payoffCurve.points.find(({ shockPct }) => shockPct === 0);
  assert.ok(replay.metrics.impermanentLossUsd < 0);
  assert.equal(replay.metrics.estimatedFeesUsd, 0);
  assert.equal(zero.ilUsd, replay.metrics.impermanentLossUsd);
  assert.equal(zero.hodlUsd, replay.metrics.endingHodlValueUsd);
  assert.equal(zero.lpNoFeesUsd, replay.metrics.endingLpValueUsd);
  assert.equal(zero.beatsHodl, false);
  assert.equal(replay.payoffCurve.lowerBreakevenShockPct, null);
  assert.equal(replay.payoffCurve.upperBreakevenShockPct, null);
  assert.equal(replay.breakevenFeeVsIl.shockLowerBreakevenPct, null);
  assert.equal(replay.breakevenFeeVsIl.shockUpperBreakevenPct, null);
  assert.match(renderHomeHtml(), /None in \[-50%, \+100%\] shock window/);
});

test("CLMM capital efficiency is concentrated liquidity divided by equal-deposit full-range liquidity", () => {
  const simple = { currentPrice: 1, minPrice: 0.75, maxPrice: 1.25, depositUsd: 10_000 };
  const concentrated = computeClmmDepositSplit(simple);
  const full = computeClmmDepositSplit({ ...simple, fullRange: true });
  assert.equal(concentrated.capitalEfficiency, 8.35);
  assert.equal(concentrated.capitalEfficiency, Number((concentrated.liquidityL / full.liquidityL).toFixed(2)));
  assert.equal(full.capitalEfficiency, 1);
});

test("CoinGecko Demo Retry-After blocks public attempts on the same host", async (t) => {
  let now = 1_800_000_000_000;
  t.mock.method(Date, "now", () => now);
  const calls = [];
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const authenticated = Object.hasOwn(init.headers, "x-cg-demo-api-key");
    calls.push([new URL(input).hostname, authenticated]);
    return authenticated ? new Response(null, { status: 429, headers: { "Retry-After": "90" } }) :
      Response.json({ solana: { usd: 100 } });
  });
  await assert.rejects(fetchSolanaBenchmarks({ COINGECKO_DEMO_API_KEY: "offline-fixture" }), { code: "COINGECKO_RATE_LIMITED" });
  now += 89_999;
  await assert.rejects(fetchSolanaBenchmarks(), { code: "COINGECKO_RATE_LIMITED" });
  assert.deepEqual(calls, [["api.coingecko.com", true]]);
  now++;
  assert.equal((await fetchSolanaBenchmarks()).source, "coingecko-public-v3");
  assert.deepEqual(calls, [["api.coingecko.com", true], ["api.coingecko.com", false]]);
});

test("HTTP asctime is UTC and both CoinGecko and RPC put 429 and 503 hosts on cooldown", async (t) => {
  const tz = process.env.TZ;
  process.env.TZ = "Asia/Ho_Chi_Minh";
  t.after(() => { if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz; });
  const start = Date.UTC(2026, 11, 14);
  let now = start;
  t.mock.method(Date, "now", () => now);
  for (const date of ["Mon, 14 Dec 2026 00:00:03 GMT", "Monday, 14-Dec-26 00:00:03 GMT", "Mon Dec 14 00:00:03 2026"]) {
    assert.equal(parseRetryAfterMs(date, start), 3000);
  }
  assert.equal(parseRetryAfterMs("Sun Nov  6 08:49:37 1994", Date.UTC(1994, 10, 6, 8, 49, 35)), 2000);
  const outcome = new Map();
  const calls = new Map();
  const retryAfter = "Mon Dec 14 00:01:00 2026";
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const { hostname } = new URL(input);
    if (!outcome.has(hostname) && init.method === "POST" && JSON.parse(init.body).method === "getGenesisHash") {
      return Response.json({ result: SOLANA_MAINNET_GENESIS_HASH });
    }
    calls.set(hostname, (calls.get(hostname) ?? 0) + 1);
    if (outcome.has(hostname)) return new Response(null, { status: outcome.get(hostname), headers: { "Retry-After": retryAfter } });
    return Response.json(hostname === "api.coingecko.com" ? { solana: { usd: 100 } } : { result: 123 });
  });
  for (const status of [429, 503]) {
    now = start;
    const rpcHost = `rpc-asctime-${status}.test`;
    const cgHost = "api.coingecko.com";
    const { fetchSolanaBenchmarks: benchmarks } = await import(`../src/coingecko.mjs?asctime=${status}`);
    const rpc = () => solanaRpc("getSlot", [], { SOLANA_MAINNET_RPC: `https://${rpcHost}` });
    calls.clear();
    outcome.set(rpcHost, status);
    outcome.set(cgHost, status);
    assert.equal(await rpc(), 123);
    await assert.rejects(benchmarks({ COINGECKO_DEMO_API_KEY: "offline-fixture" }), { status });
    outcome.clear();
    now += 59_999;
    assert.equal(await rpc(), 123);
    await assert.rejects(benchmarks(), { status });
    assert.equal(calls.get(rpcHost), 1);
    assert.equal(calls.get(cgHost), 1);
    now++;
    assert.equal(await rpc(), 123);
    assert.equal((await benchmarks()).source, "coingecko-public-v3");
    assert.equal(calls.get(rpcHost), 2);
    assert.equal(calls.get(cgHost), 2);
  }
});

test("Headerless 429 and 503 cool down CoinGecko and Solana RPC hosts for 2 seconds", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const start = Date.UTC(2026, 11, 14);
  let now = start;
  t.mock.method(Date, "now", () => now);
  const statusByHost = new Map();
  const calls = new Map();
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const { hostname } = new URL(input);
    const status = statusByHost.get(hostname);
    if (!status && init.method === "POST" && JSON.parse(init.body).method === "getGenesisHash") {
      return Response.json({ result: SOLANA_MAINNET_GENESIS_HASH });
    }
    calls.set(hostname, (calls.get(hostname) ?? 0) + 1);
    if (status) return new Response(null, { status });
    return Response.json(hostname === "api.coingecko.com" ? { solana: { usd: 100 } } : { result: hostname });
  });
  for (const status of [429, 503]) {
    now = start;
    calls.clear();
    const rpcHost = `rpc-default-${status}.test`;
    const cgHost = "api.coingecko.com";
    statusByHost.set(rpcHost, status);
    statusByHost.set(cgHost, status);
    const { fetchSolanaBenchmarks: benchmarks } = await import(`../src/coingecko.mjs?defaultCooldown=${status}`);
    const rpc = () => solanaRpc("getSlot", [], { SOLANA_MAINNET_RPC: `https://${rpcHost}` });
    assert.equal(await rpc(), new URL(SOLANA_MAINNET_RPC).hostname);
    const retrying = benchmarks({ COINGECKO_DEMO_API_KEY: "offline-fixture" });
    await new Promise(setImmediate);
    now += 1999;
    t.mock.timers.tick(1999);
    assert.equal(await rpc(), new URL(SOLANA_MAINNET_RPC).hostname);
    await assert.rejects(benchmarks(), { status });
    assert.equal(calls.get(rpcHost), 1);
    assert.equal(calls.get(cgHost), 1);
    statusByHost.clear();
    now++;
    t.mock.timers.tick(1);
    assert.equal(await rpc(), rpcHost);
    assert.equal((await retrying).source, "coingecko-demo-v3");
    assert.equal(calls.get(rpcHost), 2);
    assert.equal(calls.get(cgHost), 2);
  }
});

test("Unresolved Orca and Meteora mint decimals fail closed and exclude both pools from recommendations", async (t) => {
  const orca = fixtureAddress(97);
  const meteora = fixtureAddress(98);
  const accounts = new Map([
    [orca, whirlpoolAccount({ vaultA: fixtureAddress(99), vaultB: fixtureAddress(100) })],
    [meteora, meteoraFixture(4)],
  ]);
  const pools = [orca, meteora].map((address) => {
    const { pool } = raydiumAmmFixture(address);
    pool.attributes.name = "GRID / DECIMALS";
    return pool;
  });
  let mintResponse = [mintFixture(9), null];
  mockFixtureFetch(t, async (input, init) => {
    if (new URL(input).pathname.endsWith("/search/pools")) return Response.json({ data: pools });
    const { method, params } = JSON.parse(init.body);
    assert.equal(method, "getMultipleAccounts");
    const mintLookup = params[0][0] === WSOL_MINT;
    if (mintLookup && mintResponse === null) return Response.json({ error: { code: -32603 } });
    return Response.json({ result: { context: { slot: 400_000_000 },
      value: mintLookup ? mintResponse : params[0].map((address) => accounts.get(address)) } });
  });
  for (const [mints, source] of [
    [mintResponse, "unverified-mint-decimals"],
    [[mintFixture(9), mintFixture(19)], "unverified-mint-decimals"],
    [null, "rpc-unavailable"],
  ]) {
    mintResponse = mints;
    const options = { pair: "GRID DECIMALS", env: fixtureEnv };
    const ranking = await comparePairPools(options);
    assert.deepEqual(ranking.pools, []);
    assert.deepEqual(ranking.excludedPools.map((pool) => [pool.address, pool.onchain.rpcVerified, pool.feeSource]),
      [[orca, false, source], [meteora, false, source]]);
    await assert.rejects(compareTwoPoolsHeadToHead(options), { code: "INSUFFICIENT_TRUSTWORTHY_POOLS", status: 422 });
  }
});

test("Raydium AmmConfig RPC outages are distinct from missing config and block CLI comparison", async (t) => {
  const address = fixtureAddress(60);
  const configAddress = fixtureAddress(61);
  const { pool, state } = raydiumClmmFixture(address, configAddress);
  const healthyAddress = fixtureAddress(101);
  const healthy = raydiumAmmFixture(healthyAddress);
  pool.attributes.name = healthy.pool.attributes.name = "RAYDIUM / MIXED";
  let temporarilyUnavailable = true;
  mockFixtureFetch(t, async (input, init) => {
    const url = new URL(input);
    if (url.pathname.endsWith("/search/pools")) {
      return Response.json({ data: url.searchParams.get("query") === "RAYDIUM MIXED" ? [pool, healthy.pool] : [pool] });
    }
    const { method, params } = JSON.parse(init.body);
    assert.equal(method, "getMultipleAccounts");
    if (params[0][0] === configAddress && temporarilyUnavailable) {
      return Response.json({ error: { code: -32603 } });
    }
    return Response.json({ result: { context: { slot: 400_000_000 },
      value: params[0].map((key) => key === address ? state : key === healthyAddress ? healthy.account : null) } });
  });
  const opts = { pair: "MIXED RAYDIUM", env: fixtureEnv };
  const ranking = await comparePairPools(opts);
  assert.equal(ranking.solanaSlot, 400_000_000);
  assert.equal(ranking.pools.length, 0);
  assert.equal(ranking.excludedPools[0].feeSource, "rpc-unavailable");
  assert.equal(ranking.excludedPools[0].excludedReason, "Raydium AmmConfig RPC lookup failed");
  const mixed = await comparePairPools({ ...opts, pair: "RAYDIUM MIXED" });
  assert.deepEqual(mixed.pools.map((pool) => pool.address), [healthyAddress]);
  assert.equal(mixed.excludedPools[0].feeSource, "rpc-unavailable");
  const originalArgv = process.argv;
  t.after(() => { process.argv = originalArgv; });
  process.argv = [process.execPath, "bin/solyield-cli.mjs", "compare", "RAYDIUM MIXED"];
  const exit = t.mock.method(process, "exit", () => {});
  const error = t.mock.method(console, "error", () => {});
  const log = t.mock.method(console, "log", () => {});
  await import("../bin/solyield-cli.mjs?ammconfig-outage");
  assert.deepEqual(exit.mock.calls.map(({ arguments: args }) => args), [[1]]);
  assert.match(error.mock.calls[0].arguments[0], /Pool comparison blocked.*Solana Mainnet RPC/);
  assert.equal(error.mock.calls[1].arguments[0], `${address}: Raydium AmmConfig RPC lookup failed`);
  assert.equal(log.mock.callCount(), 0);
  temporarilyUnavailable = false;
  assert.equal((await comparePairPools(opts)).excludedPools[0].feeSource, "unverified-ammconfig-unavailable");
});

test("Worker verify-tx rejects an invalid or empty explicit account before fetching upstream", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("Unexpected upstream request"); });
  for (const account of ["not-a-pubkey", "", "   "]) {
    const url = new URL("https://solyield-lab.test/api/actions/verify-tx");
    url.searchParams.set("account", account);
    const response = await worker.fetch(new Request(url));
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: "Invalid Solana 'account' public key." });
    assert.equal(response.headers.get("X-Action-Version"), "2.1.3");
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test("Replay warning UI displays pool guard flags alongside replay warnings and elevates risk", () => {
  const html = renderHomeHtml();
  const script = html.match(/function renderReplayWarnings\(sim\) \{[\s\S]+?(?=\s+function renderSimulation\()/)[0];
  const elements = { "risk-pill": {}, "warn-list": {} };
  const sim = { pool: { sanity: { trustworthy: false, flags: ["ZERO_SELL_HONEYPOT: zero sells"] } },
    replay: { metrics: { riskGrade: "LOW", warnings: [] } } };
  const run = () => runInNewContext(script + "\nrenderReplayWarnings(sim)", {
    $: (id) => elements[id], esc: (text) => text, sim,
  });
  assert.match(html, /function renderSimulation\(sim\)[\s\S]+?renderReplayWarnings\(sim\);/);
  run();
  assert.equal(elements["risk-pill"].className, "pill rose");
  assert.match(elements["risk-pill"].textContent, /HIGH.*Pool guard/);
  assert.equal(elements["warn-list"].innerHTML, "<li>POOL GUARD: ZERO_SELL_HONEYPOT: zero sells</li>");
  sim.replay.metrics.warnings.push("Thin TVL");
  run();
  assert.match(elements["warn-list"].innerHTML, /POOL GUARD:.*<\/li><li>Thin TVL<\/li>/);
});

test("Rendering a changed deposit clears wallet readiness and invalidates a pending wallet response", async () => {
  const html = renderHomeHtml();
  const script = html.match(/<script>\s*([\s\S]+?)(?=\s+\/\/ Boot live)/)[1];
  const elements = new Map();
  const element = (id) => {
    if (!elements.has(id)) elements.set(id, {
      style: {}, value: "", listeners: {}, innerHTML: "",
      set textContent(value) { this.innerHTML = value; },
      addEventListener(event, listener) { this.listeners[event] = listener; },
    });
    return elements.get(id);
  };
  const pending = Promise.withResolvers();
  const address = fixtureAddress(9);
  const ui = runInNewContext(script + `
      state.selectedPool = { address };
      return { renderSimulation };
    })();`, { document: { getElementById: element }, address, fetch: async () => Response.json(await pending.promise) });
  const walletResult = element("wallet-result");
  element("inp-wallet").value = fixtureAddress(10);
  element("inp-range").value = "10";
  element("inp-deposit").value = "10000";
  const firstCheck = element("btn-check-wallet").listeners.click();
  const balance = { symbol: "TEST", balance: 2, required: 1, ready: true };
  const response = { readiness: { readyToDeploy: true, base: balance, quote: balance } };
  pending.resolve(response);
  await firstCheck;
  assert.match(walletResult.innerHTML, /READY TO DEPLOY LP/);

  const replayInputs = { ...unitReplay, depositUsd: 20000 };
  const replay = replayHistoricalOhlcv({ ...replayInputs, candles: unitCandles });
  ui.renderSimulation({ replay, replayInputs, pool: { name: "TEST", onchain: {} },
    tradeFlow: { tradeCount: 0 }, frozenOhlcv: {}, breakevenFeeVsIl: replay.breakevenFeeVsIl });
  assert.match(element("sim-subtitle").innerHTML, /20,000/);
  assert.match(walletResult.innerHTML, /^LP plan changed/);

  const staleCheck = element("btn-check-wallet").listeners.click();
  element("inp-deposit").value = "30000";
  element("inp-deposit").listeners.input();
  await staleCheck;
  assert.match(walletResult.innerHTML, /^LP plan changed/);
});

test("Audit export rejects feePct with 422 before contacting upstream", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", () => assert.fail("Unexpected upstream request"));
  for (const mode of ["simulate", "head-to-head"]) {
    const response = await worker.fetch(new Request("https://solyield.test/api/audit-export?feePct=0.1&mode=" + mode));
    assert.equal(response.status, 422);
    assert.equal((await response.json()).code, "AUDIT_FEE_OVERRIDE_UNSUPPORTED");
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test("Audit export and head-to-head reject partial, empty and conflicting pool selectors", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", () => assert.fail("Unexpected upstream request"));
  const poolA = fixtureAddress(107);
  const poolB = fixtureAddress(108);
  for (const [path, message] of [
    [`audit-export?poolA=${poolA}`, "Provide both poolA and poolB, or omit both."],
    [`audit-export?mode=simulate&poolB=${poolB}`, "Provide both poolA and poolB, or omit both."],
    [`audit-export?poolA=%20&poolB=${poolB}`, "Provide both poolA and poolB, or omit both."],
    [`audit-export?mode=simulate&poolA=${poolA}&poolB=${poolB}`, "mode=simulate cannot be combined with poolA/poolB."],
    [`audit-export?mode=head-to-head&pool=${poolA}`, "head-to-head mode does not accept pool; use pair or poolA+poolB."],
    [`head-to-head?pool=${poolA}`, "head-to-head mode does not accept pool; use pair or poolA+poolB."],
  ]) {
    const response = await worker.fetch(new Request("https://solyield.test/api/" + path));
    assert.equal(response.status, 400, path);
    assert.equal((await response.json()).error, message);
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test("Audit verifiers reject future snapshots, open candles and forged window cutoffs before RPC", async (t) => {
  const now = unitDay + 2 * 86_400;
  t.mock.method(Date, "now", () => now * 1000);
  const fetch = t.mock.method(globalThis, "fetch", () => assert.fail("Unexpected RPC request"));
  const iso = (ts) => new Date(ts * 1000).toISOString();
  const valid = await buildUnitAmmAudit(unitDualCurrencyCandles, iso(now));
  assert.equal((await verifyAuditBundleOffline(valid)).offlineIntegrityVerified, true);
  const open = structuredClone(valid);
  const openSnapshot = open.pools[0].frozenOhlcv;
  openSnapshot.candles[1][0] += 1;
  open.pools[0].frozenOhlcv = await freezeOhlcvSnapshot(openSnapshot);
  const futureWindow = structuredClone(valid);
  const futureBounds = { windowStartTs: now - 29 * 86_400, windowEndTs: now };
  Object.assign(futureWindow.settings, futureBounds, { beforeTimestamp: now + 86_399 });
  Object.assign(futureWindow.pools[0].replayInputs, futureBounds);
  const futureCutoff = structuredClone(valid);
  futureCutoff.settings.beforeTimestamp = now + 1;
  const futureFetch = await buildUnitAmmAudit(unitDualCurrencyCandles, iso(now + 5));
  for (const [audit, expected] of [
    [{ ...valid, generatedAt: iso(now + 61) }, /generatedAt/],
    [{ ...valid, generatedAt: iso(now + 5) }, /generatedAt/],
    [{ ...valid, generatedAt: "invalid" }, /generatedAt/],
    [{ ...valid, generatedAt: iso(now - 1) }, /frozenOhlcv.fetchedAt/],
    [{ ...futureFetch, generatedAt: iso(now) }, /frozenOhlcv.fetchedAt/],
    [await buildUnitAmmAudit(unitDualCurrencyCandles, iso(now - 1)), /candle timestamps must be closed/],
    [rehashAudit(open), /window candle timestamps/],
    [rehashAudit(futureWindow), /closed window/],
    [rehashAudit(futureCutoff), /closed window/],
  ]) {
    await assert.rejects(verifyAuditBundleOffline(audit), expected);
    await assert.rejects(verifyAuditBundleOnChain(audit, fixtureEnv), expected);
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test("Audit verifiers reject missing settings and replay bounds before RPC", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", () => assert.fail("Unexpected RPC request"));
  const valid = await buildUnitAmmAudit(unitDualCurrencyCandles);
  assert.deepEqual(valid.settings, { depositUsd: unitReplay.depositUsd, rangePct: 10, fullRange: true,
    timeframe: "day", ...unitDailyWindow, beforeTimestamp: unitDailyWindow.windowEndTs });
  assert.equal((await verifyAuditBundleOffline(valid)).offlineIntegrityVerified, true);

  const missingSettings = { ...valid };
  delete missingSettings.settings;
  const invalid = [[{ ...valid, settings: null }, /audit settings/], [missingSettings, /audit settings/]];
  for (const key of ["windowStartTs", "windowEndTs"]) {
    const missingBound = structuredClone(valid);
    delete missingBound.pools[0].replayInputs[key];
    invalid.push([missingBound, new RegExp(`replay settings\\.${key}`)]);
  }
  for (const [audit, expected] of invalid) {
    rehashAudit(audit);
    await assert.rejects(verifyAuditBundleOffline(audit), expected);
    await assert.rejects(verifyAuditBundleOnChain(audit, fixtureEnv), expected);
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test("Meteora enforces per-pool bin limits in discovery, replay and both audit verifiers", async (t) => {
  const now = (unitDay + 2 * 86_400) * 1000;
  t.mock.timers.enable({ apis: ["Date"], now });
  const address = fixtureAddress(110);
  const { pool } = raydiumAmmFixture(address);
  Object.assign(pool.attributes, { name: "BOUNDED / DLMM", base_token_price_usd: 1, quote_token_price_usd: 1 });
  let liveActiveId = 10;
  const candles = unitCandles.map(([ts, , , , , volume]) => [ts, 1, 1, 1, 1, volume]);
  mockFixtureFetch(t, async (input, init) => {
    const url = new URL(input);
    if (url.origin === fixtureRpc) {
      const { params } = JSON.parse(init.body);
      if (params[0][0] === address) {
        const account = meteoraFixture(4, WSOL_MINT, unitQuoteMint, { minBinId: -100, maxBinId: 100, activeId: liveActiveId });
        return raydiumAccountResponse(input, init, address, account);
      }
      assert.deepEqual(params[0], [WSOL_MINT, unitQuoteMint]);
      return Response.json({ result: { context: { slot: 400_000_000 }, value: [mintFixture(6), mintFixture(6)] } });
    }
    if (url.pathname.endsWith("/search/pools")) return Response.json({ data: [pool] });
    if (url.pathname.endsWith("/trades")) return Response.json({ data: [] });
    if (/\/ohlcv\/(day|hour)$/.test(url.pathname)) return Response.json({ data: { attributes: { ohlcv_list: candles } } });
    assert.ok(url.pathname.endsWith(address));
    return Response.json({ data: pool });
  });
  const options = { poolAddress: address, timeframe: "day", env: fixtureEnv };
  assert.ok(countDlmmBins(5, 4, { currentPrice: 1 }) < MAX_METEORA_DLMM_BINS);
  await assert.rejects(simulatePoolPosition({ ...options, rangePct: 5 }), { code: "GRID_BOUNDS_EXCEEDED", status: 422 });
  assert.equal((await comparePairPools({ pair: "BOUNDED DLMM", rangePct: 5, env: fixtureEnv })).recommendedPoolAddress, null);
  assert.equal((await comparePairPools({ pair: "BOUNDED DLMM", rangePct: 2, env: fixtureEnv })).recommendedPoolAddress, address);
  const sim = await simulatePoolPosition({ ...options, rangePct: 2 });
  const { activeId, spotPriceRaw, minBinId, maxBinId } = sim.pool.onchain;
  assert.deepEqual([activeId, spotPriceRaw, minBinId, maxBinId], [10, 1.0004 ** 10, -100, 100]);
  assert.equal(sim.replay.splitAtCurrent.currentPrice, spotPriceRaw);
  assert.deepEqual([sim.replayInputs.poolMinBinId, sim.replayInputs.poolMaxBinId], [minBinId, maxBinId]);
  const audit = await buildReproducibleAuditBundle(sim);
  assert.equal((await verifyAuditBundleOnChain(audit, fixtureEnv)).onChainVerified, true);
  const forged = structuredClone(audit);
  forged.pools[0].replayInputs.poolMaxBinId++;
  await assert.rejects(verifyAuditBundleOffline(rehashAudit(forged)), /poolMaxBinId/);
  forged.pools[0].onchain.maxBinId++;
  assert.equal((await verifyAuditBundleOffline(rehashAudit(forged))).offlineIntegrityVerified, true);
  await assert.rejects(verifyAuditBundleOnChain(forged, fixtureEnv), /poolMaxBinId/);

  assert.equal(sim.pool.onchain.status, 0);
  for (const [key, value, error] of [
    ["status", 1, /on-chain status/], ["activeId", activeId + 1, /on-chain spotPriceRaw/],
    ["spotPriceRaw", spotPriceRaw * 1.01, /on-chain spotPriceRaw/],
  ]) {
    const tampered = structuredClone(audit);
    tampered.pools[0].onchain[key] = value;
    await assert.rejects(verifyAuditBundleOffline(rehashAudit(tampered)), error);
    await assert.rejects(verifyAuditBundleOnChain(tampered, fixtureEnv), error);
  }

  liveActiveId = 100;
  const moved = await simulatePoolPosition({ ...options, rangePct: 2 });
  assert.equal(moved.replay.splitAtCurrent, null);
  assert.equal(moved.requiredTokensAtCurrent, null);
  assert.equal(moved.currentSizingBlocked.code, "GRID_BOUNDS_EXCEEDED");
  for (const field of ["metrics", "breakevenFeeVsIl", "payoffCurve", "timeline"]) {
    assert.deepEqual(moved.replay[field], sim.replay[field]);
  }
  assert.equal((await verifyAuditBundleOnChain(audit, fixtureEnv)).onChainVerified, true);
  const exported = await worker.fetch(
    new Request(`https://solyield.test/api/audit-export?pool=${address}&rangePct=2&timeframe=day`), fixtureEnv);
  assert.equal(exported.status, 200);
  assert.equal((await verifyAuditBundleOffline(await exported.json())).offlineIntegrityVerified, true);
  const wallet = fixtureAddress(117);
  const blocked = await worker.fetch(
    new Request(`https://solyield.test/api/wallet-check?pool=${address}&rangePct=2&wallet=${wallet}`), fixtureEnv);
  assert.equal(blocked.status, 422);
  assert.equal((await blocked.json()).code, "GRID_BOUNDS_EXCEEDED");
});

test("Two observed hourly candles across 168 hours leave 166 unknown gap periods", () => {
  const candles = [[unitDay, 2, 2, 2, 2, 500], [unitDay + 167 * 3600, 2, 2, 2, 2, 500]];
  const { metrics } = replayHistoricalOhlcv({ ...unitReplay, timeframe: "hour", poolTvlUsd: 500_000, candles });
  assert.equal(metrics.timeInRangePct, 1.2);
  assert.equal(metrics.observedTimeInRangePct, 100);
  assert.equal(metrics.unknownGapCandles, 166);
  assert.equal(metrics.unknownGapPct, 98.8);
  assert.ok(metrics.warnings.some((warning) => warning.startsWith("SPARSE_CANDLE_COVERAGE: Only 2/168")));
  assert.doesNotMatch(metrics.warnings.join(" "), /out of range/);
  assert.equal(metrics.riskScore, 85);
  assert.notEqual(metrics.riskGrade, "LOW");
});

test("Replay counts missing end bars across the full declared window", () => {
  const candles = Array.from({ length: 84 }, (_, index) => [unitDay + index * 3600, 2, 2, 2, 2, 500]);
  const inputs = { ...unitReplay, candles, poolTvlUsd: 1_000_000, timeframe: "hour",
    windowStartTs: unitDay, windowEndTs: unitDay + 167 * 3600 };
  const { metrics } = replayHistoricalOhlcv(inputs);
  assert.equal(metrics.expectedCandles, 168);
  assert.equal(metrics.missingCandleCount, 84);
  assert.equal(metrics.unknownGapCandles, 84);
  assert.equal(metrics.candleCoveragePct, 50);
  assert.ok(metrics.timeInRangePct <= 50);
  assert.ok(metrics.warnings.some((warning) => warning.startsWith("SPARSE_CANDLE_COVERAGE:")));
  assert.notEqual(metrics.riskGrade, "LOW");
  assert.throws(() => replayHistoricalOhlcv({ ...inputs, windowStartTs: unitDay + 3600 }), /declared replay window/);
});

test("Single-pool seven-day replay and audits use the full window with only two trailing candles", async (t) => {
  const windowEndTs = unitDay + 167 * 3600;
  t.mock.timers.enable({ apis: ["Date"], now: (windowEndTs + 3615) * 1000 });
  const address = fixtureAddress(127);
  const { account, pool } = raydiumAmmFixture(address);
  const candles = [windowEndTs - 3600, windowEndTs].map((ts) => [ts, 2, 2, 2, 2, 43_250]);
  mockFixtureFetch(t, async (input, init) => {
    const url = new URL(input);
    if (url.origin === fixtureRpc) return raydiumAccountResponse(input, init, address, account);
    if (url.pathname.endsWith("/trades")) return Response.json({ data: [] });
    if (url.pathname.endsWith("/ohlcv/hour")) return Response.json({ data: { attributes: { ohlcv_list: candles } } });
    assert.ok(url.pathname.endsWith(address));
    return Response.json({ data: pool });
  });
  const sim = await simulatePoolPosition({ poolAddress: address, env: fixtureEnv });
  const { metrics, spanDays } = sim.replay;
  assert.equal(spanDays, 7);
  assert.equal(metrics.expectedCandles, 168);
  assert.equal(metrics.candleCoveragePct, 1.2);
  assert.equal(metrics.annualizedFeeAprPct, 9.02);
  assert.notEqual(metrics.riskGrade, "LOW");
  assert.ok(metrics.warnings.some((warning) => warning.startsWith("SPARSE_CANDLE_COVERAGE:")));
  assert.deepEqual([sim.replayInputs.windowStartTs, sim.replayInputs.windowEndTs], [unitDay, windowEndTs]);

  const audit = await buildReproducibleAuditBundle(sim);
  assert.equal((await verifyAuditBundleOffline(audit)).offlineIntegrityVerified, true);
  assert.equal((await verifyAuditBundleOnChain(audit, fixtureEnv)).onChainVerified, true);
  audit.settings.windowStartTs = audit.pools[0].replayInputs.windowStartTs = candles[0][0];
  const shortened = rehashAudit(audit);
  await assert.rejects(verifyAuditBundleOffline(shortened), /full replay window/);
  await assert.rejects(verifyAuditBundleOnChain(shortened, fixtureEnv), /full replay window/);
});

test("Pair and mint selector conflicts return 400 without upstream requests", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", () => assert.fail("Unexpected upstream request"));
  const poolSelectors = `poolA=${fixtureAddress(111)}&poolB=${fixtureAddress(112)}`;
  const mint = `mint=${WSOL_MINT}`;
  const pair = "pair=SOL%20USDC";
  const assertBadRequest = async (path, query, message) => {
    const response = await worker.fetch(new Request(`https://solyield.test/api/${path}?${query}`));
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error, message);
  };
  for (const path of ["head-to-head", "audit-export"]) {
    for (const selector of [pair, mint]) {
      await assertBadRequest(path, `${poolSelectors}&${selector}`, "Do not combine poolA/poolB with pair or mint.");
    }
    await assertBadRequest(path, `${pair}&${mint}`, "Provide either pair or mint, not both.");
  }
  for (const selector of [pair, mint]) {
    await assertBadRequest("audit-export", `mode=simulate&${selector}`, "mode=simulate does not accept pair or mint; use pool.");
    await assertBadRequest("audit-export", selector, "mode=simulate does not accept pair or mint; use pool.");
  }
  for (const path of ["compare", "head-to-head", "audit-export"]) {
    for (const invalidMint of ["bad", "%20", "1".repeat(33)]) {
      await assertBadRequest(path, `mint=${invalidMint}`, "Please enter a valid Base58 Solana mint address.");
    }
  }
  for (const mode of ["", "simulate"]) {
    await assertBadRequest("head-to-head", `mode=${mode}&pair=SOL`, "/api/head-to-head does not accept mode.");
  }
  await assert.rejects(searchSolanaPools({ mint: "bad" }), { status: 400, code: "INVALID_MINT" });
  assert.equal(fetch.mock.callCount(), 0);
});

test("Raydium live spot refresh drives token requirements and wallet-check without changing the historical replay", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: (unitDay + 2 * 86_400) * 1000 });
  const address = fixtureAddress(113);
  const configAddress = fixtureAddress(114);
  const wallet = fixtureAddress(115);
  let sqrtPriceX64 = 1n << 62n;
  const candles = unitCandles.map(([ts, ...values], i) => [unitDay + i * 3600, ...values]);
  mockFixtureFetch(t, async (input, init) => {
    const url = new URL(input);
    const { pool, state, config } = raydiumClmmFixture(address, configAddress, { sqrtPriceX64 });
    pool.attributes.quote_token_price_usd = 1;
    if (url.origin === fixtureRpc) {
      const { method, params } = JSON.parse(init.body);
      assert.equal(method, "getMultipleAccounts");
      const value = params[0][0] === address ? [state] : params[0][0] === configAddress ? [config] :
        params[0][0] === wallet ? [{ lamports: 20_000_000 }, null, null] : [parsedMintFixture(9), parsedMintFixture(6)];
      return Response.json({ result: { context: { slot: 400_000_000 }, value } });
    }
    if (url.pathname.endsWith("/trades")) return Response.json({ data: [] });
    if (url.pathname.endsWith("/ohlcv/hour")) {
      const rows = url.searchParams.get("token") === "quote" && url.searchParams.get("currency") === "token"
        ? candles.map(([ts, , , , , volume]) => [ts, 0.5, 0.5, 0.5, 0.5, volume]) : candles;
      return Response.json({ data: { attributes: { ohlcv_list: rows } } });
    }
    assert.ok(url.pathname.endsWith(address));
    return Response.json({ data: pool });
  });
  const options = { poolAddress: address, env: fixtureEnv, includeCalibration: false };
  const sim = await simulatePoolPosition(options);
  const offline = replayHistoricalOhlcv({ ...sim.replayInputs, candles: sim.frozenOhlcv.candles });
  assert.equal(sim.pool.onchain.sqrtPriceX64, sqrtPriceX64.toString());
  assert.equal(sim.pool.onchain.spotPriceRaw, 0.0625);
  assert.equal(sim.replay.currentSpotSource, "live-pool-state");
  assert.equal(offline.currentSpotSource, "last-closed-candle");
  assert.equal(sim.replay.splitAtCurrent.currentPrice, 62.5);
  assert.equal(offline.splitAtCurrent.currentPrice, 2);
  assert.equal(sim.replay.splitAtCurrent.basePriceUsd, 62.5);
  assert.equal(sim.requiredTokensAtCurrent.baseUsd + sim.requiredTokensAtCurrent.quoteUsd, 10_000);
  assert.deepEqual(sim.replay.metrics, offline.metrics);
  assert.equal(Object.hasOwn(sim.replayInputs, "currentSpot"), false);
  assert.equal((await verifyAuditBundleOffline(await buildReproducibleAuditBundle(sim))).offlineIntegrityVerified, true);
  for (const [key, value] of [["status", 0x10], ["sqrtPriceX64", "0"], ["spotPriceRaw", 4]]) {
    const audit = await buildReproducibleAuditBundle(sim);
    audit.pools[0].onchain = { ...audit.pools[0].onchain, [key]: value };
    await assert.rejects(verifyAuditBundleOffline(rehashAudit(audit)), new RegExp(key));
  }
  const reversed = await simulatePoolPosition({ ...options, ohlcvToken: unitQuoteMint });
  assert.equal(reversed.replay.splitAtCurrent.currentPrice, 1 / 62.5);
  assert.equal(reversed.requiredTokensAtCurrent.baseMint, unitQuoteMint);
  sqrtPriceX64 = 1n << 63n;
  const moved = await simulatePoolPosition(options);
  assert.equal(moved.replay.splitAtCurrent.currentPrice, 250);
  assert.notEqual(moved.requiredTokensAtCurrent.baseAmount, sim.requiredTokensAtCurrent.baseAmount);
  assert.deepEqual(moved.replay.metrics, sim.replay.metrics);
  const response = await worker.fetch(new Request(`https://solyield.test/api/wallet-check?pool=${address}&wallet=${wallet}`), fixtureEnv);
  assert.equal(response.status, 200);
  const { readiness } = await response.json();
  assert.equal(readiness.base.required, Number(moved.requiredTokensAtCurrent.baseAmount.toFixed(6)));
  assert.equal(readiness.quote.required, Number(moved.requiredTokensAtCurrent.quoteAmount.toFixed(6)));
});

test("AMM v4 sizes from finalized reserves in both orientations and requires a live USD anchor", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: (unitDay + 2 * 86_400) * 1000 });
  const address = fixtureAddress(118);
  const unpricedAddress = fixtureAddress(119);
  const wallet = fixtureAddress(120);
  const priced = raydiumAmmFixture(address);
  const unpriced = raydiumAmmFixture(unpricedAddress);
  const pricedResponse = withAmmV4Vaults(priced, 80_000_000n);
  const unpricedResponse = withAmmV4Vaults(unpriced, 80_000_000n);
  Object.assign(priced.pool.attributes, { base_token_price_usd: 100, quote_token_price_usd: 1,
    base_token_price_quote_token: 100, quote_token_price_base_token: 0.01 });
  Object.assign(unpriced.pool.attributes, { base_token_price_usd: null, base_token_price_quote_token: 4 });
  mockFixtureFetch(t, async (input, init) => {
    const url = new URL(input);
    if (url.origin === fixtureRpc) {
      const { params } = JSON.parse(init.body);
      const [poolAddress] = params[0];
      assert.ok([address, unpricedAddress].includes(poolAddress), "Only pool RPC reads are expected");
      return (poolAddress === address ? pricedResponse : unpricedResponse)(input, init, poolAddress);
    }
    if (url.pathname.endsWith("/trades")) return Response.json({ data: [] });
    if (url.pathname.endsWith("/ohlcv/hour")) return Response.json({ data: { attributes: { ohlcv_list: unitCandles } } });
    return Response.json({ data: url.pathname.endsWith(address) ? priced.pool : unpriced.pool });
  });
  const options = { poolAddress: address, env: fixtureEnv };
  const sim = await simulatePoolPosition(options);
  assert.equal(sim.pool.onchain.status, "6");
  assert.equal(sim.replay.endPrice, 2);
  assert.equal(sim.solanaSlot, 400_000_001);
  assert.equal(sim.replay.splitAtCurrent.currentPrice, 80);
  assert.equal(sim.replay.splitAtCurrent.basePriceUsd, 80);
  assert.equal(sim.replay.splitAtCurrent.quotePriceUsd, 1);
  assert.equal(sim.requiredTokensAtCurrent.baseAmount, 62.5);
  assert.equal(sim.requiredTokensAtCurrent.quoteAmount, 5_000);
  const reversed = await simulatePoolPosition({ ...options, ohlcvToken: unitQuoteMint });
  assert.equal(reversed.replay.splitAtCurrent.currentPrice, 1 / 80);
  assert.equal(reversed.replay.splitAtCurrent.basePriceUsd, 1);
  assert.equal(reversed.replay.splitAtCurrent.quotePriceUsd, 80);
  assert.equal(reversed.requiredTokensAtCurrent.baseAmount, 5_000);
  assert.equal(reversed.requiredTokensAtCurrent.quoteAmount, 62.5);
  const historical = await simulatePoolPosition({ ...options, poolAddress: unpricedAddress });
  assert.equal(historical.requiredTokensAtCurrent, null);
  assert.equal(historical.currentSpotUnavailable, true);
  assert.deepEqual(historical.replay.metrics, sim.replay.metrics);
  const response = await worker.fetch(
    new Request(`https://solyield.test/api/wallet-check?pool=${unpricedAddress}&wallet=${wallet}`), fixtureEnv);
  assert.equal(response.status, 422);
  assert.equal((await response.json()).code, "LIVE_SPOT_UNAVAILABLE");
  await assert.rejects(runWalletLpCheck({ wallet, poolAddress: unpricedAddress, env: fixtureEnv }),
    { code: "LIVE_SPOT_UNAVAILABLE", status: 422 });
});

test("Actions POST returns an unsigned Memo and overflow inputs fail before upstream calls", async (t) => {
  t.mock.method(Date, "now", () => (unitDay + 2 * 86_400) * 1000);
  const address = fixtureAddress(33);
  const { account, pool } = raydiumAmmFixture(address);
  let upstreamCalls = 0;
  mockFixtureFetch(t, async (input, init) => {
    upstreamCalls++;
    const url = new URL(input);
    if (url.origin === fixtureRpc) {
      if (JSON.parse(init.body).method === "getLatestBlockhash") {
        return Response.json({ result: { value: { blockhash: fixtureAddress(34) } } });
      }
      return raydiumAccountResponse(input, init, address, account);
    }
    if (url.pathname.endsWith("/trades")) return Response.json({ data: [] });
    if (url.pathname.endsWith("/ohlcv/hour")) return Response.json({ data: { attributes: { ohlcv_list: unitCandles } } });
    assert.ok(url.pathname.endsWith(address));
    return Response.json({ data: pool });
  });
  const call = (path, init) => worker.fetch(new Request("https://solyield.test" + path, init), fixtureEnv);
  const post = { method: "POST", body: JSON.stringify({ account: fixtureAddress(35) }) };
  for (const [path, init] of [
    ["/api/il-matrix?deposit=1e308&baseAprPct=1e308"],
    ["/api/il-matrix?baseAprPct=100001"],
    ["/api/range-sweep?deposit=1000000000001"],
    ["/api/simulate?rangePct=96"],
    ["/api/simulate?fullRange=1&rangePct=101"],
    ["/api/audit-export?feePct=100.01"],
    ["/api/wallet-check?rangePct=1e308"],
    ["/api/actions/lp-plan?deposit=1e308"],
    ["/api/actions/lp-plan?deposit=1e308", post],
    ["/api/actions/simulate?deposit=1e308"],
  ]) {
    assert.equal((await call(path, init)).status, 400, path);
  }
  assert.equal(upstreamCalls, 0);
  const response = await call("/api/actions/lp-plan?pool=" + address, post);
  const data = await response.json();
  assert.equal(response.status, 200, data.error);
  assert.equal(data.message, "Unsigned SPL Memo v2 LP plan transaction prepared. Sign and submit in your wallet to confirm on Solana Mainnet.");
  assert.deepEqual(Buffer.from(data.transaction, "base64").subarray(0, 65), Buffer.concat([Buffer.from([1]), Buffer.alloc(64)]));
});

test("AMM v4 ranking and replay require exact on-chain mint parity in either order", async (t) => {
  t.mock.method(Date, "now", () => (unitDay + 2 * 86_400) * 1000);
  const usdc = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGkZwyTDt1v";
  const usdt = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
  const address = fixtureAddress(121);
  const reversedAddress = fixtureAddress(122);
  const mismatch = raydiumAmmFixture(address, undefined, [WSOL_MINT, usdc]);
  const reversed = raydiumAmmFixture(reversedAddress, undefined, [unitQuoteMint, WSOL_MINT]);
  mismatch.pool.attributes.name = reversed.pool.attributes.name = "MINT / PARITY";
  mismatch.pool.relationships.quote_token.data.id = "solana_" + usdt;
  mockFixtureFetch(t, async (input, init) => {
    const url = new URL(input);
    if (url.origin === fixtureRpc) {
      const { method, params } = JSON.parse(init.body);
      assert.equal(method, "getMultipleAccounts");
      const value = params[0].map((key) => key === address ? mismatch.account : reversed.account);
      return Response.json({ result: { context: { slot: 400_000_000 }, value } });
    }
    if (url.pathname.endsWith("/search/pools")) return Response.json({ data: [mismatch.pool, reversed.pool] });
    if (url.pathname.endsWith("/trades")) return Response.json({ data: [] });
    if (url.pathname.endsWith("/ohlcv/day")) return Response.json({ data: { attributes: { ohlcv_list: unitCandles } } });
    return Response.json({ data: url.pathname.endsWith(address) ? mismatch.pool : reversed.pool });
  });
  const ranking = await comparePairPools({ pair: "MINT PARITY", env: fixtureEnv });
  assert.deepEqual(ranking.pools.map(({ address }) => address), [reversedAddress]);
  assert.equal(ranking.excludedPools.length, 1);
  assert.equal(ranking.excludedPools[0].code, "ONCHAIN_MINT_MISMATCH");
  assert.equal(ranking.excludedPools[0].excludedReason, "On-chain pool token mints do not match CoinGecko pool metadata");
  const replay = (poolAddress) => simulatePoolPosition({ poolAddress, timeframe: "day", env: fixtureEnv });
  await assert.rejects(replay(address), {
    code: "ONCHAIN_MINT_MISMATCH", status: 422,
    message: "On-chain pool token mints do not match CoinGecko pool metadata.",
    details: { poolAddress: address, expectedMints: [WSOL_MINT, usdt], onchainMints: [WSOL_MINT, usdc] },
  });
  assert.deepEqual((await replay(reversedAddress)).pool.onchain.tokenMints, [unitQuoteMint, WSOL_MINT]);
});

test("Replay and UI disclose the 1x TVL pro-rata fee baseline", () => {
  const { assumptions, metrics } = replayHistoricalOhlcv({ ...unitReplay, candles: unitCandles });
  assert.equal(assumptions.feeShareModel, "tvl-pro-rata-estimate-not-active-liquidity-floor");
  assert.match(assumptions.feeModelDisclosure, /uniform competing depth.*actual CLMM\/DLMM fees can be lower/);
  assert.ok(metrics.warnings.some((warning) => /1x TVL pro-rata.*historical tick-array or bin liquidity/.test(warning)));
  assert.ok(metrics.conservativeFeesUsd > 0);
  assert.ok(metrics.conservativeFeeAprPct > 0);
  const html = renderHomeHtml();
  assert.match(html, /1x TVL pro-rata/);
  assert.match(html, /a\.feeModelDisclosure/);
  assert.doesNotMatch(html, /1x floor/i);
});

test("Sub-percent replay preserves 0.1% and charges zero fees outside its tick range", async (t) => {
  const fixed = (ts, price, volume) => [ts, price, price, price, price, volume];
  const candles = [fixed(unitDay, 1, 0), fixed(unitDay + 86_400, 1.005, 100_000)];
  const inputs = { ...unitReplay, candles, tickSpacing: 8 };
  const { backtestRange, metrics, timeline } = replayHistoricalOhlcv({ ...inputs, rangePct: 0.1 });
  assert.equal(backtestRange.rangePct, 0.1);
  assert.ok(backtestRange.minPrice <= 0.999 && backtestRange.maxPrice >= 1.001 && backtestRange.maxPrice < 1.005);
  assert.equal(metrics.estimatedFeesUsd, 0);
  assert.equal(timeline[1].inRangeFraction, 0);
  assert.equal(replayHistoricalOhlcv({ ...inputs, rangePct: 0.05 }).backtestRange.rangePct, 0.05);
  for (const rangePct of [NaN, 0.049, 95.01]) {
    assert.throws(() => replayHistoricalOhlcv({ ...inputs, rangePct }),
      { name: "RangeError", message: "rangePct must be between 0.05 and 95" });
  }
  assert.throws(() => replayHistoricalOhlcv({ ...inputs, fullRange: true, rangePct: 100 }),
    { name: "RangeError", message: "rangePct must be between 0.05 and 95" });
  const fetch = t.mock.method(globalThis, "fetch", () => assert.fail("Unexpected upstream request"));
  for (const path of ["/api/simulate", "/api/compare", "/api/wallet-check"]) {
    for (const rangePct of [0.099, 95.01]) {
      const response = await worker.fetch(new Request(`https://solyield.test${path}?rangePct=${rangePct}`));
      assert.equal(response.status, 400);
      assert.match((await response.json()).error, /rangePct/);
    }
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test("A flat candle at the snapped CLMM upper bound earns zero fees", () => {
  const tickSpacing = 8;
  const { maxPrice } = snapClmmRangeToTickGrid(0.9, 1.1, tickSpacing);
  const candles = [[unitDay, 1, 1, 1, 1, 0], [unitDay + 86_400, maxPrice, maxPrice, maxPrice, maxPrice, 1_000_000]];
  const { backtestRange, metrics, timeline } = replayHistoricalOhlcv({ ...unitReplay, candles, tickSpacing, rangePct: 10 });
  assert.equal(backtestRange.maxPrice, maxPrice);
  assert.equal(timeline[1].inRangeFraction, 0);
  assert.equal(metrics.estimatedFeesUsd, 0);
});

test("Orca full-range-only ticks use protocol endpoints at 32768 and 32896", () => {
  for (const [tickSpacing, upperTick] of [[32768, 425984], [32896, 427648]]) {
    const snapped = snapClmmRangeToTickGrid(0.999, 1.001, tickSpacing);
    assert.deepEqual([snapped.lowerTick, snapped.upperTick], [-upperTick, upperTick]);
    const { backtestRange } = replayHistoricalOhlcv({ ...unitReplay, candles: unitCandles, tickSpacing, rangePct: 0.1 });
    assert.equal(backtestRange.fullRange, true);
    assert.equal(backtestRange.rangePct, null);
    assert.deepEqual([backtestRange.lowerTick, backtestRange.upperTick], [-upperTick, upperTick]);
  }
});

test("Raydium CLMM decoder and audit verifiers reject status 0x06", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: (unitDay + 2 * 86_400) * 1000 });
  const address = fixtureAddress(123);
  const configAddress = fixtureAddress(124);
  const { pool, state, config } = raydiumClmmFixture(address, configAddress);
  const disabled = raydiumClmmFixture(address, configAddress, { poolByte: 389, poolValue: 0x06 }).state;
  let currentState = state;
  mockFixtureFetch(t, async (input, init) => {
    const url = new URL(input);
    if (url.origin === fixtureRpc) {
      const { method, params } = JSON.parse(init.body);
      assert.equal(method, "getMultipleAccounts");
      return Response.json({ result: { context: { slot: 400_000_000 },
        value: params[0].map((key) => key === address ? currentState : config) } });
    }
    if (url.pathname.endsWith("/trades")) return Response.json({ data: [] });
    if (url.pathname.endsWith("/ohlcv/day")) return Response.json({ data: { attributes: { ohlcv_list: unitCandles } } });
    return Response.json({ data: pool });
  });
  const sim = await simulatePoolPosition({ poolAddress: address, timeframe: "day", env: fixtureEnv });
  const audit = await buildReproducibleAuditBundle(sim);
  assert.equal((await verifyAuditBundleOnChain(audit, fixtureEnv)).onChainVerified, true);
  const forged = structuredClone(audit);
  forged.pools[0].onchain.status = 0x06;
  const reason = "Raydium CLMM pool has LP open/withdraw/fee-collection or swap disabled";
  await assert.rejects(verifyAuditBundleOffline(rehashAudit(forged)), {
    message: "Audit verification failed: Raydium CLMM on-chain status: " + reason,
  });
  currentState = disabled;
  const decoded = (await inspectDexPoolsOnChain([{ address }], fixtureEnv, { fresh: true })).byAddress.get(address);
  assert.equal(decoded.rpcVerified, false);
  assert.equal(decoded.status, 0x06);
  assert.equal(decoded.blockedReason, reason);
  await assert.rejects(verifyAuditBundleOnChain(audit, fixtureEnv), { message: "Audit verification failed: " + reason });
});

test("Meteora wallet readiness budgets position and bin-array rent using the live 71-bin split", async (t) => {
  t.mock.method(Date, "now", () => (unitDay + 2 * 86_400) * 1000);
  const address = fixtureAddress(125);
  const wallet = fixtureAddress(126);
  const { pool } = raydiumAmmFixture(address);
  const account = meteoraFixture(4);
  const entry = 1.0004 ** 0.5;
  const candles = unitCandles.map((_, i) => [unitDay + 3600 * i, entry, entry, entry, entry, 55_000]);
  const tokenBalance = (amount) => ({ data: { parsed: { info: { tokenAmount: { amount } } } } });
  let lamports = 30_000_000;
  mockFixtureFetch(t, async (input, init) => {
    const url = new URL(input);
    if (url.origin === fixtureRpc) {
      const { method, params } = JSON.parse(init.body);
      assert.equal(method, "getMultipleAccounts");
      const [keys, options] = params;
      if (keys[0] === address) return raydiumAccountResponse(input, init, address, account);
      const value = keys[0] === wallet
        ? [{ lamports }, tokenBalance("1000000000"), tokenBalance("2000000000")]
        : options.encoding === "base64" ? [mintFixture(9), mintFixture(9)] : [parsedMintFixture(9), parsedMintFixture(9)];
      return Response.json({ result: { context: { slot: 400_000_000 }, value } });
    }
    if (url.pathname.endsWith("/trades")) return Response.json({ data: [] });
    if (url.pathname.endsWith("/ohlcv/hour")) return Response.json({ data: { attributes: { ohlcv_list: candles } } });
    return Response.json({ data: pool });
  });
  const check = (dlmmBinCount, dlmmMinBinId, dlmmMaxBinId) => checkWalletLpReadiness({
    wallet, baseMint: WSOL_MINT, quoteMint: unitQuoteMint, requiredBase: 1, requiredQuote: 2,
    ownerProgram: DEX_PROGRAMS.METEORA_DLMM, dlmmBinCount, dlmmMinBinId, dlmmMaxBinId, env: fixtureEnv,
  });
  const low = await check(70);
  assert.equal(low.hasGasSol, false);
  assert.equal(low.readyToDeploy, false);
  assert.equal(low.deployableNativeSol, 0);
  assert.equal(low.requiredSolReserveLamports, "156182080");
  assert.equal(low.requiredSolReserveSol, 0.15618208);
  assert.equal(low.base.ready && low.quote.ready, true);
  lamports = 60_000_000;
  assert.equal((await check(70)).readyToDeploy, false);
  lamports = 110_000_000;
  const high = await check(70, 0, 69);
  assert.equal(high.readyToDeploy, true);
  assert.equal(high.deployableNativeSol, 0.00595904);
  assert.equal((await check(71)).requiredSolReserveLamports, "250223040");
  assert.equal((await check(71)).readyToDeploy, false);
  const crossed = await check(7, -3, 3);
  assert.equal(crossed.requiredSolReserveLamports, "156182080");
  assert.equal(crossed.readyToDeploy, false);
  lamports = 160_000_000;
  assert.equal((await check(7, -3, 3)).readyToDeploy, true);
  lamports = 110_000_000;

  const options = { poolAddress: address, depositUsd: 1, rangePct: 1.37, env: fixtureEnv };
  const { replay } = await simulatePoolPosition({ ...options, timeframe: "hour", includeCalibration: false });
  assert.equal(replay.backtestRange.dlmmBinCount, 70);
  assert.equal(replay.splitAtEntry.dlmmBinCount, 70);
  assert.equal(replay.splitAtClose.dlmmBinCount, 70);
  assert.equal(replay.splitAtCurrent.currentPrice, 1);
  assert.equal(replay.splitAtCurrent.dlmmBinCount, 71);
  assert.deepEqual([replay.splitAtCurrent.dlmmMinBinId, replay.splitAtCurrent.dlmmMaxBinId], [-35, 35]);
  const walletCheck = await runWalletLpCheck({ ...options, wallet });
  assert.equal(walletCheck.readiness.requiredSolReserveLamports, "198081920");
  assert.equal(walletCheck.readiness.readyToDeploy, false);

  const endpoint = (rangePct) => worker.fetch(new Request(
    `https://solyield.test/api/wallet-check?pool=${address}&wallet=${wallet}&deposit=1&rangePct=${rangePct}`), fixtureEnv);
  for (const [rangePct, reserve, ready] of [[0.1, "156182080", false], [1.37, "198081920", false], [2, "198081920", false]]) {
    const response = await endpoint(rangePct);
    const result = await response.json();
    assert.equal(response.status, 200, result.error);
    assert.equal(result.readiness.requiredSolReserveLamports, reserve);
    assert.equal(result.readiness.readyToDeploy, ready);
  }
  lamports = 200_000_000;
  assert.equal((await check(71, -35, 35)).readyToDeploy, true);
  assert.equal((await runWalletLpCheck({ ...options, wallet })).readiness.readyToDeploy, true);
});

test("Raydium CLMM and Orca Whirlpool require 0.155 SOL even with exact SPL balances", async (t) => {
  const wallet = fixtureAddress(128);
  let lamports = 20_000_000;
  const balance = (amount) => ({ data: { parsed: { info: { tokenAmount: { amount } } } } });
  mockFixtureFetch(t, async (input, init) => {
    assert.equal(input, fixtureRpc);
    const { method, params } = JSON.parse(init.body);
    assert.equal(method, "getMultipleAccounts");
    const value = params[0][0] === wallet
      ? [{ lamports }, balance("1000000000"), balance("2000000")]
      : [parsedMintFixture(9), parsedMintFixture(6)];
    return Response.json({ result: { value } });
  });
  for (const [solLamports, ready] of [[20_000_000, false], [80_000_000, false], [154_999_999, false], [155_000_000, true]]) {
    lamports = solLamports;
    for (const ownerProgram of [DEX_PROGRAMS.RAYDIUM_CLMM, DEX_PROGRAMS.ORCA_WHIRLPOOL]) {
      const result = await checkWalletLpReadiness({
        wallet, baseMint: WSOL_MINT, quoteMint: unitQuoteMint, requiredBase: 1, requiredQuote: 2, ownerProgram, env: fixtureEnv,
      });
      assert.equal(result.requiredSolReserveLamports, "155000000");
      assert.equal(result.base.ready && result.quote.ready, true);
      assert.equal(result.readyToDeploy, ready);
    }
  }
});

test("Flat candles honor protocol half-open CLMM orientation and inclusive discrete DLMM bin endpoints", () => {
  const flat = (i, price, volume = 500_000) => [unitDay + i * 86_400, price, price, price, price, volume];
  const entry = flat(0, 2, 0);
  for (const model of [
    { customMinPrice: 1, customMaxPrice: 3 },
    { fullRange: true, pricingModel: "orca-splash-full-range", tickSpacing: 32896 },
  ]) {
    const opts = { ...unitReplay, ...model };
    const { backtestRange: { minPrice, maxPrice } } = replayHistoricalOhlcv({ ...opts, candles: [entry, flat(1, 2)] });
    const { timeline } = replayHistoricalOhlcv({ ...opts, candles: [entry, flat(1, minPrice), flat(2, maxPrice)] });
    assert.deepEqual(timeline.map((candle) => candle.inRangeFraction), [1, 1, 0], `forward ${model.pricingModel ?? "clmm"}`);
    assert.ok(timeline[1].cumulativeFeesUsd > 0);
    assert.equal(timeline[2].cumulativeFeesUsd, timeline[1].cumulativeFeesUsd);
  }
  for (const model of [
    { customMinPrice: 1, customMaxPrice: 3, poolOrderReversed: true },
    { fullRange: true, pricingModel: "orca-splash-full-range", tickSpacing: 32896, poolOrderReversed: true },
  ]) {
    const opts = { ...unitReplay, ...model };
    const { backtestRange: { minPrice, maxPrice } } = replayHistoricalOhlcv({ ...opts, candles: [entry, flat(1, 2)] });
    const { timeline } = replayHistoricalOhlcv({ ...opts, candles: [entry, flat(1, minPrice), flat(2, maxPrice)] });
    assert.deepEqual(timeline.map((candle) => candle.inRangeFraction), [1, 0, 1], `reversed ${model.pricingModel ?? "clmm"}`);
    assert.equal(timeline[1].cumulativeFeesUsd, 0);
    assert.ok(timeline[2].cumulativeFeesUsd > 0);
  }
  for (const model of [
    { pricingModel: "meteora-dlmm-discrete-bins", binStep: 20 },
    { pricingModel: "meteora-dlmm-discrete-bins", binStep: 20, poolOrderReversed: true },
  ]) {
    const opts = { ...unitReplay, ...model };
    const { backtestRange: { minPrice, maxPrice } } = replayHistoricalOhlcv({ ...opts, candles: [entry, flat(1, 2)] });
    const step = 1 + model.binStep / 10_000;
    const { timeline } = replayHistoricalOhlcv({
      ...opts,
      candles: [entry, flat(1, minPrice), flat(2, maxPrice), flat(3, minPrice / step), flat(4, maxPrice * step)],
    });
    assert.deepEqual(timeline.map((candle) => candle.inRangeFraction), [1, 1, 1, 0, 0], `dlmm reversed=${Boolean(model.poolOrderReversed)}`);
    assert.ok(timeline[2].cumulativeFeesUsd > timeline[1].cumulativeFeesUsd);
    assert.equal(timeline[4].cumulativeFeesUsd, timeline[2].cumulativeFeesUsd);
  }
  const { timeline } = replayHistoricalOhlcv({ ...unitReplay, fullRange: true, candles: [entry, flat(1, 3)] });
  assert.equal(timeline[1].inRangeFraction, 1);
  assert.ok(timeline[1].cumulativeFeesUsd > 0);
});

test("DLMM budgets bitmap extension and missing ATA rent in either mint order", async (t) => {
  const wallet = fixtureAddress(233);
  const present = { data: { parsed: { info: { tokenAmount: { amount: "2000000" } } } } };
  let ataAccounts;
  let lamports = 170_000_000;
  mockFixtureFetch(t, async (input, init) => {
    assert.equal(input, fixtureRpc);
    const { params } = JSON.parse(init.body);
    const keys = params[0];
    const value = keys[0] === wallet ? [{ lamports }, ...ataAccounts]
      : keys.map((mint) => parsedMintFixture(mint === WSOL_MINT ? 9 : 6));
    return Response.json({ result: { value } });
  });
  const check = ([baseMint, quoteMint], [dlmmMinBinId, dlmmMaxBinId]) => checkWalletLpReadiness({
    wallet, baseMint, quoteMint, requiredBase: 0.001, requiredQuote: 0.001,
    ownerProgram: DEX_PROGRAMS.METEORA_DLMM, dlmmBinCount: dlmmMaxBinId - dlmmMinBinId + 1,
    dlmmMinBinId, dlmmMaxBinId, env: fixtureEnv,
  });
  const forward = [WSOL_MINT, unitQuoteMint];
  ataAccounts = [present, present];
  assert.equal((await check(forward, [35838, 35839])).requiredSolReserveLamports, "104040960");
  assert.equal((await check(forward, [35839, 35840])).requiredSolReserveLamports, "164797760");
  assert.equal((await check(forward, [-35840, -35839])).requiredSolReserveLamports, "104040960");
  assert.equal((await check(forward, [-35841, -35840])).requiredSolReserveLamports, "164797760");
  ataAccounts = [null, null];
  assert.equal((await check(forward, [35839, 35840])).requiredSolReserveLamports, "168876320");
  for (const pair of [forward, [...forward].reverse()]) {
    ataAccounts = pair.map((mint) => mint === WSOL_MINT ? null : present);
    lamports = 167_837_039;
    const short = await check(pair, [35839, 35840]);
    assert.equal(short.requiredSolReserveLamports, "166837040");
    assert.equal(short.readyToDeploy, false);
    lamports++;
    assert.equal((await check(pair, [35839, 35840])).readyToDeploy, true);
  }
});

test("Audit verifiers reject a rehashed unrelated price token in single and head-to-head bundles", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", () => assert.fail("Invalid bundles must fail before RPC"));
  const single = await buildUnitAmmAudit(unitDualCurrencyCandles, new Date((unitDay + 2 * 86_400) * 1000).toISOString());
  const headToHead = await buildUnitHeadToHeadAudit();
  for (const audit of [single, headToHead]) {
    assert.equal((await verifyAuditBundleOffline(audit)).offlineIntegrityVerified, true);
    for (const pool of audit.pools) pool.priceTokenMint = "11111111111111111111111111111111";
    rehashAudit(audit);
    await assert.rejects(verifyAuditBundleOffline(audit), /priceTokenMint must match an on-chain pool mint/);
    await assert.rejects(verifyAuditBundleOnChain(audit, fixtureEnv), /priceTokenMint must match an on-chain pool mint/);
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test("Wallet readiness checks Mainnet genesis on custom and default RPC before reading accounts", async (t) => {
  t.mock.method(Date, "now", () => Date.UTC(2034, 0, 1));
  const custom = "https://wallet-genesis.test";
  const methods = [];
  let genesis = "devnet-genesis";
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const { method, params } = JSON.parse(init.body);
    methods.push([input, method]);
    if (method === "getGenesisHash") return Response.json({ result: genesis });
    const value = params[0].length === 2 ? [parsedMintFixture(9), parsedMintFixture(6)]
      : [{ lamports: 1_000_000_000 }, null, null];
    return Response.json({ result: { value } });
  });
  const check = (env) => checkWalletLpReadiness({
    wallet: fixtureAddress(234), baseMint: WSOL_MINT, quoteMint: unitQuoteMint, env,
  });
  const defaultEnv = { BUILD_COMMIT: "fixture" };
  for (const [env, endpoint] of [[{ SOLANA_MAINNET_RPC: custom }, custom], [defaultEnv, SOLANA_MAINNET_RPC]]) {
    await assert.rejects(check(env), { code: "RPC_GENESIS_MISMATCH" });
    assert.deepEqual(methods.splice(0), [[endpoint, "getGenesisHash"]]);
  }
  genesis = SOLANA_MAINNET_GENESIS_HASH;
  assert.equal((await check(defaultEnv)).nativeSol, 1);
  assert.deepEqual(methods, ["getGenesisHash", "getMultipleAccounts", "getMultipleAccounts"]
    .map((method) => [SOLANA_MAINNET_RPC, method]));
});

test("Worker returns 503 when every Solana RPC fails and distinguishes an unsupported pool", async (t) => {
  const address = fixtureAddress(235);
  const { pool } = raydiumAmmFixture(address);
  const primary = "https://pool-rpc-outage.test";
  const env = { SOLANA_MAINNET_RPC: primary };
  const outageCalls = new Set();
  let now = Date.UTC(2035, 0, 1);
  let failure;
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "fetch", async (input, init) => {
    if (new URL(input).pathname.endsWith("/search/pools")) return Response.json({ data: [pool] });
    const { method } = JSON.parse(init.body);
    if (method === "getGenesisHash") return Response.json({ result: SOLANA_MAINNET_GENESIS_HASH });
    assert.equal(method, "getMultipleAccounts");
    outageCalls.add(input);
    if (failure === "network") throw new TypeError("Network failure");
    if (failure === "incomplete") return Response.json({ result: { context: { slot: 123 }, value: [] } });
    if (failure) return new Response(null, { status: failure, headers: { "Retry-After": "60" } });
    return Response.json({ result: { context: { slot: 123 }, value: [null] } });
  });
  const compare = "/api/compare?pair=SOL%20TEST";
  const simulate = "/api/simulate?pool=" + address;
  const call = (path) => worker.fetch(new Request("https://solyield.test" + path), env);
  for (failure of [429, 503, "network"]) {
    for (const path of [compare, simulate]) {
      outageCalls.clear();
      now += 61_000;
      const response = await call(path);
      assert.equal(response.status, 503, path);
      assert.equal((await response.json()).code, "SOLANA_RPC_UNAVAILABLE");
      assert.deepEqual(outageCalls, new Set([primary, SOLANA_MAINNET_RPC, "https://api.mainnet-beta.solana.com"]));
    }
  }
  failure = "incomplete";
  const incomplete = await call(simulate);
  assert.equal(incomplete.status, 503);
  assert.equal((await incomplete.json()).code, "SOLANA_RPC_UNAVAILABLE");

  failure = null;
  const comparison = await call(compare);
  assert.equal(comparison.status, 200);
  assert.equal((await comparison.json()).excludedPools[0].feeSource, "unverified-unsupported-program");
  const replay = await call(simulate);
  assert.equal(replay.status, 422);
  assert.equal((await replay.json()).code, "ONCHAIN_FEE_UNVERIFIED");
});

test("Worker maps OHLCV upstream 401, 403 and 404 to OHLCV_UNAVAILABLE with HTTP 503", async (t) => {
  let status;
  const addresses = [236, 237, 238].map(fixtureAddress);
  const fixtures = new Map(addresses.map((address) => [address, raydiumAmmFixture(address)]));
  mockFixtureFetch(t, async (input, init) => {
    if (input === fixtureRpc) {
      const address = JSON.parse(init.body).params[0][0];
      return raydiumAccountResponse(input, init, address, fixtures.get(address).account);
    }
    const url = new URL(input);
    if (url.pathname.endsWith("/ohlcv/hour")) return new Response(null, { status });
    return Response.json({ data: fixtures.get(url.pathname.split("/").at(-1)).pool });
  });
  for (const [i, code] of [401, 403, 404].entries()) {
    status = code;
    const response = await worker.fetch(new Request("https://solyield.test/api/simulate?pool=" + addresses[i]), fixtureEnv);
    assert.equal(response.status, 503);
    assert.equal((await response.json()).code, "OHLCV_UNAVAILABLE");
  }
});

test("Worker rejects invalid timeframe and fullRange values before upstream requests", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", () => assert.fail("Invalid query must fail before fetch"));
  for (const endpoint of ["compare", "simulate", "head-to-head", "audit-export", "wallet-check", "actions/lp-plan"]) {
    for (const query of ["timeframe=bogus", "timeframe=", "timeframe=hour&timeframe=bogus", "fullRange=bogus", "fullRange="]) {
      const uri = `https://solyield.test/api/${endpoint}?wallet=${fixtureAddress(239)}&${query}`;
      const response = await worker.fetch(new Request(uri), fixtureEnv);
      assert.equal(response.status, 400, uri);
      assert.match((await response.json()).error, new RegExp(query.split("=")[0]));
    }
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test("Production CI verifies the package version and pins the deployed commit", async () => {
  const workflow = await readFile(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
  const [production] = workflow.split("Verify Live Cloudflare Production Worker").slice(1);
  const script = production.split("<<'NODE'\n")[1].split("\n          NODE")[0]
    .replace(/^\s*import .*;$/gm, "");
  const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(version, "6.1.0");
  const githubSha = "b123456" + "c".repeat(33);
  const run = (deployedVersion, expectedCommit, githubCommit = githubSha, buildCommit = "b123456") =>
    runInNewContext(`(async () => { ${script} })()`, {
      assert, readFileSync, process: { env: { EXPECTED_BUILD_COMMIT: expectedCommit, GITHUB_SHA: githubCommit } },
      console: { log() {} }, AbortSignal,
      fetch: async (url) => url.endsWith("/health")
        ? Response.json({ ok: true, failClosed: true, version: deployedVersion, buildCommit })
        : Response.json({}, { headers: { "X-Action-Version": "2.1.3" } }),
    });
  await run(version);
  await run(version, "");
  await run(version, "b123456abc", "a123456");
  await assert.rejects(run("6.0.0"), /Production Worker version differs from package.json/);
  await assert.rejects(run("6.0.0", "b123456abc"), /Production Worker version differs from package.json/);
  await assert.rejects(run(version, "a123456"), /does not match expected/);
  await assert.rejects(run(version, "", githubSha, "0000000"), /does not match expected/);
  await assert.rejects(run(version, "", ""), /Expected 7-40 hex SHA/);
  await assert.rejects(run(version, "a", githubSha, "abcdef0"), /Expected 7-40 hex SHA/);
});

test("Deploy script stops on dirty status or a failed git command before invoking Wrangler", () => {
  const { scripts } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const fakeCommands = `
    git() {
      if [ "$1" = status ]; then
        test "$*" = 'status --porcelain --untracked-files=normal' || return 2
        case "$GIT_FIXTURE" in
          dirty) printf '%s\\n' ' M src/worker.mjs' ;;
          untracked) printf '%s\\n' '?? untracked.txt' ;;
          error) return 128 ;;
        esac
      else
        test "$*" = 'rev-parse --short=7 HEAD' || return 2
        printf '%s\\n' abc1234
      fi
    }
    npx() { printf '%s\\n' "$*"; }
  `;
  for (const state of ["clean", "dirty", "untracked", "error"]) {
    const result = spawnSync("sh", ["-c", `GIT_FIXTURE=$1\n${fakeCommands}\n${scripts.deploy}`, "deploy-test", state],
      { encoding: "utf8" });
    if (state === "clean") {
      assert.equal(result.status, 0);
      assert.equal(result.stdout.trim(), "wrangler deploy --var BUILD_COMMIT:abc1234");
    } else {
      assert.ok(result.status > 0);
      assert.equal(result.stdout, "");
      if (state !== "error") assert.match(result.stderr, /working tree is dirty/);
    }
  }
});

test("CLMM tick 0..640 has the same ranged-candle overlap and fees after price inversion", () => {
  const upper = (Number(19046555699506548409n) / 2 ** 64) ** 2;
  const candles = [[unitDay, 1.03, 1.2, 1, 1.03, 500_000], [unitDay + 86_400, 1.03, 1.03, 1.03, 1.03, 0]];
  const opts = { ...unitReplay, tickSpacing: 64 };
  const forward = replayHistoricalOhlcv({ ...opts, candles, customMinPrice: 1, customMaxPrice: upper });
  const reversed = replayHistoricalOhlcv({ ...opts, poolOrderReversed: true, customMinPrice: 1 / upper, customMaxPrice: 1,
    candles: candles.map(([ts, o, h, l, c, vol]) => [ts, 1 / o, 1 / l, 1 / h, 1 / c, vol]) });
  for (const result of [forward, reversed]) {
    assert.deepEqual([result.backtestRange.lowerTick, result.backtestRange.upperTick], [0, 640]);
    assert.equal(result.timeline[0].inRangeFraction, 0.351);
    assert.ok(result.metrics.estimatedFeesUsd > 0);
  }
  assert.equal(reversed.metrics.estimatedFeesUsd, forward.metrics.estimatedFeesUsd);
  assert.equal(reversed.metrics.conservativeFeesUsd, forward.metrics.conservativeFeesUsd);
});

test("Exact Orca Q64.64 flat candle prices include tick -640 and exclude tick 640 in both orientations", () => {
  const lower = (Number(17865821636704340278n) / 2 ** 64) ** 2;
  const upper = (Number(19046555699506548409n) / 2 ** 64) ** 2;
  for (const poolOrderReversed of [false, true]) {
    const price = (raw) => poolOrderReversed ? 1 / raw : raw;
    const flat = (i, raw, vol) => [unitDay + i * 86_400, ...Array(4).fill(price(raw)), vol];
    const result = replayHistoricalOhlcv({
      ...unitReplay, poolOrderReversed, tickSpacing: 64,
      customMinPrice: price(poolOrderReversed ? upper : lower), customMaxPrice: price(poolOrderReversed ? lower : upper),
      candles: [flat(0, 1, 0), flat(1, lower, 500_000), flat(2, upper, 500_000)],
    });
    assert.deepEqual([result.backtestRange.lowerTick, result.backtestRange.upperTick], [-640, 640]);
    assert.deepEqual(result.timeline.map((bar) => bar.inRangeFraction), [1, 1, 0]);
    assert.ok(result.timeline[1].cumulativeFeesUsd > 0);
    assert.equal(result.timeline[2].cumulativeFeesUsd, result.timeline[1].cumulativeFeesUsd);
  }
});

test("Pool inspection rejects truncated Orca, Meteora and Raydium AMM v4 accounts", async (t) => {
  const pools = [240, 241, 242].map((byte) => ({ address: fixtureAddress(byte) }));
  const accounts = [
    whirlpoolAccount({ vaultA: fixtureAddress(98), vaultB: fixtureAddress(99) }),
    meteoraFixture(4),
    raydiumAmmFixture(pools[2].address).account,
  ];
  let value = accounts;
  mockFixtureFetch(t, async (input, init) => {
    assert.equal(input, fixtureRpc);
    const { method, params } = JSON.parse(init.body);
    assert.equal(method, "getMultipleAccounts");
    if (params[0][0] === WSOL_MINT) {
      assert.deepEqual(params[0], [WSOL_MINT, unitQuoteMint]);
      return Response.json({ result: { context: { slot: 123 }, value: [mintFixture(9), mintFixture(6)] } });
    }
    assert.deepEqual(params[0], pools.map(({ address }) => address));
    return Response.json({ result: { context: { slot: 123 }, value } });
  });
  const inspect = async () => [...(await inspectDexPoolsOnChain(pools, fixtureEnv, { fresh: true })).byAddress.values()];
  assert.deepEqual((await inspect()).map(({ rpcVerified }) => rpcVerified), [true, true, true]);
  const sizes = [245, 152, 464];
  value = accounts.map(({ owner, data }, i) => ({
    owner, data: [Buffer.from(data[0], "base64").subarray(0, sizes[i]).toString("base64"), "base64"],
  }));
  assert.deepEqual((await inspect()).map(({ accountBytes, rpcVerified }) => [accountBytes, rpcVerified]),
    sizes.map((size) => [size, false]));
});

test("Orca calibration reports RPC outage when finalized transactions yield HTTP 403 and null", async (t) => {
  const address = fixtureAddress(243);
  const account = whirlpoolAccount({ vaultA: fixtureAddress(98), vaultB: fixtureAddress(99) });
  const signatures = [24, 26].map((byte) => encodeBase58(Buffer.alloc(64, byte)));
  const lookups = new Set();
  mockFixtureFetch(t, async (input, init) => {
    const { method, params } = JSON.parse(init.body);
    if (method === "getMultipleAccounts") {
      if (params[0][0] === address) return raydiumAccountResponse(input, init, address, account);
      assert.deepEqual(params[0], [WSOL_MINT, unitQuoteMint]);
      return Response.json({ result: { context: { slot: 400_000_000 }, value: [mintFixture(9), mintFixture(6)] } });
    }
    if (method === "getSignaturesForAddress") {
      return Response.json({ result: signatures.map((signature) => ({ signature, slot: 123, err: null, confirmationStatus: "finalized" })) });
    }
    assert.equal(method, "getTransaction");
    lookups.add(params[0]);
    return params[0] === signatures[0] ? new Response(null, { status: 403 }) : Response.json({ result: null });
  });
  const result = await calibratePoolFeesFromFinalizedTx({ poolAddress: address, env: fixtureEnv });
  assert.deepEqual(lookups, new Set(signatures));
  assert.equal(result.verified, false);
  assert.equal(result.status, "RPC_UNAVAILABLE");
  assert.equal(result.candidatesScanned, 2);
  assert.equal(result.rpcFailures, 1);
  assert.deepEqual(result.skippedMismatches, []);
});

test("Retry-After accepts a leap second in all HTTP-date formats", () => {
  const now = Date.UTC(2016, 11, 31, 23, 59, 58);
  for (const header of ["Sat, 31 Dec 2016 23:59:60 GMT", "Saturday, 31-Dec-16 23:59:60 GMT", "Sat Dec 31 23:59:60 2016"]) {
    assert.equal(retryAfterDelayMs(header, now), 2000);
  }
});

test("IL matrix rejects microscopic deposits and preserves ratios at the deposit floor", async () => {
  const getMatrix = (deposit) => worker.fetch(new Request(`https://solyield.test/api/il-matrix?deposit=${deposit}&baseAprPct=28`));
  for (const deposit of ["5e-324", "9e-7"]) {
    assert.equal((await getMatrix(deposit)).status, 400);
  }
  const small = await getMatrix("1e-6");
  assert.equal(small.status, 200);
  const normal = await getMatrix("10000");
  assert.equal(normal.status, 200);
  const ratios = ({ matrix }) => matrix.map(({ capitalEfficiencyX, down20PctShockIlPct }) => [capitalEfficiencyX, down20PctShockIlPct]);
  const expected = ratios(await normal.json());
  assert.ok(expected.every(([efficiency, il]) => efficiency >= 1 && il < 0));
  assert.deepEqual(ratios(await small.json()), expected);
});
