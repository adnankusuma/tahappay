// End-to-end demo on Stellar testnet.
//
// Creates two throwaway accounts, funds them from friendbot, deploys
// the TahapPay contract, and walks one job through every path:
// fund, submit, approve, submit, dispute, resolve. Every transaction
// hash is printed so each step can be checked on an explorer.
//
// Build the contract first (stellar contract build), then:
//   node scripts/demo.mjs
//
// Testnet only. The keys are throwaway friendbot accounts and the
// script signs authorization entries the RPC returns for those keys.
// Do not copy that signing pattern to mainnet, and only point
// RPC_URL at a server you trust.

import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import {
  rpc,
  Keypair,
  Contract,
  TransactionBuilder,
  Networks,
  BASE_FEE,
  Operation,
  Address,
  xdr,
  nativeToScVal,
  scValToNative,
  authorizeEntry,
  inspectAuthEntry,
  hash,
} from "@stellar/stellar-sdk";

const RPC_URL = process.env.RPC_URL ?? "https://soroban-testnet.stellar.org";
const PASSPHRASE = Networks.TESTNET;
const server = new rpc.Server(RPC_URL);

const payer = Keypair.random();
const freelancer = Keypair.random();

async function fundFromFriendbot(keypair) {
  const res = await fetch(
    `https://friendbot.stellar.org/?addr=${keypair.publicKey()}`,
  );
  if (!res.ok) throw new Error(`friendbot failed for ${keypair.publicKey()}`);
}

// The exact contract call this script asked for, taken from the
// transaction before the RPC prepares it. Authorization entries are
// only signed when their root invocation matches this call exactly,
// so a hostile RPC cannot slip a different transfer in for signing.
function expectedCall(tx) {
  const op = tx.operations[0];
  if (!op || op.type !== "invokeHostFunction") return null;
  const fn = op.func;
  if (fn.type !== "hostFunctionTypeInvokeContract") return null;
  const call = fn.invokeContract;
  return {
    contract: Address.fromScAddress(call.contractAddress).toString(),
    method: call.functionName.toString(),
    args: call.args.map((arg) => arg.toXdr("base64")),
  };
}

function checkAuthEntry(entry, expected) {
  if (!expected) {
    throw new Error("refusing to sign auth entry: no expected call");
  }
  const { invocation } = inspectAuthEntry(entry);
  const root = invocation.function;
  if (root.type !== "sorobanAuthorizedFunctionTypeContractFn") {
    throw new Error("refusing to sign auth entry: root is not a contract call");
  }
  const call = root.contractFn;
  const contract = Address.fromScAddress(call.contractAddress).toString();
  const args = call.args.map((arg) => arg.toXdr("base64"));
  if (
    contract !== expected.contract ||
    call.functionName.toString() !== expected.method ||
    args.length !== expected.args.length ||
    args.some((arg, i) => arg !== expected.args[i])
  ) {
    throw new Error(
      `refusing to sign auth entry for ${contract}.${call.functionName}, ` +
        `expected ${expected.contract}.${expected.method} with the same arguments`,
    );
  }
  if (invocation.subInvocations.length > 0) {
    throw new Error("refusing to sign auth entry with sub-invocations");
  }
}

// The RPC prepares the transaction, but it does not get to change it.
// Source, operation, and expiry must come back exactly as built, and
// the fee is capped, so a hostile RPC cannot swap in a different
// operation for the envelope signature or drain the account as fees.
function checkPrepared(tx, prepared) {
  if (prepared.source !== tx.source) {
    throw new Error("refusing to sign: prepared source changed");
  }
  if (prepared.sequence !== tx.sequence) {
    throw new Error("refusing to sign: prepared sequence changed");
  }
  if (prepared.networkPassphrase !== PASSPHRASE) {
    throw new Error("refusing to sign: prepared network changed");
  }
  if (prepared.operations.length !== 1 || tx.operations.length !== 1) {
    throw new Error("refusing to sign: operation count changed");
  }
  const before = tx.operations[0];
  const after = prepared.operations[0];
  if (after.type !== before.type || (after.source ?? null) !== (before.source ?? null)) {
    throw new Error("refusing to sign: prepared operation changed");
  }
  if (
    before.type === "invokeHostFunction" &&
    after.func.toXdr("base64") !== before.func.toXdr("base64")
  ) {
    throw new Error("refusing to sign: prepared contract call changed");
  }
  const maxFee = 1_000_000_000n; // 100 XLM cap; wasm upload alone runs about 14 XLM
  if (BigInt(prepared.fee) > maxFee) {
    throw new Error(`refusing to sign: prepared fee ${prepared.fee} over cap`);
  }
  const beforeMax = tx.timeBounds?.maxTime ?? "0";
  const afterMax = prepared.timeBounds?.maxTime ?? "0";
  if (afterMax !== beforeMax) {
    throw new Error("refusing to sign: prepared expiry changed");
  }
}

