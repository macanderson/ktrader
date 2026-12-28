/**
 * When a shift of the recorder ends.
 *
 * Vercel starts a shift every five minutes. A shift of eleven minutes overlaps
 * the next one by six and the one after it by one, so the recording goes on
 * when one shift fails to start. `RECORDER_SHIFT_MINUTES` is the one setting
 * that changes this: see `docs/recorder-on-vercel.md` for what a shorter shift
 * costs.
 */
const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE

export const SHIFT_MINUTES = 11
/** A shorter shift would leave time between two starts that nobody records. */
export const SHORTEST_MINUTES = 5
/** A longer one would not end before the function's limit of 800 seconds. */
export const LONGEST_MINUTES = 12
/** How often Vercel starts a shift. `apps/web/vercel.json` says the same. */
export const STARTS_EVERY = 5 * MINUTE

/** The shift has stopped recording this long before the function is cut off, to write its last parts. */
const END_MARGIN = 30 * SECOND
/** And writes nothing in the last seconds: a write that is cut off helps nobody. */
const WRITE_MARGIN = 5 * SECOND
/** A shift that could record for less than this is not started. */
const SHORTEST_LIFE = MINUTE

export interface ShiftLength {
  minutes: number
  /** Set when the setting could not be used. */
  problem: string | null
}

/** Reads `RECORDER_SHIFT_MINUTES`. A value that cannot be used gives the usual length and a sentence. */
export function readShiftMinutes(
  env: Readonly<Record<string, string | undefined>>
): ShiftLength {
  const text = env.RECORDER_SHIFT_MINUTES?.trim() ?? ""
  if (text === "") return { minutes: SHIFT_MINUTES, problem: null }
  const minutes = Number(text)
  if (
    Number.isFinite(minutes) &&
    minutes >= SHORTEST_MINUTES &&
    minutes <= LONGEST_MINUTES
  )
    return { minutes, problem: null }
  return {
    minutes: SHIFT_MINUTES,
    problem: `RECORDER_SHIFT_MINUTES is ${JSON.stringify(text)}. Set it to a number from ${SHORTEST_MINUTES} to ${LONGEST_MINUTES}, or leave it out for ${SHIFT_MINUTES}. Shifts last ${SHIFT_MINUTES} minutes until it is fixed.`,
  }
}

/** How many shifts record at the same moment, at most, when every one starts on time. */
export const shiftsAtOnce = (minutes: number): number =>
  Math.ceil((minutes * MINUTE) / STARTS_EVERY)

export interface ShiftPlan {
  /** The shift stops recording at this moment. */
  endTs: number
  /** And writes nothing after this one. */
  lastWriteTs: number
}

/**
 * The end of a shift that starts at `now`. Null when there is too little time
 * left to record anything.
 *
 * `latestEndMs` is how long after the end of the hour it started in a shift may
 * still record: the packer joins an hour once every shift that wrote into it
 * has ended, so no shift may outlive that.
 */
export function planShift(input: {
  now: number
  /** When the function is cut off. */
  deadline: number
  minutes: number
  latestEndMs: number
}): ShiftPlan | null {
  const { now, deadline, minutes, latestEndMs } = input
  const hourEnd = Math.floor(now / HOUR) * HOUR + HOUR
  const endTs = Math.min(
    now + minutes * MINUTE,
    hourEnd + latestEndMs,
    deadline - END_MARGIN
  )
  if (endTs - now < SHORTEST_LIFE) return null
  return { endTs, lastWriteTs: deadline - WRITE_MARGIN }
}
