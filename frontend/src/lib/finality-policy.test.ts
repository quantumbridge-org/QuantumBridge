import { describe, expect, it, vi } from "vitest";
import {
  canRevealSecret,
  checkFinalityHealth,
  finalityBudget,
  maximumWindows,
  readFinalized,
  timelockWindows,
} from "../../../config/finality-policy.mjs";

describe("execution finality policy", () => {
  const now = 1_800_000_000;
  const hash = "0x" + "a".repeat(64);
  const checkpoint = { hash, timestamp: now - 30 };

  it("sizes each direction independently and increases the slow responder budget twice", () => {
    const { eth, qrl } = finalityBudget;
    const slow = { ...qrl, finality: 21_600 };
    expect(timelockWindows(eth, qrl)).toEqual({ responderWindow: 3540, initiatorWindow: 7080 });
    expect(timelockWindows(qrl, eth)).toEqual({ responderWindow: 4020, initiatorWindow: 8040 });
    expect(timelockWindows(eth, slow)).toEqual({ responderWindow: 45540, initiatorWindow: 91080 });
    expect(timelockWindows(slow, eth)).toEqual({ responderWindow: 25020, initiatorWindow: 50040 });
  });

  it("refuses missing, stale and future checkpoints and requires a strict reveal margin", () => {
    expect(checkFinalityHealth(finalityBudget.eth, null, now)).toBe(false);
    expect(
      checkFinalityHealth(finalityBudget.eth, { ...checkpoint, timestamp: now - 1501 }, now),
    ).toBe(false);
    expect(
      checkFinalityHealth(finalityBudget.eth, { ...checkpoint, timestamp: now + 31 }, now),
    ).toBe(false);
    expect(canRevealSecret(finalityBudget.eth, checkpoint, now, now + 2100)).toBe(false);
    expect(canRevealSecret(finalityBudget.eth, checkpoint, now, now + 2101)).toBe(true);
  });

  it("retains default wire limits and accepts explicitly longer windows", () => {
    expect(maximumWindows()).toEqual({ responder: 7200, initiator: 14400 });
    expect(maximumWindows("45540", "91080")).toEqual({ responder: 45540, initiator: 91080 });
    expect(() => maximumWindows("1e6", "0")).toThrow("Invalid finality policy maximum window");
  });

  it("pins a hash before reading and rejects a canonical mismatch after reading", async () => {
    const block = { hash, number: "0x4", timestamp: "0x" + checkpoint.timestamp.toString(16) };
    const request = vi
      .fn()
      .mockResolvedValueOnce(block)
      .mockResolvedValueOnce({ ...block, hash: "0x" + "b".repeat(64) });
    const read = vi.fn(() => Promise.resolve("open"));
    await expect(readFinalized("eth", request, read, () => now)).rejects.toThrow(
      "no longer canonical",
    );
    expect(request.mock.calls).toEqual([
      ["eth_getBlockByNumber", ["finalized", false]],
      ["eth_getBlockByNumber", ["0x4", false]],
    ]);
    expect(read).toHaveBeenCalledWith({ blockHash: hash, requireCanonical: true });
  });

  it("never reads an escrow or falls back to latest when finalized RPC fails", async () => {
    const request = vi.fn().mockRejectedValue(new Error("unavailable"));
    const read = vi.fn();
    await expect(readFinalized("qrl", request, read, () => now)).rejects.toThrow("unavailable");
    expect(request).toHaveBeenCalledExactlyOnceWith("qrl_getBlockByNumber", ["finalized", false]);
    expect(read).not.toHaveBeenCalled();
  });
});
