import { rc1QrlChainId } from "./qrl-networks.mjs";

// Planning budgets in seconds. Calibrate both chains before real-value use.
export const finalityBudget = {
  eth: { inclusion: 300, finality: 900, retry: 300 },
  qrl: { inclusion: 120, finality: 600, retry: 300 },
};
const rc1Budget = {
  ...finalityBudget,
  qrl: { ...finalityBudget.qrl, finality: 23_400, maxAge: 23_400 },
};

export function finalityBudgetFor(qrlChainId) {
  return qrlChainId === rc1QrlChainId ? rc1Budget : finalityBudget;
}

export const finalitySlack = 600;

export function maximumWindows(responder, initiator) {
  const parse = (value, fallback) => {
    if (value === undefined) return fallback;
    const seconds = Number(value);
    if (
      typeof value !== "string" ||
      !/^[1-9][0-9]*$/.test(value) ||
      !Number.isSafeInteger(seconds)
    ) {
      throw new Error("Invalid finality policy maximum window");
    }
    return seconds;
  };
  return {
    responder: parse(responder, 7200),
    initiator: parse(initiator, 14400),
  };
}

export function timelockWindows(initiator, responder, slack = finalitySlack) {
  const a = initiator;
  const b = responder;
  const responderWindow =
    a.inclusion + a.finality + 2 * (b.inclusion + b.finality) + b.retry + slack;
  return {
    responderWindow,
    initiatorWindow: minimumInitiatorWindow(a, responderWindow, slack),
  };
}

export function minimumInitiatorWindow(
  chain,
  responderWindow,
  slack = finalitySlack,
) {
  return Math.max(
    2 * responderWindow,
    responderWindow + chain.inclusion + chain.finality + chain.retry + slack,
  );
}

export function checkFinalityHealth(chain, checkpoint, now) {
  if (
    !checkpoint ||
    !Number.isSafeInteger(now) ||
    !Number.isSafeInteger(checkpoint.timestamp)
  )
    return false;
  const age = now - checkpoint.timestamp;
  return (
    checkpoint.timestamp > 0 &&
    age >= -30 &&
    age <= (chain.maxAge ?? chain.finality + finalitySlack)
  );
}

export function canRevealSecret(
  chain,
  checkpoint,
  now,
  timeout,
  configuredMargin = 0,
) {
  return (
    checkFinalityHealth(chain, checkpoint, now) &&
    Number.isSafeInteger(timeout) &&
    Number.isSafeInteger(configuredMargin) &&
    timeout - now >
      Math.max(
        configuredMargin,
        chain.inclusion + chain.finality + chain.retry + finalitySlack,
      )
  );
}

export async function readFinalized(
  chain,
  request,
  read,
  now = () => Math.floor(Date.now() / 1000),
  { budget = finalityBudget[chain], fallback } = {},
) {
  const method = chain + "_getBlockByNumber";
  const block = await request(method, ["finalized", false]);
  const width = chain === "qrl" ? 128 : 64;
  if (
    !block ||
    typeof block.number !== "string" ||
    !/^0x[0-9a-f]+$/i.test(block.number) ||
    typeof block.timestamp !== "string" ||
    !/^0x[0-9a-f]+$/i.test(block.timestamp) ||
    typeof block.hash !== "string" ||
    !new RegExp("^0x[0-9a-f]{" + width + "}$", "i").test(block.hash) ||
    /^0x0+$/i.test(block.hash)
  ) {
    throw new Error("Invalid finalized checkpoint");
  }
  const checkpoint = {
    number: block.number,
    timestamp: Number(BigInt(block.timestamp)),
    hash: block.hash.toLowerCase(),
  };
  if (!checkFinalityHealth(budget, checkpoint, now()))
    throw new Error("Finality is stale");
  let state;
  try {
    state = await read({ blockHash: block.hash, requireCanonical: true });
  } catch (error) {
    if (fallback === undefined || !isPrunedStateError(error)) throw error;
    state = await fallback(checkpoint);
  }
  const canonical = await request(method, [block.number, false]);
  if (
    (canonical?.number !== undefined &&
      (!quantity(canonical.number) ||
        BigInt(canonical.number) !== BigInt(block.number))) ||
    typeof canonical?.hash !== "string" ||
    canonical.hash.toLowerCase() !== checkpoint.hash ||
    !checkFinalityHealth(budget, checkpoint, now())
  ) {
    throw new Error("Finalized checkpoint is no longer canonical or fresh");
  }
  return { checkpoint, state };
}

