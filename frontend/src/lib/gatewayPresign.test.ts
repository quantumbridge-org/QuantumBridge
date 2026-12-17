import registry from "../../../packages/gateway/config/chainRegistry.json";
import { BrowserProvider } from "ethers";
import { expect, it, vi } from "vitest";
import { ETH_LEG, QRL_LEG } from "@/config";
import { assertPreSign, makeLegSender, type LegSenderHandles } from "./legSender";

const eth = "0x" + "ab".repeat(20);
const other = "0x" + "ff".repeat(20);
const qrl = "Q" + "ab".repeat(64);
const data = "0x01020304";

function ethSender(chain = ETH_LEG.chainIdHex, beforeFunding?: LegSenderHandles["beforeFunding"]) {
  const wallet = new BrowserProvider({
    request: ({ method }) =>
      Promise.resolve(
        method === "eth_getBlockByNumber"
          ? { number: "0x0", hash: registry.hubGenesisHash }
          : chain,
      ),
  });
  const sendTransaction = vi.fn();
  wallet.getSigner = vi
    .fn()
    .mockResolvedValue({ getAddress: () => Promise.resolve(eth), sendTransaction });
  const send = makeLegSender({
    browserProvider: wallet,
    ensureSepolia: () => Promise.resolve(),
    qrlAccount: null,
    qrlTransport: null,
    qrlRequest: vi.fn(),
    beforeFunding,
  });
  return { send, sendTransaction };
}

it("does not open a wallet signature on a wrong Ethereum chain", async () => {
  const { send, sendTransaction } = ethSender("0x7a69");
  await expect(send("eth", data, 0n)).rejects.toThrow(/approved network/);
  expect(sendTransaction).not.toHaveBeenCalled();
});
it("does not ask the Ethereum wallet to send to an unapproved contract", async () => {
  const { send, sendTransaction } = ethSender();
  await expect(send("eth", data, 0n, other)).rejects.toThrow(/approved contract/);
  expect(sendTransaction).not.toHaveBeenCalled();
});
it("rejects a truncated QRL address before any wallet request", async () => {
  const qrlRequest = vi.fn();
  const send = makeLegSender({
    browserProvider: null,
    ensureSepolia: vi.fn(),
    qrlAccount: qrl.slice(0, 41),
    qrlTransport: null,
    qrlRequest,
  });
  await expect(send("qrl", data, 0n)).rejects.toThrow(/64-byte/);
  expect(qrlRequest).not.toHaveBeenCalled();
});
it("requires the same hub wallet even when signing on the QRL leg", () => {
  expect(() =>
    assertPreSign({
      leg: "qrl",
      chainId: BigInt(QRL_LEG.chainIdHex),
      target: QRL_LEG.htlc,
      account: qrl,
      data,
      hubWallet: eth,
      liveHubWallet: other,
    }),
  ).toThrow(/hub wallet/);
});
it("honors the finality and quote guard immediately before funding", async () => {
  const { send, sendTransaction } = ethSender(undefined, () =>
    Promise.reject(new Error("Quote expired or finality stalled")),
  );
  await expect(send("eth", data, 0n)).rejects.toThrow(/finality stalled/);
  expect(sendTransaction).not.toHaveBeenCalled();
});
