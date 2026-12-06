#!/usr/bin/env bash
# FAST-FORWARD demo (NOT Kleros), the whole loop in one command.
#   bash scripts/run.sh fork   # fresh anvil fork of Arbitrum Sepolia on :8553 (FFWD_PORT), stub pins, ~15 s
#   bash scripts/run.sh live   # Arbitrum Sepolia for real; needs BELLWETHER_LIVE=1; ~12-14 min (10-min COMMIT_GRACE + VRF)
# Extra arguments go to scripts/demo.ts (e.g. --juror external, --evidence kleros, --until file).
set -euo pipefail
cd "$(dirname "$0")/.."
mode="${1:-fork}"; shift || true
export NODE_USE_ENV_PROXY=1
case "$mode" in
  fork)
    port="${FFWD_PORT:-8553}"
    # anvil must be on PATH, or set FOUNDRY_BIN to the directory holding it.
    export PATH="${FOUNDRY_BIN:+$FOUNDRY_BIN:}$PATH"
    if [[ "${FFWD_KEEP_ANVIL:-0}" != "1" ]]; then
      pkill -f "anvil --port $port " 2>/dev/null || true
      sleep 1
      anvil --port "$port" --fork-url "${ARB_SEPOLIA_RPC_URL:-https://sepolia-rollup.arbitrum.io/rpc}" \
        --base-fee 20000000 --gas-price 20000000 --no-priority-fee --silent >"state/anvil-$port.log" 2>&1 &
      for _ in $(seq 1 60); do
        curl -s --noproxy '*' -X POST -H 'content-type: application/json' \
          --data '{"jsonrpc":"2.0","id":1,"method":"eth_blockNumber","params":[]}' "http://127.0.0.1:$port" >/dev/null && break
        sleep 1
      done
      rm -f deployments/fork.json state/fork.json
    fi
    exec npx tsx scripts/demo.ts --network fork --rpc "http://127.0.0.1:$port" --no-pin "$@"
    ;;
  live)
    if [[ "${BELLWETHER_LIVE:-}" != "1" ]]; then echo "live run needs BELLWETHER_LIVE=1" >&2; exit 1; fi
    exec npx tsx scripts/demo.ts --network arbitrumSepolia "$@"
    ;;
  *) echo "usage: scripts/run.sh fork|live [demo.ts args]" >&2; exit 1 ;;
esac