export class RpcResponseError extends Error {
  constructor(method, code, message) {
    super(message);
    this.method = method;
    this.code = code;
  }
}

function isPrunedStateError(error) {
  // -32000 is shared by many execution errors. Only an explicit
  // historical-state failure on a call can select the fallback.
  return (
    error instanceof RpcResponseError &&
    /^(?:eth|qrl)_call$/.test(error.method) &&
    (error.code === -32000 || error.code === undefined) &&
    /missing trie node|historical state (?:is )?unavailable|state (?:0x[0-9a-f]+ )?is not available/i.test(
      error.message,
    )
  );
}

const quantity = (value) =>
  typeof value === "string" && /^0x[0-9a-f]+$/i.test(value);
const hexHash = (value, width) =>
  typeof value === "string" &&
  new RegExp("^0x[0-9a-f]{" + width + "}$", "i").test(value) &&
  !/^0x0+$/i.test(value);

/** Check canonical inclusion for a specific transaction under a checkpoint.
 *  An escrow caller must also authenticate the event against the receipt. */
export async function verifyCanonicalReceipt(
  chain,
  request,
  checkpoint,
  txHash,
) {
  const width = chain === "qrl" ? 128 : 64;
  if (!hexHash(txHash, width) || !quantity(checkpoint.number))
    throw new Error("Invalid transaction or checkpoint");
  const receipt = await request(chain + "_getTransactionReceipt", [txHash]);
  if (
    !receipt ||
    !(
      receipt.status === 1 ||
      (quantity(receipt.status) && BigInt(receipt.status) === 1n)
    ) ||
    typeof receipt.transactionHash !== "string" ||
    receipt.transactionHash.toLowerCase() !== txHash.toLowerCase() ||
    !quantity(receipt.blockNumber) ||
    BigInt(receipt.blockNumber) > BigInt(checkpoint.number) ||
    !hexHash(receipt.blockHash, width)
  )
    throw new Error("Receipt is unsuccessful or not finalized");

  const block = await request(chain + "_getBlockByNumber", [
    receipt.blockNumber,
    false,
  ]);
  if (
    !quantity(block?.number) ||
    BigInt(block.number) !== BigInt(receipt.blockNumber) ||
    typeof block.hash !== "string" ||
    block.hash.toLowerCase() !== receipt.blockHash.toLowerCase()
  )
    throw new Error("Receipt block is not canonical");
  return receipt;
}

/** Recover a pruned snapshot from canonical HTLC events and current state.
 *  The HTLC never clears a used hashlock. An explicit funding caller may
 *  check absence at latest for a fresh hashlock. It is not a receipt proof. */
