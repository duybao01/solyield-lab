/**
 * Live Solana Mainnet DEX Pool Binary Decoder + Read-Only Wallet LP Readiness Check +
 * Pure-JS Spec-Compliant Solana Actions / Blinks v2.1.3 SPL Memo v2 Serializer.
 * Zero Node-only dependencies (runs identically on Node 24 and Cloudflare Workers).
 */

import {
  calibrateOrcaIntegerFee, MAX_DLMM_BIN_ID, MIN_DLMM_BIN_ID,
  FULL_RANGE_ONLY_TICK_SPACING_THRESHOLD, ORCA_SPLASH_TICK_SPACING,
  MIN_CLMM_TICK, MAX_CLMM_TICK, sqrtPriceFromTickIndex,
} from "./math.mjs";
import { DEFAULT_COOLDOWN_MS, retryAfterDelayMs } from "./coingecko.mjs";

export { sqrtPriceFromTickIndex };

export const SOLANA_MAINNET_RPC = "https://solana-rpc.publicnode.com";
export const SOLANA_MAINNET_FALLBACK_RPC = "https://api.mainnet-beta.solana.com";
export const SOLANA_MAINNET_GENESIS_HASH = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
export const WSOL_MINT = "So11111111111111111111111111111111111111112";
export const SPL_TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
export const ASSOCIATED_TOKEN_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
export const SPL_MEMO_PROGRAM_V2 = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";

const poolRpcCache = new Map();
const calibrationCache = new Map();
const rpcCooldownUntilMs = new Map();
const verifiedMainnetRpcs = new Map();
const RPC_CACHE_TTL_MS = 60_000;
const MAINNET_VERIFICATION_TTL_MS = 10 * 60_000;
const DEFAULT_GAS_RESERVE_LAMPORTS = 20_000_000n;
const CONCENTRATED_LP_RESERVE_LAMPORTS = 155_000_000n;
const METEORA_POSITION_RENT_LAMPORTS = 41_899_840n;
const METEORA_BIN_ARRAY_RENT_LAMPORTS = 52_141_120n;
const METEORA_BITMAP_EXTENSION_RENT_LAMPORTS = 8_615_680n;
const ASSOCIATED_TOKEN_ACCOUNT_RENT_LAMPORTS = 2_039_280n;
const METEORA_TX_BUFFER_LAMPORTS = 10_000_000n;
export const RAYDIUM_CLMM_DISABLED_LP_MASK = 0x17;
export const RAYDIUM_CLMM_DISABLED_LP_REASON = "Raydium CLMM pool has LP open/withdraw/fee-collection or swap disabled";
const SYSTEM_PROGRAM = "11111111111111111111111111111111";

// Pure-JS Ed25519 curve check (GF(2^255 - 19)) for zero-dependency Solana PDA / ATA derivation
const ED25519_P = (1n << 255n) - 19n;
const modP = (a) => ((a % ED25519_P) + ED25519_P) % ED25519_P;
function powModP(a, e) {
  let r = 1n;
  let x = modP(a);
  let exp = e;
  while (exp > 0n) {
    if (exp & 1n) r = (r * x) % ED25519_P;
    x = (x * x) % ED25519_P;
    exp >>= 1n;
  }
  return r;
}
const ED25519_D = modP(-121665n * powModP(121666n, ED25519_P - 2n));

function isOnEd25519Curve(u8) {
  let y = 0n;
  for (let i = 31; i >= 0; i--) {
    y = (y << 8n) | BigInt(i === 31 ? u8[i] & 0x7f : u8[i]);
  }
  if (y >= ED25519_P) return false;
  const y2 = (y * y) % ED25519_P;
  const u = modP(y2 - 1n);
  const v = modP(ED25519_D * y2 + 1n);
  if (v === 0n) return false;
  const x2 = modP(u * powModP(v, ED25519_P - 2n));
  if (x2 === 0n) return (u8[31] & 0x80) === 0;
  return powModP(x2, (ED25519_P - 1n) >> 1n) === 1n;
}

export async function deriveAssociatedTokenAddress(ownerBase58, mintBase58, tokenProgramBase58 = SPL_TOKEN_PROGRAM) {
  const owner = decodeBase58(ownerBase58);
  const tokenProg = decodeBase58(tokenProgramBase58);
  const mint = decodeBase58(mintBase58);
  const ataProg = decodeBase58(ASSOCIATED_TOKEN_PROGRAM);
  const marker = new TextEncoder().encode("ProgramDerivedAddress");

  for (let nonce = 255; nonce >= 0; nonce--) {
    const buf = new Uint8Array(owner.length + tokenProg.length + mint.length + 1 + ataProg.length + marker.length);
    let off = 0;
    buf.set(owner, off); off += owner.length;
    buf.set(tokenProg, off); off += tokenProg.length;
    buf.set(mint, off); off += mint.length;
    buf[off++] = nonce;
    buf.set(ataProg, off); off += ataProg.length;
    buf.set(marker, off);
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", buf));
    if (!isOnEd25519Curve(hash)) return encodeBase58(hash);
  }
  throw new Error("Unable to derive Associated Token Account PDA");
}

export const DEX_PROGRAMS = {
  ORCA_WHIRLPOOL: "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc",
  RAYDIUM_CLMM: "CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK",
  METEORA_DLMM: "LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo",
  RAYDIUM_AMM_V4: "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8",
  RAYDIUM_CPMM: "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C",
  PANCAKESWAP_V3: "HpNfyc2Saw7RKkQd8nEL4khUcuPhQ7WwY1B2qjx8jxFq",
  PUMPSWAP: "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA",
};

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const BASE58_MAP = new Map([...BASE58_ALPHABET].map((ch, idx) => [ch, idx]));

