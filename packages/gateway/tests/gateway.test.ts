import assert from "node:assert/strict";
import { test } from "node:test";
import {
  lifiAdapter,
  journeyStore,
  journeyCoordinator,
  planRoutes,
  verifySettlement,
} from "../index.ts";
import type {
  RouteAdapter,
  RouteQuote,
  TransferStatus,
} from "../adapters/routeAdapter.ts";
import type { SwapPort } from "../settlement/journeyCoordinator.ts";

const wallet = "0x" + "ab".repeat(20);
const token = "0x" + "cd".repeat(20);
const contract = "0x" + "ef".repeat(20);
const hashes = {
  sourceTx: "0x" + "12".repeat(32),
  hubTx: "0x" + "23".repeat(32),
  block: "0x" + "34".repeat(32),
};
const qrlWallet = "Q" + "fe".repeat(64);
const route: RouteQuote = {
  id: "quote",
  adapter: "lifi",
  hubChain: "11155111",
  hubAsset: "USDC",
  sourceChain: "84532",
  sourceToken: token,
  hubToken: token,
  sourceWallet: wallet,
  hubWallet: wallet,
  bridge: "test-bridge",
  sourceContract: contract,
  recovery: "status-and-refund",
  estimatedOut: "1000",
  minOut: "900",
  amount: "1000",
  seconds: 20,
  expiresAt: 200,
  externalFee: "2",
  platformFee: "1",
  estimatedGas: "3",
  feeCurrency: "test USDC base units",
};
const registry = {
  hubChainId: route.hubChain,
  hubTokens: { ETH: "native", USDC: token },
  externalRoutingEnabled: true,
  approvedBridges: [route.bridge],
  enabledAdapters: ["lifi"],
  externalChains: [
    {
      id: route.sourceChain,
      name: "Mock chain",
      available: true,
      tokens: [token],
      contracts: [contract],
      liquidity: { min: "100", max: "2000" },
    },
  ],
};
const proof = {
  sourceTx: hashes.sourceTx,
  hubTx: hashes.hubTx,
  received: "950",
};
const done = { status: "DONE", ...proof } as const;
const topic =
  "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

function fixture(
  options: {
    recipient?: string;
    token?: string;
    final?: boolean;
    link?: boolean;
    amount?: bigint;
  } = {},
) {
  let provider: TransferStatus = done;
  let externalSends = 0;
  let swapSends = 0;
  let swapped = false;
  const readHub = (method: string, params: unknown[]): Promise<unknown> => {
    switch (method) {
      case "eth_chainId":
        return Promise.resolve("0xaa36a7");
      case "eth_getBlockByNumber":
        if (params[0] === "0x0")
          return Promise.resolve({ hash: hashes.block, number: "0x0" });
        return Promise.resolve(
          params[0] === "finalized"
            ? { number: options.final === false ? "0x8" : "0xa" }
            : { hash: hashes.block },
        );
      case "eth_getTransactionReceipt":
        return Promise.resolve({
          status: "0x1",
          transactionHash: hashes.hubTx,
          blockNumber: "0x9",
          blockHash: hashes.block,
          logs: [
            {
              address: options.token ?? token,
              topics: [
                topic,
                "0x" + "00".repeat(32),
                "0x" + (options.recipient ?? wallet).slice(2).padStart(64, "0"),
              ],
              data:
                "0x" + (options.amount ?? 950n).toString(16).padStart(64, "0"),
            },
          ],
        });
      default:
        return Promise.reject(new Error(method));
    }
  };
  let data: string | null = null;
  const store = journeyStore(
    {
      getItem: () => data,
      setItem: (_key, value) => {
        data = value;
      },
    },
    (run) => Promise.resolve(run()),
  );
  const adapter: RouteAdapter = {
    id: "lifi",
    quote: () => Promise.resolve([route]),
    execute: () => {
      externalSends++;
      return Promise.resolve(provider);
    },
    resume: () => Promise.resolve(provider),
    status: () => Promise.resolve(provider),
  };
  const swap: SwapPort = {
    quote: () =>
      Promise.resolve({
        id: "firm",
        hubWallet: wallet,
        qrlWallet,
        hubToken: token,
        amountIn: "950",
        qrlOut: "5",
        expiresAt: 150,
      }),
    submit: () => {
      swapSends++;
      swapped = true;
      return Promise.resolve("order");
    },
    inspect: () =>
      Promise.resolve(
        swapped ? { id: "order", phase: "deferred-credit" } : null,
      ),
  };
  const build = () =>
    journeyCoordinator({
      registry,
      store,
      adapters: [adapter],
      swap,
      now: () => 100,
      verify: (quote, evidence, operationId) =>
        verifySettlement({
          route: quote,
          proof: evidence,
          operationId,
          readHub,
          hubGenesisHash: hashes.block,
          verifyBridgeLink: () => Promise.resolve(options.link ?? true),
        }),
    });
  return {
    build,
    store,
    adapter,
    report: (status: TransferStatus) => {
      provider = status;
    },
    counts: () => [externalSends, swapSends],
  };
}

