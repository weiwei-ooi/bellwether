#!/usr/bin/env bash
# The whole agent system on ONE fresh anvil fork of Arbitrum Sepolia, against the LIVE deployments
# (packages/ops/deployments/arbitrumSepolia.json): real KlerosCore, template registry, EvidenceModule, USDC and VRF
# coordinator, vault A's current open epoch. Nothing is sent to a real network.
#   fund-fees (watchdog bond, seller/facilitator gas) -> fund buyers (USDC) -> facilitator + seller (payTo = vault A)
#   -> N buyers through the stock x402 client -> watchdog buys + judges (Claude) -> keeper commits + closes
#   -> watchdog opens the claim -> [warp COMMIT_GRACE] -> keeper: VRF (simulated coordinator), sample, disclose,
#   fileDisputes on KlerosCore + one Case file each, rulings (KlerosCore impersonated), finalize, distribute, release
#   -> read-only audit (verify-epoch.ts) -> the FAST-FORWARD (not Kleros) loop on the same fork.
#
#   bash packages/keeper/scripts/e2e-agents-fork.sh
# Env: E2E_PORT (anvil, default 8560), E2E_FAC_PORT (default E2E_PORT-4000), E2E_SELLER_PORT (default +1),
#      E2E_BUYERS (default 12), E2E_FIRST_INDEX (HD index of buyer 0, default 3900: clear of class C's 3000-3059),
#      E2E_WATCHDOG_BUY (default 5), E2E_DIR (work dir, default a new temp dir), E2E_REFUSE (dispute ids the
#      simulated court refuses first, to exercise replaceRefused), E2E_SKIP_FFWD=1, E2E_CONCURRENCY (swarm, default 6),
#      E2E_ANVIL_ARGS (extra anvil flags, e.g. "--timeout 20000 --retries 15" when the upstream RPC stalls the fork).
#      The seller reads CHEAT_RATE / CHEAT_MODE / CHEAT_FALSE_SHARE from the environment (class D: CHEAT_MODE=mix).
# Needs: anvil on PATH (/tmp/claude-0/foundry-bin), the secrets dir, ANTHROPIC key (watchdog + ffwd juror).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
PORT="${E2E_PORT:-8560}"
FAC_PORT="${E2E_FAC_PORT:-$((PORT - 4000))}"
SELLER_PORT="${E2E_SELLER_PORT:-$((FAC_PORT + 1))}"
BUYERS="${E2E_BUYERS:-12}"
FIRST="${E2E_FIRST_INDEX:-3900}"
WD_BUY="${E2E_WATCHDOG_BUY:-5}"
WORK="${E2E_DIR:-$(mktemp -d -t bellwether-e2e-XXXX)}"
export PATH="${FOUNDRY_BIN:-/tmp/claude-0/foundry-bin}:$PATH"
export NODE_USE_ENV_PROXY=1 NODE_NO_WARNINGS=1
export FORK_RPC_URL="http://127.0.0.1:$PORT"
# Every file this rehearsal writes goes to $WORK (never the real-network state, stores or receipts).
export BELLWETHER_STATE_DIR="$WORK/state" SELLER_DATA_DIR="$WORK/seller"
export BELLWETHER_RECEIPTS_DIR="$WORK/receipts" WATCHDOG_RECEIPTS_DIR="$WORK/wd-receipts"
mkdir -p "$WORK"/{state,seller,receipts,wd-receipts,keeper,logs}
cp "$ROOT"/packages/ops/state/arbitrumSepolia-{smoke,A,B}.json "$WORK/state/"     # night-1 epochs: follow only
[[ -f "$ROOT/packages/seller/data/answer-cache.json" ]] && cp "$ROOT/packages/seller/data/answer-cache.json" "$WORK/seller/"
D=(--network fork --deployments arbitrumSepolia)
say() { printf '\n=== [e2e %s] %s\n' "$(date -u +%H:%M:%S)" "$*"; }
PIDS=()
# Background processes run in their own session (setsid), so cleanup kills npx AND the node children it spawns.
# A hung anvil (stuck on the upstream RPC) ignores SIGTERM, so escalate to SIGKILL.
cleanup() {
  for p in "${PIDS[@]}"; do kill -- "-$p" 2>/dev/null || kill "$p" 2>/dev/null || true; done
  sleep 2
  for p in "${PIDS[@]}"; do kill -9 -- "-$p" 2>/dev/null || true; done
}
trap cleanup EXIT
# spawn <package dir> <log> <cmd...>: run in the background in its own session, remember the session id.
spawn() { local dir="$1" log="$2"; shift 2; setsid bash -c 'cd "$0" && exec "$@"' "$dir" "$@" >"$log" 2>&1 & PIDS+=($!); }

