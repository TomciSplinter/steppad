// A first check after deploying: one launch, one buy, one early exit, with the admin wallet.
//   RPC_URL=https://api.devnet.solana.com ADMIN_KEYPAIR=.devnet/deployer.json npx tsx scripts/devnet-smoke.ts
import { COMPUTE_UNITS, StepPadClient, quoteBuy, sendIxs, priceAt } from "@step-pad/sdk";
import { Connection, Keypair } from "@solana/web3.js";
import { readFileSync } from "node:fs";
import { RPC_URL } from "./lib";

const me = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(process.env.ADMIN_KEYPAIR!, "utf8"))));
const connection = new Connection(RPC_URL, "confirmed");
const client = new StepPadClient(connection);
const config = (await client.config())!;
const mint = Keypair.generate();
const bal = async () => (await connection.getBalance(me.publicKey)) / 1e9;

console.log("launch:", await sendIxs(connection, me, [await client.createLaunch({ creator: me.publicKey, mint: mint.publicKey, feeRecipient: config.feeRecipient, name: process.env.SMOKE_NAME ?? "Smoke Test", symbol: "SMOKE", uri: "" })], { signers: [mint], units: COMPUTE_UNITS.createLaunch }));
console.log("mint  :", mint.publicKey.toBase58());
const launch = (await client.launch(mint.publicKey))!;
const solIn = BigInt(process.env.SMOKE_SOL_LAMPORTS ?? 100_000_000);
const now = (await connection.getBlockTime(await connection.getSlot("confirmed")))!;
const quote = quoteBuy(priceAt(launch.terms, now - launch.createdAt), launch.terms.saleSupply - launch.tokensSold, solIn);
const before = await bal();
console.log("buy   :", await sendIxs(connection, me, [await client.buy({ buyer: me.publicKey, mint: mint.publicKey, solIn, minTokensOut: quote.tokensOut })], { units: COMPUTE_UNITS.buy }));
const pos = (await client.position(mint.publicKey, me.publicKey))!;
console.log("position:", { tokens: pos.tokens.toString(), solPaid: pos.solPaid.toString() }, "escrowed:", (await client.launch(mint.publicKey))!.solEscrowed.toString());
// No exits during a sale: a refund now must be refused.
await sendIxs(connection, me, [await client.refund({ caller: me.publicKey, owner: me.publicKey, mint: mint.publicKey, feeRecipient: config.feeRecipient })])
  .then(() => { throw new Error("refund during the sale should have failed"); })
  .catch((e) => { if (!/RefundClosed|0x177/.test(String(e))) throw e; console.log("refund during sale: refused, as it should be"); });
console.log("wallet change over launch + buy (SOL):", ((await bal()) - before).toFixed(6));
