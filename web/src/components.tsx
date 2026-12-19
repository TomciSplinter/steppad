import type { LaunchPhase } from "@step-pad/sdk";
import { Link } from "react-router-dom";
import type { ApiLaunch } from "./api";
import type { TxState } from "./chain";
import { explorer } from "./config";
import { duration, sol } from "./format";

/** The mark: a white arrow stepping down, on an orange tile. */
export function Logo() {
  return (
    <svg viewBox="0 0 240 240" aria-hidden="true">
      <rect width="240" height="240" rx="58" fill="#8f2f04" />
      <rect width="240" height="224" rx="58" fill="#f26a1b" />
      <g fill="none" stroke="#fff" strokeWidth="24" strokeLinecap="round" strokeLinejoin="round">
        <path d="M52 64h44v40h40v40h40v26" />
        <path d="m150 152 26 30 26-30" />
      </g>
    </svg>
  );
}

const ICONS = {
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  uturn: <path d="M9 14 4.5 9.5 9 5M4.5 9.5H14a5 5 0 0 1 0 10h-3" />,
  clock: <path d="M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17ZM12 7.5V12l3 2" />,
  stepdown: <path d="M4 6h4v4h4v4h4v3M13.5 15l2.5 3 2.5-3" />,
  coins: <path d="M4 4.5h6.5V11H4zM13.5 4.5H20V11h-6.5zM4 14h6.5v6.5H4zM13.5 14H20v6.5h-6.5z" />,
  plus: <path d="M12 5v14M5 12h14" />,
  wallet: <path d="M4 7.5h14.5a1.5 1.5 0 0 1 1.5 1.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18V7a2 2 0 0 1 2-2h10M15.5 13.5h1" />,
  info: <path d="M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17ZM12 11v5.5M12 7.8v.2" />,
};

export function Icon({ name }: { name: keyof typeof ICONS }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {ICONS[name]}
    </svg>
  );
}

export function CoinImage({ launch, big }: { launch: Pick<ApiLaunch, "image" | "symbol">; big?: boolean }) {
  const cls = `coin-img${big ? " big" : ""}`;
  return launch.image ? (
    <img className={cls} src={launch.image} alt="" loading="lazy" />
  ) : (
    <div className={cls} aria-hidden="true">{launch.symbol.slice(0, 1).toUpperCase()}</div>
  );
}

// Three looks, each with its own icon so they never depend on colour alone:
// price falling (cream), sold out (pale orange), refunded (dark).
const CHIPS: Record<LaunchPhase, { text: string; tone: "bonding" | "bonded" | "refunded"; icon: keyof typeof ICONS }> = {
  live: { text: "Price falling", tone: "bonding", icon: "stepdown" },
  failed: { text: "Refunded", tone: "refunded", icon: "uturn" },
  stalled: { text: "Refunding", tone: "refunded", icon: "uturn" },
  graduated: { text: "Sold out", tone: "bonded", icon: "check" },
  migrated: { text: "Sold out", tone: "bonded", icon: "check" },
};

export function StatusChip({ phase, big }: { phase: LaunchPhase; big?: boolean }) {
  const c = CHIPS[phase];
  return (
    <span className={`chip ${c.tone}${big ? " big" : ""}`}>
      <Icon name={c.icon} />
      {c.text}
    </span>
  );
}

/**
 * The price at `now` per the launch's schedule (the clearing price once sold
 * out), computed in the browser so it steps exactly on time.
 */
export function livePrice(l: ApiLaunch, now: number, ahead = 0): bigint {
  if (l.clearingPrice && l.clearingPrice !== "0") return BigInt(l.clearingPrice);
  const t = l.terms;
  const n = Math.floor(t.durationSecs / t.stepSecs);
  const s = Math.min(Math.floor(Math.max(0, now + ahead - l.createdAt) / t.stepSecs), n);
  const start = BigInt(t.startPrice), floor = BigInt(t.floorPrice);
  return start - ((start - floor) * BigInt(s)) / BigInt(n);
}

/** Lamports per 1,000 tokens -> "0.400" SOL per 1M tokens. */
export const perMillion = (price: string | bigint, digits = 3) => (Number(price) / 1e6).toFixed(digits);

