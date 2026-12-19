import {
  COMPUTE_UNITS,
  MIN_BUY_LAMPORTS,
  bpsOf,
  overpaid,
  quoteBuy,
  type PositionInfo,
} from "@step-pad/sdk";
import { useConnection } from "@solana/wallet-adapter-react";
import { useAppWallet } from "../wallet";
import { PublicKey } from "@solana/web3.js";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useApi, useChainNow, type ApiChart, type ApiEvent, type ApiLaunch } from "../api";
import { useClient, useSend } from "../chain";
import { CoinImage, Meter, NextStep, StatusChip, TxNotice, livePrice, perMillion, statusLine } from "../components";
import { explorer, raydiumSwapUrl } from "../config";
import { ago, duration, pct, short, sol, tokens } from "../format";

// The price only falls, so this margin only covers a clock that runs a little
// ahead of the chain at a step boundary.
const SLIPPAGE_BPS = 200n;

/** "1.25" -> 1250000000n. Returns null for anything that isn’t a plain amount. */
function parseSol(text: string): bigint | null {
  const m = /^(\d*)(?:\.(\d{0,9}))?$/.exec(text.trim());
  if (!m || (!m[1] && !m[2])) return null;
  return BigInt(m[1] || "0") * 1_000_000_000n + BigInt((m[2] ?? "").padEnd(9, "0") || "0");
}

/** The price schedule as steps, the part already walked, each buy, and the
 *  clearing price once it sells out. */
function StepChart({ chart, launch, now }: { chart: ApiChart | null; launch: ApiLaunch; now: number }) {
  if (!chart || chart.schedule.length < 2) return <p className="soft">Loading the price schedule…</p>;
  const t0 = chart.createdAt;
  const t1 = chart.deadline;
  const hi = Number(chart.schedule[0].price);
  const lo = Number(chart.schedule[chart.schedule.length - 1].price);
  const x = (t: number) => Math.min(100, Math.max(0, ((t - t0) / (t1 - t0)) * 100));
  const y = (p: number) => 4 + ((hi - p) / (hi - lo || 1)) * 92;
  const path = (pts: { time: number; price: string }[], end: number) => {
    let d = `M ${x(pts[0].time)} ${y(Number(pts[0].price))}`;
    for (let i = 1; i < pts.length; i++) d += ` H ${x(pts[i].time)} V ${y(Number(pts[i].price))}`;
    return d + ` H ${x(end)}`;
  };
  const clearing = Number(chart.clearingPrice);
  const stopAt = clearing > 0 ? launch.graduatedAt : Math.min(now, t1);
  const walked = chart.schedule.filter((p) => p.time <= stopAt);
  const headPrice = clearing > 0 ? clearing : Number(livePrice(launch, now));
  return (
    <div className="chart-wrap">
      <svg className="steps-chart" viewBox="0 0 100 100" preserveAspectRatio="none" role="img"
        aria-label={`Price schedule from ${perMillion(String(hi))} down to ${perMillion(String(lo))} SOL per million tokens`}>
        <path className="ghost" d={path(chart.schedule, t1)} />
        {walked.length > 0 && <path className="live" d={path(walked, stopAt)} />}
        {clearing > 0 && <line className="clear" x1="0" x2="100" y1={y(clearing)} y2={y(clearing)} />}
      </svg>
      {chart.buys.map((b, i) => (
        <span key={i} className="dot" style={{ left: `${x(b.time)}%`, top: `${(y(Number(b.price)) / 100) * 260}px` }}
          title={`${short(b.wallet)} bought at ${perMillion(b.price)}`} />
      ))}
      {launch.phase === "live" && <span className="head" style={{ left: `${x(now)}%`, top: `${(y(headPrice) / 100) * 260}px` }} />}
      <div className="chart-legend">
        <span><i />Price so far</span>
        <span><i className="g" />Schedule to the floor</span>
        {clearing > 0 && <span><i className="c" />Clearing price {perMillion(chart.clearingPrice)}</span>}
        <span>Dots are buys</span>
      </div>
    </div>
  );
}

