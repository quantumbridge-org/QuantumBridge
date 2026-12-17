import { isArray, isRecord } from "@/utils/guards";
import registry from "../../../packages/gateway/config/chainRegistry.json";
import {
  cctpAdapter,
  mayanAdapter,
  type CctpTransport,
  type MayanTransport,
  journeyCoordinator,
  journeyStore,
  planRoutes,
  verifySettlement,
  type ChainRegistry,
  type JourneyStore,
  type RouteAdapter,
  type RouteRequest,
} from "../../../packages/gateway/index.ts";
import type { SwapPort } from "../../../packages/gateway/settlement/journeyCoordinator.ts";
import type { VerifyBridgeLink } from "../../../packages/gateway/settlement/verifyReceipt.ts";
import { ethRpc } from "./htlc";

export const gatewayRegistry: ChainRegistry = {
  ...registry,
  externalChains: registry.externalChains.map(({ family, ...chain }) => {
    if (family !== "evm" && family !== "solana" && family !== "sui" && family !== "stellar")
      throw new Error("Unknown gateway source family");
    return { ...chain, family };
  }),
};
export function browserJourneyStore(): JourneyStore {
  return journeyStore(window.localStorage, (run) =>
    navigator.locks.request("quantumbridge.journeys.v1", () => run()),
  );
}

export interface GatewayOptions {
  registry?: ChainRegistry;
  adapters?: readonly RouteAdapter[];
  cctp?: { transport: CctpTransport; dryRun?: boolean };
  mayan?: Omit<Parameters<typeof mayanAdapter>[1], "registry" | "now"> & {
    transport: MayanTransport;
  };
  verifyBridgeLink: VerifyBridgeLink;
  store?: JourneyStore;
}

export function createGatewayRuntime(options: GatewayOptions & { swap: SwapPort }) {
  const approved = options.registry ?? gatewayRegistry;
  // Hub settlement always uses this application's independently configured
  // Ethereum RPC. Custom external registries cannot change its chain or assets.
  if (
    approved.hubChainId !== gatewayRegistry.hubChainId ||
    approved.hubTokens.ETH !== gatewayRegistry.hubTokens.ETH ||
    approved.hubTokens.USDC !== gatewayRegistry.hubTokens.USDC
  )
    throw new Error("Gateway hub deployment mismatch");
  const store = options.store ?? browserJourneyStore();
  const now = () => Math.floor(Date.now() / 1000);
  const adapters = [
    ...(options.cctp
      ? [cctpAdapter(options.cctp.transport, { ...options.cctp, registry: approved, now })]
      : []),
    ...(options.mayan
      ? [mayanAdapter(options.mayan.transport, { ...options.mayan, registry: approved, now })]
      : []),
    ...(options.adapters ?? []),
  ];
  if (new Set(adapters.map((adapter) => adapter.id)).size !== adapters.length)
    throw new Error("Duplicate gateway adapter ID");
  const coordinator = journeyCoordinator({
    registry: approved,
    store,
    adapters,
    swap: options.swap,
    verify: (route, proof, operationId) =>
      verifySettlement({
        route,
        proof,
        operationId,
        readHub: ethRpc,
        hubGenesisHash: registry.hubGenesisHash,
        verifyBridgeLink: options.verifyBridgeLink,
      }),
    now,
  });
  return {
    registry: approved,
    store,
    coordinator,
    quote: (request: RouteRequest) => planRoutes(approved, adapters, request, now),
  };
}
export type GatewayRuntime = ReturnType<typeof createGatewayRuntime>;

export type ActivitySwapState =
  "pending" | "deferred-credit" | "completed" | "refunded" | "refund-ready";
export interface ActivitySwap {
  hashlock: string;
  asset: string;
  state: ActivitySwapState;
}
const historyKey = "quantumbridge.swap-history.v1";
export function swapHistory(): ActivitySwap[] {
  try {
    const rows: unknown = JSON.parse(localStorage.getItem(historyKey) ?? "[]");
    if (!isArray(rows)) return [];
    return rows.flatMap((row): ActivitySwap[] => {
      if (
        !isRecord(row) ||
        typeof row.hashlock !== "string" ||
        !/^0x[0-9a-f]{64}$/i.test(row.hashlock) ||
        typeof row.asset !== "string"
      )
        return [];
      const state = row.state;
      if (
        state !== "pending" &&
        state !== "deferred-credit" &&
        state !== "completed" &&
        state !== "refund-ready" &&
        state !== "refunded"
      )
        return [];
      return [{ hashlock: row.hashlock, asset: row.asset, state }];
    });
  } catch {
    return [];
  }
}
export function rememberSwap(entry: ActivitySwap): void {
  const current = swapHistory();
  const previous = current.find((row) => row.hashlock === entry.hashlock);
  if (previous?.state === entry.state || (entry.state === "pending" && previous !== undefined))
    return;
  localStorage.setItem(
    historyKey,
    JSON.stringify(
      [entry, ...current.filter((row) => row.hashlock !== entry.hashlock)].slice(0, 100),
    ),
  );
}
