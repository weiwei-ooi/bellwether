#!/usr/bin/env bash
# Escrow rail acceptance gate (spec §9.5): a fresh anvil fork of Arbitrum Sepolia on :8743 (no real transactions),
# then scripts/demo.ts --fork end to end over HTTP x402. Exits non-zero if any check fails.
#   ANVIL=/path/to/anvil ARB_SEPOLIA_RPC_URL=... bash scripts/e2e-fork.sh
set -euo pipefail
cd "$(dirname "$0")/.."
PORT="${ESCROW_ANVIL_PORT:-8743}"
UPSTREAM="${ARB_SEPOLIA_RPC_URL:-https://sepolia-rollup.arbitrum.io/rpc}"
ANVIL="${ANVIL:-anvil}"
LOG="$(mktemp -t escrow-anvil.XXXXXX.log)"
if curl -s -o /dev/null -X POST -H 'content-type: application/json' --data '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' "http://127.0.0.1:${PORT}"; then
  echo "port ${PORT} is already in use; set ESCROW_ANVIL_PORT" >&2
  exit 1
fi
"$ANVIL" --port "$PORT" --fork-url "$UPSTREAM" --silent --timeout 30000 --retries 10 >"$LOG" 2>&1 &
APID=$!
trap 'kill $APID 2>/dev/null || true' EXIT
for _ in $(seq 1 120); do
  if curl -s -X POST -H 'content-type: application/json' --data '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' "http://127.0.0.1:${PORT}" | grep -q 0x66eee; then break; fi
  sleep 0.5
done
ESCROW_FORK_RPC_URL="http://127.0.0.1:${PORT}" npx tsx scripts/demo.ts --fork "$@"
