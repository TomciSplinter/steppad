# Step Pad

A Solana memecoin launchpad where the price falls until a coin sells out.

Every launch is a stepped Dutch auction. The price opens high and drops by an
equal step on a timer (default: every 10 minutes for 24 hours) down to a
floor. Anyone can buy at the current price. When the last token on sale is
bought, the price at that moment is the **clearing price** and every buyer
pays it: whatever they paid above it comes back with their tokens. Buying
first never costs more than buying last, so sniping the open gains nothing.

If the sale ends without selling out, the launch is undone and every buyer is
refunded (minus a small fee). Nobody can sell or exit while a sale runs.

After a sell-out, anyone can trigger `migrate`: the escrow takes the raise at
the clearing price, takes the platform fee, opens a Raydium CPMM pool **at the
clearing price**, burns the LP tokens, and burns the reserved tokens the pool
did not need. Buyers then claim tokens plus their overpayment (the keeper does
this automatically).

Beta. The contract has not had a professional audit.

## Layout

| Path | What |
| --- | --- |
| `programs/step_pad` | Anchor 0.31 program. `auction.rs` is the price math. |
| `tests` | LiteSVM tests, including a real Raydium CPMM pool creation and a random full-sale solvency test. |
| `sdk` | TypeScript client, price math mirrored from the program, event parser. |
| `server` | Fastify API + indexer (SQLite) + keeper (refunds, pool creation, delivery). |
| `web` | Vite + React site. Orange single-colour brand; live price with step countdown. |
| `scripts` | Local chain setup, seed data, browser checks, config scripts. |

## Default terms (`scripts/setup-localnet.ts`)

- Supply 1B, 500M on sale, 500M reserved for the pool (unused part burned)
- Opening price 200,000 lamports per 1,000 tokens (0.2 SOL per 1M): a sell-out at the open raises 100 SOL
- Floor 4,000 lamports per 1,000 tokens (0.004 SOL per 1M): a sell-out at the floor raises 2 SOL
- One step every 600 s for 24 h
- Fees: 0.02 SOL to launch, 1% on refunds of a failed sale, 2% of the raise on sell-out

## Build and test

```sh
# program (tests use this build)
PATH=<solana 2.x tools>/bin:$PATH cargo build-sbf
cargo test -p step_pad --lib            # price math
cargo test -p step-pad-tests            # full instruction tests with Raydium

# interface file for the SDK
RUSTUP_TOOLCHAIN=stable anchor idl build -p step_pad \
  -o target/idl/step_pad.json -t target/types/step_pad.ts
cp target/idl/step_pad.json target/types/step_pad.ts sdk/src/idl/

# whole stack on a local chain
npm install
npm run localnet                                  # terminal 1
STEP_SECS=60 DURATION_SECS=3600 npm run localnet:setup
DATA_DIR=$PWD/.localnet/data KEEPER_KEYPAIR=$PWD/.localnet/keeper.json npm run server
npm run web:build && npm run preview -w web -- --port 4173
npm run seed && npm run ui-check                  # browser test: buy, sell-out, refund of the difference, launch
```

Mainnet only accepts SBPF v3 programs: build the deploy binary with the
Solana 4.x tools and `cargo-build-sbf --arch v3`.

## Deploy

- Program: deploy `target/deploy/step_pad.so` with the program keypair, then
  run `scripts/init-config.ts` (env `ADMIN_KEYPAIR`, `FEE_RECIPIENT`,
  `POOL_PROGRAM=mainnet`).
- Server: Dockerfile at the root (Railway). Env: `RPC_URL`, `DATA_DIR`,
  `KEEPER_KEYPAIR`, `PUBLIC_URL`, `CORS_ORIGIN`, `PORT`.
- Site: `web` on Vercel. Env: `VITE_API_URL`, `VITE_RPC_URL`, `VITE_CLUSTER`,
  optional `VITE_PRIVY_APP_ID` for email sign-in.
