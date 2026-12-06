#!/usr/bin/env bash
# Full fork rehearsal of the Uniswap layer (spec §7.3). Sends nothing to a real network.
#   1. anvil forks of Arbitrum Sepolia (UNI_ARB_PORT, default 8602) and Sepolia (UNI_ENS_PORT, default 8603)
#   2. ens-watchdog.ts: watchdog.bellwether.eth with an ENSIP-31 preference of native ETH (Sepolia fork)
#   3. deploy.ts: the converter, and 0.001 ETH to the REFUNDER relayer key (Arbitrum fork)
#   4. pool.ts: initialize the USDC/WETH9 fee-100 pool at Chainlink, seed 0.001 WETH single-sided
#   5. sign-order.ts: class C buyers HD 3000-3004 (config: ETH) and the watchdog (ENS: ETH); HD 3005 with an
#      unreachable --min-out-override (the fallback demo)
#   6. convert-refunds.ts: the relayer submits convertBatch
#   7. sign-order.ts again: everything converted reads skip:already
# State goes to packages/uniswap/state/ (fork.json, ens-watchdog-fork.json, orders/fork-A-1.jsonl,
# refunder-status-fork.json); the previous fork state is removed first. Needs the project's key files, and anvil
# on PATH (or FOUNDRY_BIN set to its directory).
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="${FOUNDRY_BIN:+$FOUNDRY_BIN:}$PATH"
export NODE_USE_ENV_PROXY=1
unset BELLWETHER_LIVE
ARB_PORT="${UNI_ARB_PORT:-8602}"
ENS_PORT="${UNI_ENS_PORT:-8603}"
LOGDIR="${UNI_LOG_DIR:-$(mktemp -d)}"
export FORK_RPC_URL="http://127.0.0.1:${ARB_PORT}"
export ENS_FORK_RPC_URL="http://127.0.0.1:${ENS_PORT}"
export ENS_RPC_URL="$ENS_FORK_RPC_URL"

anvil --fork-url "${ARB_SEPOLIA_RPC_URL:-https://sepolia-rollup.arbitrum.io/rpc}" --port "$ARB_PORT" --silent >"$LOGDIR/anvil-arb.log" 2>&1 &
ARB_PID=$!
anvil --fork-url "${SEPOLIA_RPC_URL:-https://ethereum-sepolia-rpc.publicnode.com}" --port "$ENS_PORT" --silent >"$LOGDIR/anvil-ens.log" 2>&1 &
ENS_PID=$!
trap 'kill $ARB_PID $ENS_PID 2>/dev/null || true' EXIT
for p in "$ARB_PORT" "$ENS_PORT"; do
  for _ in $(seq 1 60); do cast block-number -r "http://127.0.0.1:$p" >/dev/null 2>&1 && break; sleep 1; done
done
echo "forks: arbitrum sepolia block $(cast block-number -r "$FORK_RPC_URL"), sepolia block $(cast block-number -r "$ENS_FORK_RPC_URL")"

rm -f state/fork.json state/ens-watchdog-fork.json state/refunder-status-fork.json state/orders/fork-*.jsonl

echo; echo "== ens-watchdog (Sepolia fork)"
npx tsx scripts/ens-watchdog.ts --network fork
echo; echo "== deploy"
npx tsx scripts/deploy.ts --network fork --fund-relayer 0.001
echo; echo "== pool"
npx tsx scripts/pool.ts --network fork
echo; echo "== balances before"
npx tsx scripts/balances.ts --network fork --index-range 3000-3005 --named WATCHDOG_PK
echo; echo "== sign: HD 3000-3004 (config) + watchdog (ENS)"
npx tsx scripts/sign-order.ts --network fork --vault A --epoch 1 --index-range 3000-3004 --named WATCHDOG_PK
echo; echo "== sign: HD 3005 with an unreachable minOut (fallback demo)"
npx tsx scripts/sign-order.ts --network fork --vault A --epoch 1 --index-range 3005-3005 --asset eth --min-out-override 1000000000000000000 --no-ens
echo; echo "== relay"
npx tsx scripts/convert-refunds.ts --network fork --vault A --epoch 1
echo; echo "== balances after"
npx tsx scripts/balances.ts --network fork --index-range 3000-3005 --named WATCHDOG_PK
echo; echo "== sign again: everything converted is skip:already"
npx tsx scripts/sign-order.ts --network fork --vault A --epoch 1 --index-range 3000-3004 --named WATCHDOG_PK
echo; echo "rehearsal done (logs in $LOGDIR)"
