import {
  sourceAccount,
  type RouteAdapter,
  type RouteQuote,
  type RouteRequest,
  type SourceFamily,
  type TransferStatus,
} from "./routeAdapter.ts";
import { allowsRoute, type ChainRegistry } from "../routing/routePolicy.ts";

const DEFAULT_REFERRER_BPS = 0;

export interface MayanTransport {
  quote(
    request: RouteRequest,
    referral: { referrerBps: number; referrer?: string },
  ): Promise<readonly RouteQuote[]>;
  /** Decode the exact signed instruction/calldata and enforce both wallet
   * accounts, minimum net output, pinned contracts and referral settings. */
  submit(
    quote: RouteQuote,
    operationId: string,
    referral: { referrerBps: number; referrer?: string },
  ): Promise<TransferStatus>;
  lookup(operationId: string): Promise<TransferStatus>;
}

export function mayanAdapter(
  transport: MayanTransport,
  config: {
    registry: ChainRegistry;
    referrerBps?: number;
    referrers?: Partial<Record<SourceFamily, string>>;
    now?: () => number;
    dryRun?: boolean;
  },
): RouteAdapter {
  const { registry } = config;
  const referrerBps = config.referrerBps ?? DEFAULT_REFERRER_BPS;
  if (
    !Number.isSafeInteger(referrerBps) ||
    referrerBps < 0 ||
    referrerBps > 100
  )
    throw new Error("Mayan referral must be between 0 and 100 bps");
  const now = config.now ?? (() => Math.floor(Date.now() / 1000));
  const testnetSources = new Set([
    "84532",
    "solana-devnet",
    "sui-testnet",
    "10143",
  ]);
  function referral(chainId: string) {
    const chain = registry.externalChains.find(
      (item) => item.id === chainId && item.available,
    );
    if (
      registry.hubChainId !== "11155111" ||
      !registry.externalRoutingEnabled ||
      chain === undefined ||
      !testnetSources.has(chainId)
    )
      return null;
    const family = chain.family ?? "evm";
    if (referrerBps === 0) return { referrerBps };
    const referrer = config.referrers?.[family];
    return referrer !== undefined && sourceAccount(family, referrer)
      ? { referrerBps, referrer }
      : null;
  }
  const valid = (request: RouteRequest, quote: RouteQuote): boolean =>
    quote.adapter === "mayan" &&
    quote.bridge === "mayan" &&
    allowsRoute(registry, request, quote, now());
  return {
    id: "mayan",
    async quote(request) {
      const fee = referral(request.sourceChain);
      if (fee === null) return [];
      return (await transport.quote(request, fee)).filter((quote) =>
        valid(request, quote),
      );
    },
    async execute(quote, operationId) {
      const fee = referral(quote.sourceChain);
      if (fee === null || !valid(quote, quote))
        throw new Error("Unapproved Mayan transfer");
      return config.dryRun === true
        ? { status: "PENDING" }
        : transport.submit(quote, operationId, fee);
    },
    status: (id) => transport.lookup(id),
    resume: (id) => transport.lookup(id),
  };
}
