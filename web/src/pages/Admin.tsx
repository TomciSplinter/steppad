// Admin controls, signed by the admin wallet in Config. Not linked from the
// navigation; open /admin. Every change applies to coins launched afterwards,
// except pause, which also stops buys on live coins (refunds stay open).
import { PROGRAM_ID, type ConfigInfo } from "@step-pad/sdk";
import { useAppWallet } from "../wallet";
import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { useCallback, useEffect, useState } from "react";
import { API_URL } from "../config";
import { explain, useClient, useSend } from "../chain";
import { TxNotice } from "../components";
import { duration, pct, short, sol } from "../format";

const UNITS = 60_000;
const LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const PROGRAM_DATA = PublicKey.findProgramAddressSync([PROGRAM_ID.toBuffer()], LOADER)[0];
const CLOSE_WORD = "CLOSE STEP PAD";

/** Who may upgrade or close the program, read from its program data account. */
async function upgradeAuthority(connection: { getAccountInfo(k: PublicKey): Promise<{ data: Uint8Array } | null> }) {
  const acc = await connection.getAccountInfo(PROGRAM_DATA);
  if (!acc || acc.data.length < 45 || acc.data[12] !== 1) return null;
  return new PublicKey(acc.data.slice(13, 45));
}

/** Coins whose escrow still holds buyers' SOL, according to the indexer. */
async function openEscrows(): Promise<number> {
  let open = 0;
  for (let offset = 0; ; offset += 200) {
    const r = (await (await fetch(`${API_URL}/launches?limit=200&offset=${offset}`)).json()) as {
      total: number;
      launches: { solEscrowed: string; status: string }[];
    };
    open += r.launches.filter((l) => l.solEscrowed !== "0" || l.status === "graduated").length;
    if (offset + 200 >= r.total) return open;
  }
}

/** BPF Upgradeable Loader `Close`: deletes the program and sends its rent to `recipient`. */
function closeProgramIx(authority: PublicKey, recipient: PublicKey) {
  const data = Buffer.alloc(4);
  data.writeUInt32LE(5, 0);
  return new TransactionInstruction({
    programId: LOADER,
    data,
    keys: [
      { pubkey: PROGRAM_DATA, isSigner: false, isWritable: true },
      { pubkey: recipient, isSigner: false, isWritable: true },
      { pubkey: authority, isSigner: true, isWritable: false },
      { pubkey: PROGRAM_ID, isSigner: false, isWritable: true },
    ],
  });
}

/** SOL per 1M tokens -> lamports per 1,000 tokens. */
const toPrice = (solPerMillion: number) => BigInt(Math.round(solPerMillion * 1e6));
const perMillion = (price: bigint) => (Number(price) / 1e6).toFixed(3);

