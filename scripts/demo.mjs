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

import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { join, sep } from "node:path";

// The Stellar SDK is not imported at the top. A static import
// would load and run SDK code, from wherever module resolution
// found it, before the environment refusals below could stop
// anything. The refusals and the error handler come first, then
// the SDK is resolved without loading it, checked to sit under
// this repo's own node_modules, and only then imported.

// Error text can carry words the RPC chose, and those words can
// carry terminal control sequences or direction overrides that
// rewrite what the person running the demo sees. Strip control
// characters other than tab and newline, carriage return
// included because it overwrites the line just printed, the
// bidi marks, overrides, and isolates, and the invisible
// characters that can reshape or hide text without showing:
// line and paragraph separators, zero-width characters, the
// word joiner and the invisible operators beside it, the soft
// hyphen, the byte order mark, tag characters, interlinear
// annotation marks, the deprecated format characters, the
// Mongolian vowel separator and its free variation selectors,
// the combining grapheme joiner, variation selectors, the
// filler characters that render as blank space while carrying
// no text, and the format marks other scripts carry: the
// Arabic number and end-of-ayah marks, the Syriac abbreviation
// mark, the Arabic pound and piastre marks and the Arabic
// disputed end of ayah, the Brahmi number sign and number
// joiner, the Egyptian hieroglyph format controls, the
// shorthand format controls, the musical begin and end marks,
// and the Khmer inherent vowel marks, before anything
// untrusted is printed.
function cleanForTerminal(text) {
  return String(text).replace(
    /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u034f\u0600-\u0605\u061c\u06dd\u070f\u0890\u0891\u08e2\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufffb\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}\u{110BD}\u{110CD}\u{13430}-\u{1343F}\u{1BCA0}-\u{1BCA3}\u{1D173}-\u{1D182}]/gu,
    "",
  );
}
// Every failure, refusal or RPC answer alike, leaves through
// here, so no error path prints raw text the other side picked.
for (const event of ["uncaughtException", "unhandledRejection"]) {
  process.on(event, (err) => {
    // A response over the size cap below surfaces from the SDK
    // HTTP stack as a raw library message. Name what happened in
    // plain words instead: the answer was larger than this demo
    // will read, so the run stops rather than buffering it.
    const message = String(err?.message ?? err ?? "");
    if (message.includes("maxContentLength")) {
      console.error(
        "refusing to continue: an RPC answer was larger than the " +
          "1000000 byte limit this demo will read",
      );
      process.exit(1);
    }
    // The SDK throws some RPC failures as plain objects carrying
    // a message rather than an Error, so fall through the shapes
    // before giving up on readable text.
    console.error(cleanForTerminal(err?.stack ?? err?.message ?? err));
    process.exit(1);
  });
}
// Matches the engines range in package.json. A locked dependency
// does not accept Node 23, so 23 is refused here with the same
// boundary npm ci enforces, instead of failing later inside it.
const [nodeMajor, nodeMinor] = process.versions.node.split(".").map(Number);
const nodeOk =
  (nodeMajor === 22 && nodeMinor >= 12) || nodeMajor >= 24;
