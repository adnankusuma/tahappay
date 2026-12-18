#!/usr/bin/env bash
# End-to-end demo on Stellar testnet.
#
# Walks one job through every path the contract has: fund, submit,
# approve, submit, dispute, resolve. Prints the contract id and every
# transaction hash so each step can be checked on an explorer.
#
# Needs: stellar CLI, and two funded testnet identities named payer
# and freelancer (see README).
set -euo pipefail
cd "$(dirname "$0")/.."

# Testnet only, hardcoded. This script spends from local identities,
# so it must never be pointed at mainnet by an environment variable.
# Environment must not redirect this script: a planted STELLAR_RPC_URL
# or passphrase in the environment or a .env file would otherwise win
# over the testnet network config. Clear them and pass the RPC and
# passphrase explicitly on every network call below.
for var in $(env | sed -n 's/^\(STELLAR_[A-Za-z0-9_]*\)=.*/\1/p'); do
  unset "$var"
done
if [ -d .stellar ]; then
  echo "a .stellar directory in the repo root could redirect identities; refusing" >&2
  exit 1
fi
NETWORK="testnet"
RPC_URL="https://soroban-testnet.stellar.org"
PASSPHRASE="Test SDF Network ; September 2015"
# Identity names are hardcoded like the network. An environment
# override could point the demo at a different local identity, or at
# a raw secret key that would land in the process list.
PAYER_IDENTITY="payer"
FREELANCER_IDENTITY="freelancer"

PAYER=$(stellar keys address "$PAYER_IDENTITY")
FREELANCER=$(stellar keys address "$FREELANCER_IDENTITY")
# The native XLM token contract on this network.
TOKEN=$(stellar contract id asset --asset native --network "$NETWORK" --rpc-url "$RPC_URL" --network-passphrase "$PASSPHRASE")

if [ "$PAYER" = "$FREELANCER" ]; then
  echo "payer and freelancer identities must be different accounts" >&2
  exit 1
fi

echo "Payer:      $PAYER"
echo "Freelancer: $FREELANCER"
echo "Token:      $TOKEN"

echo "Building..."
stellar contract build --locked

WASM=target/wasm32v1-none/release/tahappay.wasm
# Two milestones: 3 XLM and 7 XLM, in stroops. Review window one hour,
# deadline one day from now.
DEADLINE=$(( $(date +%s) + 86400 ))

echo "Deploying..."
CONTRACT=$(stellar contract deploy \
  --wasm "$WASM" \
  --source "$PAYER_IDENTITY" \
  --network "$NETWORK" \
  --rpc-url "$RPC_URL" \
  --network-passphrase "$PASSPHRASE" \
  --resource-fee 500000000 \
  -- \
  --payer "$PAYER" \
  --freelancer "$FREELANCER" \
  --token "$TOKEN" \
  --amounts '["30000000","70000000"]' \
  --review_window 3600 \
  --deadline "$DEADLINE" \
  --fund_by "$DEADLINE")
case "$CONTRACT" in
  *[!A-Z2-7]*)
    echo "deploy did not return a contract id" >&2
    exit 1
    ;;
esac
if [ "${#CONTRACT}" -ne 56 ]; then
  echo "deploy did not return a contract id" >&2
  exit 1
fi
case "$CONTRACT" in
  C*) ;;
  *) echo "deploy did not return a contract id" >&2; exit 1 ;;
esac
echo "Contract:   $CONTRACT"

invoke() {
  local source="$1"; shift
  stellar contract invoke \
    --id "$CONTRACT" \
    --source "$source" \
    --network "$NETWORK" \
    --rpc-url "$RPC_URL" \
    --network-passphrase "$PASSPHRASE" \
    --resource-fee 50000000 \
    -- "$@"
}

echo "Checking the deployed job terms before funding..."
TERMS=$(invoke "$PAYER_IDENTITY" get_job)
PAYER="$PAYER" FREELANCER="$FREELANCER" TOKEN="$TOKEN" python3 -c '
import json, os, sys
job = json.load(sys.stdin)
assert job["payer"] == os.environ["PAYER"], job
assert job["freelancer"] == os.environ["FREELANCER"], job
assert job["token"] == os.environ["TOKEN"], job
assert job["funded"] is False, job
assert [int(m["amount"]) for m in job["milestones"]] == [30000000, 70000000], job
' <<< "$TERMS"

echo "Funding 10 XLM..."
invoke "$PAYER_IDENTITY" fund

# In a real job this is the SHA-256 of the delivered file or commit.
sha256() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum | cut -d' ' -f1
  else
    shasum -a 256 | cut -d' ' -f1
  fi
}
PROOF1=$(printf 'milestone one delivery' | sha256)
PROOF2=$(printf 'milestone two delivery' | sha256)

echo "Freelancer submits milestone 1 (proof $PROOF1)..."
invoke "$FREELANCER_IDENTITY" submit_proof --index 0 --proof_hash "$PROOF1"

echo "Payer approves milestone 1, 3 XLM released..."
invoke "$PAYER_IDENTITY" approve --index 0

echo "Freelancer submits milestone 2 (proof $PROOF2)..."
invoke "$FREELANCER_IDENTITY" submit_proof --index 1 --proof_hash "$PROOF2"

echo "Payer disputes milestone 2..."
invoke "$PAYER_IDENTITY" dispute --index 1

echo "Both sides settle 60/40..."
# resolve needs both signatures. The CLI signs with --source and adds
# the second signer through the auth entries it builds from simulation;
# for the demo both identities are local. Pass the identity name, never
# the secret key itself, so no secret lands in the process list.
stellar contract invoke \
  --id "$CONTRACT" \
  --source "$PAYER_IDENTITY" \
  --sign-with-key "$FREELANCER_IDENTITY" \
  --network "$NETWORK" \
  --rpc-url "$RPC_URL" \
  --network-passphrase "$PASSPHRASE" \
  --resource-fee 50000000 \
  -- resolve --index 1 --freelancer_bps 6000

echo "Final job state:"
FINAL=$(invoke "$PAYER_IDENTITY" get_job)
echo "$FINAL"
# Do not print Done on a job that did not actually settle.
PAYER="$PAYER" FREELANCER="$FREELANCER" TOKEN="$TOKEN" python3 -c '
import json, os, sys
job = json.load(sys.stdin)
states = [m["state"] for m in job["milestones"]]
assert states == ["Released", "Resolved"], states
assert job["funded"] is True
assert job["payer"] == os.environ["PAYER"]
assert job["freelancer"] == os.environ["FREELANCER"]
assert job["token"] == os.environ["TOKEN"]
assert [int(m["amount"]) for m in job["milestones"]] == [30000000, 70000000]
assert int(job["total"]) == 100000000
' <<< "$FINAL"
BALANCE=$(stellar contract invoke \
  --id "$TOKEN" \
  --source "$PAYER_IDENTITY" \
  --network "$NETWORK" \
  --rpc-url "$RPC_URL" \
  --network-passphrase "$PASSPHRASE" \
  --resource-fee 50000000 \
  -- balance --id "$CONTRACT")
echo "Contract balance: $BALANCE"
[ "$BALANCE" = '"0"' ] || [ "$BALANCE" = "0" ]

echo
echo "Done. Contract id: $CONTRACT"
echo "Explorer: https://stellar.expert/explorer/$NETWORK/contract/$CONTRACT"
