import { PROGRAM_ID, StepPadClient, parseEvents, type LaunchInfo, type PadEvent } from "@step-pad/sdk";
import type { ConfirmedSignatureInfo, Connection } from "@solana/web3.js";
import { getCursor, inTransaction, setCursor, type Db } from "./db";

const termsJson = (l: LaunchInfo) =>
  JSON.stringify(l.terms, (_, v) => (typeof v === "bigint" ? v.toString() : v));

/**
 * Keeps the database in step with the chain, two ways:
 *  - state: re-reads every launch and position account (the source of truth
 *    for "what is true now")
 *  - history: walks new program transactions and stores their events (for
 *    the activity feed and price chart)
 */
export class Indexer {
  /** Chain clock (unix seconds) at the last sync. Phases are computed from it. */
  chainNow = Math.floor(Date.now() / 1000);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly connection: Connection,
    private readonly client: StepPadClient,
    private readonly db: Db,
    private readonly opts: { pollMs: number; publicUrl: string; log?: (msg: string) => void },
  ) {}

  start() {
    const tick = async () => {
      if (!this.running) {
        this.running = true;
        try {
          await this.syncOnce();
        } catch (e) {
          this.opts.log?.(`indexer: ${(e as Error).message}`);
        } finally {
          this.running = false;
        }
      }
      this.timer = setTimeout(tick, this.opts.pollMs);
    };
    void tick();
  }

  stop() {
    if (this.timer) clearTimeout(this.timer);
  }

  async syncOnce() {
    await this.syncClock();
    await this.syncState();
    await this.syncHistory();
    await this.loadMissingMetadata();
  }

  private async syncClock() {
    const slot = await this.connection.getSlot("confirmed");
    const t = await this.connection.getBlockTime(slot).catch(() => null);
    if (t) this.chainNow = t;
  }

  private async syncState() {
    const [launches, positions] = await Promise.all([
      this.client.launches(),
      this.client.program.account.position.all(),
    ]);
    const known = new Set(
      (this.db.prepare("SELECT mint FROM launches").all() as { mint: string }[]).map((r) => r.mint),
    );
    const fresh = launches.filter((l) => !known.has(l.mint.toBase58()));
    const meta = fresh.length ? await this.client.tokenMeta(fresh.map((l) => l.mint)) : new Map();

    const upsert = this.db.prepare(`
      INSERT INTO launches(mint, launch, creator, name, symbol, uri, status, created_at, deadline,
                           graduated_at, clearing_price, tokens_sold, sol_escrowed, pool, terms)
      VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(mint) DO UPDATE SET
        status = excluded.status, graduated_at = excluded.graduated_at, clearing_price = excluded.clearing_price,
        tokens_sold = excluded.tokens_sold, sol_escrowed = excluded.sol_escrowed, pool = excluded.pool`);
    const insertPos = this.db.prepare(
      "INSERT INTO positions(address, owner, launch, sol_paid, tokens) VALUES(?, ?, ?, ?, ?)",
    );
    inTransaction(this.db, () => {
      for (const l of launches) {
        const m = meta.get(l.mint.toBase58());
        upsert.run(
          l.mint.toBase58(), l.address.toBase58(), l.creator.toBase58(),
          m?.name ?? "", m?.symbol ?? "", m?.uri ?? "",
          l.status, l.createdAt, l.deadline, l.graduatedAt, l.clearingPrice.toString(),
          l.tokensSold.toString(), l.solEscrowed.toString(), l.pool?.toBase58() ?? null, termsJson(l),
        );
      }
      this.db.exec("DELETE FROM positions");
      for (const p of positions) {
        insertPos.run(
          p.publicKey.toBase58(), p.account.owner.toBase58(), p.account.launch.toBase58(),
          p.account.solPaid.toString(), p.account.tokens.toString(),
        );
      }
    });
  }

  private async syncHistory() {
    const until = getCursor(this.db, "last_signature") ?? undefined;
    // Newest first from the RPC; collect pages until we reach the cursor.
    const pending: ConfirmedSignatureInfo[] = [];
    let before: string | undefined;
    for (;;) {
      const page = await this.connection.getSignaturesForAddress(PROGRAM_ID, { until, before, limit: 1000 }, "confirmed");
      pending.push(...page);
      if (page.length < 1000) break;
      before = page[page.length - 1].signature;
    }
    if (!pending.length) return;
    pending.reverse(); // oldest first

    const insert = this.db.prepare(`
      INSERT OR IGNORE INTO events(signature, seq, type, launch, wallet, sol, tokens, fee, price,
                                   tokens_sold, sol_escrowed, slot, block_time)
      VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const sig of pending) {
      if (!sig.err) {
        const tx = await this.connection.getTransaction(sig.signature, {
          commitment: "confirmed",
          maxSupportedTransactionVersion: 0,
        });
        const logs = tx?.meta?.logMessages;
        if (!tx || !logs) throw new Error(`transaction ${sig.signature} not available yet`);
        const time = tx.blockTime ?? sig.blockTime ?? this.chainNow;
        parseEvents(logs).forEach((ev, seq) => {
          const r = eventRow(ev);
          insert.run(
            sig.signature, seq, ev.type, ev.launch.toBase58(), r.wallet, r.sol, r.tokens, r.fee, r.price ?? null,
            r.tokensSold, r.solEscrowed, tx.slot, time,
          );
        });
      }
      // Advance one transaction at a time so a crash never skips events.
      setCursor(this.db, "last_signature", sig.signature);
    }
  }

  /** Pull image, description and links from each new token's metadata document. */
  private async loadMissingMetadata() {
    const rows = this.db
      .prepare("SELECT mint, uri FROM launches WHERE meta_loaded = 0 LIMIT 20")
      .all() as { mint: string; uri: string }[];
    for (const row of rows) {
      let doc: any = null;
      try {
        const own = row.uri.startsWith(`${this.opts.publicUrl}/metadata/`);
        if (own) {
          const id = row.uri.slice(row.uri.lastIndexOf("/") + 1).replace(/\.json$/, "");
          const hit = this.db.prepare("SELECT json FROM metadata WHERE id = ?").get(id) as { json: string } | undefined;
          doc = hit ? JSON.parse(hit.json) : null;
        } else if (/^https:\/\//.test(row.uri)) {
          const res = await fetch(row.uri, { signal: AbortSignal.timeout(5000) });
          if (res.ok) doc = await res.json();
        }
      } catch {
        /* unreachable or malformed: leave the launch without an image */
      }
      const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
      const links = { twitter: str(doc?.twitter, 200), telegram: str(doc?.telegram, 200), website: str(doc?.website, 200) };
      this.db
        .prepare("UPDATE launches SET image = ?, description = ?, links = ?, meta_loaded = 1 WHERE mint = ?")
        .run(str(doc?.image, 500), str(doc?.description, 1000), JSON.stringify(links), row.mint);
    }
  }
}

function eventRow(ev: PadEvent) {
  const s = (v: bigint | undefined) => (v === undefined ? null : v.toString());
  switch (ev.type) {
    case "LaunchCreated":
      return { wallet: ev.creator.toBase58(), sol: null, tokens: null, fee: null, tokensSold: null, solEscrowed: null };
    case "Bought":
      return { wallet: ev.buyer.toBase58(), sol: s(ev.solPaid), tokens: s(ev.tokens), fee: null, price: s(ev.price), tokensSold: s(ev.tokensSold), solEscrowed: s(ev.solEscrowed) };
    case "Refunded":
      return { wallet: ev.owner.toBase58(), sol: s(ev.solReturned), tokens: s(ev.tokensReturned), fee: s(ev.fee), tokensSold: s(ev.tokensSold), solEscrowed: s(ev.solEscrowed) };
    case "Graduated":
      return { wallet: null, sol: s(ev.solEscrowed), tokens: null, fee: null, price: s(ev.clearingPrice), tokensSold: null, solEscrowed: s(ev.solEscrowed) };
    case "Migrated":
      return { wallet: ev.pool.toBase58(), sol: s(ev.poolSol), tokens: s(ev.poolTokens), fee: s(ev.fee), price: s(ev.clearingPrice), tokensSold: null, solEscrowed: null };
    case "Claimed":
      return { wallet: ev.owner.toBase58(), sol: s(ev.solReturned), tokens: s(ev.tokens), fee: null, tokensSold: null, solEscrowed: null };
  }
}
