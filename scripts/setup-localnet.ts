// Prepares a local node started with `npm run localnet`:
//  - creates and funds admin, fee and keeper wallets under .localnet/
//  - creates a Raydium fee tier (the fixture build lets a local key do this)
//  - initializes Step Pad's config, or updates it if it already exists
//
// Terms can be overridden for quick tests, e.g. DURATION_SECS=120 EXIT_LOCK_SECS=10
import {
  PROGRAM_ID,
  RAYDIUM_CPMM_MAINNET,
  StepPadClient,
  sendIxs,
  type PoolSettings,
  type Terms,
} from "@step-pad/sdk";
import { Connection, Keypair, PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { RPC_URL, fund, loadOrCreateKeypair } from "./lib";

const n = (name: string, fallback: number) => Number(process.env[name] ?? fallback);

// Prices are lamports per 1,000 tokens. With 500M tokens on sale, a sale
// that sells out at the opening price raises 100 SOL, and one that only sells
// out at the floor raises 2 SOL.
export const defaultTerms = (): Terms => ({
  failedRefundFeeBps: n("FAILED_REFUND_FEE_BPS", 100),
  graduationFeeBps: n("GRADUATION_FEE_BPS", 200),
  creationFeeLamports: BigInt(n("CREATION_FEE_LAMPORTS", 20_000_000)),
  durationSecs: n("DURATION_SECS", 24 * 3600),
  stepSecs: n("STEP_SECS", 600),
  migrationGraceSecs: n("MIGRATION_GRACE_SECS", 24 * 3600),
  totalSupply: 1_000_000_000_000_000n,
  saleSupply: 500_000_000_000_000n,
  startPrice: BigInt(n("START_PRICE", 200_000)),
  floorPrice: BigInt(n("FLOOR_PRICE", 4_000)),
});

export async function setupLocalnet(terms: Terms = defaultTerms()) {
  const connection = new Connection(RPC_URL, "confirmed");
  const client = new StepPadClient(connection);
  const admin = loadOrCreateKeypair(".localnet/admin.json");
  const fee = loadOrCreateKeypair(".localnet/fee.json");
  const keeper = loadOrCreateKeypair(".localnet/keeper.json");
  await fund(connection, admin.publicKey, 100);
  await fund(connection, fee.publicKey, 1);
  await fund(connection, keeper.publicKey, 10);

  // Raydium fee tier 0 with mainnet-like values: 0.25% trade fee, 0.15 SOL per pool.
  const rayAdmin = Keypair.fromSecretKey(
    Uint8Array.from(JSON.parse(readFileSync("tests/fixtures/raydium-localnet-admin.json", "utf8"))),
  );
  const [ammConfig] = PublicKey.findProgramAddressSync(
    [Buffer.from("amm_config"), Buffer.from([0, 0])],
    RAYDIUM_CPMM_MAINNET,
  );
  if (!(await connection.getAccountInfo(ammConfig))) {
    await fund(connection, rayAdmin.publicKey, 1);
    const data = Buffer.alloc(8 + 2 + 5 * 8);
    createHash("sha256").update("global:create_amm_config").digest().copy(data, 0, 0, 8);
    data.writeUInt16LE(0, 8);
    [2_500n, 120_000n, 40_000n, 150_000_000n, 0n].forEach((v, i) => data.writeBigUInt64LE(v, 10 + i * 8));
    await sendIxs(connection, rayAdmin, [
      new TransactionInstruction({
        programId: RAYDIUM_CPMM_MAINNET,
        keys: [
          { pubkey: rayAdmin.publicKey, isSigner: true, isWritable: true },
          { pubkey: ammConfig, isSigner: false, isWritable: true },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        ],
        data,
      }),
    ]);
  }

  const pool: PoolSettings = {
    program: RAYDIUM_CPMM_MAINNET,
    ammConfig,
    rentReserveLamports: BigInt(n("POOL_RENT_RESERVE_LAMPORTS", 50_000_000)),
  };
  const existing = await client.config();
  if (!existing) {
    await sendIxs(connection, admin, [
      await client.initializeConfig({ admin: admin.publicKey, terms, feeRecipient: fee.publicKey, pool }),
    ]);
  } else {
    await sendIxs(connection, admin, [
      await client.updateConfig({ admin: admin.publicKey, terms, feeRecipient: fee.publicKey, pool, paused: false }),
    ]);
  }
  return { connection, client, admin, fee, keeper, ammConfig };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const s = await setupLocalnet();
  console.log("program       ", PROGRAM_ID.toBase58());
  console.log("admin         ", s.admin.publicKey.toBase58(), "(.localnet/admin.json)");
  console.log("fee wallet    ", s.fee.publicKey.toBase58());
  console.log("keeper        ", s.keeper.publicKey.toBase58(), "(.localnet/keeper.json)");
  console.log("raydium config", s.ammConfig.toBase58());
  console.log("config ready. Launches run for", (await s.client.config())!.terms.durationSecs, "seconds.");
}
