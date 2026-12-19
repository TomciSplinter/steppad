// Clicks through /admin with the admin wallet against a local node: pause,
// resume, bonding target. Needs the node and a built site (see ui-check.ts).
//   WALLET_KEYPAIR=.localnet/admin.json npx tsx scripts/admin-check.ts
import { PROGRAM_ID, StepPadClient, launchPda, positionPda, quoteBuy } from "@step-pad/sdk";
import { Connection, Keypair, PublicKey, Transaction, VersionedTransaction } from "@solana/web3.js";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import puppeteer, { type Page } from "puppeteer-core";
import { RPC_URL, fund, sleep } from "./lib";

const SITE = process.env.SITE_URL ?? "http://127.0.0.1:4173";
const API = process.env.API_URL ?? "http://127.0.0.1:8787";
const CHROME = process.env.CHROME_PATH ?? "/usr/bin/google-chrome";
const SHOTS = process.env.SHOTS_DIR ?? ".localnet/ui-check";
mkdirSync(SHOTS, { recursive: true });
const ok = (msg: string) => console.log(`   ok  ${msg}`);

const connection = new Connection(RPC_URL, "confirmed");
const client = new StepPadClient(connection);
// WALLET_KEYPAIR: use an existing funded wallet (devnet); otherwise a fresh one is airdropped (local node).
const wallet = process.env.WALLET_KEYPAIR
  ? Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(process.env.WALLET_KEYPAIR, "utf8"))))
  : Keypair.generate();
if (!process.env.WALLET_KEYPAIR) await fund(connection, wallet.publicKey, 20);
const BUY = process.env.BUY_SOL ?? "0.25", FIRST_BUY = process.env.FIRST_BUY_SOL ?? "0.1";
const buyLamports = BigInt(Math.round(Number(BUY) * 1e9));

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ["--no-sandbox", "--disable-gpu"] });
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 1000 });
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => m.type() === "error" && !/favicon|Failed to load resource/.test(m.text()) && errors.push(m.text()));

// tsx wraps functions with a helper called __name; functions sent to the page need it to exist there.
await page.evaluateOnNewDocument("globalThis.__name = (fn) => fn;");

// The wallet signs in this process; the page only ever sees signed bytes.
await page.exposeFunction("__testWalletSign", (bytes: number[]) => {
  const raw = Buffer.from(bytes);
  try {
    const tx = Transaction.from(raw);
    tx.partialSign(wallet);
    return [...tx.serialize({ requireAllSignatures: false })];
  } catch {
    const tx = VersionedTransaction.deserialize(raw);
    tx.sign([wallet]);
    return [...tx.serialize()];
  }
});
await page.evaluateOnNewDocument(
  (address: string, key: number[]) => {
    const chains = ["solana:mainnet", "solana:devnet", "solana:testnet", "solana:localnet"];
    const account = { address, publicKey: Uint8Array.from(key), chains, features: ["solana:signTransaction"] };
    const listeners = new Set<(p: unknown) => void>();
    let accounts: unknown[] = [];
    const announce = () => listeners.forEach((l) => l({ accounts }));
    const testWallet = {
      version: "1.0.0",
      name: "Test Wallet",
      icon: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCI+PGNpcmNsZSBjeD0iMTIiIGN5PSIxMiIgcj0iMTAiIGZpbGw9IiNkMTBmNjQiLz48L3N2Zz4=",
      chains,
      get accounts() {
        return accounts;
      },
      features: {
        "standard:connect": { version: "1.0.0", connect: async () => ((accounts = [account]), announce(), { accounts }) },
        "standard:disconnect": { version: "1.0.0", disconnect: async () => ((accounts = []), announce()) },
        "standard:events": { version: "1.0.0", on: (_: string, l: (p: unknown) => void) => (listeners.add(l), () => listeners.delete(l)) },
        "solana:signTransaction": {
          version: "1.0.0",
          supportedTransactionVersions: ["legacy", 0],
          signTransaction: async (...inputs: { transaction: Uint8Array }[]) =>
            Promise.all(
              inputs.map(async (i) => ({
                signedTransaction: Uint8Array.from(await (window as any).__testWalletSign(Array.from(i.transaction))),
              })),
            ),
        },
      },
    };
    const callback = (api: { register: (w: unknown) => void }) => api.register(testWallet);
    window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: callback }));
    window.addEventListener("wallet-standard:app-ready", (e) => callback((e as CustomEvent).detail));
  },
  wallet.publicKey.toBase58(),
  [...wallet.publicKey.toBytes()],
);

