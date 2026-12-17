import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  checkFinalityHealth,
  finalityBudget,
  finalityBudgetFor,
  readFinalized,
  readPrunedSwap,
  RpcResponseError,
  timelockWindows,
} from "../../config/finality-policy.mjs";
import {
  matchesQrlNetwork,
  rc1QrlChainId,
  rc1QrlGenesisHash,
} from "../../config/qrl-networks.mjs";

const current = JSON.parse(
  readFileSync(
    new URL("../../config/protocol-v2.json", import.meta.url),
    "utf8",
  ),
);

test("QRL deployment identities reject mismatched and unrecognized chain/genesis pairs", () => {
  assert.equal(
    matchesQrlNetwork(current.qrlChainId, current.qrlGenesisHash),
    true,
  );
  assert.equal(matchesQrlNetwork(rc1QrlChainId, rc1QrlGenesisHash), true);
  const legacyGenesis =
    "0xf0866f8b77f56b0cc5e179300fd361a97e066df706f131a57dbb062f6f8a05ad3ccb7c4b3373565e75a8e5efff0d7d3fe06c6f3484058945d885e18b71089d10";
  assert.equal(matchesQrlNetwork("3151910", legacyGenesis), true);
  assert.equal(matchesQrlNetwork(rc1QrlChainId, legacyGenesis), false);
  assert.equal(matchesQrlNetwork("3151910", rc1QrlGenesisHash), false);
  assert.equal(matchesQrlNetwork(rc1QrlChainId, "0x" + "0".repeat(128)), false);
  assert.equal(matchesQrlNetwork("1", rc1QrlGenesisHash), false);
});

test("the sampled RC1 checkpoint blocks new swaps under the current finality policy", () => {
  const timestamp = Number(0x6b22004c);
  assert.equal(
    checkFinalityHealth(finalityBudget.qrl, { timestamp }, timestamp + 22_286),
    false,
  );
});

test("RC1 calibrates directional timelocks and enforces an exact 6.5-hour checkpoint age cap", () => {
  const { eth, qrl } = finalityBudgetFor(rc1QrlChainId);
  assert.deepEqual(timelockWindows(eth, qrl), {
    responderWindow: 49140,
    initiatorWindow: 98280,
  });
  assert.deepEqual(timelockWindows(qrl, eth), {
    responderWindow: 26820,
    initiatorWindow: 53640,
  });
  const timestamp = 1_800_000_000;
  assert.equal(
    checkFinalityHealth(qrl, { timestamp }, timestamp + 23_400),
    true,
  );
  assert.equal(
    checkFinalityHealth(qrl, { timestamp }, timestamp + 23_401),
    false,
  );
});

