/**
 * When the shepherd wakes: once a day, at every alarm of the watch, for research around
 * the clock, and for a ticket of the factory. Pure: the time, the alarms and what is stored come from outside. `job.ts` asks `dueWake` at each of its runs,
 * and `store.ts` keeps the state.
 *
 * A reason is what a wake is for: a day, an alarm, a turn of research or a ticket. One wake takes the day
 * and every alarm that there is. Research has a wake of its own, and only when neither of them
 * waits: money first, and a whole wake for one question. A ticket has one too, once nothing else waits. A reason is over once a wake for it ended well, or once `MOST_TRIES` of them did not:
 * then nothing wakes the shepherd for it again, and its job counts as failed until a later
 * wake ends well. Only a ticket that it never took comes again, after `TICKET_RESTS_MS`.
 */

const HOUR = 3_600_000
const DAY = 24 * HOUR

/**
 * When a new day wakes it, counted from midnight UTC. By then the night's jobs have saved
 * the day before, tested the strategies on it and judged the candidates (`docs/jobs.md`),
 * and the owner's morning in America is still to come.
 */
export const WAKES_AT_MS = 12 * HOUR
/** A wake that did not end well is tried again this long after it began. A provider that was down has had time to come back. */
export const TRY_AGAIN_MS = HOUR
export const MOST_TRIES = 3
/** The turns of research begin this long after midnight UTC, so that none begins at `WAKES_AT_MS`. */
const RESEARCH_FROM_MS = HOUR / 2
/** For how long an alarm wakes the shepherd, counted from the day that brought it. One switched on later does not work off old ones. */
export const ALARM_LASTS_MS = 7 * DAY
/**
 * For how long a ticket wakes it no more that it was woken for and did not take. Then the same run of it may come again: the
 * ticket still waits, and what was in the way may be gone. One that it took comes back as another run.
 */
export const TICKET_RESTS_MS = 4 * HOUR
/** For how long it is known that a reason is over. Longer than an alarm lasts, so that none comes back. */
const KNOWN_FOR_MS = 4 * ALARM_LASTS_MS
/** The answer of the job after a wake whose process died. */
export const CUT_OFF = "The last wake stopped in the middle, before its report."

/** One alarm of the watch. */
export interface WatchAlarm {
  /** The same alarm always has the same one. */
  id: string
  /** When the day or the round ended that brought it. */
  ts: number
  title: string
  text: string
}

/** A ticket of the factory that the shepherd can have. Its next run is another reason, so one that failed can come again. */
export interface WaitingTicket {
  id: string
  run: number
}

export interface WhyAwake {
  /** The day that began, as "2026-12-31". Null when only alarms woke it. */
  day: string | null
  alarms: WatchAlarm[]
  /** When the turn of research began, as "2026-12-31T04:30". Missing in a wake for anything else. */
  research?: string
  /** Missing in a wake for anything else. */
  ticket?: WaitingTicket
}

export interface ShepherdState {
  /** The reasons that are over, and since when. */
  over: { reason: string; ts: number }[]
  /** The last wake, until it has ended well or is given up. */
  open: { wake: string; reasons: string[]; tries: number; ts: number } | null
  /** Why the last wake did not end well. Null when it did, and before the first. */
  problem: string | null
}

export const NEVER_AWAKE: ShepherdState = {
  over: [],
  open: null,
  problem: null,
}

export interface DueWake {
  why: WhyAwake
  /** The first wake for these reasons is 1. */
  tries: number
}

/** The day whose wake is due from its `WAKES_AT_MS` on. */
export const dayOf = (now: number): string =>
  new Date(now - WAKES_AT_MS).toISOString().slice(0, 10)

/** When the next day wakes it. */
export const nextDayTs = (now: number): number =>
  (Math.floor((now - WAKES_AT_MS) / DAY) + 1) * DAY + WAKES_AT_MS

