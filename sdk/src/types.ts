import type { PublicKey } from "@solana/web3.js";

export interface Terms {
  failedRefundFeeBps: number;
  graduationFeeBps: number;
  creationFeeLamports: bigint;
  durationSecs: number;
  /** The price drops once every this many seconds. */
  stepSecs: number;
  migrationGraceSecs: number;
  totalSupply: bigint;
  saleSupply: bigint;
  /** Lamports per 1,000 tokens at the open. */
  startPrice: bigint;
  /** Lamports per 1,000 tokens at the last step. */
  floorPrice: bigint;
}

export interface PoolSettings {
  program: PublicKey;
  ammConfig: PublicKey;
  rentReserveLamports: bigint;
}

export interface ConfigInfo {
  admin: PublicKey;
  feeRecipient: PublicKey;
  pool: PoolSettings;
  paused: boolean;
  terms: Terms;
}

export type LaunchStatus = "active" | "graduated" | "migrated";

/**
 * What a user can do with a launch right now:
 *  live       sale running; buys open at the current price, nobody can exit
 *  failed     sale ended without selling out; everyone can be refunded
 *  graduated  sold out; waiting for the pool
 *  stalled    sold out but no pool inside the grace period; full refunds open
 *  migrated   pool live; tokens and overpayments claimable
 */
export type LaunchPhase = "live" | "failed" | "graduated" | "stalled" | "migrated";

export interface LaunchInfo {
  address: PublicKey;
  creator: PublicKey;
  mint: PublicKey;
  status: LaunchStatus;
  terms: Terms;
  createdAt: number;
  deadline: number;
  graduatedAt: number;
  /** Price at sell-out (lamports per 1,000 tokens); 0 until then. */
  clearingPrice: bigint;
  tokensSold: bigint;
  solEscrowed: bigint;
  /** Raydium pool, set once migrated. */
  pool: PublicKey | null;
}

export interface PositionInfo {
  address: PublicKey;
  owner: PublicKey;
  launch: PublicKey;
  solPaid: bigint;
  tokens: bigint;
}

export interface TokenMeta {
  name: string;
  symbol: string;
  uri: string;
}

export function launchPhase(l: Pick<LaunchInfo, "status" | "deadline" | "graduatedAt" | "terms">, nowSecs: number): LaunchPhase {
  if (l.status === "migrated") return "migrated";
  if (l.status === "graduated") {
    return nowSecs >= l.graduatedAt + l.terms.migrationGraceSecs ? "stalled" : "graduated";
  }
  if (nowSecs >= l.deadline) return "failed";
  return "live";
}

/** Fee (in bps) a refund would be charged right now, or null if refunds are closed. */
export function refundFeeBps(l: Pick<LaunchInfo, "status" | "deadline" | "graduatedAt" | "terms">, nowSecs: number): number | null {
  switch (launchPhase(l, nowSecs)) {
    case "failed":
      return l.terms.failedRefundFeeBps;
    case "stalled":
      return 0;
    default:
      return null;
  }
}
