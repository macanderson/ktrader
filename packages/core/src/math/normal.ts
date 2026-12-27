/**
 * Standard normal distribution: density, cumulative distribution, survival
 * function and quantile, all in double precision.
 *
 * These sit under every probability the engine produces (the chance that the
 * settlement average finishes above a strike is a normal or Student-t tail), so
 * they are accurate far into the tails rather than "good enough near zero".
 */

const SQRT_2PI = 2.5066282746310002
const INV_SQRT_2PI = 0.3989422804014327

/** Density of the standard normal distribution at `x`. */
export function normPdf(x: number): number {
  return INV_SQRT_2PI * Math.exp(-0.5 * x * x)
}

/** Beyond this many standard deviations the continued fraction takes over. */
const TAIL_SWITCH = 3
/** Terms of the continued fraction; 40 gives full precision from 3 sigma out. */
const TAIL_TERMS = 40

/**
 * Upper tail of the standard normal, P(Z > x) for x >= 0.
 *
 * Two regimes, chosen so that the *relative* error stays near 1e-14 all the way
 * out (a 6-sigma tail of 1e-9 is still good to a dozen digits):
 * - up to 3 sigma: Hart's rational approximation as refined by West (2005);
 * - beyond: Laplace's continued fraction for the Mills ratio,
 *   P(Z > x) = pdf(x) / (x + 1/(x + 2/(x + 3/(x + ...)))).
 */
function upperTail(xabs: number): number {
  if (xabs > 39) return 0
  const exponential = Math.exp(-0.5 * xabs * xabs)
  if (xabs < TAIL_SWITCH) {
    let num = 3.52624965998911e-2 * xabs + 0.700383064443688
    num = num * xabs + 6.37396220353165
    num = num * xabs + 33.912866078383
    num = num * xabs + 112.079291497871
    num = num * xabs + 221.213596169931
    num = num * xabs + 220.206867912376
    let den = 8.83883476483184e-2 * xabs + 1.75566716318264
    den = den * xabs + 16.064177579207
    den = den * xabs + 86.7807322029461
    den = den * xabs + 296.564248779674
    den = den * xabs + 637.333633378831
    den = den * xabs + 793.826512519948
    den = den * xabs + 440.413735824752
    return (exponential * num) / den
  }
  let fraction = xabs
  for (let k = TAIL_TERMS; k >= 1; k--) fraction = xabs + k / fraction
  return exponential / fraction / SQRT_2PI
}

/** Cumulative distribution function of the standard normal, P(Z <= x). */
export function normCdf(x: number): number {
  if (Number.isNaN(x)) return Number.NaN
  const tail = upperTail(Math.abs(x))
  return x > 0 ? 1 - tail : tail
}

/**
 * Survival function of the standard normal, P(Z > x).
 * Use this instead of `1 - normCdf(x)` for large positive `x`: the subtraction
 * would round a 1e-17 tail probability to exactly zero.
 */
export function normSf(x: number): number {
  if (Number.isNaN(x)) return Number.NaN
  const tail = upperTail(Math.abs(x))
  return x > 0 ? tail : 1 - tail
}

// Coefficients of Acklam's rational approximation to the normal quantile.
const A = [
  -3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2,
  1.38357751867269e2, -3.066479806614716e1, 2.506628277459239,
] as const
const B = [
  -5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2,
  6.680131188771972e1, -1.328068155288572e1,
] as const
const C = [
  -7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838,
  -2.549732539343734, 4.374664141464968, 2.938163982698783,
] as const
const D = [
  7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996,
  3.754408661907416,
] as const
const P_LOW = 0.02425

function tailQuantile(q: number): number {
  return (
    (((((C[0] * q + C[1]) * q + C[2]) * q + C[3]) * q + C[4]) * q + C[5]) /
    ((((D[0] * q + D[1]) * q + D[2]) * q + D[3]) * q + 1)
  )
}

/**
 * Quantile (inverse CDF) of the standard normal: the `x` with P(Z <= x) = p.
 * Acklam's approximation (relative error 1.2e-9) polished with one Halley step
 * against the accurate tail function, which brings it to double precision.
 * Returns -Infinity for p = 0, +Infinity for p = 1 and NaN outside [0, 1].
 */
export function normInv(p: number): number {
  if (Number.isNaN(p) || p < 0 || p > 1) return Number.NaN
  if (p === 0) return Number.NEGATIVE_INFINITY
  if (p === 1) return Number.POSITIVE_INFINITY

  let x: number
  if (p < P_LOW) {
    x = tailQuantile(Math.sqrt(-2 * Math.log(p)))
  } else if (p <= 1 - P_LOW) {
    const q = p - 0.5
    const r = q * q
    x =
      ((((((A[0] * r + A[1]) * r + A[2]) * r + A[3]) * r + A[4]) * r + A[5]) *
        q) /
      (((((B[0] * r + B[1]) * r + B[2]) * r + B[3]) * r + B[4]) * r + 1)
  } else {
    x = -tailQuantile(Math.sqrt(-2 * Math.log1p(-p)))
  }

  // One Halley step. The error is measured in whichever tail is the small one,
  // so no precision is lost to cancellation near p = 1.
  const error = x <= 0 ? normCdf(x) - p : 1 - p - normSf(x)
  const u = error * SQRT_2PI * Math.exp(0.5 * x * x)
  return x - u / (1 + 0.5 * x * u)
}
