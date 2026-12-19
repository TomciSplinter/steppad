import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  Transaction,
  TransactionInstruction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";

/** Compute units to request per instruction type. Measured, with headroom. */
export const COMPUTE_UNITS = {
  createLaunch: 150_000,
  buy: 60_000,
  refund: 60_000,
  claimTokens: 100_000,
  migrate: 400_000,
} as const;

export function withComputeBudget(
  ixs: TransactionInstruction[],
  units: number,
  priorityMicroLamports = 0,
): TransactionInstruction[] {
  const out = [ComputeBudgetProgram.setComputeUnitLimit({ units })];
  if (priorityMicroLamports > 0) {
    out.push(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: priorityMicroLamports }));
  }
  return [...out, ...ixs];
}

/** Sign with keypairs and send. For scripts and bots, not browsers. */
export async function sendIxs(
  connection: Connection,
  payer: Keypair,
  ixs: TransactionInstruction[],
  opts: { signers?: Keypair[]; units?: number; priorityMicroLamports?: number } = {},
): Promise<string> {
  const tx = new Transaction().add(
    ...(opts.units ? withComputeBudget(ixs, opts.units, opts.priorityMicroLamports) : ixs),
  );
  return sendAndConfirmTransaction(connection, tx, [payer, ...(opts.signers ?? [])], {
    commitment: "confirmed",
  });
}
