import cors from "@fastify/cors";
import {
  fdvSol,
  launchPhase,
  priceAt,
  progress,
  raiseAt,
  secsToNextStep,
  solToSellOut,
  stepsAt,
  totalSteps,
  type LaunchPhase,
  type LaunchStatus,
  type Terms,
} from "@step-pad/sdk";
import Fastify, { type FastifyInstance } from "fastify";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Db } from "./db";

interface LaunchRow {
  mint: string; launch: string; creator: string; name: string; symbol: string; uri: string;
  image: string; description: string; links: string; status: LaunchStatus; created_at: number;
  deadline: number; graduated_at: number; clearing_price: string; tokens_sold: string; sol_escrowed: string;
  pool: string | null; terms: string;
}

function parseTerms(json: string): Terms {
  const t = JSON.parse(json);
  return {
    ...t,
    creationFeeLamports: BigInt(t.creationFeeLamports),
    totalSupply: BigInt(t.totalSupply),
    saleSupply: BigInt(t.saleSupply),
    startPrice: BigInt(t.startPrice),
    floorPrice: BigInt(t.floorPrice),
  };
}

function launchView(row: LaunchRow, now: number, buyers: number) {
  const terms = parseTerms(row.terms);
  const tokensSold = BigInt(row.tokens_sold);
  const clearing = BigInt(row.clearing_price || "0");
  const phase = launchPhase(
    { status: row.status, deadline: row.deadline, graduatedAt: row.graduated_at, terms },
    now,
  );
  const elapsed = now - row.created_at;
  // While the sale runs, the price is the schedule's; after a sell-out it is
  // frozen at the clearing price; after a failed sale it sits at the floor.
  const price = clearing > 0n ? clearing : priceAt(terms, elapsed);
  return {
    mint: row.mint,
    launch: row.launch,
    creator: row.creator,
    name: row.name,
    symbol: row.symbol,
    uri: row.uri,
    image: row.image,
    description: row.description,
    links: JSON.parse(row.links || "{}"),
    status: row.status,
    phase,
    createdAt: row.created_at,
    deadline: row.deadline,
    graduatedAt: row.graduated_at,
    clearingPrice: row.clearing_price || "0",
    tokensSold: row.tokens_sold,
    solEscrowed: row.sol_escrowed,
    pool: row.pool,
    terms: JSON.parse(row.terms),
    progress: progress(terms, tokensSold),
    /** Lamports per 1,000 tokens. */
    price: price.toString(),
    step: stepsAt(terms, elapsed),
    totalSteps: totalSteps(terms),
    nextStepIn: phase === "live" ? secsToNextStep(terms, elapsed) : null,
    nextPrice: phase === "live" && secsToNextStep(terms, elapsed) !== null
      ? priceAt(terms, elapsed + (secsToNextStep(terms, elapsed) ?? 0)).toString()
      : null,
    fdvSol: fdvSol(terms, price),
    raiseIfSoldOutNow: raiseAt(terms, price),
    solToSellOut: solToSellOut(terms, tokensSold, price).toString(),
    buyers,
  };
}

