import {
  sameSource,
  sourceAccount,
  units,
  type RouteAdapter,
  type RouteQuote,
  type RouteRequest,
  type TransferStatus,
} from "./routeAdapter.ts";
import { allowsRoute, type ChainRegistry } from "../routing/routePolicy.ts";

export interface CctpTerms {
  sourceDomain: number;
  destinationDomain: number;
  sourceMessenger: string;
  destinationTransmitter: string;
  /** CCTP message amounts use six decimals, including Stellar burns. */
  burnAmount: string;
}
export interface CctpTransport {
  estimate(
    request: RouteRequest,
    terms: CctpTerms,
  ): Promise<{
    id: string;
    feeUsdc: string;
    gasUsdc: string;
    expiresAt: number;
    seconds: number;
  }>;
  /** Validate source chain identity, burn and recipient in the wallet request.
   * Persist the operation ID and recoverable evidence before the burn. */
  burn(
    quote: RouteQuote,
    terms: CctpTerms,
    operationId: string,
  ): Promise<TransferStatus>;
  /** Lookup only. An attested burn can be minted with separate consent. */
  lookup(operationId: string): Promise<TransferStatus>;
}

export function cctpAdapter(
  transport: CctpTransport,
  config: {
    registry: ChainRegistry;
    now?: () => number;
    dryRun?: boolean;
  },
): RouteAdapter {
  const { registry } = config;
  const now = config.now ?? (() => Math.floor(Date.now() / 1000));
  function terms(request: RouteRequest): CctpTerms | null {
    const source = registry.externalChains.find(
      (item) => item.id === request.sourceChain && item.available,
    );
    const family = source?.family ?? "evm";
    const hub = registry.cctpHub;
    const sourceMessenger = source?.contracts[0];
    const usdc = source?.tokens[0];
    if (
      request.hubAsset !== "USDC" ||
      hub === undefined ||
      source?.cctpDomain === undefined ||
      !Number.isSafeInteger(source.cctpDomain) ||
      source.cctpDomain <= 0 ||
      hub.domain !== 0 ||
      registry.hubChainId !== "11155111" ||
      !sourceAccount("evm", hub.messageTransmitter, true) ||
      !hub.tokenMessenger ||
      sourceMessenger === undefined ||
      usdc === undefined ||
      !sameSource(family, usdc, request.sourceToken) ||
      !units(request.amount)
    )
      return null;
    const amount = BigInt(request.amount);
    const scale = family === "stellar" ? 10n : 1n;
    if (amount <= 0n || amount % scale !== 0n) return null;
    return {
      sourceDomain: source.cctpDomain,
      destinationDomain: hub.domain,
      sourceMessenger,
      destinationTransmitter: hub.messageTransmitter,
      burnAmount: (amount / scale).toString(),
    };
  }
  function matches(quote: RouteQuote, transfer: CctpTerms): boolean {
    return (
      quote.adapter === "cctp" &&
      quote.bridge === "circle-cctp-v2" &&
      sameSource(
        quote.sourceFamily ?? "evm",
        quote.sourceContract,
        transfer.sourceMessenger,
      ) &&
      allowsRoute(registry, quote, quote, now()) &&
      quote.platformFee === "0" &&
      quote.minOut === quote.estimatedOut &&
      BigInt(quote.estimatedOut) + BigInt(quote.externalFee) ===
        BigInt(transfer.burnAmount)
    );
  }
  return {
    id: "cctp",
    async quote(request) {
      if (!registry.externalRoutingEnabled) return [];
      const transfer = terms(request);
      if (transfer === null) return [];
      const estimate = await transport.estimate(request, transfer);
      if (!units(estimate.feeUsdc) || !units(estimate.gasUsdc)) return [];
      const net = BigInt(transfer.burnAmount) - BigInt(estimate.feeUsdc);
      if (net <= 0n) return [];
      const sourceFamily =
        registry.externalChains.find((item) => item.id === request.sourceChain)
          ?.family ?? "evm";
      const quote: RouteQuote = {
        ...request,
        id: estimate.id,
        adapter: "cctp",
        bridge: "circle-cctp-v2",
        sourceFamily,
        hubChain: registry.hubChainId,
        hubToken: registry.hubTokens.USDC,
        sourceContract: transfer.sourceMessenger,
        recovery: "permissionless-mint",
        estimatedOut: net.toString(),
        minOut: net.toString(),
        expiresAt: estimate.expiresAt,
        seconds: estimate.seconds,
        externalFee: estimate.feeUsdc,
        platformFee: "0",
        estimatedGas: estimate.gasUsdc,
        feeCurrency: "USDC base units",
      };
      return matches(quote, transfer) ? [quote] : [];
    },
    async execute(quote, operationId) {
      const transfer = terms(quote);
      if (transfer === null || !matches(quote, transfer))
        throw new Error("Unapproved CCTP transfer");
      return config.dryRun === true
        ? { status: "PENDING" }
        : transport.burn(quote, transfer, operationId);
    },
    status: (id) => transport.lookup(id),
    resume: (id) => transport.lookup(id),
  };
}