for (const chain of ["eth", "qrl"]) {
  test(
    chain +
      " receipt fallback proves an exact active escrow and rejects unsafe snapshots",
    async () => {
      const width = chain === "qrl" ? 128 : 64;
      const hash = (digit) => "0x" + digit.repeat(width);
      const address = (digit) =>
        chain === "qrl" ? "Q" + digit.repeat(128) : "0x" + digit.repeat(40);
      const locks = {
        address: address("1"),
        topic: hash("2"),
        claimedTopic: hash("a"),
        hashlock: "0x" + "3".repeat(64),
      };
      const checkpoint = {
        number: "0x7",
        hash: hash("4"),
        timestamp: "0x6b49d200",
      };
      const timestamp = Number(checkpoint.timestamp);
      const swap = {
        status: 1,
        initiator: address("5"),
        recipient: address("6"),
        token: address("0"),
        amount: 15n,
        timeout: timestamp + 60_000,
        preimage: "0x" + "0".repeat(64),
      };
      const word = (s) => s.padStart(width, "0");
      const transactionHash = hash("8");
      const log = {
        address: locks.address,
        transactionHash,
        blockNumber: "0x6",
        blockHash: hash("7"),
        topics: [
          locks.topic,
          locks.hashlock.padEnd(width + 2, "0"),
          "0x" + word(swap.initiator.replace(/^(?:Q|0x)/, "")),
          "0x" + word(swap.recipient.replace(/^(?:Q|0x)/, "")),
        ],
        data: "0x" + word("") + word("f") + word(swap.timeout.toString(16)),
      };
      const claimed = { ...swap, status: 2, preimage: "0x" + "b".repeat(64) };
      const claimLog = {
        ...log,
        transactionHash: hash("c"),
        topics: [locks.claimedTopic, log.topics[1]],
        data:
          claimed.preimage.padEnd(width + 2, "0") +
          word("5".repeat(chain === "qrl" ? 128 : 40)),
      };
      const unused = {
        status: 0,
        initiator: address("0"),
        recipient: address("0"),
        token: address("0"),
        amount: 0n,
        timeout: 0,
        preimage: swap.preimage,
      };
      async function read({
        status = "0x1",
        number = log.blockNumber,
        blockHash = log.blockHash,
        receiptLogs = [log],
        before = swap,
        after = before,
        allowUnused = false,
        claimBlock = claimLog.blockNumber,
        claimCanonicalHash = claimLog.blockHash,
        claimReceiptLog = claimLog,
        message = "missing trie node",
        code = -32000,
        primary = false,
        stale = false,
        postHash = checkpoint.hash,
      } = {}) {
        let latestReads = 0;
        let receiptReads = 0;
        const request = async (method, params) => {
          if (method === chain + "_getBlockByNumber") {
            if (params[0] === "finalized") return checkpoint;
            if (params[0] === checkpoint.number)
              return { ...checkpoint, hash: postHash };
            assert.equal(params[0], log.blockNumber);
            return {
              number: log.blockNumber,
              hash: receiptReads === 2 ? claimCanonicalHash : blockHash,
            };
          }
          if (method === chain + "_getLogs") {
            if (params[0].topics[0] === locks.claimedTopic) return [claimLog];
            assert.deepEqual(params[0].topics, log.topics);
            return [log];
          }
          assert.equal(method, chain + "_getTransactionReceipt");
          receiptReads++;
          if (params[0] === claimLog.transactionHash) {
            return {
              status,
              transactionHash: claimLog.transactionHash,
              blockNumber: claimBlock,
              blockHash: claimLog.blockHash,
              logs: [claimReceiptLog],
            };
          }
          assert.deepEqual(params, [transactionHash]);
          return {
            status,
            transactionHash,
            blockNumber: number,
            blockHash: log.blockHash,
            logs: receiptLogs,
          };
        };
        const state = await readFinalized(
          chain,
          request,
          async () => {
            if (primary) return swap;
            throw new RpcResponseError(chain + "_call", code, message);
          },
          () => timestamp + (stale ? 100_000 : 30),
          {
            fallback: (final) =>
              readPrunedSwap(
                chain,
                request,
                final,
                async () => {
                  return latestReads++ === 0 ? before : after;
                },
                { ...locks, allowUnused },
              ),
          },
        );
        return { state: state.state, receiptReads, latestReads };
      }
      assert.deepEqual(await read(), {
        state: swap,
        receiptReads: 1,
        latestReads: 2,
      });
      assert.deepEqual(await read({ primary: true }), {
        state: swap,
        receiptReads: 0,
        latestReads: 0,
      });
      assert.deepEqual(await read({ before: unused, allowUnused: true }), {
        state: unused,
        receiptReads: 0,
        latestReads: 1,
      });
      await assert.rejects(read({ before: unused }), /active direct lock/);
      await assert.rejects(
        read({ before: { ...unused, amount: 1n }, allowUnused: true }),
        /Malformed unused/,
      );
      assert.deepEqual(await read({ before: claimed }), {
        state: claimed,
        receiptReads: 2,
        latestReads: 2,
      });
      await assert.rejects(
        read({ before: claimed, claimBlock: "0x8" }),
        /not finalized/,
      );
      await assert.rejects(
        read({ before: claimed, claimCanonicalHash: hash("d") }),
        /not canonical/,
      );
      await assert.rejects(
        read({
          before: claimed,
          claimReceiptLog: { ...claimLog, address: address("9") },
        }),
        /does not prove/,
      );
      await assert.rejects(
        read({
          before: claimed,
          claimReceiptLog: {
            ...claimLog,
            data: claimLog.data.replace("bb", "cc"),
          },
        }),
        /does not prove/,
      );
      await assert.rejects(read({ number: "0x8" }), /not finalized/);
      await assert.rejects(read({ status: "0x0" }), /unsuccessful/);
      await assert.rejects(read({ blockHash: hash("9") }), /not canonical/);
      await assert.rejects(
        read({ receiptLogs: [{ ...log, address: address("9") }] }),
        /does not prove/,
      );
      await assert.rejects(
        read({ receiptLogs: [{ ...log, data: log.data + "00" }] }),
        /does not prove/,
      );
      await assert.rejects(
        read({ receiptLogs: [{ ...log, topics: [locks.topic] }] }),
        /does not prove/,
      );
      await assert.rejects(read({ after: { ...swap, status: 2 } }), /changed/);
      await assert.rejects(
        read({ after: { ...swap, recipient: address("9") } }),
        /changed/,
      );
      await assert.rejects(
        read({ message: "execution reverted" }),
        /execution reverted/,
      );
      await assert.rejects(read({ code: -32602 }), /missing trie node/);
      await assert.rejects(read({ stale: true }), /Finality is stale/);
      await assert.rejects(
        read({ postHash: hash("9") }),
        /no longer canonical/,
      );
    },
  );
}
