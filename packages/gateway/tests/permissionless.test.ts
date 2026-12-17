import assert from "node:assert/strict";
import { test } from "node:test";
import registry from "../config/chainRegistry.json" with { type: "json" };
import {
  cctpAdapter,
  mayanAdapter,
  journeyCoordinator,
  journeyStore,
  planRoutes,
  verifySettlement,
} from "../index.ts";
import type {
  ChainRegistry,
  RouteAdapter,
  RouteQuote,
  RouteRequest,
} from "../index.ts";
import type { SourceFamily } from "../adapters/routeAdapter.ts";

const hub = "0x" + "ab".repeat(20);
const hash = "0x" + "cd".repeat(32);
const tx = "0x" + "ef".repeat(32);
const genesis = registry.hubGenesisHash;
const qrl = "Q" + "12".repeat(64);
const now = () => 100;
const approved: ChainRegistry = {
  ...registry,
  externalRoutingEnabled: true,
  externalChains: registry.externalChains.map((row) => ({
    ...row,
    family: row.family as SourceFamily,
    available: true,
  })),
};

function setup(
  adapter: RouteAdapter,
  policy: ChainRegistry,
  received: string,
  expectedSource: string,
  badRecipient = false,
) {
  let file: string | null = null;
  const store = journeyStore(
    {
      getItem: () => file,
      setItem: (_key, value) => {
        file = value;
      },
    },
    (fn) => Promise.resolve(fn()),
  );
  return journeyCoordinator({
    registry: policy,
    store,
    adapters: [adapter],
    now,
    verify: (route, proof, operationId) =>
      verifySettlement({
        route,
        proof,
        operationId,
        hubGenesisHash: genesis,
        verifyBridgeLink: (_route, evidence, id) =>
          Promise.resolve(id === "demo" && evidence.sourceTx === expectedSource && evidence.hubTx === tx),
        readHub: (method, params) => {
          switch (method) {
            case "eth_chainId":
              return Promise.resolve("0xaa36a7");
            case "eth_getBlockByNumber":
              return Promise.resolve(
                params[0] === "0x0"
                  ? { hash: genesis, number: "0x0" }
                  : { hash, number: "0x19" },
              );
            case "eth_getTransactionReceipt":
              return Promise.resolve({
                status: "0x1",
                blockHash: hash,
                blockNumber: "0x19",
                transactionHash: tx,
                logs: [
                  {
                    address: route.hubToken,
                    topics: [
                      "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
                      "0x" + "00".repeat(32),
                      "0x" +
                        "00".repeat(12) +
                        (badRecipient ? "00".repeat(20) : hub.slice(2)),
                    ],
                    data:
                      "0x" + BigInt(received).toString(16).padStart(64, "0"),
                  },
                ],
              });
            default:
              return Promise.reject(new Error(method));
          }
        },
      }),
    swap: {
      quote: () =>
        Promise.resolve({
          id: "firm",
          hubWallet: hub,
          qrlWallet: qrl,
          hubToken: registry.hubTokens.USDC,
          amountIn: received,
          qrlOut: "12",
          expiresAt: 150,
        }),
      submit: () => Promise.resolve("swap-id"),
      inspect: () => Promise.resolve(null),
    },
  });
}

void test("CCTP supports the eight pinned testnet sources and exact Stellar scaling", async () => {
  let calls = 0;
  const wallet = {
    evm: hub,
    solana: "A".repeat(44),
    sui: hash,
    stellar: "G" + "A".repeat(55),
  };
  const adapter = cctpAdapter(
    {
      estimate: (_request, terms) => {
        assert.equal(terms.destinationDomain, 0);
        assert.equal(terms.burnAmount, "1000000");
        return Promise.resolve({
          id: "circle",
          feeUsdc: "1",
          gasUsdc: "2",
          seconds: 15,
          expiresAt: 130,
        });
      },
      burn: () => {
        calls++;
        return Promise.resolve({ status: "PENDING" });
      },
      lookup: () => Promise.resolve({ status: "PENDING" }),
    },
    { registry: approved, now, dryRun: true },
  );
  for (const chain of approved.externalChains) {
    const sourceToken = chain.tokens[0]!;
    const request: RouteRequest = {
      sourceChain: chain.id,
      sourceToken,
      sourceWallet: wallet[chain.family ?? "evm"],
      hubWallet: hub,
      hubAsset: "USDC",
      amount: chain.family === "stellar" ? "10000000" : "1000000",
    };
    const [route] = await planRoutes(approved, [adapter], request, now);
    assert.ok(route);
    assert.equal(route.estimatedOut, "999999");
    assert.equal(route.recovery, "permissionless-mint");
    assert.deepEqual(await adapter.execute(route, "dry"), {
      status: "PENDING",
    });
    assert.deepEqual(
      await adapter.quote({ ...request, sourceToken: "native" }),
      [],
    );
    assert.deepEqual(await adapter.quote({ ...request, hubAsset: "ETH" }), []);
    if (chain.family === "stellar")
      assert.deepEqual(
        await adapter.quote({ ...request, amount: "10000001" }),
        [],
      );
  }
  assert.equal(calls, 0);
});

