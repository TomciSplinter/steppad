// Writes the account files the local validator needs so Raydium's pool
// program behaves as it does on mainnet: the wrapped-SOL mint and Raydium's
// pool-creation fee receiver (a wrapped-SOL token account).
import { PublicKey } from "@solana/web3.js";
import { mkdirSync, writeFileSync } from "node:fs";

const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const WSOL = new PublicKey("So11111111111111111111111111111111111111112");
const FEE_RECEIVER = new PublicKey("DNXgeM9EiiaAbaWvwjHj9fQQLAX5ZsfHyvmYUNRAdNC8");
const dir = new URL("../tests/fixtures/", import.meta.url).pathname;
mkdirSync(dir, { recursive: true });

const write = (name, pubkey, data, lamports) =>
  writeFileSync(
    dir + name,
    JSON.stringify({
      pubkey: pubkey.toBase58(),
      account: {
        lamports,
        data: [data.toString("base64"), "base64"],
        owner: TOKEN,
        executable: false,
        rentEpoch: 0,
        space: data.length,
      },
    }, null, 2),
  );

const mint = Buffer.alloc(82);
mint[44] = 9; // decimals
mint[45] = 1; // initialized
write("wsol-mint.json", WSOL, mint, 1_461_600);

const reserve = 2_039_280n;
const acc = Buffer.alloc(165);
WSOL.toBuffer().copy(acc, 0);
new PublicKey("11111111111111111111111111111112").toBuffer().copy(acc, 32);
acc[108] = 1; // initialized
acc.writeUInt32LE(1, 109); // is_native: Some
acc.writeBigUInt64LE(reserve, 113);
write("raydium-fee-receiver.json", FEE_RECEIVER, acc, Number(reserve));
console.log("fixtures written to", dir);
