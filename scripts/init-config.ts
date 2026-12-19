// One-time setup after deploying to devnet or mainnet (or `--update` later).
//
//   RPC_URL=https://api.devnet.solana.com \
//   ADMIN_KEYPAIR=~/.config/solana/id.json \
//   FEE_RECIPIENT=<wallet that receives fees; must already hold some SOL> \
//   POOL_PROGRAM=devnet \
//   npx tsx scripts/init-config.ts
//
// POOL_PROGRAM is "mainnet", "devnet" or a program id. The Raydium fee tier
// is found from AMM_CONFIG_INDEX (default 0) and printed before anything is
// sent, so you can check its fees. Terms take the same env overrides as
// setup-localnet.ts (DURATION_SECS, EARLY_EXIT_FEE_BPS, ...).
import {
  RAYDIUM_CPMM_DEVNET,
  RAYDIUM_CPMM_MAINNET,
  RAYDIUM_FEE_RECEIVER,
  StepPadClient,
  configPda,
  sendIxs,
} from "@step-pad/sdk";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { RPC_URL } from "./lib";
import { defaultTerms } from "./setup-localnet";

const need = (name: string) => {
  const v = process.env[name];
  if (!v) throw new Error(`Set ${name}`);
  return v;
};
const update = process.argv.includes("--update");
const admin = Keypair.fromSecretKey(
  Uint8Array.from(JSON.parse(readFileSync(need("ADMIN_KEYPAIR").replace(/^~/, homedir()), "utf8"))),
);
const feeRecipient = new PublicKey(need("FEE_RECIPIENT"));
const poolArg = need("POOL_PROGRAM");
const poolProgram =
  poolArg === "mainnet" ? RAYDIUM_CPMM_MAINNET : poolArg === "devnet" ? RAYDIUM_CPMM_DEVNET : new PublicKey(poolArg);
if (!RAYDIUM_FEE_RECEIVER[poolProgram.toBase58()]) throw new Error("Unknown pool program: add its fee receiver to sdk/src/constants.ts");

const index = Number(process.env.AMM_CONFIG_INDEX ?? 0);
const indexBytes = Buffer.alloc(2);
indexBytes.writeUInt16BE(index);
const [ammConfig] = PublicKey.findProgramAddressSync([Buffer.from("amm_config"), indexBytes], poolProgram);

const connection = new Connection(RPC_URL, "confirmed");
const client = new StepPadClient(connection);

const cfg = await connection.getAccountInfo(ammConfig);
if (!cfg || !cfg.owner.equals(poolProgram)) throw new Error(`Raydium fee tier ${index} (${ammConfig.toBase58()}) does not exist on this cluster`);
const tradeFee = cfg.data.readBigUInt64LE(12);
const createPoolFee = cfg.data.readBigUInt64LE(36);
if (cfg.data[9] !== 0) throw new Error("This Raydium fee tier has pool creation disabled; pick another AMM_CONFIG_INDEX");
if ((await connection.getBalance(feeRecipient)) === 0) throw new Error("FEE_RECIPIENT holds no SOL. Fund it first, or small fees sent to it will fail.");

const terms = defaultTerms();
const pool = { program: poolProgram, ammConfig, rentReserveLamports: BigInt(process.env.POOL_RENT_RESERVE_LAMPORTS ?? 50_000_000) };

console.log("rpc            ", RPC_URL);
console.log("admin          ", admin.publicKey.toBase58());
console.log("fee recipient  ", feeRecipient.toBase58());
console.log("pool program   ", poolProgram.toBase58());
console.log("raydium tier   ", `${ammConfig.toBase58()} (index ${index}, trade fee ${Number(tradeFee) / 10_000}%, pool creation fee ${Number(createPoolFee) / 1e9} SOL)`);
console.log("sale length    ", terms.durationSecs, "seconds, one step every", terms.stepSecs, "seconds");
console.log("prices         ", `${Number(terms.startPrice) / 1e6} → ${Number(terms.floorPrice) / 1e6} SOL per 1M tokens`);
console.log("fees (bps)     ", `failed refund ${terms.failedRefundFeeBps}, sell-out ${terms.graduationFeeBps}`);

const existing = await client.config();
if (existing && !update) throw new Error(`Config ${configPda().toBase58()} already exists (admin ${existing.admin.toBase58()}). Pass --update to change it.`);
if (!existing && update) throw new Error("No config yet: run without --update.");
const ix = existing
  ? await client.updateConfig({ admin: admin.publicKey, terms, feeRecipient, pool })
  : await client.initializeConfig({ admin: admin.publicKey, terms, feeRecipient, pool });
console.log(existing ? "updated:" : "initialized:", await sendIxs(connection, admin, [ix]));
