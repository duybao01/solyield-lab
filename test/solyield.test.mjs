import test from "node:test";
import assert from "node:assert/strict";

import {
  computeClmmDepositSplit,
  evaluateClmmAtPrice,
  replayHistoricalOhlcv,
  detectPoolDataIllusions,
  analyzeTradeFlow,
} from "../src/math.mjs";
import {
  decodeBase58,
  encodeBase58,
  isValidSolanaAddress,
  deriveAssociatedTokenAddress,
  inspectDexPoolsOnChain,
  buildVerifiedMainnetLpPlanTx,
} from "../src/solana.mjs";
import { comparePairPools, simulatePoolPosition } from "../src/engine.mjs";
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
  const m = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(m && m[1].length > 500, "Expected inline script in UI HTML");
  assert.doesNotThrow(() => new Function(m[1]), "UI inline JS must parse with zero syntax errors");
});

test("5. Live Solana Mainnet binary DEX decoding reads Orca, Raydium CLMM (+AmmConfig), Meteora DLMM & Raydium AMM v4", async () => {
  const pools = [
    { address: "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE", dexId: "orca" },
    { address: "3ucNos4NbumPLZNWztqGHNFFgkHeRMBQAVemeeomsUxv", dexId: "raydium-clmm" },
    { address: "5rCf1DM8LjKTw4YqhnoLcngyZYeNnQqztScTogYHAS6", dexId: "meteora" },
    { address: "58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2", dexId: "raydium" },
  ];
  const res = await inspectDexPoolsOnChain(pools);
  assert.ok(res.slot > 300_000_000, `Expected live Mainnet slot, got ${res.slot}`);

  const orca = res.byAddress.get(pools[0].address);
  assert.equal(orca.feeSource, "solana-rpc-onchain");
  assert.equal(orca.feeRatePct, 0.04);
  assert.equal(orca.protocolCutPct, 13);

  const rayClmm = res.byAddress.get(pools[1].address);
  assert.equal(rayClmm.feeSource, "solana-rpc-onchain");
  assert.equal(rayClmm.feeRatePct, 0.04);
  assert.equal(rayClmm.protocolCutPct, 16);

  const meteora = res.byAddress.get(pools[2].address);
  assert.equal(meteora.feeSource, "solana-rpc-onchain");
  assert.equal(meteora.feeRatePct, 0.04);
  assert.equal(meteora.binStep, 4);

  const rayAmm = res.byAddress.get(pools[3].address);
  assert.equal(rayAmm.fullRangeNative, true);
  assert.equal(rayAmm.feeRatePct, 0.25);
});

test("6. End-to-end live CoinGecko + Solana RPC Compare, Replay & Mainnet Blink Simulation pass", async () => {
  const cmp = await comparePairPools({ pair: "SOL USDC", limit: 5 });
  assert.ok(cmp.pools.length >= 3, "Expected >=3 live SOL/USDC pools across DEXs");
  assert.equal(cmp.attribution, "Data provided by CoinGecko");

  const sim = await simulatePoolPosition({
    poolAddress: "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",
    depositUsd: 10000,
    rangePct: 10,
    timeframe: "hour",
  });
  assert.ok(sim.replay.candleCount >= 50, `Expected >=50 live hourly candles, got ${sim.replay.candleCount}`);
  assert.equal(sim.rangeSweep168h.rows.length, 4, "Expected 4-width live 168h OHLCV range sweep");
  assert.equal(sim.pool.onchain.feeSource, "solana-rpc-onchain");
  assert.ok(sim.tradeFlow.tradeCount >= 10, "Expected live CoinGecko pool trades");

  const tx = await buildVerifiedMainnetLpPlanTx({
    feePayerBase58: "vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg",
    memoText: "SOLYIELD_LP_V1|pair=SOL/USDC|dex=Orca|dep=$10000|rng=+-10%",
    simulate: true,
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
