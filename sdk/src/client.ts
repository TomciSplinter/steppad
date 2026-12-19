import { AnchorProvider, Program } from "@coral-xyz/anchor";
import BN from "bn.js";
import { ExtensionType, getExtensionData, unpackMint } from "@solana/spl-token";
import { unpack as unpackTokenMetadata } from "@solana/spl-token-metadata";
import {
  Connection,
  PublicKey,
  SYSVAR_RENT_PUBKEY,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  VersionedTransaction,
} from "@solana/web3.js";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  RAYDIUM_FEE_RECEIVER,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  WSOL_MINT,
} from "./constants";
import idl from "./idl/step_pad.json";
import type { StepPad } from "./idl/step_pad";
import { ata, configPda, escrowPda, launchPda, positionPda, raydiumPoolKeys } from "./pdas";
import type { ConfigInfo, LaunchInfo, LaunchStatus, PoolSettings, PositionInfo, Terms, TokenMeta } from "./types";

const big = (v: BN) => BigInt(v.toString());
const bn = (v: bigint | number) => new BN(v.toString());

function toTerms(t: any): Terms {
  return {
    failedRefundFeeBps: t.failedRefundFeeBps,
    graduationFeeBps: t.graduationFeeBps,
    creationFeeLamports: big(t.creationFeeLamports),
    durationSecs: t.durationSecs.toNumber(),
    stepSecs: t.stepSecs.toNumber(),
    migrationGraceSecs: t.migrationGraceSecs.toNumber(),
    totalSupply: big(t.totalSupply),
    saleSupply: big(t.saleSupply),
    startPrice: big(t.startPrice),
    floorPrice: big(t.floorPrice),
  };
}

function fromTerms(t: Terms) {
  return {
    failedRefundFeeBps: t.failedRefundFeeBps,
    graduationFeeBps: t.graduationFeeBps,
    creationFeeLamports: bn(t.creationFeeLamports),
    durationSecs: bn(t.durationSecs),
    stepSecs: bn(t.stepSecs),
    migrationGraceSecs: bn(t.migrationGraceSecs),
    totalSupply: bn(t.totalSupply),
    saleSupply: bn(t.saleSupply),
    startPrice: bn(t.startPrice),
    floorPrice: bn(t.floorPrice),
  };
}

const fromPool = (p: PoolSettings) => ({
  program: p.program,
  ammConfig: p.ammConfig,
  rentReserveLamports: bn(p.rentReserveLamports),
});

function toLaunch(address: PublicKey, a: any): LaunchInfo {
  const status = Object.keys(a.status)[0] as LaunchStatus;
  return {
    address,
    creator: a.creator,
    mint: a.mint,
    status,
    terms: toTerms(a.terms),
    createdAt: a.createdAt.toNumber(),
    deadline: a.deadline.toNumber(),
    graduatedAt: a.graduatedAt.toNumber(),
    clearingPrice: big(a.clearingPrice),
    tokensSold: big(a.tokensSold),
    solEscrowed: big(a.solEscrowed),
    pool: a.pool.equals(PublicKey.default) ? null : a.pool,
  };
}

const toPosition = (address: PublicKey, a: any): PositionInfo => ({
  address,
  owner: a.owner,
  launch: a.launch,
  solPaid: big(a.solPaid),
  tokens: big(a.tokens),
});

/** A wallet that can only read. Lets the client work before a wallet connects. */
const readOnlyWallet = {
  publicKey: PublicKey.default,
  signTransaction: async <T extends Transaction | VersionedTransaction>(_: T): Promise<T> => {
    throw new Error("read-only");
  },
  signAllTransactions: async <T extends Transaction | VersionedTransaction>(_: T[]): Promise<T[]> => {
    throw new Error("read-only");
  },
};

/**
 * Reads Step Pad state and builds its instructions. It never signs or
 * sends: callers add the instructions to a transaction and sign with their
 * own wallet or keypair.
 */
export class StepPadClient {
  readonly program: Program<StepPad>;

  constructor(readonly connection: Connection) {
    const provider = new AnchorProvider(connection, readOnlyWallet, { commitment: "confirmed" });
    this.program = new Program(idl as StepPad, provider);
  }

