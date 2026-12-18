  const {
    rpc,
    Contract,
    TransactionBuilder,
    Networks,
    BASE_FEE,
    Account,
    Address,
    StrKey,
    xdr,
    scValToNative,
  } = window.StellarSdk ?? {};
  if (!rpc) {
    clearTimeout(window.__tahapPayLoadTimer);
    document.getElementById("result").textContent =
      "Could not load the bundled Stellar SDK, so job lookup is unavailable.";
    throw new Error("bundled Stellar SDK missing");
  }

  const RPC_URL = "https://soroban-testnet.stellar.org";
  // The wasm hash of the TahapPay contract this page knows how to
  // read, as published in the README. A look-alike contract that
  // returns a perfect job shape but runs different code is refused.
  const EXPECTED_WASM_HASH = "8a8c6a0cdeb282864747287fd3345eabfacae6193f93791a20ad74aec65a3f66";
  // A well-known unfunded account works as the simulation source; the
  // call is read-only and never submitted.
  const SIM_SOURCE = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
  const STATE_NAMES = ["Pending", "Submitted", "Disputed", "Released", "Resolved", "Refunded"];

  const input = document.getElementById("contract-id");
  const button = document.getElementById("lookup-button");
  const result = document.getElementById("result");

  // The contract being read is not trusted. A look-alike contract
  // can return anything from get_job, so the whole shape is checked
  // against what a real TahapPay job can contain before a single
  // value is rendered. Anything off is an error, not a job.
  const ADDRESS_RE = /^[GC][A-Z2-7]{55}$/;
  const CONTRACT_RE = /^C[A-Z2-7]{55}$/;
  // The all-zero account and contract addresses. The payer signed
  // the job terms at deployment and the token had to be a deployed
  // contract, so neither can be the zero address in a real job.
  const ZERO_ACCOUNT = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
  const ZERO_CONTRACT = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";
  // Milestone amounts are i128 values on chain, so nothing a real
  // job returns can pass this bound.
  const I128_MAX = (1n << 127n) - 1n;

  function asAmount(value) {
    if (typeof value === "bigint") return value;
    if (typeof value === "number" && Number.isSafeInteger(value)) return BigInt(value);
    if (typeof value === "string" && value.length <= 39 && /^\d+$/.test(value)) return BigInt(value);
    return null;
  }

  function asCount(value) {
    const amount = asAmount(value);
    return amount !== null && amount <= BigInt(Number.MAX_SAFE_INTEGER)
      ? Number(amount)
      : null;
  }

  function proofHex(bytes) {
    if (!Array.isArray(bytes) && !(bytes instanceof Uint8Array)) return null;
    if (bytes.length !== 32) return null;
    const list = [...bytes];
    if (!list.every((b) => Number.isInteger(b) && b >= 0 && b <= 255)) return null;
    const hex = list.map((b) => b.toString(16).padStart(2, "0")).join("");
    return /^0+$/.test(hex) ? "\u2014" : hex;
  }

  function validateJob(job, contractId) {
    if (!job || typeof job !== "object") return null;
    if (!ADDRESS_RE.test(String(job.payer))) return null;
    if (!ADDRESS_RE.test(String(job.freelancer))) return null;
    if (String(job.payer) === String(job.freelancer)) return null;
    if (String(job.payer) === ZERO_ACCOUNT || String(job.payer) === ZERO_CONTRACT) return null;
    if (String(job.token) === ZERO_CONTRACT) return null;
    if (!CONTRACT_RE.test(String(job.token))) return null;
    if (!StrKey.isValidEd25519PublicKey(String(job.payer)) &&
        !StrKey.isValidContract(String(job.payer))) return null;
    if (!StrKey.isValidEd25519PublicKey(String(job.freelancer)) &&
        !StrKey.isValidContract(String(job.freelancer))) return null;
    if (!StrKey.isValidContract(String(job.token))) return null;
    if (String(job.token) === String(job.payer) ||
        String(job.token) === String(job.freelancer)) return null;
    if (contractId && [job.payer, job.freelancer, job.token]
        .some((a) => String(a) === contractId)) return null;
    if (typeof job.funded !== "boolean") return null;
    const reviewWindow = asCount(job.review_window);
    if (reviewWindow === null || reviewWindow < 3600 || reviewWindow > 30 * 24 * 3600) return null;
    const deadline = asCount(job.deadline);
    const nowSeconds = Math.floor(Date.now() / 1000);
    if (deadline === null || deadline <= 0 ||
        deadline > nowSeconds + 5 * 365 * 24 * 3600 + 86400) return null;
    const fundBy = asCount(job.fund_by);
    // The deadline is at most five years after creation, so a
    // fund-by or submission time at or below five years before the
    // deadline predates anything the contract can have produced.
    const earliest = deadline - 5 * 365 * 24 * 3600;
    if (fundBy === null || fundBy <= earliest || fundBy > deadline) return null;
    if (!Array.isArray(job.milestones)) return null;
    if (job.milestones.length < 1 || job.milestones.length > 10) return null;
    let total = 0n;
    const milestones = [];
    const seenProofs = new Set();
    let earlierPending = false;
    let seenRefunded = false;
    let lastSubmittedAt = 0;
    for (const m of job.milestones) {
      if (!m || typeof m !== "object") return null;
      const amount = asAmount(m.amount);
      if (amount === null || amount <= 0n || amount > I128_MAX) return null;
      if (!Number.isInteger(m.state) || !STATE_NAMES[m.state]) return null;
      const proof = proofHex(m.proof_hash);
      if (proof === null) return null;
      const submittedAt = asCount(m.submitted_at);
      if (submittedAt === null || submittedAt < 0) return null;
      // State invariants a real TahapPay job always satisfies.
      const stateName = STATE_NAMES[m.state];
      if (stateName === "Pending" || stateName === "Refunded") {
        if (proof !== "\u2014" || submittedAt !== 0) return null;
      } else {
        if (proof === "\u2014" || submittedAt === 0) return null;
        if (submittedAt <= earliest || submittedAt >= deadline ||
            submittedAt > nowSeconds + 300) return null;
        // Milestones are delivered in order, so submission times
        // never go backwards along the list.
        if (submittedAt < lastSubmittedAt) return null;
        lastSubmittedAt = submittedAt;
        if (seenProofs.has(proof)) return null;
        seenProofs.add(proof);
      }
      if (!job.funded && stateName !== "Pending") return null;
      // Nothing after a pending milestone can have moved: delivery
      // is in order, and cancel and reclaim refund every pending
      // milestone in the same call, so a refunded milestone after
      // a pending one cannot occur either.
      if (earlierPending && stateName !== "Pending") return null;
      if (seenRefunded && stateName !== "Refunded") return null;
      if (stateName === "Pending") earlierPending = true;
      if (stateName === "Refunded") seenRefunded = true;
      total += amount;
      milestones.push({ amount, state: STATE_NAMES[m.state], proof, submittedAt });
    }
    if (total > I128_MAX) return null;
    if (asAmount(job.total) !== total) return null;
    return {
      payer: String(job.payer),
      freelancer: String(job.freelancer),
      token: String(job.token),
      total,
      funded: job.funded,
      reviewWindow,
      deadline,
      fundBy,
      milestones,
    };
  }

  // Amounts are shown in the token base units exactly as stored.
  // The page does not guess a symbol or decimal count for the token,
  // and BigInt keeps very large amounts exact.
  function units(value) {
    return value.toLocaleString("en-US") + " base units";
  }

  function humanWindow(seconds) {
    const days = Math.floor(seconds / 86400);
    const hours = Math.floor((seconds % 86400) / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const rest = seconds % 60;
    const parts = [];
    if (days) parts.push(days + (days === 1 ? " day" : " days"));
    if (hours) parts.push(hours + (hours === 1 ? " hour" : " hours"));
    if (minutes) parts.push(minutes + (minutes === 1 ? " minute" : " minutes"));
    if (rest || parts.length === 0) parts.push(rest + (rest === 1 ? " second" : " seconds"));
    return parts.join(" ");
  }

  function el(tag, text, className) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    node.textContent = text;
    return node;
  }

  function submittedCell(m, reviewWindow) {
    if (m.submittedAt <= 0) return el("td", "\u2014");
    const cell = el("td", new Date(m.submittedAt * 1000).toLocaleString());
    if (m.state === "Submitted") {
      cell.append(
        document.createElement("br"),
        "review window ends " +
          new Date((m.submittedAt + reviewWindow) * 1000).toLocaleString(),
      );
    }
    return cell;
  }

  function render(rawJob, contractId, tokenBalance, tokenKind, ledger) {
    const job = validateJob(rawJob, contractId);
    if (!job) {
      throw refused("Refused: that contract did not return a valid TahapPay job.");
    }
    result.replaceChildren();
    const summary = document.createElement("p");
    summary.append(
      "Contract ", el("span", contractId, "mono"),
      document.createElement("br"),
      "Payer ", el("span", job.payer, "mono"),
      document.createElement("br"),
      "Freelancer ", el("span", job.freelancer, "mono"),
      document.createElement("br"),
      "Token ", el("span", job.token, "mono"),
      document.createElement("br"),
      "Total " + units(job.total) + " \u00b7 " +
        (job.funded
          ? "funded"
          : Math.floor(Date.now() / 1000) >= job.fundBy
            ? "not funded, and the fund-by time has passed, so funding has closed"
            : "not funded yet") +
        " \u00b7 review window " + humanWindow(job.reviewWindow) +
        " (" + job.reviewWindow + " seconds)" +
        " \u00b7 fund by " + new Date(job.fundBy * 1000).toLocaleString() +
        " \u00b7 deadline " + new Date(job.deadline * 1000).toLocaleString() +
        " (your local time)", 
      document.createElement("br"),
      "The RPC reports contract code matching the published TahapPay wasm hash" +
        (ledger ? " at ledger " + ledger : "") + ". " +
        "The token is " + tokenKind + " and its contract reports a balance of " +
        units(tokenBalance) + ". " +
        "Before starting work, check the contract id, the token id, " +
        "and the funded flag against what was agreed.",
    );
    result.append(summary);

    const table = document.createElement("table");
    const head = document.createElement("thead");
    const headRow = document.createElement("tr");
    for (const label of ["#", "Amount", "State", "Proof hash", "Submitted"]) {
      const cell = el("th", label);
      cell.scope = "col";
      headRow.append(cell);
    }
    head.append(headRow);
    const body = document.createElement("tbody");
    job.milestones.forEach((m, i) => {
      const row = document.createElement("tr");
      row.append(
        el("td", String(i + 1)),
        el("td", units(m.amount)),
        el("td", m.state, "state " + m.state.toLowerCase()),
        el("td", m.proof, "mono"),
        submittedCell(m, job.reviewWindow),
      );
      body.append(row);
    });
    table.append(head, body);
    result.append(table);
  }

  function showError(text) {
    result.replaceChildren(el("p", text, "error"));
  }

  // Errors the reader should see exactly as written. Anything
  // without a userMessage falls back to the generic advice in the
  // catch block, which is only right for failures this page cannot
  // classify, such as the RPC being unreachable.
  function refused(message) {
    const err = new Error(message);
    err.userMessage = message;
    return err;
  }

  function ledgerMoved() {
    return refused(
      "The ledger moved during that lookup, so the readings may not " +
      "agree with each other. Try again.",
    );
  }

  // Every reading in one lookup must come from about the same
  // ledger as the job itself. A job read at one ledger and a
  // balance read several ledgers later can pair a funded job with
  // a balance from before the funding, or the reverse. Missing or
  // non-integer ledger numbers fail the same way: a comparison
  // against NaN would pass on exactly the garbage this catches.
  function checkLedger(ledger, reference) {
    if (!Number.isSafeInteger(ledger) || !Number.isSafeInteger(reference) ||
        Math.abs(ledger - reference) > 2) {
      throw ledgerMoved();
    }
  }

  // The instance entry the RPC returns must be the entry that was
  // asked for, key for key, before its executable is trusted. A
  // reply carrying some other contract entry proves nothing about
  // the contract being looked up.
  function instanceExecutable(entries, requestedKey) {
    const entry = entries?.entries?.length === 1 ? entries.entries[0] : null;
    if (!entry || entry.key?.toXdr?.("base64") !== requestedKey.toXdr("base64")) {
      return null;
    }
    return entry.val?.contractData?.val?.instance?.executable ?? null;
  }

  let lookupSeq = 0;
  async function lookup() {
    const seq = ++lookupSeq;
    const contractId = input.value.trim();
    if (!/^C[A-Z2-7]{55}$/.test(contractId)) {
      showError("That does not look like a contract id. It should start with C and be 56 characters.");
      input.focus();
      return;
    }
    if (!StrKey.isValidContract(contractId)) {
      showError("That contract id fails its checksum. Check for a typo.");
      input.focus();
      return;
    }
    button.disabled = true;
    input.disabled = true;
    result.replaceChildren(el("p", "Reading from testnet\u2026"));
    try {
      const server = new rpc.Server(RPC_URL, { timeout: 15000 });
      const instanceKey = xdr.LedgerKey.contractData(
        new xdr.LedgerKeyContractData({
          contract: Address.fromString(contractId).toScAddress(),
          key: xdr.ScVal.scvLedgerKeyContractInstance(),
          durability: xdr.ContractDataDurability.persistent,
        }),
      );
      const entries = await server.getLedgerEntries(instanceKey);
      const entryCount = entries?.entries?.length;
      if (entryCount === 0) {
        throw refused(
          "That contract was not found on testnet, or its storage " +
          "has archived and needs a restore before it can be read.",
        );
      }
      if (entryCount !== 1) {
        throw refused(
          "The RPC returned an unexpected reply for that contract. Try again.",
        );
      }
      const executable = instanceExecutable(entries, instanceKey);
      if (!executable) {
        throw refused(
          "The RPC returned an unexpected reply for that contract. Try again.",
        );
      }
      const wasmHash = executable?.type === "contractExecutableWasm" &&
          executable.wasmHash?.value?.length === 32
        ? [...executable.wasmHash.value]
            .map((b) => b.toString(16).padStart(2, "0"))
            .join("")
        : null;
      if (wasmHash !== EXPECTED_WASM_HASH) {
        throw refused(
          "Refused: that contract runs different code than the published TahapPay contract.",
        );
      }
      const instanceLedger = entries.latestLedger;
      const readJob = async () => {
        const tx = new TransactionBuilder(new Account(SIM_SOURCE, "0"), {
          fee: BASE_FEE,
          networkPassphrase: Networks.TESTNET,
        })
          .addOperation(new Contract(contractId).call("get_job"))
          .setTimeout(30)
          .build();
        return server.simulateTransaction(tx);
      };
      const sim = await readJob();
      if (rpc.Api.isSimulationError(sim)) {
        throw new Error(sim.error);
      }
      if (seq !== lookupSeq) return;
      checkLedger(instanceLedger, sim.latestLedger);
      const rawJob = scValToNative(sim.result.retval);
      const checked = validateJob(rawJob, contractId);
      if (!checked) {
        throw refused("Refused: that contract did not return a valid TahapPay job.");
      }
      const balanceTx = new TransactionBuilder(new Account(SIM_SOURCE, "0"), {
        fee: BASE_FEE,
        networkPassphrase: Networks.TESTNET,
      })
        .addOperation(
          new Contract(checked.token).call(
            "balance",
            new Address(contractId).toScVal(),
          ),
        )
        .setTimeout(30)
        .build();
      const balanceSim = await server.simulateTransaction(balanceTx);
      if (seq !== lookupSeq) return;
      checkLedger(balanceSim.latestLedger, sim.latestLedger);
      if (rpc.Api.isSimulationError(balanceSim)) {
        throw refused(
          "Refused: the token balance could not be read, so the escrow cannot be checked.",
        );
      }
      const tokenBalance = asAmount(scValToNative(balanceSim.result.retval));
      if (tokenBalance === null || tokenBalance < 0n || tokenBalance > I128_MAX) {
        throw refused(
          "Refused: the token balance could not be read, so the escrow cannot be checked.",
        );
      }
      const owed = checked.milestones
        .filter((m) => ["Pending", "Submitted", "Disputed"].includes(m.state))
        .reduce((sum, m) => sum + m.amount, 0n);
      if (checked.funded && tokenBalance < owed &&
          balanceSim.latestLedger < sim.latestLedger) {
        // The balance was read at an earlier ledger than the job,
        // so it can predate the funding or a payout the job read
        // already reflects. That pairing cannot prove the escrow
        // is short; ask for a fresh lookup instead of refusing.
        throw ledgerMoved();
      }
      if (checked.funded && tokenBalance < owed) {
        // A payout landing between the job read and the balance
        // read, inside the ledger tolerance above, pairs the older
        // open milestones with the newer lower balance. That is a
        // race on a healthy job, not an underfunded escrow, so the
        // job is read once more and only a balance still short
        // against unchanged milestone states is refused as short.
        const again = await readJob();
        if (seq !== lookupSeq) return;
        checkLedger(again.latestLedger, balanceSim.latestLedger);
        if (rpc.Api.isSimulationError(again)) throw ledgerMoved();
        const rechecked = validateJob(scValToNative(again.result.retval), contractId);
        const sameStates = rechecked && rechecked.funded === checked.funded &&
          rechecked.milestones.length === checked.milestones.length &&
          rechecked.milestones.every((m, i) => m.state === checked.milestones[i].state);
        if (!sameStates) throw ledgerMoved();
        throw refused(
          "Refused: the token balance is below what the open milestones owe.",
        );
      }
      const tokenKey = xdr.LedgerKey.contractData(
        new xdr.LedgerKeyContractData({
          contract: Address.fromString(checked.token).toScAddress(),
          key: xdr.ScVal.scvLedgerKeyContractInstance(),
          durability: xdr.ContractDataDurability.persistent,
        }),
      );
      const tokenEntries = await server.getLedgerEntries(tokenKey);
      if (seq !== lookupSeq) return;
      checkLedger(tokenEntries.latestLedger, sim.latestLedger);
      const tokenExe = instanceExecutable(tokenEntries, tokenKey);
      // Three cases, named as they are. Anything else, a missing
      // instance entry or an executable kind this page does not
      // know, is refused rather than labelled as a custom token by
      // default.
      let tokenKind;
      if (tokenExe?.type === "contractExecutableStellarAsset") {
        tokenKind = "a Stellar Asset Contract";
      } else if (tokenExe?.type === "contractExecutableWasm" &&
          tokenExe.wasmHash?.value?.length === 32) {
        tokenKind = "a custom wasm token, which can report any balance it likes";
      } else {
        throw refused(
          "Refused: the token contract could not be identified, so its " +
          "balance cannot be trusted. Try again.",
        );
      }
      render(rawJob, contractId, tokenBalance, tokenKind, instanceLedger);
    } catch (err) {
      if (seq !== lookupSeq) return;
      console.error(err);
      showError(err.userMessage ??
        "Could not read that job. The connection or the RPC service " +
        "may have failed; check your connection and try again. " +
        "If it keeps failing, check the contract id as well.");
    } finally {
      if (seq === lookupSeq) {
        button.disabled = false;
        input.disabled = false;
        // Only take focus back when nothing else holds it. The
        // reader may have moved on to another control or selected
        // text while the lookup ran, and that is theirs to keep.
        if (!document.activeElement || document.activeElement === document.body) {
          input.focus();
        }
      }
    }
  }

  button.addEventListener("click", lookup);
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") lookup();
  });

  // The page is ready: stop the boot timer that would otherwise
  // report that the scripts never finished loading. On a slow load
  // the timer may already have fired; its message does not stay on
  // screen once the page works. The button ships disabled in the
  // HTML so it cannot be pressed before this script attaches, and
  // is enabled here.
  clearTimeout(window.__tahapPayLoadTimer);
  if (result.textContent.includes("have not finished loading yet")) {
    result.replaceChildren();
  }
  button.disabled = false;

  // Allow links like index.html?contract=C... from the demo output.
  const fromUrl = new URLSearchParams(location.search).get("contract");
  if (fromUrl) {
    input.value = fromUrl;
    lookup();
  }
