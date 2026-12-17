export interface FinalityBudget {
  inclusion: number;
  finality: number;
  retry: number;
  maxAge?: number;
}
export interface FinalityCheckpoint {
  timestamp: number;
  hash: string;
}
export interface CanonicalBlockTag {
  blockHash: string;
  requireCanonical: true;
}
export const finalityBudget: Record<"eth" | "qrl", FinalityBudget>;
export function finalityBudgetFor(qrlChainId: string): typeof finalityBudget;
export const finalitySlack: number;
export function maximumWindows(
  responder?: string,
  initiator?: string,
): { responder: number; initiator: number };
export function timelockWindows(
  initiator: FinalityBudget,
  responder: FinalityBudget,
  slack?: number,
): {
  responderWindow: number;
  initiatorWindow: number;
};
export function minimumInitiatorWindow(
  chain: FinalityBudget,
  responderWindow: number,
  slack?: number,
): number;
export function checkFinalityHealth(
  chain: FinalityBudget,
  checkpoint: FinalityCheckpoint | null | undefined,
  now: number,
): boolean;
export function canRevealSecret(
  chain: FinalityBudget,
  checkpoint: FinalityCheckpoint | null | undefined,
  now: number,
  timeout: number,
  configuredMargin?: number,
): boolean;
export function readFinalized<T>(
  chain: "eth" | "qrl",
  request: (method: string, params: unknown[]) => Promise<unknown>,
  read: (tag: CanonicalBlockTag) => Promise<T>,
  now?: () => number,
  options?: {
    budget?: FinalityBudget;
    fallback?: (
      checkpoint: FinalityCheckpoint & { number: string },
    ) => Promise<T>;
  },
): Promise<{ checkpoint: FinalityCheckpoint & { number: string }; state: T }>;
export class RpcResponseError extends Error {
  constructor(method: string, code: unknown, message: string);
}
type Request = (method: string, params: unknown[]) => Promise<unknown>;
export function verifyCanonicalReceipt(
  chain: "eth" | "qrl",
  request: Request,
  checkpoint: { number: string },
  txHash: string,
): Promise<{ blockNumber: string; blockHash: string; logs: unknown }>;
export function readPrunedSwap<
  T extends {
    status: number;
    initiator: string;
    recipient: string;
    token: string;
    amount: bigint;
    timeout: number;
    preimage: string;
  },
>(
  chain: "eth" | "qrl",
  request: Request,
  checkpoint: { number: string },
  readLatest: () => Promise<T>,
  lock: {
    address: string;
    topic: string;
    hashlock: string;
    claimedTopic?: string;
    allowUnused?: boolean;
  },
): Promise<T>;
