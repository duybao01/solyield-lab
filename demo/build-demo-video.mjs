import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const ROOT = "C:\\Users\\ASUS\\.gemini\\antigravity\\scratch\\solyield-lab";
const DEMO = path.join(ROOT, "demo");
const SHOTS = path.join(ROOT, "screenshots");
const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";

fs.mkdirSync(DEMO, { recursive: true });

function renderCardHtml(title, subtitle, bullets, footer) {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
    body{margin:0;width:1920px;height:1080px;background:radial-gradient(circle at 18% 15%,#0f2942 0%,#070b14 60%);color:#e2e8f0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Inter,sans-serif;display:flex;align-items:center;justify-content:center;}
    .box{width:1540px;padding:74px 86px;border-radius:28px;background:rgba(14,22,38,0.92);border:2px solid #1e2d47;box-shadow:0 30px 90px rgba(0,0,0,0.55);}
    .tag{display:inline-flex;align-items:center;gap:12px;padding:10px 22px;border-radius:999px;background:rgba(16,185,129,0.16);border:1px solid rgba(16,185,129,0.5);color:#6ee7b7;font-size:22px;font-weight:700;letter-spacing:0.03em;margin-bottom:26px;}
    h1{margin:0 0 18px;font-size:74px;line-height:1.08;letter-spacing:-0.03em;background:linear-gradient(90deg,#f8fafc,#6ee7b7,#22d3ee);-webkit-background-clip:text;-webkit-text-fill-color:transparent;}
    .sub{font-size:30px;color:#94a3b8;margin-bottom:44px;line-height:1.4;}
    .grid{display:grid;grid-template-columns:1fr 1fr;gap:22px;margin-bottom:42px;}
    .card{background:#0b1324;border:1px solid #1e2d47;border-radius:16px;padding:24px 28px;font-size:24px;line-height:1.42;color:#e2e8f0;}
    .card b{color:#6ee7b7;display:block;font-size:25px;margin-bottom:6px;}
    .ft{display:flex;justify-content:space-between;align-items:center;padding-top:26px;border-top:1px solid #1e2d47;font-family:Consolas,monospace;font-size:22px;color:#67e8f9;}
  </style></head><body><div class="box">
    <div class="tag">LONG TAIL: COINGECKO API HACKATHON ON SOLANA · TRADING & FINANCIAL MARKETS</div>
    <h1>${title}</h1>
    <div class="sub">${subtitle}</div>
    <div class="grid">${bullets.map(([h, p]) => `<div class="card"><b>${h}</b>${p}</div>`).join("")}</div>
    <div class="ft"><span>${footer}</span><span style="color:#a3e635">Data provided by CoinGecko</span></div>
  </div></body></html>`;
}

function snapHtml(html, outPng, id) {
  const tmpHtml = path.join(DEMO, `tmp_${id}.html`);
  const prof = path.join(process.env.TEMP, `edge_card_${id}_${Date.now()}`);
  fs.writeFileSync(tmpHtml, html, "utf8");
  execFileSync(EDGE, [
    "--headless=new", "--disable-gpu", "--no-sandbox",
    "--window-size=1920,1080", "--force-device-scale-factor=1", "--hide-scrollbars",
    `--user-data-dir=${prof}`,
    `--screenshot=${outPng}`,
    `file:///${tmpHtml.replace(/\\/g, "/")}`,
  ], { stdio: "ignore" });
  fs.rmSync(prof, { recursive: true, force: true });
  fs.rmSync(tmpHtml, { force: true });
}

const titlePng = path.join(DEMO, "tmp_00_title.png");
const outroPng = path.join(DEMO, "tmp_05_outro.png");

snapHtml(
  renderCardHtml(
    "SolYield Lab",
    "Solana Concentrated LP Position Planner, Real-OHLCV Impermanent Loss Backtester & Cross-DEX Comparator",
    [
      ["On-Chain DEX Fee Decoding", "Reads exact swap fees, protocol cuts (10%–16%) & tick/bin spacing directly from Orca Whirlpool, Raydium CLMM & Meteora DLMM accounts."],
      ["Real CoinGecko OHLCV Replay", "Replays 168 hourly or 30 daily candles with exact out-of-range $0-fee enforcement, IL vs HODL math, and conservative 1x APR floors."],
      ["Anti-Illusion & LVR Risk Guard", "Automatically flags non-public proprietary AMMs (HumidiFi, ZeroFi), inflated TVL traps, and one-sided whale swap toxicity."],
      ["Zero-Custody Solana Blinks", "Pure-JS Ed25519 ATA wallet balance checks + SPL Memo v2 LP risk attestations verified via Mainnet simulateTransaction."]
    ],
    "Live: https://solyield-lab.tranduybaocloud2026.workers.dev"
  ),
  titlePng,
  "title"
);

snapHtml(
  renderCardHtml(
    "Verify & Run in 30 Seconds",
    "Zero native dependencies · Runs identically on Node 24 CLI and Cloudflare Workers Edge",
    [
      ["5 Live CoinGecko Pro Endpoints", "/simple/price · /onchain/search/pools · /tokens/{mint}/pools · /pools/{addr}/ohlcv · /pools/{addr}/trades (500 RPM)"],
      ["6/6 Live Integration Tests PASS", "node --test test/solyield.test.mjs verifies CLMM math, Ed25519 ATA PDAs, Mainnet DEX binary decoding & Blink simulation."],
      ["Standalone Quant CLI", "node bin/solyield-cli.mjs compare 'SOL USDC' · simulate <pool> · blink <pool> — zero npm install needed."],
      ["Built Fresh Dec 2, 2026", "100% open-source MIT · Ready for Solana traders, LPs & DAO treasuries today."]
    ],
    "GitHub: https://github.com/duybao01/solyield-lab"
  ),
  outroPng,
  "outro"
);

const scenes = [
  {
    id: "01",
    img: titlePng,
    text: "Welcome to SolYield Lab, a Solana concentrated liquidity planner, real OHLCV impermanent loss backtester, and cross-DEX pool comparator built from scratch for CoinGecko Long Tail Trading and Financial Markets. Most LP calculators hype headline APRs while hiding protocol fee cuts, out-of-range downtime, and proprietary market-maker pools. SolYield Lab puts exact numbers and visible risk first."
  },
  {
    id: "02",
    img: path.join(SHOTS, "01-solyield-comparator.png"),
    text: "Here is our live terminal powered by CoinGecko Analyst Pro and Solana Mainnet RPC. Across SOL USDC, it compares Orca Whirlpool, Raydium CLMM, Meteora DLMM, and PancakeSwap side by side by decoding raw Mainnet pool bytes on chain: Orca takes a 13 percent protocol cut, Raydium CLMM takes 16 percent via its AmmConfig account, and Meteora DLMM takes 10 percent at 4 basis point bins. Meanwhile, our anti-illusion guard flags non-public proprietary AMMs like HumidiFi and ZeroFi so LPs never chase fake APRs."
  },
  {
    id: "03",
    img: path.join(SHOTS, "02-solyield-backtester.png"),
    text: "Next, we replay 168 real hourly CoinGecko candles on Meteora DLMM SOL USDC for a ten thousand dollar deposit across a balanced plus or minus ten percent range. Price stayed in range 100 percent of the week, earning 386 dollars in net fees against 73 dollars of impermanent loss, beating HODL by plus 312 dollars with a Low risk grade. Both the conservative 1x TVL floor and exact fee formula appear transparently beside interactive SVG charts and live LVR orderflow across 300 recent CoinGecko trades."
  },
  {
    id: "04",
    img: path.join(DEMO, "04-solyield-jupsol-tight.png"),
    text: "Now compare a tight plus or minus five percent range on JUP SOL. Red out-of-range candles span 87.7 percent of the week, including a 146-hour streak earning zero fees. Impermanent loss hits minus 346 dollars versus just 25 dollars in fees, trailing HODL by minus 321 dollars and triggering an Extreme 98 out of 100 risk grade with five clear warnings before any capital is risked."
  },
  {
    id: "05",
    img: path.join(SHOTS, "03-solyield-wallet-blinks.png"),
    text: "On Solana Mainnet, pasting any public address derives Associated Token Accounts via pure JavaScript Ed25519 math and checks live SOL and USDC balances against your required deposit split in one non-indexed RPC call. On the right, our Solana Actions Blink v2.1.3 builds a zero-transfer SPL Memo v2 risk commitment verified live via Mainnet simulateTransaction with zero errors."
  },
  {
    id: "06",
    img: outroPng,
    text: "SolYield Lab integrates five live CoinGecko API endpoints, passes six of six integration tests with zero native dependencies, and ships with a standalone quant CLI. Try it live on Cloudflare Workers or clone the open-source repo on GitHub. Thanks for watching!"
  }
];

const segFiles = [];
for (const sc of scenes) {
  const mp3 = path.join(DEMO, `tmp_vo_${sc.id}.mp3`);
  const seg = path.join(DEMO, `tmp_seg_${sc.id}.mp4`);
  execFileSync("edge-tts", ["--voice", "en-US-GuyNeural", "--rate=+8%", "--text", sc.text, "--write-media", mp3], { stdio: "inherit" });
  execFileSync("ffmpeg", [
    "-y", "-loop", "1", "-i", sc.img, "-i", mp3,
    "-c:v", "libx264", "-tune", "stillimage", "-crf", "18", "-r", "30", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "160k", "-ar", "48000", "-ac", "2",
    "-shortest", "-movflags", "+faststart",
    seg
  ], { stdio: "ignore" });
  segFiles.push(seg);
}

const listTxt = path.join(DEMO, "tmp_concat.txt");
fs.writeFileSync(listTxt, segFiles.map((f) => `file '${f.replace(/\\/g, "/")}'`).join("\n"), "utf8");

const finalMp4 = path.join(DEMO, "solyield-lab-demo-1080p.mp4");
execFileSync("ffmpeg", [
  "-y", "-f", "concat", "-safe", "0", "-i", listTxt,
  "-c", "copy", "-movflags", "+faststart",
  finalMp4
], { stdio: "ignore" });

// Clean temp intermediates
for (const f of [...segFiles, listTxt, titlePng, outroPng, ...scenes.map((s) => path.join(DEMO, `tmp_vo_${s.id}.mp3`))]) {
  fs.rmSync(f, { force: true });
}

const dur = execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", finalMp4], { encoding: "utf8" }).trim();
const sizeMb = (fs.statSync(finalMp4).size / 1024 / 1024).toFixed(2);
console.log(`VIDEO READY: ${finalMp4} | Duration: ${Number(dur).toFixed(1)}s | Size: ${sizeMb} MB`);
