import { strict as assert } from "node:assert";
import { it } from "node:test";
import { configWith, makerHarness } from "./maker-test-harness.js";
import { PriceFeed } from "./price.js";
import { calculateExactQuote, usdCrossRate } from "./pricingMath.js";
import { calculateFees, recordAccruedFee } from "./feePolicy.js";
import { canAcceptQuote, riskAdjustedQuote } from "./riskPolicy.js";
import { InventoryLedger } from "./inventoryLedger.js";
import { calculateImbalance, suggestRebalance } from "./rebalancePolicy.js";

void it("prices USDC against $2500 QRL and rounds in the maker's favor", () => {
  const rate = usdCrossRate("1.00", "2.5e3");
  assert.ok(rate !== null);
  assert.equal(
    calculateExactQuote(rate, 1_000_000n, 6, 0n, "buy"),
    400_000_000_000_000n,
  );
  const fraction = { numerator: 1n, denominator: 3n };
  assert.equal(calculateExactQuote(fraction, 1n, 18, 0n, "buy"), 0n);
  assert.equal(calculateExactQuote(fraction, 1n, 18, 0n, "sell"), 1n);
  const args = {
    mid: rate,
    units: 1_000_000n,
    decimals: 6,
    platformFee: 100n,
    makerSpread: 50n,
    gasBuffer: 10n,
    volatilityRisk: 20n,
    inventorySkew: 5n,
  };
  assert.deepEqual(riskAdjustedQuote({ ...args, side: "buy" }), {
    qrlWei: 392_600_000_000_000n,
    withoutPlatformFee: 396_600_000_000_000n,
  });
  assert.deepEqual(riskAdjustedQuote({ ...args, side: "sell" }), {
    qrlWei: 407_400_000_000_000n,
    withoutPlatformFee: 403_400_000_000_000n,
  });
});

void it("conserves fees monotonically over 2048 deterministic randomized amounts", () => {
  let seed = 93n;
  function next(): bigint {
    seed = (seed * 6364136223846793005n + 1n) & ((1n << 64n) - 1n);
    return seed;
  }
  for (let i = 0; i < 2048; i += 1) {
    const amount = (next() << 64n) | next();
    const lower = next() % 10001n;
    const upper = lower + (next() % (10001n - lower));
    const { fee, net } = calculateFees(amount, upper);
    assert.ok(fee <= amount && fee >= calculateFees(amount, lower).fee);
    assert.equal(net + fee, amount);
  }
  assert.deepEqual(calculateFees(0n, 100n), { fee: 0n, net: 0n });
  assert.deepEqual(calculateFees(1000n, 100n), { fee: 10n, net: 990n });
  assert.throws(() => calculateFees(1n, 10001n), RangeError);
  assert.equal(
    configWith({ PLATFORM_FEE_BPS: "100" }).quoteRisk?.platformFee,
    100n,
  );
});

void it("atomically reserves across async admissions and reconciles without counting escrow twice", async () => {
  const h = await makerHarness();
  try {
    await h.engine.tick();
    const template = h.state.all()[0];
    assert.ok(template);
    const { protocol: _protocol, ...legacy } = template;
    const first = {
      ...legacy,
      direction: "eth->qrl" as const,
      id: "first",
      fromAmount: "600",
    };
    const second = { ...first, id: "second" };
    const funds = { balance: 1000n, reserve: 100n };
    const ledger = new InventoryLedger(h.state);
    const competing = (order: typeof first) =>
      Promise.resolve().then(() => ledger.reserve(order, funds));
    assert.deepEqual(await Promise.all([competing(first), competing(second)]), [
      true,
      false,
    ]);
    h.restart();
    const restored = new InventoryLedger(h.state);
    assert.equal(restored.available("ETH", funds), 300n);
    const persisted = h.state.all().find((row) => row.id === first.id);
    assert.ok(persisted);
    restored.reconcile(persisted, true);
    assert.equal(restored.available("ETH", { ...funds, balance: 400n }), 300n);
    restored.reconcile(persisted, false);
    assert.equal(restored.available("ETH", funds), 300n);
    restored.release(first.id);
    assert.equal(restored.reserve(second, funds), true);
  } finally {
    await h.close();
  }
});

void it("persists idempotent accrued fees after the order is retired", async () => {
  const h = await makerHarness();
  try {
    await h.engine.tick();
    const order = h.state.all()[0];
    assert.ok(order);
    recordAccruedFee(h.state, order.id, order.asset, 100n);
    h.state.delete(order.id);
    h.restart();
    recordAccruedFee(h.state, order.id, order.asset, 100n);
    assert.deepEqual(h.state.feeRecords(), [
      { swapId: order.id, asset: order.asset, qrlWei: "100" },
    ]);
    assert.throws(() => {
      recordAccruedFee(h.state, order.id, order.asset, 101n);
    }, /conflicting/);
  } finally {
    await h.close();
  }
});

void it("blocks stale, divergent and nonfinalizing quote inputs including divergent live feeds", async () => {
  const opts = {
    finalityHealthy: true,
    nowS: 100,
    maxAgeS: 20,
    maxDivergence: 500n,
    priceAtS: 90,
    divergence: 100n,
  };
  assert.equal(canAcceptQuote(opts), true);
  assert.equal(canAcceptQuote({ ...opts, priceAtS: 79 }), false);
  assert.equal(canAcceptQuote({ ...opts, divergence: 501n }), false);
  assert.equal(canAcceptQuote({ ...opts, finalityHealthy: false }), false);
  const feed = new PriceFeed({
    sources: [2500, 3000].map((usd) => ({
      name: String(usd),
      minIntervalS: 0,
      fetch: () =>
        Promise.resolve({ qrl: { usd }, assets: { USDC: { usd: 1 } } }),
    })),
    compareSources: true,
    refreshS: 1,
    maxAgeS: 20,
    staticMilli: null,
    timeoutMs: 50,
    log: () => undefined,
  });
  await feed.maybeRefresh(100);
  const mid = feed.currentExact(100, "USDC");
  assert.ok(mid !== null);
  assert.equal(
    calculateExactQuote(mid.rate, 10_000_000n, 6, 0n, "buy"),
    4_000_000_000_000_000n,
  );
  assert.equal(mid.divergence, 2000n);
  assert.equal(canAcceptQuote({ ...opts, divergence: mid.divergence }), false);
  assert.equal(feed.currentExact(121, "USDC"), null);
});

void it("gates new ladder listings on the finality callback", async () => {
  let healthy = false;
  const h = await makerHarness({
    quoteFinality: () => Promise.resolve(healthy),
  });
  try {
    await h.engine.tick();
    const orderCount = () => h.book.orders.size;
    assert.equal(orderCount(), 0);
    healthy = true;
    await h.engine.tick();
    assert.ok(orderCount() > 0);
  } finally {
    await h.close();
  }
});

void it("widens only the inventory-depleted side and halts below its minimum", () => {
  assert.equal(calculateImbalance(25n, 100n), 7500n);
  assert.deepEqual(
    suggestRebalance({
      available: 25n,
      target: 100n,
      minimum: 20n,
      maxSkewBps: 200n,
    }),
    { halt: false, inventorySkew: 150n },
  );
  assert.deepEqual(
    suggestRebalance({
      available: 19n,
      target: 100n,
      minimum: 20n,
      maxSkewBps: 200n,
    }),
    { halt: true, inventorySkew: 162n },
  );
  assert.deepEqual(
    suggestRebalance({
      available: 100n,
      target: 100n,
      minimum: 20n,
      maxSkewBps: 200n,
    }),
    { halt: false, inventorySkew: 0n },
  );
});
