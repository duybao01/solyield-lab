#!/usr/bin/env node
/**
 * SolYield Lab — Standalone Zero-Dependency Quant CLI for Solana Concentrated LP Planning.
 * Usage:
 *   node bin/solyield-cli.mjs compare "SOL USDC"
 *   node bin/solyield-cli.mjs simulate Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE --deposit=10000 --range=10
 *   node bin/solyield-cli.mjs blink Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE --deposit=10000 --range=10
 */

import { comparePairPools, simulatePoolPosition, buildLpPlanMemoText, buildVerifiedMainnetLpPlanTx } from "../src/engine.mjs";

const env = {
  COINGECKO_API_KEY: process.env.COINGECKO_API_KEY || "",
  COINGECKO_DEMO_API_KEY: process.env.COINGECKO_DEMO_API_KEY || "",
  SOLANA_MAINNET_RPC: process.env.SOLANA_MAINNET_RPC || "https://solana-rpc.publicnode.com",
};

function parseFlags(args) {
  const flags = {};
  const positional = [];
  for (const a of args) {
    if (a.startsWith("--")) {
      const [k, v = "true"] = a.slice(2).split("=");
      flags[k] = v;
    } else {
      positional.push(a);
    }
  }
  return { flags, positional };
}

async function main() {
  const [cmd = "compare", ...rest] = process.argv.slice(2);
  const { flags, positional } = parseFlags(rest);

  if (cmd === "compare") {
    const pair = positional[0] || "SOL USDC";
    const mint = flags.mint || "";
    const out = await comparePairPools({ pair, mint, limit: Number(flags.limit || 6), env });
    console.log(`\n=== SolYield Lab Cross-DEX Comparison: ${out.query} (Solana Slot #${out.solanaSlot}) ===`);
    console.log(`Source: ${out.coingeckoSource} | ${out.attribution}\n`);
    for (const p of out.pools) {
      const tag = p.onchain.feeSource === "solana-rpc-onchain" ? "RPC-DECODED" : "DEX-DEFAULT";
      console.log(
        `${p.name.padEnd(13)} | ${p.onchain.programLabel.padEnd(32)} | TVL $${Math.round(p.reserveUsd).toLocaleString().padStart(11)} | 24h Vol $${Math.round(p.volume24hUsd).toLocaleString().padStart(11)} | Fee ${String(p.onchain.feeRatePct + "%").padStart(6)} (LP ${p.onchain.lpKeepPct}% · ${tag}) | 1x APR ${p.baseNetFeeAprPct.toFixed(1)}% | ${p.address}`
      );
    }
    return;
  }

  if (cmd === "simulate") {
    const pool = positional[0] || "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE";
    const depositUsd = Number(flags.deposit || 10000);
    const rangePct = Number(flags.range || 10);
    const fullRange = flags.full === "true" || flags.full === "1";
    const timeframe = flags.timeframe === "day" ? "day" : "hour";
    const sim = await simulatePoolPosition({ poolAddress: pool, depositUsd, rangePct, fullRange, timeframe, env });
    const m = sim.replay.metrics;
    const a = sim.replay.assumptions;
    console.log(`\n=== SolYield Lab Historical Replay: ${sim.pool.name} (${sim.pool.onchain.programLabel}) ===`);
    console.log(`Pool: ${sim.pool.address} | Slot #${sim.solanaSlot} | ${sim.attribution}`);
    console.log(`Fee Tier: ${a.feeRatePct}% (${sim.pool.onchain.feeSource}) | Protocol Cut: ${a.protocolCutPct}% | Net LP Fee: ${a.netLpFeePct}%`);
    console.log(`Window: ${sim.replay.candleCount} ${timeframe} candles (${sim.replay.spanDays}d) | Time In-Range: ${m.timeInRangePct}%`);
    console.log(`Estimated Net Fees: $${m.estimatedFeesUsd} (${m.annualizedFeeAprPct}% APR; 1x floor $${m.conservativeFeesUsd})`);
    console.log(`Impermanent Loss:   $${m.impermanentLossUsd} (${m.impermanentLossPct}% vs HODL)`);
    console.log(`Net LP vs HODL:     ${m.netVsHodlUsd >= 0 ? "+" : ""}$${m.netVsHodlUsd} (${m.netVsHodlPct >= 0 ? "+" : ""}${m.netVsHodlPct}%) | Risk Grade: ${m.riskGrade} (${m.riskScore}/100)`);
    console.log(`Orderflow LVR:      ${sim.tradeFlow.lvrToxicity} (${sim.tradeFlow.tradeCount} fills, buy share ${sim.tradeFlow.buySharePct}%, whale share ${sim.tradeFlow.whaleVolumeSharePct}%)\n`);
    return;
  }

  if (cmd === "blink") {
    const pool = positional[0] || "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE";
    const depositUsd = Number(flags.deposit || 10000);
    const rangePct = Number(flags.range || 10);
    const sim = await simulatePoolPosition({ poolAddress: pool, depositUsd, rangePct, timeframe: "hour", env });
    const m = sim.replay.metrics;
    const memoText = buildLpPlanMemoText({
      poolName: sim.pool.name,
      poolAddress: sim.pool.address,
      dexLabel: sim.pool.onchain.programLabel.replace(/\s+/g, "_"),
      depositUsd,
      rangeLabel: `+-${rangePct}%`,
      netVsHodlUsd: m.netVsHodlUsd,
      feeAprPct: m.annualizedFeeAprPct,
      riskGrade: m.riskGrade,
    });
    const tx = await buildVerifiedMainnetLpPlanTx({
      feePayerBase58: "vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg",
      memoText,
      simulate: true,
      env,
    });
    console.log(JSON.stringify({ ok: tx.simulation?.err === null, memoText, unitsConsumed: tx.simulation?.unitsConsumed, logs: tx.simulation?.logs }, null, 2));
    return;
  }

  console.error("Unknown command. Use: compare | simulate | blink");
  process.exit(1);
}

main().catch((err) => {
  console.error("Error:", err.message);
  process.exit(1);
});
