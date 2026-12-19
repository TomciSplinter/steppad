import "./polyfill";

import "@fontsource-variable/bricolage-grotesque";
import "@fontsource-variable/figtree";
import "@solana/wallet-adapter-react-ui/styles.css";
import "./styles.css";

import { ConnectionProvider, WalletProvider } from "@solana/wallet-adapter-react";
import { WalletModalProvider } from "@solana/wallet-adapter-react-ui";
import React from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Link, NavLink, Route, Routes } from "react-router-dom";
import { Icon, Logo } from "./components";
import { RPC_URL } from "./config";
import { Admin } from "./pages/Admin";
import { Create } from "./pages/Create";
import { Home } from "./pages/Home";
import { How } from "./pages/How";
import { Launch } from "./pages/Launch";
import { Portfolio } from "./pages/Portfolio";
import { AppWalletProvider, WalletButton } from "./wallet";

function Shell() {
  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <Link to="/" className="brand"><Logo />step pad</Link>
          <nav className="nav" aria-label="Main">
            <NavLink to="/" end>Coins</NavLink>
            <NavLink to="/create">Launch</NavLink>
            <NavLink to="/me">My buys</NavLink>
            <NavLink to="/how">How it works</NavLink>
          </nav>
          <WalletButton />
        </div>
      </header>
      <nav className="tabbar" aria-label="Main">
        <NavLink to="/" end><Icon name="coins" />Coins</NavLink>
        <NavLink to="/create"><Icon name="plus" />Launch</NavLink>
        <NavLink to="/me"><Icon name="wallet" />My buys</NavLink>
        <NavLink to="/how"><Icon name="info" />How it works</NavLink>
      </nav>
      <main>
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/create" element={<Create />} />
          <Route path="/coin/:mint" element={<Launch />} />
          <Route path="/me" element={<Portfolio />} />
          <Route path="/how" element={<How />} />
          <Route path="/admin" element={<Admin />} />
          <Route path="*" element={<div className="wrap empty">That page doesn’t exist. <Link to="/">See all coins</Link>.</div>} />
        </Routes>
      </main>
      <footer className="footer">
        <div className="wrap">
          <p>
            When a sale sells out, every buyer pays the clearing price and gets back anything they paid above
            it. If a sale doesn’t sell out, buyers get back what they paid minus the fee shown before you buy.
            Neither covers price drops after a coin starts trading. Memecoins are high risk. Step Pad is in
            beta and its contract has not had a professional audit yet, so keep amounts small.{" "}
            <Link to="/how">How it works</Link>
          </p>
        </div>
      </footer>
    </>
  );
}

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ConnectionProvider endpoint={RPC_URL} config={{ commitment: "confirmed" }}>
      {/* Wallets that support the Wallet Standard (Phantom, Solflare, Backpack...) are found automatically. */}
      <WalletProvider wallets={[]} autoConnect>
        <WalletModalProvider>
          <AppWalletProvider>
            <BrowserRouter>
              <Shell />
            </BrowserRouter>
          </AppWalletProvider>
        </WalletModalProvider>
      </WalletProvider>
    </ConnectionProvider>
  </React.StrictMode>,
);