if (!nodeOk) {
  throw new Error(
    `Node 22.12 to 22.x, or 24 or newer, required; running ${process.versions.node}`,
  );
}
// Dynamic loader variables can load code into Node itself, or
// steer which libraries it loads, before this script starts. The
// refusal cannot undo that; it stops the demo signing anything
// under loader settings it did not choose. The whole LD_ and
// DYLD_ families are refused by prefix, not by a list of the
// well-known names, and GLIBC_TUNABLES with them, because the
// loader reads all of them before the first line here runs.
for (const name of Object.keys(process.env)) {
  if (
    name.startsWith("LD_") ||
    name.startsWith("DYLD_") ||
    name === "GLIBC_TUNABLES"
  ) {
    throw new Error(`refusing to run with ${name} set; unset it and try again`);
  }
}
const RPC_URL = process.env.RPC_URL ?? "https://soroban-testnet.stellar.org";
const rpcUrl = new URL(RPC_URL);
const localRpc = ["localhost", "127.0.0.1"].includes(rpcUrl.hostname);
// The local exception is for plaintext http only. Testing the
// host alone would let any scheme through on a local name, so
// file:, ftp:, ws:, and the rest are refused wherever they point.
if (
  rpcUrl.protocol !== "https:" &&
  !(rpcUrl.protocol === "http:" && localRpc)
) {
  throw new Error("RPC_URL must be https (or a local http server)");
}
if (rpcUrl.username || rpcUrl.password) {
  throw new Error("RPC_URL must not carry credentials");
}
// Node reads a long list of NODE_ variables before this script
// starts, and the list grows between releases. They can preload
// code (NODE_OPTIONS), steer module resolution (NODE_PATH,
// NODE_PRESERVE_SYMLINKS), hand back cached bytecode that is not
// what the SDK files on disk say (NODE_COMPILE_CACHE), change
// which certificates are trusted (NODE_EXTRA_CA_CERTS,
// NODE_USE_SYSTEM_CA, NODE_TLS_REJECT_UNAUTHORIZED), route
// requests through a proxy (NODE_USE_ENV_PROXY), or turn on
// debug and coverage output that writes files and prints module
// internals (NODE_DEBUG, NODE_DEBUG_NATIVE, NODE_V8_COVERAGE,
// NODE_REDIRECT_WARNINGS, NODE_ICU_DATA). Naming the dangerous
// ones would miss the next one, so the rule runs the other way:
// every NODE_ variable is refused except three, and those only
// at the values named here. NODE_TLS_REJECT_UNAUTHORIZED set
// to 1 leaves certificate checking on, which is what keeps the
// RPC and Horizon answers separate services instead of one
// party answering for both; a planted CA bundle or checking
// switched off would let whoever sits on the connection forge
// either side. NODE_USE_SYSTEM_CA set to 0 or empty does not
// switch the system CA store on. NODE_USE_ENV_PROXY set to 1
// makes fetch honour the proxy variables, which the proxy
// paragraph below already allows for the https services here:
// the proxy only opens a CONNECT tunnel and the TLS session
// runs end to end through it. Any other value for it is
// refused, and the plaintext local RPC case still refuses
// proxy variables outright. Node has
// already applied the rest by the time this runs, so the
// refusal cannot undo a preload; it stops the demo signing
// anything under settings it did not choose. DEBUG is refused
// with them: the SDK HTTP stack reads it and prints request
// internals when it is set.
for (const name of Object.keys(process.env)) {
  if (name === "NODE_TLS_REJECT_UNAUTHORIZED") {
    if (process.env[name] !== "1") {
      throw new Error(
        "refusing to run with NODE_TLS_REJECT_UNAUTHORIZED set to anything but 1; unset it and try again",
      );
    }
  } else if (name === "NODE_USE_SYSTEM_CA") {
    if (process.env[name] !== "" && process.env[name] !== "0") {
      throw new Error("refusing to run with NODE_USE_SYSTEM_CA set; unset it and try again");
    }
  } else if (name === "NODE_USE_ENV_PROXY") {
    if (process.env[name] !== "1") {
      throw new Error(
        "refusing to run with NODE_USE_ENV_PROXY set to anything but 1; unset it and try again",
      );
    }
  } else if (name.startsWith("NODE_") || name === "DEBUG") {
    throw new Error(`refusing to run with ${name} set; unset it and try again`);
  }
}
// The same planted-trust problem wears names outside the NODE_
// family. A CA file or directory named by SSL_CERT_FILE or
// SSL_CERT_DIR, and an OpenSSL config, module, or engine path,
// can each change which certificates are trusted or load code
// into the TLS stack, so they are refused too. SSLKEYLOGFILE
// names a file TLS session secrets are appended to; a planted
// value would write those secrets wherever it points, so it is
// refused with them, before any connection is made.
for (const name of [
  "SSL_CERT_FILE", "SSL_CERT_DIR", "SSLKEYLOGFILE",
  "OPENSSL_CONF", "OPENSSL_MODULES", "OPENSSL_ENGINES",
]) {
  if (name in process.env) {
    throw new Error(`refusing to run with ${name} set; unset it and try again`);
  }
}
// A proxy is not refused in general, and NODE_USE_ENV_PROXY=1
// above is what makes fetch honour the proxy variables. For
// the https services this
// script talks to, a proxy only opens a CONNECT tunnel and the
// TLS session runs end to end through it, so the proxy cannot
// read or forge the answers while certificate checking stays on.
// The one case that breaks is a plaintext local RPC: that request
// would travel unencrypted, a proxy could answer it in place of
// the local server, and the forged RPC answers are what this
// script signs against. Refuse proxy variables only there.
if (rpcUrl.protocol === "http:" && localRpc) {
  for (const name of [
    "http_proxy", "https_proxy", "all_proxy",
    "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY",
    // The HTTP stack under the SDK reads the npm_config_ family
    // too, and npm itself sets those from the user npm proxy
    // configuration when the demo runs through npm, so a proxy
    // the six names above miss can still answer a plaintext
    // local RPC in place of the local server.
    "npm_config_proxy", "npm_config_http_proxy",
    "npm_config_https_proxy", "NPM_CONFIG_PROXY",
    "NPM_CONFIG_HTTP_PROXY", "NPM_CONFIG_HTTPS_PROXY",
  ]) {
    if (name in process.env) {
      throw new Error(
        `refusing to run with ${name} set and a plaintext local RPC_URL; unset it and try again`,
      );
    }
  }
}
// Resolve the SDK without loading it, and require the answer to
// sit under this repo's own node_modules. Plain resolution walks
// up parent directories, so a checkout where npm ci was never
// run, or node_modules was deleted, would silently load an SDK
// planted or left behind in a parent directory, at whatever
// version and with whatever code that copy carries. That is a
// missing install, and it is reported as one.
const repoRoot = fileURLToPath(new URL("../", import.meta.url));
let sdkUrl;
try {
  sdkUrl = import.meta.resolve("@stellar/stellar-sdk");
} catch {
  throw new Error(
    "refusing to run: @stellar/stellar-sdk is not installed under this " +
      "repo's node_modules; run npm ci and try again",
  );
}
const sdkPrefix =
  join(repoRoot, "node_modules", "@stellar", "stellar-sdk") + sep;
