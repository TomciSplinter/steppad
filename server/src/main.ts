// API + indexer, and the keeper too when KEEPER_KEYPAIR is set. Runs on Railway from the root Dockerfile.
import { StepPadClient } from "@step-pad/sdk";
import { Connection } from "@solana/web3.js";
import { buildApi } from "./api";
import { openDb } from "./db";
import { env, loadKeypair } from "./env";
import { Indexer } from "./indexer";
import { Keeper } from "./keeper";

const log = (msg: string) => console.log(`${new Date().toISOString()} ${msg}`);

const connection = new Connection(env.rpcUrl, "confirmed");
const client = new StepPadClient(connection);
const db = openDb(env.dataDir);

const indexer = new Indexer(connection, client, db, { pollMs: env.pollMs, publicUrl: env.publicUrl, log });
indexer.start();

if (env.keeperKeypair) {
  new Keeper(connection, client, loadKeypair(env.keeperKeypair), {
    pollMs: env.keeperPollMs,
    autoClaim: env.keeperAutoClaim,
    priorityMicroLamports: env.priorityMicroLamports,
    log,
  }).start();
}

const app = await buildApi({
  db,
  now: () => indexer.chainNow,
  dataDir: env.dataDir,
  publicUrl: env.publicUrl,
  corsOrigin: env.corsOrigin,
});
await app.listen({ port: env.port, host: env.host });
log(`api listening on ${env.host}:${env.port}, rpc ${env.rpcUrl}`);