const EVENT_TEXT: Record<ApiEvent["type"], string> = {
  LaunchCreated: "Launched",
  Bought: "Bought",
  Refunded: "Refunded",
  Graduated: "Sold out",
  Migrated: "Pool created",
  Claimed: "Tokens and refund delivered",
};

export function Launch() {
  const { mint = "" } = useParams();
  const mintKey = useMemo(() => {
    try {
      return new PublicKey(mint);
    } catch {
      return null;
    }
  }, [mint]);
  const base = mintKey ? `/launches/${mint}` : null;
  const { data, error, reload } = useApi<{ now: number; launch: ApiLaunch }>(base, 3000);
  const events = useApi<{ events: ApiEvent[] }>(base && `${base}/events`, 4000);
  const chart = useApi<ApiChart>(base && `${base}/chart`, 6000);
  const holders = useApi<{ positions: { owner: string; solPaid: string; tokens: string }[] }>(base && `${base}/positions`, 6000);
  const now = useChainNow(data?.now);

  const client = useClient();
  const { connection } = useConnection();
  const { publicKey, connect: connectWallet } = useAppWallet();
  const { state, send, reset } = useSend();
  const [position, setPosition] = useState<PositionInfo | null>(null);
  const [balance, setBalance] = useState<bigint | null>(null);
  const [amount, setAmount] = useState("0.5");

  const refreshMine = useCallback(async () => {
    if (!publicKey || !mintKey) {
      setPosition(null);
      setBalance(null);
      return;
    }
    const [p, b] = await Promise.all([client.position(mintKey, publicKey), connection.getBalance(publicKey)]).catch(
      () => [null, null] as const,
    );
    setPosition(p);
    setBalance(b === null ? null : BigInt(b));
  }, [client, connection, publicKey, mintKey]);

  useEffect(() => {
    void refreshMine();
    const t = setInterval(refreshMine, 5000);
    return () => clearInterval(t);
  }, [refreshMine]);

  if (!mintKey) return <div className="wrap empty">That isn’t a valid coin address. <Link to="/">See all coins</Link>.</div>;
  if (!data) {
    return (
      <div className="wrap empty">
        {error ? <>This coin isn’t on Step Pad, or it was created seconds ago and hasn’t shown up yet. <Link to="/">See all coins</Link>.</> : "Loading…"}
      </div>
    );
  }

  const launch = data.launch;
  const terms = launch.terms;
  const phase = launch.phase;
  const buyable = phase === "live";
  const sold = phase === "graduated" || phase === "migrated";
  const priceNow = livePrice(launch, now);
  const remaining = BigInt(terms.saleSupply) - BigInt(launch.tokensSold);

  const solIn = parseSol(amount);
  const quote = solIn && solIn > 0n && buyable && remaining > 0n ? quoteBuy(priceNow, remaining, solIn) : null;
  const tooSmall = solIn !== null && solIn < MIN_BUY_LAMPORTS;
  const tooPoor = balance !== null && quote !== null && quote.solCost + 5_000_000n > balance;

  const after = async (sig: string | null) => {
    if (sig) await Promise.all([refreshMine(), reload(), events.reload(), holders.reload(), chart.reload()]);
  };

  const buy = async () => {
    if (!publicKey || !solIn) return;
    const fresh = await client.launch(mintKey);
    if (!fresh) return;
    const q = quoteBuy(priceNow, fresh.terms.saleSupply - fresh.tokensSold, solIn);
    const minTokensOut = q.sellsOut ? 1n : (q.tokensOut * (10_000n - SLIPPAGE_BPS)) / 10_000n;
    const ix = await client.buy({ buyer: publicKey, mint: mintKey, solIn, minTokensOut });
    await after(await send(`Buy ${launch.symbol}`, [ix], COMPUTE_UNITS.buy));
  };

  const refund = async () => {
    if (!publicKey) return;
    const config = await client.config();
    if (!config) return;
    const ix = await client.refund({ caller: publicKey, owner: publicKey, mint: mintKey, feeRecipient: config.feeRecipient });
    await after(await send("Claim refund", [ix], COMPUTE_UNITS.refund));
  };

  const claim = async () => {
    if (!publicKey) return;
    const ix = await client.claimTokens({ payer: publicKey, owner: publicKey, mint: mintKey });
    await after(await send("Claim tokens", [ix], COMPUTE_UNITS.claimTokens));
  };

  const createPool = async () => {
    if (!publicKey) return;
    const ix = await client.migrate({ payer: publicKey, mint: mintKey });
    await after(await send("Create pool", [ix], COMPUTE_UNITS.migrate));
  };

  const refundFee = phase === "stalled" ? 0 : terms.failedRefundFeeBps;
  const refundValue = position ? position.solPaid - bpsOf(position.solPaid, refundFee) : 0n;
  // What would come back if the sale cleared right now / did clear.
  const clearAt = sold ? BigInt(launch.clearingPrice) : priceNow;
  const backAtClear = position ? overpaid(position.solPaid, position.tokens, clearAt) : 0n;
  const pending = state.status === "pending";

  return (
    <div className="wrap">
      <header className="launch-head">
        <CoinImage launch={launch} big />
        <div className="grow">
          <h1>{launch.name}</h1>
          <div className="meta soft">
            <span>${launch.symbol}</span>
            <a href={explorer("address", launch.mint)} target="_blank" rel="noreferrer">{short(launch.mint)}</a>
            <span>by <a href={explorer("address", launch.creator)} target="_blank" rel="noreferrer">{short(launch.creator)}</a></span>
            {launch.links.twitter && <a href={launch.links.twitter} target="_blank" rel="noreferrer nofollow">X</a>}
            {launch.links.telegram && <a href={launch.links.telegram} target="_blank" rel="noreferrer nofollow">Telegram</a>}
            {launch.links.website && <a href={launch.links.website} target="_blank" rel="noreferrer nofollow">Website</a>}
          </div>
        </div>
        <StatusChip phase={phase} big />
      </header>

      <div className="cols">
        <div>
          <section className="panel">
            <p className="status-line">{statusLine(launch, now)}</p>
            {(buyable || sold) && (
              <>
                <div className="price-now">
                  <span className="big">{perMillion(priceNow)}</span>
                  <span className="unit">SOL per 1M tokens<br />{sold ? "clearing price" : "price now"}</span>
                </div>
                <NextStep launch={launch} now={now} />
              </>
            )}
            <div style={{ marginTop: 18 }}><Meter launch={launch} /></div>
            <div className="meter-caption">
              <span>
                {sold
                  ? "Sold out"
                  : !buyable && launch.buyers === 0
                    ? "Every buyer has been refunded"
                    : `${tokens(launch.tokensSold)} of ${tokens(terms.saleSupply)} tokens sold`}
              </span>
              <span>{Math.round((sold ? 1 : launch.progress) * 100)}%</span>
            </div>
            <dl className="rows" style={{ marginTop: 16 }}>
              {buyable && (
                <>
                  <div className="row"><dt>Buy everything left now for</dt><dd>{sol(launch.solToSellOut, 2)} SOL</dd></div>
                  <div className="row"><dt>Coin value at this price</dt><dd>{launch.fdvSol.toFixed(1)} SOL</dd></div>
                  <div className="row"><dt>Floor price, reached at {duration(terms.durationSecs)}</dt><dd>{perMillion(terms.floorPrice)}</dd></div>
                </>
              )}
              <div className="row"><dt>Buyers</dt><dd>{launch.buyers}</dd></div>
              {launch.pool && (
                <div className="row"><dt>Raydium pool</dt><dd><a href={explorer("address", launch.pool)} target="_blank" rel="noreferrer">{short(launch.pool)}</a></dd></div>
              )}
            </dl>
            {launch.description && <p style={{ marginTop: 16, maxWidth: "70ch", overflowWrap: "anywhere" }}>{launch.description}</p>}
          </section>

          <section className="panel">
            <h2>Price schedule</h2>
            <StepChart chart={chart.data} launch={launch} now={now} />
          </section>

          <section className="panel">
            <h2>Activity</h2>
            {events.data && events.data.events.length > 0 ? (
              <div className="table-scroll">
                <table className="table">
                  <thead><tr><th>What</th><th>Who</th><th>SOL</th><th>Tokens</th><th>When</th></tr></thead>
                  <tbody>
                    {events.data.events.map((e, i) => (
                      <tr key={e.signature + i}>
                        <td><a href={explorer("tx", e.signature)} target="_blank" rel="noreferrer">{EVENT_TEXT[e.type]}</a></td>
                        <td>{e.wallet && e.type !== "Migrated" ? short(e.wallet) : ""}</td>
                        <td>{e.sol ? sol(e.sol, 3) : ""}</td>
                        <td>{e.tokens ? tokens(e.tokens) : ""}</td>
                        <td>{ago(e.time, now)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="soft">Nothing yet.</p>
            )}
          </section>

          {holders.data && holders.data.positions.length > 0 && (
            <section className="panel">
              <h2>{phase === "migrated" ? "Not yet delivered" : "Buyers"}</h2>
              <div className="table-scroll">
                <table className="table">
                  <thead><tr><th>Wallet</th><th>Paid</th><th>Tokens reserved</th></tr></thead>
                  <tbody>
                    {holders.data.positions.map((p) => (
                      <tr key={p.owner}>
                        <td><a href={explorer("address", p.owner)} target="_blank" rel="noreferrer">{short(p.owner)}</a>{publicKey?.toBase58() === p.owner ? " (you)" : ""}</td>
                        <td>{sol(p.solPaid, 3)} SOL</td>
                        <td>{tokens(p.tokens)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </div>

        <aside className="side">
          {buyable && (
            <section className="panel strong">
              <h2>Buy {launch.symbol}</h2>
              <div className="amount">
                <input
                  className="input num"
                  inputMode="decimal"
                  aria-label="Amount in SOL"
                  value={amount}
                  onChange={(e) => {
                    reset();
                    setAmount(e.target.value.replace(",", "."));
                  }}
                />
                <span>SOL</span>
              </div>
              <div className="chips">
                {["0.1", "0.5", "1", "5"].map((v) => (
                  <button key={v} onClick={() => setAmount(v)}>{v}</button>
                ))}
                <button onClick={() => setAmount((Number(launch.solToSellOut) / 1e9).toFixed(9).replace(/\.?0+$/, ""))}>Buy it out</button>
              </div>
              <dl className="rows">
                <div className="row"><dt>You get</dt><dd>{quote ? `${tokens(quote.tokensOut)} ${launch.symbol}` : "–"}</dd></div>
                <div className="row"><dt>You pay now</dt><dd>{quote ? `${sol(quote.solCost, 3)} SOL` : "–"}</dd></div>
                <div className="row">
                  <dt>If it doesn’t sell out</dt>
                  <dd>{quote ? `${sol(quote.solCost - bpsOf(quote.solCost, terms.failedRefundFeeBps), 3)} SOL back` : "–"}</dd>
                </div>
              </dl>
              {publicKey ? (
                <button className="btn wide" style={{ marginTop: 16 }} disabled={!quote || tooSmall || tooPoor || pending} onClick={buy}>
                  {pending ? "Waiting for wallet…" : tooSmall ? "Minimum is 0.001 SOL" : tooPoor ? "Not enough SOL" : quote?.sellsOut ? "Buy the rest and sell it out" : "Buy at this price"}
                </button>
              ) : (
                <button className="btn wide" style={{ marginTop: 16 }} onClick={() => connectWallet()}>Connect wallet to buy</button>
              )}
              {quote?.sellsOut && <p className="note">This buy takes the last tokens. You’re charged only for what’s left, and this price becomes everyone’s price.</p>}
              <div className="callout">
                Waiting never costs you more, and buying early never costs more either: when the sale sells out,
                everyone pays the price at that moment and early buyers get the difference back.
              </div>
              <p className="note soft">
                No selling until it sells out. If it hasn’t sold out in {duration(launch.deadline - now)}, you’re
                refunded minus {pct(terms.failedRefundFeeBps)}.
              </p>
            </section>
          )}

          {phase === "migrated" && (
            <section className="panel">
              <h2>Trading is open</h2>
              <p>This coin sold out. Its liquidity is in a Raydium pool that opened at the clearing price, and the LP tokens were burned.</p>
              <a className="btn wide" style={{ marginTop: 14 }} href={raydiumSwapUrl(launch.mint)} target="_blank" rel="noreferrer">Trade on Raydium</a>
            </section>
          )}

          {phase === "graduated" && (
            <section className="panel">
              <h2>Creating the pool</h2>
              <p>This coin sold out. Its Raydium pool is created automatically, usually within seconds. Anyone can also do it by hand.</p>
              {publicKey && <button className="btn ghost wide" style={{ marginTop: 14 }} disabled={pending} onClick={createPool}>Create pool now</button>}
            </section>
          )}

          {publicKey && position && (
            <section className="panel">
              <h2>Your buy</h2>
              <dl className="rows">
                <div className="row"><dt>You paid</dt><dd>{sol(position.solPaid, 3)} SOL</dd></div>
                <div className="row"><dt>Tokens reserved</dt><dd>{tokens(position.tokens)}</dd></div>
                {(buyable || sold) && (
                  <div className="row">
                    <dt>{sold ? "Back to you at the clearing price" : "Back to you if it clears at today’s price"}</dt>
                    <dd>{sol(backAtClear, 3)} SOL</dd>
                  </div>
                )}
                {(phase === "failed" || phase === "stalled") && (
                  <div className="row"><dt>Refund{refundFee ? ` (${pct(refundFee)} fee)` : ""}</dt><dd>{sol(refundValue, 3)} SOL</dd></div>
                )}
              </dl>
              {buyable && <p className="note">The lower the price when it sells out, the more comes back to you.</p>}
              {(phase === "failed" || phase === "stalled") && (
                <>
                  <button className="btn wide" style={{ marginTop: 14 }} disabled={pending} onClick={refund}>
                    Claim refund of {sol(refundValue, 3)} SOL
                  </button>
                  <p className="note soft">Refunds are also sent automatically. If yours hasn’t arrived, claim it here.</p>
                </>
              )}
              {phase === "graduated" && <p className="note">Your tokens and refund are delivered once the pool exists.</p>}
              {phase === "migrated" && (
                <>
                  <button className="btn wide" style={{ marginTop: 14 }} disabled={pending} onClick={claim}>
                    Claim {tokens(position.tokens)} {launch.symbol}{backAtClear > 0n ? ` + ${sol(backAtClear, 3)} SOL` : ""}
                  </button>
                  <p className="note soft">These are also delivered automatically. If yours haven’t arrived, claim them here.</p>
                </>
              )}
            </section>
          )}

          {(phase === "failed" || phase === "stalled") && !position && (
            <section className="panel">
              <h2>{phase === "failed" ? "This coin didn’t sell out" : "Refunds are open"}</h2>
              <p>
                {phase === "failed"
                  ? `It reached the end of its sale with tokens left, so buyers get back what they paid minus the ${pct(terms.failedRefundFeeBps)} refund fee.`
                  : "Its pool wasn’t created in time, so buyers get back everything they paid."}
                {publicKey ? " You have nothing left in escrow here." : " Connect a wallet to check for a refund."}
              </p>
            </section>
          )}

          <TxNotice state={state} />
        </aside>
      </div>
    </div>
  );
}