if (!fileURLToPath(sdkUrl).startsWith(sdkPrefix)) {
  throw new Error(
    "refusing to run: @stellar/stellar-sdk resolves outside this repo's " +
      "node_modules; run npm ci and try again",
  );
}
// The same walk up parent directories applies to everything the
// SDK itself imports, and to what those packages import in turn.
// Checking the SDK entry alone would still load a dependency
// planted or left behind in a parent directory when this repo's
// copy of that one package is missing, at whatever version and
// with whatever code that copy carries. So the whole dependency
// tree is walked from the SDK package record before anything is
// imported, and every package it names must sit, by its real
// path so a link pointing out of the repo does not count, under
// this repo's own node_modules, either nested under the package
// that depends on it or at the top level, which are the two
// places resolution looks before it leaves the repo.
{
  const modulesRoot = join(realpathSync(repoRoot), "node_modules") + sep;
  // Presence under node_modules is not the locked install: a
  // stale tree left by an older checkout, after a pull without
  // npm ci, sits in the right directories at the wrong versions,
  // and the redirect and size-cap behaviour this script relies
  // on is a property of the locked SDK version. Every package
  // in the walk must carry the version package-lock.json pins
  // for its exact install path.
  let lockedPackages;
  try {
    lockedPackages = JSON.parse(
      readFileSync(join(repoRoot, "package-lock.json"), "utf8"),
    ).packages;
    if (!lockedPackages || typeof lockedPackages !== "object") {
      throw new Error("unreadable lockfile");
    }
  } catch {
    throw new Error(
      "refusing to run: package-lock.json is unreadable; " +
        "run npm ci and try again",
    );
  }
  const visited = new Set();
  const queue = [join(repoRoot, "node_modules", "@stellar", "stellar-sdk")];
  while (queue.length > 0) {
    const packageDir = queue.pop();
    let realDir;
    let dependencies;
    let version;
    try {
      realDir = realpathSync(packageDir);
      const record = JSON.parse(
        readFileSync(join(realDir, "package.json"), "utf8"),
      );
      dependencies = record.dependencies ?? {};
      version = record.version;
      if (typeof dependencies !== "object" || Array.isArray(dependencies)) {
        throw new Error("unreadable dependency list");
      }
    } catch {
      throw new Error(
        "refusing to run: the SDK install under this repo's " +
          "node_modules is incomplete; run npm ci and try again",
      );
    }
    if (!realDir.startsWith(modulesRoot)) {
      throw new Error(
        "refusing to run: an SDK dependency resolves outside this " +
          "repo's node_modules; run npm ci and try again",
      );
    }
    const lockKey = realDir
      .slice(realpathSync(repoRoot).length + 1)
      .split(sep)
      .join("/");
    if (lockedPackages[lockKey]?.version !== version) {
      throw new Error(
        "refusing to run: the SDK install under this repo's " +
          "node_modules does not match package-lock.json; " +
          "run npm ci and try again",
      );
    }
    if (visited.has(realDir)) continue;
    visited.add(realDir);
    for (const name of Object.keys(dependencies)) {
      const nested = join(realDir, "node_modules", name);
      const topLevel = join(repoRoot, "node_modules", name);
      if (existsSync(join(nested, "package.json"))) {
        queue.push(nested);
      } else if (existsSync(join(topLevel, "package.json"))) {
        queue.push(topLevel);
      } else {
        throw new Error(
          `refusing to run: ${name} is not installed under this ` +
            "repo's node_modules; run npm ci and try again",
        );
      }
    }
  }
}
const {
  rpc,
  StrKey,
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
  Asset,
  inspectAuthEntry,
  hash,
} = await import(sdkUrl);
for (const [name, value] of Object.entries({
  rpc, StrKey, Keypair, Contract, TransactionBuilder, Networks,
  BASE_FEE, Operation, Address, xdr, nativeToScVal, scValToNative,
  authorizeEntry, Asset, inspectAuthEntry, hash,
})) {
  if (value === undefined || value === null) {
    throw new Error(`refusing to run: the installed SDK has no ${name} export`);
  }
}
const PASSPHRASE = Networks.TESTNET;
const NATIVE_TOKEN_ID = Asset.native().contractId(PASSPHRASE);
// The SDK refuses a plaintext RPC unless allowHttp is set. It is
// set only for the local http case validated above, never for a
// remote server, so the documented local exception works and
// nothing wider opens with it.
const server = new rpc.Server(RPC_URL, {
  timeout: 15000,
  allowHttp: rpcUrl.protocol === "http:" && localRpc,
});
// The RPC endpoint the user named is the one that answers. A
// redirect would hand the requests, and the answers this script
// signs against, to a different server, so the SDK client is told
// to follow none. SDK 17.5.0 honours maxRedirects through the
// client defaults. The response size is capped through the same
// defaults: every answer this demo reads is a ledger entry, a
// simulation, or one small transaction record, and those measured
// far below a megabyte on the official testnet RPC, so a server
// streaming more than that is not answering the question that was
// asked and the client stops reading instead of buffering
// whatever arrives. The one RPC read that does not fit that
// bound is the latest ledger read, whose answer carries the
// whole ledger metadata: measured on the official testnet RPC
// at 133024 to 1026944 bytes across 68 calls, with 2 of the 68
// over this cap through no fault of the server. This demo never
// makes that call. The ledger sequence and close time it needs
// come from the Horizon ledgers record it already fetches on
// every send, whose header is 584 bytes of base64, cross-checked
// against the simulation answer below.
server.httpClient.defaults.maxRedirects = 0;
server.httpClient.defaults.maxContentLength = 1_000_000;

// Horizon answers get the same bound, read a chunk at a time so
// an oversized body is refused while it is still arriving, not
// after it has been buffered whole and handed to the JSON parser.
async function readJsonCapped(res, label) {
  const reader = res.body?.getReader();
  if (!reader) throw new Error(`${label} answer carried no body to read`);
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > 1_000_000) {
      await reader.cancel().catch(() => {});
      throw new Error(`${label} answer is larger than this demo will read`);
    }
    chunks.push(value);
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.length;
  }
  return JSON.parse(new TextDecoder().decode(body));
}

