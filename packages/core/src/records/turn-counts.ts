/**
 * How often the bot looked, and what came of it: one count for each reason.
 *
 * A turn is one look of the rule at one market, once a minute for most rules. It
 * is counted once, when it is over. An order is counted when it is decided and
 * once more when it ends. A market is counted once for each run, with the first
 * order that filled there, so one market with 13 orders is one market.
 *
 * The reasons are the ones the rule engine gave. Nothing is judged again here.
 */
import { newYorkDay } from "../time"
import { isTooLarge } from "../sim/turn-reading"
import type { TurnReading } from "../sim/turn-reading"

/** Why a turn went by without an answer of the rule. What it says to a price that is too old is none. */
export type Undecided =
  | "old_price"
  | "no_price"
  | "no_odds"
  /** Nobody knows which strikes of the hour the look is about: `rules/ladder.ts`. */
  | "no_strike"
  | "open_order"
  | "most_buys"
  | "not_seen"
  /** The exchange could take no order until the turn was over. */
  | "exchange"

/** Whether the look was lost, for each of them. The rule itself is done once it has bought as often as it may. */
const IS_LOST: Record<Undecided, boolean> = {
  old_price: true,
  no_price: true,
  no_odds: true,
  no_strike: true,
  open_order: true,
  most_buys: false,
  not_seen: true,
  exchange: true,
}

/** Why the order that the rule wanted was not sent. */
export type HeldBack = "limit" | "exchange"

export type TurnOutcome =
  | "bought"
  /** Neither side was worth more than it cost. */
  | "fair"
  /** One side was worth more than it cost, but not by as much as the rule needs. */
  | "small_edge"
  /** The better side was worth so much more than it cost that the rule leaves it to another one. */
  | "large_edge"
  | "no_signal"
  | "early"
  | "late"
  | "news"
  | "spread"
  | "hours"
  | "price"
  | "size"
  | "paused"
  | Undecided
  | HeldBack
  /** The bot was not trading: it was off, or on its way to start or stop. */
  | "off"

/**
 * Whether this reason stands for a look that the bot lost: the tested rule could have
 * bought, and something that the bot needed was not there. Every other reason is the rule
 * itself, the owner's money and limits, or a bot that was off. `whyUndecided`
 * (`sim/turn-words.ts`) keeps the two apart.
 */
export function isLostLook(why: TurnOutcome): boolean {
  const lost: Partial<Record<TurnOutcome, boolean>> = IS_LOST
  return lost[why] === true
}

/**
 * What the bot counted one turn as. The bot keeps it for the capture ledger, because its log
 * has only the turns that wanted an order. It stands here and not in `capture/ledger.ts`:
 * that replays days with code of the watch, which no bot loads.
 */
export interface KeptTurn {
  leg: string | null
  ticker: string
  turn: number
  outcome: TurnOutcome
}

/** Every reason, in the order in which a page lists those with the same count. */
export const TURN_OUTCOMES: readonly TurnOutcome[] = [
  "bought",
  "fair",
  "small_edge",
  "large_edge",
  "no_signal",
  "price",
  "spread",
  "early",
  "late",
  "hours",
  "news",
  "paused",
  "most_buys",
  "size",
  "no_odds",
  "no_strike",
  "no_price",
  "old_price",
  "open_order",
  "not_seen",
  "limit",
  "exchange",
  "off",
]

/** What became of an order that could open a position. */
export type OrderEvent =
  /** Decided and written down. It leaves right after. */
  | "ordered"
  /** Given up before it left. */
  | "not_sent"
  | "filled"
  | "partly"
  | "unfilled"
  /** It reached the exchange after its time was over. */
  | "too_late"
  /** The exchange turned it down. */
  | "rejected"

const ORDER_EVENTS: readonly OrderEvent[] = [
  "ordered",
  "not_sent",
  "filled",
  "partly",
  "unfilled",
  "too_late",
  "rejected",
]

export type CountKey = TurnOutcome | OrderEvent | "markets"

/** Counts by name. One that is missing is zero. */
export type Tally = Partial<Record<CountKey, number>>

const KEYS: ReadonlySet<string> = new Set([
  ...TURN_OUTCOMES,
  ...ORDER_EVENTS,
  "markets",
])

/** All markets that open and close together. */
export interface WindowTally {
  openTs: number
  closeTs: number
  tally: Tally
}

