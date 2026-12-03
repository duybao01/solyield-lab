# SolYield Lab v6.0 APEX

> **Bloomberg-Grade Solana Concentrated LP Trading Desk, Live 168h CoinGecko Pro OHLCV 4-Range Fee-vs-IL Sweeper (`±5% / ±15% / ±30% / Full`) & Cross-DEX On-Chain Fee Comparator**
> Built for **Long Tail: A CoinGecko API Hackathon on Solana (Track: Trading & Financial Markets)**.

[![SolYield Lab CI](https://github.com/duybao01/solyield-lab/actions/workflows/ci.yml/badge.svg)](https://github.com/duybao01/solyield-lab/actions/workflows/ci.yml)
[![Live Cloudflare Worker](https://img.shields.io/badge/Live_Demo-Cloudflare_Workers-F38020?logo=cloudflare)](https://solyield-lab.tranduybaocloud2026.workers.dev)
[![Try Solana Blink](https://img.shields.io/badge/Solana_Blink-dial.to_Preview-9945FF)](https://dial.to/?action=solana-action:https%3A%2F%2Fsolyield-lab.tranduybaocloud2026.workers.dev%2Fapi%2Factions%2Flp-plan)
[![Demo Video](https://img.shields.io/badge/Video_Demo-YouTube_1080p_%282:41%29-FF0000?logo=youtube)](https://youtu.be/kFtF47LBeow)
[![Solana Mainnet RPC](https://img.shields.io/badge/Solana_Mainnet-On--Chain_DEX_Fee_Decoder-14F195)](https://solyield-lab.tranduybaocloud2026.workers.dev/api/compare?pair=SOL%20USDC)
[![Solana Blinks](https://img.shields.io/badge/Solana_Blinks-v2.1.3_Mainnet_Verified-06b6d4)](https://solyield-lab.tranduybaocloud2026.workers.dev/actions.json)
[![Data by CoinGecko](https://img.shields.io/badge/Data_Provided_By-CoinGecko-8DC63F)](https://www.coingecko.com)

![SolYield Lab v6.0 APEX — Bloomberg Amber-Obsidian CLMM Trading Desk & 168h OHLCV Sweeper](screenshots/solyield-v6-dashboard.png)

**Live Terminal:** https://solyield-lab.tranduybaocloud2026.workers.dev · **Live 168h 4-Range Sweeper API:** `/api/range-sweep` · **Demo Video (1080p):** https://youtu.be/kFtF47LBeow

---

## Why SolYield Lab?

Most Solana LP calculators advertise misleading "200% APR" headlines while ignoring **four real-world trading traps** that wipe out liquidity providers:
1. **Hidden Protocol & Fund Fee Cuts (`10%–16%`)** — Orca Whirlpool (`13%`), Raydium CLMM (`12% protocol + 4% fund = 16%`), and Meteora DLMM (`10%`) skim a protocol cut from swap fees before LPs earn a cent.
2. **Real Out-of-Range Downtime** — Tight `±5%` CLMM ranges earn **`$0`** the moment spot moves outside `[P_min, P_max]`, turning LPs into 100% inventory bags with full concentrated Impermanent Loss (IL).
3. **Adverse Selection / LVR Orderflow Toxicity** — One-sided whale swaps drain LPs even when headline volume looks high.
4. **Virtual / Inflated TVL Illusions** — Newly spun-up scam pools report billions in synthetic TVL with `< 150` daily traders.

**SolYield Lab** solves all four with **verifiable math, real CoinGecko historical OHLCV candles, live Solana Mainnet binary DEX fee decoding, and zero-custody Solana Blinks**:
- **Cross-DEX Pool Comparator:** Compare **Orca Whirlpool**, **Raydium CLMM**, **Meteora DLMM**, and **Raydium AMM v4** side-by-side for `SOL/USDC`, `JUP/SOL`, `JUP/USDC`, `RAY/USDC`, `JTO/SOL`, `BONK/SOL`, `WIF/USDC`, or **any custom Solana SPL mint**.
- **Real-OHLCV Concentrated LP Backtester:** Replays **168 hourly (7D)** or **30 daily (30D)** real CoinGecko candles chronologically, computing exact `% Time In-Range`, real fee income (with transparent `min(4x, sqrt(capEff))` concentration cap AND conservative `1.0x` TVL floor), exact CLMM Impermanent Loss vs HODL, realized volatility (`σ`), max drawdown, breakeven recovery days, and deterministic Risk Grade (`LOW / MODERATE / HIGH / EXTREME`).
- **Interactive Pure-SVG Quant Charts:** Real OHLCV Price Replay with shaded `[P_min, P_max]` active band + red out-of-range `$0`-fee markers, alongside a 31-point Concentrated IL vs Net Fee Payoff Curve (`-50%` to `+100%` price shocks).
- **Orderflow Toxicity (LVR) Monitor:** Inspects live CoinGecko `/trades` fills for buy/sell imbalance, whale swap share (`>= $10k`), and median/P90 fill sizes.
- **One-Click JSON & CSV Risk Report Export** + **Zero-Dependency CLI (`bin/solyield-cli.mjs`)**.

---

## Live Screenshots

### 1. Cross-DEX Pool Comparator (Live Solana Mainnet On-Chain Fee Decoding + Proprietary AMM Guard)
![SolYield Lab Cross-DEX Pool Comparator](screenshots/01-solyield-comparator.png)

### 2. Concentrated LP Real-OHLCV Historical Backtester, Payoff Curve & LVR Orderflow Monitor
![SolYield Lab Backtester & Payoff Curve](screenshots/02-solyield-backtester.png)

### 3. Read-Only Ed25519 ATA Wallet LP Readiness & Verified Solana Mainnet Blinks v2.1.3 Attestation
![SolYield Lab Wallet Readiness & Solana Blinks](screenshots/03-solyield-wallet-blinks.png)

---

## How CoinGecko API Is Used

*Market and on-chain DEX data provided by [CoinGecko](https://www.coingecko.com).*

`src/coingecko.mjs` runs live on **CoinGecko Analyst/Pro API (`x-cg-pro-api-key`, 500 RPM)** with Demo API and zero-key local fallback + edge TTL caching:

| CoinGecko Endpoint | Used For |
|---|---|
| `GET /api/v3/simple/price` | Live Solana ecosystem spot benchmark strip (`SOL`, `USDC`, `JUP`, `RAY`, `JTO`, `BONK`, `WIF`, `PYTH`) |
| `GET /onchain/search/pools?query={pair}&network=solana&include=base_token,quote_token,dex` | Cross-DEX same-pair pool discovery (Orca, Raydium CLMM, Meteora DLMM, Raydium AMM v4, PancakeSwap v3) |
| `GET /onchain/networks/solana/tokens/{mint}/pools?sort=h24_volume_usd_desc` | Custom SPL mint pool comparison sorted by live 24h volume |
| `GET /onchain/networks/solana/pools/{pool}/ohlcv/{hour\|day}?aggregate=1&currency=usd` | Real historical 7D (168h) & 30D daily pool candles for zero-survivorship-bias LP replay |
| `GET /onchain/networks/solana/pools/{pool}/trades` | Live recent swap fills for LVR / adverse selection & whale-flow risk analysis |

---

## How Solana Is Used

`src/solana.mjs` interacts directly with **Solana Mainnet RPC** using pure standard Web APIs (zero native addons; runs identically on Node 24 and Cloudflare Workers):

1. **Live Binary On-Chain DEX Pool Decoding (`getMultipleAccounts`, base64):**
   - **Orca Whirlpool (`whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc`):** Decodes live `tickSpacing`, exact `feeRate` (`1e-6`), and `protocolFeeRate` (`13%` protocol cut → `87%` LP keep).
   - **Raydium CLMM (`CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK`):** Extracts linked `ammConfig` pubkey from PoolState bytes `[9..41]`, batches a second RPC read on `AmmConfig`, and decodes exact `tradeFeeRate`, `protocolFeeRate`, `fundFeeRate` (`12% + 4% = 16%` cut → `84%` LP keep), and `tickSpacing`.
   - **Meteora DLMM (`LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo`):** Decodes `baseFactor`, `binStep`, exact `baseFee = baseFactor * binStep / 1e6`, and `protocolShare` (`10%` cut → `90%` LP keep).
   - **Raydium AMM v4 (`675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8`):** Verifies constant-product program owner (`0.25%` fee, `12%` protocol cut, Full-Range mode).
2. **Read-Only Solana Wallet LP Readiness (`getBalance` + `getTokenAccountsByOwner`):**
   - Checks any public Solana address's live native `SOL` + SPL token balances against the exact `Base / Quote` deposit split required for your chosen `[P_min, P_max]` CLMM range (zero wallet connect or custody needed).
3. **Spec-Compliant Solana Actions / Blinks v2.1.3 (`/actions.json`, `/api/actions/lp-plan`, `/api/actions/simulate`):**
   - Pure-JS legacy Solana transaction serializer invoking **SPL Memo Program v2 (`MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr`)** to record an immutable `SOLYIELD_LP_V1|...` risk attestation on Solana Mainnet (zero SOL transfer), verified live via Mainnet `simulateTransaction` (`err: null`).

---

## Quick Start (Run Locally in 30 Seconds)

**Requirements:** Node.js `>= 20` (tested on Node `24.x`). Zero `npm install` required for core math, CLI, or tests!

```bash
git clone https://github.com/duybao01/solyield-lab.git
cd solyield-lab
cp .env.example .env
# Optional: paste your CoinGecko Hackathon Analyst API key (https://tally.so/r/4arjxO) into .env

# 1. Run full unit + live CoinGecko & Solana Mainnet RPC integration test suite
node --test test/solyield.test.mjs

# 2. Compare live SOL/USDC pools across Orca, Raydium CLMM, Meteora DLMM & Raydium AMM
node bin/solyield-cli.mjs compare "SOL USDC"

# 3. Backtest a $10,000 ±10% CLMM position on Orca SOL/USDC over 168 real hourly candles
node bin/solyield-cli.mjs simulate Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE --deposit=10000 --range=10

# 4. Build & verify a Solana Mainnet SPL Memo v2 LP Risk Plan Blink via simulateTransaction
node bin/solyield-cli.mjs blink Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE --deposit=10000 --range=10
```

### Deploy to Cloudflare Workers

```bash
npx wrangler secret put COINGECKO_API_KEY
npx wrangler deploy
```

---

## License

MIT · Built by [TrustLens Labs](https://github.com/duybao01) (`@duybao01_dev`). Market and on-chain DEX data provided by [CoinGecko](https://www.coingecko.com).
