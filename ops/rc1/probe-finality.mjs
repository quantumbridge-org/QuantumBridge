import assert from "node:assert/strict";
import {
  finalityBudgetFor,
  readFinalized,
  RpcResponseError,
  verifyCanonicalReceipt,
} from "../../config/finality-policy.mjs";
import {
  matchesQrlNetwork,
  rc1QrlChainId,
} from "../../config/qrl-networks.mjs";

const url = "https://rc1-rpc.qrl.dev:8545";
const budget = finalityBudgetFor(rc1QrlChainId).qrl;

async function request(method, params) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(method + " HTTP " + response.status);
  const body = await response.json();
  if (body.error)
    throw new RpcResponseError(method, body.error.code, body.error.message);
  assert.ok("result" in body, method + " missing result");
  return body.result;
}

const chain = await request("qrl_chainId", []);
const genesis = await request("qrl_getBlockByNumber", ["0x0", false]);
assert.ok(matchesQrlNetwork(BigInt(chain).toString(), genesis.hash));
assert.equal(BigInt(chain).toString(), rc1QrlChainId);
const head = await request("qrl_getBlockByNumber", ["latest", false]);
const call = (tag) =>
  request("qrl_call", [{ to: "Q" + "0".repeat(128), data: "0x" }, tag]);
const now = () => Math.floor(Date.now() / 1000);

// This public metadata/receipt probe intentionally uses a public chain
// transaction. It does not assert that a QuantumBridge escrow exists.
const proof = await readFinalized("qrl", request, call, now, {
  budget,
  fallback: async (checkpoint) => {
    console.log("Historical call pruned; checking a public finalized receipt");
    const height = BigInt(checkpoint.number);
    for (let offset = 0n; offset < 12n && offset <= height; offset++) {
      const block = await request("qrl_getBlockByNumber", [
        "0x" + (height - offset).toString(16),
        false,
      ]);
      if (!Array.isArray(block.transactions))
        throw new Error("Malformed transaction list");
      for (const tx of block.transactions.slice(0, 3)) {
        const candidate = await request("qrl_getTransactionReceipt", [tx]);
        if (candidate?.status !== "0x1" && candidate?.status !== 1) continue;
        const receipt = await verifyCanonicalReceipt(
          "qrl",
          request,
          checkpoint,
          tx,
        );
        assert.match(await call("latest"), /^0x(?:[0-9a-f]{2})*$/i);
        return { receiptBlock: receipt.blockNumber, tx };
      }
    }
    throw new Error(
      "No successful public receipt found within 12 finalized blocks",
    );
  },
});
console.log(
  JSON.stringify(
    {
      chainId: BigInt(chain).toString(),
      finalizedHeight: proof.checkpoint.number,
      finalizedHash: proof.checkpoint.hash,
      ageSeconds: now() - proof.checkpoint.timestamp,
      headToFinalizedSeconds:
        Number(BigInt(head.timestamp)) - proof.checkpoint.timestamp,
      path:
        typeof proof.state === "string"
          ? "historical state"
          : "canonical receipt + latest call",
      ...(typeof proof.state === "object" ? proof.state : {}),
    },
    null,
    2,
  ),
);