/** The turn of research that `now` belongs to. */
export function researchTurn(now: number, everyHours: number): string {
  const every = everyHours * HOUR
  const midnight = Math.floor((now - RESEARCH_FROM_MS) / DAY) * DAY
  const into = now - RESEARCH_FROM_MS - midnight
  const began = midnight + RESEARCH_FROM_MS + Math.floor(into / every) * every
  return new Date(began).toISOString().slice(0, 16)
}

const ticketReason = ({ id, run }: WaitingTicket): string =>
  `ticket-${id}-${run.toString()}`

const reasonsOf = ({ day, alarms, research, ticket }: WhyAwake): string[] => [
  ...(day === null ? [] : [`day-${day}`]),
  ...alarms.map(({ id }) => id),
  ...(research === undefined ? [] : [`research-${research}`]),
  ...(ticket === undefined ? [] : [ticketReason(ticket)]),
]

/** Whether it was woken for this run of the ticket lately, and the ticket waits all the same. */
export const isResting = (
  { over }: Pick<ShepherdState, "over">,
  ticket: WaitingTicket,
  now: number
): boolean =>
  over.some(
    ({ reason, ts }) =>
      reason === ticketReason(ticket) && now - ts < TICKET_RESTS_MS
  )

/** The wake that has to begin now. Null when there is nothing to wake it for, or it is too early to try again. */
export function dueWake(
  { over, open }: ShepherdState,
  alarms: readonly WatchAlarm[],
  now: number,
  /** Null when research is switched off. */
  researchEveryHours: number | null = null,
  /** The one that waits for it now. */
  ticket: WaitingTicket | null = null
): DueWake | null {
  const isOver = new Set(over.map(({ reason }) => reason))
  const day = dayOf(now)
  const why: WhyAwake = {
    day: isOver.has(`day-${day}`) ? null : day,
    alarms: alarms.filter(
      ({ id, ts }) => !isOver.has(id) && now - ts < ALARM_LASTS_MS
    ),
  }
  if (reasonsOf(why).length === 0 && researchEveryHours !== null) {
    const turn = researchTurn(now, researchEveryHours)
    if (!isOver.has(`research-${turn}`)) why.research = turn
  }
  if (
    reasonsOf(why).length === 0 &&
    ticket !== null &&
    !isResting({ over }, ticket, now)
  )
    why.ticket = ticket
  const reasons = reasonsOf(why)
  if (reasons.length === 0) return null
  // A new reason starts the count anew: an alarm does not wait for the day's next try.
  if (!open || reasons.some((reason) => !open.reasons.includes(reason)))
    return { why, tries: 1 }
  const isTooEarly = now < open.ts + TRY_AGAIN_MS
  return isTooEarly || open.tries >= MOST_TRIES
    ? null
    : { why, tries: open.tries + 1 }
}

/** The state once a wake has begun. It says that the wake was cut off until `ended` says more. */
export const begun = (
  state: ShepherdState,
  { why, tries }: DueWake,
  { wake, now }: { wake: string; now: number }
): ShepherdState => ({
  ...state,
  open: { wake, reasons: reasonsOf(why), tries, ts: now },
  problem: CUT_OFF,
})

/** Why a wake did not end well. */
export interface WakeProblem {
  text: string
  /** Another try can end differently. False when it would only cost the same again. */
  again: boolean
}

/** The state once the wake that is open has ended. `readShepherdState` asks for it. */
export function ended(
  state: ShepherdState,
  problem: WakeProblem | null,
  now: number
): ShepherdState {
  const { over, open } = state
  if (!open) return state
  if (problem?.again && open.tries < MOST_TRIES)
    return { ...state, problem: problem.text }
  return {
    over: [
      ...over.filter(({ ts }) => now - ts < KNOWN_FOR_MS),
      ...open.reasons.map((reason) => ({ reason, ts: now })),
    ],
    open: null,
    problem: problem?.text ?? null,
  }
}
