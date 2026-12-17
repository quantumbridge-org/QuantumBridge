import { readFinalized } from "../../../config/finality-policy.mjs";
import type { SwapPort } from "../../../packages/gateway/settlement/journeyCoordinator.ts";
import type { FirmQuote } from "../../../packages/gateway/storage/journeyStore.ts";
import { ETH_ASSETS, ETH_LEG, finalityBudget, QRL_LEG, QUOTE_SIGNERS } from "@/config";
import { loadActiveSwap, saveActiveSwap, type ActiveSwap } from "@/lib/activeSwap";
import {
  ethRpc,
  qrlRpc,
  getFinalizedLegState,
  getCredit,
  getCreditedForSwap,
  NATIVE_TOKEN,
  QRL_NATIVE_TOKEN,
  SwapStatus,
} from "@/lib/htlc";
import { planSwap } from "@/lib/madeToSizePricing";
import { listQuotes, authenticateOrder, fetchOrderRaw, postSwapRequest } from "@/lib/orderbook";
import { QuoteBook } from "@/lib/quoteBook";
import { deriveSwapRequestIds, orderSigningSchemeForWallet } from "@/lib/orderSigning";
import { runSwapRequest } from "@/lib/swapRequestFlow";
import { takeSignedOrder } from "@/components/signedOrderFlow";
import { assertPreSign } from "./legSender";
import { assertQrlNetwork } from "./qrlNetwork";
import { sameAddr } from "./swapMachine";

interface SwapWallets {
  hubWallet: string | null;
  qrlWallet: string | null;
  ensureSepolia: () => Promise<void>;
  qrlRequest: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
  qrlWalletRdns: string | null;
}

const now = () => Math.floor(Date.now() / 1000);

/** Reuses the authenticated made-to-size flow. Resume reads the
 * saved take and on-chain state; it never retries a signature or a request. */
