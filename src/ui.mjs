/**
 * SolYield Lab — Institutional Quant Web Console (Pure HTML/CSS/SVG/JS, Zero CDN Dependencies).
 * All event handlers use delegated addEventListener + data-* attributes (zero inline onclick quotes).
 */

export const OWNERSHIP_DISCLOSURE = "All LP scores, pool rankings, breakeven fee-vs-IL thresholds, risk grades, and on-chain fee calibrations are computed by SolYield Lab — not CoinGecko API fields. Market & on-chain DEX data provided by CoinGecko.";

export function renderHomeHtml({ origin = "", apiTier = "coingecko-pro" } = {}) {
  const tierLabel =
    apiTier === "coingecko-pro"
      ? "CoinGecko Analyst Pro (500 RPM)"
      : apiTier === "coingecko-demo"
        ? "CoinGecko Demo API"
        : "GeckoTerminal Public";

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>SolYield Lab v6.1 — Solana LP Backtesting</title>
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
    [hidden] { display: none !important; }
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
    .btn:disabled { opacity: 0.5; cursor: default; }

    .input-group { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
    input, select {
      min-width: 0; max-width: 100%;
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
    .disclosure { padding: 10px 12px; border-left: 2px solid var(--cyan); margin-top: 12px; }
    .disclosure, .detail-text { color: var(--muted); font-size: 12px; overflow-wrap: anywhere; }
    .disclosure strong, .detail-text strong { color: var(--text); }
    .detail-box { margin: 0 0 12px; }
    .detail-box h3 { margin: 0; font-size: 13px; }
    .detail-box a { color: var(--cyan); }
    .detail-list { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 145px), 1fr)); gap: 8px 16px; margin: 0; }
    .detail-list dt { color: var(--muted); font-size: 11.5px; }
    .detail-list dd { margin: 2px 0 0; font: 13px var(--mono); overflow-wrap: anywhere; }
    .digest { display: block; overflow-wrap: anywhere; font: 12px var(--mono); margin-top: 5px; }
    .status-error { padding: 12px; color: #fda4af; border: 1px solid var(--rose); border-radius: 7px; overflow-wrap: anywhere; }
    .proof-table td { font-family: var(--mono); }
    .comparison-table { table-layout: fixed; }
    .comparison-table :is(th, td) { text-align: left; overflow-wrap: anywhere; }
    .chart-box { min-width: 0; }
    @media (max-width: 520px) {
      .wrap { padding: 12px 10px 24px; }
      .card { padding: 12px; }
      .brand h1, .chart-title { flex-wrap: wrap; }
      .proof-table :is(th, td), .comparison-table :is(th, td) { padding: 7px 5px; }
    }
  </style>
</head>
<body>
  <div class="wrap">
    <header class="topbar">
      <div class="brand">
        <div class="logo">SY</div>
        <div>
          <h1>SolYield Lab <span class="pill amber">v6.1</span></h1>
          <div class="sub">Solana LP backtesting and on-chain fee verification</div>
        </div>
      </div>
      <div class="badges">
        <a class="pill green" href="https://www.coingecko.com/en/api" target="_blank" rel="noopener" style="text-decoration:none"><span class="dot"></span> Powered by CoinGecko API (${tierLabel}) ↗</a>
        <span class="pill cyan" id="rpc-slot-badge">Solana Mainnet RPC: Syncing...</span>
        <button class="btn sm primary" id="btn-connect-wallet">Connect Phantom / Solflare</button>
      </div>
    </header>

    <div class="disclosure"><strong>Ownership Disclosure:</strong> ${OWNERSHIP_DISCLOSURE}</div>

    <div class="ticker">
      <div class="ticker-items" id="benchmark-strip">Loading live Solana ecosystem prices from CoinGecko...</div>
      <a class="cg-attr" href="https://www.coingecko.com" target="_blank" rel="noopener">Data provided by CoinGecko ↗</a>
    </div>

    <!-- Section 1: Cross-DEX Pool Comparator -->
    <section class="card" id="compare-section">
      <div class="card-hd">
        <div>
          <h2>Solana Pool Comparison</h2>
          <div class="hint">Live CoinGecko volume and TVL with fees decoded from Solana Mainnet pool accounts.</div>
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
      <div class="formula-box" id="excluded-pools-box" hidden></div>
    </section>

    <section class="card" id="live-tools-section">
      <div class="card-hd"><div><h2>Live Jupiter Rebalance Cross-Check</h2><div class="hint">Cross-check a live executable Jupiter quote against the decoded pool fee. Quote only; no transaction is submitted.</div></div></div>
      <div class="input-group"><input id="rebalance-pool" value="Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE" aria-label="Solana pool address"/><input id="rebalance-deposit" type="number" min="0.01" max="10000000" value="1000" aria-label="Deposit USD"/><button class="btn" id="rebalance-run">Fetch live quote</button></div>
      <pre id="rebalance-result" role="status"></pre>
      <div class="card-hd"><div><h2>CoinGecko Megafilter Screener</h2><div class="hint">Live Solana pools filtered by reserve and 24h volume; Analyst/Pro access required.</div></div></div>
      <div class="input-group"><input id="megafilter-reserve" type="number" min="0" value="50000" aria-label="Minimum reserve USD"/><input id="megafilter-volume" type="number" min="0" value="25000" aria-label="Minimum 24h volume USD"/><button class="btn secondary" id="megafilter-run">Screen live pools</button></div>
      <pre id="megafilter-result" role="status"></pre>
      <a class="cg-attr" href="https://www.coingecko.com" target="_blank" rel="noopener">Data provided by CoinGecko ↗</a><p><strong>Ownership Disclosure:</strong> ${OWNERSHIP_DISCLOSURE}</p>
    </section>

    <!-- Section 2: Concentrated LP Backtester & Payoff Simulator -->
    <section class="card" id="sim-section">
      <div class="card-hd">
        <div>
          <h2 id="sim-heading">Historical LP Backtester</h2>
          <div class="hint" id="sim-subtitle" role="status">Select a verified pool to replay its CoinGecko candles.</div>
        </div>
        <div class="input-group">
          <button class="btn sm secondary" id="btn-export-json" disabled>Export Reproducible Audit JSON</button>
          <button class="btn sm secondary" id="btn-export-csv" disabled>Export CSV Candles</button>
        </div>
      </div>

      <div class="controls-grid">
        <label class="fld">Deposit Capital (USD)
          <input id="inp-deposit" type="number" min="0.01" step="any" value="10000" />
        </label>
        <label class="fld">Price Range Width (±%)
          <select id="inp-range">
            <option value="3">±3%</option>
            <option value="5">±5% Tight Active</option>
            <option value="10" selected>±10% Balanced CLMM</option>
            <option value="20">±20% Wide Swing</option>
            <option value="25">±25%</option>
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

      <div id="sim-error" class="status-error detail-box" role="alert" hidden></div>
      <div id="sim-results" hidden>
      <section class="chart-box detail-box" id="frozen-ohlcv-box" aria-labelledby="frozen-ohlcv-heading">
        <h3 id="frozen-ohlcv-heading">Frozen OHLCV Snapshot Integrity</h3>
        <div id="frozen-ohlcv-details"></div>
      </section>
      <section class="chart-box detail-box" id="breakeven-box" aria-labelledby="breakeven-heading">
        <h3 id="breakeven-heading" class="chart-title">Breakeven Fee vs IL Threshold</h3>
        <dl id="breakeven-details" class="detail-list"></dl>
      </section>
      <section class="chart-box detail-box" id="calibration-box" aria-labelledby="calibration-heading">
        <h3 id="calibration-heading" class="chart-title">Live Finalized Solana On-Chain Fee Calibration</h3>
        <div id="calibration-details"></div>
      </section>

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
            <span>LP Payoff by Price Shock From Replay Close</span>
            <div class="legend">
              <span class="leg-item"><span class="sw" style="background:#10b981"></span>LP + Fees</span>
              <span class="leg-item"><span class="sw" style="background:#f59e0b"></span>LP (0 Fees)</span>
              <span class="leg-item"><span class="sw" style="background:#22d3ee"></span>Initial Split HODL</span>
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
          <span>OHLCV Range Sweep (±5% · ±15% · ±30% · Full Range)</span>
          <span class="pill amber" id="sweep-optimal-badge">Optimal Range: Computing...</span>
        </div>
        <div id="sweep-svg" style="margin-bottom:10px"></div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>CLMM Width</th><th class="num">Time In-Range</th><th class="num">Net Fees</th><th class="num">IL Impact</th><th class="num">Net vs HODL</th><th class="num">Ann. Fee APR</th><th>Verdict</th></tr></thead>
            <tbody id="sweep-body"><tr><td colspan="7" style="color:var(--muted)">Sweeping live 168-hour CoinGecko OHLCV candles across 4 CLMM widths...</td></tr></tbody>
          </table>
        </div>
      </div>
      </div>

      <section class="chart-box detail-box" id="head-to-head-section" aria-labelledby="head-to-head-heading">
        <div class="chart-title">
          <h3 id="head-to-head-heading">Head-to-Head 2-Pool Breakeven Comparison</h3>
          <span class="pill green" id="h2h-winner" hidden></span>
        </div>
        <div class="input-group">
          <button class="btn sm secondary" id="btn-run-h2h" disabled>Compare Top 2 Verified Pools Head-to-Head</button>
          <button class="btn sm secondary" id="btn-export-h2h-audit" disabled>Export 2-Pool Audit JSON</button>
        </div>
        <p class="detail-text" id="h2h-status" role="status"></p>
        <div class="table-wrap" id="h2h-results" hidden></div>
      </section>

      <div class="chart-box" style="margin-top:14px">
        <div class="chart-title">
          <span>5-Tier CLMM Capital Efficiency &amp; Impermanent Loss Sensitivity Matrix</span>
          <span class="detail-text" id="il-matrix-assumption"></span>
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
            <button class="btn primary" id="btn-check-wallet">Check Wallet</button>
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
      <div><strong>Ownership Disclosure:</strong> ${OWNERSHIP_DISCLOSURE} <a href="https://www.coingecko.com" target="_blank" rel="noopener">Data provided by CoinGecko ↗</a></div>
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
        lastH2hAudit: null,
        compareRequest: 0,
        simRequest: 0,
        walletRequest: 0,
        matrixRequest: 0,
        h2hRequest: 0,
        simPending: false,
      };

      const $ = (id) => document.getElementById(id);
      const walletPlanChanged = "LP plan changed — click Check Wallet to re-verify balances for this deposit and range.";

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

      async function getJson(url) {
        const response = await fetch(url);
        const data = await response.json();
        if (!response.ok || data.blocked) {
          const err = new Error(data.error ?? "HTTP " + response.status);
          err.code = data.code;
          err.blocked = data.blocked;
          throw err;
        }
        return data;
      }

      function errorText(err) {
        return (err.code ? err.code + " · " : "") + err.message;
      }

      $("rebalance-run").addEventListener("click", async () => {
        const out = $("rebalance-result"); out.textContent = "Fetching live pool, Mainnet fee, and Jupiter quote…";
        try { out.textContent = JSON.stringify(await getJson("/api/rebalance-quote?pool=" + encodeURIComponent($("rebalance-pool").value) + "&depositUsd=" + encodeURIComponent($("rebalance-deposit").value)), null, 2); }
        catch (err) { out.textContent = errorText(err); }
      });
      $("megafilter-run").addEventListener("click", async () => {
        const out = $("megafilter-result"); out.textContent = "Querying CoinGecko Analyst+ Megafilter…";
        try { out.textContent = JSON.stringify(await getJson("/api/megafilter?minReserveUsd=" + encodeURIComponent($("megafilter-reserve").value) + "&minVolume24hUsd=" + encodeURIComponent($("megafilter-volume").value)), null, 2); }
        catch (err) { out.textContent = errorText(err); }
      });

      async function loadBenchmarks() {
        try {
          const d = await getJson("/api/benchmarks");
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
          tbody.innerHTML = '<tr><td colspan="8" style="color:var(--amber);padding:16px">No pools with verified on-chain fees for this query.</td></tr>';
          return;
        }
        tbody.innerHTML = state.pools
          .map((p, idx) => {
            const selected = state.selectedPool && state.selectedPool.address === p.address;
            const rpcTag = '<span class="pill green" style="padding:2px 7px;font-size:10.5px">RPC DECODED</span>';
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
              : '<span class="pill ' + (isProp ? "amber" : "rose") + '" style="padding:2px 7px;font-size:10.5px" title="' + esc(p.sanity.flags.join(" | ")) + '">' + (isProp ? "PROP AMM" : "FLAGGED") + "</span>";
            const recTag = idx === 0 ? ' <span class="pill cyan" style="padding:1px 6px;font-size:10px">TOP RANK</span>' : "";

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

      function renderExcludedPools(pools) {
        const box = $("excluded-pools-box");
        box.hidden = !pools.length;
        box.innerHTML = '<strong>Excluded pools (' + pools.length + ")</strong><ul class=warn-list>" +
          pools.map((p) => "<li><strong>" + esc(p.name) + "</strong> · " + esc(p.dexId) +
            " · feeSource: " + esc(p.feeSource) + " · rpcVerified: " + esc(p.rpcVerified) +
            " · " + esc(p.excludedReason) + "</li>").join("") + "</ul>";
      }

      async function loadCompare({ pair = state.pair, mint = state.mint } = {}) {
        const requestId = ++state.compareRequest;
        state.simRequest++;
        state.simPending = false;
        state.pair = pair;
        state.mint = mint;
        state.pools = [];
        state.selectedPool = null;
        resetSimulation("Waiting for verified pools…");
        resetIlMatrix("Waiting for a verified pool APR.");
        resetHeadToHead();
        renderExcludedPools([]);
        $("compare-meta").textContent = "Querying CoinGecko + Solana RPC...";
        $("pool-table-body").innerHTML = '<tr><td colspan="8" style="color:var(--muted);padding:16px">Loading live pools & decoding Solana Mainnet DEX fee state...</td></tr>';

        try {
          const qs = replayParams();
          qs.set(mint ? "mint" : "pair", mint || pair);
          const d = await getJson("/api/compare?" + qs);
          if (requestId !== state.compareRequest) return;
          state.pools = d.pools.filter((p) => p.onchain?.rpcVerified === true && p.onchain.feeSource === "solana-rpc-onchain");
          renderExcludedPools(d.excludedPools);
          if (d.solanaSlot) {
            $("rpc-slot-badge").textContent = "Solana Mainnet Slot #" + Number(d.solanaSlot).toLocaleString("en-US");
          }
          $("compare-meta").textContent = state.pools.length + " pools · " + d.coingeckoSource;
          const pick = d.recommendedPoolAddress ? state.pools.find((p) => p.address === d.recommendedPoolAddress) ?? null : null;
          state.selectedPool = pick;
          renderPoolTable();
          if (pick) {
            await runSimulation(pick.address);
          } else {
            const warning = "All verified pools were flagged by the Anti-Illusion Guard (e.g. honeypot or inflated TVL). Auto-replay disabled; click Simulate manually to inspect.";
            const allFlagged = state.pools.length > 0 && state.pools.every((pool) => pool.sanity?.trustworthy === false);
            const message = allFlagged ? warning : state.pools.length
              ? "No verified pool met the auto-replay criteria. Click Simulate manually to inspect."
              : "No verified pool is available for replay.";
            resetSimulation(message);
            if (state.pools.length) {
              $("sim-subtitle").style.color = "var(--amber)";
              $("warn-list").innerHTML = "<li>" + esc(message) + "</li>";
            }
            resetIlMatrix(state.pools.length ? "Select a pool with a verified APR to load the matrix." : "Verified pool APR unavailable.");
            resetHeadToHead(state.pools.length >= 2 ? "Run a head-to-head replay to compare verified pools." : "Two verified pools for the same pair are required.");
          }
        } catch (err) {
          if (requestId !== state.compareRequest) return;
          $("compare-meta").textContent = "Error";
          $("rpc-slot-badge").textContent = "Solana Mainnet slot unavailable";
          $("pool-table-body").innerHTML = '<tr><td colspan="8" style="color:var(--rose);padding:16px">' + esc(errorText(err)) + "</td></tr>";
          showSimulationError(err);
          resetIlMatrix("Pool discovery failed. Verified pool APR unavailable.");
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
        const spanP = Math.max(maxP * 1e-9, maxP - minP, Number.MIN_VALUE);

        const xAt = (i) => padL + (i / (tl.length - 1)) * innerW;
        const yAt = (p) => padT + ((maxP - p) / spanP) * innerH;

        let rangeBand = "";
        if (!br.fullRange && br.minPrice && br.maxPrice) {
          const yTop = yAt(br.maxPrice);
          const yBot = yAt(br.minPrice);
          rangeBand =
            '<rect x="' + padL + '" y="' + yTop.toFixed(1) + '" width="' + innerW + '" height="' + Math.max(2, yBot - yTop).toFixed(1) + '" fill="rgba(16,185,129,0.14)" stroke="rgba(16,185,129,0.55)" stroke-dasharray="4 3" />' +
            '<text x="' + (padL + 6) + '" y="' + (yTop + 12).toFixed(1) + '" fill="#6ee7b7" font-size="10" font-family="monospace">MAX ' + fmtPrice(br.maxPrice).slice(1) + "</text>" +
            '<text x="' + (padL + 6) + '" y="' + Math.max(yTop + 24, yBot - 4).toFixed(1) + '" fill="#6ee7b7" font-size="10" font-family="monospace">MIN ' + fmtPrice(br.minPrice).slice(1) + "</text>";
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
              '<text x="' + (padL - 6) + '" y="' + (y + 3).toFixed(1) + '" text-anchor="end" fill="#94a3b8" font-size="10" font-family="monospace">' + fmtPrice(p).slice(1) + "</text>"
            );
          })
          .join("");

        const startDt = new Date(tl[0].ts * 1000).toISOString().slice(5, 16).replace("T", " ");
        const endDt = new Date(tl[tl.length - 1].ts * 1000).toISOString().slice(5, 16).replace("T", " ");

        const baseSym = sim.requiredTokensAtCurrent?.baseSymbol || sim.pool?.baseSymbol || "BASE";
        const quoteSym = sim.requiredTokensAtCurrent?.quoteSymbol || sim.pool?.quoteSymbol || "QUOTE";
        $("chart-ohlcv").innerHTML =
          '<svg viewBox="0 0 ' + W + " " + H + '" style="width:100%;height:auto;display:block">' +
          '<text x="' + padL + '" y="11" fill="#94a3b8" font-size="10">' + esc(quoteSym + " per " + baseSym) + "</text>" +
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
          '<text x="' + (padL + 8) + '" y="' + (padT + 14) + '" fill="#6ee7b7" font-size="10.5" font-family="monospace">Breakeven shocks · ' +
          esc(breakevenShockWindow(pc.lowerBreakevenShockPct, pc.upperBreakevenShockPct)) + "</text>" +
          "</svg>";
      }

      function percent(value) {
        return Number.isFinite(value) ? value + "%" : "Unavailable";
      }

      function breakevenShockWindow(lower, upper) {
        if (lower === null || upper === null) return "None in [-50%, +100%] shock window";
        const signedPercent = (value) => (value > 0 ? "+" : "") + percent(value);
        return signedPercent(lower) + " to " + signedPercent(upper);
      }

      function coverage(value) {
        return Number.isFinite(value) ? value + "×" : "No realized IL";
      }

      function renderReplayProof(sim) {
        const frozen = sim.frozenOhlcv;
        $("frozen-ohlcv-details").innerHTML =
          '<div class="detail-text">' + esc(sim.ohlcvSource) + " · " + frozen.candleCount +
          ' candles · Fetched <time datetime="' + esc(frozen.fetchedAt) + '">' + esc(frozen.fetchedAt) + "</time></div>" +
          '<code class="digest">SHA-256 ' + esc(frozen.sha256) + "</code>";

        const be = sim.breakevenFeeVsIl;
        const metrics = [
          ["Realized IL (absolute)", fmtUsd(be.realizedIlAbsUsd)],
          ["Earned fees (replay)", fmtUsd(be.earnedFeesUsd)],
          ["Fee coverage", coverage(be.feeCoverageRatio)],
          ["Breakeven reached", be.breakevenReached ? "YES" : "NO"],
          ["Required annualized fee APR", percent(be.requiredAnnualizedFeeAprToBreakEvenPct)],
          ["Required daily pool volume", be.requiredDailyPoolVolumeUsd === null ? "Unavailable" : fmtUsd(be.requiredDailyPoolVolumeUsd)],
          ["Breakeven price shocks", breakevenShockWindow(be.shockLowerBreakevenPct, be.shockUpperBreakevenPct)],
        ];
        $("breakeven-details").innerHTML = metrics.map(([label, value]) =>
          "<div><dt>" + label + "</dt><dd>" + esc(value) + "</dd></div>").join("");

        const cal = sim.calibration;
        const details = $("calibration-details");
        if (!cal?.verified) {
          details.textContent = cal
            ? cal.status + " · " + cal.reason
            : "UNSUPPORTED_PROGRAM_FOR_TX_FEE_EVENT · Finalized fee calibration requires an Orca Whirlpool pool.";
          return;
        }

        const feeRows = [
          ["Gross fee", "grossFeeRaw", "grossFeeDeltaRaw"],
          ["LP fee", "lpFeeRaw", "lpFeeDeltaRaw"],
          ["Protocol fee", "protocolFeeRaw", "protocolFeeDeltaRaw"],
        ].map(([label, fee, delta]) => "<tr><th scope=row>" + label + "</th><td>" + esc(cal.predicted[fee]) +
          "</td><td>" + esc(cal.realized[fee]) + "</td><td>" + esc(cal.delta[delta]) + "</td></tr>").join("");
        const vault = cal.vaultBalanceCheck;
        const vaultRows = ["A", "B"].map((side) => "<tr><th scope=row>Vault " + side + "</th><td>" +
          esc(vault["expectedDelta" + side + "Raw"]) + "</td><td>" +
          esc(vault["observedDelta" + side + "Raw"] ?? "Unavailable") + "</td></tr>").join("");
        details.innerHTML =
          '<div class="detail-text"><span class="pill green">' + esc(cal.commitment) + "</span> · Slot " +
          esc(cal.slot) + ' · <a href="https://solscan.io/tx/' + encodeURIComponent(cal.signature) +
          '" target="_blank" rel="noopener" title="' + esc(cal.signature) + '">Solscan ' +
          esc(cal.signature.slice(0, 10)) + "… ↗</a> · " + esc(cal.direction) +
          " · Input <strong>" + esc(cal.inputAmountRaw) + "</strong> base units</div>" +
          '<div class="table-wrap"><table class="proof-table"><thead><tr><th>Fee (base units)</th><th>Predicted</th><th>Realized</th><th>Δ</th></tr></thead><tbody>' +
          feeRows + "</tbody></table></div>" +
          '<p><span class="pill ' + (cal.exactIntegerMatch ? "green" : "amber") + '">' +
          (cal.exactIntegerMatch ? "Exact integer match" : "Integer fee mismatch") + "</span></p>" +
          '<div class="detail-text"><strong>Vault deltas:</strong> ' +
          (vault.vaultDeltaVerified ? "Verified" : "Unverified") + " · " + esc(vault.status) + "</div>" +
          '<div class="table-wrap"><table class="proof-table"><thead><tr><th>Vault (base units)</th><th>Expected Δ</th><th>Observed Δ</th></tr></thead><tbody>' +
          vaultRows + "</tbody></table></div>";
      }

      function renderReplayWarnings(sim) {
        const { riskGrade, warnings } = sim.replay.metrics;
        const sanity = sim.pool.sanity;
        const flagged = sanity?.trustworthy === false;
        const poolWarnings = (sanity?.flags || []).map((flag) => "POOL GUARD: " + flag);
        if (flagged && poolWarnings.length === 0) poolWarnings.push("POOL GUARD: Pool failed market-data sanity checks.");
        const allWarnings = [...poolWarnings, ...(warnings || [])];
        const elevatedRisk = flagged && riskGrade !== "EXTREME" ? "HIGH" : riskGrade;
        const rClass = elevatedRisk === "LOW" ? "green" : elevatedRisk === "MODERATE" ? "amber" : "rose";
        $("risk-pill").className = "pill " + rClass;
        $("risk-pill").textContent = "Risk: " + elevatedRisk + (flagged ? " · Pool guard" : "");
        $("warn-list").innerHTML = (allWarnings.length ? allWarnings : ["No risk warnings for this replay."])
          .map((warning) => "<li>" + esc(warning) + "</li>").join("");
      }

      function renderSimulation(sim) {
        resetWalletReadiness(walletPlanChanged);
        const m = sim.replay.metrics;
        const a = sim.replay.assumptions;
        const sp = sim.replay.splitAtCurrent;
        const req = sim.requiredTokensAtCurrent;

        $("sim-heading").textContent =
          sim.pool.name + " (" + sim.pool.onchain.programLabel + ") — " +
          (sim.replay.timeframe === "day" ? "30D Daily" : "7D Hourly") + " Historical Replay";
        $("sim-subtitle").textContent =
          fmtUsd(sim.replayInputs.depositUsd) + " · " +
          (sim.pool.effectiveFullRange ? "Full range" : "±" + percent(sim.replay.backtestRange.rangePct)) + " · " +
          "Fee Tier: " + a.feeRatePct + "% (" + (sim.pool.feeOverrideApplied ? "Custom Override" : sim.pool.onchain.feeSource) +
          ") · Protocol Cut: " + a.protocolCutPct + "% · Net LP Fee: " + a.netLpFeePct + "% · " +
          sim.replay.candleCount + " real CoinGecko candles replayed (" + fmtUsd(m.totalPoolVolumeUsd, 0) + " pool volume)." +
          (sim.auditError ? " " + sim.auditError.message : "");
        renderReplayProof(sim);

        const alphaCls = m.beatsHodl ? "up" : "dn";
        const alphaSign = m.netVsHodlUsd >= 0 ? "+" : "";
        const ilRecovery = m.breakevenFeeVsIl.breakevenReached ? "Covered" :
          m.breakevenDaysForIl > 0 ? m.breakevenDaysForIl + "d" :
          m.estimatedFeesUsd === 0 ? "Uncovered ($0 fees)" : "Uncovered";
        const riskCls = m.riskGrade === "LOW" ? "up" : m.riskGrade === "MODERATE" ? "" : "dn";

        const splitKpi = (sp && req)
          ? '<div class="kpi"><div class="k-label">Live Deposit Split (' + sp.capitalEfficiency + 'x Eff)</div><div class="k-val" style="font-size:15px">' + sp.basePct + "% " + esc(req.baseSymbol) + " / " + sp.quotePct + "% " + esc(req.quoteSymbol) + '</div><div class="k-sub">' + req.baseAmount.toFixed(3) + " " + esc(req.baseSymbol) + " + " + req.quoteAmount.toFixed(2) + " " + esc(req.quoteSymbol) + "</div></div>"
          : '<div class="kpi"><div class="k-label">Live Deposit Split</div><div class="k-val dn" style="font-size:15px">Blocked</div><div class="k-sub">' + esc(sim.currentSizingBlocked?.code || "LIVE_SPOT_UNAVAILABLE") + " · " + esc(sim.currentSizingBlocked?.message || "Live sizing unavailable; historical replay intact.") + "</div></div>";

        $("kpi-grid").innerHTML =
          '<div class="kpi"><div class="k-label">Net LP vs HODL Alpha</div><div class="k-val ' + alphaCls + '">' + alphaSign + fmtUsd(m.netVsHodlUsd) + '</div><div class="k-sub">' + (m.beatsHodl ? "Beats HODL by " : "Trails HODL by ") + alphaSign + m.netVsHodlPct.toFixed(2) + "% (" + alphaSign + m.annualizedNetVsHodlAprPct.toFixed(1) + "% ann.)</div></div>" +
          '<div class="kpi"><div class="k-label">Estimated Net Fee Income</div><div class="k-val up">' + fmtUsd(m.estimatedFeesUsd) + '</div><div class="k-sub">' + m.annualizedFeeAprPct.toFixed(1) + "% APR (1x TVL pro-rata: " + fmtUsd(m.conservativeFeesUsd) + " / " + m.conservativeFeeAprPct.toFixed(1) + "%)</div></div>" +
          '<div class="kpi"><div class="k-label">Impermanent Loss vs HODL</div><div class="k-val ' + (m.impermanentLossUsd < -0.5 ? "dn" : "") + '">' + fmtUsd(m.impermanentLossUsd) + '</div><div class="k-sub">' + m.impermanentLossPct.toFixed(2) + "% vs HODL · Recovery: " + ilRecovery + "</div></div>" +
          '<div class="kpi"><div class="k-label">Historical Time In-Range</div><div class="k-val">' + m.timeInRangePct.toFixed(1) + '%</div><div class="k-sub">Max out-of-range streak: ' + m.maxOutOfRangeStreak + (sim.replay.timeframe === "day" ? "d" : "h") + " · Spot Δ " + (sim.replay.priceChangePct >= 0 ? "+" : "") + sim.replay.priceChangePct + "%</div></div>" +
          splitKpi +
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
          $("tradeflow-summary").textContent = sim.tradesError
            ? "Recent trade flow unavailable · " + sim.tradesError.code
            : "No recent trade fills returned for this pool.";
        }

        renderReplayWarnings(sim);
        $("formula-box").textContent =
          "Formula: " + a.formula + " | " + a.feeModelDisclosure +
          " | Fee share: " + percent(a.effectiveFeeSharePct) + " | Fee boost: " + a.effectiveConcentrationBoost + "x" +
          (a.variableFeeNote ? " | " + a.activeBinCount + " DLMM bins. " + a.variableFeeNote : "");

        const sw = sim.rangeSweep168h;
        if (sw && Array.isArray(sw.rows)) {
          $("sweep-optimal-badge").textContent = sw.modelNote
            ? sw.optimalRange + " · " + sw.modelNote
            : "Best of " + sw.rows.length + " (" + sw.candleCount + " candles): " + sw.optimalRange;
          $("sweep-body").innerHTML = sw.rows
            .map((r) => {
              const isBest = r.label === sw.optimalRange;
              return "<tr" + (isBest ? ' style="background:rgba(245,158,11,0.10)"' : "") + ">" +
                "<td><strong>" + esc(r.label) + "</strong>" + (isBest && sw.rows.length > 1 ? ' <span class="pill amber" style="margin-left:5px;padding:1px 6px;font-size:10px">OPTIMAL</span>' : "") + "</td>" +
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
            '<text x="10" y="15" fill="#9ca3af" font-family="ui-monospace,monospace" font-size="10">GREEN = LP FEES  |  RED = IMPERMANENT LOSS  |  COINGECKO OHLCV</text>' +
            barHtml + "</svg>";
        }
      }

      function replayParams() {
        const rangeVal = $("inp-range").value;
        return new URLSearchParams({
          deposit: $("inp-deposit").value,
          rangePct: rangeVal === "FULL" ? "10" : rangeVal,
          fullRange: rangeVal === "FULL" ? "1" : "0",
          timeframe: $("inp-timeframe").value,
        });
      }

      function resetWalletReadiness(message) {
        state.walletRequest++;
        $("wallet-result").textContent = message;
      }

      function resetSimulation(message) {
        resetWalletReadiness(walletPlanChanged);
        state.lastSim = null;
        $("sim-heading").textContent = "Historical LP Backtester";
        $("sim-subtitle").textContent = message;
        $("sim-subtitle").style.color = "";
        $("warn-list").innerHTML = "";
        $("sim-error").hidden = true;
        $("sim-results").hidden = true;
        $("btn-export-json").disabled = true;
        $("btn-export-csv").disabled = true;
      }

      function showSimulationError(err) {
        resetSimulation(err.blocked ? "Replay blocked" : "Replay unavailable");
        $("sim-error").textContent = errorText(err);
        $("sim-error").hidden = false;
      }

      function resetHeadToHead(message = "") {
        state.h2hRequest++;
        state.lastH2hAudit = null;
        $("h2h-results").hidden = true;
        $("h2h-winner").hidden = true;
        $("h2h-status").textContent = message;
        $("h2h-status").className = "detail-text";
        $("btn-run-h2h").disabled = state.simPending || state.pools.length < 2;
        $("btn-export-h2h-audit").disabled = true;
      }

      function renderHeadToHead(data) {
        const { poolA, poolB, comparison, settings } = data;
        const hashPrefix = (sim) => '<code title="' + esc(sim.frozenOhlcv.sha256) + '">' +
          esc(sim.frozenOhlcv.sha256.slice(0, 12)) + "…</code>";
        const poolLabel = (sim) => {
          const isA = sim === poolA;
          const trustworthy = isA ? comparison.poolATrustworthy : comparison.poolBTrustworthy;
          const flags = isA ? comparison.poolAFlags : comparison.poolBFlags;
          return esc(sim.pool.name) + (trustworthy === false ?
            ' <span class="pill rose" title="' + esc(flags.join(" · ")) + '">Flagged pool</span>' : "");
        };
        const rows = [
          ["Pool", poolLabel],
          ["DEX program / on-chain fee", (sim) => esc(sim.pool.onchain.programLabel) + " · " + percent(sim.pool.onchain.feeRatePct)],
          ["Replay range", (sim) => sim.pool.effectiveFullRange ? "Full range" : "±" + percent(sim.replay.backtestRange.rangePct)],
          ["Frozen OHLCV SHA-256", hashPrefix],
          ["Net vs HODL", (sim) => fmtUsd(sim.replay.metrics.netVsHodlUsd)],
          ["Earned fees", (sim) => fmtUsd(sim.breakevenFeeVsIl.earnedFeesUsd)],
          ["Realized IL (absolute)", (sim) => fmtUsd(sim.breakevenFeeVsIl.realizedIlAbsUsd)],
          ["Breakeven coverage", (sim) => coverage(sim.breakevenFeeVsIl.feeCoverageRatio)],
          ["Required breakeven APR", (sim) => percent(sim.breakevenFeeVsIl.requiredAnnualizedFeeAprToBreakEvenPct)],
        ];
        $("h2h-results").innerHTML = '<table class="comparison-table"><thead><tr>' +
          '<th scope="col">Metric</th><th scope="col">Pool A</th><th scope="col">Pool B</th></tr></thead><tbody>' +
          rows.map(([label, value]) => "<tr><th scope=row>" + label + "</th><td>" +
            value(poolA) + "</td><td>" + value(poolB) + "</td></tr>").join("") + "</tbody></table>";
        const winner = comparison.winnerByNetVsHodl;
        $("h2h-winner").textContent = winner === null ? "Net vs HODL tie" :
          "Winner by Net vs HODL · Pool " + (winner === poolA.pool.address ? "A" : "B");
        $("h2h-winner").hidden = false;
        $("h2h-status").textContent = data.pair + " · " + fmtUsd(settings.depositUsd) + " per pool · " +
          (settings.fullRange ? "Full range" : "±" + settings.rangePct + "% range") + " · " +
          (settings.timeframe === "day" ? "Daily candles" : "Hourly candles") + " · " +
          poolA.replay.candleCount + " shared closed candles (" + poolA.replay.spanDays.toFixed(2) + " days)" +
          (comparison.flaggedPoolWarning ? " · " + comparison.flaggedPoolWarning : "") +
          (data.auditError ? " · " + data.auditError.message : "");
        $("h2h-results").hidden = false;
        state.lastH2hAudit = data.auditBundle;
        $("btn-export-h2h-audit").disabled = !data.auditBundle;
      }

      async function runHeadToHead() {
        if (state.simPending || state.pools.length < 2) return;
        const params = replayParams();
        if (state.mint) {
          params.set("mint", state.mint);
        } else {
          params.set("pair", state.pair);
        }
        resetHeadToHead("Replaying two verified pools with their on-chain fee tiers…");
        $("btn-run-h2h").disabled = true;
        const requestId = state.h2hRequest;
        try {
          const data = await getJson("/api/head-to-head?" + params);
          if (requestId === state.h2hRequest) renderHeadToHead(data);
        } catch (err) {
          if (requestId !== state.h2hRequest) return;
          $("h2h-status").className = "status-error";
          $("h2h-status").textContent = errorText(err);
        } finally {
          if (requestId === state.h2hRequest) $("btn-run-h2h").disabled = false;
        }
      }

      async function runSimulation(poolAddr) {
        const addr = poolAddr || state.selectedPool?.address;
        if (!addr) return;
        const matrix = loadIlMatrix();
        const requestId = ++state.simRequest;
        const params = replayParams();
        const sharedSettings = params.toString();
        params.set("pool", addr);
        const feeOverride = $("inp-fee-override").value.trim();
        if (feeOverride) params.set("feePct", feeOverride);
        state.simPending = true;
        resetSimulation("Fetching CoinGecko candles and Solana fee evidence…");
        resetHeadToHead();
        try {
          const sim = await getJson("/api/simulate?" + params);
          if (requestId !== state.simRequest) return;
          renderSimulation(sim);
          state.lastSim = sim;
          $("sim-results").hidden = false;
          $("btn-export-json").disabled = !sim.auditBundle;
          $("btn-export-csv").disabled = false;
        } catch (err) {
          if (requestId === state.simRequest) showSimulationError(err);
        } finally {
          if (requestId === state.simRequest) {
            state.simPending = false;
            $("btn-run-h2h").disabled = state.pools.length < 2;
          }
        }
        if (requestId === state.simRequest && state.lastSim && sharedSettings === replayParams().toString()) {
          if (state.pools.length >= 2) await runHeadToHead();
          else resetHeadToHead("Two verified pools for the same pair are required.");
        }
        await matrix;
      }

      async function checkWallet() {
        const requestId = ++state.walletRequest;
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
          if (requestId !== state.walletRequest) return;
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
          if (requestId !== state.walletRequest) return;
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
            "/api/actions/verify-tx?pool=" + encodeURIComponent(addr) +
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
      $("btn-run-h2h").addEventListener("click", runHeadToHead);
      for (const id of ["inp-deposit", "inp-range", "inp-timeframe"]) {
        $(id).addEventListener("change", () => resetHeadToHead());
      }
      for (const id of ["inp-deposit", "inp-range", "inp-timeframe", "inp-fee-override"]) {
        $(id).addEventListener("input", () => resetWalletReadiness(walletPlanChanged));
      }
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
        if (!state.lastSim?.auditBundle) return;
        downloadFile("solyield-audit-simulate.json", JSON.stringify(state.lastSim.auditBundle, null, 2), "application/json");
      });

      $("btn-export-h2h-audit").addEventListener("click", () => {
        if (!state.lastH2hAudit) return;
        downloadFile("solyield-audit-head-to-head.json", JSON.stringify(state.lastH2hAudit, null, 2), "application/json");
      });

      $("btn-export-csv").addEventListener("click", () => {
        if (!state.lastSim) return;
        const rows = [["timestamp_utc", "open_ratio", "high_ratio", "low_ratio", "close_ratio", "volume_usd", "in_range", "cum_fees_usd", "lp_value_usd", "hodl_value_usd", "net_value_usd", "il_usd"]];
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

      function resetIlMatrix(message) {
        state.matrixRequest++;
        $("il-matrix-assumption").textContent = message;
        $("il-matrix-assumption").title = "";
        $("il-matrix-body").innerHTML = "";
      }

      async function loadIlMatrix() {
        const pool = state.selectedPool;
        if (pool?.onchain?.rpcVerified !== true || pool.onchain.feeSource !== "solana-rpc-onchain" ||
            !Number.isFinite(pool.baseNetFeeAprPct) || pool.baseNetFeeAprPct <= 0) {
          resetIlMatrix("Verified positive pool APR unavailable.");
          return;
        }
        if (pool.onchain.fullRangeNative || pool.onchain.binStep > 0) {
          resetIlMatrix("This matrix models continuous concentrated liquidity. See the pool’s native replay above.");
          return;
        }
        resetIlMatrix("Loading sensitivity for " + pool.name + "…");
        const requestId = state.matrixRequest;
        try {
          const params = new URLSearchParams({ deposit: $("inp-deposit").value, baseAprPct: pool.baseNetFeeAprPct });
          const m = await getJson("/api/il-matrix?" + params);
          if (requestId !== state.matrixRequest) return;
          $("il-matrix-assumption").textContent = "Model inputs: " + fmtUsd(m.depositUsd) + " · " + m.baseAprPct + "% base APR";
          $("il-matrix-assumption").title = m.ownershipDisclosure;
          $("il-matrix-body").innerHTML = m.matrix.map((row) =>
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
        } catch (err) {
          if (requestId !== state.matrixRequest) return;
          $("il-matrix-assumption").textContent = errorText(err);
          $("il-matrix-body").innerHTML = "";
        }
      }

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

        $("il-matrix-body").addEventListener("click", (e) => {
          const btn = e.target.closest("button[data-apply-range]");
          if (!btn) return;
          const r = Number(btn.getAttribute("data-apply-range"));
          $("inp-range").value = r >= 100 ? "FULL" : String(r);
          runSimulation();
        });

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
