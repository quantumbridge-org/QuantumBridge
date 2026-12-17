import type { AssetSymbol } from "./assets.js";
import { BPS } from "./pricingMath.js";
import type { StateFile } from "./state.js";

export function calculateFees(
  amount: bigint,
  feeBps: bigint,
): { net: bigint; fee: bigint } {
  if (amount < 0n || feeBps < 0n || feeBps > BPS)
    throw new RangeError("invalid platform fee inputs");
  const fee = (amount * feeBps) / BPS;
  return { net: amount - fee, fee };
}

export interface AccruedFee {
  swapId: string;
  /** Pair asset. The accrued amount is always QRL wei on either side. */
  asset: AssetSymbol;
  qrlWei: string;
}

export function recordAccruedFee(
  state: Pick<StateFile, "accrueFee">,
  swapId: string,
  asset: AssetSymbol,
  qrlWei: bigint,
): void {
  if (qrlWei < 0n) throw new RangeError("negative platform fee");
  if (qrlWei > 0n)
    state.accrueFee({ swapId, asset, qrlWei: qrlWei.toString() });
}