/** What the bot keeps in its books. */
export interface TurnCounts {
  /** When the counting began. */
  sinceTs: number
  /** `legs`: the same counts for each strategy of a run that trades several, by the strategy's id. */
  run: { id: string; tally: Tally; legs?: Record<string, Tally> } | null
  /** Oldest first, one for each hour in which something was counted. */
  hours: { ts: number; tally: Tally }[]
  /** Newest close first. */
  windows: WindowTally[]
}

/** What the status says: the same, added up. */
export interface TurnReport {
  sinceTs: number
  today: Tally
  /** The hour that is under way and the 23 before it. */
  day: Tally
  run: Tally
  /** The run's counts for each of its strategies, by the strategy's id. Only for a run that trades several. */
  legs?: Record<string, Tally>
  windows: WindowTally[]
}

const HOUR = 3_600_000
/** A day in New York has 25 hours at most. */
const HOURS_KEPT = 26
export const WINDOWS_KEPT = 12

export const noCounts = (now: number): TurnCounts => ({
  sinceTs: now,
  run: null,
  hours: [],
  windows: [],
})

const plus = (tally: Tally, keys: readonly CountKey[]): Tally => {
  const sum = { ...tally }
  for (const key of keys) sum[key] = (sum[key] ?? 0) + 1
  return sum
}

/** A new run starts its own count. The days go on. */
export const countRun = (counts: TurnCounts, id: string): TurnCounts => ({
  ...counts,
  run: { id, tally: {} },
})

/** The counts with these added at `now`, for a market of the window `at`. */
export function count(
  counts: TurnCounts,
  now: number,
  at: { openTs: number; closeTs: number },
  ...keys: CountKey[]
): TurnCounts {
  const hour = Math.floor(now / HOUR) * HOUR
  const isHere = ({ ts }: { ts: number }): boolean => ts === hour
  const isWindow = (one: WindowTally): boolean =>
    one.openTs === at.openTs && one.closeTs === at.closeTs
  const { openTs, closeTs } = at
  const window = counts.windows.find(isWindow)
  return {
    ...counts,
    run: counts.run && {
      ...counts.run,
      tally: plus(counts.run.tally, keys),
    },
    hours: [
      ...counts.hours.filter((one) => !isHere(one)),
      { ts: hour, tally: plus(counts.hours.find(isHere)?.tally ?? {}, keys) },
    ]
      .filter(({ ts }) => ts > hour - HOURS_KEPT * HOUR)
      .sort((a, b) => a.ts - b.ts),
    windows: [
      ...counts.windows.filter((one) => !isWindow(one)),
      { openTs, closeTs, tally: plus(window?.tally ?? {}, keys) },
    ]
      .sort((a, b) => b.closeTs - a.closeTs || b.openTs - a.openTs)
      .slice(0, WINDOWS_KEPT),
  }
}

/** The same, counted for one strategy of the run as well. `leg` is its id, or null for a run of one rule. */
export function countLeg(
  counts: TurnCounts,
  now: number,
  at: { openTs: number; closeTs: number },
  leg: string | null,
  ...keys: CountKey[]
): TurnCounts {
  const all = count(counts, now, at, ...keys)
  if (leg === null || all.run === null) return all
  const { legs = {} } = all.run
  return {
    ...all,
    run: { ...all.run, legs: { ...legs, [leg]: plus(legs[leg] ?? {}, keys) } },
  }
}

const added = (tallies: readonly Tally[]): Tally => {
  const sum: Tally = {}
  for (const tally of tallies)
    for (const [key, value] of Object.entries(tally) as [CountKey, number][])
      sum[key] = (sum[key] ?? 0) + value
  return sum
}

export function turnReport(counts: TurnCounts, now: number): TurnReport {
  const { sinceTs, run, hours, windows } = counts
  const today = newYorkDay(now)
  const last = Math.floor(now / HOUR) * HOUR - 23 * HOUR
  const tallies = (isIn: (ts: number) => boolean): Tally[] =>
    hours.filter(({ ts }) => isIn(ts)).map(({ tally }) => tally)
  return {
    sinceTs,
    today: added(tallies((ts) => newYorkDay(ts) === today)),
    day: added(tallies((ts) => ts >= last)),
    run: run?.tally ?? {},
    ...(run?.legs && { legs: run.legs }),
    windows,
  }
}