  // ------------------------------------------------------------- reads

  async config(): Promise<ConfigInfo | null> {
    const c = await this.program.account.config.fetchNullable(configPda());
    if (!c) return null;
    return {
      admin: c.admin,
      feeRecipient: c.feeRecipient,
      pool: {
        program: c.pool.program,
        ammConfig: c.pool.ammConfig,
        rentReserveLamports: big(c.pool.rentReserveLamports),
      },
      paused: c.paused,
      terms: toTerms(c.terms),
    };
  }

  async launch(mint: PublicKey): Promise<LaunchInfo | null> {
    const address = launchPda(mint);
    const a = await this.program.account.launch.fetchNullable(address);
    return a ? toLaunch(address, a) : null;
  }

  async launches(): Promise<LaunchInfo[]> {
    const all = await this.program.account.launch.all();
    return all.map((x) => toLaunch(x.publicKey, x.account));
  }

  async position(mint: PublicKey, owner: PublicKey): Promise<PositionInfo | null> {
    const address = positionPda(launchPda(mint), owner);
    const a = await this.program.account.position.fetchNullable(address);
    return a ? toPosition(address, a) : null;
  }

  /** Every open position in one launch. */
  async positionsOfLaunch(launch: PublicKey): Promise<PositionInfo[]> {
    // Position layout: 8 discriminator, 32 owner, 32 launch.
    const all = await this.program.account.position.all([{ memcmp: { offset: 40, bytes: launch.toBase58() } }]);
    return all.map((x) => toPosition(x.publicKey, x.account));
  }

  /** Every open position one wallet holds. */
  async positionsOfOwner(owner: PublicKey): Promise<PositionInfo[]> {
    const all = await this.program.account.position.all([{ memcmp: { offset: 8, bytes: owner.toBase58() } }]);
    return all.map((x) => toPosition(x.publicKey, x.account));
  }

  /** Name, symbol and URI stored on each mint (Token-2022 metadata). */
  async tokenMeta(mints: PublicKey[]): Promise<Map<string, TokenMeta>> {
    const out = new Map<string, TokenMeta>();
    for (let i = 0; i < mints.length; i += 100) {
      const chunk = mints.slice(i, i + 100);
      const infos = await this.connection.getMultipleAccountsInfo(chunk);
      infos.forEach((info, j) => {
        if (!info) return;
        try {
          const mint = unpackMint(chunk[j], info, TOKEN_2022_PROGRAM_ID);
          const data = getExtensionData(ExtensionType.TokenMetadata, mint.tlvData);
          if (!data) return;
          const md = unpackTokenMetadata(data);
          out.set(chunk[j].toBase58(), { name: md.name, symbol: md.symbol, uri: md.uri });
        } catch {
          /* not a Step Pad mint */
        }
      });
    }
    return out;
  }

  // ------------------------------------------------------ instructions

  initializeConfig(args: {
    admin: PublicKey;
    terms: Terms;
    feeRecipient: PublicKey;
    pool: PoolSettings;
  }): Promise<TransactionInstruction> {
    return this.program.methods
      .initializeConfig(fromTerms(args.terms), args.feeRecipient, fromPool(args.pool))
      .accountsStrict({ admin: args.admin, config: configPda(), systemProgram: SystemProgram.programId })
      .instruction();
  }

  updateConfig(args: {
    admin: PublicKey;
    terms?: Terms;
    feeRecipient?: PublicKey;
    pool?: PoolSettings;
    paused?: boolean;
    newAdmin?: PublicKey;
  }): Promise<TransactionInstruction> {
    return this.program.methods
      .updateConfig({
        terms: args.terms ? fromTerms(args.terms) : null,
        feeRecipient: args.feeRecipient ?? null,
        pool: args.pool ? fromPool(args.pool) : null,
        paused: args.paused ?? null,
        admin: args.newAdmin ?? null,
      })
      .accountsStrict({ admin: args.admin, config: configPda() })
      .instruction();
  }