const shot = (name: string) => page.screenshot({ path: `${SHOTS}/${name}.png` });
const clickText = async (selector: string, text: string) => {
  const done = await page.evaluate(
    (sel, t) => {
      const el = [...document.querySelectorAll<HTMLElement>(sel)].find((e) => e.innerText.trim().includes(t) && !(e as HTMLButtonElement).disabled);
      el?.click();
      return Boolean(el);
    },
    selector,
    text,
  );
  if (!done) throw new Error(`no enabled "${text}" in ${selector}`);
};
const waitText = (text: string, timeout = 30_000) =>
  page.waitForFunction((t) => document.body.innerText.includes(t), { timeout }, text);
const until = async <T>(what: string, fn: () => Promise<T | null | false>, timeoutMs = 30_000): Promise<T> => {
  const start = Date.now();
  for (;;) {
    const v = await fn().catch(() => null);
    if (v) return v;
    if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await sleep(400);
  }
};
const setInput = async (selector: string, value: string) => {
  await page.click(selector, { count: 3 });
  await page.keyboard.press("Backspace");
  await page.type(selector, value);
};

try {
  await page.goto(`${SITE}/admin`, { waitUntil: "networkidle2" });
  await page.click(".topbar .wallet-adapter-button-trigger");
  await page.waitForSelector(".wallet-adapter-modal-wrapper");
  await sleep(400);
  await clickText(".wallet-adapter-modal-list .wallet-adapter-button", "Test Wallet");
  await waitText("Pause launches and buys");
  ok("admin wallet connected; controls shown");

  await clickText(".btn", "Pause launches and buys");
  await until("paused on chain", async () => (await client.config())!.paused);
  await waitText("Resume launches and buys");
  await shot("admin-paused");
  ok("paused from the page");

  await clickText(".btn", "Resume launches and buys");
  await until("resumed on chain", async () => !(await client.config())!.paused);
  ok("resumed from the page");

  await setInput("#start", "0.3");
  await setInput("#floor", "0.01");
  await clickText(".btn", "Set prices for new coins");
  const t = await until("new prices on chain", async () => {
    const terms = (await client.config())!.terms;
    return terms.startPrice === 300_000n && terms.floorPrice === 10_000n ? terms : null;
  });
  ok(`prices set to ${Number(t.startPrice) / 1e6} → ${Number(t.floorPrice) / 1e6} SOL per 1M tokens`);
  await shot("admin-done");

  // Closing the program (only where the test wallet is the upgrade authority: CLOSE_TEST=1).
  if (process.env.CLOSE_TEST) {
    await waitText("Close Undo Pad for good");
    const disabled = await page.$eval(".btn.danger", (b) => (b as HTMLButtonElement).disabled);
    assert.ok(disabled, "close button is disabled while not paused");
    ok("close panel shown to the upgrade authority; button locked while open");
    await clickText(".btn", "Pause launches and buys");
    await until("paused on chain", async () => (await client.config())!.paused);
    await waitText("Coins holding SOL");
    await setInput("#confirmClose", "CLOSE UNDO PAD");
    await sleep(800);
    const before = await connection.getBalance(wallet.publicKey);
    await clickText(".btn", "Close the program");
    const programData = PublicKey.findProgramAddressSync([PROGRAM_ID.toBuffer()], new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111"))[0];
    await until("program closed", async () => !(await connection.getAccountInfo(programData)) || null);
    await waitText("Undo Pad is closed");
    const back = (await connection.getBalance(wallet.publicKey)) - before;
    await shot("admin-closed");
    ok(`program closed from the page; ${back / 1e9} SOL rent returned to the authority wallet`);
  }
  assert.deepEqual(errors, [], "no errors in the browser console");
  console.log("\nADMIN CHECK PASSED");
} finally {
  await browser.close();
}