void test("CCTP Solana source proof advances only after finalized USDC is verified", async () => {
  const chain = approved.externalChains.find(
    (row) => row.id === "solana-devnet",
  )!;
  const sourceTx = "s".repeat(88);
  const request: RouteRequest = {
    sourceChain: chain.id,
    sourceToken: chain.tokens[0]!,
    sourceWallet: "A".repeat(44),
    hubWallet: hub,
    hubAsset: "USDC",
    amount: "2000000",
  };
  const adapter = cctpAdapter(
    {
      estimate: () =>
        Promise.resolve({
          id: "quote",
          feeUsdc: "0",
          gasUsdc: "0",
          expiresAt: 150,
          seconds: 10,
        }),
      burn: () =>
        Promise.resolve({
          status: "DONE",
          sourceTx,
          hubTx: tx,
          received: request.amount,
        }),
      lookup: () =>
        Promise.resolve({
          status: "DONE",
          sourceTx,
          hubTx: tx,
          received: request.amount,
        }),
    },
    { registry: approved, now },
  );
  const [route] = await planRoutes(approved, [adapter], request, now);
  assert.ok(route);
  const journey = setup(adapter, approved, request.amount, sourceTx);
  await journey.create("demo", route);
  assert.equal((await journey.start("demo")).phase, "awaiting-quote");
  await journey.quote("demo");
  assert.equal((await journey.approve("demo", "firm", hub, qrl)).phase, "htlc");
  const wrong = setup(adapter, approved, request.amount, sourceTx, true);
  await wrong.create("demo", route);
  assert.equal((await wrong.start("demo")).phase, "verify-receipt");
});

void test("Mayan forwards referral BPS, rejects unapproved routes and requires hub receipt verification", async () => {
  const contract = "0x" + "45".repeat(20);
  const request: RouteRequest = {
    sourceChain: "84532",
    sourceToken: "native",
    sourceWallet: hub,
    hubWallet: hub,
    hubAsset: "USDC",
    amount: "2000000",
  };
  const policy = {
    ...approved,
    externalChains: [
      {
        id: request.sourceChain,
        name: "Base Sepolia",
        available: true,
        tokens: ["native"],
        contracts: [contract],
        liquidity: { min: "1", max: "3000000" },
      },
    ],
  };
  const offer: RouteQuote = {
    ...request,
    id: "mayan-offer",
    adapter: "mayan",
    bridge: "mayan",
    hubChain: approved.hubChainId,
    hubToken: approved.hubTokens.USDC,
    sourceContract: contract,
    recovery: "status-and-refund",
    minOut: "1900000",
    estimatedOut: "1950000",
    expiresAt: 150,
    seconds: 20,
    externalFee: "1",
    platformFee: "2",
    estimatedGas: "3",
    feeCurrency: "USDC base units",
  };
  let sends = 0;
  const pending = {
    status: "DONE",
    sourceTx: hash,
    hubTx: tx,
    received: "1950000",
  } as const;
  const make = (dryRun: boolean) =>
    mayanAdapter(
      {
        quote: (_request, fee) => {
          assert.deepEqual(fee, { referrerBps: 100, referrer: hub });
          return Promise.resolve([offer, { ...offer, sourceContract: hub }]);
        },
        submit: (_route, _id, fee) => {
          assert.equal(fee.referrerBps, 100);
          sends++;
          return Promise.resolve(pending);
        },
        lookup: () => Promise.resolve(pending),
      },
      {
        registry: policy,
        referrerBps: 100,
        referrers: { evm: hub },
        now,
        dryRun,
      },
    );
  const defaultReferral = mayanAdapter(
    {
      quote: (_request, fee) => {
        assert.deepEqual(fee, { referrerBps: 0 });
        return Promise.resolve([offer]);
      },
      submit: (_route, _id, fee) => {
        assert.deepEqual(fee, { referrerBps: 0 });
        return Promise.resolve(pending);
      },
      lookup: () => Promise.resolve(pending),
    },
    { registry: policy, now },
  );
  assert.deepEqual(await defaultReferral.quote(request), [offer]);
  assert.deepEqual(await defaultReferral.execute(offer, "zero-referral"), pending);

  const adapter = make(false);
  let lifiCalls = 0;
  const [route] = await planRoutes(
    policy,
    [
      adapter,
      {
        ...adapter,
        id: "lifi",
        quote: () => {
          lifiCalls++;
          return Promise.resolve([]);
        },
      },
    ],
    request,
    now,
  );
  assert.deepEqual(route, offer);
  assert.equal(lifiCalls, 0);
  assert.deepEqual(await make(true).execute(offer, "dry"), {
    status: "PENDING",
  });
  assert.equal(sends, 0);
  await assert.rejects(
    adapter.execute({ ...offer, bridge: "unapproved" }, "bad"),
    /Unapproved/,
  );
  const journey = setup(adapter, policy, pending.received, pending.sourceTx);
  await journey.create("demo", offer);
  assert.equal((await journey.start("demo")).phase, "awaiting-quote");
  assert.equal((await journey.resume("demo")).phase, "awaiting-quote");
  assert.equal(sends, 1);
});
