import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export const RPC_URL = process.env.RPC_URL ?? "http://127.0.0.1:8899";

export function loadOrCreateKeypair(path: string): Keypair {
  if (existsSync(path)) return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path, "utf8"))));
  const kp = Keypair.generate();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify([...kp.secretKey]), { mode: 0o600 });
  return kp;
}

/** Localnet/devnet only: top a wallet up to at least `sol`. */
export async function fund(connection: Connection, wallet: PublicKey, sol: number) {
  const have = await connection.getBalance(wallet);
  if (have >= sol * LAMPORTS_PER_SOL) return;
  const sig = await connection.requestAirdrop(wallet, sol * LAMPORTS_PER_SOL - have);
  const latest = await connection.getLatestBlockhash();
  await connection.confirmTransaction({ signature: sig, ...latest }, "confirmed");
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
