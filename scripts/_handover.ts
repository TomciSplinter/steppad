import { StepPadClient, sendIxs } from "@step-pad/sdk";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { readFileSync } from "node:fs";
const admin = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(process.env.ADMIN_KEYPAIR!, "utf8"))));
const to = new PublicKey(process.env.NEW_ADMIN!);
const connection = new Connection(process.env.RPC_URL!, "confirmed");
const client = new StepPadClient(connection);
console.log("tx", await sendIxs(connection, admin, [await client.updateConfig({ admin: admin.publicKey, newAdmin: to })]));
console.log("admin now", (await client.config())!.admin.toBase58());
