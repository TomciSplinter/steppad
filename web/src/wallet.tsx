// One wallet interface for the whole site: browser wallets, plus email sign-in when configured.
// Always: browser wallets (Phantom, Solflare...) through wallet-adapter.
// When VITE_PRIVY_APP_ID is set: also "continue with email", which gives the visitor a Privy embedded wallet.
import { PrivyProvider, usePrivy } from "@privy-io/react-auth";
import { useExportWallet, useSignTransaction, useWallets } from "@privy-io/react-auth/solana";
import { createSolanaRpc, createSolanaRpcSubscriptions } from "@solana/kit";
import { useWallet } from "@solana/wallet-adapter-react";
import { useWalletModal, WalletMultiButton } from "@solana/wallet-adapter-react-ui";
import { PublicKey, Transaction } from "@solana/web3.js";
import React, { createContext, useCallback, useContext, useMemo, useState } from "react";
import { CLUSTER, RPC_URL } from "./config";

export const PRIVY_APP_ID: string | undefined = import.meta.env.VITE_PRIVY_APP_ID || undefined;
const CHAIN = CLUSTER === "mainnet-beta" ? ("solana:mainnet" as const) : ("solana:devnet" as const);

export type AppWallet = {
  publicKey: PublicKey | null;
  /** "browser" = Phantom and friends, "email" = Privy embedded wallet. */
  kind: "browser" | "email" | null;
  signTransaction?: (tx: Transaction) => Promise<Transaction>;
  /** Only browser wallets that can't sign without sending. */
  sendTransaction?: ReturnType<typeof useWallet>["sendTransaction"];
  /** Open the "how do you want to connect" choice. */
  connect: () => void;
};

const ChoiceCtx = createContext<{ open: boolean; setOpen: (v: boolean) => void }>({ open: false, setOpen: () => {} });

function useBrowserWallet(): AppWallet {
  const w = useWallet();
  const { setVisible } = useWalletModal();
  return useMemo(
    () => ({
      publicKey: w.publicKey,
      kind: w.publicKey ? ("browser" as const) : null,
      signTransaction: w.signTransaction ? (tx: Transaction) => w.signTransaction!(tx) : undefined,
      sendTransaction: w.sendTransaction,
      connect: () => setVisible(true),
    }),
    [w.publicKey, w.signTransaction, w.sendTransaction, setVisible],
  );
}

function useEmbedded() {
  const { ready, authenticated } = usePrivy();
  const { wallets } = useWallets();
  const embedded = ready && authenticated ? wallets.find((x) => x.standardWallet.name === "Privy") : undefined;
  return embedded;
}

function useBrowserOrEmailWallet(): AppWallet {
  const browser = useBrowserWallet();
  const { setOpen } = useContext(ChoiceCtx);
  const embedded = useEmbedded();
  const { signTransaction } = useSignTransaction();
  const address = embedded?.address;
  return useMemo(() => {
    if (browser.publicKey) return browser;
    if (embedded && address) {
      return {
        publicKey: new PublicKey(address),
        kind: "email" as const,
        signTransaction: async (tx: Transaction) => {
          const bytes = tx.serialize({ requireAllSignatures: false, verifySignatures: false });
          const { signedTransaction } = await signTransaction({ transaction: new Uint8Array(bytes), wallet: embedded, chain: CHAIN });
          return Transaction.from(signedTransaction);
        },
        connect: () => setOpen(true),
      };
    }
    return { publicKey: null, kind: null, connect: () => setOpen(true) };
  }, [browser, embedded, address, signTransaction, setOpen]);
}

/** The connected wallet, whichever way the visitor connected. */
export const useAppWallet: () => AppWallet = PRIVY_APP_ID ? useBrowserOrEmailWallet : useBrowserWallet;

function ConnectChoice() {
  const { open, setOpen } = useContext(ChoiceCtx);
  const { setVisible } = useWalletModal();
  const { login } = usePrivy();
  if (!open) return null;
  return (
    <div className="choice-back" onClick={() => setOpen(false)} role="presentation">
      <div className="panel choice" role="dialog" aria-label="Connect" onClick={(e) => e.stopPropagation()}>
        <h3>Connect to Step Pad</h3>
        <button className="btn wide" onClick={() => { setOpen(false); setVisible(true); }}>Use a wallet (Phantom, Solflare…)</button>
        <button className="btn ghost wide" onClick={() => { setOpen(false); login(); }}>Continue with email</button>
        <p className="hint">Email sign-in creates a Solana wallet for you, provided by Privy. You can export its key any time.</p>
      </div>
    </div>
  );
}

function EmailWalletButton() {
  const { logout } = usePrivy();
  const { exportWallet } = useExportWallet();
  const embedded = useEmbedded();
  const [menu, setMenu] = useState(false);
  const [copied, setCopied] = useState(false);
  if (!embedded) return null;
  const a = embedded.address;
  const copy = async () => { try { await navigator.clipboard.writeText(a); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* clipboard blocked */ } };
  return (
    <div className="ewallet">
      <button className="wallet-adapter-button wallet-adapter-button-trigger" onClick={() => setMenu((m) => !m)} aria-expanded={menu}>
        {a.slice(0, 4)}..{a.slice(-4)}
      </button>
      {menu && (
        <div className="panel ewallet-menu">
          <p className="hint">Your Step Pad wallet. Send SOL to this address to fund it.</p>
          <code>{a}</code>
          <button className="btn wide" onClick={copy}>{copied ? "Copied" : "Copy address"}</button>
          <button className="btn ghost wide" onClick={() => exportWallet({ address: a })}>Export private key</button>
          <button className="btn ghost wide" onClick={() => { setMenu(false); logout(); }}>Log out</button>
        </div>
      )}
    </div>
  );
}

function PrivyHeaderButton() {
  const browser = useWallet();
  const embedded = useEmbedded();
  const { setOpen } = useContext(ChoiceCtx);
  if (browser.publicKey || browser.connecting) return <WalletMultiButton />;
  if (embedded) return <EmailWalletButton />;
  return <button className="wallet-adapter-button wallet-adapter-button-trigger" onClick={() => setOpen(true)}>Connect</button>;
}

/** The button in the top bar. */
export const WalletButton: React.FC = PRIVY_APP_ID ? PrivyHeaderButton : () => <WalletMultiButton />;

/** Goes inside the wallet-adapter providers. Adds Privy only when an app id is configured. */
export function AppWalletProvider({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const set = useCallback((v: boolean) => setOpen(v), []);
  if (!PRIVY_APP_ID) return <>{children}</>;
  return (
    <PrivyProvider
      appId={PRIVY_APP_ID}
      config={{
        loginMethods: ["email"],
        appearance: { walletChainType: "solana-only", theme: "light", accentColor: "#0014cc", logo: "/favicon.svg" },
        embeddedWallets: { solana: { createOnLogin: "users-without-wallets" } },
        solana: {
          rpcs: {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- kit's cluster-typed clients vs Privy's wider type
            [CHAIN]: { rpc: createSolanaRpc(RPC_URL) as any, rpcSubscriptions: createSolanaRpcSubscriptions(RPC_URL.replace(/^http/, "ws")) as any },
          },
        },
      }}
    >
      <ChoiceCtx.Provider value={{ open, setOpen: set }}>
        {children}
        <ConnectChoice />
      </ChoiceCtx.Provider>
    </PrivyProvider>
  );
}
