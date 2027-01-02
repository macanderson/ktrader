/**
 * Whether a runner of the variables has heard an index for long enough. A variable over a span of
 * the index answers once 19 in 20 of the span's readings are there (`LEAST_KNOWN` in
 * `index-variables.ts`), and the averages of a contract once any one is. The table heard all of
 * them, a runner only those since it began: so it answers only when it heard all that is read.
 * "Since it began" is also since readings were lost with a connection: `noteReading` of the runner.
 *
 * `Variable` does not say how far back it reads, so that is told by its name here. A name that is
 * not known here waits for the longest span of the registry.
 */
import type { MarketFacts } from "@ktrader/core/variables/events"
import type { Registry, Variable } from "@ktrader/core/variables/registry"

const SECOND = 1_000

const SPAN =
  /^(?:index_(?:move|swing|trend|range|place_in_range|largest_move|move_per_s)|move_of_\w+|swing_to_close|edge_distance_moves)_(\d+)s$/
const CHANGE = /^index_move_per_s_change_(\d+)s$/
/** They read single readings, or none of those that may be missing: a number of theirs is right or null. */
const ONE_READING = new Set([
  "index_level",
  "index_age",
  "edge_distance",
  "edge_distance_bps",
  "average_fixed_share",
  "index_move_window_before",
])
/** They read every reading of the average that a contract settles on, as far as it is due. */
const AVERAGE =
  /^(?:average_(?:missing|so_far_bps|slack_bps)|edge_distance_moves_\d+s)$/

/** How far back a variable that reads the index reads it. */
export function lookBackOf(
  { name }: Pick<Variable, "name">,
  { spansSeconds, indexSpansSeconds }: Registry["settings"]
): { seconds: number; isAverage: boolean; isKnown: boolean } {
  const isAverage = AVERAGE.test(name)
  const known = (seconds: number) => ({ seconds, isAverage, isKnown: true })
  const change = CHANGE.exec(name)
  if (change) return known(2 * Number(change[1]))
  const span = SPAN.exec(name)
  if (span) return known(Number(span[1]))
  if (ONE_READING.has(name) || isAverage) return known(0)
  return {
    seconds: Math.max(
      2 * (spansSeconds.at(-1) ?? 0),
      indexSpansSeconds?.at(-1) ?? 0
    ),
    isAverage: true,
    isKnown: false,
  }
}

export interface Heard {
  settings: Registry["settings"]
  /** By column: `columnOf`. */
  variables: ReadonlyMap<string, Variable>
  /**
   * Since when every reading of this index has gone into the runner that a row of `ts` can read.
   * Undefined: none does, or the newest may be lost.
   */
  since: (index: string, ts: number) => number | undefined
  /** The newest facts of the market that the runner heard. */
  facts: MarketFacts | null
  /** The index that whoever wants the model named. */
  index: string | null
  rows: Record<"market" | "index", { ts: number } | null>
}

/**
 * Why these columns may not be what the table has: an index that they read has not been heard for
 * as long as they look back. Null when it has.
 */
export function unheardProblem(
  columns: readonly { column: string; of: Variable["of"] }[],
  { settings, variables, since, facts, index, rows }: Heard
): string | null {
  const age = settings.ageSeconds.index
  for (const { column, of } of columns) {
    const variable = variables.get(column)
    // A row of a second is `ts`, the end of it. Without a row there is no number to be wrong.
    const ts = rows[of]?.ts
    if (variable?.inputs.index === undefined || ts === undefined) continue
    // A market reads the index that its facts name. Without them it has no number of it.
    const id = of === "index" ? index : (facts?.index ?? null)
    if (id === null) continue
    const heard = since(id, ts)
    if (heard === undefined) return `The index ${id} is not heard.`
    const { seconds, isAverage } = lookBackOf(variable, settings)
    // One second more: a reading counts for a second.
    if (ts < heard + (seconds + age + 1) * SECOND)
      return `The index ${id} has not been heard for the ${seconds} s that ${column} reads.`
    if (!isAverage || of !== "market" || !facts) continue
    const first = facts.closeTs - (facts.averageSeconds - 1) * SECOND
    if (ts - age * SECOND >= first && heard > first - SECOND)
      return `The index ${id} was not heard from the start of the average that ${column} reads.`
  }
  return null
}