// Bodies this demo does not read, friendbot answers and Horizon
// answers it is about to refuse or retry, are cancelled rather
// than left streaming. A server that never finishes such a body
// must not hold the demo open or keep feeding it bytes nobody
// asked for.
async function discardBody(res) {
  try {
    await res.body?.cancel();
  } catch {
    // The connection is already gone; there is nothing to drain.
  }
}

const payer = Keypair.random();
const freelancer = Keypair.random();

async function fundFromFriendbot(keypair) {
  const res = await fetch(
    `https://friendbot.stellar.org/?addr=${keypair.publicKey()}`,
    { signal: AbortSignal.timeout(15000), redirect: "error" },
  );
  const ok = res.ok;
  await discardBody(res);
  if (!ok) throw new Error(`friendbot failed for ${keypair.publicKey()}`);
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

function subInvocations(invocation, found = []) {
  for (const sub of invocation.subInvocations ?? []) {
    const fn = sub.function;
    found.push(
      fn.type === "sorobanAuthorizedFunctionTypeContractFn"
        ? {
            name: fn.contractFn.functionName.toString(),
            contract: Address.fromScAddress(fn.contractFn.contractAddress).toString(),
          }
        : { name: fn.type, contract: null },
    );
    subInvocations(sub, found);
  }
  return found;
}

function checkAuthEntry(entry, expected, allowSubInvocations = false) {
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
      `refusing to sign auth entry for ${contract}.` +
        `${JSON.stringify(String(call.functionName))}, expected ` +
        `${expected.contract}.${JSON.stringify(expected.method)} ` +
        `with the same arguments`,
    );
  }
  // Address credentials are signed separately and could be
  // transplanted, so they must authorize the root call and nothing
  // under it. Source-account credentials ride on the envelope
  // signature over the exact operation already checked, and the
  // token transfer inside fund is a legitimate sub-invocation.
  if (!allowSubInvocations && invocation.subInvocations.length > 0) {
    throw new Error("refusing to sign auth entry with sub-invocations");
  }
  if (allowSubInvocations) {
    // The only legitimate sub-invocations under a source-account
    // entry in this demo are native token transfers: the funding
    // transfer in, and the payout transfers out. A transfer on any
    // other contract is not part of this demo.
    const subs = subInvocations(invocation);
    if (
      subs.length > 2 ||
      subs.some((sub) => sub.name !== "transfer" || sub.contract !== NATIVE_TOKEN_ID)
    ) {
      throw new Error(
        `refusing to sign auth entry with sub-invocations: ` +
          `${subs.map((s) => `${s.contract}.${JSON.stringify(String(s.name))}`)}`,
      );
    }
  }
}

