// @vitest-environment jsdom
// The in-progress swap screen carries no "Live contracts" card.

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ActiveSwap } from "@/lib/activeSwap";
import type { LegState } from "@/lib/htlc";

const sendRefund = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const releaseTake = vi.hoisted(() =>
  vi.fn(() => {
    throw new Error("order book offline");
  }),
);
const OWNER = "0x" + "ab".repeat(20);

vi.mock("@/lib/legSender", () => ({ makeSettlementSender: () => sendRefund }));
vi.mock("@/lib/orderbook", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/orderbook")>()),
  releaseTake,
}));

const HASHLOCK = `0x${"12".repeat(32)}`;

vi.mock("@/lib/htlc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/htlc")>();
  const state = (leg: "eth" | "qrl"): LegState => ({
    status: 1,
    initiator: leg === "eth" ? OWNER : actual.QRL_NATIVE_TOKEN,
    recipient: actual.nativeTokenForLeg(leg),
    token: actual.nativeTokenForLeg(leg),
    amount: 10n ** 18n,
    timeout: 1_900_000_000,
    preimage: `0x${"0".repeat(64)}`,
  });
  return {
    ...actual,
    getLegState: vi.fn((leg: "eth" | "qrl") => Promise.resolve(state(leg))),
    getSwapEvents: vi.fn(() => Promise.resolve([])),
    headTimestampS: vi.fn(() => Promise.resolve(1_900_000_001)),
    getBlockNumber: vi.fn().mockRejectedValue(new Error("offline test")),
  };
});

vi.mock("@/components/SwapFlow", () => ({
  SwapFlow: () => <div data-testid="swap-flow-stub" />,
}));

const { SwapStatusPage } = await import("./SwapStatusPage");
const { useEthWallet } = await import("@/hooks/useEthWallet");
const { useQrlWallet } = await import("@/hooks/useQrlWallet");

function Page({ swap, recovery }: { swap: ActiveSwap | null; recovery: boolean }) {
  const eth = useEthWallet();
  const qrl = useQrlWallet();
  return (
    <SwapStatusPage
      eth={recovery ? { ...eth, account: OWNER } : eth}
      qrl={qrl}
      swap={swap}
      setSwap={vi.fn()}
    />
  );
}

const mount = (swap: ActiveSwap | null, recovery = false) =>
  render(
    <MemoryRouter initialEntries={[`/swap/${HASHLOCK}${recovery ? "#refund" : ""}`]}>
      <Routes>
        <Route path="/swap/:hashlock" element={<Page swap={swap} recovery={recovery} />} />
      </Routes>
    </MemoryRouter>,
  );

afterEach(cleanup);

describe("SwapStatusPage contracts card", () => {
  it("is absent on the interactive in-progress view", async () => {
    const own: ActiveSwap = {
      role: "taker",
      termsBindingVersion: 1,
      orderId: "order-1",
      takerToken: null,
      direction: "eth->qrl",
      ethAsset: "ETH",
      fromAmount: "1",
      toAmount: "1",
      makerEthAccount: `0x${"aa".repeat(20)}`,
      makerQrlAccount: `Q${"c".repeat(128)}`,
      takerEthAccount: `0x${"bb".repeat(20)}`,
      takerQrlAccount: `Q${"d".repeat(128)}`,
      preimage: null,
      hashlock: HASHLOCK,
      initiatorTimeout: 1_900_000_000,
      responderTimeout: 1_899_990_000,
      createdAt: 1_800_000_000,
    };
    mount(own);
    await screen.findByTestId("swap-flow-stub");
    expect(screen.queryByText("Live contracts")).toBeNull();
  });
});

it("refunds an expired local escrow from its link with the order book offline", async () => {
  mount(null, true);
  fireEvent.click(await screen.findByRole("button", { name: /Refund on Sepolia/ }));
  await waitFor(() => expect(sendRefund).toHaveBeenCalledWith("eth", expect.any(String), 0n));
  expect(releaseTake).not.toHaveBeenCalled();
});
