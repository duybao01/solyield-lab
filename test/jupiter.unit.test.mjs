import test from "node:test";
import assert from "node:assert/strict";
import { fetchLiveJupiterRebalanceQuote } from "../src/jupiter.mjs";
import worker from "../src/worker.mjs";
import { usdToAtomicAmount, validateDecodedPoolMints } from "../src/worker.mjs";
import { validateMegafilterRows } from "../src/coingecko.mjs";

const args = { inputMint: "So11111111111111111111111111111111111111112", outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", amountRaw: "1000" };

test("Jupiter quote rejects invalid mints, amounts, and slippage without fetching", async () => {
  await assert.rejects(fetchLiveJupiterRebalanceQuote({ ...args, inputMint: "invalid" }), { code: "INVALID_MINT" });
  await assert.rejects(fetchLiveJupiterRebalanceQuote({ ...args, amountRaw: "0" }), { code: "INVALID_AMOUNT" });
  await assert.rejects(fetchLiveJupiterRebalanceQuote({ ...args, slippageBps: 5001 }), { code: "INVALID_SLIPPAGE" });
});

test("Jupiter quote rejects redirects, validates quote schema, and converts price impact fraction to bps", async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response(null, { status: 302, headers: { Location: "https://invalid.example" } });
    await assert.rejects(fetchLiveJupiterRebalanceQuote(args), { code: "JUPITER_REDIRECT" });
    globalThis.fetch = async () => Response.json({ inputMint: args.inputMint, outputMint: args.outputMint, inAmount: "1000", outAmount: "995", priceImpactPct: "0.0001", routePlan: [{ swapInfo: { label: "Orca" } }] });
    const quote = await fetchLiveJupiterRebalanceQuote(args);
    assert.equal(quote.priceImpactBps, 1);
    assert.deepEqual(quote.routeLabels, ["Orca"]);
    globalThis.fetch = async () => Response.json({ inAmount: "malformed" });
    await assert.rejects(fetchLiveJupiterRebalanceQuote(args), /schema is invalid/);
  } finally { globalThis.fetch = original; }
});

test("Jupiter quote rejects a valid quote for a different input amount", async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () => Response.json({ inputMint: args.inputMint, outputMint: args.outputMint, inAmount: "999", outAmount: "995", priceImpactPct: "0.0001", routePlan: [] });
    await assert.rejects(fetchLiveJupiterRebalanceQuote(args), (error) =>
      error.code === "JUPITER_AMOUNT_MISMATCH" && error.status === 502);
  } finally { globalThis.fetch = original; }
});

test("Jupiter quote rejects missing or mismatched input and output mints", async () => {
  const original = globalThis.fetch;
  const valid = { inputMint: args.inputMint, outputMint: args.outputMint, inAmount: "1000", outAmount: "995", priceImpactPct: "0.0001", routePlan: [] };
  try {
    for (const quote of [
      { ...valid, inputMint: undefined },
      { ...valid, inputMint: args.outputMint },
      { ...valid, outputMint: undefined },
      { ...valid, outputMint: args.inputMint },
    ]) {
      globalThis.fetch = async () => Response.json(quote);
      await assert.rejects(fetchLiveJupiterRebalanceQuote(args), (error) =>
        error.code === "JUPITER_MINT_MISMATCH" && error.status === 502);
    }
  } finally { globalThis.fetch = original; }
});

test("USD sizing preserves atomic precision above Number safe integer range", () => {
  assert.equal(usdToAtomicAmount(1, 0.0000000001, 9), "10000000000000000000");
  assert.equal(usdToAtomicAmount(0.3, 0.1, 6), "3000000");
  assert.throws(() => usdToAtomicAmount(1, 0, 9), RangeError);
});

test("Jupiter retries the alternate host after throttling", async () => {
  const original = globalThis.fetch;
  const hosts = [];
  try {
    globalThis.fetch = async (url) => {
      hosts.push(new URL(url).host);
      if (hosts.length === 1) return new Response("{}", { status: 429, headers: { "Retry-After": "2" } });
      return Response.json({ inputMint: args.inputMint, outputMint: args.outputMint, inAmount: "1000", outAmount: "995", priceImpactPct: "0.0001", routePlan: [] });
    };
    const quote = await fetchLiveJupiterRebalanceQuote(args);
    assert.equal(hosts.length, 2);
    assert.equal(hosts[0], "lite-api.jup.ag");
    assert.equal(hosts[1], "api.jup.ag");
    assert.equal(quote.outAmount, "995");
  } finally { globalThis.fetch = original; }
});

test("Megafilter rejects malformed upstream rows instead of normalizing placeholders", () => {
  assert.throws(() => validateMegafilterRows([{}]), (error) => error.code === "MEGAFILTER_UNAVAILABLE");
});

test("Megafilter accepts nullable optional metadata while enforcing core pool fields", () => {
  const baseMint = args.inputMint;
  const quoteMint = args.outputMint;
  const included = [
    { type: "token", id: `solana_${baseMint}`, attributes: { address: baseMint, symbol: "SOL" } },
    { type: "token", id: `solana_${quoteMint}`, attributes: { address: quoteMint, symbol: "USDC" } },
  ];
  const row = { attributes: { address: "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE", name: "SOL / USDC",
    reserve_in_usd: "0", volume_usd: { h24: "0" }, fdv_usd: null, market_cap_usd: null, pool_created_at: null, price_change_percentage: null },
    relationships: { base_token: { data: { id: `solana_${baseMint}` } }, quote_token: { data: { id: `solana_${quoteMint}` } } } };
  assert.equal(validateMegafilterRows([row], included).size, 2);
});

test("rebalance mint validation rejects a mismatched quote mint with 422 before Jupiter", () => {
  const pool = { baseMint: args.inputMint, quoteMint: "So11111111111111111111111111111111111111112" };
  const decoded = { tokenMints: [args.inputMint, args.outputMint] };
  assert.throws(() => validateDecodedPoolMints(pool, decoded), (error) => error.status === 422 && error.code === "POOL_MINT_MISMATCH");
});

test("Jupiter cooldown retains the longer Retry-After and Worker validates both new routes", async () => {
  const original = globalThis.fetch;
  try {
    let call = 0;
    globalThis.fetch = async () => new Response("{}", { status: 429, headers: { "Retry-After": ++call === 1 ? "90" : "2" } });
    await assert.rejects(fetchLiveJupiterRebalanceQuote(args), (error) => error.status === 429 && error.retryAfterMs >= 89000);
  } finally { globalThis.fetch = original; }
  for (const path of ["/api/rebalance-quote?pool=invalid&depositUsd=100", "/api/rebalance-quote?pool=Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE&depositUsd=10000001", "/api/megafilter?limit=101"]) {
    assert.equal((await worker.fetch(new Request(`https://solyield.test${path}`), {})).status, 400);
  }
  const missingTier = await worker.fetch(new Request("https://solyield.test/api/megafilter"), {});
  assert.equal(missingTier.status, 503);
  assert.equal((await missingTier.json()).code, "COINGECKO_PRO_REQUIRED");
});
