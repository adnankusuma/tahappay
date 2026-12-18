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
NETWORK="testnet"
PAYER_IDENTITY="${PAYER_IDENTITY:-payer}"
FREELANCER_IDENTITY="${FREELANCER_IDENTITY:-freelancer}"

PAYER=$(stellar keys address "$PAYER_IDENTITY")
FREELANCER=$(stellar keys address "$FREELANCER_IDENTITY")
# The native XLM token contract on this network.
TOKEN=$(stellar contract id asset --asset native --network "$NETWORK")

echo "Payer:      $PAYER"
echo "Freelancer: $FREELANCER"
echo "Token:      $TOKEN"

echo "Building..."
stellar contract build

WASM=target/wasm32v1-none/release/tahappay.wasm
# Two milestones: 3 XLM and 7 XLM, in stroops. Review window one hour,
# deadline one day from now.
DEADLINE=$(( $(date +%s) + 86400 ))

echo "Deploying..."
CONTRACT=$(stellar contract deploy \
  --wasm "$WASM" \
  --source "$PAYER_IDENTITY" \
  --network "$NETWORK" \
  -- \
  --payer "$PAYER" \
  --freelancer "$FREELANCER" \
  --token "$TOKEN" \
  --amounts '["30000000","70000000"]' \
  --review_window 3600 \
  --deadline "$DEADLINE")
echo "Contract:   $CONTRACT"

invoke() {
  local source="$1"; shift
  stellar contract invoke \
    --id "$CONTRACT" \
    --source "$source" \
    --network "$NETWORK" \
    -- "$@"
}

echo "Funding 10 XLM..."
invoke "$PAYER_IDENTITY" fund

# In a real job this is the SHA-256 of the delivered file or commit.
PROOF1=$(printf 'milestone one delivery' | sha256sum | cut -d' ' -f1)
PROOF2=$(printf 'milestone two delivery' | sha256sum | cut -d' ' -f1)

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
  -- resolve --index 1 --freelancer_bps 6000

echo "Final job state:"
invoke "$PAYER_IDENTITY" get_job

echo
echo "Done. Contract id: $CONTRACT"
echo "Explorer: https://stellar.expert/explorer/$NETWORK/contract/$CONTRACT"
