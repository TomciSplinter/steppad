/**
 * Falling-price sale math. Mirrors programs/step_pad/src/auction.rs exactly,
 * so a quote computed here matches what the program does on-chain.
 *
 * Prices are lamports per PRICE_UNIT token base units (1,000 whole tokens).
 */
import type { Terms } from "./types";

export const PRICE_UNIT = 1_000_000_000n;

export interface BuyQuote {
  /** Tokens received (base units). */
  tokensOut: bigint;
  /** Lamports charged; less than solIn only on the final fill. */
  solCost: bigint;
  /** True if this buy takes the last token on sale. */
  sellsOut: boolean;
}

type SaleTerms = Pick<Terms, "startPrice" | "floorPrice" | "durationSecs" | "stepSecs" | "saleSupply" | "totalSupply">;

const ceilDiv = (a: bigint, b: bigint) => a / b + (a % b === 0n ? 0n : 1n);

export const totalSteps = (t: Pick<Terms, "durationSecs" | "stepSecs">) => Math.floor(t.durationSecs / t.stepSecs);

/** Steps taken after `elapsed` seconds (0 at the open, totalSteps at the floor). */
export const stepsAt = (t: Pick<Terms, "durationSecs" | "stepSecs">, elapsed: number) =>
  Math.min(Math.floor(Math.max(0, elapsed) / t.stepSecs), totalSteps(t));

/** Price after `elapsed` seconds, in lamports per 1,000 tokens. */
export function priceAt(t: SaleTerms, elapsed: number): bigint {
  const n = BigInt(totalSteps(t));
  const steps = BigInt(stepsAt(t, elapsed));
  return t.startPrice - ((t.startPrice - t.floorPrice) * steps) / n;
}

/** Seconds until the next price drop, or null at the floor. */
export function secsToNextStep(t: SaleTerms, elapsed: number): number | null {
  const s = stepsAt(t, elapsed);
  if (s >= totalSteps(t)) return null;
  return (s + 1) * t.stepSecs - Math.max(0, elapsed);
}

export const costOf = (tokens: bigint, price: bigint) => ceilDiv(tokens * price, PRICE_UNIT);

export function quoteBuy(price: bigint, remaining: bigint, solIn: bigint): BuyQuote {
  const tokens = (solIn * PRICE_UNIT) / price;
  if (tokens >= remaining) {
    let cost = costOf(remaining, price);
    if (cost > solIn) cost = solIn;
    return { tokensOut: remaining, solCost: cost, sellsOut: true };
  }
  return { tokensOut: tokens, solCost: solIn, sellsOut: false };
}

/** What a buyer gets back after a sell-out. */
export function overpaid(solPaid: bigint, tokens: bigint, clearingPrice: bigint): bigint {
  const fair = costOf(tokens, clearingPrice);
  return solPaid > fair ? solPaid - fair : 0n;
}

/** Lamports to buy everything left at `price`. */
export const solToSellOut = (t: SaleTerms, tokensSold: bigint, price: bigint) => costOf(t.saleSupply - tokensSold, price);

/** SOL per one whole token (6 decimals) for a price in lamports per 1,000 tokens. */
export const solPerToken = (price: bigint) => Number(price) / 1e9 / 1000;

/** Fully diluted value in SOL at `price` (whole supply priced at it). */
export const fdvSol = (t: Pick<Terms, "totalSupply">, price: bigint) => Number((t.totalSupply * price) / PRICE_UNIT) / 1e9;

/** SOL the whole sale raises if it sells out at `price`. */
export const raiseAt = (t: Pick<Terms, "saleSupply">, price: bigint) => Number((t.saleSupply * price) / PRICE_UNIT) / 1e9;

/** Share of the sale sold, 0 to 1. */
export const progress = (t: Pick<Terms, "saleSupply">, tokensSold: bigint) =>
  Number((tokensSold * 10_000n) / t.saleSupply) / 10_000;

export const bpsOf = (amount: bigint, bps: number) => (amount * BigInt(bps)) / 10_000n;
