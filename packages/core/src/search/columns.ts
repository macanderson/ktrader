/**
 * From variables to sets of rows. A column is worked out once, cut at each threshold that
 * is asked for, and then forgotten: the sets are 32 times smaller.
 */
import { bitsFor, setBit } from "./bits"
import type { Bits } from "./bits"
import { offerAt, spreadAt } from "./looks"
import type { Looks, RowSide } from "./looks"
import { priceFromCents } from "../units"
import { conditionKey, featureKey } from "./rule"
import type { Condition, Feature } from "./rule"
import { variableOf } from "./variables"
import type { SearchVariable } from "./variables"

/** Why the order of a rule would leave before the bot has this variable. Null when it does not. */
export const lateProblem = (
  { id, knownAfterMs }: Pick<SearchVariable, "id" | "knownAfterMs">,
  { delayMs }: Pick<Looks, "delayMs">
): string | null =>
  knownAfterMs <= delayMs
    ? null
    : `${id} is known ${knownAfterMs} ms after the bar ended, and the order is out after ${delayMs} ms. Let it read the bar before.`

/** The value of a feature in each row. NaN where nobody knew it. */
export function columnOf(looks: Looks, feature: Feature): Float64Array {
  const { markets, each, rows } = looks
  const variable = variableOf(feature.variable)
  const late = lateProblem(variable, looks)
  if (late !== null) throw new Error(late)
  const { read, isMirrored } = variable
  const { lookback, transform } = feature
  const out = new Float64Array(rows)
  markets.forEach((market, at) => {
    for (let look = 0; look < each; look++) {
      const row = (at * each + look) * 2
      const yes = read(market, look, 0, lookback, looks)
      out[row] = yes
      out[row + 1] = isMirrored ? -yes : read(market, look, 1, lookback, looks)
    }
  })
  if (transform.kind === "now") return out

  const plain = out.slice()
  const back = transform.minutes
  for (let at = 0; at < markets.length; at++)
    for (let look = 0; look < each; look++)
      for (const side of [0, 1] as const) {
        const row = (at * each + look) * 2 + side
        const now = plain[row] ?? NaN
        if (look < back) out[row] = NaN
        else if (transform.kind === "change")
          out[row] = now - (plain[row - back * 2] ?? NaN)
        else {
          let size = 0
          for (let one = 1; one <= back; one++)
            size += Math.abs(plain[row - one * 2] ?? NaN)
          out[row] = size > 0 ? now / (size / back) : NaN
        }
      }
  return out
}

/** The rows at which a side can be bought at all: somebody offers it, and bid and ask do not cross. */
export function offeredRows(looks: Looks): Bits {
  const { markets, each, rows } = looks
  const bits = bitsFor(rows)
  markets.forEach((market, at) => {
    for (let look = 0; look < each; look++) {
      if (!(spreadAt(market, look) > 0)) continue
      for (const side of [0, 1] as const satisfies readonly RowSide[])
        if (offerAt(market, look, side) > 0)
          setBit(bits, (at * each + look) * 2 + side)
    }
  })
  return bits
}

/** Where a condition cuts its column: cents are typed, and the column counts price units. */
const cutOf = ({ variable, transform, threshold }: Condition): number =>
  transform.kind !== "relative" && variableOf(variable).unit === "cents"
    ? priceFromCents(threshold)
    : threshold

/** The rows at which a condition holds. */
export function rowsWhere(column: Float64Array, condition: Condition): Bits {
  const { comparison } = condition
  const threshold = cutOf(condition)
  const bits = bitsFor(column.length)
  const holds: (value: number) => boolean =
    comparison === "at_least"
      ? (value) => value >= threshold
      : comparison === "above"
        ? (value) => value > threshold
        : comparison === "at_most"
          ? (value) => value <= threshold
          : (value) => value < threshold
  for (let row = 0; row < column.length; row++)
    if (holds(column[row] ?? NaN)) setBit(bits, row)
  return bits
}

/**
 * The sets of conditions, each worked out when it is first asked for. Ask for all of them
 * at once (`prepare`): then every column is read once, however often it is cut.
 */
export interface ConditionSets {
  of(condition: Condition): Bits
  prepare(conditions: readonly Condition[]): void
  /** Sets kept so far. */
  size(): number
}

export function conditionSets(looks: Looks): ConditionSets {
  const sets = new Map<string, Bits>()
  function prepare(conditions: readonly Condition[]): void {
    const byFeature = new Map<string, Condition[]>()
    for (const one of conditions) {
      if (sets.has(conditionKey(one))) continue
      const key = featureKey(one)
      const same = byFeature.get(key)
      if (same) same.push(one)
      else byFeature.set(key, [one])
    }
    for (const same of byFeature.values()) {
      const [first] = same
      if (!first) continue
      const column = columnOf(looks, first)
      for (const one of same)
        sets.set(conditionKey(one), rowsWhere(column, one))
    }
  }
  return {
    prepare,
    of(condition) {
      const key = conditionKey(condition)
      const known = sets.get(key)
      if (known) return known
      prepare([condition])
      const made = sets.get(key)
      if (!made) throw new Error(`The rows of ${key} could not be worked out.`)
      return made
    },
    size: () => sets.size,
  }
}
