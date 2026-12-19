import { useAppWallet } from "../wallet";
import { Link } from "react-router-dom";
import { useApi, useChainNow, type ApiLaunch } from "../api";
import { CoinImage, StatusChip, statusLine } from "../components";
import { sol, tokens } from "../format";

interface Row { solPaid: string; tokens: string; launch: ApiLaunch }

const NEXT: Record<ApiLaunch["phase"], string> = {
  live: "Sale running",
  failed: "Claim refund",
  stalled: "Claim refund",
  graduated: "Pool is being created",
  migrated: "Claim tokens",
};

export function Portfolio() {
  const { publicKey, connect: connectWallet } = useAppWallet();
  const { data, error } = useApi<{ now: number; positions: Row[] }>(
    publicKey ? `/wallets/${publicKey.toBase58()}/positions` : null,
  );
  const now = useChainNow(data?.now);

  return (
    <div className="wrap">
      <h1 className="page-title">My buys</h1>
      {!publicKey && (
        <div className="empty">
          <p>Connect your wallet to see the coins you’ve bought into.</p>
          <button className="btn" style={{ marginTop: 20 }} onClick={() => connectWallet()}>Connect wallet</button>
        </div>
      )}
      {publicKey && error && !data && <p className="empty">Can’t load your buys right now. {error}</p>}
      {publicKey && data && data.positions.length === 0 && (
        <p className="empty">
          You have no SOL in escrow. Tokens from coins that sold out are already in your wallet.{" "}
          <Link to="/">Browse coins</Link>.
        </p>
      )}
      {data && data.positions.length > 0 && (
        <div className="panel" style={{ margin: "28px 0 88px" }}>
          <div className="table-scroll">
            <table className="table">
              <thead>
                <tr><th>Coin</th><th>You paid</th><th>Tokens reserved</th><th>Status</th><th>Next step</th></tr>
              </thead>
              <tbody>
                {data.positions.map((p) => (
                  <tr key={p.launch.mint}>
                    <td>
                      <Link to={`/coin/${p.launch.mint}`} style={{ display: "flex", alignItems: "center", gap: 10, fontWeight: 700 }}>
                        <CoinImage launch={p.launch} /> {p.launch.name}
                      </Link>
                    </td>
                    <td>{sol(p.solPaid, 3)} SOL</td>
                    <td>{tokens(p.tokens)}</td>
                    <td><StatusChip phase={p.launch.phase} /> <span className="soft" style={{ marginLeft: 8 }}>{statusLine(p.launch, now)}</span></td>
                    <td><Link to={`/coin/${p.launch.mint}`}>{NEXT[p.launch.phase]}</Link></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
