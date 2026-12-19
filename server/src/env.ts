import { PROGRAM_ID } from "@step-pad/sdk";
import { Keypair } from "@solana/web3.js";
import { join } from "node:path";
import { existsSync, readFileSync } from "node:fs";

const num = (name: string, fallback: number) => {
  const v = process.env[name];
  return v === undefined || v === "" ? fallback : Number(v);
};

export const env = {
  rpcUrl: process.env.RPC_URL ?? "http://127.0.0.1:8899",
  port: num("PORT", 8787),
  host: process.env.HOST ?? "0.0.0.0",
  /** Where the SQLite file, uploaded images and metadata are kept. */
  // One folder per deployed program, so a redeploy at a new address starts with a clean database.
  dataDir: join(process.env.DATA_DIR ?? "./data", PROGRAM_ID.toBase58().slice(0, 8)),
  /** Public base URL of this server. Goes into on-chain metadata URIs. */
  publicUrl: (process.env.PUBLIC_URL ?? "http://127.0.0.1:8787").replace(/\/$/, ""),
  /** Browser origins allowed to call the API. Comma separated, or * for any. */
  corsOrigin: process.env.CORS_ORIGIN ?? "*",
  /** How often to re-read chain state and history. */
  pollMs: num("POLL_MS", 4000),
  /** Keeper wallet: a path to a keypair file, or the JSON array itself. */
  keeperKeypair: process.env.KEEPER_KEYPAIR ?? "",
  keeperPollMs: num("KEEPER_POLL_MS", 5000),
  /** Deliver tokens to buyers after migration. Costs the keeper ~0.002 SOL each. */
  keeperAutoClaim: (process.env.KEEPER_AUTO_CLAIM ?? "true") !== "false",
  /** Priority fee for keeper transactions, in micro-lamports per compute unit. */
  priorityMicroLamports: num("PRIORITY_MICRO_LAMPORTS", 0),
};

export function loadKeypair(source: string): Keypair {
  const raw = existsSync(source) ? readFileSync(source, "utf8") : source;
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(raw)));
}
