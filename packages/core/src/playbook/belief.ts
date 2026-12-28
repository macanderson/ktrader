/**
 * What is known about one rule: how much it makes per contract after fees, and
 * how sure that is.
 *
 * Every rule starts out as a loser, because nearly all of the thousands we tested
 * were. Each result moves the belief a little, and what was learned fades, so a rule
 * can earn trust and lose it again. The profit is a general part plus one part per
 * market condition: a rule that pays in wild markets only is trusted only there.
 *
 * This is a Bayesian regression with a fading memory, updated one result at a time
 * (West and Harrison, "Bayesian Forecasting and Dynamic Models", 1997).
 */
import { normCdf } from "../math/normal"

const DAY = 86_400_000

export interface BeliefSettings {
  /** Where every rule starts, in price units per contract: the general part, then the difference each condition makes. */
  start: readonly number[]
  /** How far a rule usually is from that start, as one standard deviation per part. */
  spread: readonly number[]
  /** Days until half of what was learned has faded. */
  halfLife: number
  /** How much a single result swings, before any was seen, and how many results that guess is worth. */
  noise: number
  noiseWorth: number
}

export interface Belief {
  /** When the newest result became known. */
  ts: number
  results: number
  /** Best guess for each part. */
  mean: number[]
  /** How uncertain the parts are and how that hangs together: the covariance, row by row. */
  cov: number[]
  /** Variance of a single result around what was expected. */
  noise: number
}

export interface RuleResult {
  ts: number
  /** The conditions the rule traded in: 1 for the general part, then half a step up or down for each condition. */
  inputs: readonly number[]
  /** Profit after fees per contract, in price units. One result per window, however many trades it had. */
  net: number
}

export interface Outlook {
  /** Expected profit per contract after fees, and one standard deviation of doubt about it. */
  edge: number
  doubt: number
  /** Chance that the edge is above zero. */
  chance: number
}

const square = (x: number): number => x * x

/** Nothing is known yet, so nothing can fade: it is as good at any time. */
export const newBelief = (set: BeliefSettings): Belief => ({
  ts: 0,
  results: 0,
  mean: [...set.start],
  cov: set.spread.flatMap((sd, i) =>
    set.spread.map((_, j) => (i === j ? square(sd) : 0))
  ),
  noise: square(set.noise),
})

/** The belief as it stands later: part of what was learned has gone, and doubt has grown back. */
function fade(belief: Belief, set: BeliefSettings, ts: number): Belief {
  const days = Math.max(0, ts - belief.ts) / DAY
  if (days === 0) return belief
  const kept = 0.5 ** (days / set.halfLife)
  const start = newBelief(set)
  return {
    ...belief,
    ts,
    mean: belief.mean.map((mean, i) => {
      const from = start.mean[i] ?? 0
      return from + kept * (mean - from)
    }),
    cov: belief.cov.map(
      (cov, i) => square(kept) * cov + (1 - square(kept)) * (start.cov[i] ?? 0)
    ),
  }
}

/** The expected result under these conditions, its uncertainty, and how each part takes part in it. */
function expected(
  { mean, cov }: Belief,
  inputs: readonly number[]
): { edge: number; variance: number; share: number[] } {
  const size = mean.length
  const share = mean.map((_, i) =>
    inputs.reduce((sum, input, j) => sum + input * (cov[i * size + j] ?? 0), 0)
  )
  return {
    edge: inputs.reduce((sum, input, i) => sum + input * (mean[i] ?? 0), 0),
    variance: inputs.reduce(
      (sum, input, i) => sum + input * (share[i] ?? 0),
      0
    ),
    share,
  }
}

export function learn(
  belief: Belief,
  set: BeliefSettings,
  { ts, inputs, net }: RuleResult
): Belief {
  const before = fade(belief, set, ts)
  const { edge, variance, share } = expected(before, inputs)
  const total = variance + before.noise
  const surprise = net - edge
  const seen = set.noiseWorth + before.results
  return {
    ts: before.ts,
    results: before.results + 1,
    mean: before.mean.map(
      (mean, i) => mean + ((share[i] ?? 0) / total) * surprise
    ),
    cov: before.cov.map((cov, at) => {
      const j = at % share.length
      const i = (at - j) / share.length
      return cov - ((share[i] ?? 0) * (share[j] ?? 0)) / total
    }),
    noise: before.noise * (1 + (square(surprise) / total - 1) / (seen + 1)),
  }
}

/** What to expect of the rule at `ts` under these conditions. */
export function outlook(
  belief: Belief,
  set: BeliefSettings,
  ts: number,
  inputs: readonly number[]
): Outlook {
  const { edge, variance } = expected(fade(belief, set, ts), inputs)
  const doubt = Math.sqrt(variance)
  return { edge, doubt, chance: normCdf(edge / doubt) }
}
