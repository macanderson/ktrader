/**
 * Puts together what the engine in the browser needs before the first price.
 * Every part is loaded on its own. One that fails is left out and says why, and
 * the page works without it.
 */
import type { CalendarEvent, SourceStatus } from "@ktrader/core"
import type { Learned } from "@ktrader/core/learning/trust"
import type { NightlyNumbers } from "@ktrader/core/pricing/nightly"
import type { MinuteClose } from "@ktrader/core/pricing/volatility"

import type { StartData } from "@/lib/live/start"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE

/** A new minute of prices is there every minute. */
const HISTORY_KEPT = MINUTE
/** Long enough that a page that keeps asking does not add to an exchange's trouble. */
const NO_HISTORY_KEPT = 5 * SECOND
/** One request to each office, a few times a day. */
const CALENDAR_KEPT = 6 * HOUR
const PARTIAL_CALENDAR_KEPT = HOUR
/** The browser gives up after 20 seconds. What takes longer is there the next time it asks. */
const PATIENCE = 10 * SECOND
/** A load that has not ended by then never will. Whoever asks next starts another one. */
const LOAD_LIMIT = 20 * SECOND

/** Those that the web app uses. The bot's belong to the bot. */
const SETTINGS = [
  "KALSHI_API_KEY_ID",
  "KALSHI_PRIVATE_KEY",
  "DATABASE_URL",
  "BLOB_STORE_ID",
  "BLOB_READ_WRITE_TOKEN",
  "DOCUMENTS_BUCKET",
  "CRON_SECRET",
]

export interface StartAnswer extends StartData {
  /** Which optional settings this deployment has: names and yes or no, never a value. */
  settings: Record<string, boolean>
  /** How reading each source went. */
  sources: SourceStatus[]
}

export interface StartSources {
  history: (now: number) => Promise<{
    closes: readonly MinuteClose[]
    statuses: SourceStatus[]
  }>
  calendar: (now: number) => Promise<{
    events: CalendarEvent[]
    statuses: SourceStatus[]
  }>
  nightly: () => Promise<NightlyNumbers>
  learned: () => Promise<Record<string, Learned>>
  settings: Readonly<Record<string, string | undefined>>
}

interface Part {
  data: StartData
  statuses: SourceStatus[]
}

/** Keep the result: it remembers what was loaded. */
export function createStart(
  sources: StartSources
): (now: number) => Promise<StartAnswer> {
  const { settings } = sources
  const history = remember(sources.history, ({ closes }) =>
    closes.length > 0 ? HISTORY_KEPT : NO_HISTORY_KEPT
  )
  const calendar = remember(sources.calendar, ({ statuses }) =>
    statuses.every(({ error }) => error === null)
      ? CALENDAR_KEPT
      : PARTIAL_CALENDAR_KEPT
  )

  async function readHistory(now: number): Promise<Part> {
    const { closes, statuses } = await history(now)
    if (closes.length === 0) return { data: {}, statuses }
    // To the cent: what comes after is rounding noise and only makes the answer longer.
    const rounded = closes.map(({ ts, close, moved }) => ({
      ts,
      close: Math.round(close * 100) / 100,
      moved,
    }))
    return { data: { closes: rounded }, statuses }
  }

  async function readCalendar(now: number): Promise<Part> {
    const { events, statuses } = await calendar(now)
    return { data: { events }, statuses }
  }

  async function readNightly(now: number): Promise<Part> {
    const nightly = await sources.nightly()
    const error =
      Object.keys(nightly.nights).length === 0
        ? "There are no nightly numbers yet, so a strategy that goes by them has no odds."
        : null
    return { data: { nightly }, statuses: [{ ...NIGHTLY, okTs: now, error }] }
  }

  async function readLearned(now: number): Promise<Part> {
    const learned = await sources.learned()
    const error =
      Object.keys(learned).length === 0
        ? "Nothing has been learned yet, so the odds follow Kalshi's prices."
        : null
    return { data: { learned }, statuses: [{ ...LEARNED, okTs: now, error }] }
  }

  return async (now) => {
    const parts = await Promise.all([
      attempt(HISTORY, readHistory(now)),
      attempt(CALENDAR, readCalendar(now)),
      attempt(NIGHTLY, readNightly(now)),
      attempt(LEARNED, readLearned(now)),
    ])
    return {
      ...parts.reduce((all, { data }) => ({ ...all, ...data }), {}),
      settings: Object.fromEntries(
        SETTINGS.map((name) => [name, Boolean(settings[name]?.trim())])
      ),
      sources: parts.flatMap(({ statuses }) => statuses),
    }
  }
}

const HISTORY = { id: "history", label: "Bitcoin price history" }
const CALENDAR = { id: "calendar", label: "Calendar" }
const NIGHTLY = { id: "nightly", label: "Nightly numbers" }
const LEARNED = { id: "learned", label: "What was learned so far" }

/** Never fails and never keeps the other parts waiting. What went wrong stays here: it can carry an address or a key. */
async function attempt(
  source: Pick<SourceStatus, "id" | "label">,
  part: Promise<Part>
): Promise<Part> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const failed = (error: string): Part => ({
    data: {},
    statuses: [{ ...source, okTs: null, error }],
  })
  const tooLate = new Promise<Part>((resolve) => {
    const giveUp = () => resolve(failed("No answer within 10 seconds."))
    timer = setTimeout(giveUp, PATIENCE)
  })
  try {
    return await Promise.race([part, tooLate])
  } catch {
    return failed("Could not be loaded.")
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Loads once at a time and gives everyone the same answer for as long as it is
 * good. A failure is not kept, and neither is a load past its limit. The limit
 * goes by `now` and not by a timer, because a sleeping server's timers sleep too.
 */
function remember<T>(
  load: (now: number) => Promise<T>,
  goodFor: (answer: T) => number
): (now: number) => Promise<T> {
  interface Kept {
    answer: Promise<T>
    goodUntil: number
  }
  let kept: Kept | null = null

  function reload(now: number): Promise<T> {
    // Until it is there, whoever asks waits for this one.
    const answer = load(now)
    const mine: Kept = { answer, goodUntil: now + LOAD_LIMIT }
    kept = mine
    // Only its own entry: once it was given up on, another one has taken its place.
    answer.then(
      (loaded) => {
        mine.goodUntil = now + goodFor(loaded)
      },
      () => {
        mine.goodUntil = 0
      }
    )
    return answer
  }

  return (now) => (kept && now < kept.goodUntil ? kept.answer : reload(now))
}
