import type {
  RouteAdapter,
  RouteQuote,
  RouteRequest,
} from "../adapters/routeAdapter.ts";
import { allowsRoute, type ChainRegistry } from "./routePolicy.ts";

export async function planRoutes(
  registry: ChainRegistry,
  adapters: readonly RouteAdapter[],
  request: RouteRequest,
  now: () => number,
): Promise<RouteQuote[]> {
  if (
    !registry.externalRoutingEnabled ||
    !registry.externalChains.some(
      (chain) => chain.id === request.sourceChain && chain.available,
    )
  )
    return [];
  const offers = await Promise.allSettled(
    adapters
      .filter((adapter) =>
        (registry.enabledAdapters ?? ["cctp", "mayan"]).includes(adapter.id),
      )
      .map(async (adapter) => ({
        id: adapter.id,
        quotes: await adapter.quote(request),
      })),
  );
  return offers
    .flatMap((offer) =>
      offer.status === "fulfilled"
        ? offer.value.quotes.filter(
            (quote) =>
              quote.adapter === offer.value.id &&
              allowsRoute(registry, request, quote, now()),
          )
        : [],
    )
    .sort((a, b) => {
      const netA = BigInt(a.estimatedOut);
      const netB = BigInt(b.estimatedOut);
      return netA > netB ? -1 : netA < netB ? 1 : a.seconds - b.seconds;
    });
}