export function Meter({ launch }: { launch: ApiLaunch }) {
  const sold = launch.phase === "graduated" || launch.phase === "migrated";
  const refunded = launch.phase === "failed" || launch.phase === "stalled";
  const value = sold ? 1 : launch.progress;
  return (
    <div
      className={`meter${sold ? " bonded" : refunded ? " refunded" : ""}`}
      role="progressbar"
      aria-label="Share of the sale sold"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(value * 100)}
    >
      <span style={{ width: `${Math.max(0, Math.min(1, value)) * 100}%` }} />
    </div>
  );
}

/** Countdown ring to the next price step. */
export function NextStep({ launch, now }: { launch: ApiLaunch; now: number }) {
  if (launch.phase !== "live") return null;
  const step = launch.terms.stepSecs;
  const elapsed = now - launch.createdAt;
  if (elapsed >= Math.floor(launch.terms.durationSecs / step) * step) return null;
  const left = Math.max(1, step - (elapsed % step));
  const r = 10, c = 2 * Math.PI * r;
  return (
    <div className="next-step">
      <svg className="ring" viewBox="0 0 26 26" aria-hidden="true">
        <circle className="track" cx="13" cy="13" r={r} />
        <circle className="fill" cx="13" cy="13" r={r} strokeDasharray={c} strokeDashoffset={c * (left / step)} />
      </svg>
      <span>
        Drops to {perMillion(livePrice(launch, now, left))} in {duration(left)}
      </span>
    </div>
  );
}

/** One sentence saying where a launch stands. */
export function statusLine(launch: ApiLaunch, now: number): string {
  switch (launch.phase) {
    case "live":
      return `Price falls for ${duration(launch.deadline - now)} more, or until it sells out`;
    case "failed":
      return "Didn’t sell out in time. Buyers get their SOL back.";
    case "graduated":
      return "Sold out. Its trading pool is being created.";
    case "stalled":
      return "Sold out, but its pool wasn’t created in time. Full refunds are open.";
    case "migrated":
      return "Sold out. Trading on Raydium.";
  }
}

const SHORT_STATUS: Record<LaunchPhase, string> = {
  live: "",
  failed: "Didn’t sell out in time",
  stalled: "Refunds open",
  graduated: "Sold out",
  migrated: "Sold out",
};

export function LaunchCard({ launch, now }: { launch: ApiLaunch; now: number }) {
  const live = launch.phase === "live";
  const sold = launch.phase === "graduated" || launch.phase === "migrated";
  return (
    <Link to={`/coin/${launch.mint}`} className="card">
      <article className="panel">
        <div className="card-head">
          <CoinImage launch={launch} />
          <div className="grow">
            <h3>{launch.name}</h3>
            <span className="sym soft">${launch.symbol}</span>
          </div>
          <StatusChip phase={launch.phase} />
        </div>
        {(live || sold) && (
          <div className="price-now small">
            <span className="big">{perMillion(livePrice(launch, now))}</span>
            <span className="unit">SOL per 1M tokens{sold ? <><br />clearing price</> : null}</span>
          </div>
        )}
        {live && <NextStep launch={launch} now={now} />}
        <div style={{ marginTop: 14 }}>
          <Meter launch={launch} />
        </div>
        <div className="meter-caption">
          <span>{live ? `${Math.round(launch.progress * 100)}% sold` : SHORT_STATUS[launch.phase]}</span>
          {live && <span>{duration(launch.deadline - now)} left</span>}
        </div>
        <dl className="rows">
          {launch.phase === "migrated" ? (
            <div className="row"><dt>Trading on</dt><dd>Raydium</dd></div>
          ) : (
            <>
              <div className="row"><dt>Value at this price</dt><dd>{launch.fdvSol.toFixed(0)} SOL</dd></div>
              <div className="row"><dt>Buyers</dt><dd>{launch.buyers}</dd></div>
            </>
          )}
        </dl>
      </article>
    </Link>
  );
}

export function TxNotice({ state }: { state: TxState }) {
  if (state.status === "idle") return null;
  if (state.status === "pending") return <div className="notice" role="status">{state.label}: confirm in your wallet…</div>;
  if (state.status === "error") return <div className="notice error" role="alert">{state.message}</div>;
  return (
    <div className="notice ok" role="status">
      {state.label}: done. <a href={explorer("tx", state.signature)} target="_blank" rel="noreferrer">View transaction</a>
    </div>
  );
}
