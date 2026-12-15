import test from "node:test";
import assert from "node:assert/strict";

import { findPresetPair, verifyFrozenOhlcvHash } from "../src/coingecko.mjs";
import {
  buildReproducibleAuditBundle,
  calibratePoolFees,
  comparePairPools,
  compareTwoPoolsHeadToHead,
  ReplayBlockedError,
  simulatePoolPosition,
  verifyAuditBundleOffline,
  verifyAuditBundleOnChain,
} from "../src/engine.mjs";
import { replayHistoricalOhlcv } from "../src/math.mjs";
import {
  buildVerifiedMainnetLpPlanTx,
  DEX_PROGRAMS,
  inspectDexPoolsOnChain,
  SPL_TOKEN_PROGRAM,
  WSOL_MINT,
} from "../src/solana.mjs";
import worker, { SERVICE_VERSION } from "../src/worker.mjs";

const env = process.env;
const ORCA_SOL_USDC = "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE";
const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const replayOptions = { depositUsd: 10_000, rangePct: 10, timeframe: "hour", env };
const liveTestOptions = { timeout: 120_000 };

function assertVerifiedPool(pool) {
  assert.equal(pool.onchain.rpcVerified, true);
  assert.equal(pool.onchain.feeSource, "solana-rpc-onchain");
  assert.ok(pool.onchain.feeRatePct > 0);
}

test("live Jupiter rebalance quote and CoinGecko Analyst+ Megafilter endpoints", liveTestOptions, async () => {
  const rebalance = await worker.fetch(new Request(`https://solyield-live.test/api/rebalance-quote?pool=${ORCA_SOL_USDC}&depositUsd=100`), env);
  assert.equal(rebalance.status, 200, await rebalance.clone().text());
  const quote = await rebalance.json();
  assert.equal(quote.poolAddress, ORCA_SOL_USDC);
  assert.ok(quote.jupiterQuote.outAmount && quote.jupiterQuote.routeLabels.length >= 0);
  assert.equal(quote.attribution, "Data provided by CoinGecko");

  const megafilter = await worker.fetch(new Request("https://solyield-live.test/api/megafilter"), env);
  assert.equal(megafilter.status, 200, await megafilter.clone().text());
  const screened = await megafilter.json();
  assert.ok(Array.isArray(screened.pools));
  assert.equal(screened.attribution, "Data provided by CoinGecko");
});

async function assertFrozenReplay(sim, minCandles) {
  assertVerifiedPool(sim.pool);
  assert.equal(sim.frozenOhlcv.poolAddress, sim.pool.address);
  assert.equal(sim.frozenOhlcv.source, sim.ohlcvSource);
  assert.notEqual(sim.ohlcvSource, "coingecko-pool-snapshot-fallback");
  assert.match(sim.frozenOhlcv.sha256, /^[a-f0-9]{64}$/);
  assert.ok(sim.frozenOhlcv.candleCount >= minCandles);
  assert.equal(sim.replay.candleCount, sim.frozenOhlcv.candleCount);
  assert.equal((await verifyFrozenOhlcvHash(sim.frozenOhlcv)).valid, true);
  assert.deepEqual(sim.breakevenFeeVsIl, sim.replay.metrics.breakevenFeeVsIl);
  assert.ok(Number.isFinite(sim.breakevenFeeVsIl.requiredAnnualizedFeeAprToBreakEvenPct));
  assert.equal(sim.breakevenFeeVsIl.earnedFeesUsd, sim.replay.metrics.estimatedFeesUsd);
}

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

