import type { RouteQuote } from "../adapters/routeAdapter.ts";
import type { ReceiptProof } from "../settlement/verifyReceipt.ts";

export interface FirmQuote {
  id: string;
  hubWallet: string;
  qrlWallet: string;
  hubToken: string;
  amountIn: string;
  qrlOut: string;
  expiresAt: number;
}
export type JourneyPhase =
  | "draft"
  | "external-submitting"
  | "external-pending"
  | "partial"
  | "verify-receipt"
  | "awaiting-quote"
  | "awaiting-approval"
  | "swap-submitting"
  | "htlc"
  | "deferred-credit"
  | "completed"
  | "refunded";
export interface Journey {
  id: string;
  revision: number;
  phase: JourneyPhase;
  route: RouteQuote;
  sourceTx?: string;
  proof?: ReceiptProof;
  quote?: FirmQuote;
  swapId?: string;
  swapHashlock?: string;
}

export interface JourneyStore {
  get(id: string): Promise<Journey | null>;
  list(): Promise<Journey[]>;
  /** Atomic compare-and-set. A null revision creates a fresh record. */
  save(journey: Journey, expectedRevision: number | null): Promise<boolean>;
}

export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}
export type Exclusive = <T>(operation: () => T) => Promise<T>;

const phases: readonly JourneyPhase[] = [
  "draft",
  "external-submitting",
  "external-pending",
  "partial",
  "verify-receipt",
  "awaiting-quote",
  "awaiting-approval",
  "swap-submitting",
  "htlc",
  "deferred-credit",
  "completed",
  "refunded",
];

export function journeyStore(
  storage: KeyValueStorage,
  exclusive: Exclusive,
): JourneyStore {
  const key = "quantumbridge.journeys.v1";
  const list = (): Journey[] => {
    const serialized = storage.getItem(key);
    if (serialized === null) return [];
    const values: unknown = JSON.parse(serialized);
    if (!Array.isArray(values)) throw new Error("Malformed journey history");
    return (values as Journey[]).map((entry) => {
      if (
        !entry ||
        typeof entry.id !== "string" ||
        !Number.isSafeInteger(entry.revision) ||
        entry.revision < 0 ||
        !phases.includes(entry.phase) ||
        !entry.route ||
        typeof entry.route.hubWallet !== "string"
      )
        throw new Error("Malformed journey history");
      return entry;
    });
  };
  return {
    get: (id) =>
      Promise.resolve(list().find((entry) => entry.id === id) ?? null),
    list: () => Promise.resolve(list()),
    save: (journey, expectedRevision) =>
      exclusive(() => {
        const entries = list();
        const existing = entries.find((entry) => entry.id === journey.id);
        if (
          (existing?.revision ?? null) !== expectedRevision ||
          journey.revision !==
            (expectedRevision === null ? 0 : expectedRevision + 1)
        )
          return false;
        if (
          journey.proof !== undefined &&
          entries.some(
            (entry) =>
              entry.id !== journey.id &&
              entry.proof?.hubTx.toLowerCase() ===
                journey.proof?.hubTx.toLowerCase(),
          )
        )
          return false;
        storage.setItem(
          key,
          JSON.stringify([
            ...entries.filter((entry) => entry.id !== journey.id),
            journey,
          ]),
        );
        return true;
      }),
  };
}
