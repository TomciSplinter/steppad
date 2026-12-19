import { StepPadClient, withComputeBudget } from "@step-pad/sdk";
import { useConnection } from "@solana/wallet-adapter-react";
import { useAppWallet } from "./wallet";
import { Transaction, type Signer, type TransactionInstruction } from "@solana/web3.js";
import { useCallback, useMemo, useState } from "react";

export function useClient() {
  const { connection } = useConnection();
  return useMemo(() => new StepPadClient(connection), [connection]);
}

/** Turn wallet and program errors into something a person can act on. */
export function explain(e: unknown): string {
  const msg = (e as Error)?.message ?? String(e);
  if (/User rejected|rejected the request/i.test(msg)) return "You cancelled the transaction in your wallet.";
  const known: [RegExp, string][] = [
    [/SlippageExceeded/, "The price or supply changed before your buy landed. Try again."],
    [/DeadlinePassed/, "This sale has ended."],
    [/NotActive/, "This sale has sold out, so it’s no longer open for buys."],
    [/RefundClosed/, "Refunds open only if a sale ends without selling out."],
    [/BuyTooSmall/, "The smallest buy is 0.001 SOL."],
    [/Paused/, "Launches and buys are paused right now. Refunds still work."],
    [/Unauthorized/, "Only the admin wallet can do this."],
    [/insufficient (funds|lamports)/i, "Your wallet doesn’t have enough SOL for this."],
    [/Simulation failed/, "This transaction would fail right now, so it wasn’t sent. Check your SOL balance and try again."],
    [/blockhash not found|block height exceeded/i, "The network was slow and the transaction expired. Try again."],
  ];
  for (const [re, text] of known) if (re.test(msg)) return text;
  return msg.length > 160 ? `${msg.slice(0, 160)}…` : msg;
}

export type TxState =
  | { status: "idle" }
  | { status: "pending"; label: string }
  | { status: "done"; label: string; signature: string }
  | { status: "error"; message: string };

/** Sign with the connected wallet, send, and wait for confirmation. */
export function useSend() {
  const { connection } = useConnection();
  const wallet = useAppWallet();
  const [state, setState] = useState<TxState>({ status: "idle" });

  const send = useCallback(
    async (label: string, ixs: TransactionInstruction[], units: number, signers: Signer[] = []) => {
      if (!wallet.publicKey) {
        setState({ status: "error", message: "Connect a wallet first." });
        return null;
      }
      setState({ status: "pending", label });
      try {
        const latest = await connection.getLatestBlockhash("confirmed");
        const tx = new Transaction({ feePayer: wallet.publicKey, ...latest }).add(...withComputeBudget(ixs, units));
        // Check the transaction first: wallets block requests they can't simulate.
        const sim = await connection.simulateTransaction(tx);
        if (sim.value.err) {
          throw new Error(`Simulation failed: ${(sim.value.logs ?? []).join(" ").slice(-600) || JSON.stringify(sim.value.err)}`);
        }
        let signature: string;
        if (wallet.signTransaction) {
          // The wallet signs first, then any extra signer (a new coin's mint key),
          // and we send it ourselves. This is the order Phantom asks for.
          const signed = await wallet.signTransaction(tx);
          for (const s of signers) signed.partialSign(s);
          signature = await connection.sendRawTransaction(signed.serialize(), { preflightCommitment: "confirmed" });
        } else if (wallet.sendTransaction) {
          signature = await wallet.sendTransaction(tx, connection, { signers });
        } else {
          throw new Error("This wallet can't sign transactions.");
        }
        const res = await connection.confirmTransaction({ signature, ...latest }, "confirmed");
        if (res.value.err) throw new Error("The transaction failed on-chain.");
        setState({ status: "done", label, signature });
        return signature;
      } catch (e) {
        setState({ status: "error", message: explain(e) });
        return null;
      }
    },
    [connection, wallet],
  );

  return { state, send, reset: () => setState({ status: "idle" }) };
}