export function decodeBase58(str) {
  const s = String(str || "").trim();
  if (!s) throw new Error("Empty Base58 input");
  const bytes = [];
  for (const ch of s) {
    const val = BASE58_MAP.get(ch);
    if (val === undefined) throw new Error(`Invalid Base58 character: ${ch}`);
    let carry = val;
    for (let j = 0; j < bytes.length; j++) {
      carry += bytes[j] * 58;
      bytes[j] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  for (let k = 0; k < s.length && s[k] === "1"; k++) {
    bytes.push(0);
  }
  return new Uint8Array(bytes.reverse());
}

export function encodeBase58(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let num = 0n;
  for (const b of u8) num = (num << 8n) + BigInt(b);
  let out = "";
  while (num > 0n) {
    out = BASE58_ALPHABET[Number(num % 58n)] + out;
    num /= 58n;
  }
  for (const b of u8) {
    if (b === 0) out = "1" + out;
    else break;
  }
  return out || "1";
}

export function isValidSolanaAddress(address) {
  const s = String(address || "").trim();
  if (s.length < 32 || s.length > 44) return false;
  try {
    return decodeBase58(s).length === 32;
  } catch {
    return false;
  }
}

export function base64ToBytes(b64) {
  const bin = atob(String(b64 || ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function bytesToBase64(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = "";
  for (let i = 0; i < u8.length; i++) bin += String.fromCharCode(u8[i]);
  return btoa(bin);
}

function readU16LE(u8, offset) {
  if (offset + 2 > u8.length) return 0;
  return u8[offset] | (u8[offset + 1] << 8);
}

function readU32LE(u8, offset) {
  if (offset + 4 > u8.length) return 0;
  return (
    (u8[offset] | (u8[offset + 1] << 8) | (u8[offset + 2] << 16) | (u8[offset + 3] << 24)) >>> 0
  );
}

const ACCOUNT_DISCRIMINATORS = {
  whirlpool: "3f95d10ce1806309",
  raydiumPool: "f7ede3f5d7c3de46",
  raydiumConfig: "daf42168cbcb2b6f",
  lbPair: "210b3162b565b10d",
};
const ORCA_TRADED_DISCRIMINATOR = "e1ca49af932ba096";
const ORCA_MIN_SQRT_PRICE = 4295048016n;
const ORCA_MAX_SQRT_PRICE = 79226673515401279992447579055n;

function hasDiscriminator(bytes, discriminator) {
  return bytes.length >= 8 && bytes.subarray(0, 8).every((value, index) =>
    value === Number.parseInt(discriminator.slice(index * 2, index * 2 + 2), 16));
}

function accountBytes(account) {
  if (account?.executable || account?.data?.[1] !== "base64") return new Uint8Array();
  try {
    return base64ToBytes(account.data[0]);
  } catch {
    return new Uint8Array();
  }
}

function readU64LE(bytes, offset) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getBigUint64(offset, true);
}

function readPubkey(bytes, offset) {
  return encodeBase58(bytes.subarray(offset, offset + 32));
}

async function rpcRequest(url, host, method, params) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 3500);
  try {
    const res = await fetch(url, {
      method: "POST",
      redirect: "manual",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: ctrl.signal,
    });
    if (res.status === 429 || res.status === 503) {
      const now = Date.now();
      const advertisedMs = retryAfterDelayMs(res.headers.get("Retry-After"), now);
      const cooldownMs = advertisedMs ?? DEFAULT_COOLDOWN_MS;
      if (cooldownMs > 0) {
        rpcCooldownUntilMs.set(host, Math.max(rpcCooldownUntilMs.get(host) ?? 0, now + cooldownMs));
      }
    }
    if (!res.ok) {
      const error = new Error(`Solana RPC HTTP ${res.status} for ${method}`);
      if ((res.status >= 300 && res.status < 400) || res.status === 403 || res.status === 429 || res.status >= 500) {
        error.rpcUnavailable = true;
      }
      throw error;
    }
    // Preserve numeric u64 amounts that exceed JS integer precision.
    const json = method === "getMultipleAccounts" && params[1]?.encoding === "jsonParsed"
      ? JSON.parse(await res.text(), (key, value, context) => {
        if ((key === "maximumFee" || key === "lamports") && typeof value === "number" && !Number.isSafeInteger(value) &&
            /^\d+$/.test(context?.source ?? "")) return context.source;
        return value;
      })
      : await res.json();
    if (json.error) {
      const isVersionOptionError = json.error.code === -32602 &&
        /version|invalid params/i.test(String(json.error.message));
      const rpcUnavailable = json.error.code === -32005 || json.error.code === 429;
      throw Object.assign(new Error(`Solana RPC rejected ${method}`), { isVersionOptionError, rpcUnavailable });
    }
    if (!Object.hasOwn(json, "result")) throw new Error(`Invalid Solana RPC response for ${method}`);
    return json.result;
  } catch (err) {
    // RPC hosts and upstream error bodies can contain credentials.
    if (err.message?.startsWith("Solana RPC ") || err.message === `Invalid Solana RPC response for ${method}`) throw err;
    throw Object.assign(new Error(`Solana RPC transport failed for ${method}`), { rpcUnavailable: true });
  } finally {
    clearTimeout(timer);
  }
}

function mainnetRpcHost(url) {
  const { hostname, pathname } = new URL(url);
  if (/(^|[.-])(devnet|testnet)([.-]|$)/i.test(hostname) || /devnet|testnet/i.test(decodeURIComponent(pathname))) {
    throw Object.assign(new Error("RPC endpoint URL refers to Solana Devnet or Testnet"), { code: "RPC_NON_MAINNET_URL" });
  }
  return hostname;
}

async function verifyMainnetRpcEndpoint(url, host) {
  if (verifiedMainnetRpcs.get(url) > Date.now()) return;
  const genesisHash = await rpcRequest(url, host, "getGenesisHash", []);
  if (genesisHash !== SOLANA_MAINNET_GENESIS_HASH) {
    throw Object.assign(new Error("RPC endpoint is not Solana Mainnet-Beta (genesis hash mismatch)"),
      { code: "RPC_GENESIS_MISMATCH" });
  }
  verifiedMainnetRpcs.set(url, Date.now() + MAINNET_VERIFICATION_TTL_MS);
}

export async function solanaRpc(method, params, env = {}, { verifyMainnet = false } = {}) {
  const nodeEnv = Object.keys(env).length === 0 ? globalThis.process?.env : undefined;
  const primary = env.HELIUS_MAINNET_RPC || env.SOLANA_MAINNET_RPC ||
    nodeEnv?.HELIUS_MAINNET_RPC || nodeEnv?.SOLANA_MAINNET_RPC;
  const urls = new Set([
    primary,
    SOLANA_MAINNET_RPC,
    SOLANA_MAINNET_FALLBACK_RPC,
  ].filter(Boolean));

  let lastErr;
  let allUnavailable = true;
  for (const url of urls) {
    try {
      const host = mainnetRpcHost(url);
      if (rpcCooldownUntilMs.get(host) > Date.now()) continue;
      if (verifyMainnet || url === primary) await verifyMainnetRpcEndpoint(url, host);
      try {
        return await rpcRequest(url, host, method, params);
      } catch (err) {
        const config = params[1];
        if (method !== "getTransaction" || config?.maxSupportedTransactionVersion !== 1 || !err.isVersionOptionError) throw err;
        if (rpcCooldownUntilMs.get(host) > Date.now()) throw err;
        return await rpcRequest(url, host, method, [params[0], { ...config, maxSupportedTransactionVersion: 0 }]);
      }
    } catch (err) {
      if (err.code === "RPC_NON_MAINNET_URL" || err.code === "RPC_GENESIS_MISMATCH") throw err;
      lastErr = err.message?.startsWith("Invalid URL") ? new Error("Invalid Solana RPC endpoint configuration") : err;
      allUnavailable &&= lastErr.rpcUnavailable === true;
    }
  }
  if (allUnavailable) {
    throw Object.assign(lastErr ?? new Error(`Solana RPC cooldown active for ${method}`),
      { code: "SOLANA_RPC_UNAVAILABLE", status: 503 });
  }
  throw lastErr ?? new Error(`Solana RPC cooldown active for ${method}`);
}

function unresolvedFee(feeSource, blockedReason) {
  return {
    rpcVerified: false,
    feeSource,
    feeRatePct: null,
    protocolCutPct: null,
    lpKeepPct: null,
    blockedReason,
  };
}

function verifiedFee(feeRatePct, protocolCutPct) {
  return {
    rpcVerified: true,
    feeSource: "solana-rpc-onchain",
    feeRatePct,
    protocolCutPct,
    lpKeepPct: Number((100 - protocolCutPct).toFixed(8)),
    blockedReason: null,
  };
}

function unsupportedRaydiumFee() {
  return unresolvedFee("unverified-raydium-dynamic-or-paused",
    "Raydium CLMM pool uses non-static fee config or has swaps paused");
}

function decodeDexPool(pool, account, slot) {
  const owner = account?.owner ?? null;
  const u8 = accountBytes(account);
  const info = {
    ownerProgram: owner,
    programLabel: pool.dexId || "Solana DEX",
    tickSpacing: null,
    binStep: null,
    decimals: null,
    fullRangeNative: false,
    accountBytes: u8.length,
    slot,
  };

  if (owner === DEX_PROGRAMS.ORCA_WHIRLPOOL) {
    info.programLabel = "Orca Whirlpool (CLMM)";
    if (u8.length >= 653 && hasDiscriminator(u8, ACCOUNT_DISCRIMINATORS.whirlpool)) {
      // Orca Whirlpool layout: tickSpacing(u16 @41), feeRate(u16 @45, 1e-6), protocolFeeRate(u16 @47, 1e-4 of fee)
      const tickSpacing = readU16LE(u8, 41);
      const feeTierIndex = readU16LE(u8, 43);
      const isFullRangeOnly = tickSpacing >= FULL_RANGE_ONLY_TICK_SPACING_THRESHOLD;
      const rangeSupport = { fullRangeOnly: isFullRangeOnly, supportsConcentrated: !isFullRangeOnly };
      if (feeTierIndex !== tickSpacing) {
        return { ...info, ...rangeSupport, tickSpacing, feeTierIndex, adaptiveFee: true, ...unresolvedFee("unverified-orca-adaptive-fee",
          "Orca adaptive-fee pool cannot be verified from static base feeRate alone") };
      }
      const feeRateRaw = readU16LE(u8, 45);
      const protocolFeeRateRaw = readU16LE(u8, 47);
      const sqrtPriceX64 = readU128LE(u8, 65);
      const spotPriceRaw = (Number(sqrtPriceX64) / 2 ** 64) ** 2;
      const [tokenMintA, tokenVaultA, tokenMintB, tokenVaultB] = [101, 133, 181, 213].map((offset) => readPubkey(u8, offset));
      if (tickSpacing > 0 && feeRateRaw > 0 && protocolFeeRateRaw <= 10_000 && spotPriceRaw > 0 &&
          tokenMintA !== tokenMintB && tokenVaultA !== tokenVaultB &&
          [tokenMintA, tokenVaultA, tokenMintB, tokenVaultB].every((key) => key !== SYSTEM_PROGRAM)) {
        const tickCurrentIndex = new DataView(u8.buffer, u8.byteOffset, u8.byteLength).getInt32(81, true);
        const isSplashPool = tickSpacing === ORCA_SPLASH_TICK_SPACING;
        const feeModel = isSplashPool ? "orca-splash-static" : isFullRangeOnly ? "orca-full-range-only-static" : "orca-static";
        return { ...info, programLabel: isSplashPool ? "Orca Splash Pool (Full-Range)" : info.programLabel,
          ...rangeSupport, feeModel, fullRangeNative: isFullRangeOnly, isSplashPool, tickSpacing, feeTierIndex, tickCurrentIndex,
          sqrtPriceX64: sqrtPriceX64.toString(), spotPriceRaw,
          feeRateRaw, protocolFeeRateRaw, tokenMintA, tokenVaultA, tokenMintB, tokenVaultB,
          ...verifiedFee(feeRateRaw / 10_000, protocolFeeRateRaw / 100) };
      }
    }
  } else if (owner === DEX_PROGRAMS.RAYDIUM_CLMM) {
    info.programLabel = "Raydium CLMM";
    if (u8.length >= 1544 && hasDiscriminator(u8, ACCOUNT_DISCRIMINATORS.raydiumPool)) {
      // Packed PoolState: liquidity starts at 237, status is at 389, DynamicFeeInfo is at 1096.
      const status = u8[389];
      const decimals = [u8[233], u8[234]];
      const sqrtPriceX64 = readU128LE(u8, 253);
      const spotPriceRaw = (Number(sqrtPriceX64) / 2 ** 64) ** 2;
      let fee;
      if ((status & RAYDIUM_CLMM_DISABLED_LP_MASK) !== 0) {
        fee = unresolvedFee("unverified-raydium-dynamic-or-paused", RAYDIUM_CLMM_DISABLED_LP_REASON);
      } else if (u8.subarray(1096, 1176).some((byte) => byte !== 0)) {
        fee = unsupportedRaydiumFee();
      } else if (decimals.some((decimal) => decimal > 18)) {
        fee = unresolvedFee("unverified-mint-decimals", "Raydium CLMM pool mint decimals exceed 18");
      } else if (!(spotPriceRaw > 0)) {
        fee = unresolvedFee("unverified-invalid-pool-account", "Raydium CLMM pool has a zero sqrt price");
      } else {
        fee = unresolvedFee("raydium-ammconfig-pending", "Raydium AmmConfig decoding is pending");
      }
      return {
        ...info,
        ammConfig: readPubkey(u8, 9),
        tokenMintA: readPubkey(u8, 73),
        tokenMintB: readPubkey(u8, 105),
        decimals,
        ...(spotPriceRaw > 0 ? { sqrtPriceX64: sqrtPriceX64.toString(), spotPriceRaw } : {}),
        tickSpacing: readU16LE(u8, 235),
        status,
        ...fee,
      };
    }
  } else if (owner === DEX_PROGRAMS.METEORA_DLMM) {
    info.programLabel = "Meteora DLMM";
    if (u8.length >= 904 && hasDiscriminator(u8, ACCOUNT_DISCRIMINATORS.lbPair)) {
      const status = u8[82];
      if (status !== 0) {
        return { ...info, ...unresolvedFee("unverified-meteora-disabled", "Meteora DLMM pair is disabled") };
      }
      const baseFactor = readU16LE(u8, 8);
      const protocolShare = readU16LE(u8, 32);
      const baseFeePowerFactor = u8[34];
      const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
      const minBinId = dv.getInt32(24, true);
      const maxBinId = dv.getInt32(28, true);
      const activeId = dv.getInt32(76, true);
      if (minBinId < MIN_DLMM_BIN_ID || maxBinId > MAX_DLMM_BIN_ID || minBinId >= maxBinId ||
          activeId < minBinId || activeId > maxBinId) {
        return { ...info, ...unresolvedFee("unverified-meteora-bin-bounds", "Meteora DLMM bin bounds or active bin are invalid") };
      }
      const binStep = readU16LE(u8, 80);
      const spotPriceRaw = (1 + binStep / 10_000) ** activeId;
      const feeRatePct = baseFactor * binStep * 10 ** baseFeePowerFactor / 1_000_000;
      if (baseFactor > 0 && binStep > 0 && protocolShare <= 10_000 && feeRatePct <= 100 &&
          Number.isFinite(spotPriceRaw) && spotPriceRaw > 0) {
        return { ...info, minBinId, maxBinId, activeId, status, spotPriceRaw,
          baseFactor, protocolShare, baseFeePowerFactor, binStep, feeRateModel: "base-fee",
          tokenMintA: readPubkey(u8, 88), tokenMintB: readPubkey(u8, 120),
          ...verifiedFee(feeRatePct, protocolShare / 100) };
      }
    }
  } else if (owner === DEX_PROGRAMS.RAYDIUM_AMM_V4) {
    info.programLabel = "Raydium AMM v4 (Constant-Product)";
    if (u8.length >= 752) {
      const status = readU64LE(u8, 0);
      if (status !== 6n && status !== 1n) {
        return { ...info, ...unresolvedFee("unverified-raydium-amm-status", "Raydium AMM v4 must allow swaps and deposits") };
      }
      const tokenMintA = readPubkey(u8, 400);
      const tokenMintB = readPubkey(u8, 432);
      const [tradeFeeNumerator, tradeFeeDenominator, pnlNumerator, pnlDenominator, swapFeeNumerator, swapFeeDenominator] =
        [144, 152, 160, 168, 176, 184].map((offset) => readU64LE(u8, offset));
      if (tokenMintA !== tokenMintB && tokenMintA !== SYSTEM_PROGRAM && tokenMintB !== SYSTEM_PROGRAM &&
          tradeFeeNumerator > 0n && tradeFeeDenominator >= tradeFeeNumerator &&
          pnlDenominator > 0n && pnlDenominator >= pnlNumerator &&
          swapFeeNumerator > 0n && swapFeeDenominator >= swapFeeNumerator) {
        return {
          ...info,
          fullRangeNative: true,
          status: status.toString(),
          tokenMintA,
          tokenMintB,
          tradeFeeNumerator: tradeFeeNumerator.toString(),
          tradeFeeDenominator: tradeFeeDenominator.toString(),
          pnlNumerator: pnlNumerator.toString(),
          pnlDenominator: pnlDenominator.toString(),
          swapFeeNumerator: swapFeeNumerator.toString(),
          swapFeeDenominator: swapFeeDenominator.toString(),
          ...verifiedFee(Number(swapFeeNumerator) / Number(swapFeeDenominator) * 100,
            Number(pnlNumerator) / Number(pnlDenominator) * 100),
        };
      }
    }
  } else {
    const reason = account ? "Account owner has no supported on-chain fee decoder" : "Pool account was not found on Solana Mainnet";
    return { ...info, ...unresolvedFee("unverified-unsupported-program", reason) };
  }

  return { ...info, ...unresolvedFee("unverified-invalid-pool-account", "Pool account layout or fee fields failed validation") };
}

function decodeRaydiumConfig(account, slot) {
  if (account?.owner !== DEX_PROGRAMS.RAYDIUM_CLMM) return null;
  const bytes = accountBytes(account);
  if (!hasDiscriminator(bytes, ACCOUNT_DISCRIMINATORS.raydiumConfig)) return null;
  if (bytes.length !== 117 || bytes.subarray(57, 61).some((byte) => byte !== 0) ||
      bytes.subarray(93, 117).some((byte) => byte !== 0)) return unsupportedRaydiumFee();
  // Raydium AmmConfig: protocolFeeRate(u32 @43), tradeFeeRate(u32 @47), tickSpacing(u16 @51), fundFeeRate(u32 @53)
  const protocolFeeRaw = readU32LE(bytes, 43);
  const tradeFeeRaw = readU32LE(bytes, 47);
  const tickSpacing = readU16LE(bytes, 51);
  const fundFeeRaw = readU32LE(bytes, 53);
  const nonLpFeeRaw = protocolFeeRaw + fundFeeRaw;
  if (tradeFeeRaw === 0 || tradeFeeRaw > 1_000_000 || nonLpFeeRaw > 1_000_000 || tickSpacing === 0) return null;
  return {
    tradeFeeRaw, protocolFeeRaw, fundFeeRaw, tickSpacing, ammConfigSlot: slot, feeMode: "static-ammconfig",
    ...verifiedFee(tradeFeeRaw / 10_000, nonLpFeeRaw / 10_000),
  };
}

function cacheRpcResult(cache, key, value) {
  cache.set(key, { value, expiresAt: Date.now() + RPC_CACHE_TTL_MS });
  if (cache.size > 200) cache.delete(cache.keys().next().value);
}

const ACCOUNT_QUERY = { encoding: "base64", commitment: "finalized" };

async function loadAmmV4Spot(address, account, env) {
  const vaultOffsets = [336, 368];
  const vaults = vaultOffsets.map((offset) => readPubkey(accountBytes(account), offset));
  if (vaults.includes(SYSTEM_PROGRAM) || vaults[0] === vaults[1]) return null;
  // Read the vault balances and accrued protocol PnL at the same finalized slot.
  const result = await solanaRpc("getMultipleAccounts", [[address, ...vaults], ACCOUNT_QUERY], env);
  if (!Array.isArray(result?.value) || result.value.length !== 3 || !Number.isSafeInteger(result.context?.slot)) {
    throw Object.assign(new Error("Raydium AMM v4 vault account lookup is incomplete"),
      { code: "SOLANA_RPC_UNAVAILABLE", status: 503, rpcUnavailable: true });
  }
  const [poolAccount, ...vaultAccounts] = result.value;
  const bytes = accountBytes(poolAccount);
  if (poolAccount?.owner !== DEX_PROGRAMS.RAYDIUM_AMM_V4 || bytes.length < 752 ||
      !vaultOffsets.every((offset, i) => readPubkey(bytes, offset) === vaults[i])) return null;
  const pool = decodeDexPool({}, poolAccount, result.context.slot);
  if (!pool.rpcVerified) return null;
  const decimals = [32, 40].map((offset) => Number(readU64LE(bytes, offset)));
  if (decimals.some((value) => value > 18)) return null;
  const reserves = vaultAccounts.map((vault, i) => {
    const data = accountBytes(vault);
    if (vault?.owner !== SPL_TOKEN_PROGRAM || data.length !== 165 || data[108] !== 1 ||
        readPubkey(data, 0) !== [pool.tokenMintA, pool.tokenMintB][i]) return 0n;
    return readU64LE(data, 64) - readU64LE(bytes, 192 + i * 8);
  });
  if (reserves.some((amount) => amount <= 0n)) return null;
  return { ...pool, decimals, spotPriceRaw: Number(reserves[1]) / Number(reserves[0]) };
}

/**
 * Decode REAL on-chain Solana DEX pool parameters (fee tier, protocol cut, tick/bin spacing, owner program)
 * in batched `getMultipleAccounts` RPC calls directly from Solana Mainnet!
 */
export async function inspectDexPoolsOnChain(pools = [], env = {}, { fresh = false, includeSpot = false } = {}) {
  const byAddress = new Map();
  const uncached = new Map();
  let slot = null;

  for (const pool of pools) {
    const address = pool.address;
    if (!isValidSolanaAddress(address)) {
      byAddress.set(address, { ownerProgram: null, programLabel: pool.dexId,
        ...unresolvedFee("unverified-invalid-pool-account", "Invalid Solana pool address") });
      continue;
    }
    const hit = poolRpcCache.get(address);
    if (!fresh && !includeSpot && hit && Date.now() < hit.expiresAt) {
      byAddress.set(address, hit.value);
      slot = Math.max(slot ?? 0, hit.value.slot);
    } else {
      uncached.set(address, pool);
    }
  }
  if (!uncached.size) return { slot, byAddress };

  const addresses = [...uncached.keys()];
  let result;
  try {
    result = await solanaRpc("getMultipleAccounts", [addresses, ACCOUNT_QUERY], env);
    if (!Array.isArray(result?.value) || result.value.length !== addresses.length ||
        !Number.isSafeInteger(result.context?.slot)) {
      throw Object.assign(new Error("Incomplete Solana pool account response"),
        { code: "SOLANA_RPC_UNAVAILABLE", status: 503, rpcUnavailable: true });
    }
  } catch (err) {
    for (const [address, pool] of uncached) {
      byAddress.set(address, { ownerProgram: null, programLabel: pool.dexId,
        ...(err.code === "SOLANA_RPC_UNAVAILABLE" ? { rpcUnavailable: true } : {}),
        ...unresolvedFee("rpc-unavailable", "Solana Mainnet pool account lookup failed") });
    }
    return { slot, byAddress };
  }

  const pending = new Map();
  const pendingMints = new Map();
  for (const [index, address] of addresses.entries()) {
    const account = result.value[index];
    const decoded = decodeDexPool(uncached.get(address), account, result.context.slot);
    if (includeSpot && decoded.rpcVerified && decoded.ownerProgram === DEX_PROGRAMS.RAYDIUM_AMM_V4) {
      try {
        const spot = await loadAmmV4Spot(address, account, env);
        if (spot) {
          Object.assign(decoded, spot);
          slot = Math.max(slot ?? 0, spot.slot);
        }
      } catch (err) {
        if (err?.code === "SOLANA_RPC_UNAVAILABLE") {
          byAddress.set(address, { ...decoded, rpcUnavailable: true,
            ...unresolvedFee("rpc-unavailable", "Raydium AMM v4 vault RPC lookup failed") });
          continue;
        }
        throw err;
      }
    }
    byAddress.set(address, decoded);
    if (decoded.feeSource === "raydium-ammconfig-pending") pending.set(address, decoded.ammConfig);
    if (decoded.rpcVerified && (decoded.ownerProgram === DEX_PROGRAMS.ORCA_WHIRLPOOL ||
        decoded.ownerProgram === DEX_PROGRAMS.METEORA_DLMM)) {
      pendingMints.set(address, [decoded.tokenMintA, decoded.tokenMintB]);
    }
  }

  // Resolve Raydium CLMM AmmConfig accounts in one batched RPC call to get exact tradeFeeRate + protocolCut + fundCut
  if (pending.size) {
    const configs = [...new Set(pending.values())];
    let rpcUnavailable = false;
    let rpcThrew = false;
    const cfgResult = await solanaRpc("getMultipleAccounts", [configs, ACCOUNT_QUERY], env).catch((err) => {
      rpcThrew = true;
      rpcUnavailable = err.code === "SOLANA_RPC_UNAVAILABLE";
      return null;
    });
    const configSlot = cfgResult?.context?.slot;
    const decodedConfigs = new Map();
    const configLookupOk = Number.isSafeInteger(configSlot) && Array.isArray(cfgResult?.value) &&
      cfgResult.value.length === configs.length;
    if (!rpcThrew && !configLookupOk) rpcUnavailable = true;
    if (configLookupOk) {
      configs.forEach((address, index) => {
        decodedConfigs.set(address, decodeRaydiumConfig(cfgResult.value[index], configSlot));
      });
    }
    for (const [address, config] of pending) {
      const pool = byAddress.get(address);
      const decoded = decodedConfigs.get(config);
      let fee = decoded;
      if (!configLookupOk) {
        fee = unresolvedFee("rpc-unavailable", "Raydium AmmConfig RPC lookup failed");
      } else if (!decoded || (decoded.rpcVerified && decoded.tickSpacing !== pool.tickSpacing)) {
        fee = unresolvedFee("unverified-ammconfig-unavailable", "Raydium AmmConfig account is missing or failed binary validation");
      }
      byAddress.set(address, { ...pool, ...fee, ...(rpcUnavailable ? { rpcUnavailable } : {}) });
    }
  }

  if (pendingMints.size) {
    const mints = [...new Set([...pendingMints.values()].flat())];
    let rpcUnavailable = false;
    let rpcThrew = false;
    const mintResult = await solanaRpc("getMultipleAccounts", [mints, ACCOUNT_QUERY], env).catch((err) => {
      rpcThrew = true;
      rpcUnavailable = err.code === "SOLANA_RPC_UNAVAILABLE";
      return null;
    });
    const lookupOk = Array.isArray(mintResult?.value) && mintResult.value.length === mints.length &&
      Number.isSafeInteger(mintResult.context?.slot);
    if (!rpcThrew && !lookupOk) rpcUnavailable = true;
    const mintDecimals = new Map();
    if (lookupOk) {
      for (const [index, account] of mintResult.value.entries()) {
        if (![SPL_TOKEN_PROGRAM, TOKEN_2022_PROGRAM].includes(account?.owner)) continue;
        const bytes = accountBytes(account);
        const isMint = account.owner === SPL_TOKEN_PROGRAM ? bytes.length === 82 :
          bytes.length === 82 || (bytes.length > 165 && bytes[165] === 1);
        if (isMint && bytes[45] === 1 && bytes[44] <= 18) mintDecimals.set(mints[index], bytes[44]);
      }
    }
    for (const [address, pair] of pendingMints) {
      const pool = byAddress.get(address);
      if (!lookupOk) {
        byAddress.set(address, { ...pool, ...(rpcUnavailable ? { rpcUnavailable } : {}),
          ...unresolvedFee("rpc-unavailable", "Solana Mainnet mint decimals RPC lookup failed") });
      } else if (!pair.every((mint) => mintDecimals.has(mint))) {
        byAddress.set(address, { ...pool, ...unresolvedFee("unverified-mint-decimals", "Pool mint accounts are missing or have invalid decimals") });
      } else {
        pool.decimals = pair.map((mint) => mintDecimals.get(mint));
      }
    }
  }

  for (const address of addresses) {
    const value = byAddress.get(address);
    if (value.rpcVerified) {
      value.tokenMints = [value.tokenMintA, value.tokenMintB];
      cacheRpcResult(poolRpcCache, address, value);
    }
  }

  return { slot: Math.max(slot ?? 0, result.context.slot), byAddress };
}

function readU128LE(bytes, offset) {
  return readU64LE(bytes, offset) + (readU64LE(bytes, offset + 8) << 64n);
}

export function decodeTradedEventBytes(bytes) {
  if (bytes.length !== 121 || !hasDiscriminator(bytes, ORCA_TRADED_DISCRIMINATOR) || bytes[40] > 1) return null;
  const preSqrtPrice = readU128LE(bytes, 41);
  const postSqrtPrice = readU128LE(bytes, 57);
  const [inputAmount, outputAmount, inputTransferFee, outputTransferFee, lpFee, protocolFee] =
    [73, 81, 89, 97, 105, 113].map((offset) => readU64LE(bytes, offset));
  if (preSqrtPrice < ORCA_MIN_SQRT_PRICE || preSqrtPrice > ORCA_MAX_SQRT_PRICE ||
      postSqrtPrice < ORCA_MIN_SQRT_PRICE || postSqrtPrice > ORCA_MAX_SQRT_PRICE ||
      inputAmount <= inputTransferFee || outputAmount < outputTransferFee ||
      lpFee + protocolFee > inputAmount - inputTransferFee) return null;
  return { whirlpool: readPubkey(bytes, 8), aToB: bytes[40] === 1, dataBase64: bytesToBase64(bytes),
    preSqrtPrice, postSqrtPrice, inputAmount, outputAmount, inputTransferFee, outputTransferFee, lpFee, protocolFee };
}

export function decodeTradedEvents(logMessages, poolAddress) {
  const events = [];
  const invocationStack = [];
  if (!Array.isArray(logMessages)) throw new Error("Missing finalized transaction logs");
  for (const [logIndex, log] of logMessages.entries()) {
    if (log === "Log truncated") throw new Error("Finalized transaction logs were truncated");
    const invoke = /^Program (\S+) invoke \[(\d+)\]$/.exec(log);
    if (invoke) {
      invocationStack.length = Number(invoke[2]) - 1;
      invocationStack.push(invoke[1]);
      continue;
    }
    const exit = /^Program (\S+) (?:success|failed:.*)$/.exec(log);
    if (exit && exit[1] === invocationStack.at(-1)) invocationStack.pop();
    if (invocationStack.at(-1) !== DEX_PROGRAMS.ORCA_WHIRLPOOL || !log.startsWith("Program data: ")) continue;
    let bytes;
    try {
      bytes = base64ToBytes(log.slice("Program data: ".length));
    } catch {
      continue;
    }
    if (!hasDiscriminator(bytes, ORCA_TRADED_DISCRIMINATOR)) continue;
    if (bytes.length < 40) throw new Error("Orca Traded event is missing its pool address");
    if (readPubkey(bytes, 8) !== poolAddress) continue;
    const event = decodeTradedEventBytes(bytes);
    if (!event) throw new Error("Malformed Orca Traded event for the requested pool");
    events.push({ ...event, logIndex });
  }
  return events;
}

export function checkOrcaVaultDeltas(tx, pool, events) {
  const meta = tx.meta;
  const keys = tx.transaction.message.accountKeys ?? [];
  const keyAddresses = keys.map((key) => typeof key === "string" ? key : key.pubkey);
  if (!keys.some((key) => key?.source === "lookupTable")) {
    const loaded = [...(meta.loadedAddresses?.writable ?? []), ...(meta.loadedAddresses?.readonly ?? [])];
    if (loaded.length && !loaded.every((key) => keyAddresses.includes(key))) keyAddresses.push(...loaded);
  }
  const getDelta = (vault, mint) => {
    const index = keyAddresses.indexOf(vault);
    const pre = meta.preTokenBalances?.find((entry) => entry.accountIndex === index && entry.mint === mint)?.uiTokenAmount?.amount;
    const post = meta.postTokenBalances?.find((entry) => entry.accountIndex === index && entry.mint === mint)?.uiTokenAmount?.amount;
    return /^\d+$/.test(pre ?? "") && /^\d+$/.test(post ?? "") ? BigInt(post) - BigInt(pre) : null;
  };
  return reconcileOrcaVaultDeltas(pool, events, getDelta(pool.tokenVaultA, pool.tokenMintA),
    getDelta(pool.tokenVaultB, pool.tokenMintB));
}

export function reconcileOrcaVaultDeltas(pool, events, deltaA, deltaB) {
  let expectedA = 0n;
  let expectedB = 0n;
  for (const event of events) {
    const netInput = event.inputAmount - event.inputTransferFee;
    expectedA += event.aToB ? netInput : -event.outputAmount;
    expectedB += event.aToB ? -event.outputAmount : netInput;
  }
  const available = deltaA !== null && deltaB !== null;
  const vaultDeltaVerified = available && events.length > 0 && deltaA === expectedA && deltaB === expectedB;
  return {
    vaultDeltaVerified,
    status: !available ? "BALANCES_UNAVAILABLE" : vaultDeltaVerified ? "MATCHED" : "TRANSACTION_DELTA_MISMATCH",
    matchedEventCount: events.length,
    tokenVaultA: pool.tokenVaultA,
    tokenVaultB: pool.tokenVaultB,
    expectedDeltaARaw: expectedA.toString(),
    expectedDeltaBRaw: expectedB.toString(),
    observedDeltaARaw: deltaA?.toString() ?? null,
    observedDeltaBRaw: deltaB?.toString() ?? null,
  };
}

export function sqrtPriceToTickIndex(sqrtPriceX64) {
  if (typeof sqrtPriceX64 !== "bigint" || sqrtPriceX64 < ORCA_MIN_SQRT_PRICE || sqrtPriceX64 > ORCA_MAX_SQRT_PRICE) {
    throw new RangeError("Orca Q64.64 sqrt price is out of range");
  }
  let lower = MIN_CLMM_TICK;
  let upper = MAX_CLMM_TICK;
  while (lower < upper) {
    const tick = Math.ceil((lower + upper) / 2);
    if (sqrtPriceFromTickIndex(tick) <= sqrtPriceX64) lower = tick;
    else upper = tick - 1;
  }
  return lower;
}

export function calibrateOrcaTradedEvent(event, { feeRateRaw, protocolFeeRateRaw, tickSpacing }) {
  const preTick = sqrtPriceToTickIndex(event.preSqrtPrice);
  const postTick = sqrtPriceToTickIndex(event.postSqrtPrice);
  const singleTickStep = Math.floor(preTick / tickSpacing) === Math.floor(postTick / tickSpacing);
  return {
    logIndex: event.logIndex,
    tradedEventDataBase64: event.dataBase64,
    aToB: event.aToB,
    inputAmountRaw: event.inputAmount.toString(),
    outputAmountRaw: event.outputAmount.toString(),
    inputTransferFeeRaw: event.inputTransferFee.toString(),
    outputTransferFeeRaw: event.outputTransferFee.toString(),
    preSqrtPriceRaw: event.preSqrtPrice.toString(),
    postSqrtPriceRaw: event.postSqrtPrice.toString(),
    singleTickStep,
    crossedTickSpacingBoundary: !singleTickStep,
    ...calibrateOrcaIntegerFee({ inputAmountRaw: event.inputAmount, inputTransferFeeRaw: event.inputTransferFee,
      feeRateRaw, protocolFeeRateRaw, realizedLpFeeRaw: event.lpFee, realizedProtocolFeeRaw: event.protocolFee }),
  };
}

export async function calibratePoolFeesFromFinalizedTx({
  poolAddress, onchainPool, candidateSignatures = [], env = {}, maxSignatures = 12, maxTransactions = 30,
}) {
  if (!isValidSolanaAddress(poolAddress)) {
    return { verified: false, status: "INVALID_POOL_ADDRESS", poolAddress, reason: "Invalid Solana pool address" };
  }
  const pool = onchainPool ?? (await inspectDexPoolsOnChain([{ address: poolAddress, dexId: "orca" }], env)).byAddress.get(poolAddress);
  const unavailable = (status, reason) => ({ verified: false, status, poolAddress, programLabel: pool?.programLabel ?? null, reason });
  if (pool?.feeSource === "rpc-unavailable") return unavailable("RPC_UNAVAILABLE", pool.blockedReason);
  if (pool?.ownerProgram !== DEX_PROGRAMS.ORCA_WHIRLPOOL) {
    return unavailable("UNSUPPORTED_PROGRAM_FOR_TX_FEE_EVENT", "Finalized fee calibration requires an Orca Whirlpool pool");
  }
  const { feeRateRaw, protocolFeeRateRaw } = pool;
  if (pool.rpcVerified !== true || pool.feeSource !== "solana-rpc-onchain" || pool.adaptiveFee === true ||
      !Number.isInteger(feeRateRaw) || feeRateRaw <= 0 || feeRateRaw > 65_535 ||
      !Number.isInteger(protocolFeeRateRaw) || protocolFeeRateRaw < 0 || protocolFeeRateRaw > 10_000 ||
      !Number.isInteger(pool.tickSpacing) || pool.tickSpacing <= 0 || pool.tickSpacing > 65_535 ||
      (pool.feeTierIndex != null && pool.feeTierIndex !== pool.tickSpacing) ||
      !Number.isSafeInteger(pool.slot) || pool.slot <= 0 ||
      ![pool.tokenMintA, pool.tokenMintB, pool.tokenVaultA, pool.tokenVaultB].every(isValidSolanaAddress)) {
    return unavailable("ONCHAIN_FEE_UNVERIFIED", "Whirlpool fee fields, mints or vaults failed on-chain verification");
  }
  if (!Number.isInteger(maxSignatures) || maxSignatures < 1 || maxSignatures > 1_000 ||
      !Number.isInteger(maxTransactions) || maxTransactions < 1) {
    return unavailable("INVALID_LOOKUP_LIMITS", "Finalized signature and transaction limits must be positive integers");
  }

  const cacheKey = [poolAddress, pool.slot, feeRateRaw, protocolFeeRateRaw, pool.tickSpacing,
    pool.tokenVaultA, pool.tokenVaultB, maxSignatures, maxTransactions].join(":");
  const cached = calibrationCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  const options = { commitment: "finalized" };
  const isValidSignature = (signature) =>
    typeof signature === "string" && /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(signature);
  const transactionLimit = Math.min(maxSignatures, maxTransactions);
  const hintCandidates = [...new Set(candidateSignatures.filter(isValidSignature))]
    .slice(0, Math.min(12, transactionLimit))
    .map((signature) => ({ signature, slot: null, source: "trade-hint" }));
  let candidatesScanned = 0;
  let transactionsLoaded = 0;
  let rpcFailures = 0;
  const skippedMismatches = [];
  async function inspectCandidates(list) {
    for (let i = 0; i < list.length; i += 4) {
      const chunk = list.slice(i, i + 4);
      candidatesScanned += chunk.length;
      const transactions = await Promise.all(chunk.map((entry) => solanaRpc("getTransaction", [
        entry.signature,
        { ...options, encoding: "jsonParsed", maxSupportedTransactionVersion: 1 },
      ], env).catch(() => {
        rpcFailures++;
        return null;
      })));
      for (const [index, tx] of transactions.entries()) {
        if (tx == null) continue;
        transactionsLoaded++;
        const entry = chunk[index];
        if (tx?.meta?.err !== null || !Number.isSafeInteger(tx.slot) || tx.slot <= 0 ||
            (entry.slot !== null && tx.slot !== entry.slot) ||
            tx.transaction?.signatures?.[0] !== entry.signature || !tx.transaction?.message ||
            !Array.isArray(tx.meta.logMessages)) continue;
        let events;
        try {
          events = decodeTradedEvents(tx.meta.logMessages, poolAddress);
        } catch (err) {
          skippedMismatches.push({ signature: entry.signature, slot: tx.slot, reason: err.message });
          continue;
        }
        if (!events.length) continue;
        const calibratedEvents = events.map((event) => calibrateOrcaTradedEvent(event, pool));
        const allEventsExactMatch = calibratedEvents.every((event) => event.exactIntegerMatch === true);
        const allEventsSingleTickStep = calibratedEvents.every((event) => event.singleTickStep === true);
        const vaultBalanceCheck = checkOrcaVaultDeltas(tx, pool, events);
        if (!allEventsExactMatch || !allEventsSingleTickStep || vaultBalanceCheck.vaultDeltaVerified !== true) {
          skippedMismatches.push({ signature: entry.signature, slot: tx.slot, allEventsExactMatch,
            allEventsSingleTickStep,
            mismatchedEventLogIndices: calibratedEvents
              .filter((event) => !event.exactIntegerMatch || !event.singleTickStep).map((event) => event.logIndex),
            vaultBalanceCheck });
          continue;
        }
        const [first] = calibratedEvents;
        return {
          ...first,
          verified: true,
          poolAddress,
          programLabel: pool.programLabel,
          ownerProgram: pool.ownerProgram,
          signature: entry.signature,
          slot: tx.slot,
          blockTime: tx.blockTime ?? entry.blockTime ?? null,
          commitment: options.commitment,
          discoverySource: entry.source === "trade-hint" ? "coingecko-trade-hint-rpc-verified" : "solana-rpc-signatures",
          solscanUrl: `https://solscan.io/tx/${entry.signature}`,
          eventLogIndex: first.logIndex,
          direction: first.aToB ? "A_TO_B" : "B_TO_A",
          inputMint: first.aToB ? pool.tokenMintA : pool.tokenMintB,
          outputMint: first.aToB ? pool.tokenMintB : pool.tokenMintA,
          feeRateRaw,
          protocolFeeRateRaw,
          poolStateSlot: pool.slot,
          slotDelta: Math.abs(pool.slot - tx.slot),
          allEventsExactMatch,
          allEventsSingleTickStep,
          calibrationScope: "fixed-fee-single-tick-step",
          events: calibratedEvents,
          vaultDeltaVerified: true,
          vaultBalanceCheck,
          skippedMismatches,
        };
      }
    }
    return null;
  }

  let signatureLookupFailed = false;
  let result = await inspectCandidates(hintCandidates);
  if (!result && candidatesScanned < transactionLimit) {
    const signatures = await solanaRpc("getSignaturesForAddress", [poolAddress, { ...options, limit: maxSignatures }], env)
      .catch(() => null);
    if (Array.isArray(signatures)) {
      const checkedHints = new Set(hintCandidates.map((entry) => entry.signature));
      const rpcCandidates = signatures.filter((entry) => entry?.err === null &&
        isValidSignature(entry.signature) && !checkedHints.has(entry.signature) &&
        Number.isSafeInteger(entry.slot) && entry.slot > 0 &&
        (!entry.confirmationStatus || entry.confirmationStatus === "finalized"))
        .slice(0, transactionLimit - candidatesScanned);
      result = await inspectCandidates(rpcCandidates);
    } else if (!hintCandidates.length) {
      return unavailable("RPC_UNAVAILABLE", "Finalized signature lookup failed");
    } else {
      signatureLookupFailed = true;
    }
  }
  if (result) {
    cacheRpcResult(calibrationCache, cacheKey, result);
    return result;
  }
  if (candidatesScanned > 0 && transactionsLoaded === 0 && rpcFailures > 0 && skippedMismatches.length === 0) {
    return { ...unavailable("RPC_UNAVAILABLE", "Finalized transaction lookup failed across sampled candidates"),
      skippedMismatches, rpcFailures, candidatesScanned, poolStateSlot: pool.slot };
  }
  if (signatureLookupFailed) {
    return { ...unavailable("RPC_UNAVAILABLE", "Finalized signature lookup failed"),
      skippedMismatches, rpcFailures, candidatesScanned, poolStateSlot: pool.slot };
  }
  return { ...unavailable("CALIBRATION_UNVERIFIED", "No finalized transaction in the bounded sample reconciled every event and both vaults"),
    skippedMismatches, rpcFailures, candidatesScanned, poolStateSlot: pool.slot };
}

const MAX_U64 = (1n << 64n) - 1n;

function parseTransferFee(fee) {
  const { epoch, transferFeeBasisPoints: bps, maximumFee } = fee ?? {};
  const isUnsignedInteger = (value) => typeof value === "string" ? /^\d+$/.test(value) :
    Number.isInteger(value) && value >= 0;
  if (!isUnsignedInteger(epoch) || !Number.isSafeInteger(Number(epoch)) ||
      !Number.isInteger(bps) || bps < 0 || bps > 10_000 || !isUnsignedInteger(maximumFee)) return null;
  const maxRaw = BigInt(maximumFee);
  const roundedCap = typeof maximumFee === "number" && !Number.isSafeInteger(maximumFee);
  if (maxRaw > (roundedCap ? MAX_U64 + 1n : MAX_U64)) return null;
  return { epoch: Number(epoch), bps, maxRaw, roundedCap };
}

function transferFeeRequirement(fees, currentEpoch, netRaw) {
  if (fees.some((fee) => fee === null)) return { transferFeeUnverified: true };
  const [older, newer] = fees;
  if ((older.bps > 0 || newer.bps > 0) && currentEpoch === null) return { transferFeeUnverified: true };
  const { bps, maxRaw, roundedCap } = currentEpoch >= newer.epoch ? newer : older;
  const meta = { transferFeeBps: bps, maximumFeeRaw: roundedCap ? null : maxRaw.toString() };
  let feeRaw = 0n;
  if (netRaw > 0n && netRaw <= MAX_U64 && bps > 0 && maxRaw > 0n) {
    if (bps === 10_000) {
      if (roundedCap) return { ...meta, transferFeeUnverified: true };
      feeRaw = maxRaw;
    } else {
      const divisor = BigInt(10_000 - bps);
      const uncapped = (netRaw * BigInt(bps) + divisor - 1n) / divisor;
      // jsonParsed can round u64 caps. Use a rounded value only when the cap cannot affect the fee.
      if (roundedCap && uncapped > BigInt(Number.MAX_SAFE_INTEGER) && Number(uncapped) >= Number(maxRaw)) {
        return { ...meta, transferFeeUnverified: true };
      }
      feeRaw = uncapped < maxRaw ? uncapped : maxRaw;
    }
  }
  const grossRaw = netRaw + feeRaw;
  if (grossRaw > MAX_U64) {
    return { ...meta, overflowsU64: true };
  }
  return { ...meta, grossRaw };
}

function requiredTokenUnits(required, decimals) {
  if (!Number.isFinite(required) || required < 0) throw new Error("Invalid required token amount");
  // Scale the decimal representation before rounding up to a whole base unit.
  const [mantissa, exponent = "0"] = String(required).split("e");
  const [whole, fraction = ""] = mantissa.split(".");
  const units = BigInt(whole + fraction);
  const shift = decimals + Number(exponent) - fraction.length;
  if (shift >= 0) return units * 10n ** BigInt(shift);
  const divisor = 10n ** BigInt(-shift);
  return (units + divisor - 1n) / divisor;
}

/**
 * Read-only Solana Mainnet Wallet LP Readiness check using pure-JS Ed25519 ATA PDA derivation
 * with non-indexed account reads for mint owners, wallet and token accounts.
 */
export async function checkWalletLpReadiness({
  wallet,
  baseMint,
  quoteMint,
  baseSymbol,
  quoteSymbol,
  requiredBase = 0,
  requiredQuote = 0,
  ownerProgram = null,
  dlmmBinCount = null,
  dlmmMinBinId = null,
  dlmmMaxBinId = null,
  env = {},
}) {
  if (!isValidSolanaAddress(wallet)) {
    throw new Error("Invalid Solana wallet public key");
  }

  const mints = [baseMint, quoteMint];
  if (!mints.every(isValidSolanaAddress)) throw new Error("Invalid Solana token mint");
  const validMints = [...new Set(mints)];
  const mintState = new Map();
  const mainnet = { verifyMainnet: true };
  const mintAccounts = await solanaRpc("getMultipleAccounts",
    [validMints, { encoding: "jsonParsed", commitment: "finalized" }], env, mainnet);
  if (!Array.isArray(mintAccounts?.value) || mintAccounts.value.length !== validMints.length) {
    throw Object.assign(new Error("Token mint account lookup is incomplete"),
      { code: "SOLANA_RPC_UNAVAILABLE", status: 503, rpcUnavailable: true });
  }
  validMints.forEach((mint, index) => {
    const acct = mintAccounts.value[index];
    const owner = acct?.owner;
    if (owner !== SPL_TOKEN_PROGRAM && owner !== TOKEN_2022_PROGRAM) {
      throw new Error("Token mint unavailable or owned by an unsupported token program");
    }
    const parsed = acct.data?.parsed;
    const decimals = parsed?.info?.decimals;
    if ((parsed?.type != null && parsed.type !== "mint") || !Number.isInteger(decimals) ||
        decimals < 0 || decimals > 18 || (mint === WSOL_MINT && decimals !== 9)) {
      throw new Error("Token mint decimals could not be verified");
    }
    const extensions = owner === TOKEN_2022_PROGRAM ? parsed.info.extensions ?? [] : [];
    if (!Array.isArray(extensions) || extensions.some((ext) => ext?.extension === "unparseableExtension")) {
      throw new Error("Token-2022 mint extensions could not be verified");
    }
    const mintPaused = extensions.some((ext) =>
      (ext?.extension === "pausable" || ext?.extension === "pausableConfig") && ext?.state?.paused === true);
    const mintNonTransferable = extensions.some((ext) => ext?.extension === "nonTransferable");
    const transferFee = extensions.find((ext) => ext?.extension === "transferFeeConfig");
    const fees = transferFee ? [transferFee.state?.olderTransferFee, transferFee.state?.newerTransferFee].map(parseTransferFee) : null;
    mintState.set(mint, { owner, decimals, mintPaused, mintNonTransferable, fees });
  });
  let currentEpoch = null;
  if ([...mintState.values()].some(({ fees }) => fees?.some((fee) => fee?.bps > 0))) {
    const epochInfo = await solanaRpc("getEpochInfo", [{ commitment: "finalized" }], env, mainnet).catch(() => null);
    const mintSlot = mintAccounts.context?.slot;
    if (!Number.isSafeInteger(mintSlot) || mintSlot < 0 ||
        !Number.isSafeInteger(epochInfo?.absoluteSlot) || epochInfo.absoluteSlot < mintSlot ||
        !Number.isSafeInteger(epochInfo.epoch) || epochInfo.epoch < 0) {
      throw Object.assign(new Error("Finalized epoch could not be verified at or after the mint account slot"),
        { code: "SOLANA_RPC_UNAVAILABLE", status: 503, rpcUnavailable: true });
    }
    currentEpoch = epochInfo.epoch;
  }
  const [baseAta, quoteAta] = await Promise.all(mints.map((mint) =>
    deriveAssociatedTokenAddress(wallet, mint, mintState.get(mint).owner)));

  const queryAddrs = [wallet, baseAta, quoteAta];
  const res = await solanaRpc("getMultipleAccounts", [queryAddrs, { encoding: "jsonParsed" }], env, mainnet);
  const vals = res?.value;
  if (!Array.isArray(vals) || vals.length !== queryAddrs.length) {
    throw Object.assign(new Error("Wallet account lookup is incomplete"),
      { code: "SOLANA_RPC_UNAVAILABLE", status: 503, rpcUnavailable: true });
  }
  const lamports = vals[0]?.lamports ?? 0;
  if (!(typeof lamports === "string" ? /^\d+$/.test(lamports) : Number.isSafeInteger(lamports) && lamports >= 0)) {
    throw new Error("Wallet lamports could not be verified");
  }
  const nativeLamports = BigInt(lamports);
  let requiredSolReserveLamports = DEFAULT_GAS_RESERVE_LAMPORTS;
  if (ownerProgram === DEX_PROGRAMS.METEORA_DLMM) {
    const positions = Math.max(1, Math.ceil((dlmmBinCount || 70) / 70));
    const minArrayIndex = Math.floor(dlmmMinBinId / 70);
    const maxArrayIndex = Math.floor(dlmmMaxBinId / 70);
    const hasBounds = Number.isInteger(dlmmMinBinId) && Number.isInteger(dlmmMaxBinId) && dlmmMaxBinId >= dlmmMinBinId;
    const binArrays = hasBounds ? maxArrayIndex - minArrayIndex + 1 : positions + 1;
    const needsBitmapExtension = hasBounds && (minArrayIndex < -512 || maxArrayIndex > 511);
    const missingAtas = new Set([baseAta, quoteAta].filter((_, i) => vals[i + 1] === null));
    requiredSolReserveLamports = BigInt(positions) * METEORA_POSITION_RENT_LAMPORTS +
      BigInt(binArrays) * METEORA_BIN_ARRAY_RENT_LAMPORTS +
      (needsBitmapExtension ? METEORA_BITMAP_EXTENSION_RENT_LAMPORTS : 0n) +
      BigInt(missingAtas.size) * ASSOCIATED_TOKEN_ACCOUNT_RENT_LAMPORTS +
      METEORA_TX_BUFFER_LAMPORTS;
  } else if (ownerProgram === DEX_PROGRAMS.RAYDIUM_CLMM || ownerProgram === DEX_PROGRAMS.ORCA_WHIRLPOOL) {
    requiredSolReserveLamports = CONCENTRATED_LP_RESERVE_LAMPORTS;
  }
  const deployableLamports = nativeLamports > requiredSolReserveLamports ? nativeLamports - requiredSolReserveLamports : 0n;
  const hasGasSol = nativeLamports >= requiredSolReserveLamports;
  const readiness = (acct, mint, symbol, ata, amount) => {
    const info = acct?.data?.parsed?.info;
    const rawAmount = acct === null ? "0" : info?.tokenAmount?.amount;
    if (typeof rawAmount !== "string" || !/^\d+$/.test(rawAmount)) {
      throw new Error("Wallet token balance could not be verified");
    }
    const rawAtaAmount = BigInt(rawAmount);
    if (rawAtaAmount > MAX_U64) throw new Error("Wallet token balance exceeds u64");
    const accountFrozen = info?.state === "frozen";
    const { decimals, mintPaused, mintNonTransferable, fees } = mintState.get(mint);
    const scale = 10 ** decimals;
    const required = Number(amount);
    const requiredNetRaw = requiredTokenUnits(required, decimals);
    const fee = fees ? transferFeeRequirement(fees, currentEpoch, requiredNetRaw) : {};
    const {
      transferFeeUnverified = false, transferFeeBps = null, maximumFeeRaw = null, overflowsU64 = false,
      grossRaw } = fee;
    const requiredGrossRaw = grossRaw ?? requiredNetRaw;
    const overflow = overflowsU64 || requiredGrossRaw > MAX_U64;
    const splRaw = accountFrozen || mintPaused || mintNonTransferable ? 0n : rawAtaAmount;
    const transferableRaw = splRaw + (mint === WSOL_MINT && !mintPaused && !mintNonTransferable ? deployableLamports : 0n);
    const sufficient = transferableRaw >= requiredGrossRaw;
    return { symbol, mint, ata, accountFrozen, mintPaused, mintNonTransferable,
      transferFeeUnverified, transferFeeBps, maximumFeeRaw, overflowsU64: overflow,
      grossRequired: grossRaw === undefined ? null : Number(grossRaw) / scale,
      frozenBalance: accountFrozen ? Number(rawAtaAmount) / scale : 0, balance: Number(transferableRaw) / scale,
      required: Number(required.toFixed(6)), deficit: sufficient ? 0 : Number(requiredGrossRaw - transferableRaw) / scale,
      ready: !accountFrozen && !mintPaused && !mintNonTransferable && !transferFeeUnverified && !overflow && sufficient };
  };
  const base = readiness(vals[1], baseMint, baseSymbol, baseAta, requiredBase);
  const quote = readiness(vals[2], quoteMint, quoteSymbol, quoteAta, requiredQuote);

  return {
    wallet,
    slot: res?.context?.slot ?? null,
    nativeSol: Number((Number(nativeLamports) / 1e9).toFixed(6)),
    gasReserveSol: Number(requiredSolReserveLamports) / 1e9,
    requiredSolReserveLamports: requiredSolReserveLamports.toString(),
    requiredSolReserveSol: Number(requiredSolReserveLamports) / 1e9,
    deployableNativeSol: Number(deployableLamports) / 1e9,
    hasGasSol,
    base,
    quote,
    transferFeeUnverified: base.transferFeeUnverified || quote.transferFeeUnverified,
    readyToDeploy: hasGasSol && base.ready && quote.ready,
  };
}

function encodeCompactU16(val) {
  const out = [];
  let rem = val;
  for (;;) {
    let elem = rem & 0x7f;
    rem >>= 7;
    if (rem === 0) {
      out.push(elem);
      break;
    }
    elem |= 0x80;
    out.push(elem);
  }
  return out;
}

/**
 * Pure-JS Solana Legacy Transaction builder invoking SPL Memo Program v2
 * (zero SOL transfer — pure on-chain LP plan risk attestation).
 */
export function buildUnsignedMemoTransaction({ feePayerBase58, recentBlockhashBase58, memoText }) {
  const feePayer = decodeBase58(feePayerBase58);
  const memoProgram = decodeBase58(SPL_MEMO_PROGRAM_V2);
  const blockhash = decodeBase58(recentBlockhashBase58);
  if (feePayer.length !== 32) throw new Error("Invalid feePayer pubkey length");
  if (blockhash.length !== 32) throw new Error("Invalid recentBlockhash length");

  const memoBytes = new TextEncoder().encode(String(memoText || "SOLYIELD_LP_V1").slice(0, 260));
  const msg = [];
  // Header: numRequiredSignatures=1, numReadonlySignedAccounts=0, numReadonlyUnsignedAccounts=1
  msg.push(1, 0, 1);
  // Account keys: [feePayer, SPL_MEMO_PROGRAM_V2]
  msg.push(...encodeCompactU16(2));
  msg.push(...feePayer, ...memoProgram);
  // Recent blockhash
  msg.push(...blockhash);
  // Instructions (1): programIdIndex=1, accounts=[0], data=memoBytes
  msg.push(...encodeCompactU16(1));
  msg.push(1);
  msg.push(...encodeCompactU16(1), 0);
  msg.push(...encodeCompactU16(memoBytes.length), ...memoBytes);

  // Wire TX: 1 empty 64-byte signature slot (populated by wallet on sign) + message
  const tx = new Uint8Array(1 + 64 + msg.length);
  tx[0] = 1;
  tx.set(msg, 65);

  return {
    transactionBase64: bytesToBase64(tx),
    memoText: String(memoText || "").slice(0, 260),
    memoProgram: SPL_MEMO_PROGRAM_V2,
    byteLength: tx.length,
  };
}

/**
 * Fetch live Solana Mainnet blockhash & optionally run zero-gas `simulateTransaction` verification.
 */
export async function buildVerifiedMainnetLpPlanTx({ feePayerBase58, memoText, simulate = false, env = {} }) {
  const bhRes = await solanaRpc("getLatestBlockhash", [{ commitment: "finalized" }], env, { verifyMainnet: true });
  const recentBlockhash = bhRes?.value?.blockhash;
  if (!recentBlockhash) throw new Error("Failed to fetch Solana Mainnet latest blockhash");

  const tx = buildUnsignedMemoTransaction({
    feePayerBase58,
    recentBlockhashBase58: recentBlockhash,
    memoText,
  });

  let simulation = null;
  if (simulate) {
    const simRes = await solanaRpc(
      "simulateTransaction",
      [tx.transactionBase64, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true }],
      env,
      { verifyMainnet: true },
    );
    const value = simRes && typeof simRes === "object" && simRes.value;
    simulation = value && typeof value === "object" && Object.hasOwn(value, "err") && Array.isArray(value.logs)
      ? { ok: value.err === null, err: value.err, logs: value.logs, unitsConsumed: value.unitsConsumed ?? null,
        slot: simRes.context?.slot ?? null }
      : { ok: false, err: "MALFORMED_SIMULATION_RESPONSE", logs: [], unitsConsumed: 0, slot: null };
  }

  return {
    network: "solana-mainnet-beta",
    recentBlockhash,
    lastValidBlockHeight: bhRes?.value?.lastValidBlockHeight ?? null,
    ...tx,
    simulation,
  };
}
