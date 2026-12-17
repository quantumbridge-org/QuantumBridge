export const BPS = 10_000n;
export const QRL_UNIT = 10n ** 18n;

export interface Ratio {
  numerator: bigint;
  denominator: bigint;
}

/** Decimal conversion before division. Supports the exponent form emitted by
 * JSON numbers and preserves exchange tickers supplied as strings. */
export function decimalRatio(value: number | string): Ratio | null {
  const parts = /^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(
    String(value).trim(),
  );
  if (
    parts?.[1] === undefined ||
    parts[1].length + (parts[2]?.length ?? 0) > 324
  )
    return null;
  const fractional = parts[2] ?? "";
  const exponent = Number(parts[3] ?? 0) - fractional.length;
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 648) return null;
  const digits = BigInt(parts[1] + fractional);
  if (digits === 0n) return null;
  return exponent >= 0
    ? { numerator: digits * 10n ** BigInt(exponent), denominator: 1n }
    : { numerator: digits, denominator: 10n ** BigInt(-exponent) };
}

export function usdCrossRate(
  base: number | string,
  qrl: number | string,
): Ratio | null {
  const a = decimalRatio(base);
  const b = decimalRatio(qrl);
  return a === null || b === null
    ? null
    : {
        numerator: a.numerator * b.denominator,
        denominator: a.denominator * b.numerator,
      };
}

/** Amount of QRL for a specified ETH-leg quantity. Round maker payments
 * down, and amounts the maker must receive up, once at the raw-unit boundary. */
export function calculateExactQuote(
  mid: Ratio,
  assetUnits: bigint,
  assetDecimals: number,
  spreadBps: bigint,
  side: "buy" | "sell",
): bigint {
  if (
    mid.numerator <= 0n ||
    mid.denominator <= 0n ||
    assetUnits < 0n ||
    !Number.isSafeInteger(assetDecimals) ||
    assetDecimals < 0 ||
    assetDecimals > 18 ||
    spreadBps < 0n ||
    spreadBps >= BPS
  )
    throw new RangeError("invalid exact quote inputs");
  const denominator = mid.denominator * 10n ** BigInt(assetDecimals) * BPS;
  const numerator =
    mid.numerator *
    assetUnits *
    QRL_UNIT *
    (side === "buy" ? BPS - spreadBps : BPS + spreadBps);
  return (numerator + (side === "sell" ? denominator - 1n : 0n)) / denominator;
}