test("Live SOL/USDC rankings only include pools with binary on-chain fee proof", liveTestOptions, async (t) => {
  const result = await comparePairPools({ pair: "SOL USDC", env });
  assert.ok(result.solanaSlot > 300_000_000);
  assert.ok(result.pools.length >= 2);
  assert.equal(result.pools.filter((pool) => pool.onchain.feeSource === "dex-default").length, 0);
  for (const pool of result.pools) {
    assertVerifiedPool(pool);
    assert.deepEqual([pool.baseMint, pool.quoteMint].sort(), [WSOL_MINT, USDC_MINT].sort());
    assert.doesNotMatch(pool.dexId, /humidifi|solfi|pancakeswap|pumpswap/i);
  }
  for (const pool of result.excludedPools) {
    assert.equal(pool.rpcVerified, false);
    assert.equal(pool.feeRatePct, null);
    assert.equal(pool.rankScore, null);
    assert.equal(pool.baseNetFeeAprPct, null);
    assert.notEqual(pool.feeSource, "dex-default");
    assert.ok(pool.excludedReason);
  }
  const rpc = await inspectDexPoolsOnChain([{ address: WSOL_MINT, dexId: "orca" }], env);
  assert.ok(rpc.slot > 300_000_000);
  const mint = rpc.byAddress.get(WSOL_MINT);
  assert.equal(mint.ownerProgram, SPL_TOKEN_PROGRAM);
  assert.equal(mint.rpcVerified, false);
  assert.equal(mint.feeSource, "unverified-unsupported-program");
  assert.equal(mint.feeRatePct, null);
  assert.equal(mint.protocolCutPct, null);
  assert.equal(mint.lpKeepPct, null);
  t.diagnostic(JSON.stringify({ slot: result.solanaSlot, ranked: result.pools.length, excluded: result.excludedPools.length }));
});

test("Live Orca SOL/USDC replay has reproducible CoinGecko candles and breakeven metrics", liveTestOptions, async (t) => {
  const sim = await simulatePoolPosition({ ...replayOptions, poolAddress: ORCA_SOL_USDC });
  await assertFrozenReplay(sim, 50);
  assert.equal(sim.pool.onchain.ownerProgram, DEX_PROGRAMS.ORCA_WHIRLPOOL);
  assert.ok(sim.calibration);
  t.diagnostic(JSON.stringify({ candles: sim.frozenOhlcv.candleCount, sha256: sim.frozenOhlcv.sha256,
    source: sim.ohlcvSource, calibrationStatus: sim.calibration.status ?? "EVENT_VERIFIED" }));
});

test("Live JUP/SOL replay freezes pool-ratio candles with SOL USD valuation", liveTestOptions, async (t) => {
  const { pools } = await comparePairPools({ pair: "JUP SOL", limit: 3, env });
  assert.ok(pools.length >= 1, "Expected a live fee-verified JUP/SOL pool");
  const [pool] = pools;
  const { baseMint: jupMint } = findPresetPair("JUP SOL");
  assert.deepEqual([pool.baseMint, pool.quoteMint].sort(), [jupMint, WSOL_MINT].sort());
  const sim = await simulatePoolPosition({ ...replayOptions, poolAddress: pool.address, ohlcvToken: jupMint });
  await assertFrozenReplay(sim, 2);
  assert.equal(sim.priceTokenMint, jupMint);
  assert.equal(sim.requiredTokensAtCurrent.quoteMint, WSOL_MINT);
  for (const candle of sim.frozenOhlcv.candles) {
    assert.equal(candle.length, 10);
    const [, ratioOpen, , , ratioClose, , baseOpenUsd, quoteOpenUsd, baseCloseUsd, quoteCloseUsd] = candle;
    assert.ok(quoteOpenUsd > 1);
    assert.ok(quoteCloseUsd > 1);
    assert.equal(quoteOpenUsd, baseOpenUsd / ratioOpen);
    assert.equal(quoteCloseUsd, baseCloseUsd / ratioClose);
  }
  t.diagnostic(JSON.stringify({ poolAddress: pool.address, sha256: sim.frozenOhlcv.sha256,
    candles: sim.frozenOhlcv.candleCount, quoteCloseUsd: sim.frozenOhlcv.candles.at(-1)[9] }));
});

