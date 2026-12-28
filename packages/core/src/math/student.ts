/**
 * Student's t distribution scaled to a variance of one, so that a distance in
 * standard deviations means the same as with the normal distribution but large
 * moves are likelier. Bitcoin's moves fit it far better than the normal curve.
 *
 * `nu` is the degrees of freedom: the lower, the fatter the tails. It has to be
 * above 2, below which there is no variance to scale. Bad input gives NaN.
 */
import { normInv } from "./normal"

/** Lanczos approximation of ln Γ(x) for x > 0, good to about 15 digits. */
const LANCZOS = [
  676.5203681218851, -1259.1392167224028, 771.3234287776531, -176.6150291621406,
  12.507343278686905, -0.13857109526572012, 9.984369578019572e-6,
  1.5056327351493116e-7,
]
const HALF_LN_2PI = 0.9189385332046727
const LN_GAMMA_HALF = 0.5723649429247001

function logGamma(x: number): number {
  let sum = 0.9999999999998099
  LANCZOS.forEach((c, i) => (sum += c / (x + i)))
  const t = x + 6.5
  return HALF_LN_2PI + (x - 0.5) * Math.log(t) - t + Math.log(sum)
}

/** Continued fraction of the incomplete beta function (Lentz's method). Converges fast for x below (a + 1) / (a + b + 2). */
function betaFraction(x: number, a: number, b: number): number {
  const nudge = (v: number) => (Math.abs(v) < 1e-300 ? 1e-300 : v)
  let c = 1
  let d = 1 / nudge(1 - ((a + b) * x) / (a + 1))
  let result = d
  for (let m = 1; m <= 1_000; m++) {
    const even = (m * (b - m) * x) / ((a + 2 * m - 1) * (a + 2 * m))
    d = 1 / nudge(1 + even * d)
    c = nudge(1 + even / c)
    result *= d * c
    const odd = (-(a + m) * (a + b + m) * x) / ((a + 2 * m) * (a + 2 * m + 1))
    d = 1 / nudge(1 + odd * d)
    c = nudge(1 + odd / c)
    result *= d * c
    if (Math.abs(d * c - 1) < 1e-15) break
  }
  return result
}

/** Chance of a value at or below `z` standard deviations. */
export function studentCdf(z: number, nu: number): number {
  if (Number.isNaN(z) || !(nu > 2)) return Number.NaN
  const half = nu / 2
  const t2 = (z * z * nu) / (nu - 2)
  // The same quantity from both ends: `near` is exact close to the middle, `far` in the tails.
  const near = 1 / (1 + nu / t2)
  const far = 1 / (1 + t2 / nu)
  const front = Math.exp(
    logGamma(half + 0.5) -
      logGamma(half) -
      LN_GAMMA_HALF +
      half * Math.log(far) +
      0.5 * Math.log(near)
  )
  const tail =
    far < (half + 1) / (half + 2.5)
      ? (front * betaFraction(far, half, 0.5)) / nu
      : 0.5 - front * betaFraction(near, 0.5, half)
  return z > 0 ? 1 - tail : tail
}

/** Density at `z` standard deviations. */
export function studentPdf(z: number, nu: number): number {
  if (!(nu > 2)) return Number.NaN
  const half = nu / 2
  return (
    Math.exp(
      logGamma(half + 0.5) -
        logGamma(half) -
        (half + 0.5) * Math.log1p((z * z) / (nu - 2))
    ) / Math.sqrt(Math.PI * (nu - 2))
  )
}

/** The distance in standard deviations that has a chance of `p` below it. */
export function studentInv(p: number, nu: number): number {
  if (!(nu > 2)) return Number.NaN
  let low = -Infinity
  let high = Infinity
  let z = normInv(p)
  for (let i = 0; i < 200 && Number.isFinite(z); i++) {
    const error = studentCdf(z, nu) - p
    if (error > 0) high = z
    else low = z
    // Newton's method, or halfway between the closest misses when that overshoots.
    const next = z - error / studentPdf(z, nu)
    const step = (next >= low && next <= high ? next : (low + high) / 2) - z
    z += step
    if (Math.abs(step) <= 1e-13 * Math.abs(z)) break
  }
  return z
}
