// The keeper on its own, for running it apart from the API.
import { StepPadClient } from "@step-pad/sdk";
import { Connection } from "@solana/web3.js";
import { env, loadKeypair } from "./env";
import { Keeper } from "./keeper";

if (!env.keeperKeypair) {
  console.error("Set KEEPER_KEYPAIR to a keypair file path or JSON array.");
  process.exit(1);
}
const connection = new Connection(env.rpcUrl, "confirmed");
new Keeper(connection, new StepPadClient(connection), loadKeypair(env.keeperKeypair), {
  pollMs: env.keeperPollMs,
  autoClaim: env.keeperAutoClaim,
  priorityMicroLamports: env.priorityMicroLamports,
  log: (msg) => console.log(`${new Date().toISOString()} ${msg}`),
}).start();
