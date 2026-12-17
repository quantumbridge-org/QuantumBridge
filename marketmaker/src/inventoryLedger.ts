import type { AssetSymbol } from "./assets.js";
import type { ManagedOrder } from "./policy.js";
import type { StateFile } from "./state.js";

export type InventoryAsset = AssetSymbol | "QRL";
export interface InventoryFunds {
  balance: bigint;
  reserve: bigint;
}

export function inventoryAsset(
  order: Pick<ManagedOrder, "direction" | "asset">,
): InventoryAsset {
  return order.direction === "eth->qrl" ? order.asset : "QRL";
}

export function pendingCommitments(
  orders: readonly ManagedOrder[],
  asset: InventoryAsset,
  exceptId?: string,
): bigint {
  return orders.reduce(
    (pending, order) =>
      order.id !== exceptId &&
      inventoryAsset(order) === asset &&
      order.inventoryEscrowed !== true &&
      (order.inventoryCommitted === true ||
        order.request !== undefined ||
        order.protocol?.selectedIntent !== undefined ||
        order.lockSentAt !== null)
        ? pending + BigInt(order.fromAmount)
        : pending,
    0n,
  );
}

export function availableInventory(
  funds: InventoryFunds,
  pending: bigint,
): bigint {
  const remaining = funds.balance - funds.reserve - pending;
  return remaining > 0n ? remaining : 0n;
}

/** These operations are synchronous under StateFile's single-writer lease.
 * Funds are checked against live in-memory commitments as part of the write. */
export class InventoryLedger {
  constructor(
    private readonly state: Pick<StateFile, "all" | "upsert" | "delete">,
  ) {}

  available(
    asset: InventoryAsset,
    funds: InventoryFunds,
    exceptId?: string,
  ): bigint {
    return availableInventory(
      funds,
      pendingCommitments(this.state.all(), asset, exceptId),
    );
  }

  reserve(order: ManagedOrder, funds: InventoryFunds): boolean {
    const current = this.state.all().find((row) => row.id === order.id);
    if (
      current !== undefined &&
      (inventoryAsset(current) !== inventoryAsset(order) ||
        current.fromAmount !== order.fromAmount)
    )
      throw new Error(
        "inventory reservation conflicts with the persisted order",
      );
    const amount = BigInt(order.fromAmount);
    if (
      amount <= 0n ||
      order.inventoryEscrowed === true ||
      this.available(inventoryAsset(order), funds, order.id) < amount
    )
      return false;
    this.state.upsert({ ...order, inventoryCommitted: true });
    order.inventoryCommitted = true;
    return true;
  }

  /** Called with a verified finalized escrow observation. A missing read
   * cannot change the reservation, and a nonfinalized send stays pending. */
  reconcile(order: ManagedOrder, escrowed: boolean): void {
    if (escrowed === (order.inventoryEscrowed === true)) return;
    this.state.upsert({ ...order, inventoryEscrowed: escrowed });
    order.inventoryEscrowed = escrowed;
  }

  /** Retire the durable order and its commitment in one operation. */
  release(orderId: string): void {
    this.state.delete(orderId);
  }
}
