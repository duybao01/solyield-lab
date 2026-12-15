# SolYield Lab

Solana CLMM/DLMM LP backtesting and cross-DEX on-chain fee decoding for **Long Tail Hackathon — Trading & Financial Markets**.

[![Live App](https://img.shields.io/badge/Live_App-Cloudflare_Workers-F38020?logo=cloudflare)](https://solyield-lab.tranduybaocloud2026.workers.dev)
[![Watch Demo](https://img.shields.io/badge/Watch_Demo-YouTube-FF0000?logo=youtube)](https://youtu.be/-KfUTv2WJGE)
[![Tests (105/105 passing)](https://img.shields.io/badge/Tests-105%2F105_passing-brightgreen)](https://github.com/duybao01/solyield-lab/actions/workflows/ci.yml)
[![Data by CoinGecko](https://img.shields.io/badge/Data_by-CoinGecko-8DC63F)](https://www.coingecko.com)
![License (MIT)](https://img.shields.io/badge/License-MIT-blue)

## Live Demo Video

[![Watch Live Demo (1:28)](screenshots/v61-01-dashboard.png)](https://youtu.be/-KfUTv2WJGE)

Watch the 1:28 demo at <https://youtu.be/-KfUTv2WJGE>.

## Core Capabilities & On-Chain Proof

| Capability | Evidence or output |
|---|---|
| Historical LP backtesting | Replays up to 168 hourly or 30 daily candles, estimates in-range fees after protocol cuts, and compares terminal LP value with holding the initial token split. |
| Fee vs. impermanent loss (IL) | Reports absolute realized IL, fee coverage, breakeven annualized fee APR and daily volume, and the price-shock bounds where fees cover IL. |
| Cross-DEX fee decoding | Reads Solana mainnet pool accounts for Orca Whirlpool, Raydium CLMM, Meteora DLMM, and Raydium AMM v4. Only fee-verified pools enter replay and ranking. |
| Two-pool comparison | Aligns closed candle timestamps, token orientation, deposit, requested range, and timeframe. Each replay uses its pool's own prices, volume, TVL, decoded fees, and native range constraints. |
| Finalized Orca swap proof | Checks integer gross, LP, and protocol fees against finalized swaps and reconciles both vault balances. Orca audit export requires verified calibration. |
| Reproducible audit | Exports frozen inputs and their SHA-256 hashes, breakeven results, applicable finalized proof, and CLI commands for replay and RPC verification. |
| Rebalance quotes and Solana Actions | Compares Jupiter quote impact with the decoded pool fee. The Blink builds an unsigned SPL Memo transaction. On-chain recording requires wallet signing, submission, and confirmation. |

## Live API Endpoints

The linked GET examples target the deployed Cloudflare Worker.

| Endpoint | Purpose |
|---|---|
| [`/health`](https://solyield-lab.tranduybaocloud2026.workers.dev/health) | Reports the deployed version, build commit, and API tier. |
| `/api/pools` | No Worker route. Use `/api/compare` for pool discovery. |
| `/api/backtest` | No Worker route. Use [`/api/simulate`](https://solyield-lab.tranduybaocloud2026.workers.dev/api/simulate) for single-pool replay. |
| [`/api/compare`](https://solyield-lab.tranduybaocloud2026.workers.dev/api/compare?pair=SOL%20USDC) | Discovers pools by token pair or SPL mint and checks their on-chain fees. |
| [`/api/rebalance-quote`](https://solyield-lab.tranduybaocloud2026.workers.dev/api/rebalance-quote?pool=Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE&depositUsd=100) | Quotes a 50% rebalance leg with Jupiter. Requires `pool` and `depositUsd`. |
| [`/api/megafilter`](https://solyield-lab.tranduybaocloud2026.workers.dev/api/megafilter?minReserveUsd=50000&minVolume24hUsd=25000&limit=12) | Screens Solana pools by reserves and 24-hour volume. Requires a CoinGecko Analyst/Pro key. |
| [`/actions.json`](https://solyield-lab.tranduybaocloud2026.workers.dev/actions.json) | Publishes Solana Actions discovery rules for the LP-plan Blink. |

## Live Screenshots (1440x900)

| Capture | What it shows |
|---|---|
| ![Cross-DEX pool comparator](screenshots/v61-01-dashboard.png) | Cross-DEX pool comparison with decoded mainnet fees and exclusions for unsupported programs. |
| ![Jupiter quote and CoinGecko Megafilter](screenshots/v61-02-live-engine.png) | A Jupiter rebalance quote and CoinGecko's Solana pool screener. |
| ![IL sensitivity, wallet readiness, and Blink verification](screenshots/v61-03-onchain-proof.png) | The five-tier IL sensitivity matrix, wallet readiness, and Blink transaction verification. |

## How CoinGecko API Is Used

*Market and on-chain DEX data provided by [CoinGecko](https://www.coingecko.com).*

`src/coingecko.mjs` uses CoinGecko Analyst/Pro when configured, with CoinGecko Demo and public GeckoTerminal as live data sources. The cache stores resolved responses with a TTL. On HTTP `429`, each provider honors `Retry-After`; retry waits are capped at four seconds and longer backoffs block that provider until its cooldown expires. If real inputs remain unavailable, the replay returns a structured blocked error.

| CoinGecko Endpoint | Used For |
|---|---|
| `GET /api/v3/simple/price` | Live Solana ecosystem spot benchmark strip (`SOL`, `USDC`, `JUP`, `RAY`, `JTO`, `BONK`, `WIF`, `PYTH`) |
| `GET /onchain/search/pools?query={pair}&network=solana&include=base_token,quote_token,dex` | Cross-DEX same-pair pool discovery (Orca, Raydium CLMM, Meteora DLMM, Raydium AMM v4, PancakeSwap v3) |
| `GET /onchain/networks/solana/tokens/{mint}/pools?sort=h24_volume_usd_desc` | Custom SPL mint pool comparison sorted by live 24h volume |
| `GET /onchain/networks/solana/pools/{pool}/ohlcv/{hour\|day}?aggregate=1` | `currency=token` for the pool price ratio and `currency=usd` for USD valuation and volume. Both requests use the same token orientation. |
| `GET /onchain/networks/solana/pools/{pool}/trades` | Live recent swap fills for LVR / adverse selection & whale-flow risk analysis |
| `GET /onchain/pools/megafilter?networks=solana&sort=h24_volume_usd_desc&reserve_in_usd_min=...&h24_volume_usd_min=...&page=1` | CoinGecko Analyst/Pro Solana pool screener (`/api/megafilter`; requires Pro key; no synthetic public fallback) |

The read-only `GET /api/rebalance-quote?pool={POOL}&depositUsd={USD}&slippageBps=50` verifies the pool fee and token decimals from Solana Mainnet, uses CoinGecko's live base token USD price to size a 50% rebalance leg, then fetches a live Jupiter quote (`lite-api.jup.ag`, alternate `api.jup.ag` only for eligible errors). `priceImpactPct` is a fractional price impact, so `0.0001` corresponds to 1 basis point; the endpoint reports its absolute value in bps and compares it with the decoded pool fee. It never submits a transaction. Both new API endpoints return CoinGecko attribution and the ownership disclosure.

Verify the new live calls together with the existing replay suite:

```bash
npm run test:all
curl --fail-with-body -sS 'http://localhost:8787/api/rebalance-quote?pool=Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE&depositUsd=100'
curl --fail-with-body -sS 'http://localhost:8787/api/megafilter?minReserveUsd=50000&minVolume24hUsd=25000&limit=12'
```

Replay joins the two OHLCV feeds by timestamp and freezes ten values per candle as `[timestamp, ratioOpen, ratioHigh, ratioLow, ratioClose, volumeUsd, baseOpenUsd, quoteOpenUsd, baseCloseUsd, quoteCloseUsd]`. It derives both quote USD prices using the respective open and close ratios. Position entry uses the first candle's USD open prices, and LP and HODL valuation use each candle's USD close prices.

The **1x TVL pro-rata** baseline uses `deposit / (TVL + deposit)` for in-range volume. Both displayed fee estimates assume uniform competing depth across total TVL. Tighter competing positions around spot can push actual CLMM or DLMM fees below the baseline. Establishing an active-liquidity floor requires historical tick-array or bin liquidity.

The snapshot SHA-256 covers the UTF-8 bytes of `JSON.stringify(frozenOhlcv.candles)`. The audit also hashes its schema, settings, comparison and pool records with sorted JSON object keys. Offline verification checks those hashes and deterministic replay. RPC verification re-reads the current pool accounts and the mandatory finalized Orca transaction proofs.

---

## How Solana Is Used

`src/solana.mjs` interacts directly with **Solana Mainnet RPC** using standard Web APIs shared by Node.js and Cloudflare Workers:

1. **Live Binary On-Chain DEX Pool Decoding (`getMultipleAccounts`, base64):**
   - **Orca Whirlpool (`whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc`)** decodes live `tickSpacing`, `feeRate` in millionths of the swap amount, and `protocolFeeRate` in basis points of swap fees.
   - **Raydium CLMM (`CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK`)** reads the linked `AmmConfig` for `tradeFeeRate`, `protocolFeeRate`, `fundFeeRate`, and `tickSpacing`. LP fees deduct both the protocol and fund shares.
   - **Meteora DLMM (`LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo`)** snaps concentrated range bounds to discrete bins using on-chain `binStep` and reports the modeled bin count. The base fee percentage is `baseFactor * binStep * 10 ** baseFeePowerFactor / 1e6`. Replay deducts `protocolShare` and models the base fee floor only.
   - **Raydium AMM v4 (`675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8`)** decodes the swap-fee and PnL ratios. Its sweep has one native `Full Range (v2 Constant-Product)` row.
   - Unsupported programs and proprietary AMMs such as `humidifi` appear in the excluded list with a reason and `rpcVerified: false`. Fee-unverified pools cannot enter replay or ranking.
2. **Orca finalized fee calibration** checks fixed-fee swaps that stay within one tick-spacing interval. It verifies exact integer gross, LP and protocol fees for every matching `Traded` event and reconciles both vaults' token balances. If the bounded search finds no match, it returns `CALIBRATION_UNVERIFIED` and blocks audit export.
3. **Read-only wallet LP readiness** derives associated token accounts (ATAs) using each mint's SPL Token or Token-2022 program. It reserves 0.02 SOL by default, including Raydium AMM v4, and 0.155 SOL for Orca Whirlpool and Raydium CLMM to cover tick-array and position rent. Meteora DLMM reserves 0.04189984 SOL per position (up to 70 bins each), 0.05214112 SOL per bin array spanned by the snapped range, and a one-time 0.01 SOL ATA and transaction fee buffer. The array count is `floor(maxBinId / 70) - floor(minBinId / 70) + 1`. If the bin IDs are unavailable, the estimate budgets one more bin array than positions.
4. **Solana Actions / Blinks v2.1.3:** `/actions.json` discovers `/api/actions/lp-plan`, which builds an unsigned, zero-transfer SPL Memo v2 transaction carrying the LP plan. `/api/actions/simulate` asks Mainnet RPC to simulate it. Recording the memo requires wallet signing, submission and confirmation.
5. **Analytical IL matrix** computes shock IL separately from historical replay and caps the modeled concentration fee boost at 4×. `/api/il-matrix` requires `0 < baseAprPct <= 100000` and `1e-6 <= deposit <= 1e12`. Deposit defaults to 10,000. Replay endpoints require `0 < deposit <= 1e12`. The optional `feePct` override on `/api/simulate` and `/api/range-sweep` requires `0 < feePct <= 100`. Head-to-head and audit exports require on-chain fees.

---

## Local Setup & Verification

| Task | Command | Result |
|---|---|---|
| Offline suite | `npm test` | 105/105 offline tests passing. No provider credentials needed. |
| Offline and live suites | `npm run test:all` | Runs the offline suite and live replay integration tests. Live tests require provider access. |
| Local Worker | `npm run dev` | Starts Wrangler for the localhost API examples below. |

Use Node.js 24. The core, CLI and tests use Node's built-in modules. Copy [`.env.example`](.env.example) to `.env` and configure `COINGECKO_API_KEY` or `COINGECKO_DEMO_API_KEY` for provider access. Set `SOLANA_MAINNET_RPC` when you have a dedicated mainnet endpoint.

```bash
git clone https://github.com/duybao01/solyield-lab.git
cd solyield-lab
cp .env.example .env
node --env-file=.env bin/solyield-cli.mjs compare "SOL USDC"
node --env-file=.env bin/solyield-cli.mjs simulate Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE --deposit=10000 --range=10
npm run dev
```

With the Worker running locally, request the analytical matrix with an explicit APR input and deposit.

```bash
curl --fail-with-body -sS 'http://localhost:8787/api/il-matrix?deposit=10000&baseAprPct=28'
```

Run `npm run test:all` with CoinGecko and mainnet RPC access. The integration tests use provider credentials from the process environment when available.

### Deploy to Cloudflare Workers

```bash
npx wrangler secret put COINGECKO_API_KEY
npm run deploy
```

The deploy script requires a clean working tree and injects `BUILD_COMMIT` from `git rev-parse --short=7 HEAD`. Compare that value with `buildCommit` in the deployed Worker's health response.

```bash
git rev-parse --short=7 HEAD
curl --fail-with-body -sS 'https://solyield-lab.tranduybaocloud2026.workers.dev/health'
```

---

## Long Tail Build Scope and Verification

Built from 2026-12-01 for **Long Tail: A CoinGecko API Hackathon on Solana**, Trading & Financial Markets track.

**UI Ownership Disclosure (KIT.md §5).** All LP scores, pool rankings, breakeven fee-vs-IL thresholds, risk grades, and on-chain fee calibrations are computed by SolYield Lab — not CoinGecko API fields. Market & on-chain DEX data provided by CoinGecko.

With `npm run dev` running, request an audit and save it as `audit.json`:

```bash
curl --fail-with-body -sS 'http://localhost:8787/api/audit-export?mode=head-to-head&pair=SOL%20USDC&deposit=10000&rangePct=10&fullRange=0&timeframe=hour&download=1' -o audit.json
```

Run `verification.replayCommand` and `verification.rpcCommand` from that export in the repo root. For a single-pool export, use `mode=simulate&pool=Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE`.

## License

MIT · Built by [TrustLens Labs](https://github.com/duybao01) (`@duybao01_dev`). Market and on-chain DEX data provided by [CoinGecko](https://www.coingecko.com).
