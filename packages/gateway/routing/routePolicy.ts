import {
  address,
  same,
  sameSource,
  sourceAccount,
  type SourceFamily,
  units,
  type HubAsset,
  type RouteQuote,
  type RouteRequest,
} from "../adapters/routeAdapter.ts";

export interface ExternalChain {
  id: string;
  name: string;
  family?: SourceFamily;
  cctpDomain?: number;
  available: boolean;
  tokens: readonly string[];
  contracts: readonly string[];
  liquidity: { min: string; max: string };
}
export interface ChainRegistry {
  hubChainId: string;
  hubTokens: Readonly<Record<HubAsset, string>>;
  externalRoutingEnabled: boolean;
  externalChains: readonly ExternalChain[];
  approvedBridges: readonly string[];
  enabledAdapters?: readonly string[];
  cctpHub?: {
    domain: number;
    tokenMessenger: string;
    messageTransmitter: string;
  };
}

export function allowsRoute(
  registry: ChainRegistry,
  request: RouteRequest,
  quote: RouteQuote,
  now: number,
): boolean {
  const chain = registry.externalChains.find(
    (candidate) => candidate.id === request.sourceChain,
  );
  const family = chain?.family ?? "evm";
  if (
    !registry.externalRoutingEnabled ||
    !(registry.enabledAdapters ?? ["cctp", "mayan"]).includes(quote.adapter) ||
    (quote.sourceFamily ?? "evm") !== family ||
    chain?.available !== true ||
    request.sourceChain === registry.hubChainId ||
    quote.sourceChain !== request.sourceChain ||
    quote.hubChain !== registry.hubChainId ||
    quote.hubAsset !== request.hubAsset ||
    !same(quote.hubToken, registry.hubTokens[request.hubAsset]) ||
    !sameSource(family, quote.sourceToken, request.sourceToken) ||
    !chain.tokens.some((token) =>
      sameSource(family, token, quote.sourceToken),
    ) ||
    !chain.contracts.some((contract) =>
      sameSource(family, contract, quote.sourceContract),
    ) ||
    !sourceAccount(family, quote.sourceContract, true) ||
    !address(request.hubWallet) ||
    !sourceAccount(family, request.sourceWallet) ||
    !same(quote.hubWallet, request.hubWallet) ||
    !sameSource(family, quote.sourceWallet, request.sourceWallet) ||
    !registry.approvedBridges.includes(quote.bridge) ||
    quote.recovery !==
      (quote.adapter === "cctp"
        ? "permissionless-mint"
        : "status-and-refund") ||
    !Number.isSafeInteger(quote.expiresAt) ||
    quote.expiresAt <= now ||
    !Number.isSafeInteger(quote.seconds) ||
    quote.seconds < 0 ||
    quote.id.length === 0 ||
    quote.amount !== request.amount ||
    ![
      quote.amount,
      quote.estimatedOut,
      quote.minOut,
      quote.externalFee,
      quote.platformFee,
      quote.estimatedGas,
      chain.liquidity.min,
      chain.liquidity.max,
    ].every(units)
  )
    return false;
  return (
    BigInt(quote.amount) > 0n &&
    BigInt(quote.amount) >= BigInt(chain.liquidity.min) &&
    BigInt(quote.amount) <= BigInt(chain.liquidity.max) &&
    BigInt(quote.minOut) > 0n &&
    BigInt(quote.minOut) <= BigInt(quote.estimatedOut)
  );
}