// The deploy step is not a contract call, so it has no expected
// call for the check above, and its source-account entry used to
// pass unchecked on that account. The entry still rides on the
// envelope signature, so its root has to be the exact creation
// this script built, salt, wasm hash, and constructor arguments
// included, and anything under that root is held to the same
// native token transfer bound as a contract call entry. A root
// naming some other call, or a creation with different
// arguments, is not part of this demo.
function checkCreateAuthEntry(entry, expectedCreate, expectedContractId) {
  const { invocation } = inspectAuthEntry(entry);
  const root = invocation.function;
  if (
    root.type !== "sorobanAuthorizedFunctionTypeCreateContractV2HostFn" ||
    root.createContractV2HostFn?.toXdr?.("base64") !== expectedCreate
  ) {
    throw new Error("refusing to sign auth entry: root is not the deploy built here");
  }
  const subs = subInvocations(invocation);
  // The constructor itself shows up as one sub-invocation on the
  // contract being created, whose id is derived locally from the
  // deployer, salt, and network in the exact creation above. That
  // one call, plus native token transfers, is the whole legitimate
  // set; a constructor call on any other contract is refused.
  const legitimate = (sub) =>
    (sub.name === "__constructor" && sub.contract === expectedContractId) ||
    (sub.name === "transfer" && sub.contract === NATIVE_TOKEN_ID);
  if (subs.length > 3 || subs.some((sub) => !legitimate(sub))) {
    throw new Error(
      `refusing to sign auth entry with sub-invocations: ` +
        `${subs.map((s) => `${s.contract}.${JSON.stringify(String(s.name))}`)}`,
    );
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
  // Fee caps per operation kind. The wasm upload legitimately runs
  // about 14 XLM; a plain contract call has no business costing
  // anywhere near that, and the declared-resources part of the
  // resource fee is not refundable, so the cap is what bounds a
  // hostile RPC burning the throwaway account as fees.
  const funcType = before.type === "invokeHostFunction" ? before.func.type : "";
  const maxFee =
    funcType === "hostFunctionTypeUploadContractWasm"
      ? 300_000_000n // 30 XLM
      : funcType === "hostFunctionTypeCreateContract" ||
          funcType === "hostFunctionTypeCreateContractV2"
        ? 1_000_000_000n // 100 XLM, deployment rents storage up front
        : 50_000_000n; // 5 XLM for ordinary calls
  if (BigInt(prepared.fee) > maxFee) {
    throw new Error(`refusing to sign: prepared fee ${prepared.fee} over cap`);
  }
  // The declared resources ride in the envelope extension, not
  // on a sorobanData property of the transaction object. Read
  // them from the envelope the signature will cover, and refuse
  // when they are missing or unreadable rather than skipping
  // the ceiling: a prepared transaction without declared
  // resources is not the transaction simulation produced.
  const envelopeExt = prepared.toEnvelope()?.value?.tx?.ext;
  const sorobanData =
    envelopeExt?.type === "sorobanData" ? envelopeExt.value : null;
  const resources = sorobanData?.resources;
  const footprint = resources?.footprint;
  const archived =
    sorobanData?.ext?.value?.archivedSorobanEntries ??
    sorobanData?.ext?.value?.archivedFootprintIndexes ??
    [];
  if (
    !resources ||
    !Number.isSafeInteger(resources.instructions) ||
    !Number.isSafeInteger(resources.diskReadBytes) ||
    !Number.isSafeInteger(resources.writeBytes) ||
    !Array.isArray(footprint?.readOnly) ||
    !Array.isArray(footprint?.readWrite) ||
    !Array.isArray(archived)
  ) {
    throw new Error("refusing to sign: prepared resources unreadable");
  }
  if (
    resources.instructions > 400_000_000 ||
    resources.diskReadBytes > 1_000_000 ||
    resources.writeBytes > 1_000_000 ||
    footprint.readOnly.length + footprint.readWrite.length > 64 ||
    archived.length > 64
  ) {
    throw new Error("refusing to sign: prepared resources over ceiling");
  }
  // The resource fee declared in the same extension is a second
  // fee number beside the transaction fee the cap above bounds,
  // and it arrives from the simulation answer separately from
  // the minimum the assembled fee was built from. The two must
  // agree in the only way that matters: the declared resource
  // fee sits inside the capped transaction fee, never above it,
  // so no reading of the envelope charges more than the cap.
  if (
    typeof sorobanData.resourceFee !== "bigint" ||
    sorobanData.resourceFee < 0n ||
    sorobanData.resourceFee > BigInt(prepared.fee)
  ) {
    throw new Error("refusing to sign: prepared resource fee outside the fee");
  }
  const beforeMax = tx.timeBounds?.maxTime ?? "0";
  const afterMax = prepared.timeBounds?.maxTime ?? "0";
  if (afterMax !== beforeMax) {
    throw new Error("refusing to sign: prepared expiry changed");
  }
  const beforeMin = tx.timeBounds?.minTime ?? "0";
  const afterMin = prepared.timeBounds?.minTime ?? "0";
  if (afterMin !== beforeMin) {
    throw new Error("refusing to sign: prepared start time changed");
  }
  const memoOf = (t) => {
    const value = t.memo?.value;
    const text = value == null ? "" : Buffer.isBuffer(value) ? value.toString("hex") : String(value);
    return `${t.memo?.type ?? "none"}:${text}`;
  };
  if (memoOf(prepared) !== memoOf(tx)) {
    throw new Error("refusing to sign: prepared memo changed");
  }
  const ledgerOf = (t) =>
    `${t.ledgerBounds?.minLedger ?? 0}:${t.ledgerBounds?.maxLedger ?? 0}`;
  if (ledgerOf(prepared) !== ledgerOf(tx)) {
    throw new Error("refusing to sign: prepared ledger bounds changed");
  }
}

async function send(tx, signers) {
  const expected = expectedCall(tx);
  const expectedCreate =
    tx.operations[0]?.func?.type === "hostFunctionTypeCreateContractV2"
      ? tx.operations[0].func.createContractV2.toXdr("base64")
      : null;
  const expectedContractId = expectedCreate
    ? StrKey.encodeContract(
        hash(
          xdr.HashIdPreimage.envelopeTypeContractId(
            new xdr.HashIdPreimageContractId({
              networkId: hash(Buffer.from(PASSPHRASE)),
              contractIdPreimage:
                tx.operations[0].func.createContractV2.contractIdPreimage,
            }),
          ).toXdr(),
        ),
      )
    : null;
  // Simulate and assemble here instead of through the SDK prepare
  // helper, which does exactly those two steps and throws the
  // simulation answer away. The answer carries the latest ledger
  // the RPC simulated against, and that sequence is the RPC side
  // of the ledger check below.
  if (
    typeof rpc.assembleTransaction !== "function" ||
    typeof rpc.Api?.isSimulationError !== "function"
  ) {
    throw new Error("refusing to run: the installed SDK cannot simulate and assemble");
  }
  const simulation = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(simulation)) {
    throw new Error(String(simulation.error));
  }
  const prepared = rpc.assembleTransaction(tx, simulation).build();
  checkPrepared(tx, prepared);
  // Sign any authorization entries that belong to our extra signers.
  // The source account's own invocation needs no separate entry.
  // The auth expiry is counted from the latest ledger sequence,
  // and that sequence is signed into the entry, so it is checked
  // before anything is signed. Horizon is a second service from
  // the RPC: its latest ledger record carries the sequence, the
  // close time, and the ledger header itself. The header must
  // hash to the record hash, name the same sequence, and carry
  // the same close time the record claims, that close time must
  // be fresh, and the sequence must roughly agree with the
  // latest ledger in the simulation answer. An inflated sequence
  // would otherwise produce a long-lived authorization that
  // could be transplanted into a later transaction with the
  // same call.
  let latestSequence;
  {
    const res = await fetch("https://horizon-testnet.stellar.org/ledgers?order=desc&limit=1", {
      signal: AbortSignal.timeout(15000),
      redirect: "error",
    });
    if (!res.ok) {
      await discardBody(res);
      throw new Error("Horizon latest ledger check failed");
    }
    const horizonLatest =
      (await readJsonCapped(res, "Horizon latest ledger"))._embedded?.records?.[0];
    // Both sequences must be safe integers before they are compared.
    // A missing or non-numeric sequence would make the difference
    // NaN, and NaN compares false against everything, so the check
    // would pass on exactly the garbage it exists to catch.
    if (
      !Number.isSafeInteger(horizonLatest?.sequence) ||
      !Number.isSafeInteger(simulation.latestLedger) ||
      Math.abs(horizonLatest.sequence - simulation.latestLedger) > 5
    ) {
      throw new Error("refusing to sign: RPC and Horizon disagree on the latest ledger");
    }
    latestSequence = horizonLatest.sequence;
    if (
      typeof horizonLatest.header_xdr !== "string" ||
      typeof horizonLatest.hash !== "string" ||
      typeof horizonLatest.closed_at !== "string"
    ) {
      throw new Error("refusing to sign: Horizon latest ledger record is incomplete");
    }
    const headerBytes = Buffer.from(horizonLatest.header_xdr, "base64");
    if (Buffer.from(hash(headerBytes)).toString("hex") !== horizonLatest.hash) {
      throw new Error("refusing to sign: latest ledger header does not hash to the record hash");
    }
    let header;
    try {
      header = xdr.LedgerHeader.fromXdr(horizonLatest.header_xdr, "base64");
    } catch {
      throw new Error("refusing to sign: latest ledger header unreadable");
    }
    const headerSeq =
      typeof header.ledgerSeq === "function"
        ? header.ledgerSeq()
        : header.ledgerSeq;
    if (headerSeq !== latestSequence) {
      throw new Error("refusing to sign: latest ledger sequence mismatch");
    }
    const scpValue =
      typeof header.scpValue === "function" ? header.scpValue() : header.scpValue;
    const rawCloseTime = scpValue?.closeTime;
    const closeTime = Number(
      typeof rawCloseTime === "function" ? rawCloseTime() : rawCloseTime,
    );
    if (!Number.isFinite(closeTime)) {
      throw new Error("refusing to sign: latest ledger close time unreadable");
    }
    if (Date.parse(horizonLatest.closed_at) !== closeTime * 1000) {
      throw new Error("refusing to sign: latest ledger close time mismatch");
    }
    const nowSeconds = Math.floor(Date.now() / 1000);
    if (closeTime < nowSeconds - 300 || closeTime > nowSeconds + 60) {
      throw new Error("refusing to sign: latest ledger is not fresh");
    }
  }
  const opFuncType = tx.operations[0]?.func?.type ?? "";
  for (const op of prepared.operations) {
    if (!op.auth) continue;
    if (opFuncType === "hostFunctionTypeUploadContractWasm" && op.auth.length > 0) {
      throw new Error("refusing to sign: auth entries on a wasm upload");
    }
    if (op.auth.length > signers.length) {
      throw new Error("refusing to sign: too many auth entries");
    }
    const seen = new Set();
    for (let i = 0; i < op.auth.length; i++) {
      const entry = op.auth[i];
      const { address, credentialType } = inspectAuthEntry(entry);
      if (credentialType === "addressWithDelegates") {
        throw new Error("refusing to sign: delegate credentials");
      }
      if (!address) {
        // Source-account entry: nothing to sign separately, but its
        // root invocation still has to be the call we asked for,
        // or, on the deploy step, the exact creation built here.
        // Anything else has no expected shape in this demo and is
        // refused rather than waved through unchecked.
        if (expected) {
          checkAuthEntry(entry, expected, true);
        } else if (expectedCreate) {
          checkCreateAuthEntry(entry, expectedCreate, expectedContractId);
        } else {
          throw new Error("refusing to sign auth entry: no expected call");
        }
        continue;
      }
      if (seen.has(address)) {
        throw new Error("refusing to sign: duplicate auth entry");
      }
      seen.add(address);
      const signer = signers.find((kp) => kp.publicKey() === address);
      if (!signer) {
        throw new Error(`refusing to sign: auth entry for unknown ${address}`);
      }
      checkAuthEntry(entry, expected);
      // Twenty ledgers, about a hundred seconds: enough for the
      // sixty-second envelope below, without leaving a signed
      // authorization alive long past it for a server that held
      // the envelope back to transplant into its own transaction.
      op.auth[i] = await authorizeEntry(
        entry,
        signer,
        latestSequence + 20,
        PASSPHRASE,
      );
    }
  }
  // Only the source account signs the envelope. Extra parties sign
  // their authorization entries above; an extra envelope signature
  // is rejected as tx_bad_auth_extra.
  prepared.sign(signers[0]);
  // The hash is computable locally. Whatever the RPC reports back
  // has to match it, so a hostile RPC cannot hand back the hash of
  // some unrelated successful transaction as proof this one landed.
  const expectedHash = Buffer.from(prepared.hash()).toString("hex");
  const sent = await server.sendTransaction(prepared);
  if (sent.status === "ERROR") {
    throw new Error(`send failed: ${JSON.stringify(sent.errorResult)}`);
  }
  // DUPLICATE means this exact envelope is already in the
  // network queue, which can happen when the first submission
  // reached a node before its answer came back. It is not a
  // failure, and telling the reader to run the demo again would
  // abandon a transaction that may still land and move funds.
  // It is polled like PENDING; the hash check below and the
  // Horizon confirmation after it decide whether it landed.
  if (sent.status !== "PENDING" && sent.status !== "DUPLICATE") {
    throw new Error(`send not accepted: status ${JSON.stringify(String(sent.status))}, run the demo again`);
  }
  if (sent.hash !== expectedHash) {
    throw new Error(`refusing to believe send result: hash ${JSON.stringify(String(sent.hash))} != ${expectedHash}`);
  }
  let result = await server.getTransaction(sent.hash);
  const pollDeadline = Date.now() + 90_000;
  while (result.status === "NOT_FOUND") {
    if (Date.now() > pollDeadline) {
      throw new Error(`transaction ${sent.hash} not found after 90 seconds`);
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
    result = await server.getTransaction(sent.hash);
  }
  if (result.status !== "SUCCESS") {
    throw new Error(`transaction ${sent.hash} failed: ${JSON.stringify(String(result.status))}`);
  }
  if (result.txHash && result.txHash !== expectedHash) {
    throw new Error("refusing to believe result: txHash mismatch");
  }
  if (result.resultXdr?.result?.type !== "txSuccess") {
    throw new Error("refusing to believe result: result code is not txSuccess");
  }
  if (result.envelopeXdr) {
    const envelope =
      typeof result.envelopeXdr === "string"
        ? result.envelopeXdr
        : result.envelopeXdr.toXdr("base64");
    if (envelope !== prepared.toEnvelope().toXdr("base64")) {
      throw new Error("refusing to believe result: envelope mismatch");
    }
  }
  // Cross-check inclusion on Horizon, a second service. The RPC
  // that accepted the envelope could echo it back with a fabricated
  // success; Horizon agreeing on the hash, the success flag, the
  // exact envelope, and the result carrying the return value
  // hash is much harder to fake.
  const envelopeB64 = prepared.toEnvelope().toXdr("base64");
  let horizon = null;
  for (let attempt = 0; attempt < 15 && !horizon; attempt++) {
    const res = await fetch(
      `https://horizon-testnet.stellar.org/transactions/${expectedHash}`,
      { signal: AbortSignal.timeout(15000), redirect: "error" },
    );
    if (res.ok) horizon = await readJsonCapped(res, "Horizon transaction");
    else {
      await discardBody(res);
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
  if (!horizon || horizon.successful !== true || horizon.envelope_xdr !== envelopeB64) {
    throw new Error(`Horizon does not confirm transaction ${expectedHash}`);
  }
  // The return value this script acts on, the deployed contract
  // id and the final job and balance readings included, comes
  // out of the RPC transaction meta, so it is bound to the
  // Horizon answer before it is believed. The transaction
  // result must match byte for byte. Horizon no longer returns
  // the transaction meta itself, but the result it does return
  // carries the operation success hash, which is the hash of
  // the return value and contract events together; the RPC
  // return value and events must hash to exactly that value.
  // When a Horizon answer does carry the meta, it must match
  // the RPC meta byte for byte as well. Any missing piece
  // fails here rather than passing on the envelope alone.
  const rpcMeta =
    typeof result.resultMetaXdr === "string"
      ? result.resultMetaXdr
      : result.resultMetaXdr?.toXdr?.("base64");
  const rpcResult =
    typeof result.resultXdr === "string"
      ? result.resultXdr
      : result.resultXdr?.toXdr?.("base64");
  if (typeof horizon.result_xdr !== "string" || typeof rpcResult !== "string") {
    throw new Error(
      `Horizon or RPC answer for transaction ${expectedHash} carries no result to compare`,
    );
  }
  if (horizon.result_xdr !== rpcResult) {
    throw new Error(
      `refusing to believe return value: Horizon and RPC disagree on the result of transaction ${expectedHash}`,
    );
  }
  if (horizon.result_meta_xdr != null) {
    if (typeof horizon.result_meta_xdr !== "string" ||
        typeof rpcMeta !== "string" ||
        horizon.result_meta_xdr !== rpcMeta) {
      throw new Error(
        `refusing to believe return value: Horizon and RPC disagree on the result meta of transaction ${expectedHash}`,
      );
    }
  }
  let successHash = null;
  try {
    const horizonResult = xdr.TransactionResult.fromXdr(horizon.result_xdr, "base64");
    const opResult =
      horizonResult.result?.results?.[0]?.tr?.invokeHostFunctionResult;
    if (opResult?.type === "invokeHostFunctionSuccess") {
      successHash = Buffer.from(opResult.value?.value ?? opResult.value).toString("hex");
    }
  } catch {
    successHash = null;
  }
  const contractEvents =
    result.events?.contractEventsXdr?.[0] ??
    result.resultMetaXdr?.value?.sorobanMeta?.events;
  if (!successHash || !result.returnValue || !Array.isArray(contractEvents)) {
    throw new Error(
      `Horizon or RPC answer for transaction ${expectedHash} carries no return value hash to compare`,
    );
  }
  const preimageHash = Buffer.from(
    hash(
      new xdr.InvokeHostFunctionSuccessPreImage({
        returnValue: result.returnValue,
        events: contractEvents,
      }).toXdr(),
    ),
  ).toString("hex");
  if (preimageHash !== successHash) {
    throw new Error(
      `refusing to believe return value: it does not hash to the success hash Horizon reports for transaction ${expectedHash}`,
    );
  }
  return { hash: sent.hash, result };
}

async function buildTx(source, operation) {
  const account = await server.getAccount(source.publicKey());
  if (account.accountId() !== source.publicKey()) {
    throw new Error("refusing to build: RPC returned a different source account");
  }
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

// Read the wasm first: a missing or stale artifact should fail here,
// before any account is created, and the hash printed is the hash of
// the exact bytes that get uploaded.
const wasm = readFileSync(
  new URL("../target/wasm32v1-none/release/tahappay.wasm", import.meta.url),
);
if (wasm.length < 1000 || wasm.subarray(0, 4).toString("latin1") !== "\0asm") {
  throw new Error("tahappay.wasm does not look like a wasm module; rebuild it");
}
const wasmHashHex = Buffer.from(hash(wasm)).toString("hex");
console.log("WASM hash: ", wasmHashHex);
// The pin is a constant in this file, matching the README and the
// web page. There is no environment override: a variable that can
// replace the expected hash would let a stale or swapped artifact
// deploy under a check that looks like it passed.
const PINNED_WASM_HASH = "e5bf34861588e4b07af095490314549b49956f930a847aa00554adb13e36504f";
if (PINNED_WASM_HASH !== wasmHashHex) {
  throw new Error(
    `wasm hash ${wasmHashHex} != pinned ${PINNED_WASM_HASH}; rebuild with stellar contract build --locked`,
  );
}

console.log("Payer:     ", payer.publicKey());
console.log("Freelancer:", freelancer.publicKey());
await fundFromFriendbot(payer);
await fundFromFriendbot(freelancer);
for (const keypair of [payer, freelancer]) {
  const entry = await server.getAccountEntry(keypair.publicKey());
  const accountId = StrKey.encodeEd25519PublicKey(entry.accountId.ed25519.value);
  if (accountId !== keypair.publicKey() || BigInt(entry.balance) < 1_000_000_000n) {
    throw new Error(`friendbot account ${keypair.publicKey()} not funded as expected`);
  }
}
console.log("Both accounts funded from friendbot and visible on testnet.");

// Upload the contract code.
const uploadTx = await buildTx(
  payer,
  Operation.uploadContractWasm({ wasm }),
);
const { hash: uploadHash } = await send(uploadTx, [payer]);
const wasmHash = hash(wasm);
console.log("WASM uploaded:", uploadHash);

// Deploy one job: milestones of 3 and 7 XLM, one-hour review window,
// deadline tomorrow. The token is the native XLM contract.
const nativeToken = Address.fromString(NATIVE_TOKEN_ID);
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
      nativeToScVal(BigInt(deadline), { type: "u64" }),
    ],
  }),
);
const { hash: deployHash, result: deployResult } = await send(deployTx, [
  payer,
]);
const contractId = Address.fromScVal(deployResult.returnValue).toString();
// The contract id is determined by the deployer, the salt in the
// operation we built, and the network. Derive it locally and refuse
// to fund whatever address a hostile RPC claims was deployed.
{
  const preimage = deployTx.operations[0].func.createContractV2.contractIdPreimage;
  const networkId = hash(Buffer.from(PASSPHRASE));
  const derived = StrKey.encodeContract(
    hash(
      xdr.HashIdPreimage.envelopeTypeContractId(
        new xdr.HashIdPreimageContractId({ networkId, contractIdPreimage: preimage }),
      ).toXdr(),
    ),
  );
  if (derived !== contractId) {
    throw new Error(`deployed contract ${contractId} != locally derived ${derived}`);
  }
}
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
  proof("milestone one delivery"),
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
  proof("milestone two delivery"),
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
// The whole job is checked against the terms this demo deployed,
// not just the parties and amounts: the deadline and fund-by
// time it set, the review window, and the proof hash each
// milestone settled under, which must be the hash of the
// delivery text submitted above. A job that settled the right
// amounts under different terms or different deliveries is not
// the job this demo ran.
const deliveryHash = (text) =>
  createHash("sha256").update(text).digest("hex");