const IMAGE_TYPES: Record<string, { ext: string; magic: (b: Buffer) => boolean }> = {
  "image/png": { ext: "png", magic: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  "image/jpeg": { ext: "jpg", magic: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  "image/gif": { ext: "gif", magic: (b) => b.subarray(0, 4).toString("latin1") === "GIF8" },
  "image/webp": { ext: "webp", magic: (b) => b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP" },
};
const MAX_IMAGE_BYTES = 1_500_000;

export interface ApiDeps {
  db: Db;
  /** Chain clock in unix seconds. */
  now: () => number;
  dataDir: string;
  publicUrl: string;
  corsOrigin: string;
}

export async function buildApi(deps: ApiDeps): Promise<FastifyInstance> {
  const { db } = deps;
  const filesDir = join(deps.dataDir, "files");
  mkdirSync(filesDir, { recursive: true });

  const app = Fastify({ bodyLimit: 3_000_000 });
  await app.register(cors, {
    origin: deps.corsOrigin === "*" ? true : deps.corsOrigin.split(",").map((s) => s.trim()),
  });

  const buyerCounts = () =>
    new Map(
      (db.prepare("SELECT launch, COUNT(*) AS n FROM positions GROUP BY launch").all() as { launch: string; n: number }[]).map(
        (r) => [r.launch, r.n],
      ),
    );
  const oneLaunch = (mint: string) =>
    db.prepare("SELECT * FROM launches WHERE mint = ?").get(mint) as LaunchRow | undefined;

  app.get("/health", async () => ({ ok: true, now: deps.now() }));

  app.get("/launches", async (req) => {
    const q = req.query as { phase?: string; sort?: string; limit?: string; offset?: string; creator?: string };
    const now = deps.now();
    const counts = buyerCounts();
    let list = (db.prepare("SELECT * FROM launches").all() as unknown as LaunchRow[]).map((r) =>
      launchView(r, now, counts.get(r.launch) ?? 0),
    );
    if (q.creator) list = list.filter((l) => l.creator === q.creator);
    if (q.phase) {
      // "bonding" = still buyable; "refunding" = money going back.
      const groups: Record<string, LaunchPhase[]> = {
        bonding: ["live"],
        refunding: ["failed", "stalled"],
        graduated: ["graduated", "migrated"],
      };
      const want = groups[q.phase] ?? [q.phase as LaunchPhase];
      list = list.filter((l) => want.includes(l.phase));
    }
    const sorters: Record<string, (a: any, b: any) => number> = {
      new: (a, b) => b.createdAt - a.createdAt,
      progress: (a, b) => b.progress - a.progress,
      cheapest: (a, b) => Number(BigInt(a.price) - BigInt(b.price)),
      ending: (a, b) => a.deadline - b.deadline,
      raised: (a, b) => Number(BigInt(b.solEscrowed) - BigInt(a.solEscrowed)),
    };
    list.sort(sorters[q.sort ?? "new"] ?? sorters.new);
    const offset = Math.max(0, Number(q.offset ?? 0) || 0);
    const limit = Math.min(200, Math.max(1, Number(q.limit ?? 60) || 60));
    return { now, total: list.length, launches: list.slice(offset, offset + limit) };
  });

  app.get("/launches/:mint", async (req, reply) => {
    const { mint } = req.params as { mint: string };
    const row = oneLaunch(mint);
    if (!row) return reply.code(404).send({ error: "launch not found" });
    const now = deps.now();
    return { now, launch: launchView(row, now, buyerCounts().get(row.launch) ?? 0) };
  });

  app.get("/launches/:mint/events", async (req, reply) => {
    const { mint } = req.params as { mint: string };
    const row = oneLaunch(mint);
    if (!row) return reply.code(404).send({ error: "launch not found" });
    const limit = Math.min(200, Math.max(1, Number((req.query as any).limit ?? 50) || 50));
    const events = db
      .prepare(
        `SELECT signature, type, wallet, sol, tokens, fee, block_time AS time
         FROM events WHERE launch = ? ORDER BY id DESC LIMIT ?`,
      )
      .all(row.launch, limit);
    return { events };
  });

  /** The price schedule plus every buy, for the coin page chart. */
  app.get("/launches/:mint/chart", async (req, reply) => {
    const { mint } = req.params as { mint: string };
    const row = oneLaunch(mint);
    if (!row) return reply.code(404).send({ error: "launch not found" });
    const terms = parseTerms(row.terms);
    const n = totalSteps(terms);
    const schedule = Array.from({ length: n + 1 }, (_, k) => ({
      time: row.created_at + k * terms.stepSecs,
      price: priceAt(terms, k * terms.stepSecs).toString(),
    }));
    const buys = (
      db
        .prepare(
          `SELECT wallet, sol, tokens, price, block_time FROM events
           WHERE launch = ? AND type = 'Bought' ORDER BY id ASC`,
        )
        .all(row.launch) as { wallet: string; sol: string; tokens: string; price: string; block_time: number }[]
    ).map((r) => ({ time: r.block_time, wallet: r.wallet, sol: r.sol, tokens: r.tokens, price: r.price }));
    return { schedule, buys, clearingPrice: row.clearing_price || "0", createdAt: row.created_at, deadline: row.deadline };
  });

  app.get("/launches/:mint/positions", async (req, reply) => {
    const { mint } = req.params as { mint: string };
    const row = oneLaunch(mint);
    if (!row) return reply.code(404).send({ error: "launch not found" });
    const positions = db
      .prepare(
        `SELECT owner, sol_paid AS solPaid, tokens FROM positions WHERE launch = ?
         ORDER BY CAST(tokens AS REAL) DESC LIMIT 100`,
      )
      .all(row.launch);
    return { positions };
  });

  app.get("/wallets/:wallet/positions", async (req) => {
    const { wallet } = req.params as { wallet: string };
    const now = deps.now();
    const counts = buyerCounts();
    const rows = db
      .prepare(
        `SELECT p.sol_paid AS p_sol_paid, p.tokens AS p_tokens, l.* FROM positions p
         JOIN launches l ON l.launch = p.launch WHERE p.owner = ?`,
      )
      .all(wallet) as unknown as (LaunchRow & { p_sol_paid: string; p_tokens: string })[];
    return {
      now,
      positions: rows.map((r) => ({
        solPaid: r.p_sol_paid,
        tokens: r.p_tokens,
        launch: launchView(r, now, counts.get(r.launch) ?? 0),
      })),
    };
  });

  // ------------------------------------------------ metadata hosting

  const uploads = new Map<string, number[]>();
  const allowUpload = (ip: string) => {
    const cutoff = Date.now() - 60_000;
    const recent = (uploads.get(ip) ?? []).filter((t) => t > cutoff);
    if (recent.length >= 10) return false;
    recent.push(Date.now());
    uploads.set(ip, recent);
    return true;
  };

  /**
   * Store a token's image and metadata document; returns the URI to put
   * on-chain. Body: { name, symbol, description?, image? (data URL),
   * twitter?, telegram?, website? }.
   */
  app.post("/metadata", async (req, reply) => {
    if (!allowUpload(req.ip)) return reply.code(429).send({ error: "too many uploads, try again in a minute" });
    const b = (req.body ?? {}) as Record<string, unknown>;
    const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
    const name = text(b.name, 32);
    const symbol = text(b.symbol, 10);
    if (!name || !symbol) return reply.code(400).send({ error: "name and symbol are required" });
    const link = (v: unknown) => {
      const s = text(v, 200);
      return /^https:\/\/[^\s]+$/.test(s) ? s : "";
    };

    let image = "";
    if (typeof b.image === "string" && b.image) {
      const m = /^data:(image\/[a-z]+);base64,([A-Za-z0-9+/=]+)$/.exec(b.image);
      const type = m && IMAGE_TYPES[m[1]];
      if (!m || !type) return reply.code(400).send({ error: "image must be a PNG, JPEG, GIF or WebP" });
      const bytes = Buffer.from(m[2], "base64");
      if (bytes.length > MAX_IMAGE_BYTES) return reply.code(400).send({ error: "image is larger than 1.5 MB" });
      if (!type.magic(bytes)) return reply.code(400).send({ error: "image data does not match its type" });
      const file = `${createHash("sha256").update(bytes).digest("hex").slice(0, 32)}.${type.ext}`;
      const path = join(filesDir, file);
      if (!existsSync(path)) writeFileSync(path, bytes);
      image = `${deps.publicUrl}/files/${file}`;
    }

    const doc = {
      name,
      symbol,
      description: text(b.description, 1000),
      image,
      twitter: link(b.twitter),
      telegram: link(b.telegram),
      website: link(b.website),
    };
    const id = randomBytes(12).toString("hex");
    db.prepare("INSERT INTO metadata(id, json, created_at) VALUES(?, ?, ?)").run(id, JSON.stringify(doc), Math.floor(Date.now() / 1000));
    return { uri: `${deps.publicUrl}/metadata/${id}.json`, image };
  });

  app.get("/metadata/:file", async (req, reply) => {
    const id = (req.params as { file: string }).file.replace(/\.json$/, "");
    const hit = db.prepare("SELECT json FROM metadata WHERE id = ?").get(id) as { json: string } | undefined;
    if (!hit) return reply.code(404).send({ error: "not found" });
    return reply.header("cache-control", "public, max-age=31536000, immutable").type("application/json").send(hit.json);
  });

  app.get("/files/:file", async (req, reply) => {
    const { file } = req.params as { file: string };
    const m = /^[a-f0-9]{32}\.(png|jpg|gif|webp)$/.exec(file);
    const path = join(filesDir, file);
    if (!m || !existsSync(path)) return reply.code(404).send({ error: "not found" });
    const mime = { png: "image/png", jpg: "image/jpeg", gif: "image/gif", webp: "image/webp" }[m[1]]!;
    return reply
      .header("cache-control", "public, max-age=31536000, immutable")
      .header("x-content-type-options", "nosniff")
      .type(mime)
      .send(readFileSync(path));
  });

  return app;
}
