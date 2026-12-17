import { BPS, calculateExactQuote, type Ratio } from "./pricingMath.js";

export function riskAdjustedQuote(args: {
  mid: Ratio;
  units: bigint;
  decimals: number;
  side: "buy" | "sell";
  platformFee: bigint;
  makerSpread: bigint;
  gasBuffer: bigint;
  volatilityRisk: bigint;
  inventorySkew: bigint;
}): { qrlWei: bigint; withoutPlatformFee: bigint } | null {
  const base =
    args.makerSpread +
    args.gasBuffer +
    args.volatilityRisk +
    args.inventorySkew;
  const total = base + args.platformFee;
  if (
    [
      args.makerSpread,
      args.gasBuffer,
      args.volatilityRisk,
      args.inventorySkew,
      args.platformFee,
    ].some((bps) => bps < 0n) ||
    total >= BPS
  )
    return null;
  const amount = (spread: bigint) =>
    calculateExactQuote(args.mid, args.units, args.decimals, spread, args.side);
  return { qrlWei: amount(total), withoutPlatformFee: amount(base) };
}

export function divergenceBps(a: Ratio, b: Ratio): bigint {
  const x = a.numerator * b.denominator;
  const y = b.numerator * a.denominator;
  const low = x < y ? x : y;
  const difference = x > y ? x - y : y - x;
  return (difference * BPS + low - 1n) / low;
}

export function canAcceptQuote(args: {
  finalityHealthy: boolean;
  priceAtS: number | null;
  nowS: number;
  maxAgeS: number;
  divergence: bigint;
  maxDivergence: bigint;
}): boolean {
  const age = args.priceAtS === null ? 0 : args.nowS - args.priceAtS;
  return (
    args.finalityHealthy &&
    Number.isSafeInteger(age) &&
    age >= 0 &&
    age <= args.maxAgeS &&
    args.divergence <= args.maxDivergence
  );
}