test("Replay blocks a live SPL mint and refuses zero or missing TVL", liveTestOptions, async () => {
  await assert.rejects(simulatePoolPosition({ ...replayOptions, poolAddress: WSOL_MINT }),
    (err) => err instanceof ReplayBlockedError &&
      ["ONCHAIN_FEE_UNVERIFIED", "OHLCV_UNAVAILABLE"].includes(err.code));
  for (const poolTvlUsd of [0, undefined]) {
    assert.throws(() => replayHistoricalOhlcv({ poolTvlUsd, depositUsd: 10_000, feeRatePct: 0.04, protocolCutPct: 13 }),
      /Invalid or missing poolTvlUsd/);
  }
});

test("Live finalized Orca Traded event reconciles every integer fee exactly", liveTestOptions, async (t) => {
  const proof = await calibratePoolFees({ poolAddress: ORCA_SOL_USDC, env });
  assert.equal(proof.verified, true, proof.status ?? proof.reason);
  assert.equal(proof.discoverySource, "coingecko-trade-hint-rpc-verified");
  assert.equal(proof.commitment, "finalized");
  assert.equal(proof.poolAddress, ORCA_SOL_USDC);
  assert.match(proof.signature, /^[1-9A-HJ-NP-Za-km-z]{64,88}$/);
  assert.ok(proof.slot > 300_000_000);
  assert.ok(BigInt(proof.predicted.grossFeeRaw) > 0n);
  assert.ok(BigInt(proof.realized.grossFeeRaw) > 0n);
  assert.equal(proof.exactIntegerMatch, true, JSON.stringify(proof.delta));
  assert.equal(proof.vaultDeltaVerified, true);
  assert.equal(proof.allEventsExactMatch, true);
  assert.equal(proof.allEventsSingleTickStep, true);
  assert.equal(proof.calibrationScope, "fixed-fee-single-tick-step");
  assert.ok(Array.isArray(proof.events) && proof.events.length >= 1);
  assert.equal(proof.delta.grossFeeDeltaRaw, "0");
  assert.equal(proof.delta.lpFeeDeltaRaw, "0");
  assert.equal(proof.delta.protocolFeeDeltaRaw, "0");
  t.diagnostic(JSON.stringify({ signature: proof.signature, slot: proof.slot, delta: proof.delta,
    vaultBalanceCheck: proof.vaultBalanceCheck }));
});

test("Live SOL/USDC head-to-head exports two replayable audit snapshots", liveTestOptions, async (t) => {
  const result = await compareTwoPoolsHeadToHead({ pair: "SOL USDC", ...replayOptions });
  const { poolA, poolB, comparison } = result;
  assert.notEqual(poolA.pool.address, poolB.pool.address);
  for (const sim of [poolA, poolB]) {
    await assertFrozenReplay(sim, 2);
    assert.deepEqual([sim.pool.baseMint, sim.pool.quoteMint].sort(), [WSOL_MINT, USDC_MINT].sort());
    assert.equal(sim.priceTokenMint, WSOL_MINT);
    if (sim.pool.onchain.ownerProgram === DEX_PROGRAMS.ORCA_WHIRLPOOL) {
      assert.equal(sim.calibration?.commitment, "finalized");
      assert.equal(sim.calibration.verified, true);
    }
  }
  assert.ok(Number.isFinite(comparison.netVsHodlDiffUsd));
  assert.ok(Number.isFinite(comparison.breakevenRequiredAprDiffPct));
  const audit = JSON.parse(JSON.stringify(await buildReproducibleAuditBundle(result)));
  assert.equal(audit.schemaVersion, "1.0.0");
  assert.match(audit.generatedAt, /Z$/);
  assert.equal(audit.ownershipDisclosure, result.ownershipDisclosure);
  assert.equal(audit.attribution, "Data provided by CoinGecko");
  assert.deepEqual(audit.comparison, comparison);
  assert.equal(audit.pools.length, 2);
  for (const [index, sim] of [poolA, poolB].entries()) {
    const pool = audit.pools[index];
    assert.equal(pool.onchain.feeSource, "solana-rpc-onchain");
    assert.equal(pool.frozenOhlcv.sha256, sim.frozenOhlcv.sha256);
    assert.equal((await verifyFrozenOhlcvHash(pool.frozenOhlcv)).valid, true);
    assert.deepEqual(pool.breakevenFeeVsIl, sim.breakevenFeeVsIl);
    assert.deepEqual(pool.finalizedTxCalibration, sim.calibration);
    const replayed = replayHistoricalOhlcv({ ...pool.replayInputs, candles: pool.frozenOhlcv.candles });
    assert.deepEqual(replayed.breakevenFeeVsIl, pool.breakevenFeeVsIl);
    assert.equal(replayed.metrics.netVsHodlUsd, pool.netVsHodlUsd);
  }
  assert.match(audit.verification.replayCommand, /verifyFrozenOhlcvHash/);
  assert.match(audit.verification.rpcCommand, /getTransaction/);
  const offline = await verifyAuditBundleOffline(audit);
  assert.equal(offline.offlineIntegrityVerified, true);
  assert.equal(offline.onChainVerified, false);
  assert.equal(offline.bundleSha256, audit.bundleSha256);
  const onChain = await verifyAuditBundleOnChain(audit, env);
  assert.equal(onChain.offlineIntegrityVerified, true);
  assert.equal(onChain.onChainVerified, true);
  assert.equal(onChain.bundleSha256, audit.bundleSha256);
  assert.ok(onChain.pools.some(({ signature }) => signature), "Expected at least one finalized Orca proof to be re-verified");
  t.diagnostic(JSON.stringify(audit.pools.map(({ poolAddress, frozenOhlcv }) => ({ poolAddress, sha256: frozenOhlcv.sha256 }))));
});