export function quantaSwapPort(
  readWallets: () => SwapWallets,
  onTaken: (swap: ActiveSwap) => void,
): SwapPort {
  const book = new QuoteBook(QUOTE_SIGNERS);
  return {
    async quote(journey) {
      if (journey.proof === undefined || loadActiveSwap() !== null) return null;
      const { hubWallet, qrlWallet } = readWallets();
      if (!hubWallet || !qrlWallet || !sameAddr(hubWallet, journey.route.hubWallet)) return null;
      book.ingest(await listQuotes(), performance.now());
      const candidates = book.live(performance.now()).flatMap(({ verified }) => {
        if (
          verified.quote.asset !== journey.route.hubAsset ||
          verified.auth.expiresAt <= now() ||
          verified.auth.issuedAt > now() + 30 ||
          journey.proof === undefined
        )
          return [];
        const planned = planSwap({
          quote: verified.quote,
          quoteDigest: verified.quoteDigest,
          give: "asset",
          typed: "pay",
          typedUnits: BigInt(journey.proof.received),
        });
        return planned.ok
          ? [
              {
                id: verified.quoteDigest,
                hubWallet,
                qrlWallet,
                hubToken: journey.route.hubToken,
                amountIn: planned.plan.pay.toString(),
                qrlOut: planned.plan.receive.toString(),
                expiresAt: verified.auth.expiresAt,
              } satisfies FirmQuote,
            ]
          : [];
      });
      return candidates.reduce<FirmQuote | null>(
        (best, next) => (best === null || BigInt(next.qrlOut) > BigInt(best.qrlOut) ? next : best),
        null,
      );
    },
    async submit(quote, operationId) {
      if (loadActiveSwap() !== null) throw new Error("An existing swap must be recovered first");
      const { ensureSepolia } = readWallets();
      await ensureSepolia();
      const checkWallets = (): SwapWallets => {
        const wallet = readWallets();
        if (
          wallet.hubWallet === null ||
          wallet.qrlWallet === null ||
          !sameAddr(wallet.qrlWallet, quote.qrlWallet) ||
          quote.expiresAt <= now()
        )
          throw new Error("The gateway quote expired or the wallet account changed");
        assertPreSign({
          leg: "eth",
          chainId: BigInt(ETH_LEG.chainIdHex),
          target: ETH_LEG.htlc,
          account: wallet.hubWallet,
          data: "0x",
          hubWallet: quote.hubWallet,
          liveHubWallet: wallet.hubWallet,
        });
        assertPreSign({
          leg: "qrl",
          chainId: BigInt(QRL_LEG.chainIdHex),
          target: QRL_LEG.htlc,
          account: wallet.qrlWallet,
          data: "0x",
        });
        return wallet;
      };
      const checkFinality = async () => {
        const wallet = checkWallets();
        await Promise.all([
          readFinalized("eth", ethRpc, () => Promise.resolve()),
          readFinalized("qrl", qrlRpc, () => Promise.resolve(), undefined, {
            budget: finalityBudget.qrl,
          }),
          assertQrlNetwork((method, params) => wallet.qrlRequest({ method, params })),
        ]);
        return checkWallets();
      };
      await checkFinality();
      book.ingest(await listQuotes(), performance.now());
      const match = book
        .live(performance.now())
        .find(
          ({ verified }) =>
            verified.quoteDigest === quote.id && verified.auth.expiresAt === quote.expiresAt,
        );
      if (match === undefined) throw new Error("The signed maker quote has changed");
      const { verified, signer } = match;
      const asset = ETH_ASSETS[verified.quote.asset];
      if ((asset.address ?? "native").toLowerCase() !== quote.hubToken.toLowerCase())
        throw new Error("The signed quote uses a different asset");
      const pricing = planSwap({
        quote: verified.quote,
        quoteDigest: verified.quoteDigest,
        give: "asset",
        typed: "pay",
        typedUnits: BigInt(quote.amountIn),
      });
      if (!pricing.ok || pricing.plan.receive.toString() !== quote.qrlOut)
        throw new Error("The signed quote has different amounts");
      const taker = { takerEthAccount: quote.hubWallet, takerQrlAccount: quote.qrlWallet };
      const makerNow = () => book.makerNow(signer.qrl, performance.now()) ?? now();
      const nonce = Array.from(
        new Uint8Array(
          await crypto.subtle.digest(
            "SHA-256",
            new TextEncoder().encode("quantumbridge:" + operationId),
          ),
        ),
        (byte) => byte.toString(16).padStart(2, "0"),
      ).join("");
      const outcome = await runSwapRequest(
        {
          post: postSwapRequest,
          fetchOrder: fetchOrderRaw,
          authenticate: authenticateOrder,
          stop: () => loadActiveSwap() !== null,
          makerNow,
          mono: () => performance.now(),
          sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
          nonce: () => "0x" + nonce,
          signerFresh: () => quote.expiresAt > now(),
        },
        { plan: pricing.plan, quote: verified, taker, payout: "self" },
      );
      if (outcome.kind !== "order")
        throw new Error("No matching order was returned; check the journey before retrying");
      const wallet = await checkFinality();
      if (loadActiveSwap() !== null) throw new Error("An existing swap must be recovered first");
      const signingScheme = orderSigningSchemeForWallet(wallet.qrlWalletRdns);
      if (signingScheme === null) throw new Error("Connect a compatible QRL wallet");
      const persist = (record: ActiveSwap) => {
        const bound = { ...record, gatewayJourneyId: operationId };
        saveActiveSwap(bound);
        onTaken(bound);
      };
      const swap = await takeSignedOrder({
        order: outcome.order,
        asset: pricing.plan.asset,
        taker,
        signingScheme,
        walletRdns: wallet.qrlWalletRdns,
        request: async (request) => {
          const active = await checkFinality();
          return active.qrlRequest(request);
        },
        now: makerNow(),
        shareToken: deriveSwapRequestIds(outcome.request).shareToken,
        onRecovery: persist,
      });
      persist(swap);
      return outcome.order.id;
    },
    async inspect(operationId, swapId) {
      const local = loadActiveSwap();
      if (
        local?.gatewayJourneyId !== operationId ||
        local.orderId === null ||
        (swapId !== undefined && local.orderId !== swapId)
      )
        return null;
      const id = local.orderId;
      const { hashlock } = local;
      if (hashlock === null) return { id, phase: "htlc" };
      const [hub, target] = await Promise.all([
        getFinalizedLegState("eth", hashlock),
        getFinalizedLegState("qrl", hashlock),
      ]);
      const eth = hub.state;
      const qrl = target.state;
      const token = ETH_ASSETS[local.ethAsset].address ?? NATIVE_TOKEN;
      if (
        local.role !== "taker" ||
        local.direction !== "qrl->eth" ||
        eth.amount !== BigInt(local.toAmount) ||
        qrl.amount !== BigInt(local.fromAmount) ||
        !sameAddr(eth.initiator, local.takerEthAccount) ||
        !sameAddr(eth.recipient, local.makerEthAccount) ||
        !sameAddr(qrl.recipient, local.takerQrlAccount) ||
        !sameAddr(qrl.initiator, local.makerQrlAccount) ||
        !sameAddr(eth.token, token) ||
        !sameAddr(qrl.token, QRL_NATIVE_TOKEN)
      )
        return { id, hashlock, phase: "htlc" };
      if (eth.status === SwapStatus.Refunded) return { id, hashlock, phase: "refunded" };
      if (eth.status !== SwapStatus.Claimed || qrl.status !== SwapStatus.Claimed)
        return { id, hashlock, phase: "htlc" };
      const credited = await getCreditedForSwap(
        "qrl",
        qrl.token,
        qrl.recipient,
        hashlock,
        local.createdAt,
      );
      const balance = await getCredit("qrl", qrl.token, qrl.recipient, {
        blockHash: target.checkpoint.hash,
        requireCanonical: true,
      });
      // Without transaction-level attribution a nonzero balance can be
      // another swap's credit. Keep this payout unresolved conservatively.
      const phase = balance === 0n ? "completed" : credited > 0n ? "deferred-credit" : "htlc";
      return { id, hashlock, phase };
    },
  };
}
