// Clicks through the site in a real browser with a test wallet, against a
// local node. Needs the node, the server and a built site being served:
//
//   npm run localnet          (terminal 1)
//   npm run localnet:setup && DATA_DIR=.localnet/data KEEPER_KEYPAIR=.localnet/keeper.json npm run server
//   npm run web:build && npm run preview -w web -- --port 4173
//   npm run ui-check
//
// It registers a throwaway wallet with the page (the same way Phantom or
// Solflare announce themselves), then connects, buys, exits early and
// launches a coin through the real buttons, checking the chain after each.
import { COMPUTE_UNITS, StepPadClient, launchPda, overpaid, positionPda, priceAt, quoteBuy, sendIxs } from "@step-pad/sdk";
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
  console.log("\n== connect");
  await page.goto(SITE, { waitUntil: "networkidle2" });
  await page.click(".topbar .wallet-adapter-button-trigger");
  await page.waitForSelector(".wallet-adapter-modal-wrapper");
  await sleep(400);
  await shot("1-wallet-picker");
  await clickText(".wallet-adapter-modal-list .wallet-adapter-button", "Test Wallet");
  await waitText(wallet.publicKey.toBase58().slice(0, 4));
  ok("picked the wallet from the site's wallet list and connected");

  console.log("\n== buy");
  const list = (await (await fetch(`${API}/launches?phase=bonding&sort=new`)).json()) as { launches: { mint: string; symbol: string }[] };
  const target = list.launches[list.launches.length - 1];
  const mint = new PublicKey(target.mint);
  await page.goto(`${SITE}/coin/${target.mint}`, { waitUntil: "networkidle2" });
  await waitText(`Buy ${target.symbol}`);
  const before = (await client.launch(mint))!;
  const chainNow = async () => (await connection.getBlockTime(await connection.getSlot("confirmed")))!;
  const t0 = await chainNow();
  await setInput(".amount input", BUY);
  await sleep(300);
  await clickText(".side .btn", "Buy");
  await waitText(`Buy ${target.symbol}: done`);
  const position = await until("position on chain", () => client.position(mint, wallet.publicKey));
  assert.equal(position.solPaid, buyLamports);
  const t1 = await chainNow();
  const remaining = before.terms.saleSupply - before.tokensSold;
  // The buy landed at the scheduled price for some moment between t0 and t1.
  const lo = quoteBuy(priceAt(before.terms, t0 - 2 - before.createdAt), remaining, buyLamports).tokensOut;
  const hi = quoteBuy(priceAt(before.terms, t1 + 2 - before.createdAt), remaining, buyLamports).tokensOut;
  assert.ok(position.tokens >= lo && position.tokens <= hi, `tokens ${position.tokens} within the schedule's ${lo}..${hi}`);
  const paidPrice = (buyLamports * 1_000_000_000n) / position.tokens;
  await waitText("Your buy");
  await shot("2-after-buy");
  ok(`bought ${BUY} SOL of ${target.symbol} with the Buy button at the scheduled price`);

  console.log("\n== sell-out, clearing price and refund of the difference");
  // Wait for the price to step down, then another buyer takes the rest.
  const step = before.terms.stepSecs;
  const wait = step - ((await chainNow()) - before.createdAt) % step + 2;
  console.log(`   ..  waiting ${wait}s for the next price step`);
  await sleep(wait * 1000);
  const whale = Keypair.generate();
  await fund(connection, whale.publicKey, 150);
  const balBefore = await connection.getBalance(wallet.publicKey);
  await sendIxs(connection, whale, [await client.buy({ buyer: whale.publicKey, mint, solIn: 140_000_000_000n, minTokensOut: 1n })], { units: COMPUTE_UNITS.buy });
  const cleared = await until("sell-out", async () => {
    const l = await client.launch(mint);
    return l && l.clearingPrice > 0n ? l : null;
  });
  assert.ok(cleared.clearingPrice < paidPrice, "the clearing price is below what we paid");
  const owed = overpaid(buyLamports, position.tokens, cleared.clearingPrice);
  // The keeper creates the pool and delivers tokens plus the difference.
  await until("tokens and refund delivered", async () => !(await client.position(mint, wallet.publicKey)), 90_000);
  const gotBack = (await connection.getBalance(wallet.publicKey)) - balBefore;
  assert.ok(gotBack >= Number(owed) && gotBack < Number(owed) + 3_000_000, `got ${gotBack} back, expected ${owed} plus position rent`);
  await page.goto(`${SITE}/coin/${target.mint}`, { waitUntil: "networkidle2" });
  await waitText("Trading is open", 40_000);
  await shot("2b-sold-out");
  ok(`sold out at ${Number(cleared.clearingPrice) / 1e6} SOL/1M (we paid ${Number(paidPrice) / 1e6}); ${Number(owed) / 1e9} SOL came back with the tokens`);

  console.log("\n== launch a coin");
  await page.goto(`${SITE}/create`, { waitUntil: "networkidle2" });
  await waitText("The terms");
  await page.waitForFunction(() => document.body.innerText.includes("Launch fee"));
  await page.type("#name", "Click Test");
  await page.type("#symbol", "click");
  await page.type("#description", "Launched by the UI check.");
  await page.type("#firstBuy", FIRST_BUY);
  if (process.env.IMAGE) {
    const input = await page.$("#image");
    await (input as any).uploadFile(process.env.IMAGE);
    await sleep(800);
  }
  await sleep(300);
  await shot("3-launch-form");
  await clickText("form .btn", "Launch coin");
  await page.waitForFunction(() => location.pathname.startsWith("/coin/"), { timeout: 40_000 });
  const newMint = new PublicKey(new URL(page.url()).pathname.split("/").pop()!);
  const launched = await until("launch on chain", () => client.launch(newMint));
  assert.equal(launched.creator.toBase58(), wallet.publicKey.toBase58());
  const first = await until("first buy on chain", () => client.position(newMint, wallet.publicKey));
  assert.equal(first.solPaid, BigInt(Math.round(Number(FIRST_BUY) * 1e9)));
  assert.ok(await connection.getAccountInfo(positionPda(launchPda(newMint), wallet.publicKey)));
  await waitText("Click Test", 20_000);
  await waitText("Your buy");
  await shot("4-new-coin");
  ok("launched a coin with a first buy from the form; landed on its page");
  if (process.env.IMAGE) {
    const view = await until("image in the API", async () => {
      const r = (await (await fetch(`${API}/launches/${newMint.toBase58()}`)).json()) as { launch: { image: string } };
      return r.launch.image || null;
    }, 60_000);
    const img = await fetch(view);
    assert.equal(img.status, 200);
    assert.ok((await page.evaluate(() => [...document.images].some((i) => i.complete && i.naturalWidth > 0 && /files/.test(i.src)))), "image shows on the coin page");
    ok(`uploaded image is stored by the server (${view}) and shown on the coin page`);
  }

  console.log("\n== my buys");
  await page.goto(`${SITE}/me`, { waitUntil: "networkidle2" });
  await waitText("Click Test", 20_000);
  await shot("5-my-buys");
  ok("My buys lists the new position");

  for (const [i, m] of (process.env.EXTRA_COINS ?? "").split(",").filter(Boolean).entries()) {
    await page.goto(`${SITE}/coin/${m}`, { waitUntil: "networkidle2" });
    await sleep(2500);
    await shot(`6-coin-${i}`);
    const text = await page.evaluate(() => document.querySelector(".side")?.textContent?.replace(/\s+/g, " ").slice(0, 220) ?? "");
    ok(`coin page ${m.slice(0, 6)}: ${text}`);
  }

  assert.deepEqual(errors, [], "no errors in the browser console");
  ok("no errors in the browser console");
  console.log("\nUI CHECK PASSED");
} catch (e) {
  await shot("failure").catch(() => {});
  console.error(errors.join("\n"));
  throw e;
} finally {
  await browser.close();
}
