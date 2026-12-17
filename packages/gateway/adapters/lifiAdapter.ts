import {
  same,
  type RouteAdapter,
  type RouteQuote,
  type RouteRequest,
  type TransferStatus,
} from "./routeAdapter.ts";

/** Normalize the provider at this boundary. The client owns wallet consent,
 * decoding and validating calldata, and idempotent submission. Its lookup
 * never sends transactions. A mock implements this same interface. */
export interface LifiClient {
  quote(
    request: RouteRequest,
    options: {
      integrator: string;
      fee: number;
      allowBridges: readonly string[];
    },
  ): Promise<readonly RouteQuote[]>;
  submit(quote: RouteQuote, operationId: string): Promise<TransferStatus>;
  lookup(operationId: string): Promise<TransferStatus>;
}

export function lifiAdapter(
  client: LifiClient,
  config: {
    chains: readonly string[];
    tokens: readonly string[];
    bridges: readonly string[];
    contracts: readonly string[];
    integrator?: string;
    fee?: number;
    dryRun?: boolean;
  },
): RouteAdapter {
  const integrator = config.integrator ?? "QuantumBridge";
  const fee = config.fee ?? 0.01;
  if (!Number.isFinite(fee) || fee < 0 || fee >= 1)
    throw new Error("Invalid LI.FI fee");
  const acceptsToken = (token: string): boolean =>
    config.tokens.some((item) => same(item, token));
  const allowed = (quote: RouteQuote): boolean =>
    quote.adapter === "lifi" &&
    config.chains.includes(quote.sourceChain) &&
    config.chains.includes(quote.hubChain) &&
    acceptsToken(quote.sourceToken) &&
    acceptsToken(quote.hubToken) &&
    config.bridges.includes(quote.bridge) &&
    config.contracts.some((contract) => same(contract, quote.sourceContract));
  return {
    id: "lifi",
    async quote(request) {
      if (
        !config.chains.includes(request.sourceChain) ||
        !acceptsToken(request.sourceToken)
      )
        return [];
      const quotes = await client.quote(request, {
        integrator,
        fee,
        allowBridges: config.bridges,
      });
      return quotes.filter(allowed);
    },
    async execute(quote, operationId) {
      if (!allowed(quote)) throw new Error("Unapproved LI.FI route");
      if (config.dryRun === true) return { status: "PENDING" };
      return client.submit(quote, operationId);
    },
    resume: (operationId) => client.lookup(operationId),
    status: (operationId) => client.lookup(operationId),
  };
}
