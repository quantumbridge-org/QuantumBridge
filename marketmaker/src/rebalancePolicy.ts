import { BPS } from "./pricingMath.js";

export function calculateImbalance(available: bigint, target: bigint): bigint {
  if (target <= 0n || available >= target) return 0n;
  const capped = available > 0n ? available : 0n;
  return ((target - capped) * BPS) / target;
}

export function suggestRebalance(args: {
  available: bigint;
  target: bigint;
  minimum: bigint;
  maxSkewBps: bigint;
}): { halt: boolean; inventorySkew: bigint } {
  const imbalance = calculateImbalance(args.available, args.target);
  return {
    halt: args.available < args.minimum,
    inventorySkew: (imbalance * args.maxSkewBps + BPS - 1n) / BPS,
  };
}
