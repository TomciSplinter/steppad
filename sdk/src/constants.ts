import { PublicKey } from "@solana/web3.js";
import idl from "./idl/step_pad.json";

export const PROGRAM_ID = new PublicKey(idl.address);
export const TOKEN_PROGRAM_ID = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
export const TOKEN_2022_PROGRAM_ID = new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
export const ASSOCIATED_TOKEN_PROGRAM_ID = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
export const WSOL_MINT = new PublicKey("So11111111111111111111111111111111111111112");

export const TOKEN_DECIMALS = 6;
export const LAMPORTS_PER_SOL = 1_000_000_000n;
export const MIN_BUY_LAMPORTS = 1_000_000n;

/** Raydium CPMM program ids. */
export const RAYDIUM_CPMM_MAINNET = new PublicKey("CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C");
export const RAYDIUM_CPMM_DEVNET = new PublicKey("DRaycpLY18LhpbydsBWbVJtxpNv9oXPgjRSfpF2bWpYb");

/**
 * Raydium's pool-creation fee receiver. It is a constant compiled into each
 * Raydium deployment, not something stored on-chain, so it is listed here
 * per program id (values from raydium-io/raydium-cp-swap, lib.rs).
 */
export const RAYDIUM_FEE_RECEIVER: Record<string, PublicKey> = {
  [RAYDIUM_CPMM_MAINNET.toBase58()]: new PublicKey("DNXgeM9EiiaAbaWvwjHj9fQQLAX5ZsfHyvmYUNRAdNC8"),
  [RAYDIUM_CPMM_DEVNET.toBase58()]: new PublicKey("3oE58BKVt8KuYkGxx8zBojugnymWmBiyafWgMrnb6eYy"),
};