say "work dir $WORK; fresh anvil fork on :$PORT"
# Every port this run binds must be free (3150 is the dashboard server's, 4021/4022 the live seller and facilitator).
for p in "$PORT" "$FAC_PORT" "$SELLER_PORT"; do
  if curl -s --noproxy '*' -o /dev/null "http://127.0.0.1:$p"; then echo "port $p is in use (pick other E2E_* ports)" >&2; exit 1; fi
done
spawn "$WORK" "$WORK/logs/anvil.log" anvil --port "$PORT" --fork-url "${ARB_SEPOLIA_RPC_URL:-https://sepolia-rollup.arbitrum.io/rpc}" \
  --chain-id 421614 --base-fee 20000000 --gas-price 20000000 --no-priority-fee --silent ${E2E_ANVIL_ARGS:-}
for _ in $(seq 1 60); do cast block-number --rpc-url "$FORK_RPC_URL" >/dev/null 2>&1 && break; sleep 1; done
FORK_BLOCK=$(cast block-number --rpc-url "$FORK_RPC_URL")
VAULT=$(node -e "console.log(require('$ROOT/packages/ops/deployments/arbitrumSepolia.json').vaults.A.address)")
EPOCH=$(cast call "$VAULT" 'currentEpoch()(uint256)' --rpc-url "$FORK_RPC_URL")
BEFORE=$(cast call "$VAULT" 'salesCount(uint256)(uint256)' "$EPOCH" --rpc-url "$FORK_RPC_URL")
TOTAL=$((BEFORE + BUYERS + WD_BUY))
echo "fork block $FORK_BLOCK; vault A $VAULT epoch $EPOCH has $BEFORE sale(s); target $TOTAL (more if the watchdog re-buys)"

say "1. fund: watchdog bond + gas (ops fund-fees), buyers USDC (buyers fund)"
(cd "$ROOT/packages/ops" && npx tsx scripts/fund-fees.ts --network fork --classes A)
(cd "$ROOT/packages/buyers" && npx tsx scripts/fund.ts --network fork --index-range "$FIRST-$((FIRST + BUYERS - 1))" --watchdog "$WD_BUY")

say "2. facilitator :$FAC_PORT and seller :$SELLER_PORT (payTo = vault A)"
spawn "$ROOT/packages/facilitator" "$WORK/logs/facilitator.log" npx tsx src/main.ts "${D[@]}" --port "$FAC_PORT"
spawn "$ROOT/packages/seller" "$WORK/logs/seller.log" npx tsx src/main.ts "${D[@]}" --class A --port "$SELLER_PORT" \
  --facilitator "http://127.0.0.1:$FAC_PORT" --seed-cache
for _ in $(seq 1 60); do
  curl -sf --noproxy '*' "http://127.0.0.1:$FAC_PORT/health" >/dev/null 2>&1 &&
    curl -sf --noproxy '*' "http://127.0.0.1:$SELLER_PORT/questions" >/dev/null 2>&1 && break
  sleep 1
done
cat "$WORK/logs/facilitator.log" "$WORK/logs/seller.log"
curl -sf --noproxy '*' "http://127.0.0.1:$FAC_PORT/health" >/dev/null 2>&1 &&
  curl -sf --noproxy '*' "http://127.0.0.1:$SELLER_PORT/questions" >/dev/null 2>&1 ||
  { echo "facilitator :$FAC_PORT or seller :$SELLER_PORT did not come up (logs above)" >&2; exit 1; }

say "3. $BUYERS buyers through the stock x402 client"
# A buyer whose purchase failed was not charged (or, if a settle landed late, holds 0 USDC and cannot pay twice),
# so one idempotent re-run is safe: buyers with a stored receipt are skipped.
swarm() { (cd "$ROOT/packages/buyers" && npx tsx scripts/swarm.ts "${D[@]}" --index-range "$FIRST-$((FIRST + BUYERS - 1))" \
  --seller "http://127.0.0.1:$SELLER_PORT" --concurrency "${E2E_CONCURRENCY:-6}"); }
swarm || { sleep 5; swarm; }

