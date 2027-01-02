/**
 * The weeks the research set aside for one test of the strategy: the markets on Bitcoin's price
 * that run 15 minutes or less (`seal-series.ts`) and close after 6 December 2026, 00:00 UTC.
 * The test is due on 17 January 2027.
 *
 * Who reads decides (`Caller`):
 * - **An agent** gets none of them until the test has run and its result is recorded in
 *   `seal-lifted.ts`. No date opens them. The owner's decision of 1 January 2027: "Keep
 *   Bitcoin 15-minute data from 6 December sealed for all agents until the January test has
 *   run and its result is recorded." (No ADR number: cloud session.)
 * - **A person** on the pages gets them since 28 December 2026, when the owner opened them
 *   there.
 * - **A job** reads what it always read. It hands nothing to anybody: whoever reads what it
 *   wrote says who they are. A bot comes here as a job, through `history.ts`, and nowhere else.
 *
 * `packages/platform-tests/src/sealed-readers.test.ts` lists every capability that reads
 * history and fails for a new one. `docs/jobs.md`, "The sealed weeks", says what is shut.
 */
import { seriesOf } from "@ktrader/kalshi/coins"
import { closeOf } from "@ktrader/kalshi/tickers"

import { JANUARY_TEST_RESULT } from "./seal-lifted"
import { COVERED_ROWS, isShortMarket, saysOf } from "./seal-series"

const DAY = 24 * 60 * 60_000

/**
 * Who a reading is for. Everything that comes in through a capability is an agent: the agent
 * of the app, the shepherd, MCP, the CLI and HTTP with a token.
 */
export type Caller = "agent" | "person" | "job"

/** The day the owner opened them on the pages. From then on they are data like any other there. */
export const SEALED_UNTIL = Date.UTC(2026, 11, 28)

/** A market that closes after this moment is sealed, when it is one of the kind. */
export const SEALED_AFTER = Date.UTC(2026, 11, 6)
const SEALED_FROM: Readonly<Record<string, number>> = Object.fromEntries(
  COVERED_ROWS.map((series) => [series, SEALED_AFTER])
)

/** Whether anything is sealed for the caller. Nothing is for agents once the result of the test is recorded. */
export const isSealedFor = (caller: Caller): boolean =>
  caller === "agent" && JANUARY_TEST_RESULT === null

/**
 * What no agent may read, by series: the moment after which its markets are sealed. Empty for
 * everybody else. It has the series that the app knows, for a query. Whoever has a series at
 * hand asks `sealedAfter`, which covers the others too.
 */
export const sealedFor = (caller: Caller): Readonly<Record<string, number>> =>
  isSealedFor(caller) ? SEALED_FROM : {}

/** The moment after which the markets of any series of Kalshi's are sealed. Infinity when none is. */
export const sealedAfter = (series: string, caller: Caller): number =>
  isSealedFor(caller) && saysOf(series) === "covered" ? SEALED_AFTER : Infinity

/**
 * For who knows of a market only its series and when it closes: whether it may be sealed. So also when the name of the
 * series leaves that open, or nobody knows the close. Whoever has the market itself asks `isSealedSpec`.
 */
export const mayBeSealed = (
  series: string,
  closeTs: number | null,
  caller: Caller
): boolean =>
  isSealedFor(caller) &&
  saysOf(series) !== "not" &&
  (closeTs ?? Infinity) > SEALED_AFTER

/** What an agent is told in place of what rests on sealed markets. */
export const SEALED_WORDS =
  "Markets on Bitcoin's price that run 15 minutes or less and closed after 6 December 2026, 00:00 UTC, are kept unseen for agents until the January test has run and its result is recorded."

/** The same as a field of an answer that leaves them out. Nothing once the seal is lifted. */
export const sealedNote = (): { sealed?: string } =>
  isSealedFor("agent") ? { sealed: SEALED_WORDS } : {}

/**
 * What is sealed at `now`: every series with sealed markets, each with the
 * moment after which its markets are sealed. One that closes at the moment is
 * not. Empty once they are opened, and the same before the weeks began: what
 * will be sealed already is.
 *
 * Everything below asks this. A query takes it as `leftOut` and hands it to
 * Postgres, so that a sealed row is never read at all.
 */
export const sealedSeries = (
  now: number,
  caller: Caller
): Readonly<Record<string, number>> =>
  now < SEALED_UNTIL ? SEALED_FROM : sealedFor(caller)

/** Markets of this series that close after the answer are sealed at `now`. Infinity when none are. */
export const sealedFrom = (
  series: string,
  now: number,
  caller: Caller
): number =>
  Math.min(
    sealedSeries(now, caller)[series] ?? Infinity,
    sealedAfter(series, caller)
  )

/** Whether a market of this series that closes at `closeTs` is sealed at `now`. */
export const isSealedMarket = (
  series: string,
  closeTs: number,
  now: number,
  caller: Caller
): boolean => closeTs > sealedFrom(series, now, caller)

/**
 * Whether what Kalshi says of this market is kept from the caller: it is sealed and over at
 * `now`. One that is still open is the live market, which an agent reads like a bot does.
 * A sealed series whose ticker does not say when it closes counts as over.
 */
export const isSealedTicker = (
  ticker: string,
  now: number,
  caller: Caller
): boolean => {
  const sealed = sealedAfter(seriesOf(ticker), caller)
  const closeTs = closeOf(ticker)
  return (
    sealed < Infinity &&
    (closeTs === null || (closeTs > sealed && closeTs <= now))
  )
}

/** Whether only the market itself can tell if it is sealed for an agent: the name of its series says nothing. */
export const needsSpec = (ticker: string): boolean =>
  isSealedFor("agent") && saysOf(seriesOf(ticker)) === "unsaid"

/**
 * The same for a market itself, whose series need not say what it is about or how long it
 * runs: one that says neither and was open for 15 minutes or less is kept from the caller too.
 */
export const isSealedSpec = (
  { ticker, ...times }: { ticker: string; openTs: number; closeTs: number },
  now: number,
  caller: Caller
): boolean =>
  isSealedTicker(ticker, now, caller) ||
  (isSealedFor(caller) &&
    saysOf(seriesOf(ticker)) === "unsaid" &&
    isShortMarket(times) &&
    times.closeTs > SEALED_AFTER &&
    times.closeTs <= now)

/** Whether the UTC day "2026-12-20" of a series holds markets that are sealed at `now`. */
export const isSealedDay = (
  series: string,
  day: string,
  now: number,
  caller: Caller
): boolean => Date.parse(day) + DAY > sealedFrom(series, now, caller)

/** What is held back on the pages at the moment, for them to say so. An agent is told `SEALED_WORDS`. */
export interface HeldBack {
  /** The day they are opened, in epoch ms. From then on nothing is held back. */
  until: number
  /** By series: its markets that close after this moment are left out. */
  from: Readonly<Record<string, number>>
}

/** Null when nothing is held back from a person at `now`. */
export const heldBack = (now: number): HeldBack | null => {
  const from = sealedSeries(now, "person")
  return Object.keys(from).length > 0 ? { until: SEALED_UNTIL, from } : null
}
