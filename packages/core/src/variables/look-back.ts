/**
 * How far back each variable reads, worked out from what its entry says (`Variable.readsFrom`). A reader that began late, such
 * as a bot after a restart, can believe a number once it has heard every input for that long. `look-back.test.ts` proves it
 * for every column: what is older changes nothing, and a second less would be too short.
 */
import type { MarketFacts, Stream } from "./events"
import { INDEX_EVERY, MINUTE_MS } from "./history"
import type { Variable } from "./registry"

const SECOND = 1_000

/** For how long a piece of a stream stands for "now", in seconds. A change of a book and a trade are a moment. */
const COUNTS_FOR: Partial<Record<Stream, number>> = {
  index: INDEX_EVERY / SECOND,
  minutes: MINUTE_MS / SECOND,
}

/** Moments of a contract from which on something is read, however long ago they are. Nothing at the moment itself or before it counts. */
const MOMENTS = {
  open: ({ openTs }: MarketFacts) => openTs,
  /** The start of the time before the open that is as long as the contract. The reading that stood then is up to a second older. */
  window_before: ({ openTs, closeTs }: MarketFacts) =>
    openTs - (closeTs - openTs) - INDEX_EVERY,
  /** The first reading of the average that the contract settles on. */
  average: ({ closeTs, averageSeconds }: MarketFacts) =>
    closeTs - (averageSeconds - 1) * SECOND - INDEX_EVERY,
} as const

/** What an entry says of an input that it reads from before its age. */
export interface ReadsFrom {
  /** It asks for the input as it stood this many seconds before. Left out: at its age and no earlier. */
  ago?: number
  /** And from this moment of its contract on. */
  since?: keyof typeof MOMENTS
  /**
   * It gives a number although some of the span is missing, and then another one than a reader that heard all of it. The
   * others are right or null, whatever is missing, as long as a `gap` says so for the streams that have one.
   */
  withHoles?: boolean
}

export interface LookBack extends Pick<ReadsFrom, "since"> {
  /**
   * What happened this many seconds before the second of the row, or earlier, does not change the number. A book and the
   * facts of a contract count by how they stood then, so for them a reader needs that and not how it came about.
   */
  seconds: number
  withHoles: boolean
}

/** By input, without the clock: it has no past. */
export const looksBack = ({
  inputs,
  readsFrom = {},
}: Pick<Variable, "inputs" | "readsFrom">): Partial<
  Record<Stream, LookBack>
> => {
  const { clock: _, ...streams } = inputs
  return Object.fromEntries(
    (Object.entries(streams) as [Stream, number][]).map(([stream, age]) => {
      const { ago = age, since, withHoles = false } = readsFrom[stream] ?? {}
      const seconds = ago + (COUNTS_FOR[stream] ?? 0)
      return [stream, { seconds, ...(since && { since }), withHoles }]
    })
  )
}

/**
 * The moment after which everything counts for the row of second `ts`, in ms. Who heard it all from then on has the number
 * of a reader that always did. Null when that depends on the facts of the contract and nobody has them.
 */
export function countsAfter(
  { seconds, since }: LookBack,
  ts: number,
  facts: MarketFacts | null
): number | null {
  const edge = ts - Math.round(seconds * SECOND)
  if (since === undefined) return edge
  return facts && Math.min(edge, MOMENTS[since](facts))
}