say "4. watchdog: buys $WD_BUY, judges against its own pinned sources, waits for the close to claim"
# At CHEAT_RATE 0.4 all of its answers are honest with probability 0.6^n (8% for 5). Then it requests no claim and
# exits; like the runbook, fund 5 more answers and re-run it with --buy +5 (it keeps its receipts and re-judges all).
WD_N="$WD_BUY"
for round in 1 2 3; do
  WDLOG="$WORK/logs/watchdog-$round.log"
  spawn "$ROOT/packages/watchdog" "$WDLOG" npx tsx scripts/run.ts "${D[@]}" --vault A \
    --seller "http://127.0.0.1:$SELLER_PORT" --buy "$WD_N" --poll 5 --no-pin
  WD="${PIDS[-1]}"
  until grep -q "claim: epoch still Open" "$WDLOG" || ! kill -0 "$WD" 2>/dev/null; do sleep 2; done
  grep -q "claim: epoch still Open" "$WDLOG" && break
  grep -E "judgment|Error|error" "$WDLOG" | cut -c1-200
  [[ $round == 3 ]] && { echo "watchdog requested no claim after $WD_N answers" >&2; exit 1; }
  echo "watchdog judged every answer supported: funding and buying 5 more"
  (cd "$ROOT/packages/buyers" && npx tsx scripts/fund.ts --network fork --watchdog 5 --only-watchdog)
  WD_N=$((WD_N + 5))
done
TOTAL=$((BEFORE + BUYERS + WD_N))
until [[ $(cast call "$VAULT" 'salesCount(uint256)(uint256)' "$EPOCH" --rpc-url "$FORK_RPC_URL") -ge $TOTAL ]]; do sleep 2; done

# --close-early: after harden (class D runbook 3b') the forked epoch is younger than epochDuration, so without it the
# keeper would only wait and the watchdog would sit on "epoch still Open" for hours. --min-sales still holds the close
# until all of this rehearsal's sales are in.
KEEPER=(npx tsx src/main.ts "${D[@]}" --once --no-pin --store-dir "$WORK/seller" --data-dir "$WORK/keeper"
  --min-sales "A:$TOTAL" --close-early --simulate-vrf --simulate-rulings)
[[ -n "${E2E_REFUSE:-}" ]] && KEEPER+=(--refuse "$E2E_REFUSE")
say "5. keeper tick: commit the root from the seller store, close"
(cd "$ROOT/packages/keeper" && "${KEEPER[@]}")

say "6. watchdog opens the claim"
wait "$WD" || { cat "$WDLOG"; exit 1; }
grep -E "judgment|claim:|note pinned" "$WDLOG" | cut -c1-220

say "7. warp past COMMIT_GRACE (10 min), keeper ticks until the epoch is Settled and released"
cast rpc evm_increaseTime 601 --rpc-url "$FORK_RPC_URL" >/dev/null && cast rpc evm_mine --rpc-url "$FORK_RPC_URL" >/dev/null
for i in 1 2 3; do
  (cd "$ROOT/packages/keeper" && "${KEEPER[@]}") | tee "$WORK/logs/keeper-$i.log"
  grep -q "A epoch $EPOCH \[keeper\] Settled: done: Settled, released" "$WORK/logs/keeper-$i.log" && break
done

say "8. independent read-only audit"
(cd "$ROOT/packages/keeper" && npx tsx scripts/verify-epoch.ts "${D[@]}" --class A --epoch "$EPOCH" --store-dir "$WORK/seller" \
  --receipts-dir "$WORK/receipts,$WORK/wd-receipts" --from-block "$FORK_BLOCK")

if [[ "${E2E_SKIP_FFWD:-0}" != "1" ]]; then
  say "9. FAST-FORWARD (not Kleros) loop on the same fork"
  mkdir -p "$WORK/ffwd-prev"
  for f in deployments/fork.json state/fork.json; do
    [[ -f "$ROOT/packages/ffwd/$f" ]] && mv "$ROOT/packages/ffwd/$f" "$WORK/ffwd-prev/${f//\//_}"
  done
  (cd "$ROOT/packages/ffwd" && FFWD_PORT="$PORT" FFWD_KEEP_ANVIL=1 bash scripts/run.sh fork) >"$WORK/logs/ffwd.log" 2>&1
  tail -25 "$WORK/logs/ffwd.log"
fi
say "done; logs and stores in $WORK"