export function Admin() {
  const client = useClient();
  const { publicKey, connect: connectWallet } = useAppWallet();
  const { state, send } = useSend();
  const [config, setConfig] = useState<ConfigInfo | null>(null);
  const [problem, setProblem] = useState("");
  const [start, setStart] = useState("");
  const [floor, setFloor] = useState("");
  const [hours, setHours] = useState("");
  const [feeWallet, setFeeWallet] = useState("");
  const [authority, setAuthority] = useState<PublicKey | null>(null);
  const [openCount, setOpenCount] = useState<number | null>(null);
  const [confirmWord, setConfirmWord] = useState("");
  const [closed, setClosed] = useState(false);

  const load = useCallback(() => {
    client.config().then(setConfig).catch((e) => setProblem(explain(e)));
    upgradeAuthority(client.connection).then(setAuthority).catch(() => setAuthority(null));
    openEscrows().then(setOpenCount).catch(() => setOpenCount(null));
  }, [client]);
  useEffect(load, [load]);

  const isAdmin = !!(publicKey && config && publicKey.equals(config.admin));
  const isAuthority = !!(publicKey && authority && publicKey.equals(authority));

  const run = async (label: string, update: Parameters<typeof client.updateConfig>[0]) => {
    setProblem("");
    try {
      const ix = await client.updateConfig(update);
      if (await send(label, [ix], UNITS)) load();
    } catch (e) {
      setProblem(explain(e));
    }
  };

  const closeProgram = async () => {
    setProblem("");
    if (!publicKey || !isAuthority) return setProblem("Connect the wallet that holds the upgrade authority.");
    if (!config?.paused) return setProblem("Pause launches and buys first.");
    let open: number;
    try {
      open = await openEscrows();
    } catch {
      return setProblem("Couldn’t check the coins on the server. Try again in a minute.");
    }
    setOpenCount(open);
    if (open > 0) return setProblem(`${open} coin${open === 1 ? " still holds" : "s still hold"} buyers’ SOL. Wait until every escrow is empty.`);
    if (confirmWord.trim() !== CLOSE_WORD) return setProblem(`Type ${CLOSE_WORD} to confirm.`);
    if (await send("Close Step Pad for good", [closeProgramIx(publicKey, publicKey)], 20_000)) setClosed(true);
  };

  if (closed) {
    return (
      <div className="wrap">
        <h1 className="page-title">Step Pad is closed</h1>
        <p className="soft">The program is deleted and its rent deposit went to your wallet. This address can’t be used again.</p>
      </div>
    );
  }

  if (!config) {
    return <div className="wrap"><h1 className="page-title">Admin</h1><p className="soft">{problem || "Loading settings…"}</p></div>;
  }
  const t = config.terms;

  const changePrices = () => {
    const a = start ? Number(start) : Number(t.startPrice) / 1e6;
    const b = floor ? Number(floor) : Number(t.floorPrice) / 1e6;
    if (!(a > 0 && b > 0 && a > b)) return setProblem("The opening price must be above the floor, and both above zero.");
    if (a > 1_000_000) return setProblem("That opening price is too high.");
    run(`Set prices to ${a} → ${b} SOL per 1M`, { admin: publicKey!, terms: { ...t, startPrice: toPrice(a), floorPrice: toPrice(b) } });
  };
  const changeHours = () => {
    const h = Number(hours);
    if (!(h >= 1 && h <= 720)) return setProblem("Enter between 1 and 720 hours.");
    const durationSecs = Math.round(h * 3600);
    const stepSecs = Math.min(t.stepSecs, durationSecs);
    run(`Set sale length to ${h}h`, { admin: publicKey!, terms: { ...t, durationSecs, stepSecs } });
  };
  const changeFeeWallet = () => {
    let key: PublicKey;
    try {
      key = new PublicKey(feeWallet.trim());
    } catch {
      return setProblem("That isn’t a valid Solana address.");
    }
    run("Change fee wallet", { admin: publicKey!, feeRecipient: key });
  };

  return (
    <div className="wrap">
      <h1 className="page-title">Admin</h1>
      <div className="form-cols">
        <div className="panel">
          <h2>Status</h2>
          <dl className="rows">
            <div className="row"><dt>Launches and buys</dt><dd>{config.paused ? "Paused" : "Open"}</dd></div>
            <div className="row"><dt>Admin wallet</dt><dd>{short(config.admin.toBase58())}</dd></div>
            <div className="row"><dt>Fee wallet</dt><dd>{short(config.feeRecipient.toBase58())}</dd></div>
            <div className="row"><dt>Opening price</dt><dd>{perMillion(t.startPrice)} SOL per 1M</dd></div>
            <div className="row"><dt>Floor price</dt><dd>{perMillion(t.floorPrice)} SOL per 1M</dd></div>
            <div className="row"><dt>Price drops every</dt><dd>{duration(t.stepSecs)}</dd></div>
            <div className="row"><dt>Sale length</dt><dd>{duration(t.durationSecs)}</dd></div>
            <div className="row"><dt>Fees</dt><dd>{pct(t.failedRefundFeeBps)} refund · {pct(t.graduationFeeBps)} sell-out · {sol(t.creationFeeLamports, 2)} SOL launch</dd></div>
          </dl>
          <p className="note">
            Pausing stops new launches and buys on every coin. Refunds stay open, so buyers can always get their
            SOL back. Other changes only apply to coins launched afterwards.
          </p>
        </div>

        <aside>
          <div className="panel">
            {!publicKey ? (
              <button type="button" className="btn wide" onClick={() => connectWallet()}>Connect the admin wallet</button>
            ) : !isAdmin ? (
              <p className="soft">This wallet isn’t the admin. Connect {short(config.admin.toBase58())} to make changes.</p>
            ) : (
              <>
                <button
                  type="button"
                  className="btn wide"
                  onClick={() => run(config.paused ? "Resume launches and buys" : "Pause launches and buys", { admin: publicKey, paused: !config.paused })}
                >
                  {config.paused ? "Resume launches and buys" : "Pause launches and buys"}
                </button>

                <div className="field" style={{ marginTop: 20 }}>
                  <label htmlFor="start">Opening price, SOL per 1M tokens</label>
                  <input id="start" className="input num" inputMode="decimal" value={start} onChange={(e) => setStart(e.target.value)} placeholder={perMillion(t.startPrice)} />
                  <label htmlFor="floor" style={{ marginTop: 10 }}>Floor price, SOL per 1M tokens</label>
                  <input id="floor" className="input num" inputMode="decimal" value={floor} onChange={(e) => setFloor(e.target.value)} placeholder={perMillion(t.floorPrice)} />
                  <button type="button" className="btn ghost" style={{ marginTop: 8 }} onClick={changePrices}>Set prices for new coins</button>
                </div>
                <div className="field">
                  <label htmlFor="hours">Sale length in hours, for new coins</label>
                  <input id="hours" className="input num" inputMode="decimal" value={hours} onChange={(e) => setHours(e.target.value)} placeholder={String(t.durationSecs / 3600)} />
                  <button type="button" className="btn ghost" style={{ marginTop: 8 }} onClick={changeHours}>Set sale length</button>
                </div>
                <div className="field" style={{ marginBottom: 0 }}>
                  <label htmlFor="feeWallet">Fee wallet</label>
                  <input id="feeWallet" className="input" value={feeWallet} onChange={(e) => setFeeWallet(e.target.value)} placeholder={config.feeRecipient.toBase58()} />
                  <button type="button" className="btn ghost" style={{ marginTop: 8 }} onClick={changeFeeWallet}>Change fee wallet</button>
                </div>
              </>
            )}
            {problem && <div className="notice error" role="alert">{problem}</div>}
            <TxNotice state={state} />
          </div>

          {isAuthority && (
            <div className="panel danger" style={{ marginTop: 20 }}>
              <h2>Close Step Pad for good</h2>
              <p className="note">
                Deletes the program and returns its rent deposit to this wallet. The site stops working, every coin
                stops working, and this program address can never be used again. Only possible while paused and
                once no coin holds buyers’ SOL.
              </p>
              <dl className="rows">
                <div className="row"><dt>Paused</dt><dd>{config.paused ? "Yes" : "No, pause first"}</dd></div>
                <div className="row"><dt>Coins holding SOL</dt><dd>{openCount === null ? "Checking…" : openCount}</dd></div>
              </dl>
              <div className="field">
                <label htmlFor="confirmClose">Type {CLOSE_WORD} to confirm</label>
                <input id="confirmClose" className="input" value={confirmWord} onChange={(e) => setConfirmWord(e.target.value)} autoComplete="off" />
              </div>
              <button
                type="button"
                className="btn wide danger"
                disabled={!config.paused || openCount !== 0 || confirmWord.trim() !== CLOSE_WORD}
                onClick={closeProgram}
              >
                Close the program
              </button>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
