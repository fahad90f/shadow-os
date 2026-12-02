// SPDX-License-Identifier: GPL-3.0-or-later
//
// The few C/C++ standard library behaviours the decision core depends on,
// reproduced exactly so that the TypeScript port gives bit-identical numbers
// and character-identical texts. Math.max/Math.min differ from std::max/
// std::min when a NaN is involved, and Number.prototype.toFixed rounds exact
// ties away from zero where printf rounds them to even (0.125 -> "0.13" vs
// "0.12"), so neither is used for anything the C++ computes.

/** std::max(a, b): (a < b) ? b : a. A NaN in `b` is ignored, one in `a` kept. */
export function stdMax(a: number, b: number): number {
  return a < b ? b : a;
}

/** std::min(a, b): (b < a) ? b : a. */
export function stdMin(a: number, b: number): number {
  return b < a ? b : a;
}

/** std::clamp(v, lo, hi): lo when v < lo, hi when hi < v, otherwise v (NaN stays NaN). */
export function stdClamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : hi < v ? hi : v;
}

/** Finite and above zero: the C++ core's usable(). */
export function usable(v: number): boolean {
  return Number.isFinite(v) && v > 0;
}

/** A C++ `int` taken from a number: truncated toward zero, as int(double) does. */
export function toInt(v: number): number {
  return Math.trunc(v);
}

const bits = new DataView(new ArrayBuffer(8));

/**
 * printf("%.*f", decimals, value), or "%+.*f" with `plus`, as glibc prints it:
 * the exact binary value rounded to `decimals` places, an exact tie rounded to
 * the even digit; "-" for any value with the sign bit set (so -0.001 with two
 * decimals is "-0.00"); "nan" and "inf" for the non-finite values. A negative
 * precision is taken as 6, as printf does.
 */
export function formatFixed(value: number, decimals: number, plus = false): string {
  bits.setFloat64(0, value);
  const hi = bits.getUint32(0);
  const lo = bits.getUint32(4);
  const sign = hi >>> 31 ? "-" : plus ? "+" : "";
  if (Number.isNaN(value)) return sign + "nan";
  if (!Number.isFinite(value)) return sign + "inf";
  const d = decimals >= 0 ? Math.trunc(decimals) : 6;

  // |value| = mantissa * 2^exponent, exactly.
  const biased = (hi >>> 20) & 0x7ff;
  let mantissa = (BigInt(hi & 0xfffff) << 32n) | BigInt(lo);
  let exponent: number;
  if (biased === 0) {
    exponent = -1074; // subnormal
  } else {
    mantissa |= 1n << 52n;
    exponent = biased - 1075;
  }
  const scale = 10n ** BigInt(d);
  let digits: bigint; // |value| * 10^d, rounded half to even
  if (exponent >= 0) {
    digits = (mantissa << BigInt(exponent)) * scale;
  } else {
    const numerator = mantissa * scale;
    const denominator = 1n << BigInt(-exponent);
    digits = numerator / denominator;
    const twiceRest = (numerator - digits * denominator) * 2n;
    if (twiceRest > denominator || (twiceRest === denominator && (digits & 1n) === 1n)) digits += 1n;
  }
  let text = digits.toString();
  if (d > 0) {
    text = text.padStart(d + 1, "0");
    text = text.slice(0, text.length - d) + "." + text.slice(text.length - d);
  }
  return sign + text;
}