const proofHashOf = (milestone) =>
  Buffer.from(milestone.proof_hash ?? []).toString("hex");
if (
  job.payer !== payer.publicKey() ||
  job.freelancer !== freelancer.publicKey() ||
  job.token !== nativeToken.toString() ||
  BigInt(job.total) !== 100_000_000n ||
  job.funded !== true ||
  BigInt(job.deadline) !== BigInt(deadline) ||
  BigInt(job.fund_by) !== BigInt(deadline) ||
  BigInt(job.review_window) !== 3600n ||
  job.milestones.length !== 2 ||
  BigInt(job.milestones[0].amount) !== 30_000_000n ||
  BigInt(job.milestones[1].amount) !== 70_000_000n ||
  proofHashOf(job.milestones[0]) !== deliveryHash("milestone one delivery") ||
  proofHashOf(job.milestones[1]) !== deliveryHash("milestone two delivery")
) {
  throw new Error("final job fields do not match the demo terms");
}
const states = job.milestones.map((m) => Number(m.state));
if (states[0] !== 3 || states[1] !== 4) {
  throw new Error(`unexpected final milestone states: ${states.join(",")}`);
}
const contractBalance = await invoke(
  nativeToken.toString(),
  payer,
  [payer],
  "balance",
  new Address(contractId).toScVal(),
);
if (BigInt(contractBalance) !== 0n) {
  throw new Error(`contract balance not zero at the end: ${contractBalance}`);
}
console.log("\nMilestone 1 Released, milestone 2 Resolved, contract balance zero.");
console.log("\nFinal job state:");
// The job came from the RPC, so its printed form goes through
// the same cleaning as error text. JSON escaping already covers
// control characters; the bidi overrides it leaves alone are
// stripped here.
console.log(cleanForTerminal(
  JSON.stringify(job, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2),
));
console.log(
  `\nExplorer: https://stellar.expert/explorer/testnet/contract/${contractId}`,
);
console.log(`Web view: web/index.html?contract=${contractId}`);
