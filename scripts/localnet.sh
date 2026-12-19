#!/usr/bin/env bash
# Local Solana node with Refund Pad and a test build of Raydium's pool
# program loaded. Needs the Solana CLI (solana-test-validator) on PATH.
#
#   npm run localnet            start the node (leave it running)
#   npm run localnet:setup      in another terminal: create the configs
set -euo pipefail
cd "$(dirname "$0")/.."
F=tests/fixtures
LEDGER="${LEDGER:-.localnet/ledger}"
mkdir -p .localnet
# Keep history: by default the test validator forgets transactions within minutes.
exec solana-test-validator --reset --quiet --ledger "$LEDGER" --limit-ledger-size 50000000 \
  --bpf-program 9Luz8bdRhSFbzc2e7uA74FEzM5PXVTKVJb36ovQTUNKE target/deploy/step_pad.so \
  --bpf-program CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C $F/raydium_cp_swap_localnet.so \
  --account So11111111111111111111111111111111111111112 $F/wsol-mint.json \
  --account DNXgeM9EiiaAbaWvwjHj9fQQLAX5ZsfHyvmYUNRAdNC8 $F/raydium-fee-receiver.json \
  "$@"
