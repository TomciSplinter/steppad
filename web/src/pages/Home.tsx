import { useState } from "react";
import { Link } from "react-router-dom";
import { useApi, useChainNow, type ApiLaunch } from "../api";
import { LaunchCard } from "../components";

const FILTERS = [
  { key: "bonding", label: "Price falling" },
  { key: "graduated", label: "Sold out" },
  { key: "refunding", label: "Refunded" },
  { key: "", label: "All" },
] as const;

const EMPTY: Record<string, string> = {
  bonding: "No sales are running right now.",
  graduated: "No coin has sold out yet.",
  refunding: "No coin has been refunded yet.",
  "": "No coins yet.",
};

export function Home() {
  const [filter, setFilter] = useState<string>("bonding");
  const sort = filter === "bonding" ? "ending" : "new";
  const { data, error } = useApi<{ now: number; launches: ApiLaunch[] }>(
    `/launches?sort=${sort}${filter ? `&phase=${filter}` : ""}`,
  );
  const now = useChainNow(data?.now);

  return (
    <>
      <section className="hero">
        <img className="hero-img" src="/hero.webp" alt="" />
        <div className="wrap hero-copy">
          <h1>First is worst.</h1>
          <p>
            Every coin opens at a high price that steps down on a timer. Buy whenever it looks right. When the
            last token sells, everyone pays that price and early buyers get the difference back. Doesn’t sell
            out in 24 hours? Everyone is refunded.
          </p>
          <div className="hero-actions">
            <Link className="btn" to="/create">Launch a coin</Link>
            <Link className="btn ghost" to="/how">How the price works</Link>
          </div>
        </div>
      </section>

      <div className="wrap home-body">
      <div className="tabs" role="group" aria-label="Filter coins">
        {FILTERS.map((f) => (
          <button key={f.key} aria-pressed={filter === f.key} onClick={() => setFilter(f.key)}>
            {f.label}
          </button>
        ))}
      </div>

      {error && !data && <p className="empty">Can’t reach the Step Pad server right now. {error}</p>}
      {data && data.launches.length === 0 && (
        <p className="empty">
          {EMPTY[filter]} <Link to="/create">Launch one</Link>.
        </p>
      )}
      <div className="grid">
        {data?.launches.map((l) => <LaunchCard key={l.mint} launch={l} now={now} />)}
      </div>
      </div>
    </>
  );
}
