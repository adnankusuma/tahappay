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
    document.getElementById("result").textContent =
      "Could not load the bundled Stellar SDK, so job lookup is unavailable.";
    throw new Error("bundled Stellar SDK missing");
  }

  const RPC_URL = "https://soroban-testnet.stellar.org";
  // The wasm hash of the TahapPay contract this page knows how to
  // read, as published in the README. A look-alike contract that
  // returns a perfect job shape but runs different code is refused.
  const EXPECTED_WASM_HASH = "a79b31501a455421c5bc99a0aca4924da6546a094f7c26612434f43ed0f6d8d6";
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
    if (fundBy === null || fundBy <= 0 || fundBy > deadline) return null;
    if (!Array.isArray(job.milestones)) return null;
    if (job.milestones.length < 1 || job.milestones.length > 10) return null;
    let total = 0n;
    const milestones = [];
    const seenProofs = new Set();
    let earlierPending = false;
    let seenRefunded = false;
    for (const m of job.milestones) {
      if (!m || typeof m !== "object") return null;
      const amount = asAmount(m.amount);
      if (amount === null || amount <= 0n) return null;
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
        if (submittedAt >= deadline || submittedAt > nowSeconds + 300) return null;
        if (seenProofs.has(proof)) return null;
        seenProofs.add(proof);
      }
      if (!job.funded && stateName !== "Pending") return null;
      if (earlierPending && stateName !== "Pending" && stateName !== "Refunded") return null;
      if (seenRefunded && stateName !== "Refunded") return null;
      if (stateName === "Pending") earlierPending = true;
      if (stateName === "Refunded") seenRefunded = true;
      total += amount;
      milestones.push({ amount, state: STATE_NAMES[m.state], proof, submittedAt });
    }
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

  function el(tag, text, className) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    node.textContent = text;
    return node;
  }

  function render(rawJob, contractId, tokenBalance, tokenKind, ledger) {
    const job = validateJob(rawJob, contractId);
    if (!job) {
      throw new Error("that contract did not return a valid TahapPay job");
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
        (job.funded ? "funded" : "not funded yet") +
        " \u00b7 review window " + job.reviewWindow + " seconds" +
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
      headRow.append(el("th", label));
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
        el("td", m.submittedAt > 0
          ? new Date(m.submittedAt * 1000).toLocaleString()
          : "\u2014"),
      );
      body.append(row);
    });
    table.append(head, body);
    result.append(table);
  }

  function showError(text) {
    result.replaceChildren(el("p", text, "error"));
  }

  let lookupSeq = 0;
  async function lookup() {
    const seq = ++lookupSeq;
    const contractId = input.value.trim();
    if (!/^C[A-Z2-7]{55}$/.test(contractId)) {
      showError("That does not look like a contract id. It should start with C and be 56 characters.");
      return;
    }
    if (!StrKey.isValidContract(contractId)) {
      showError("That contract id fails its checksum. Check for a typo.");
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
      const executable = entries.entries[0]?.val?.contractData?.val?.instance?.executable;
      const wasmHash = executable?.wasmHash?.value
        ? [...executable.wasmHash.value]
            .map((b) => b.toString(16).padStart(2, "0"))
            .join("")
        : null;
      if (wasmHash !== EXPECTED_WASM_HASH) {
        const mismatch = new Error("code mismatch");
        mismatch.userMessage =
          "Refused: that contract runs different code than the published TahapPay contract.";
        throw mismatch;
      }
      const instanceLedger = entries.latestLedger;
      const contract = new Contract(contractId);
      const tx = new TransactionBuilder(new Account(SIM_SOURCE, "0"), {
        fee: BASE_FEE,
        networkPassphrase: Networks.TESTNET,
      })
        .addOperation(contract.call("get_job"))
        .setTimeout(30)
        .build();
      const sim = await server.simulateTransaction(tx);
      if (rpc.Api.isSimulationError(sim)) {
        throw new Error(sim.error);
      }
      if (seq !== lookupSeq) return;
      if (instanceLedger && sim.latestLedger &&
          Math.abs(sim.latestLedger - instanceLedger) > 2) {
        throw new Error("ledger moved during lookup; try again");
      }
      const rawJob = scValToNative(sim.result.retval);
      const checked = validateJob(rawJob, contractId);
      if (!checked) throw new Error("that contract did not return a valid TahapPay job");
      if (checked.token === contractId) throw new Error("token is the job contract itself");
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
      if (rpc.Api.isSimulationError(balanceSim)) {
        throw new Error("could not read the token balance");
      }
      const tokenBalance = asAmount(scValToNative(balanceSim.result.retval));
      if (tokenBalance === null || tokenBalance < 0n) {
        throw new Error("token balance unreadable");
      }
      const owed = checked.milestones
        .filter((m) => ["Pending", "Submitted", "Disputed"].includes(m.state))
        .reduce((sum, m) => sum + m.amount, 0n);
      if (checked.funded && tokenBalance < owed) {
        const short = new Error("balance short");
        short.userMessage =
          "Refused: the token balance is below what the open milestones owe.";
        throw short;
      }
      const tokenKey = xdr.LedgerKey.contractData(
        new xdr.LedgerKeyContractData({
          contract: Address.fromString(checked.token).toScAddress(),
          key: xdr.ScVal.scvLedgerKeyContractInstance(),
          durability: xdr.ContractDataDurability.persistent,
        }),
      );
      const tokenEntries = await server.getLedgerEntries(tokenKey);
      const tokenExe = tokenEntries.entries[0]?.val?.contractData?.val?.instance?.executable;
      const tokenKind = tokenExe?.type === "contractExecutableStellarAsset"
        ? "a Stellar Asset Contract"
        : "a custom wasm token, which can report any balance it likes";
      if (seq !== lookupSeq) return;
      render(rawJob, contractId, tokenBalance, tokenKind, sim.latestLedger);
    } catch (err) {
      if (seq !== lookupSeq) return;
      console.error(err);
      showError(err.userMessage ??
        "Could not read that job. Check the contract id and try again.");
    } finally {
      if (seq === lookupSeq) {
        button.disabled = false;
        input.disabled = false;
      }
    }
  }

  button.addEventListener("click", lookup);
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") lookup();
  });

  window.__tahapPayReady = true;
  clearTimeout(window.__tahapPayLoadTimer);
  if (result.textContent.includes("Could not load the Stellar SDK")) {
    result.replaceChildren();
  }

  // Allow links like index.html?contract=C... from the demo output.
  const fromUrl = new URLSearchParams(location.search).get("contract");
  if (fromUrl) {
    input.value = fromUrl;
    lookup();
  }
