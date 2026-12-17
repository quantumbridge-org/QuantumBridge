import {
  address,
  qrlAddress,
  same,
  sourceTransaction,
  sameSource,
  units,
  type RouteAdapter,
  type RouteQuote,
  type TransferStatus,
} from "../adapters/routeAdapter.ts";
import { allowsRoute, type ChainRegistry } from "../routing/routePolicy.ts";
import type {
  FirmQuote,
  Journey,
  JourneyStore,
} from "../storage/journeyStore.ts";
import type { ReceiptProof } from "./verifyReceipt.ts";

export type SwapProgress =
  "htlc" | "deferred-credit" | "completed" | "refunded";
export interface SwapPort {
  quote(journey: Journey): Promise<FirmQuote | null>;
  /** Must verify the maker-signed quote and use the bound wallet/amount. */
  submit(quote: FirmQuote, operationId: string): Promise<string>;
  /** Read-only recovery by operation ID and independent on-chain state. */
  inspect(
    operationId: string,
    swapId?: string,
  ): Promise<{ id: string; phase: SwapProgress; hashlock?: string } | null>;
}

export function journeyCoordinator(args: {
  registry: ChainRegistry;
  store: JourneyStore;
  adapters: readonly RouteAdapter[];
  verify: (
    route: RouteQuote,
    proof: ReceiptProof,
    id: string,
  ) => Promise<boolean>;
  swap: SwapPort;
  now: () => number;
}) {
  const { registry, store, adapters, verify, swap, now } = args;
  async function read(id: string): Promise<Journey> {
    const current = await store.get(id);
    if (current === null) throw new Error("Unknown journey");
    return current;
  }
  async function save(
    current: Journey,
    patch: Partial<Journey>,
  ): Promise<Journey> {
    const next = { ...current, ...patch, revision: current.revision + 1 };
    if (!(await store.save(next, current.revision)))
      throw new Error("Journey changed; reload before continuing");
    return next;
  }
  function adapter(route: RouteQuote): RouteAdapter {
    const match = adapters.find((candidate) => candidate.id === route.adapter);
    if (match === undefined) throw new Error("Route adapter unavailable");
    return match;
  }
  async function observe(
    current: Journey,
    update: TransferStatus,
  ): Promise<Journey> {
    if (
      update.sourceTx !== undefined &&
      !sourceTransaction(current.route.sourceFamily ?? "evm", update.sourceTx)
    )
      throw new Error("Invalid source transaction");
    if (
      current.sourceTx !== undefined &&
      update.sourceTx !== undefined &&
      !sameSource(
        current.route.sourceFamily ?? "evm",
        current.sourceTx,
        update.sourceTx,
      )
    )
      throw new Error("Conflicting source transaction");
    const source =
      update.sourceTx === undefined ? {} : { sourceTx: update.sourceTx };
    if (update.status === "DONE") {
      const proof = {
        sourceTx: update.sourceTx,
        hubTx: update.hubTx,
        received: update.received,
      };
      if (!(await verify(current.route, proof, current.id)))
        return current.phase === "verify-receipt"
          ? current
          : save(current, { ...source, phase: "verify-receipt" });
      return save(current, { ...source, proof, phase: "awaiting-quote" });
    }
    // Once a CCTP burn is observed, recovery ends in a mint. A claimed
    // refund from the status transport cannot close that journey.
    if (
      current.route.recovery === "permissionless-mint" &&
      update.status === "REFUNDED"
    )
      throw new Error("CCTP burn recovery requires mint reconciliation");
    const phase =
      update.status === "PARTIAL"
        ? "partial"
        : update.status === "REFUNDED"
          ? "refunded"
          : current.phase === "external-submitting"
            ? "external-pending"
            : current.phase;
    if (
      current.phase === phase &&
      (update.sourceTx === undefined || update.sourceTx === current.sourceTx)
    )
      return current;
    return save(current, { ...source, phase });
  }
  const quoteMatches = (
    quote: FirmQuote,
    current: Journey,
    proof: ReceiptProof,
  ): boolean =>
    quote.id.length > 0 &&
    Number.isSafeInteger(quote.expiresAt) &&
    quote.expiresAt > now() &&
    address(quote.hubWallet) &&
    qrlAddress(quote.qrlWallet) &&
    same(quote.hubWallet, current.route.hubWallet) &&
    same(quote.hubToken, current.route.hubToken) &&
    units(quote.amountIn) &&
    units(quote.qrlOut) &&
    BigInt(quote.qrlOut) > 0n &&
    BigInt(quote.amountIn) > 0n &&
    BigInt(quote.amountIn) <= BigInt(proof.received);
  return {
    async create(id: string, route: RouteQuote): Promise<Journey> {
      if (
        !/^[a-zA-Z0-9-]{1,80}$/.test(id) ||
        !allowsRoute(registry, route, route, now())
      )
        throw new Error("Unapproved or expired route");
      adapter(route);
      const created: Journey = { id, revision: 0, route, phase: "draft" };
      if (!(await store.save(created, null)))
        throw new Error("Journey already exists");
      return created;
    },
    async start(id: string): Promise<Journey> {
      const current = await read(id);
      if (current.phase !== "draft")
        throw new Error("Transfer already started");
      if (!allowsRoute(registry, current.route, current.route, now()))
        throw new Error("Route no longer approved");
      const selected = adapter(current.route);
      const pending = await save(current, { phase: "external-submitting" });
      return observe(
        pending,
        await selected.execute(pending.route, pending.id),
      );
    },
    async resume(id: string): Promise<Journey> {
      const current = await read(id);
      switch (current.phase) {
        case "external-submitting":
        case "external-pending":
        case "partial":
        case "verify-receipt":
          return observe(current, await adapter(current.route).resume(id));
        case "swap-submitting":
        case "htlc":
        case "deferred-credit": {
          const progress = await swap.inspect(id, current.swapId);
          if (
            progress === null ||
            (current.swapId !== undefined && current.swapId !== progress.id) ||
            (current.swapId === progress.id &&
              current.phase === progress.phase &&
              current.swapHashlock === progress.hashlock)
          )
            return current;
          return save(current, {
            phase: progress.phase,
            swapId: progress.id,
            ...(progress.hashlock === undefined
              ? {}
              : { swapHashlock: progress.hashlock }),
          });
        }
        default:
          return current;
      }
    },
    async quote(id: string): Promise<Journey> {
      const current = await read(id);
      if (
        (current.phase !== "awaiting-quote" &&
          current.phase !== "awaiting-approval") ||
        current.proof === undefined ||
        !(await verify(current.route, current.proof, id))
      )
        throw new Error("A verified hub receipt is required");
      const quote = await swap.quote(current);
      if (quote === null || !quoteMatches(quote, current, current.proof))
        throw new Error("No fresh firm swap quote");
      return save(current, { phase: "awaiting-approval", quote });
    },
    async approve(
      id: string,
      quoteId: string,
      hubWallet: string,
      qrlWallet: string,
    ): Promise<Journey> {
      const current = await read(id);
      const { proof, quote } = current;
      if (
        current.phase !== "awaiting-approval" ||
        quote === undefined ||
        proof === undefined ||
        quote.id !== quoteId ||
        !same(quote.hubWallet, hubWallet) ||
        !same(quote.qrlWallet, qrlWallet) ||
        !(await verify(current.route, proof, id)) ||
        !quoteMatches(quote, current, proof)
      )
        throw new Error(
          "Fresh quote, verified receipt and matching wallets are required",
        );
      const pending = await save(current, { phase: "swap-submitting" });
      return save(pending, {
        phase: "htlc",
        swapId: await swap.submit(quote, id),
      });
    },
  };
}
