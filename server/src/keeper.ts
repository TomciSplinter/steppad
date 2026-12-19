import {
  COMPUTE_UNITS,
  StepPadClient,
  launchPhase,
  sendIxs,
  type ConfigInfo,
  type LaunchInfo,
} from "@step-pad/sdk";
import type { Connection, Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";

export interface KeeperOptions {
  pollMs: number;
  /** Deliver tokens to buyers after migration (the keeper pays ~0.002 SOL each). */
  autoClaim: boolean;
  priorityMicroLamports: number;
  log?: (msg: string) => void;
}

const REFUNDS_PER_TX = 5;
const CLAIMS_PER_TX = 4;
const LOW_BALANCE_LAMPORTS = 50_000_000;

/**
 * The bot that finishes what the chain allows anyone to finish:
 *  - a launch missed its deadline (or its pool never appeared): refund every buyer
 *  - a launch graduated: create its pool
 *  - a launch migrated: deliver every buyer's tokens
 *
 * It holds no special rights. Every call it makes is open to anyone, so if it
 * stops, users can do the same from the site.
 */
export class Keeper {
  private timer?: NodeJS.Timeout;
  private running = false;
  private readonly log: (msg: string) => void;

  constructor(
    private readonly connection: Connection,
    private readonly client: StepPadClient,
    private readonly wallet: Keypair,
    private readonly opts: KeeperOptions,
  ) {
    this.log = opts.log ?? (() => {});
  }

  start() {
    this.log(`keeper wallet ${this.wallet.publicKey.toBase58()}`);
    const tick = async () => {
      if (!this.running) {
        this.running = true;
        try {
          await this.runOnce();
        } catch (e) {
          this.log(`keeper: ${(e as Error).message}`);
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

  /** One pass over every launch. Returns how many of each action landed. */
  async runOnce(): Promise<{ refunds: number; migrations: number; claims: number }> {
    const done = { refunds: 0, migrations: 0, claims: 0 };
    const config = await this.client.config();
    if (!config) return done;

    const slot = await this.connection.getSlot("confirmed");
    const now = (await this.connection.getBlockTime(slot)) ?? Math.floor(Date.now() / 1000);
    const launches = await this.client.launches();
    const actionable = launches.filter((l) => launchPhase(l, now) !== "live");
    if (!actionable.length) return done;

    const balance = await this.connection.getBalance(this.wallet.publicKey);
    if (balance < LOW_BALANCE_LAMPORTS) this.log(`keeper balance is low: ${balance / 1e9} SOL`);

    // One read for every open position, grouped by launch.
    const owners = new Map<string, PublicKey[]>();
    for (const p of await this.client.program.account.position.all()) {
      const key = p.account.launch.toBase58();
      owners.set(key, [...(owners.get(key) ?? []), p.account.owner]);
    }

    for (const launch of actionable) {
      const holders = owners.get(launch.address.toBase58()) ?? [];
      try {
        switch (launchPhase(launch, now)) {
          case "failed":
          case "stalled":
            done.refunds += await this.refundAll(launch, holders, config);
            break;
          case "graduated":
            await this.migrate(launch, config);
            done.migrations += 1;
            break;
          case "migrated":
            if (this.opts.autoClaim) done.claims += await this.claimAll(launch, holders);
            break;
        }
      } catch (e) {
        this.log(`launch ${launch.mint.toBase58()}: ${(e as Error).message}`);
      }
    }
    return done;
  }

  private async refundAll(launch: LaunchInfo, holders: PublicKey[], config: ConfigInfo): Promise<number> {
    let n = 0;
    for (let i = 0; i < holders.length; i += REFUNDS_PER_TX) {
      const batch = holders.slice(i, i + REFUNDS_PER_TX);
      const ixs = await Promise.all(
        batch.map((owner) =>
          this.client.refund({ caller: this.wallet.publicKey, owner, mint: launch.mint, feeRecipient: config.feeRecipient }),
        ),
      );
      const sig = await this.send(ixs, COMPUTE_UNITS.refund * batch.length);
      this.log(`refunded ${batch.length} buyer(s) of ${launch.mint.toBase58()}: ${sig}`);
      n += batch.length;
    }
    return n;
  }

  private async migrate(launch: LaunchInfo, config: ConfigInfo) {
    const ix = await this.client.migrate({ payer: this.wallet.publicKey, mint: launch.mint, config });
    const sig = await this.send([ix], COMPUTE_UNITS.migrate);
    this.log(`created pool for ${launch.mint.toBase58()}: ${sig}`);
  }

  private async claimAll(launch: LaunchInfo, holders: PublicKey[]): Promise<number> {
    let n = 0;
    for (let i = 0; i < holders.length; i += CLAIMS_PER_TX) {
      const batch = holders.slice(i, i + CLAIMS_PER_TX);
      const ixs = await Promise.all(
        batch.map((owner) => this.client.claimTokens({ payer: this.wallet.publicKey, owner, mint: launch.mint })),
      );
      const sig = await this.send(ixs, COMPUTE_UNITS.claimTokens * batch.length);
      this.log(`delivered tokens to ${batch.length} buyer(s) of ${launch.mint.toBase58()}: ${sig}`);
      n += batch.length;
    }
    return n;
  }

  private send(ixs: TransactionInstruction[], units: number) {
    return sendIxs(this.connection, this.wallet, ixs, {
      units,
      priorityMicroLamports: this.opts.priorityMicroLamports,
    });
  }
}
