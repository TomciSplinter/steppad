// Set at build time: VITE_RPC_URL, VITE_API_URL and VITE_CLUSTER in the host's environment variables.
export const RPC_URL = import.meta.env.VITE_RPC_URL ?? "http://127.0.0.1:8899";
export const API_URL = (import.meta.env.VITE_API_URL ?? "http://127.0.0.1:8787").replace(/\/$/, "");
export const CLUSTER = import.meta.env.VITE_CLUSTER ?? "custom";

export function explorer(kind: "tx" | "address", id: string) {
  const q =
    CLUSTER === "mainnet-beta"
      ? ""
      : CLUSTER === "devnet"
        ? "?cluster=devnet"
        : `?cluster=custom&customUrl=${encodeURIComponent(RPC_URL)}`;
  return `https://explorer.solana.com/${kind}/${id}${q}`;
}

export const raydiumSwapUrl = (mint: string) => `https://raydium.io/swap/?inputMint=sol&outputMint=${mint}`;