export async function readPrunedSwap(
  chain,
  request,
  checkpoint,
  readLatest,
  lock,
) {
  const address = (value) =>
    typeof value === "string" ? value.replace(/^Q/, "0x").toLowerCase() : "";
  const match = (entry, topics, data) =>
    entry?.removed !== true &&
    address(entry?.address) === address(lock.address) &&
    Array.isArray(entry?.topics) &&
    entry.topics.length === topics.length &&
    topics.every(
      (topic, i) =>
        typeof entry.topics[i] === "string" &&
        entry.topics[i].toLowerCase() === topic.toLowerCase(),
    ) &&
    typeof entry.data === "string" &&
    data(entry.data.toLowerCase());

  const width = chain === "qrl" ? 128 : 64;
  const addressWidth = chain === "qrl" ? 128 : 40;
  if (
    !hexHash(address(lock.address), addressWidth) ||
    !hexHash(lock.hashlock, 64) ||
    !hexHash(lock.topic, width)
  )
    throw new Error("Invalid HTLC lock identity");
  const initial = await readLatest();
  if (initial.status === 0 && lock.allowUnused === true) {
    if (
      initial.amount !== 0n ||
      initial.timeout !== 0 ||
      [
        initial.initiator,
        initial.recipient,
        initial.token,
        initial.preimage,
      ].some((value) => !/^0x0+$/.test(address(value)))
    )
      throw new Error("Malformed unused HTLC slot");
    return initial;
  }
  if (
    (initial.status !== 1 && initial.status !== 2) ||
    !hexHash(address(initial.recipient), addressWidth) ||
    !hexHash(address(initial.initiator), addressWidth)
  )
    throw new Error("Pruned state requires an active direct lock");
  const addressWord = (input) => address(input).slice(2).padStart(width, "0");
  const uintWord = (input) => BigInt(input).toString(16).padStart(width, "0");
  const topics = [
    lock.topic,
    chain === "qrl" ? lock.hashlock.padEnd(130, "0") : lock.hashlock,
    "0x" + addressWord(initial.initiator),
    "0x" + addressWord(initial.recipient),
  ];
  const data =
    "0x" +
    addressWord(initial.token) +
    uintWord(initial.amount) +
    uintWord(initial.timeout);

  await proveEvent(topics, (value) => value === data);
  if (initial.status === 2) {
    if (
      !hexHash(lock.claimedTopic, width) ||
      typeof initial.preimage !== "string" ||
      !/^0x[0-9a-f]{64}$/i.test(initial.preimage)
    )
      throw new Error("Invalid claimed HTLC state");
    const preimage = initial.preimage.toLowerCase().padEnd(width + 2, "0");
    await proveEvent(
      [lock.claimedTopic, topics[1]],
      (value) =>
        value.startsWith(preimage) &&
        value.length === 2 + 2 * width &&
        new RegExp(
          "^0{" + (width - addressWidth) + "}[0-9a-f]{" + addressWidth + "}$",
        ).test(value.slice(preimage.length)),
    );
  }
  const state = await readLatest();
  if (
    state.status !== initial.status ||
    state.amount !== initial.amount ||
    state.timeout !== initial.timeout ||
    ["initiator", "recipient", "token", "preimage"].some(
      (key) => address(state[key]) !== address(initial[key]),
    )
  )
    throw new Error("Escrow changed during finalized event verification");
  return state;

  // Missing evidence (including old escrows outside the bounded scan) fails
  // closed. A live nonzero slot is never interpreted as unused.
  async function proveEvent(topics, matchesData) {
    const end = BigInt(checkpoint.number);
    const start = end > 30_000n ? end - 30_000n : 0n;
    for (let high = end; high >= start;) {
      const low = high >= start + 1_999n ? high - 1_999n : start;
      const logs = await request(chain + "_getLogs", [
        {
          address: lock.address,
          topics,
          fromBlock: "0x" + low.toString(16),
          toBlock: "0x" + high.toString(16),
        },
      ]);
      if (!Array.isArray(logs)) throw new Error("Invalid HTLC log response");
      const candidates = logs.filter((entry) =>
        match(entry, topics, matchesData),
      );
      if (candidates.length > 1)
        throw new Error("Ambiguous finalized HTLC logs");
      if (candidates.length === 1) {
        const candidate = candidates[0];
        const receipt = await verifyCanonicalReceipt(
          chain,
          request,
          checkpoint,
          candidate.transactionHash,
        );
        if (
          candidate.blockHash !== receipt.blockHash ||
          candidate.blockNumber !== receipt.blockNumber ||
          !Array.isArray(receipt.logs) ||
          receipt.logs.filter(
            (entry) =>
              match(entry, topics, matchesData) &&
              entry.transactionHash === candidate.transactionHash &&
              entry.blockHash === receipt.blockHash &&
              entry.blockNumber === receipt.blockNumber,
          ).length !== 1
        )
          throw new Error("Finalized receipt does not prove this escrow");
        return;
      }
      high = low - 1n;
    }
    throw new Error("Finalized HTLC event evidence unavailable");
  }
}
