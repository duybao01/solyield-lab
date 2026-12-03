/**
 * SolYield Lab — Institutional Quant Web Console (Pure HTML/CSS/SVG/JS, Zero CDN Dependencies).
 * All event handlers use delegated addEventListener + data-* attributes (zero inline onclick quotes).
 */

export function renderHomeHtml({ origin = "", apiTier = "coingecko-pro" } = {}) {
  const tierLabel =
    apiTier === "coingecko-pro"
      ? "CoinGecko Analyst Pro (500 RPM)"
      : apiTier === "coingecko-demo"
        ? "CoinGecko Demo API"
        : "CoinGecko Public Fallback";

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>SolYield Lab v6.0 APEX — Bloomberg-Grade Solana CLMM Desk &amp; 168h CoinGecko OHLCV Sweeper</title>
  <link rel="icon" type="image/svg+xml" href="/icon.svg" />
  <style>
    :root {
      --bg: #07080b;
      --panel: #0e1015;
      --panel-2: #14171f;
      --border: #242936;
      --text: #f3f4f6;
      --muted: #9ca3af;
      --emerald: #10b981;
      --emerald-dim: rgba(16, 185, 129, 0.14);
      --cyan: #f59e0b;
      --cyan-dim: rgba(245, 158, 11, 0.15);
      --amber: #fbbf24;
      --amber-dim: rgba(251, 191, 36, 0.16);
      --rose: #f43f5e;
      --rose-dim: rgba(244, 63, 94, 0.15);
      --violet: #fb923c;
      --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      --sans: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      background: radial-gradient(circle at 82% 0%, rgba(245,158,11,0.14) 0%, transparent 42%), #07080b;
      background-color: #07080b;
      color: var(--text);
      font-family: var(--sans);
      line-height: 1.48;
      min-height: 100vh;
      font-variant-numeric: tabular-nums;
    }
    .wrap { max-width: 1360px; margin: 0 auto; padding: 18px 20px 44px; }
    .topbar {
      display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
      gap: 12px; padding-bottom: 14px; border-bottom: 2px solid rgba(245,158,11,0.45);
    }
    .brand { display: flex; align-items: center; gap: 12px; }
    .logo {
      width: 40px; height: 40px; border-radius: 9px;
      background: linear-gradient(135deg, #f59e0b, #d97706);
      display: grid; place-items: center; font-weight: 900; color: #090a0d; font-size: 16px; font-family: var(--mono);
      box-shadow: 0 0 22px rgba(245,158,11,0.32);
    }
    .brand h1 { margin: 0; font-size: 20px; letter-spacing: -0.02em; display: flex; align-items: center; gap: 8px; }
    .brand .sub { font-size: 12px; color: var(--muted); }
    .badges { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    .pill {
      display: inline-flex; align-items: center; gap: 6px; padding: 5px 10px;
      border-radius: 6px; font-size: 11.5px; font-weight: 700; font-family: var(--mono);
      border: 1px solid var(--border); background: var(--panel); color: var(--text);
    }
    .pill.green { border-color: rgba(16,185,129,0.45); background: var(--emerald-dim); color: #6ee7b7; }
    .pill.cyan { border-color: rgba(245,158,11,0.5); background: var(--cyan-dim); color: #fcd34d; }
    .pill.amber { border-color: rgba(251,191,36,0.5); background: var(--amber-dim); color: #fde68a; }
    .pill.rose { border-color: rgba(244,63,94,0.45); background: var(--rose-dim); color: #fda4af; }
    .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--emerald); }

    .ticker {
      display: flex; flex-wrap: wrap; gap: 8px; margin: 14px 0;
      padding: 10px 14px; background: #0b0d12; border: 1px solid var(--border); border-left: 3px solid #f59e0b; border-radius: 8px;
      align-items: center; justify-content: space-between;
    }
    .ticker-items { display: flex; flex-wrap: wrap; gap: 14px; font-family: var(--mono); font-size: 12.5px; }
    .tk { display: inline-flex; gap: 6px; align-items: baseline; }
    .tk b { color: #fef3c7; }
    .up { color: var(--emerald); }
    .dn { color: var(--rose); }
    .cg-attr { font-size: 11.5px; color: #f59e0b; text-decoration: none; font-weight: 700; font-family: var(--mono); }

    .card {
      background: var(--panel); border: 1px solid var(--border); border-radius: 10px;
      padding: 16px 18px; margin-bottom: 16px;
      box-shadow: 0 8px 26px rgba(0,0,0,0.34);
    }
    .card-hd {
      display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
      gap: 10px; margin-bottom: 12px;
    }
    .card-hd h2 { margin: 0; font-size: 15.5px; letter-spacing: -0.01em; color: #fef3c7; }
    .card-hd .hint { font-size: 12px; color: var(--muted); }

    .pair-bar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; justify-content: space-between; }
    .pair-btns { display: flex; flex-wrap: wrap; gap: 6px; }
    .btn {
      appearance: none; border: 1px solid var(--border); background: var(--panel-2);
      color: var(--text); padding: 7px 12px; border-radius: 7px; font-size: 12px; font-family: var(--mono);
      font-weight: 700; cursor: pointer; transition: all 0.15s ease;
    }
    .btn:hover { border-color: #f59e0b; color: #fef3c7; }
    .btn.active, .btn.primary {
      background: linear-gradient(135deg, #f59e0b, #d97706);
      border-color: #f59e0b; color: #090a0d;
    }
    .btn.secondary { border-color: rgba(245,158,11,0.45); color: #fcd34d; background: rgba(245,158,11,0.08); }
    .btn.sm { padding: 5px 9px; font-size: 11.5px; }

    .input-group { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
    input, select {
      background: #07080b; border: 1px solid var(--border); color: var(--text);
      padding: 7px 10px; border-radius: 7px; font-size: 12.5px; font-family: var(--mono);
    }
    input:focus, select:focus { outline: none; border-color: #f59e0b; }
    label.fld { display: flex; flex-direction: column; gap: 4px; font-size: 11.5px; color: var(--muted); font-weight: 600; }

    .table-wrap { overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
    th {
      text-align: left; padding: 9px 10px; color: var(--muted); font-weight: 600;
      border-bottom: 1px solid var(--border); font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em;
    }
    td { padding: 10px 10px; border-bottom: 1px solid rgba(30,45,71,0.55); vertical-align: middle; }
    tr.selected-row { background: rgba(16, 185, 129, 0.09); }
    tr:hover { background: rgba(34, 211, 238, 0.05); }
    .mono { font-family: var(--mono); }
    .num { text-align: right; font-family: var(--mono); font-variant-numeric: tabular-nums; }

    .controls-grid {
      display: grid; grid-template-columns: repeat(auto-fit, minmax(165px, 1fr));
      gap: 12px; align-items: end; padding: 12px; background: #0a1120;
      border: 1px solid var(--border); border-radius: 11px; margin-bottom: 14px;
    }

    .kpi-grid {
      display: grid; grid-template-columns: repeat(auto-fit, minmax(195px, 1fr));
      gap: 10px; margin-bottom: 14px;
    }
    .kpi {
      background: var(--panel-2); border: 1px solid var(--border); border-radius: 11px;
      padding: 12px 13px;
    }
    .kpi .k-label { font-size: 11px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; font-weight: 600; }
    .kpi .k-val { font-size: 20px; font-weight: 800; font-family: var(--mono); margin: 4px 0 3px; }
    .kpi .k-sub { font-size: 11.5px; color: var(--muted); }

    .charts-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin-bottom: 14px; }
    @media (max-width: 960px) { .charts-grid { grid-template-columns: 1fr; } }
    .chart-box {
      background: #0a1120; border: 1px solid var(--border); border-radius: 12px; padding: 12px 14px;
    }
    .chart-title {
      display: flex; justify-content: space-between; align-items: center; gap: 8px;
      font-size: 13px; font-weight: 700; margin-bottom: 8px;
    }
    .legend { display: flex; gap: 10px; font-size: 11px; color: var(--muted); flex-wrap: wrap; }
    .leg-item { display: inline-flex; align-items: center; gap: 4px; }
    .sw { width: 10px; height: 3px; border-radius: 2px; display: inline-block; }

    .two-col { display: grid; grid-template-columns: 1.1fr 0.9fr; gap: 14px; }
    @media (max-width: 960px) { .two-col { grid-template-columns: 1fr; } }

    .warn-list { margin: 8px 0 0; padding-left: 18px; font-size: 12.5px; color: #fcd34d; }
    .warn-list li { margin-bottom: 4px; }
    .formula-box {
      margin-top: 10px; padding: 10px 12px; background: #080f1d; border: 1px dashed var(--border);
      border-radius: 9px; font-family: var(--mono); font-size: 11.5px; color: #cbd5e1;
      overflow-x: auto;
    }
    .log-box {
      margin-top: 10px; padding: 10px 12px; background: #060b14; border: 1px solid var(--border);
      border-radius: 9px; font-family: var(--mono); font-size: 11.5px; color: #6ee7b7;
      white-space: pre-wrap; word-break: break-all; max-height: 200px; overflow-y: auto;
    }
    .footer {
      margin-top: 22px; padding-top: 14px; border-top: 1px solid var(--border);
      display: flex; flex-wrap: wrap; justify-content: space-between; gap: 10px;
      font-size: 12px; color: var(--muted);
    }
    .footer a { color: var(--cyan); text-decoration: none; }
  </style>
</head>
<body>
  <div class="wrap">
    <header class="topbar">
      <div class="brand">
        <div class="logo">SY</div>
        <div>
          <h1>SolYield Lab <span class="pill amber">v6.0 APEX · TRADING DESK</span></h1>
          <div class="sub">Bloomberg-Grade Solana CLMM Position Desk · Live 168h CoinGecko Pro OHLCV Sweeper · On-Chain RPC Fee Decoder</div>
        </div>
      </div>
      <div class="badges">
        <a class="pill green" href="https://www.coingecko.com/en/api" target="_blank" rel="noopener" style="text-decoration:none"><span class="dot"></span> Powered by CoinGecko API (${tierLabel}) ↗</a>
        <span class="pill cyan" id="rpc-slot-badge">Solana Mainnet RPC: Syncing...</span>
        <button class="btn sm primary" id="btn-connect-wallet">Connect Phantom / Solflare</button>
      </div>
    </header>

    <div class="ticker">
      <div class="ticker-items" id="benchmark-strip">Loading live Solana ecosystem prices from CoinGecko...</div>
      <a class="cg-attr" href="https://www.coingecko.com" target="_blank" rel="noopener">Data provided by CoinGecko ↗</a>
    </div>

    <!-- Section 1: Cross-DEX Pool Comparator -->
    <section class="card" id="compare-section">
      <div class="card-hd">
        <div>
          <h2>1. Cross-DEX Solana Pool Comparator (Orca Whirlpool · Raydium CLMM · Meteora DLMM · Raydium AMM)</h2>
          <div class="hint">Compares live CoinGecko volume/TVL with REAL fee tiers, protocol cuts & tick/bin spacing decoded directly from Solana Mainnet pool accounts.</div>
        </div>
        <div class="input-group">
          <input id="custom-mint-input" type="text" placeholder="Paste any Solana SPL mint..." style="width:260px" />
          <button class="btn secondary" id="btn-search-mint">Scan Mint</button>
        </div>
      </div>

      <div class="pair-bar" style="margin-bottom:12px">
        <div class="pair-btns" id="preset-pair-btns">
          <button class="btn active" data-pair="SOL USDC">SOL / USDC</button>
          <button class="btn" data-pair="JUP SOL">JUP / SOL</button>
          <button class="btn" data-pair="JUP USDC">JUP / USDC</button>
          <button class="btn" data-pair="RAY USDC">RAY / USDC</button>
          <button class="btn" data-pair="JTO SOL">JTO / SOL</button>
          <button class="btn" data-pair="BONK SOL">BONK / SOL</button>
          <button class="btn" data-pair="WIF USDC">WIF / USDC</button>
        </div>
        <span class="pill" id="compare-meta">Loading pools...</span>
      </div>

      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Pool & Verified DEX Program</th>
              <th class="num">Pool TVL</th>
              <th class="num">24h Volume</th>
              <th class="num">Turnover</th>
              <th>On-Chain Fee & LP Keep</th>
              <th class="num">Base Fee APR (1x)</th>
              <th>Risk Sanity</th>
              <th class="num">Action</th>
            </tr>
          </thead>
          <tbody id="pool-table-body">
            <tr><td colspan="8" style="color:var(--muted);padding:18px">Querying CoinGecko On-Chain pools & decoding Solana Mainnet binary pool state...</td></tr>
          </tbody>
        </table>
      </div>
    </section>

    <!-- Section 2: Concentrated LP Backtester & Payoff Simulator -->
    <section class="card" id="sim-section">
      <div class="card-hd">
        <div>
          <h2 id="sim-heading">2. Concentrated LP Historical Backtester & Impermanent Loss Simulator</h2>
          <div class="hint" id="sim-subtitle">Replays real CoinGecko pool OHLCV candles hour-by-hour with exact CLMM math, protocol fee cuts & range-out downtime.</div>
        </div>
        <div class="input-group">
          <button class="btn sm secondary" id="btn-export-json">Export JSON Report</button>
          <button class="btn sm secondary" id="btn-export-csv">Export CSV Candles</button>
        </div>
      </div>

      <div class="controls-grid">
        <label class="fld">Deposit Capital (USD)
          <input id="inp-deposit" type="number" min="100" step="500" value="10000" />
        </label>
        <label class="fld">Price Range Width (±%)
          <select id="inp-range">
            <option value="5">±5% Tight Active</option>
            <option value="10" selected>±10% Balanced CLMM</option>
            <option value="20">±20% Wide Swing</option>
            <option value="35">±35% Defensive</option>
            <option value="FULL">Full Range (Constant-Product)</option>
          </select>
        </label>
        <label class="fld">Historical Replay Window
          <select id="inp-timeframe">
            <option value="hour" selected>7 Days (168 Hourly Candles)</option>
            <option value="day">30 Days (Daily Candles)</option>
          </select>
        </label>
        <label class="fld">Fee Tier Override % (blank = On-Chain RPC)
          <input id="inp-fee-override" type="number" step="0.01" min="0.01" max="5" placeholder="Auto (RPC Decoded)" />
        </label>
        <button class="btn primary" id="btn-run-sim" style="height:36px">Run Historical Backtest</button>
      </div>

      <div class="kpi-grid" id="kpi-grid">
        <div class="kpi"><div class="k-label">Net LP vs HODL Alpha</div><div class="k-val">—</div><div class="k-sub">Running replay...</div></div>
        <div class="kpi"><div class="k-label">Estimated Net Fees</div><div class="k-val">—</div><div class="k-sub">After protocol fee cut</div></div>
        <div class="kpi"><div class="k-label">Impermanent Loss</div><div class="k-val">—</div><div class="k-sub">vs holding initial split</div></div>
        <div class="kpi"><div class="k-label">Time In-Range</div><div class="k-val">—</div><div class="k-sub">Active fee-earning candles</div></div>
        <div class="kpi"><div class="k-label">Current Deposit Split</div><div class="k-val">—</div><div class="k-sub">Capital efficiency</div></div>
        <div class="kpi"><div class="k-label">Volatility & Risk Grade</div><div class="k-val">—</div><div class="k-sub">Realized ann. vol</div></div>
      </div>

      <div class="charts-grid">
        <div class="chart-box">
          <div class="chart-title">
            <span>Real CoinGecko OHLCV Price Replay & Active Range Band</span>
            <div class="legend">
              <span class="leg-item"><span class="sw" style="background:#22d3ee"></span>Spot Close</span>
              <span class="leg-item"><span class="sw" style="background:#10b981;height:8px;opacity:0.4"></span>In-Range Band</span>
              <span class="leg-item"><span class="sw" style="background:#f43f5e"></span>Out-of-Range ($0 Fee)</span>
            </div>
          </div>
          <div id="chart-ohlcv" style="width:100%;min-height:230px"></div>
        </div>
        <div class="chart-box">
          <div class="chart-title">
            <span>Concentrated IL vs Net Fee Payoff Curve (-50% to +100% Shock)</span>
            <div class="legend">
              <span class="leg-item"><span class="sw" style="background:#10b981"></span>LP + Fees</span>
              <span class="leg-item"><span class="sw" style="background:#f59e0b"></span>LP (0 Fees)</span>
              <span class="leg-item"><span class="sw" style="background:#22d3ee"></span>50/50 HODL</span>
            </div>
          </div>
          <div id="chart-payoff" style="width:100%;min-height:230px"></div>
        </div>
      </div>

      <div class="two-col">
        <div class="chart-box">
          <div class="chart-title">
            <span>Live Orderflow Toxicity (LVR) from CoinGecko Pool Trades</span>
            <span class="pill" id="lvr-badge">Analyzing...</span>
          </div>
          <div id="tradeflow-summary" style="font-size:12.5px;color:var(--muted)">Loading recent swap fills...</div>
        </div>
        <div class="chart-box">
          <div class="chart-title">
            <span>Risk Audit & Transparent Assumptions</span>
            <span class="pill" id="risk-pill">Checking...</span>
          </div>
          <ul class="warn-list" id="warn-list"><li>Running risk checks...</li></ul>
          <div class="formula-box" id="formula-box">Formula details load with simulation...</div>
        </div>
      </div>

      <div class="chart-box" style="margin-top:14px;border-color:rgba(245,158,11,0.45)">
        <div class="chart-title">
          <span>★ Live 168-Hour CoinGecko Pro OHLCV 4-Range Fee-vs-IL Sweeper (±5% · ±15% · ±30% · Full Range)</span>
          <span class="pill amber" id="sweep-optimal-badge">Optimal Range: Computing...</span>
        </div>
        <div id="sweep-svg" style="margin-bottom:10px"></div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>CLMM Width</th><th class="num">Time In-Range</th><th class="num">168h Net Fees</th><th class="num">168h IL Impact</th><th class="num">Net vs HODL Alpha</th><th class="num">Ann. Fee APR</th><th>Verdict</th></tr></thead>
            <tbody id="sweep-body"><tr><td colspan="7" style="color:var(--muted)">Sweeping live 168-hour CoinGecko OHLCV candles across 4 CLMM widths...</td></tr></tbody>
          </table>
        </div>
      </div>

      <div class="chart-box" style="margin-top:14px">
        <div class="chart-title">
          <span>5-Tier CLMM Capital Efficiency &amp; Impermanent Loss Sensitivity Matrix</span>
          <span class="pill green">Click Any Row to Apply Range Live</span>
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Range Tier</th><th class="num">Capital Efficiency</th><th class="num">Est. In-Range APR</th><th class="num">Est. Daily Fees</th><th class="num">-20% Shock IL</th><th>Rebalance Risk</th><th class="num">Apply</th></tr></thead>
            <tbody id="il-matrix-body"><tr><td colspan="7" style="color:var(--muted)">Computing 5-tier CLMM efficiency matrix...</td></tr></tbody>
          </table>
        </div>
      </div>
    </section>

    <!-- Section 3: Wallet Readiness + Executable Solana Blink -->
    <section class="card" id="actions-section">
      <div class="card-hd">
        <div>
          <h2>3. Read-Only Solana Wallet LP Readiness & On-Chain Solana Blink Attestation</h2>
          <div class="hint">Zero wallet connection or custody required. Inspect exact SPL balances against your CLMM split, or verify a Mainnet SPL Memo v2 LP risk commitment via Solana Blinks v2.1.3.</div>
        </div>
      </div>
      <div class="two-col">
        <div class="chart-box">
          <div class="chart-title">
            <span>Solana Mainnet Wallet LP Deposit Split Check (Read-Only)</span>
            <button class="btn sm secondary" id="btn-sample-wallet">Use Sample Treasury</button>
          </div>
          <div class="input-group" style="margin-bottom:10px">
            <input id="inp-wallet" type="text" placeholder="Paste any public Solana address..." style="flex:1;min-width:220px" />
            <button class="btn primary" id="btn-check-wallet">Check Balances</button>
          </div>
          <div id="wallet-result" style="font-size:12.5px;color:var(--muted)">Enter any public Solana address to compare live SOL + SPL balances against the exact Base/Quote tokens required for your simulated range.</div>
        </div>
        <div class="chart-box">
          <div class="chart-title">
            <span>Solana Actions / Blinks v2.1.3 — On-Chain Risk Plan Memo</span>
            <button class="btn sm primary" id="btn-verify-blink">Simulate Mainnet TX</button>
          </div>
          <div style="font-size:12.5px;color:var(--muted);margin-bottom:8px">
            Builds a zero-SOL-transfer SPL Memo v2 (<code>MemoSq4gq...</code>) transaction recording your audited pool, fee tier, range & net alpha on Solana Mainnet, and verifies it via live RPC <code>simulateTransaction</code>.
          </div>
          <div class="log-box" id="blink-output">Click "Simulate Mainnet TX" to build & simulate the live Solana Blink attestation for the active pool...</div>
        </div>
      </div>
    </section>

    <footer class="footer">
      <div><strong>SolYield Lab</strong> · Built for Long Tail: A CoinGecko API Hackathon on Solana (Track: Trading & Financial Markets) · <a href="https://github.com/duybao01/solyield-lab" target="_blank" rel="noopener">GitHub Repo</a> · <a href="/actions.json" target="_blank" rel="noopener">actions.json</a></div>
      <div>Market & on-chain DEX data provided by <a href="https://www.coingecko.com" target="_blank" rel="noopener">CoinGecko</a> · Live pool fees decoded from Solana Mainnet RPC</div>
    </footer>
  </div>

  <script>
    (function () {
      const state = {
        pair: "SOL USDC",
        mint: "",
        pools: [],
        selectedPool: null,
        lastSim: null,
      };

      const $ = (id) => document.getElementById(id);

      function fmtUsd(v, digits = 2) {
        const n = Number(v) || 0;
        const abs = Math.abs(n);
        const sign = n < 0 ? "-" : "";
        if (abs >= 1e9) return sign + "$" + (abs / 1e9).toFixed(2) + "B";
        if (abs >= 1e6) return sign + "$" + (abs / 1e6).toFixed(2) + "M";
        if (abs >= 1e4) return sign + "$" + Math.round(abs).toLocaleString("en-US");
        return sign + "$" + abs.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
      }

      function fmtPrice(p) {
        const n = Number(p) || 0;
        if (n === 0) return "$0";
        if (n < 0.0001) return "$" + n.toExponential(3);
        if (n < 0.01) return "$" + n.toFixed(6);
        if (n < 1) return "$" + n.toFixed(4);
        if (n < 100) return "$" + n.toFixed(3);
        return "$" + n.toFixed(2);
      }

      function esc(s) {
        return String(s ?? "")
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")
          .replace(/"/g, "&quot;");
      }

      async function loadBenchmarks() {
        try {
          const r = await fetch("/api/benchmarks");
          const d = await r.json();
          if (!Array.isArray(d.items)) return;
          $("benchmark-strip").innerHTML = d.items
            .map((it) => {
              const cls = it.change24hPct >= 0 ? "up" : "dn";
              const sign = it.change24hPct >= 0 ? "+" : "";
              return '<span class="tk"><b>' + esc(it.symbol) + "</b> " + fmtPrice(it.priceUsd) + ' <span class="' + cls + '">' + sign + it.change24hPct.toFixed(1) + "%</span></span>";
            })
            .join("");
        } catch {
          $("benchmark-strip").textContent = "Benchmark ticker temporarily unavailable.";
        }
      }

      function renderPoolTable() {
        const tbody = $("pool-table-body");
        if (!state.pools.length) {
          tbody.innerHTML = '<tr><td colspan="8" style="color:var(--amber);padding:16px">No active Solana DEX pools found for this query.</td></tr>';
          return;
        }
        tbody.innerHTML = state.pools
          .map((p, idx) => {
            const selected = state.selectedPool && state.selectedPool.address === p.address;
            const rpcTag = p.onchain.feeSource === "solana-rpc-onchain"
              ? '<span class="pill green" style="padding:2px 7px;font-size:10.5px">RPC DECODED</span>'
              : '<span class="pill" style="padding:2px 7px;font-size:10.5px">DEX DEFAULT</span>';
            const spacingInfo = p.onchain.tickSpacing
              ? "tick " + p.onchain.tickSpacing
              : p.onchain.binStep
                ? "bin " + p.onchain.binStep + "bps"
                : p.onchain.fullRangeNative
                  ? "Full-Range AMM"
                  : "CLMM";
            const isProp = p.sanity.flags.some((f) => f.includes("PROPRIETARY"));
            const sanityBadge = p.sanity.trustworthy
              ? '<span class="pill green" style="padding:2px 7px;font-size:10.5px">PUBLIC LP</span>'
              : isProp
                ? '<span class="pill amber" style="padding:2px 7px;font-size:10.5px" title="' + esc(p.sanity.flags.join(" | ")) + '">PROP AMM</span>'
                : '<span class="pill rose" style="padding:2px 7px;font-size:10.5px" title="' + esc(p.sanity.flags.join(" | ")) + '">FLAGGED</span>';
            const recTag = idx === 0 ? ' <span class="pill cyan" style="padding:1px 6px;font-size:10px">TOP VOL</span>' : "";

            return (
              '<tr class="' + (selected ? "selected-row" : "") + '">' +
              '<td><div><strong>' + esc(p.name) + "</strong>" + recTag + '</div><div style="font-size:11px;color:var(--muted)">' + esc(p.onchain.programLabel) + " · <span class=mono>" + esc(p.address.slice(0, 6) + "…" + p.address.slice(-4)) + "</span></div></td>" +
              '<td class="num">' + fmtUsd(p.reserveUsd, 0) + "</td>" +
              '<td class="num">' + fmtUsd(p.volume24hUsd, 0) + "</td>" +
              '<td class="num">' + p.turnoverRatio24h.toFixed(2) + "x</td>" +
              '<td><div class="mono"><strong>' + p.onchain.feeRatePct + '%</strong> <span style="color:var(--muted)">(LP ' + p.onchain.lpKeepPct + "%)</span></div><div style='margin-top:3px'>" + rpcTag + ' <span style="font-size:11px;color:var(--muted)">' + esc(spacingInfo) + "</span></div></td>" +
              '<td class="num" style="color:#6ee7b7;font-weight:700">' + p.baseNetFeeAprPct.toFixed(1) + "%</td>" +
              "<td>" + sanityBadge + "</td>" +
              '<td class="num"><button class="btn sm ' + (selected ? "primary" : "secondary") + '" data-select-pool="' + esc(p.address) + '">' + (selected ? "Active" : "Simulate") + "</button></td>" +
              "</tr>"
            );
          })
          .join("");
      }

      async function loadCompare({ pair = state.pair, mint = state.mint } = {}) {
        state.pair = pair;
        state.mint = mint;
        $("compare-meta").textContent = "Querying CoinGecko + Solana RPC...";
        $("pool-table-body").innerHTML = '<tr><td colspan="8" style="color:var(--muted);padding:16px">Loading live pools & decoding Solana Mainnet DEX fee state...</td></tr>';

        try {
          const qs = mint ? "mint=" + encodeURIComponent(mint) : "pair=" + encodeURIComponent(pair);
          const r = await fetch("/api/compare?" + qs);
          const d = await r.json();
          if (d.error) throw new Error(d.error);
          state.pools = d.pools || [];
          if (d.solanaSlot) {
            $("rpc-slot-badge").textContent = "Solana Mainnet Slot #" + Number(d.solanaSlot).toLocaleString("en-US");
          }
          $("compare-meta").textContent = state.pools.length + " pools · " + d.coingeckoSource;
          const pick = state.pools.find((p) => p.address === d.recommendedPoolAddress) || state.pools[0] || null;
          state.selectedPool = pick;
          renderPoolTable();
          if (pick) {
            await runSimulation(pick.address);
          }
        } catch (err) {
          $("compare-meta").textContent = "Error";
          $("pool-table-body").innerHTML = '<tr><td colspan="8" style="color:var(--rose);padding:16px">' + esc(err.message) + "</td></tr>";
        }
      }

      function renderOhlcvSvg(sim) {
        const tl = sim.replay.timeline || [];
        if (tl.length < 2) {
          $("chart-ohlcv").innerHTML = '<div style="color:var(--muted);padding:30px">Insufficient candles</div>';
          return;
        }
        const W = 580, H = 235, padL = 58, padR = 16, padT = 16, padB = 28;
        const innerW = W - padL - padR;
        const innerH = H - padT - padB;
        const br = sim.replay.backtestRange;

        const prices = tl.flatMap((c) => [c.low, c.high]);
        if (!br.fullRange && br.minPrice > 0 && br.maxPrice > 0) {
          prices.push(br.minPrice, br.maxPrice);
        }
        const minP = Math.min(...prices) * 0.992;
        const maxP = Math.max(...prices) * 1.008;
        const spanP = Math.max(1e-9, maxP - minP);

        const xAt = (i) => padL + (i / (tl.length - 1)) * innerW;
        const yAt = (p) => padT + ((maxP - p) / spanP) * innerH;

        let rangeBand = "";
        if (!br.fullRange && br.minPrice && br.maxPrice) {
          const yTop = yAt(br.maxPrice);
          const yBot = yAt(br.minPrice);
          rangeBand =
            '<rect x="' + padL + '" y="' + yTop.toFixed(1) + '" width="' + innerW + '" height="' + Math.max(2, yBot - yTop).toFixed(1) + '" fill="rgba(16,185,129,0.14)" stroke="rgba(16,185,129,0.55)" stroke-dasharray="4 3" />' +
            '<text x="' + (padL + 6) + '" y="' + (yTop + 12).toFixed(1) + '" fill="#6ee7b7" font-size="10" font-family="monospace">MAX ' + fmtPrice(br.maxPrice) + "</text>" +
            '<text x="' + (padL + 6) + '" y="' + Math.max(yTop + 24, yBot - 4).toFixed(1) + '" fill="#6ee7b7" font-size="10" font-family="monospace">MIN ' + fmtPrice(br.minPrice) + "</text>";
        }

        const pathD = tl
          .map((c, i) => (i === 0 ? "M" : "L") + xAt(i).toFixed(1) + "," + yAt(c.close).toFixed(1))
          .join(" ");

        const outDots = tl
          .map((c, i) => (!c.inRange ? '<circle cx="' + xAt(i).toFixed(1) + '" cy="' + yAt(c.close).toFixed(1) + '" r="2.6" fill="#f43f5e" />' : ""))
          .join("");

        const yTicks = [0, 0.25, 0.5, 0.75, 1]
          .map((f) => {
            const p = maxP - f * spanP;
            const y = padT + f * innerH;
            return (
              '<line x1="' + padL + '" y1="' + y.toFixed(1) + '" x2="' + (W - padR) + '" y2="' + y.toFixed(1) + '" stroke="#1e2d47" stroke-width="1" />' +
              '<text x="' + (padL - 6) + '" y="' + (y + 3).toFixed(1) + '" text-anchor="end" fill="#94a3b8" font-size="10" font-family="monospace">' + fmtPrice(p) + "</text>"
            );
          })
          .join("");

        const startDt = new Date(tl[0].ts * 1000).toISOString().slice(5, 16).replace("T", " ");
        const endDt = new Date(tl[tl.length - 1].ts * 1000).toISOString().slice(5, 16).replace("T", " ");

        $("chart-ohlcv").innerHTML =
          '<svg viewBox="0 0 ' + W + " " + H + '" style="width:100%;height:auto;display:block">' +
          yTicks +
          rangeBand +
          '<path d="' + pathD + '" fill="none" stroke="#22d3ee" stroke-width="2.1" />' +
          outDots +
          '<circle cx="' + xAt(tl.length - 1).toFixed(1) + '" cy="' + yAt(tl[tl.length - 1].close).toFixed(1) + '" r="4" fill="#10b981" stroke="#070b14" stroke-width="1.5" />' +
          '<text x="' + padL + '" y="' + (H - 8) + '" fill="#94a3b8" font-size="10" font-family="monospace">' + esc(startDt) + " UTC</text>" +
          '<text x="' + (W - padR) + '" y="' + (H - 8) + '" text-anchor="end" fill="#94a3b8" font-size="10" font-family="monospace">' + esc(endDt) + " UTC</text>" +
          "</svg>";
      }

      function renderPayoffSvg(sim) {
        const pc = sim.replay.payoffCurve;
        const pts = pc?.points || [];
        if (pts.length < 2) return;
        const W = 580, H = 235, padL = 62, padR = 16, padT = 16, padB = 28;
        const innerW = W - padL - padR;
        const innerH = H - padT - padB;

        const allY = pts.flatMap((p) => [p.hodlUsd, p.lpNoFeesUsd, p.lpWithFeesUsd]);
        const minY = Math.min(...allY) * 0.96;
        const maxY = Math.max(...allY) * 1.03;
        const spanY = Math.max(1, maxY - minY);

        const xAt = (shock) => padL + ((shock + 50) / 150) * innerW;
        const yAt = (v) => padT + ((maxY - v) / spanY) * innerH;

        const mkPath = (key) =>
          pts.map((p, i) => (i === 0 ? "M" : "L") + xAt(p.shockPct).toFixed(1) + "," + yAt(p[key]).toFixed(1)).join(" ");

        const yGrid = [0, 0.25, 0.5, 0.75, 1]
          .map((f) => {
            const val = maxY - f * spanY;
            const y = padT + f * innerH;
            return (
              '<line x1="' + padL + '" y1="' + y.toFixed(1) + '" x2="' + (W - padR) + '" y2="' + y.toFixed(1) + '" stroke="#1e2d47" stroke-width="1" />' +
              '<text x="' + (padL - 6) + '" y="' + (y + 3).toFixed(1) + '" text-anchor="end" fill="#94a3b8" font-size="10" font-family="monospace">' + fmtUsd(val, 0) + "</text>"
            );
          })
          .join("");

        const xTicks = [-50, -25, 0, 25, 50, 75, 100]
          .map((s) => {
            const x = xAt(s);
            return (
              '<line x1="' + x.toFixed(1) + '" y1="' + padT + '" x2="' + x.toFixed(1) + '" y2="' + (H - padB) + '" stroke="' + (s === 0 ? "rgba(255,255,255,0.28)" : "rgba(30,45,71,0.5)") + '" stroke-dasharray="' + (s === 0 ? "3 3" : "") + '" />' +
              '<text x="' + x.toFixed(1) + '" y="' + (H - 8) + '" text-anchor="middle" fill="#94a3b8" font-size="10" font-family="monospace">' + (s > 0 ? "+" : "") + s + "%</text>"
            );
          })
          .join("");

        $("chart-payoff").innerHTML =
          '<svg viewBox="0 0 ' + W + " " + H + '" style="width:100%;height:auto;display:block">' +
          yGrid +
          xTicks +
          '<path d="' + mkPath("hodlUsd") + '" fill="none" stroke="#22d3ee" stroke-width="2" />' +
          '<path d="' + mkPath("lpNoFeesUsd") + '" fill="none" stroke="#f59e0b" stroke-width="1.8" stroke-dasharray="5 4" />' +
          '<path d="' + mkPath("lpWithFeesUsd") + '" fill="none" stroke="#10b981" stroke-width="2.4" />' +
          '<text x="' + (padL + 8) + '" y="' + (padT + 14) + '" fill="#6ee7b7" font-size="10.5" font-family="monospace">Breakeven Zone (LP+Fees ≥ HODL): ' + pc.lowerBreakevenShockPct + "% to +" + pc.upperBreakevenShockPct + "%</text>" +
          "</svg>";
      }

      function renderSimulation(sim) {
        state.lastSim = sim;
        const m = sim.replay.metrics;
        const a = sim.replay.assumptions;
        const sp = sim.replay.splitAtCurrent;
        const req = sim.requiredTokensAtCurrent;

        $("sim-heading").textContent =
          "2. " + sim.pool.name + " (" + sim.pool.onchain.programLabel + ") — " +
          (sim.replay.timeframe === "day" ? "30D Daily" : "7D Hourly") + " Historical Replay";
        $("sim-subtitle").textContent =
          "Fee Tier: " + a.feeRatePct + "% (" + (sim.pool.feeOverrideApplied ? "Custom Override" : sim.pool.onchain.feeSource) +
          ") · Protocol Cut: " + a.protocolCutPct + "% · Net LP Fee: " + a.netLpFeePct + "% · " +
          sim.replay.candleCount + " real CoinGecko candles replayed (" + fmtUsd(m.totalPoolVolumeUsd, 0) + " pool volume).";

        const alphaCls = m.beatsHodl ? "up" : "dn";
        const alphaSign = m.netVsHodlUsd >= 0 ? "+" : "";
        const riskCls = m.riskGrade === "LOW" ? "up" : m.riskGrade === "MODERATE" ? "" : "dn";

        $("kpi-grid").innerHTML =
          '<div class="kpi"><div class="k-label">Net LP vs HODL Alpha</div><div class="k-val ' + alphaCls + '">' + alphaSign + fmtUsd(m.netVsHodlUsd) + '</div><div class="k-sub">' + (m.beatsHodl ? "Beats HODL by " : "Trails HODL by ") + alphaSign + m.netVsHodlPct.toFixed(2) + "% (" + alphaSign + m.annualizedNetVsHodlAprPct.toFixed(1) + "% ann.)</div></div>" +
          '<div class="kpi"><div class="k-label">Estimated Net Fee Income</div><div class="k-val up">' + fmtUsd(m.estimatedFeesUsd) + '</div><div class="k-sub">' + m.annualizedFeeAprPct.toFixed(1) + "% APR (1x floor: " + fmtUsd(m.conservativeFeesUsd) + " / " + m.conservativeFeeAprPct.toFixed(1) + "%)</div></div>" +
          '<div class="kpi"><div class="k-label">Impermanent Loss vs HODL</div><div class="k-val ' + (m.impermanentLossUsd < -0.5 ? "dn" : "") + '">' + fmtUsd(m.impermanentLossUsd) + '</div><div class="k-sub">' + m.impermanentLossPct.toFixed(2) + "% vs HODL · Recovery: " + (m.breakevenDaysForIl > 0 ? m.breakevenDaysForIl + "d" : "Covered") + "</div></div>" +
          '<div class="kpi"><div class="k-label">Historical Time In-Range</div><div class="k-val">' + m.timeInRangePct.toFixed(1) + '%</div><div class="k-sub">Max out-of-range streak: ' + m.maxOutOfRangeStreak + (sim.replay.timeframe === "day" ? "d" : "h") + " · Spot Δ " + (sim.replay.priceChangePct >= 0 ? "+" : "") + sim.replay.priceChangePct + "%</div></div>" +
          '<div class="kpi"><div class="k-label">Live Deposit Split (' + sp.capitalEfficiency + 'x Eff)</div><div class="k-val" style="font-size:15px">' + sp.basePct + "% " + esc(req.baseSymbol) + " / " + sp.quotePct + "% " + esc(req.quoteSymbol) + '</div><div class="k-sub">' + req.baseAmount.toFixed(3) + " " + esc(req.baseSymbol) + " + " + req.quoteAmount.toFixed(2) + " " + esc(req.quoteSymbol) + "</div></div>" +
          '<div class="kpi"><div class="k-label">Volatility & Risk Grade</div><div class="k-val ' + riskCls + '">' + esc(m.riskGrade) + ' (' + m.riskScore + '/100)</div><div class="k-sub">Realized Vol: ' + m.realizedVolAnnPct + "% ann · Max DD: " + m.maxDrawdownPct + "%</div></div>";

        renderOhlcvSvg(sim);
        renderPayoffSvg(sim);

        const tf = sim.tradeFlow;
        const lvrClass = tf.lvrToxicity === "HIGH" ? "rose" : tf.lvrToxicity === "MODERATE" ? "amber" : "green";
        $("lvr-badge").className = "pill " + lvrClass;
        $("lvr-badge").textContent = "LVR Toxicity: " + tf.lvrToxicity;

        if (tf.tradeCount > 0) {
          $("tradeflow-summary").innerHTML =
            '<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:10px">' +
            '<div><div style="font-size:11px;color:var(--muted)">Recent Fills</div><div class="mono" style="color:#f8fafc;font-weight:700">' + tf.tradeCount + " (" + tf.buyCount + "B / " + tf.sellCount + "S)</div></div>" +
            '<div><div style="font-size:11px;color:var(--muted)">Buy Flow / Imbalance</div><div class="mono" style="color:#f8fafc;font-weight:700">' + tf.buySharePct + "% / " + tf.imbalancePct + "%</div></div>" +
            '<div><div style="font-size:11px;color:var(--muted)">Whale Share (≥$10K)</div><div class="mono" style="color:#f8fafc;font-weight:700">' + tf.whaleVolumeSharePct + "% (" + tf.whaleTradeCount + " swaps)</div></div>" +
            "</div>" +
            '<div style="font-size:11.5px;color:var(--muted);margin-bottom:6px">Median fill: <strong style="color:#e2e8f0">' + fmtUsd(tf.medianTradeUsd) + '</strong> · P90 fill: <strong style="color:#e2e8f0">' + fmtUsd(tf.p90TradeUsd) + '</strong> · Sampled Volume: <strong style="color:#e2e8f0">' + fmtUsd(tf.totalVolumeUsd, 0) + "</strong></div>" +
            '<div style="display:flex;flex-wrap:wrap;gap:6px">' +
            tf.sampleTrades
              .slice(0, 6)
              .map((t) => '<span class="pill ' + (t.kind === "buy" ? "green" : "rose") + '" style="padding:2px 7px;font-size:10.5px">' + esc(t.kind.toUpperCase()) + " " + fmtUsd(t.volumeUsd, 0) + "</span>")
              .join("") +
            "</div>";
        } else {
          $("tradeflow-summary").textContent = "No recent trade fills returned for this pool.";
        }

        const rClass = m.riskGrade === "LOW" ? "green" : m.riskGrade === "MODERATE" ? "amber" : "rose";
        $("risk-pill").className = "pill " + rClass;
        $("risk-pill").textContent = "Risk: " + m.riskGrade;
        $("warn-list").innerHTML = (m.warnings.length
          ? m.warnings
          : ["Position remained well-behaved across the replayed CoinGecko OHLCV window with net fees offsetting impermanent loss."])
          .map((w) => "<li>" + esc(w) + "</li>")
          .join("");
        $("formula-box").textContent =
          "Formula: " + a.formula +
          " | TVL Share: " + a.tvlSharePct + "% | Boost: " + a.effectiveConcentrationBoost + "x (capped at 4.0x) | CoinGecko Endpoints: /onchain/networks/solana/pools + /ohlcv/hour + /trades";

        const sw = sim.rangeSweep168h;
        if (sw && Array.isArray(sw.rows)) {
          $("sweep-optimal-badge").textContent = "Empirical Optimal (" + sw.candleCount + "h): " + sw.optimalRange;
          $("sweep-body").innerHTML = sw.rows
            .map((r) => {
              const isBest = r.label === sw.optimalRange;
              return "<tr" + (isBest ? ' style="background:rgba(245,158,11,0.10)"' : "") + ">" +
                "<td><strong>" + esc(r.label) + "</strong>" + (isBest ? ' <span class="pill amber" style="margin-left:5px;padding:1px 6px;font-size:10px">OPTIMAL</span>' : "") + "</td>" +
                '<td class="num">' + r.timeInRangePct + "%</td>" +
                '<td class="num up">+' + fmtUsd(r.estimatedFeesUsd) + "</td>" +
                '<td class="num dn">' + fmtUsd(r.impermanentLossUsd) + "</td>" +
                '<td class="num ' + (r.netVsHodlUsd >= 0 ? "up" : "dn") + '"><strong>' + (r.netVsHodlUsd >= 0 ? "+" : "") + fmtUsd(r.netVsHodlUsd) + "</strong></td>" +
                '<td class="num">' + r.annualizedFeeAprPct + "%</td>" +
                '<td><span class="pill ' + (r.netVsHodlUsd >= 0 ? "green" : "rose") + '" style="padding:2px 7px;font-size:10.5px">' + esc(r.riskGrade) + "</span></td>" +
              "</tr>";
            })
            .join("");

          const maxAbs = Math.max(10, ...sw.rows.map((r) => Math.max(Math.abs(r.estimatedFeesUsd), Math.abs(r.impermanentLossUsd), Math.abs(r.netVsHodlUsd))));
          const barHtml = sw.rows
            .map((r, idx) => {
              const y = 26 + idx * 30;
              const feeW = Math.max(3, Math.round((Math.abs(r.estimatedFeesUsd) / maxAbs) * 210));
              const ilW = Math.max(3, Math.round((Math.abs(r.impermanentLossUsd) / maxAbs) * 210));
              return '<text x="10" y="' + (y + 11) + '" fill="#fef3c7" font-family="ui-monospace,monospace" font-size="11" font-weight="700">' + esc(r.label) + "</text>" +
                '<rect x="135" y="' + y + '" width="' + feeW + '" height="10" rx="2" fill="#10b981"/>' +
                '<rect x="135" y="' + (y + 12) + '" width="' + ilW + '" height="8" rx="2" fill="#f43f5e"/>' +
                '<text x="360" y="' + (y + 13) + '" fill="' + (r.netVsHodlUsd >= 0 ? "#10b981" : "#f43f5e") + '" font-family="ui-monospace,monospace" font-size="11" font-weight="800">Net Alpha: ' + (r.netVsHodlUsd >= 0 ? "+" : "") + fmtUsd(r.netVsHodlUsd) + " (" + r.timeInRangePct + "% in-range)</text>";
            })
            .join("");
          $("sweep-svg").innerHTML =
            '<svg viewBox="0 0 640 150" style="width:100%;height:auto;background:#07080b;border:1px solid #242936;border-radius:7px">' +
            '<text x="10" y="15" fill="#9ca3af" font-family="ui-monospace,monospace" font-size="10">GREEN = 168h LP FEES EARNED  |  RED = IMPERMANENT LOSS  |  LIVE COINGECKO PRO OHLCV</text>' +
            barHtml + "</svg>";
        }
      }

      async function runSimulation(poolAddr) {
        const addr = poolAddr || state.selectedPool?.address;
        if (!addr) return;
        const deposit = Number($("inp-deposit").value) || 10000;
        const rangeVal = $("inp-range").value;
        const fullRange = rangeVal === "FULL" ? "1" : "0";
        const rangePct = rangeVal === "FULL" ? 10 : Number(rangeVal) || 10;
        const timeframe = $("inp-timeframe").value;
        const feeOv = $("inp-fee-override").value.trim();

        $("sim-subtitle").textContent = "Fetching real CoinGecko OHLCV candles, pool trades & Solana RPC fee parameters...";
        try {
          let url =
            "/api/simulate?pool=" + encodeURIComponent(addr) +
            "&deposit=" + encodeURIComponent(deposit) +
            "&rangePct=" + encodeURIComponent(rangePct) +
            "&fullRange=" + fullRange +
            "&timeframe=" + encodeURIComponent(timeframe);
          if (feeOv) url += "&feePct=" + encodeURIComponent(feeOv);

          const r = await fetch(url);
          const d = await r.json();
          if (d.error) throw new Error(d.error);
          renderSimulation(d);
        } catch (err) {
          $("sim-subtitle").textContent = "Simulation error: " + err.message;
        }
      }

      async function checkWallet() {
        const wallet = $("inp-wallet").value.trim();
        const addr = state.selectedPool?.address;
        if (!wallet || !addr) {
          $("wallet-result").innerHTML = '<span style="color:var(--amber)">Select a pool and enter a public Solana wallet address.</span>';
          return;
        }
        const deposit = Number($("inp-deposit").value) || 10000;
        const rangeVal = $("inp-range").value;
        const fullRange = rangeVal === "FULL" ? "1" : "0";
        const rangePct = rangeVal === "FULL" ? 10 : Number(rangeVal) || 10;
        $("wallet-result").textContent = "Querying Solana Mainnet getBalance + getTokenAccountsByOwner...";
        try {
          const r = await fetch(
            "/api/wallet-check?wallet=" + encodeURIComponent(wallet) +
            "&pool=" + encodeURIComponent(addr) +
            "&deposit=" + deposit +
            "&rangePct=" + rangePct +
            "&fullRange=" + fullRange
          );
          const d = await r.json();
          if (d.error) throw new Error(d.error);
          const rd = d.readiness;
          $("wallet-result").innerHTML =
            '<div style="margin-bottom:6px"><span class="pill ' + (rd.readyToDeploy ? "green" : "amber") + '">' +
            (rd.readyToDeploy ? "READY TO DEPLOY LP" : "SWAP / TOP-UP NEEDED") +
            '</span> <span class="mono" style="font-size:11px;color:var(--muted)">Slot #' + esc(rd.slot) + " · Native SOL: " + rd.nativeSol + "</span></div>" +
            '<div class="mono" style="font-size:12px">' +
            "<div>" + esc(rd.base.symbol) + ": have <strong>" + rd.base.balance + "</strong> / need <strong>" + rd.base.required + "</strong> " + (rd.base.ready ? '<span class="up">✓ OK</span>' : '<span class="dn">(short ' + rd.base.deficit + ")</span>") + "</div>" +
            "<div>" + esc(rd.quote.symbol) + ": have <strong>" + rd.quote.balance + "</strong> / need <strong>" + rd.quote.required + "</strong> " + (rd.quote.ready ? '<span class="up">✓ OK</span>' : '<span class="dn">(short ' + rd.quote.deficit + ")</span>") + "</div>" +
            "</div>";
        } catch (err) {
          $("wallet-result").innerHTML = '<span style="color:var(--rose)">' + esc(err.message) + "</span>";
        }
      }

      async function verifyBlink() {
        const addr = state.selectedPool?.address;
        if (!addr) return;
        const deposit = Number($("inp-deposit").value) || 10000;
        const rangeVal = $("inp-range").value;
        const fullRange = rangeVal === "FULL" ? "1" : "0";
        const rangePct = rangeVal === "FULL" ? 10 : Number(rangeVal) || 10;
        $("blink-output").textContent = "Building SPL Memo v2 transaction & simulating on Solana Mainnet RPC...";
        try {
          const r = await fetch(
            "/api/actions/simulate?pool=" + encodeURIComponent(addr) +
            "&deposit=" + deposit +
            "&rangePct=" + rangePct +
            "&fullRange=" + fullRange
          );
          const d = await r.json();
          if (d.error) throw new Error(d.error);
          $("blink-output").textContent =
            "STATUS: " + (d.ok ? "VERIFIED PASS (err: null)" : "FAILED") + "\\n" +
            "NETWORK: " + d.network + " | CU: " + d.simulation?.unitsConsumed + " | TX BYTES: " + d.byteLength + "\\n" +
            "MEMO: " + d.memoText + "\\n" +
            "BLINK: " + d.blinkUrl + "\\n" +
            "RPC LOGS:\\n" + (d.simulation?.logs || []).join("\\n");
        } catch (err) {
          $("blink-output").textContent = "Error: " + err.message;
        }
      }

      function downloadFile(filename, content, mime) {
        const blob = new Blob([content], { type: mime });
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
      }

      // Delegated click handlers (zero inline onclick)
      $("preset-pair-btns").addEventListener("click", (e) => {
        const btn = e.target.closest("button[data-pair]");
        if (!btn) return;
        for (const b of $("preset-pair-btns").querySelectorAll("button")) b.classList.remove("active");
        btn.classList.add("active");
        $("custom-mint-input").value = "";
        loadCompare({ pair: btn.getAttribute("data-pair"), mint: "" });
      });

      $("pool-table-body").addEventListener("click", (e) => {
        const btn = e.target.closest("button[data-select-pool]");
        if (!btn) return;
        const addr = btn.getAttribute("data-select-pool");
        state.selectedPool = state.pools.find((p) => p.address === addr) || state.selectedPool;
        renderPoolTable();
        runSimulation(addr);
      });

      $("btn-search-mint").addEventListener("click", () => {
        const mint = $("custom-mint-input").value.trim();
        if (!mint) return;
        for (const b of $("preset-pair-btns").querySelectorAll("button")) b.classList.remove("active");
        loadCompare({ pair: "", mint });
      });

      $("btn-run-sim").addEventListener("click", () => runSimulation());
      $("btn-check-wallet").addEventListener("click", checkWallet);
      $("btn-connect-wallet").addEventListener("click", async () => {
        const provider = window.phantom?.solana?.isPhantom ? window.phantom.solana : window.solflare?.isSolflare ? window.solflare : window.solana;
        if (!provider) {
          alert("No Solana wallet (Phantom / Solflare) detected. Use 'Use Sample Treasury' or paste any public Solana address for zero-custody read-only inspection.");
          return;
        }
        try {
          const resp = await provider.connect();
          const pk = resp.publicKey.toString();
          $("btn-connect-wallet").textContent = "Wallet: " + pk.slice(0, 4) + "..." + pk.slice(-4);
          $("inp-wallet").value = pk;
          await checkWallet();
          $("actions-section")?.scrollIntoView({ behavior: "smooth" });
        } catch (err) {
          alert("Wallet connection cancelled: " + (err?.message || err));
        }
      });
      $("btn-sample-wallet").addEventListener("click", () => {
        // Public Solana Foundation / Treasury sample address for zero-custody read-only demo
        $("inp-wallet").value = "vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg";
        checkWallet();
      });
      $("btn-verify-blink").addEventListener("click", verifyBlink);

      $("btn-export-json").addEventListener("click", () => {
        if (!state.lastSim) return;
        downloadFile(
          "solyield-report-" + state.lastSim.pool.address.slice(0, 8) + ".json",
          JSON.stringify(state.lastSim, null, 2),
          "application/json"
        );
      });

      $("btn-export-csv").addEventListener("click", () => {
        if (!state.lastSim) return;
        const rows = [["timestamp_utc", "open", "high", "low", "close", "volume_usd", "in_range", "cum_fees_usd", "lp_value_usd", "hodl_value_usd", "net_value_usd", "il_usd"]];
        for (const c of state.lastSim.replay.timeline || []) {
          rows.push([
            new Date(c.ts * 1000).toISOString(),
            c.open, c.high, c.low, c.close, c.volumeUsd, c.inRange, c.cumulativeFeesUsd, c.lpValueUsd, c.hodlValueUsd, c.netValueUsd, c.ilUsd,
          ]);
        }
        downloadFile(
          "solyield-replay-" + state.lastSim.pool.address.slice(0, 8) + ".csv",
          rows.map((r) => r.join(",")).join("\\n"),
          "text/csv"
        );
      });

      // Boot live (supports shareable URL deep-links: ?pair=JUP%20SOL&deposit=10000&range=10&timeframe=hour&autoWallet=1&autoBlink=1&view=sim|actions)
      (async function boot() {
        const qp = new URLSearchParams(window.location.search);
        const initPair = qp.get("pair") || "SOL USDC";
        const initMint = qp.get("mint") || "";
        if (qp.get("deposit")) $("inp-deposit").value = qp.get("deposit");
        if (qp.get("range")) $("inp-range").value = qp.get("range");
        if (qp.get("timeframe")) $("inp-timeframe").value = qp.get("timeframe");

        if (initPair && !initMint) {
          for (const b of $("preset-pair-btns").querySelectorAll("button")) {
            b.classList.toggle("active", b.getAttribute("data-pair") === initPair);
          }
        }

        await Promise.all([
          loadBenchmarks(),
          loadCompare({ pair: initPair, mint: initMint }),
        ]);

        async function loadIlMatrix() {
          try {
            const dep = Number($("inp-deposit").value || 10000);
            const apr = state.selectedPool?.baseFeeAprPct || 28;
            const m = await (await fetch("/api/il-matrix?deposit=" + encodeURIComponent(dep) + "&baseAprPct=" + encodeURIComponent(apr))).json();
            $("il-matrix-body").innerHTML = (m.matrix || []).map((row) =>
              "<tr>" +
                "<td><strong>" + row.label + "</strong></td>" +
                '<td class="num">' + row.capitalEfficiencyX + "x</td>" +
                '<td class="num" style="color:#10b981;font-weight:800">' + row.estInRangeAprPct + "%</td>" +
                '<td class="num">$' + row.estDailyFeeUsd.toLocaleString("en-US") + "/day</td>" +
                '<td class="num" style="color:#f43f5e">' + row.down20PctShockIlPct + "%</td>" +
                '<td><span class="pill">' + row.rebalanceRisk + "</span></td>" +
                '<td class="num"><button class="btn sm secondary" data-apply-range="' + row.rangePct + '">Apply</button></td>' +
              "</tr>"
            ).join("");
          } catch {}
        }
        $("il-matrix-body").addEventListener("click", (e) => {
          const btn = e.target.closest("button[data-apply-range]");
          if (!btn) return;
          const r = Number(btn.getAttribute("data-apply-range"));
          $("inp-range").value = r >= 100 ? "100" : String(r);
          runSimulation();
        });
        $("btn-run-sim").addEventListener("click", loadIlMatrix);
        loadIlMatrix();

        if (qp.get("autoWallet") === "1") {
          $("inp-wallet").value = qp.get("wallet") || "vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg";
          await checkWallet();
        }
        if (qp.get("autoBlink") === "1") {
          await verifyBlink();
        }

        const view = qp.get("view");
        if (view === "sim") {
          const c = $("compare-section");
          if (c) c.style.display = "none";
        } else if (view === "actions") {
          const c = $("compare-section");
          const s = $("sim-section");
          if (c) c.style.display = "none";
          if (s) s.style.display = "none";
        }
      })();
    })();
  </script>
</body>
</html>`;
}