  /** `mint` is a fresh keypair's public key; that keypair must also sign. */
  createLaunch(args: {
    creator: PublicKey;
    mint: PublicKey;
    feeRecipient: PublicKey;
    name: string;
    symbol: string;
    uri: string;
  }): Promise<TransactionInstruction> {
    const launch = launchPda(args.mint);
    const escrow = escrowPda(launch);
    return this.program.methods
      .createLaunch(args.name, args.symbol, args.uri)
      .accountsStrict({
        creator: args.creator,
        config: configPda(),
        feeRecipient: args.feeRecipient,
        mint: args.mint,
        launch,
        escrow,
        vault: ata(escrow, args.mint),
        tokenProgram: TOKEN_2022_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .instruction();
  }

  buy(args: { buyer: PublicKey; mint: PublicKey; solIn: bigint; minTokensOut: bigint }): Promise<TransactionInstruction> {
    const launch = launchPda(args.mint);
    return this.program.methods
      .buy(bn(args.solIn), bn(args.minTokensOut))
      .accountsStrict({
        buyer: args.buyer,
        config: configPda(),
        launch,
        escrow: escrowPda(launch),
        position: positionPda(launch, args.buyer),
        systemProgram: SystemProgram.programId,
      })
      .instruction();
  }

  /** `caller` signs. Before the deadline it must be the owner; after, anyone. */
  refund(args: { caller: PublicKey; owner: PublicKey; mint: PublicKey; feeRecipient: PublicKey }): Promise<TransactionInstruction> {
    const launch = launchPda(args.mint);
    return this.program.methods
      .refund()
      .accountsStrict({
        caller: args.caller,
        owner: args.owner,
        config: configPda(),
        feeRecipient: args.feeRecipient,
        launch,
        escrow: escrowPda(launch),
        position: positionPda(launch, args.owner),
        systemProgram: SystemProgram.programId,
      })
      .instruction();
  }

  /**
   * Create the Raydium pool for a graduated launch. Needs about 250k compute
   * units: add a compute-budget instruction (see `withComputeBudget`).
   */
  async migrate(args: { payer: PublicKey; mint: PublicKey; config?: ConfigInfo }): Promise<TransactionInstruction> {
    const config = args.config ?? (await this.config());
    if (!config) throw new Error("Step Pad config is not initialized");
    const feeReceiver = RAYDIUM_FEE_RECEIVER[config.pool.program.toBase58()];
    if (!feeReceiver) throw new Error(`Unknown pool program ${config.pool.program.toBase58()}`);
    const launch = launchPda(args.mint);
    const escrow = escrowPda(launch);
    const k = raydiumPoolKeys(config.pool.program, config.pool.ammConfig, args.mint);
    return this.program.methods
      .migrate()
      .accountsStrict({
        payer: args.payer,
        config: configPda(),
        feeRecipient: config.feeRecipient,
        launch,
        escrow,
        mint: args.mint,
        wsolMint: WSOL_MINT,
        vault: ata(escrow, args.mint),
        escrowWsol: ata(escrow, WSOL_MINT, TOKEN_PROGRAM_ID),
        poolProgram: config.pool.program,
        ammConfig: config.pool.ammConfig,
        poolAuthority: k.authority,
        poolState: k.pool,
        lpMint: k.lpMint,
        escrowLp: ata(escrow, k.lpMint, TOKEN_PROGRAM_ID),
        poolVaultMint: k.vaultMint,
        poolVaultWsol: k.vaultWsol,
        createPoolFee: feeReceiver,
        observationState: k.observation,
        tokenProgram: TOKEN_PROGRAM_ID,
        token2022Program: TOKEN_2022_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
        rent: SYSVAR_RENT_PUBKEY,
      })
      .instruction();
  }

  /** Deliver `owner`'s tokens and overpayment after migration. `payer` covers the token account rent. */
  claimTokens(args: { payer: PublicKey; owner: PublicKey; mint: PublicKey }): Promise<TransactionInstruction> {
    const launch = launchPda(args.mint);
    const escrow = escrowPda(launch);
    return this.program.methods
      .claimTokens()
      .accountsStrict({
        payer: args.payer,
        owner: args.owner,
        launch,
        escrow,
        mint: args.mint,
        vault: ata(escrow, args.mint),
        ownerToken: ata(args.owner, args.mint),
        position: positionPda(launch, args.owner),
        tokenProgram: TOKEN_2022_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .instruction();
  }
}
