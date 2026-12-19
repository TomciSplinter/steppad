// Fills a local node with a few demo coins at different stages so the site
// has something to show. Needs the node, `npm run localnet:setup`, and the
// server (`npm run server`) running.
import { COMPUTE_UNITS, StepPadClient, sendIxs } from "@step-pad/sdk";
import { Connection, Keypair, LAMPORTS_PER_SOL } from "@solana/web3.js";
import { deflateSync } from "node:zlib";
import { RPC_URL, fund } from "./lib";

const API = process.env.API_URL ?? "http://127.0.0.1:8787";
const connection = new Connection(RPC_URL, "confirmed");
const client = new StepPadClient(connection);
const config = await client.config();
if (!config) throw new Error("Run `npm run localnet:setup` first.");

/** A flat-colour square PNG with a darker disc, as a data URL. */
function png(rgb: [number, number, number]): string {
  const size = 96;
  const raw = Buffer.alloc((size * 3 + 1) * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const inDisc = (x - 48) ** 2 + (y - 48) ** 2 < 30 ** 2;
      const o = y * (size * 3 + 1) + 1 + x * 3;
      rgb.forEach((c, i) => (raw[o + i] = inDisc ? Math.round(c * 0.55) : c));
    }
  }
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (b: Buffer) => (b.reduce((c, v) => crcTable[(c ^ v) & 0xff] ^ (c >>> 8), 0xffffffff) ^ 0xffffffff) >>> 0;
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc(body), body.length + 4);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const file = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  return `data:image/png;base64,${file.toString("base64")}`;
}

const coins: { name: string; symbol: string; description: string; rgb: [number, number, number]; buys: number[] }[] = [
  { name: "Stair Frog", symbol: "FROG", description: "Took the stairs. Paid the same as everyone.", rgb: [242, 106, 27], buys: [4, 9, 2.5, 6] },
  { name: "Floor Cat", symbol: "FLOOR", description: "Waiting for the floor. Patiently.", rgb: [255, 178, 127], buys: [1, 0.5, 3] },
  { name: "Sold Out Dog", symbol: "SOLD", description: "Bought the rest at the open.", rgb: [143, 47, 4], buys: [3, 120] },
  { name: "Last Step", symbol: "LAST", description: "Just launched.", rgb: [212, 81, 12], buys: [0.2] },
];

for (const coin of coins) {
  const creator = Keypair.generate();
  await fund(connection, creator.publicKey, 2);
  const meta = (await (
    await fetch(`${API}/metadata`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: coin.name, symbol: coin.symbol, description: coin.description, image: png(coin.rgb) }),
    })
  ).json()) as { uri: string };
  const mint = Keypair.generate();
  await sendIxs(
    connection,
    creator,
    [await client.createLaunch({ creator: creator.publicKey, mint: mint.publicKey, feeRecipient: config.feeRecipient, name: coin.name, symbol: coin.symbol, uri: meta.uri })],
    { signers: [mint], units: COMPUTE_UNITS.createLaunch },
  );
  for (const amount of coin.buys) {
    const buyer = Keypair.generate();
    await fund(connection, buyer.publicKey, amount + 1);
    await sendIxs(
      connection,
      buyer,
      [await client.buy({ buyer: buyer.publicKey, mint: mint.publicKey, solIn: BigInt(Math.round(amount * LAMPORTS_PER_SOL)), minTokensOut: 0n })],
      { units: COMPUTE_UNITS.buy },
    );
    await new Promise((r) => setTimeout(r, 1200)); // spread buys out for the chart
  }
  console.log(`${coin.symbol.padEnd(7)} ${mint.publicKey.toBase58()}  ${coin.buys.reduce((a, b) => a + b, 0)} SOL in`);
}
