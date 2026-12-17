// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router";
import type { Journey } from "../../../packages/gateway/storage/journeyStore.ts";
import { GatewayPage } from "./GatewayPage";
import { JourneyPage } from "./JourneyPage";
import { ActivityPage } from "./ActivityPage";
import { rememberSwap } from "@/lib/gateway";

const wallet = "0x" + "a".repeat(40);
const hashlock = "0x" + "a".repeat(64);
const journey: Journey = {
  id: "sample",
  revision: 3,
  phase: "deferred-credit",
  swapHashlock: hashlock,
  route: {
    id: "q",
    adapter: "lifi",
    bridge: "mock",
    sourceChain: "84532",
    hubChain: "11155111",
    sourceWallet: wallet,
    hubWallet: wallet,
    hubAsset: "USDC",
    sourceToken: "native",
    hubToken: "0x" + "b".repeat(40),
    sourceContract: wallet,
    recovery: "status-and-refund",
    estimatedOut: "990",
    minOut: "980",
    amount: "1000",
    expiresAt: 100,
    seconds: 10,
    externalFee: "10",
    platformFee: "0",
    estimatedGas: "4",
    feeCurrency: "base units",
  },
  proof: { sourceTx: hashlock, hubTx: hashlock, received: "988" },
};

afterEach(() => {
  cleanup();
  localStorage.clear();
});

it("previews a direct Sepolia route and hands the selected asset to QuantaSwap", () => {
  render(
    <MemoryRouter>
      <GatewayPage wallet={null} />
    </MemoryRouter>,
  );
  fireEvent.change(screen.getByLabelText("Source asset"), { target: { value: "USDC" } });
  expect(screen.getByText(/USDC on Sepolia to QRL/)).toBeTruthy();
  expect(screen.getByText("External fee")).toBeTruthy();
  expect(screen.getByText("QuantumBridge fee")).toBeTruthy();
  expect(screen.getByText("Estimated gas")).toBeTruthy();
  expect(screen.getByRole("link", { name: "View firm QRL offers" }).getAttribute("href")).toBe(
    "/?asset=USDC",
  );
});

it("restores independent verification and shows a deferred withdrawal on the journey", async () => {
  localStorage.setItem("quantumbridge.journeys.v1", JSON.stringify([journey]));
  render(
    <MemoryRouter initialEntries={["/journey/sample"]}>
      <Routes>
        <Route path="/journey/:id" element={<JourneyPage hubWallet={wallet} qrlWallet={null} />} />
      </Routes>
    </MemoryRouter>,
  );
  expect(await screen.findByText("Hub receipt independently verified")).toBeTruthy();
  expect(screen.getByText("Deferred Credit - Ready to Withdraw")).toBeTruthy();
  expect(screen.queryByText("Finalized payout received")).toBeNull();
  expect(screen.getByRole("link", { name: "Withdraw Credit" }).getAttribute("href")).toContain(
    "#withdraw-credit",
  );
});

it("keeps resume, deferred credit and timeout recovery accessible in activity", async () => {
  localStorage.setItem("quantumbridge.journeys.v1", JSON.stringify([journey]));
  rememberSwap({ hashlock: "0x" + "b".repeat(64), asset: "ETH", state: "refund-ready" });
  render(
    <MemoryRouter>
      <ActivityPage />
    </MemoryRouter>,
  );
  expect(await screen.findByText("Deferred Credit - Ready to Withdraw")).toBeTruthy();
  expect(screen.queryByText("Finalized payout received")).toBeNull();
  expect(screen.getAllByRole("link", { name: "Resume" })).toHaveLength(2);
  expect(screen.getByRole("link", { name: "Withdraw Credit" }).getAttribute("href")).toContain(
    "#withdraw-credit",
  );
  expect(screen.getByRole("link", { name: "Refund" }).getAttribute("href")).toContain("#refund");
});