for (const [name, options] of [
  ["wrong recipient", { recipient: "0x" + "00".repeat(20) }],
  ["wrong token", { token: "0x" + "00".repeat(20) }],
  ["unfinalized", { final: false }],
  ["wrong amount", { amount: 949n }],
  ["unlinked bridge transaction", { link: false }],
] as const) {
  void test(`DONE with ${name} cannot advance to quoting or signing`, async () => {
    const f = fixture(options);
    const journey = f.build();
    await journey.create("bad", route);
    assert.equal((await journey.start("bad")).phase, "verify-receipt");
    await assert.rejects(journey.quote("bad"), /verified hub receipt/);
    await assert.rejects(
      journey.approve("bad", "firm", wallet, qrlWallet),
      /verified receipt/,
    );
    assert.deepEqual(f.counts(), [1, 0]);
  });
}

void test("partial, restarts, duplicate clicks and a deferred payout never resubmit", async () => {
  const f = fixture();
  await f.build().create("example", route);
  f.report({ status: "PARTIAL", sourceTx: hashes.sourceTx });
  const starts = await Promise.allSettled([
    f.build().start("example"),
    f.build().start("example"),
  ]);
  assert.equal(
    starts.filter((start) => start.status === "fulfilled").length,
    1,
  );
  assert.equal((await f.build().resume("example")).phase, "partial");
  f.report(done);
  assert.equal((await f.build().resume("example")).phase, "awaiting-quote");
  assert.equal((await f.build().resume("example")).phase, "awaiting-quote");
  await f.build().quote("example");
  await assert.rejects(
    f.build().approve("example", "firm", contract, qrlWallet),
    /matching wallets/,
  );
  const approvals = await Promise.allSettled([
    f.build().approve("example", "firm", wallet, qrlWallet),
    f.build().approve("example", "firm", wallet, qrlWallet),
  ]);
  assert.equal(
    approvals.filter((approval) => approval.status === "fulfilled").length,
    1,
  );
  assert.equal((await f.build().resume("example")).phase, "deferred-credit");
  assert.deepEqual(f.counts(), [1, 1]);
});

void test("external refund stays terminal even after a duplicate DONE update", async () => {
  const f = fixture();
  f.report({ status: "REFUNDED", sourceTx: hashes.sourceTx });
  await f.build().create("refund", route);
  assert.equal((await f.build().start("refund")).phase, "refunded");
  f.report(done);
  assert.equal((await f.build().resume("refund")).phase, "refunded");
  assert.deepEqual(f.counts(), [1, 0]);
});

void test("a delivery receipt can only fund one journey", async () => {
  const f = fixture();
  await f.build().create("one", route);
  await f.build().create("two", route);
  assert.equal((await f.build().start("one")).phase, "awaiting-quote");
  await assert.rejects(f.build().start("two"), /changed/);
  assert.equal((await f.store.get("two"))?.phase, "external-submitting");
});

void test("route policy filters before ranking, and LI.FI dry-run never submits", async () => {
  let submissions = 0;
  const adapter = lifiAdapter(
    {
      quote: (_req, options) => {
        assert.equal(options.fee, 0.01);
        assert.equal(options.integrator, "QuantumBridge");
        return Promise.resolve([
          { ...route, id: "bad", estimatedOut: "1500", hubWallet: contract },
          { ...route, id: "best", estimatedOut: "1100" },
          { ...route, id: "faster", estimatedOut: "1100", seconds: 10 },
          { ...route, id: "bad-bridge", bridge: "unknown" },
        ]);
      },
      submit: () => {
        submissions++;
        return Promise.resolve(done);
      },
      lookup: () => Promise.resolve(done),
    },
    {
      chains: [route.sourceChain, route.hubChain],
      tokens: [token],
      bridges: [route.bridge],
      contracts: [contract],
      dryRun: true,
    },
  );
  const ranked = await planRoutes(registry, [adapter], route, () => 100);
  assert.deepEqual(
    ranked.map((entry) => entry.id),
    ["faster", "best"],
  );
  assert.deepEqual(
    await planRoutes(
      { ...registry, externalRoutingEnabled: false },
      [adapter],
      route,
      () => 100,
    ),
    [],
  );
  assert.deepEqual(await adapter.execute(route, "dry"), { status: "PENDING" });
  assert.equal(submissions, 0);
});

void test("lost source and swap submission responses reconcile without another send", async () => {
  const f = fixture();
  let sourceSends = 0;
  let swapSends = 0;
  const build = () =>
    journeyCoordinator({
      registry,
      store: f.store,
      adapters: [
        {
          ...f.adapter,
          execute: async () => {
            sourceSends++;
            await Promise.resolve();
            throw new Error("lost source response");
          },
        },
      ],
      verify: () => Promise.resolve(true),
      swap: {
        quote: () =>
          Promise.resolve({
            id: "firm",
            hubWallet: wallet,
            qrlWallet,
            hubToken: token,
            amountIn: "950",
            qrlOut: "5",
            expiresAt: 150,
          }),
        submit: async () => {
          swapSends++;
          await Promise.resolve();
          throw new Error("lost swap response");
        },
        inspect: () => Promise.resolve({ id: "order", phase: "htlc" }),
      },
      now: () => 100,
    });
  await build().create("lost", route);
  await assert.rejects(build().start("lost"), /lost source response/);
  assert.equal((await f.store.get("lost"))?.phase, "external-submitting");
  assert.equal((await build().resume("lost")).phase, "awaiting-quote");
  await build().quote("lost");
  await assert.rejects(
    build().approve("lost", "firm", wallet, qrlWallet),
    /lost swap response/,
  );
  assert.equal((await f.store.get("lost"))?.phase, "swap-submitting");
  assert.equal((await build().resume("lost")).phase, "htlc");
  assert.deepEqual([sourceSends, swapSends], [1, 1]);
});
