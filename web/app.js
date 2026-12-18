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
    hash,
  } = window.StellarSdk ?? {};
  const input = document.getElementById("contract-id");
  const button = document.getElementById("lookup-button");
  const result = document.getElementById("result");
  const PREFILLED_ID = input.value.trim().toUpperCase();
  const RPC_URL = "https://soroban-testnet.stellar.org";

  // Every export this page uses has to be there, not just rpc. A
  // bundle that loads halfway would otherwise fail inside a
  // lookup with a message about the connection, and the button
  // would look ready when it is not. The shapes are checked as
  // far as the page relies on them: Account is constructed for
  // every simulation and handed to TransactionBuilder, which
  // reads the account id and sequence back off it, and the
  // archived-storage check builds a LedgerKeyContractData and
  // serializes the LedgerKey around it, and the ledger header
  // hash check hashes header bytes. A constructor that
  // exists but cannot be called, or an instance missing those
  // methods, is the same half-loaded bundle, so both are probed
  // here while the button is still disabled.
  function sdkShapesUsable() {
    try {
      if (typeof Account?.prototype?.accountId !== "function" ||
          typeof Account?.prototype?.sequenceNumber !== "function" ||
          typeof Account?.prototype?.incrementSequenceNumber !== "function") {
        return false;
      }
      const probeAccount = new Account(
        "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF", "0");
      if (probeAccount.accountId() !==
            "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF" ||
          probeAccount.sequenceNumber() !== "0") {
        return false;
      }
      // TransactionBuilder increments the source account sequence
      // when it builds, so the increment has to actually move
      // the number, not just exist as a function.
      probeAccount.incrementSequenceNumber();
      if (probeAccount.sequenceNumber() !== "1") {
        return false;
      }
      if (typeof xdr?.LedgerKey?.prototype?.toXdr !== "function") {
        return false;
      }
      const probeKey = xdr.LedgerKey.contractData(
        new xdr.LedgerKeyContractData({
          contract: Address.fromString(
            "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4",
          ).toScAddress(),
          key: xdr.ScVal.scvLedgerKeyContractInstance(),
          durability: xdr.ContractDataDurability.persistent,
        }),
      );
      // The exact serialized key for the zero contract instance,
      // as the pinned bundle produces it. A bundle that
      // serializes some other key would ask the RPC about the
      // wrong entry while looking healthy.
      if (probeKey?.toXdr?.("base64") !==
          "AAAABgAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABQAAAAB") {
        return false;
      }
      // The empty-input SHA-256 digest, as the pinned bundle
      // produces it. A hash function that answers anything else
      // would wave through a ledger header that does not match
      // the record carrying it.
      if (typeof hash !== "function" ||
          [...hash(new Uint8Array(0))]
            .map((b) => b.toString(16).padStart(2, "0")).join("") !==
          "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855") {
        return false;
      }
      // The lookup bounds every RPC answer through the client
      // defaults on the server object, the same defaults the
      // JavaScript demo sets: no redirects, and a size cap the
      // client enforces while the answer arrives. A bundle whose
      // server carries no such defaults, or does not keep the
      // values set on them, cannot bound its answers, so it is
      // the same half-loaded bundle as one missing an export.
      const probeServer = new rpc.Server(RPC_URL, { timeout: 15000 });
      if (!probeServer.httpClient?.defaults ||
          typeof probeServer.httpClient.defaults !== "object") {
        return false;
      }
      probeServer.httpClient.defaults.maxRedirects = 0;
      probeServer.httpClient.defaults.maxContentLength = 1_000_000;
      return probeServer.httpClient.defaults.maxRedirects === 0 &&
        probeServer.httpClient.defaults.maxContentLength === 1_000_000;
    } catch {
      return false;
    }
  }
  const sdkReady = [rpc, Contract, TransactionBuilder, Networks, BASE_FEE,
    Account, Address, StrKey, xdr, scValToNative, hash]
    .every((value) => value !== undefined && value !== null) &&
    typeof rpc?.Server === "function" &&
    typeof rpc?.Api?.isSimulationError === "function" &&
    typeof rpc?.Api?.isSimulationRestore === "function" &&
    typeof rpc?.Server?.prototype?.getLedgerEntries === "function" &&
    typeof rpc?.Server?.prototype?.simulateTransaction === "function" &&
    typeof Contract === "function" &&
    typeof Contract?.prototype?.call === "function" &&
    typeof TransactionBuilder === "function" &&
    typeof TransactionBuilder?.prototype?.addOperation === "function" &&
    typeof TransactionBuilder?.prototype?.setTimeout === "function" &&
    typeof TransactionBuilder?.prototype?.build === "function" &&
    typeof Account === "function" &&
    typeof scValToNative === "function" &&
    typeof BASE_FEE === "string" && /^[1-9]\d*$/.test(BASE_FEE) &&
    Networks?.TESTNET === "Test SDF Network ; September 2015" &&
    typeof Address === "function" &&
    typeof Address?.fromString === "function" &&
    typeof Address?.prototype?.toScAddress === "function" &&
    typeof Address?.prototype?.toScVal === "function" &&
    typeof StrKey?.isValidEd25519PublicKey === "function" &&
    typeof StrKey?.isValidContract === "function" &&
    typeof xdr?.LedgerKey?.contractData === "function" &&
    typeof xdr?.LedgerKeyContractData === "function" &&
    typeof xdr?.LedgerKey?.prototype?.toXdr === "function" &&
    typeof xdr?.ScVal?.scvLedgerKeyContractInstance === "function" &&
    typeof xdr?.LedgerHeader?.fromXdr === "function" &&
    typeof hash === "function" &&
    // The exact durability this page asks for, name and value. A
    // look-alike carrying some other value would read a different
    // storage class than the one the instance entry lives in.
    xdr?.ContractDataDurability?.persistent?.name === "persistent" &&
    xdr?.ContractDataDurability?.persistent?.value === 1 &&
    sdkShapesUsable();
  if (!sdkReady) {
    clearTimeout(window.__tahapPayLoadTimer);
    result.textContent =
      "Could not load the bundled Stellar SDK, so job lookup is unavailable.";
    button.disabled = true;
    throw new Error("bundled Stellar SDK missing");
  }

  // The latest ledger sequence and close time are read from
  // Horizon, not from the RPC getLatestLedger call. That reply
  // carries the whole ledger metadata and can run past a
  // megabyte on a busy ledger, all to read two numbers. The
  // Horizon ledgers record carrying the same sequence and close
  // time is a few kilobytes, and the read below caps it well
  // under the metadata reply it replaces.
  const HORIZON_LEDGER_URL =
    "https://horizon-testnet.stellar.org/ledgers?order=desc&limit=1";
  const HORIZON_LEDGER_MAX_BYTES = 65536;
  // The wasm hash of the TahapPay contract this page knows how to
  // read, as published in the README. A look-alike contract that
  // returns a perfect job shape but runs different code is refused.
  const EXPECTED_WASM_HASH = "e5bf34861588e4b07af095490314549b49956f930a847aa00554adb13e36504f";
  // A well-known unfunded account works as the simulation source; the
  // call is read-only and never submitted.
  const SIM_SOURCE = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
  const STATE_NAMES = ["Pending", "Submitted", "Disputed", "Released", "Resolved", "Refunded"];

  // The contract being read is not trusted. A look-alike contract
  // can return anything from get_job, so the whole shape is checked
  // against what a real TahapPay job can contain before a single
  // value is rendered. Anything off is an error, not a job.
  const ADDRESS_RE = /^[GC][A-Z2-7]{55}$/;
  const CONTRACT_RE = /^C[A-Z2-7]{55}$/;
  // The all-zero account and contract addresses. The constructor
  // refuses them in every position, payer, freelancer, and token,
  // so none of them can appear in a real job.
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

  // Time verdicts come from the ledger close time Horizon
  // reports, not from the reader clock. A reader clock set wrong
  // must not refuse a real job or call funding closed early. When
  // Horizon gives no usable ledger time, the bounds below loosen
  // and the page says the verdicts rest on the reader clock.
  function validateJob(job, contractId, ledgerTime) {
    if (!job || typeof job !== "object") return null;
    if (!ADDRESS_RE.test(String(job.payer))) return null;
    if (!ADDRESS_RE.test(String(job.freelancer))) return null;
    if (String(job.payer) === String(job.freelancer)) return null;
    if (String(job.payer) === ZERO_ACCOUNT || String(job.payer) === ZERO_CONTRACT) return null;
    if (String(job.freelancer) === ZERO_ACCOUNT ||
        String(job.freelancer) === ZERO_CONTRACT) return null;
    if (String(job.token) === ZERO_ACCOUNT ||
        String(job.token) === ZERO_CONTRACT) return null;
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
    const readerNow = Math.floor(Date.now() / 1000);
    // The deadline is at most five years after creation, and the
    // job exists at the ledger being read, so against ledger time
    // the bound is five years plus the same minute of slack the
    // submitted-at bound gets, because the ledger time read here
    // can sit a couple of ledgers either side of the job read.
    // Against a reader clock it loosens by a year, because that
    // clock may simply be wrong.
    const deadlineBound = ledgerTime !== null && ledgerTime !== undefined
      ? ledgerTime + 5 * 365 * 24 * 3600 + 60
      : readerNow + 5 * 365 * 24 * 3600 + 366 * 86400;
    // No real job predates Stellar itself. The same absolute
    // floor the ledger close time check uses applies to every
    // time in the job, so a look-alike cannot park its times
    // near the epoch and pass the relative bounds below.
    if (deadline === null || deadline <= 1_400_000_000 ||
        deadline > deadlineBound) return null;
    const fundBy = asCount(job.fund_by);
    // The deadline is at most five years after creation, so five
    // years before the deadline is at or before creation. The
    // fund-by time sits strictly after creation, so it must clear
    // that bound strictly. A submission can land in the creation
    // second itself, when the deadline is exactly five years out,
    // so equality is allowed there and only below is refused.
    const earliest = deadline - 5 * 365 * 24 * 3600;
    if (fundBy === null || fundBy <= 1_400_000_000 ||
        fundBy <= earliest || fundBy > deadline) return null;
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
        // A submission cannot be stamped after the ledger that
        // holds it. The ledger time read here can sit a couple of
        // ledgers either side of the job read, so a minute of
        // slack covers that gap without trusting the reader clock.
        // With no ledger time the bound loosens to a year past the
        // reader clock for the same reason as the deadline bound.
        const submittedBound = ledgerTime !== null && ledgerTime !== undefined
          ? ledgerTime + 60
          : readerNow + 366 * 86400;
        if (submittedAt <= 1_400_000_000 || submittedAt < earliest ||
            submittedAt >= deadline || submittedAt > submittedBound) return null;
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

  function submittedCell(m, reviewWindow, now, byReaderClock) {
    if (m.submittedAt <= 0) return el("td", "\u2014");
    const cell = el("td", new Date(m.submittedAt * 1000).toLocaleString());
    if (m.state === "Submitted") {
      const ends = m.submittedAt + reviewWindow;
      cell.append(
        document.createElement("br"),
        "review window ends " +
          new Date(ends * 1000).toLocaleString() +
          (now >= ends
            ? "; the window has ended" +
              (byReaderClock ? " by your clock" : "") +
              ", so the freelancer can claim now and a dispute " +
              "is too late"
            : ""),
      );
    }
    return cell;
  }

  function render(rawJob, contractId, tokenBalance, tokenKind, ledger, ledgerTime) {
    const job = validateJob(rawJob, contractId, ledgerTime);
    if (!job) {
      throw refused("Refused: that contract did not return a valid TahapPay job.");
    }
    result.replaceChildren();
    const byReaderClock = ledgerTime === null || ledgerTime === undefined;
    const now = byReaderClock ? Math.floor(Date.now() / 1000) : ledgerTime;
    const deadlinePassed = now >= job.deadline;
    const pendingLeft = job.milestones.some((m) => m.state === "Pending");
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
          : (ledgerTime ?? Math.floor(Date.now() / 1000)) >= job.fundBy
            ? "not funded, and the fund-by time has passed" +
              (ledgerTime === null || ledgerTime === undefined
                ? " by your clock"
                : "") +
              ", so funding has closed"
            : "not funded yet") +
        " \u00b7 review window " + humanWindow(job.reviewWindow) +
        " (" + job.reviewWindow + " seconds)" +
        " \u00b7 fund by " + new Date(job.fundBy * 1000).toLocaleString() +
        " \u00b7 deadline " + new Date(job.deadline * 1000).toLocaleString() +
        " (your local time)" +
        (deadlinePassed
          ? ". The deadline has passed" +
            (byReaderClock ? " by your clock" : "") +
            (job.funded && pendingLeft
              ? ": milestones never submitted can be reclaimed by " +
                "the payer, and no new delivery can be submitted, " +
                "so do not start work on a pending milestone"
              : ": no new delivery can be submitted")
          : "") +
        (byReaderClock
          ? ""
          : ". Ledger close time " +
            new Date(ledgerTime * 1000).toLocaleString() +
            " (your local time)"),
      document.createElement("br"),
      "The RPC reports contract code matching the published TahapPay wasm hash" +
        (ledger ? " at ledger " + ledger : "") + ". " +
        (ledgerTime === null || ledgerTime === undefined
          ? "No usable ledger close time was read from Horizon, so the " +
            "time checks on this page rest on your clock. "
          : "The time checks on this page use the ledger close " +
            "time Horizon reports, not your clock. ") +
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
        submittedCell(m, job.reviewWindow, now, byReaderClock),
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

  // A simulation that answers with a restore preamble means the
  // storage it touched has archived. The return value beside it
  // is not a reading of a live job, so it is refused as archived
  // rather than rendered or mistaken for a plain failure.
  function archived() {
    return refused(
      "Part of that job has archived on chain and needs a restore " +
      "before it can be read.",
    );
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

  // The close time out of a Horizon ledgers record, or null
  // when the record carries nothing usable. The header inside
  // the record must hash to the hash the record claims, name
  // the same sequence the record claims, and carry the same
  // close time the record claims in closed_at, or the close
  // time could belong to some other ledger than the readings
  // it is checked against. That agreement is internal
  // consistency, not proof Horizon is honest; the caller ties
  // the sequence to the job simulation reading, and the page
  // words the result as Horizon's report. A time that cannot
  // be a real ledger close is not usable either: near zero,
  // before Stellar existed, in milliseconds instead of
  // seconds, or far ahead of the reader clock. Those fall
  // back to the labelled reader-clock checks instead of
  // driving the time verdicts. The far-future margin is five
  // years: with the sequence, the header hash, and closed_at
  // all agreeing, a close time well ahead of the reader clock
  // says more about that clock being set far behind than
  // about the record, and a year of margin refused real jobs
  // on such a clock. Five years still throws away the
  // millisecond-scale garbage, which lands tens of thousands
  // of years out.
  function ledgerCloseTime(record) {
    try {
      if (!Number.isSafeInteger(record?.sequence)) return null;
      if (typeof record.header_xdr !== "string" ||
          record.header_xdr.length > 8192 ||
          record.header_xdr.length % 4 !== 0 ||
          !/^[A-Za-z0-9+/]+={0,2}$/.test(record.header_xdr)) {
        return null;
      }
      if (typeof record.hash !== "string" ||
          !/^[0-9a-f]{64}$/.test(record.hash)) {
        return null;
      }
      if (typeof record.closed_at !== "string") return null;
      const headerBytes = Uint8Array.from(
        atob(record.header_xdr), (c) => c.charCodeAt(0));
      const digest = [...hash(headerBytes)]
        .map((b) => b.toString(16).padStart(2, "0")).join("");
      if (digest !== record.hash) return null;
      const header = xdr.LedgerHeader.fromXdr(record.header_xdr, "base64");
      const headerSeq =
        typeof header?.ledgerSeq === "function"
          ? header.ledgerSeq() : header?.ledgerSeq;
      if (headerSeq !== record.sequence) return null;
      const scpValue =
        typeof header?.scpValue === "function"
          ? header.scpValue() : header?.scpValue;
      const rawCloseTime = scpValue?.closeTime;
      const closeTime = Number(
        typeof rawCloseTime === "function" ? rawCloseTime() : rawCloseTime,
      );
      if (!Number.isSafeInteger(closeTime)) return null;
      if (Date.parse(record.closed_at) !== closeTime * 1000) return null;
      const readerNow = Math.floor(Date.now() / 1000);
      if (closeTime <= 1_400_000_000 ||
          closeTime > readerNow + 5 * 366 * 86400) {
        return null;
      }
      return closeTime;
    } catch {
      return null;
    }
  }

  // The Horizon answer is read a chunk at a time under a byte
  // cap, so an oversized body is refused while it is still
  // arriving, not after it has been buffered whole and handed
  // to the JSON parser. A body that cannot be read that way,
  // or does not parse, is no usable answer at all; the caller
  // falls back to the labelled reader-clock checks. Redirects
  // are refused: a redirect would hand the question, and the
  // close time the time verdicts rest on, to a different
  // server than the one named here.
  async function latestLedger() {
    const controller =
      typeof AbortController === "function" ? new AbortController() : null;
    const timer = controller
      ? setTimeout(() => controller.abort(), 15000) : null;
    try {
      const res = await fetch(HORIZON_LEDGER_URL, {
        redirect: "error",
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        return null;
      }
      const reader = res.body?.getReader?.();
      if (!reader) {
        await res.body?.cancel().catch(() => {});
        return null;
      }
      const chunks = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.length;
        if (total > HORIZON_LEDGER_MAX_BYTES) {
          await reader.cancel().catch(() => {});
          return null;
        }
        chunks.push(value);
      }
      const body = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        body.set(chunk, offset);
        offset += chunk.length;
      }
      const record = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(body),
      )?._embedded?.records?.[0];
      if (!record || typeof record !== "object") return null;
      // The sequence is only trusted when the record itself
      // passed the header checks inside ledgerCloseTime. A
      // record judged unusable there must not still block the
      // lookup through its sequence; the caller falls back to
      // the labelled reader-clock checks instead.
      const ledgerTime = ledgerCloseTime(record);
      return {
        sequence: ledgerTime === null ? null : record.sequence,
        ledgerTime,
      };
    } catch {
      return null;
    } finally {
      if (timer !== null) clearTimeout(timer);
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
  // Only a lookup the reader started, by click or Enter, may
  // move focus. A lookup started from the contract id in the
  // page address leaves focus where the reader put it.
  async function lookup(userInitiated = false) {
    const seq = ++lookupSeq;
    const contractId = input.value.trim().toUpperCase();
    if (!/^C[A-Z2-7]{55}$/.test(contractId)) {
      showError("That does not look like a contract id. It should start with C, use uppercase letters and digits 2 to 7, and be 56 characters.");
      if (userInitiated) input.focus();
      return;
    }
    if (!StrKey.isValidContract(contractId)) {
      showError("That contract id fails its checksum. Check for a typo.");
      if (userInitiated) input.focus();
      return;
    }
    // The address bar and the footer follow the job actually
    // being read, so a copied link opens the same job and the
    // footer never calls a hand-typed id the recorded demo job.
    input.value = contractId;
    try {
      const url = new URL(location.href);
      url.searchParams.set("contract", contractId);
      history.replaceState(null, "", url);
    } catch {
      // A page opened in a context that refuses history writes
      // still reads the job; only the shareable link is lost.
    }
    const footerNote = document.getElementById("footer-note");
    if (footerNote && contractId !== PREFILLED_ID) {
      footerNote.textContent =
        "The contract id above replaced the recorded demo job " +
        "that is normally prefilled.";
    }
    button.disabled = true;
    input.disabled = true;
    result.replaceChildren(el("p", "Reading from testnet\u2026"));
    try {
      const server = new rpc.Server(RPC_URL, { timeout: 15000 });
      // The RPC endpoint named here is the one that answers. A
      // redirect would hand the readings to a different server,
      // so the client follows none. The answer size is capped
      // through the same defaults: every answer this page reads
      // is one instance entry or a simulation of get_job or
      // balance, all far below a megabyte, so a server streaming
      // more than that is not answering the question that was
      // asked and the client stops reading instead of buffering
      // whatever arrives. The Horizon read below already carries
      // the same two bounds; the RPC reads now match it.
      server.httpClient.defaults.maxRedirects = 0;
      server.httpClient.defaults.maxContentLength = 1_000_000;
      const instanceKey = xdr.LedgerKey.contractData(
        new xdr.LedgerKeyContractData({
          contract: Address.fromString(contractId).toScAddress(),
          key: xdr.ScVal.scvLedgerKeyContractInstance(),
          durability: xdr.ContractDataDurability.persistent,
        }),
      );
      const entries = await server.getLedgerEntries(instanceKey);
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
      if (seq !== lookupSeq) return;
      // Restore comes first, as with the other simulations: a
      // restore reply may not carry a usable latestLedger, and
      // archived storage is the verdict either way.
      if (rpc.Api.isSimulationRestore(sim)) {
        throw archived();
      }
      // The instance verdicts wait until the instance reading is
      // known to come from about the same ledger as the job
      // reading. An entries reply from a lagging node can show
      // no entry, or the code from before an upgrade, for a
      // contract the simulation just read fine; calling that
      // not found or different code would blame the contract
      // for the node's lag. A genuinely missing contract still
      // lands on the not-found message below: its simulation
      // errors, the ledgers agree, and the empty entry list is
      // then believed.
      const instanceLedger = entries?.latestLedger;
      checkLedger(instanceLedger, sim.latestLedger);
      const entryCount = entries?.entries?.length;
      if (entryCount === 0) {
        // An empty entry list only means not found when the
        // simulation agrees the contract is not there. Restore
        // was handled above; a simulation that neither restored
        // nor errored just read a live job, so the empty list
        // came from a reading that does not match it, and the
        // honest answer is a retry, not a missing contract.
        if (!rpc.Api.isSimulationError(sim)) {
          throw ledgerMoved();
        }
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
      if (rpc.Api.isSimulationError(sim)) {
        // Marked as a simulation answer, so error text the RPC
        // chose cannot be mistaken for the size-cap message in
        // the catch block below.
        const err = new Error(sim.error);
        err.fromSimulation = true;
        throw err;
      }
      // The ledger close time the time verdicts rest on. It has
      // to come from about the same ledger as the job read, under
      // the same consistency check as every other reading here.
      // A record that cannot be fetched, or carries no usable
      // close time, leaves ledgerTime null and the checks fall
      // back to loosened reader-clock bounds, labelled as such.
      // A record from a different ledger is not a fallback
      // case: the readings disagree, so the lookup asks for a
      // retry. Horizon is a second service from the RPC and
      // can lag its ingestion by a few ledgers, so the
      // tolerance here is five ledgers, about twenty-five
      // seconds, still inside the minute of slack the time
      // bounds in validateJob allow around the ledger time.
      let ledgerTime = null;
      const latest = await latestLedger();
      if (seq !== lookupSeq) return;
      if (latest && Number.isSafeInteger(latest.sequence)) {
        if (!Number.isSafeInteger(sim.latestLedger) ||
            Math.abs(latest.sequence - sim.latestLedger) > 5) {
          throw ledgerMoved();
        }
        ledgerTime = latest.ledgerTime;
      }
      const rawJob = scValToNative(sim.result.retval);
      const checked = validateJob(rawJob, contractId, ledgerTime);
      if (!checked) {
        throw refused("Refused: that contract did not return a valid TahapPay job.");
      }
      // The token is identified before its balance is read or
      // judged. An external reference executable is refused
      // here, ahead of any balance verdict, so a short or
      // unreadable balance cannot mask the real reason the
      // token cannot be trusted, and knowing whether the token
      // is a custom wasm token lets the underfunded message
      // below carry that caveat. The ledger check is against
      // the job simulation, the same reference the balance
      // reading is checked against.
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
      // An empty entry list for the token means the same thing
      // it means for the job contract above: the token is not
      // there, or its storage has archived. Retrying will not
      // change that, so it gets the not-found message, not the
      // try-again one the unidentified cases below keep.
      if (tokenEntries?.entries?.length === 0) {
        throw refused(
          "Refused: that token contract was not found on testnet, " +
          "or its storage has archived and needs a restore before " +
          "its balance can be trusted.",
        );
      }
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
      } else if (tokenExe?.type === "contractExecutableExternalRef") {
        // An external reference executable is a real answer, not
        // a missing or unreadable one, so retrying will not
        // change it. It gets its own message instead of the
        // try-again one below.
        throw refused(
          "Refused: that token uses an external reference executable, " +
          "which this page does not support, so its balance cannot " +
          "be trusted.",
        );
      } else {
        throw refused(
          "Refused: the token contract could not be identified, so its " +
          "balance cannot be trusted. Try again.",
        );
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
      // Restore and error come before the ledger consistency
      // check, the same order as the first simulation. A reply
      // carrying a restore preamble may not carry a usable
      // latestLedger at all, and reading that as a moved ledger
      // would send the reader retrying an archived job.
      if (rpc.Api.isSimulationRestore(balanceSim)) {
        throw archived();
      }
      if (rpc.Api.isSimulationError(balanceSim)) {
        throw refused(
          "Refused: the token balance could not be read, so the escrow cannot be checked.",
        );
      }
      if (seq !== lookupSeq) return;
      checkLedger(balanceSim.latestLedger, sim.latestLedger);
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
        // Same order as the other simulations: restore and error
        // before the ledger consistency check.
        if (rpc.Api.isSimulationRestore(again)) throw archived();
        if (rpc.Api.isSimulationError(again)) throw ledgerMoved();
        if (seq !== lookupSeq) return;
        checkLedger(again.latestLedger, balanceSim.latestLedger);
        const rechecked = validateJob(scValToNative(again.result.retval), contractId, ledgerTime);
        const sameStates = rechecked && rechecked.funded === checked.funded &&
          rechecked.milestones.length === checked.milestones.length &&
          rechecked.milestones.every((m, i) => m.state === checked.milestones[i].state);
        if (!sameStates) throw ledgerMoved();
        throw refused(
          "Refused: the token balance is below what the open milestones owe." +
          (tokenKind.startsWith("a custom wasm token")
            ? " The token is a custom wasm token, which can report " +
              "any balance it likes, so this reading may not be the " +
              "real balance."
            : ""),
        );
      }
      render(rawJob, contractId, tokenBalance, tokenKind, instanceLedger, ledgerTime);
    } catch (err) {
      if (seq !== lookupSeq) return;
      console.error(err);
      // An answer over the size cap surfaces from the SDK HTTP
      // stack as a raw library message. Name what happened in
      // plain words instead, the same way the JavaScript demo
      // reports it.
      showError(err.userMessage ??
        (!err.fromSimulation &&
          String(err?.message ?? err ?? "").includes("maxContentLength")
          ? "The RPC answer was larger than the 1000000 byte limit " +
            "this page will read, so the lookup stopped. Try again."
          : "Could not read that job. The connection or the RPC service " +
            "may have failed; check your connection and try again. " +
            "If it keeps failing, check the contract id as well."));
    } finally {
      if (seq === lookupSeq) {
        button.disabled = false;
        input.disabled = false;
        // Only take focus back when the reader started this
        // lookup, nothing else holds focus, and no text is
        // selected. The reader may have moved on to another
        // control or selected text while the lookup ran, and
        // that is theirs to keep.
        const selection =
          typeof window.getSelection === "function"
            ? window.getSelection()
            : null;
        if (userInitiated &&
            (!selection || selection.isCollapsed) &&
            (!document.activeElement || document.activeElement === document.body)) {
          input.focus();
        }
      }
    }
  }

  button.addEventListener("click", () => lookup(true));
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.isComposing) lookup(true);
  });

  // The page is ready: stop the boot timer that would otherwise
  // report that the scripts never finished loading. On a slow load
  // the timer may already have fired; its message does not stay on
  // screen once the page works. The button ships disabled in the
  // HTML so it cannot be pressed before this script attaches, and
  // is enabled here.
  clearTimeout(window.__tahapPayLoadTimer);
  // The static loading text from the HTML, and the boot timer
  // message that replaces it on a slow load, both come down
  // once the page works. The loading text is what a reader sees
  // for the first seconds and what stays on screen if the
  // scripts never load at all. It sits in the live region, but
  // text already there when the page loads is not announced;
  // only changes are, so the boot timer message that replaces
  // it is the one a screen reader speaks.
  if (result.textContent.includes("have not finished loading yet") ||
      result.textContent.includes("Loading the job lookup")) {
    result.replaceChildren();
  }
  button.disabled = false;

  // Allow links like index.html?contract=C... from the demo output.
  // The footer sentence in the static page names the prefilled
  // contract id as the recorded demo job, which stops being
  // true when a link carries a different id, so the note is
  // corrected here before the lookup starts. A link carrying
  // the demo id itself, and a visit with no parameter, leave
  // the static sentence as it stands.
  const fromUrl = new URLSearchParams(location.search).get("contract");
  if (fromUrl) {
    if (fromUrl.trim() !== input.value.trim()) {
      const footerNote = document.getElementById("footer-note");
      if (footerNote) {
        footerNote.textContent =
          "The contract id came from the link, replacing the " +
          "recorded demo job that is normally prefilled.";
      }
    }
    input.value = fromUrl;
    lookup();
  }
