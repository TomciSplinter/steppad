import { COMPUTE_UNITS, quoteBuy, raiseAt, type ConfigInfo } from "@step-pad/sdk";
import { useAppWallet } from "../wallet";
import { Keypair } from "@solana/web3.js";
import { useEffect, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { apiPost } from "../api";
import { explain, useClient, useSend } from "../chain";
import { TxNotice } from "../components";
import { duration, pct, sol, tokens } from "../format";

const MAX_IMAGE_BYTES = 1_500_000;

const readAsDataUrl = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error("Couldn’t read that image."));
    r.readAsDataURL(file);
  });

export function Create() {
  const client = useClient();
  const { publicKey, connect: connectWallet } = useAppWallet();
  const navigate = useNavigate();
  const { state, send } = useSend();
  const [config, setConfig] = useState<ConfigInfo | null>(null);
  const [form, setForm] = useState({ name: "", symbol: "", description: "", twitter: "", telegram: "", website: "", firstBuy: "" });
  const [image, setImage] = useState<string>("");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    client.config().then(setConfig).catch(() => setConfig(null));
  }, [client]);

  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value });
  const firstBuyLamports = (() => {
    const v = Number(form.firstBuy.replace(",", "."));
    return Number.isFinite(v) && v > 0 ? BigInt(Math.round(v * 1e9)) : 0n;
  })();
  const terms = config?.terms;
  const firstQuote = terms && firstBuyLamports > 0n ? quoteBuy(terms.startPrice, terms.saleSupply, firstBuyLamports) : null;

  const pickImage = async (file: File | undefined) => {
    setProblem(null);
    if (!file) return setImage("");
    if (!/^image\/(png|jpeg|gif|webp)$/.test(file.type)) return setProblem("Use a PNG, JPEG, GIF or WebP image.");
    if (file.size > MAX_IMAGE_BYTES) return setProblem("That image is larger than 1.5 MB.");
    setImage(await readAsDataUrl(file));
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setProblem(null);
    if (!publicKey || !config) return;
    const name = form.name.trim();
    const symbol = form.symbol.trim().toUpperCase();
    if (!name || !symbol) return setProblem("Give your coin a name and a ticker.");
    if (new TextEncoder().encode(name).length > 32) return setProblem("The name is too long (32 characters at most).");
    if (new TextEncoder().encode(symbol).length > 10) return setProblem("The ticker is too long (10 characters at most).");
    if (firstBuyLamports > 0n && firstBuyLamports < 1_000_000n) return setProblem("The first buy must be at least 0.001 SOL, or leave it empty.");
    for (const k of ["twitter", "telegram", "website"] as const) {
      if (form[k] && !/^https:\/\/\S+$/.test(form[k].trim())) return setProblem("Links must start with https://");
    }
    setBusy(true);
    try {
      const meta = await apiPost<{ uri: string }>("/metadata", {
        name, symbol, description: form.description, image,
        twitter: form.twitter.trim(), telegram: form.telegram.trim(), website: form.website.trim(),
      });
      const mint = Keypair.generate();
      const ixs = [
        await client.createLaunch({ creator: publicKey, mint: mint.publicKey, feeRecipient: config.feeRecipient, name, symbol, uri: meta.uri }),
      ];
      let units: number = COMPUTE_UNITS.createLaunch;
      if (firstQuote) {
        ixs.push(await client.buy({ buyer: publicKey, mint: mint.publicKey, solIn: firstBuyLamports, minTokensOut: firstQuote.tokensOut }));
        units += COMPUTE_UNITS.buy;
      }
      const sig = await send(`Launch ${symbol}`, ixs, units, [mint]);
      if (sig) navigate(`/coin/${mint.publicKey.toBase58()}`);
    } catch (err) {
      setProblem(explain(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="wrap">
      <h1 className="page-title">Launch a coin</h1>
      <form className="form-cols" onSubmit={submit}>
        <div className="panel">
          <div className="field">
            <label htmlFor="name">Name</label>
            <input id="name" className="input" maxLength={32} value={form.name} onChange={set("name")} placeholder="Step Cat" required />
          </div>
          <div className="field">
            <label htmlFor="symbol">Ticker</label>
            <input id="symbol" className="input" maxLength={10} value={form.symbol} onChange={set("symbol")} placeholder="STEP" required />
          </div>
          <div className="field">
            <label htmlFor="image">Image</label>
            <input id="image" type="file" accept="image/png,image/jpeg,image/gif,image/webp" onChange={(e) => pickImage(e.target.files?.[0])} />
            <span className="hint">PNG, JPEG, GIF or WebP, up to 1.5 MB. Square works best.</span>
            {image && <img src={image} alt="Preview" className="coin-img big" />}
          </div>
          <div className="field">
            <label htmlFor="description">Description</label>
            <textarea id="description" maxLength={1000} value={form.description} onChange={set("description")} />
          </div>
          <div className="field">
            <label htmlFor="twitter">X link</label>
            <input id="twitter" className="input" value={form.twitter} onChange={set("twitter")} placeholder="https://x.com/…" />
          </div>
          <div className="field">
            <label htmlFor="telegram">Telegram link</label>
            <input id="telegram" className="input" value={form.telegram} onChange={set("telegram")} placeholder="https://t.me/…" />
          </div>
          <div className="field">
            <label htmlFor="website">Website</label>
            <input id="website" className="input" value={form.website} onChange={set("website")} placeholder="https://…" />
          </div>
          <div className="field" style={{ marginBottom: 0 }}>
            <label htmlFor="firstBuy">Your first buy, in SOL</label>
            <input id="firstBuy" className="input num" inputMode="decimal" value={form.firstBuy} onChange={set("firstBuy")} placeholder="0" />
            <span className="hint">
              Optional. Bought in the same transaction as the launch, at the opening price. Like every buy, you
              end up paying the clearing price: anything above it comes back when the coin sells out.
              {firstQuote ? ` You’d get ${tokens(firstQuote.tokensOut)} tokens.` : ""}
            </span>
          </div>
        </div>

        <aside>
          <div className="panel">
            <h2>The terms</h2>
            {terms ? (
              <dl className="rows">
                <div className="row"><dt>Opening price</dt><dd>{(Number(terms.startPrice) / 1e6).toFixed(3)} SOL per 1M</dd></div>
                <div className="row"><dt>Floor price</dt><dd>{(Number(terms.floorPrice) / 1e6).toFixed(3)} SOL per 1M</dd></div>
                <div className="row"><dt>Price drops every</dt><dd>{duration(terms.stepSecs)}</dd></div>
                <div className="row"><dt>Sale length</dt><dd>{duration(terms.durationSecs)}</dd></div>
                <div className="row"><dt>On sale</dt><dd>{tokens(terms.saleSupply)} of {tokens(terms.totalSupply)}</dd></div>
                <div className="row"><dt>Raise if it sells out</dt><dd>{raiseAt(terms, terms.floorPrice).toFixed(0)}–{raiseAt(terms, terms.startPrice).toFixed(0)} SOL</dd></div>
                <div className="row"><dt>Launch fee</dt><dd>{sol(terms.creationFeeLamports, 2)} SOL</dd></div>
                <div className="row"><dt>Refund fee if it fails</dt><dd>{pct(terms.failedRefundFeeBps)}</dd></div>
                <div className="row"><dt>Fee when it sells out</dt><dd>{pct(terms.graduationFeeBps)}</dd></div>
              </dl>
            ) : (
              <p className="soft">Loading the current terms…</p>
            )}
            <p className="note">
              The price starts high and steps down until the sale sells out. Everyone pays the price at that
              moment, and the coin moves to a Raydium pool at that price with its liquidity locked. If it
              doesn’t sell out in time, buyers are refunded and the coin ends there. These terms are fixed for
              your coin once it launches. The name, ticker and image can’t be changed later.
            </p>
            {publicKey ? (
              <button className="btn wide" style={{ marginTop: 16 }} disabled={busy || !config || config.paused}>
                {busy ? "Launching…" : config?.paused ? "New launches are paused" : "Launch coin"}
              </button>
            ) : (
              <button type="button" className="btn wide" style={{ marginTop: 16 }} onClick={() => connectWallet()}>Connect wallet to launch</button>
            )}
            {problem && <div className="notice error" role="alert">{problem}</div>}
            <TxNotice state={state} />
          </div>
        </aside>
      </form>
    </div>
  );
}
