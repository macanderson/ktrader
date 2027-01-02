/**
 * What of all combinations was tried, how finely, and with what result. A region is one set
 * of columns: "price@1 + index-move@1/3" holds every rule with one condition on each, at any
 * cut and in any way to trade. A region that was never opened says so by not being here.
 */
import { featureKey } from "./rule"
import type { SearchRule } from "./rule"

export interface Region {
  /** Rules scored in it. */
  tried: number
  /** The highest t-value among them, to two digits. Zero when none earned anything. */
  best: number
  /** Rules that passed the first bar of their round. */
  passed: number
}

export type Coverage = Record<string, Region>

/** The columns of a rule, each once, in the order of the alphabet. */
export const regionOf = ({ when }: Pick<SearchRule, "when">): string =>
  [...new Set(when.map(featureKey))].sort().join(" + ")

export function cover(
  coverage: Coverage,
  region: string,
  { tried = 0, best = 0, passed = 0 }: Partial<Region>
): void {
  const was = coverage[region] ?? { tried: 0, best: 0, passed: 0 }
  coverage[region] = {
    tried: was.tried + tried,
    best: Math.max(was.best, Math.round(best * 100) / 100),
    passed: was.passed + passed,
  }
}

/** Two records as one: another round, or another part of this one. */
export function together(a: Coverage, b: Coverage): Coverage {
  const sum = { ...a }
  for (const [region, one] of Object.entries(b)) cover(sum, region, one)
  return sum
}

/** How many regions, and the best of them: what a page shows. */
export const coverageTotals = (
  coverage: Coverage
): { regions: number; tried: number } => ({
  regions: Object.keys(coverage).length,
  tried: Object.values(coverage).reduce((sum, { tried }) => sum + tried, 0),
})
