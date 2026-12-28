/** How long one connection to the stream may last. */

const SECOND = 1_000
/** The stream says goodbye this long before the platform would cut it off. */
const MARGIN = 10 * SECOND

export interface Limits {
  now: number
  /** The route's own `maxDuration`, in seconds. */
  maxDuration: number
  /** When the platform will end this request, if it tells. */
  deadline: Date | undefined
  /** `?seconds=` from the address. Ends the stream early, for checks. */
  seconds: string | null
}

export function lifetimeOf(limits: Limits): number {
  const { now, maxDuration, deadline, seconds } = limits
  const cutOff = deadline?.getTime() ?? now + maxDuration * SECOND
  const longest = Math.max(cutOff - MARGIN - now, 0)
  const asked = Number(seconds) * SECOND
  return asked > 0 ? Math.min(asked, longest) : longest
}
