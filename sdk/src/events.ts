import { BorshCoder, EventParser } from "@coral-xyz/anchor";
import type { PublicKey } from "@solana/web3.js";
import { PROGRAM_ID } from "./constants";
import idl from "./idl/step_pad.json";

export type PadEvent =
  | { type: "LaunchCreated"; launch: PublicKey; mint: PublicKey; creator: PublicKey; name: string; symbol: string; deadline: number; startPrice: bigint; floorPrice: bigint }
  | { type: "Bought"; launch: PublicKey; buyer: PublicKey; solPaid: bigint; tokens: bigint; price: bigint; tokensSold: bigint; solEscrowed: bigint }
  | { type: "Refunded"; launch: PublicKey; owner: PublicKey; solReturned: bigint; fee: bigint; tokensReturned: bigint; tokensSold: bigint; solEscrowed: bigint }
  | { type: "Graduated"; launch: PublicKey; mint: PublicKey; clearingPrice: bigint; solEscrowed: bigint }
  | { type: "Migrated"; launch: PublicKey; mint: PublicKey; pool: PublicKey; poolSol: bigint; poolTokens: bigint; tokensBurned: bigint; lpBurned: bigint; fee: bigint; clearingPrice: bigint }
  | { type: "Claimed"; launch: PublicKey; owner: PublicKey; tokens: bigint; solReturned: bigint };

// The raw IDL keeps Rust's names (PascalCase events, snake_case fields).
const parser = new EventParser(PROGRAM_ID, new BorshCoder(idl as any));
const big = (v: { toString(): string }) => BigInt(v.toString());

/** Extract Step Pad events from a transaction's log messages. */
export function parseEvents(logs: string[]): PadEvent[] {
  const out: PadEvent[] = [];
  for (const { name, data: d } of parser.parseLogs(logs) as Iterable<{ name: string; data: any }>) {
    switch (name) {
      case "LaunchCreated":
        out.push({ type: name, launch: d.launch, mint: d.mint, creator: d.creator, name: d.name, symbol: d.symbol, deadline: Number(d.deadline), startPrice: big(d.start_price), floorPrice: big(d.floor_price) });
        break;
      case "Bought":
        out.push({ type: name, launch: d.launch, buyer: d.buyer, solPaid: big(d.sol_paid), tokens: big(d.tokens), price: big(d.price), tokensSold: big(d.tokens_sold), solEscrowed: big(d.sol_escrowed) });
        break;
      case "Refunded":
        out.push({ type: name, launch: d.launch, owner: d.owner, solReturned: big(d.sol_returned), fee: big(d.fee), tokensReturned: big(d.tokens_returned), tokensSold: big(d.tokens_sold), solEscrowed: big(d.sol_escrowed) });
        break;
      case "Graduated":
        out.push({ type: name, launch: d.launch, mint: d.mint, clearingPrice: big(d.clearing_price), solEscrowed: big(d.sol_escrowed) });
        break;
      case "Migrated":
        out.push({ type: name, launch: d.launch, mint: d.mint, pool: d.pool, poolSol: big(d.pool_sol), poolTokens: big(d.pool_tokens), tokensBurned: big(d.tokens_burned), lpBurned: big(d.lp_burned), fee: big(d.fee), clearingPrice: big(d.clearing_price) });
        break;
      case "Claimed":
        out.push({ type: name, launch: d.launch, owner: d.owner, tokens: big(d.tokens), solReturned: big(d.sol_returned) });
        break;
    }
  }
  return out;
}