test("Worker live routes expose fail-closed replay, finalized fees and reproducible audits", liveTestOptions, async (t) => {
  async function get(path, expectedStatus) {
    const response = await worker.fetch(new Request("https://solyield.test" + path), env);
    const data = await response.json();
    assert.equal(response.status, expectedStatus, path + " · " + (data.code ?? data.error ?? "unexpected status"));
    t.diagnostic(path + " -> HTTP " + response.status);
    return { response, data };
  }

  const { data: health } = await get("/health", 200);
  assert.equal(health.version, SERVICE_VERSION);
  assert.equal(health.failClosed, true);
  assert.match(health.ownershipDisclosure, /not CoinGecko API fields/);

  const { data: blocked } = await get("/api/simulate?pool=" + WSOL_MINT, 422);
  assert.equal(blocked.blocked, true);
  assert.equal(blocked.code, "ONCHAIN_FEE_UNVERIFIED");

  const { data: calibration } = await get("/api/calibrate?pool=" + ORCA_SOL_USDC, 200);
  assert.equal(calibration.verified, true);
  assert.equal(calibration.exactIntegerMatch, true);
  assert.equal(calibration.allEventsSingleTickStep, true);
  assert.equal(calibration.commitment, "finalized");

  const { data: h2h } = await get("/api/head-to-head?pair=SOL%20USDC", 200);
  assert.notEqual(h2h.poolA.pool.address, h2h.poolB.pool.address);
  assertVerifiedPool(h2h.poolA.pool);
  assertVerifiedPool(h2h.poolB.pool);
  assert.ok(h2h.comparison);
  assert.equal(h2h.auditBundle.schemaVersion, "1.0.0");
  assert.equal(h2h.auditBundle.pools.length, 2);

  const { response, data: audit } = await get("/api/audit-export?pool=" + ORCA_SOL_USDC + "&download=1", 200);
  assert.equal(response.headers.get("Content-Disposition"), 'attachment; filename="solyield-audit-simulate.json"');
  assert.equal(audit.schemaVersion, "1.0.0");
  assert.equal(audit.pools.length, 1);
  assert.match(audit.pools[0].frozenOhlcv.sha256, /^[a-f0-9]{64}$/);
  assert.equal((await verifyFrozenOhlcvHash(audit.pools[0].frozenOhlcv)).valid, true);
});