/** What one turn came to. `undecided` says why nobody decided, for a turn that was missed. */
export function outcomeOf(
  {
    why,
    needed,
    neededBelow,
    sides,
  }: Pick<TurnReading, "why" | "needed" | "neededBelow" | "sides">,
  undecided: Undecided = "not_seen"
): TurnOutcome {
  if (why === null) return "bought"
  if (why === "missed") return undecided
  if (why !== "no signal") return why
  if (needed === null) return "no_signal"
  const edges = sides.flatMap(({ edge }) => (edge === null ? [] : [edge]))
  if (edges.length === 0) return "no_price"
  if (isTooLarge({ neededBelow, sides })) return "large_edge"
  return Math.max(...edges) > 0 ? "small_edge" : "fair"
}

export interface TallySums {
  /** Looks of the rule while the bot was trading. */
  looks: number
  /** Turns that went by while it was not. */
  off: number
  buys: number
  /** Looks that found what the rule buys, at a price it may pay: the buys, and those where your money, a limit or the smallest order stood in the way. */
  cheap: number
  /** Orders that left the bot. */
  sent: number
  /** Orders that bought something, all of what they asked for or a part. */
  filled: number
  /** Orders that left and bought nothing. */
  empty: number
  /** Markets in which something was bought. */
  markets: number
  /** The reasons for buying nothing, the most frequent first. */
  reasons: { why: Exclude<TurnOutcome, "bought" | "off">; count: number }[]
}

/** The sums that a page shows. */
export function sumsOf(tally: Tally): TallySums {
  const of = (key: CountKey): number => tally[key] ?? 0
  const looks = TURN_OUTCOMES.reduce(
    (sum, key) => (key === "off" ? sum : sum + of(key)),
    0
  )
  return {
    looks,
    off: of("off"),
    buys: of("bought"),
    // `exchange` is left out: most of those looks were over before the rule was asked.
    // `size` is cheap by the rule's own odds. Where a model of its own sets the stake, that one may have seen no edge: the count does not tell.
    cheap: of("bought") + of("size") + of("limit"),
    sent: Math.max(0, of("ordered") - of("not_sent")),
    filled: of("filled") + of("partly"),
    empty: of("unfilled") + of("too_late") + of("rejected"),
    markets: of("markets"),
    reasons: TURN_OUTCOMES.flatMap((why) =>
      why === "bought" || why === "off" || of(why) === 0
        ? []
        : [{ why, count: of(why) }]
    ).sort((a, b) => b.count - a.count),
  }
}

/* Reading saved counts. What cannot be read is left out, so that a count is never a reason to stop. */

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const isTime = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0

const tallyOf = (value: unknown): Tally =>
  isRecord(value)
    ? Object.fromEntries(
        Object.entries(value).filter(([key, n]) => KEYS.has(key) && isTime(n))
      )
    : {}

/** The tallies of the strategies of a run. Null when there are none. */
const legTalliesOf = (value: unknown): Record<string, Tally> | null =>
  isRecord(value)
    ? Object.fromEntries(
        Object.entries(value).map(([leg, tally]) => [leg, tallyOf(tally)])
      )
    : null

const windowsOf = (value: unknown): WindowTally[] =>
  (Array.isArray(value) ? value : []).flatMap((one: unknown) =>
    isRecord(one) && isTime(one.openTs) && isTime(one.closeTs)
      ? [
          {
            openTs: one.openTs,
            closeTs: one.closeTs,
            tally: tallyOf(one.tally),
          },
        ]
      : []
  )

/** Counts as they were saved. Null when there are none. */
export function readCounts(value: unknown): TurnCounts | null {
  if (!isRecord(value) || !isTime(value.sinceTs)) return null
  const { sinceTs, run, hours, windows } = value
  const legs = isRecord(run) ? legTalliesOf(run.legs) : null
  return {
    sinceTs,
    run:
      isRecord(run) && typeof run.id === "string"
        ? { id: run.id, tally: tallyOf(run.tally), ...(legs && { legs }) }
        : null,
    hours: (Array.isArray(hours) ? hours : []).flatMap((one: unknown) =>
      isRecord(one) && isTime(one.ts)
        ? [{ ts: one.ts, tally: tallyOf(one.tally) }]
        : []
    ),
    windows: windowsOf(windows),
  }
}

/** A report as a status holds it. Null when there is none. */
export function readTurnReport(value: unknown): TurnReport | null {
  if (!isRecord(value) || !isTime(value.sinceTs)) return null
  const legs = legTalliesOf(value.legs)
  return {
    sinceTs: value.sinceTs,
    today: tallyOf(value.today),
    day: tallyOf(value.day),
    run: tallyOf(value.run),
    ...(legs && { legs }),
    windows: windowsOf(value.windows),
  }
}
