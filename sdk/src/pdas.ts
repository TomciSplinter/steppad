import { PublicKey } from "@solana/web3.js";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  WSOL_MINT,
} from "./constants";

const enc = (s: string) => Buffer.from(s);
const find = (seeds: (Buffer | Uint8Array)[], program = PROGRAM_ID) =>
  PublicKey.findProgramAddressSync(seeds, program)[0];

export const configPda = () => find([enc("config")]);
export const launchPda = (mint: PublicKey) => find([enc("launch"), mint.toBuffer()]);
export const escrowPda = (launch: PublicKey) => find([enc("escrow"), launch.toBuffer()]);
export const positionPda = (launch: PublicKey, owner: PublicKey) =>
  find([enc("position"), launch.toBuffer(), owner.toBuffer()]);

export function ata(owner: PublicKey, mint: PublicKey, tokenProgram = TOKEN_2022_PROGRAM_ID) {
  return find([owner.toBuffer(), tokenProgram.toBuffer(), mint.toBuffer()], ASSOCIATED_TOKEN_PROGRAM_ID);
}

/** The launch's token vault: escrow's Token-2022 account for the mint. */
export const vaultAddress = (mint: PublicKey) => ata(escrowPda(launchPda(mint)), mint);

export interface RaydiumPoolKeys {
  authority: PublicKey;
  pool: PublicKey;
  lpMint: PublicKey;
  vaultMint: PublicKey;
  vaultWsol: PublicKey;
  observation: PublicKey;
}

/** Addresses of the Raydium CPMM pool a launch migrates into. */
export function raydiumPoolKeys(poolProgram: PublicKey, ammConfig: PublicKey, mint: PublicKey): RaydiumPoolKeys {
  const [m0, m1] = Buffer.compare(mint.toBuffer(), WSOL_MINT.toBuffer()) < 0 ? [mint, WSOL_MINT] : [WSOL_MINT, mint];
  const pool = find([enc("pool"), ammConfig.toBuffer(), m0.toBuffer(), m1.toBuffer()], poolProgram);
  return {
    authority: find([enc("vault_and_lp_mint_auth_seed")], poolProgram),
    pool,
    lpMint: find([enc("pool_lp_mint"), pool.toBuffer()], poolProgram),
    vaultMint: find([enc("pool_vault"), pool.toBuffer(), mint.toBuffer()], poolProgram),
    vaultWsol: find([enc("pool_vault"), pool.toBuffer(), WSOL_MINT.toBuffer()], poolProgram),
    observation: find([enc("observation"), pool.toBuffer()], poolProgram),
  };
}

export { TOKEN_PROGRAM_ID };