async function send(tx, signers) {
  const expected = expectedCall(tx);
  const prepared = await server.prepareTransaction(tx);
  checkPrepared(tx, prepared);
  // Sign any authorization entries that belong to our extra signers.
  // The source account's own invocation needs no separate entry.
  const latest = await server.getLatestLedger();
  for (const op of prepared.operations) {
    if (!op.auth) continue;
    for (let i = 0; i < op.auth.length; i++) {
      const entry = op.auth[i];
      const { address } = inspectAuthEntry(entry);
      if (!address) continue;
      const signer = signers.find((kp) => kp.publicKey() === address);
      if (signer) {
        checkAuthEntry(entry, expected);
        op.auth[i] = await authorizeEntry(
          entry,
          signer,
          latest.sequence + 100,
          PASSPHRASE,
        );
      }
    }
  }
  // Only the source account signs the envelope. Extra parties sign
  // their authorization entries above; an extra envelope signature
  // is rejected as tx_bad_auth_extra.
  prepared.sign(signers[0]);
  const sent = await server.sendTransaction(prepared);
  if (sent.status === "ERROR") {
    throw new Error(`send failed: ${JSON.stringify(sent.errorResult)}`);
  }
  let result = await server.getTransaction(sent.hash);
  for (let attempt = 0; result.status === "NOT_FOUND"; attempt++) {
    if (attempt >= 60) {
      throw new Error(`transaction ${sent.hash} not found after 60 seconds`);
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
    result = await server.getTransaction(sent.hash);
  }
  if (result.status !== "SUCCESS") {
    throw new Error(`transaction ${sent.hash} failed: ${result.status}`);
  }
  return { hash: sent.hash, result };
}

async function buildTx(source, operation) {
  const account = await server.getAccount(source.publicKey());
  return new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: PASSPHRASE,
  })
    .addOperation(operation)
    .setTimeout(60)
    .build();
}

async function invoke(contractId, source, signers, method, ...args) {
  const contract = new Contract(contractId);
  const tx = await buildTx(source, contract.call(method, ...args));
  const { hash: txHash, result } = await send(tx, signers);
  console.log(`  ${method} -> ${txHash}`);
  return result.returnValue ? scValToNative(result.returnValue) : null;
}

console.log("Payer:     ", payer.publicKey());
console.log("Freelancer:", freelancer.publicKey());
await fundFromFriendbot(payer);
await fundFromFriendbot(freelancer);
console.log("Both accounts funded from friendbot.");

// Upload the contract code.
const wasm = readFileSync(
  new URL("../target/wasm32v1-none/release/tahappay.wasm", import.meta.url),
);
const uploadTx = await buildTx(
  payer,
  Operation.uploadContractWasm({ wasm }),
);
const { hash: uploadHash } = await send(uploadTx, [payer]);
const wasmHash = hash(wasm);
console.log("WASM uploaded:", uploadHash);

// Deploy one job: milestones of 3 and 7 XLM, one-hour review window,
// deadline tomorrow. The token is the native XLM contract.
const nativeToken = Address.fromString(
  // Derived below from the network instead of hardcoding an id.
  (await import("@stellar/stellar-sdk")).Asset.native().contractId(PASSPHRASE),
);
const deadline = Math.floor(Date.now() / 1000) + 86400;
const deployTx = await buildTx(
  payer,
  Operation.createCustomContract({
    address: new Address(payer.publicKey()),
    wasmHash,
    constructorArgs: [
      new Address(payer.publicKey()).toScVal(),
      new Address(freelancer.publicKey()).toScVal(),
      nativeToken.toScVal(),
      xdr.ScVal.scvVec([
        nativeToScVal(30_000_000n, { type: "i128" }),
        nativeToScVal(70_000_000n, { type: "i128" }),
      ]),
      nativeToScVal(3600n, { type: "u64" }),
      nativeToScVal(BigInt(deadline), { type: "u64" }),
    ],
  }),
);
const { hash: deployHash, result: deployResult } = await send(deployTx, [
  payer,
]);
const contractId = Address.fromScVal(deployResult.returnValue).toString();
console.log("Contract:  ", contractId);
console.log("Deploy tx: ", deployHash);

const proof = (text) =>
  xdr.ScVal.scvBytes(createHash("sha256").update(text).digest());

console.log("Funding 10 XLM into escrow...");
await invoke(contractId, payer, [payer], "fund");

console.log("Milestone 1: freelancer delivers, payer approves...");
await invoke(
  contractId,
  freelancer,
  [freelancer],
  "submit_proof",
  nativeToScVal(0, { type: "u32" }),
  proof("milestone one delivery"),
);
await invoke(
  contractId,
  payer,
  [payer],
  "approve",
  nativeToScVal(0, { type: "u32" }),
);

console.log("Milestone 2: freelancer delivers, payer disputes, both settle 60/40...");
await invoke(
  contractId,
  freelancer,
  [freelancer],
  "submit_proof",
  nativeToScVal(1, { type: "u32" }),
  proof("milestone two delivery"),
);
await invoke(
  contractId,
  payer,
  [payer],
  "dispute",
  nativeToScVal(1, { type: "u32" }),
);
await invoke(
  contractId,
  payer,
  [payer, freelancer],
  "resolve",
  nativeToScVal(1, { type: "u32" }),
  nativeToScVal(6000, { type: "u32" }),
);

const job = await invoke(contractId, payer, [payer], "get_job");
console.log("\nFinal job state:");
console.log(JSON.stringify(job, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2));
console.log(
  `\nExplorer: https://stellar.expert/explorer/testnet/contract/${contractId}`,
);
console.log(`Web view: web/index.html?contract=${contractId}`);
