/**
 * What became of the contracts that got a prediction: the result, the average
 * they settled on, and what each size class of orders made on them.
 *
 * None of this needs live prices. A small document remembers which contracts
 * still wait for something, so every run picks up where the last one stopped.
 * Results come first, because they are quick. The trades of a busy contract can
 * take several runs (`tapes.ts`).
 */
import type {
  MarketSpec,
  Outcome,
  ParentOrder,
  Prediction,
  Print,
  Side,
  TierResult,
} from "@ktrader/core"
import { CONTRACT, endingOf, endingProblem } from "@ktrader/core"
import { createOrderGrouper } from "@ktrader/core/flow/parents"
import { tierResults } from "@ktrader/core/flow/results"
import {
  countSizes,
  newSizeHistory,
  readSizeHistory,
  tierThresholds,
} from "@ktrader/core/flow/tiers"
import type { SizeHistory } from "@ktrader/core/flow/tiers"
import type { DocumentStore, MarketPayout, Minute } from "@ktrader/db"
import { jsonDocument, updateDocument } from "@ktrader/db"
import {
  isId,
  isMoment,
  listOf,
  orMissing,
  recordOf,
  shape,
} from "@ktrader/db/check"
import type { Check } from "@ktrader/db/check"
import { KalshiError } from "@ktrader/kalshi/rest"
import type { KalshiRest, MarketRow } from "@ktrader/kalshi/rest"

import { RESULT_WAIT_MS } from "../bars"
import type { Clock } from "../clock"
import { addToDay, hoursOf } from "./last-day"
import type { HourCounts } from "./last-day"
import { sentenceOf } from "./learn"
import { abortAt } from "./report"
import { forgetTapes, listTapeParts, readTape } from "./tapes"
import type { TapeParts } from "./tapes"

const MINUTE = 60_000
/** Kalshi is asked about a finished event every minute at first, then less and less often. */
const LONGEST_PAUSE_MS = 15 * MINUTE
/** The average follows the result within seconds. One that is still missing after this long is not coming. */
const AVERAGE_WAIT_MS = 30 * MINUTE

/** One window or one hour that got a prediction, until everything about it is written down. */
export interface FollowedEvent {
  eventTicker: string
  closeTs: number
  /** Contracts whose result is not in the journal yet. */
  open: string[]
  /** Contracts whose result is in, but not the average they settled on. */
  average: string[]
  /** Contracts whose trades still have to be counted. */
  tapes: string[]
  /** When to ask Kalshi again. */
  nextTs: number
  /**
   * When Kalshi first answered that something is still missing, counted anew each
   * time something came in. The waiting time runs from here and not from the
   * close: a contract that closed while nobody was asking, or while Kalshi was
   * away, has not been waited for yet. Not set before the first answer.
   */
  missedTs?: number
}

/** Contracts that were given up: without a result, and with one but without all of their trades. */
export type GivenUp = { results: number; tapes: number }
export const NONE_GIVEN_UP: GivenUp = { results: 0, tapes: 0 }

export interface ResultsState {
  /** Soonest to close first. */
  events: FollowedEvent[]
  /** The sizes of past orders on each series. The limits of the size classes come from them. */
  sizes: Record<string, SizeHistory>
  /** By the hour, for a day. Not there when none was. */
  givenUp?: HourCounts<GivenUp>[]
}

const isSizes: Check<SizeHistory> = (value): value is SizeHistory =>
  readSizeHistory(value) !== null

const isState = shape<ResultsState>({
  events: listOf(
    shape<FollowedEvent>({
      eventTicker: isId,
      closeTs: isMoment,
      open: listOf(isId),
      average: listOf(isId),
      tapes: listOf(isId),
      nextTs: isMoment,
      // Documents from before this was kept do not have it.
      missedTs: (value): value is number | undefined =>
        value === undefined || isMoment(value),
    })
  ),
  sizes: recordOf(isSizes),
  givenUp: orMissing(hoursOf(NONE_GIVEN_UP)),
})

/** "jobs/minute.json" */
const document = jsonDocument<ResultsState>("jobs/minute.json", (saved) =>
  isState(saved) ? saved : null
)

const nothing = (): ResultsState => ({ events: [], sizes: {} })

export const readResultsState = async (
  store: DocumentStore
): Promise<ResultsState> => (await document.load(store)).value ?? nothing()

export type ResultsRest = Pick<KalshiRest, "event" | "trades">

export interface ResultsRequest {
  store: DocumentStore
  rest: ResultsRest
  clock: Clock
  /** Stop asking Kalshi at this moment, also in the middle of a contract's trades. */
  until: number
  signal?: AbortSignal
}

export interface ResultsReport {
  outcomes: number
  /** Contracts whose trades were counted. */
  tapes: number
  /** Events that still wait for a result, an average or their trades. */
  waiting: number
  /**
   * Contracts that were settled at a value between yes and no. They are done with. What
   * they paid is noted apart from the outcomes: those are for scoring odds against
   * the side that was right, and here neither was.
   */
  between: number
  /** Contracts whose result is no longer waited for. The repair job asks once more. */
  gaveUp: number
  /**
   * Contracts that have a result, but whose trades could not all be read in time. They
   * keep the result and never get order sizes.
   */
  tapesGivenUp: number
  problem: string | null
}

type Rows = Pick<Minute, "outcomes" | "tierResults" | "whaleOrders">

/** What one look at an event found out. */
interface Found {
  /** Results that are new, with what each contract still waits for. */
  resolved: Map<string, { average: boolean; tape: boolean }>
  averaged: Set<string>
  /** Contracts whose trades were counted, with their orders. */
  counted: Map<string, { series: string; orders: ParentOrder[] }>
  /** Whether Kalshi answered, be it that it knows no such event. */
  wasRead: boolean
}

export interface Results {
  rows: Rows
  /** What the contracts paid that were settled between yes and no. For `notePayouts`. */
  payouts: MarketPayout[]
  report: ResultsReport
  /**
   * Remembers what was found. Call it after the rows and the payouts are written down: until
   * then a crash loses nothing, because the next run finds the same things again.
   */
  commit(): Promise<void>
}

/** Remembers that these predictions wait for a result. Call it once they are in the journal. */
export async function followPredictions(
  store: DocumentStore,
  predictions: readonly Prediction[],
  now: number
): Promise<void> {
  await remember(store, new Map(), predictions, now)
}

/** An event with contracts that got a prediction and never a result. */
export interface UnresolvedEvent {
  eventTicker: string
  closeTs: number
  tickers: string[]
}

/** Puts finished events back on the list. The minute job asks about them on its next run. */
export async function followAgain(
  store: DocumentStore,
  events: readonly UnresolvedEvent[],
  now: number
): Promise<void> {
  await updateDocument(store, document, (saved) => {
    const before = saved ?? nothing()
    const known = new Set(
      before.events.flatMap(({ open, average, tapes }) => [
        ...open,
        ...average,
        ...tapes,
      ])
    )
    const byTicker = new Map(
      before.events.map((event) => [event.eventTicker, event])
    )
    let isChanged = false
    for (const { eventTicker, closeTs, tickers } of events) {
      const fresh = tickers.filter((ticker) => !known.has(ticker))
      if (fresh.length === 0) continue
      isChanged = true
      const event = byTicker.get(eventTicker) ?? {
        eventTicker,
        closeTs,
        open: [],
        average: [],
        tapes: [],
        nextTs: now,
      }
      byTicker.set(eventTicker, { ...event, open: [...event.open, ...fresh] })
    }
    return isChanged
      ? { ...before, events: inOrder([...byTicker.values()]) }
      : null
  })
}

/** Soonest to close first. */
const inOrder = (events: FollowedEvent[]): FollowedEvent[] =>
  events.sort(
    (a, b) => a.closeTs - b.closeTs || (a.eventTicker < b.eventTicker ? -1 : 1)
  )

/**
 * Changes the document when there is something to change. Trades that were kept of
 * a contract go as soon as it is counted or given up, whoever notices that.
 */
async function remember(
  store: DocumentStore,
  found: ReadonlyMap<string, Found>,
  predictions: readonly Prediction[],
  now: number
): Promise<void> {
  let waiting = new Set<string>()
  const known = new Set<string>()
  await updateDocument(store, document, (saved) => {
    const before = saved ?? nothing()
    const after = advance(before, found, predictions, now)
    waiting = uncountedIn(after)
    // This can run again on its own result, so what was there the first time counts too.
    for (const ticker of uncountedIn(before)) known.add(ticker)
    return JSON.stringify(after) === JSON.stringify(before) ? null : after
  })
  if ([...known].some((ticker) => !waiting.has(ticker)))
    await forgetTapes(store, (ticker) => waiting.has(ticker))
}

/** The contracts whose trades are still to be counted, now or once there is a result. */
const uncountedIn = ({ events }: ResultsState): Set<string> =>
  new Set(events.flatMap(({ open, tapes }) => [...open, ...tapes]))

const outcomeOf = ({ spec, volume }: MarketRow, now: number): Outcome | null =>
  spec.result && {
    ticker: spec.ticker,
    eventTicker: spec.eventTicker,
    seriesTicker: spec.seriesTicker,
    kind: spec.kind,
    openTs: spec.openTs,
    closeTs: spec.closeTs,
    floorStrike: spec.floorStrike,
    capStrike: spec.capStrike,
    settledAt: spec.settledAt,
    result: spec.result,
    volume: volume / CONTRACT,
    settledTs: now,
  }

/** Looks up every finished event that is due, as far as time allows. */
export async function collectResults(
  request: ResultsRequest
): Promise<Results> {
  const { store, rest, clock, until } = request
  const state = await readResultsState(store)
  const rows: Rows = { outcomes: [], tierResults: [], whaleOrders: [] }
  const report: ResultsReport = {
    outcomes: 0,
    tapes: 0,
    waiting: 0,
    between: 0,
    gaveUp: 0,
    tapesGivenUp: 0,
    problem: null,
  }
  const payouts: MarketPayout[] = []
  const found = new Map<string, Found>()
  /** Finished contracts whose trades are not counted yet, soonest to close first. */
  const uncounted: { facts: Found; spec: MarketSpec; result: Side }[] = []
  let parts: TapeParts = new Map()
  const startedTs = clock.now()
  const { signal, cancel } = abortAt(clock, until, request.signal)
  const isTimeUp = (): boolean => clock.now() >= until || signal.aborted

  try {
    for (const event of state.events) {
      if (event.closeTs > startedTs || event.nextTs > startedTs) continue
      if (isTimeUp()) break
      const facts: Found = {
        resolved: new Map(),
        averaged: new Set(),
        counted: new Map(),
        wasRead: false,
      }
      found.set(event.eventTicker, facts)
      try {
        const info = await rest.event(event.eventTicker, signal)
        facts.wasRead = true
        const now = clock.now()
        const byTicker = new Map(
          info.markets.map((row) => [row.spec.ticker, row])
        )
        const tapes = [...event.tapes]

        for (const ticker of event.open) {
          const row = byTicker.get(ticker)
          if (!row) continue
          const outcome = outcomeOf(row, now)
          if (!outcome) {
            report.problem ??= endingProblem(row.spec)
            const ending = endingOf(row.spec)
            if (typeof ending !== "number") continue
            const { eventTicker, seriesTicker, closeTs } = row.spec
            payouts.push({
              ticker,
              eventTicker,
              seriesTicker,
              closeTs,
              payout: ending,
              settledTs: now,
            })
            report.between += 1
            facts.resolved.set(ticker, { average: false, tape: false })
            continue
          }
          rows.outcomes.push(outcome)
          const tape = row.volume > 0
          if (tape) tapes.push(ticker)
          facts.resolved.set(ticker, {
            average: outcome.settledAt === null,
            tape,
          })
        }
        for (const ticker of event.average) {
          const row = byTicker.get(ticker)
          const outcome = row && outcomeOf(row, now)
          if (!outcome || outcome.settledAt === null) continue
          rows.outcomes.push(outcome)
          facts.averaged.add(ticker)
        }
        for (const ticker of tapes) {
          const spec = byTicker.get(ticker)?.spec
          if (spec?.result) uncounted.push({ facts, spec, result: spec.result })
        }
      } catch (error) {
        if (signal.aborted) break
        report.problem = sentenceOf(error)
        // Kalshi did answer: it has no such event. Any other failure says nothing about the result.
        if (error instanceof KalshiError && error.status === 404)
          facts.wasRead = true
      }
    }

    if (uncounted.length > 0 && !isTimeUp()) {
      try {
        parts = await listTapeParts(store)
      } catch (error) {
        // Without the list everything would be read again. The results still count.
        report.problem = sentenceOf(error)
        uncounted.length = 0
      }
      // One that has already had a turn goes last, so that a long one holds nobody up.
      const turns = (ticker: string): number => parts.get(ticker)?.length ?? 0
      uncounted.sort((a, b) => turns(a.spec.ticker) - turns(b.spec.ticker))
    }
    for (const { facts, spec, result } of uncounted) {
      if (isTimeUp()) break
      try {
        const tape = await readTape({
          store,
          rest,
          spec,
          parts: parts.get(spec.ticker) ?? [],
          signal,
        })
        if (tape === null) continue
        const counted = countTape(tape, spec, result, state)
        rows.tierResults.push(...counted.tiers)
        rows.whaleOrders.push(...counted.whales)
        facts.counted.set(spec.ticker, {
          series: spec.seriesTicker,
          orders: counted.orders,
        })
      } catch (error) {
        report.problem = sentenceOf(error)
      }
    }
  } finally {
    cancel()
  }

  report.outcomes = rows.outcomes.length
  report.tapes = [...found.values()].reduce(
    (total, { counted }) => total + counted.size,
    0
  )
  const { state: after, lost } = follow(state, found, [], clock.now())
  report.waiting = after.events.filter(
    ({ closeTs }) => closeTs <= clock.now()
  ).length
  report.gaveUp = lost.results
  report.tapesGivenUp = lost.tapes

  return {
    rows,
    payouts,
    report,
    commit: () => remember(store, found, [], clock.now()),
  }
}

/** The whole tape of one finished contract, as the lines the journal keeps. */
function countTape(
  tape: readonly Print[],
  spec: MarketSpec,
  result: Side,
  state: ResultsState
): {
  tiers: TierResult[]
  whales: ParentOrder[]
  orders: ParentOrder[]
} {
  // The limits from before this contract was counted: its own orders must not move them.
  const limits = tierThresholds(
    state.sizes[spec.seriesTicker] ?? newSizeHistory()
  )
  const orders = createOrderGrouper(spec)
    .add(tape, limits)
    .map(({ now }) => now)
  return {
    tiers: orders.length > 0 ? tierResults(spec, result, tape, limits) : [],
    whales: orders.filter(({ tier }) => tier === "whale" || tier === "mega"),
    orders,
  }
}

const without = (list: readonly string[], gone: (ticker: string) => boolean) =>
  list.filter((ticker) => !gone(ticker))

/**
 * The state after what was found. Safe to apply to a state that another run has
 * already changed: whatever is no longer waiting there is not counted again.
 */
export const advance = (...facts: Parameters<typeof follow>): ResultsState =>
  follow(...facts).state

function follow(
  state: ResultsState,
  found: ReadonlyMap<string, Found>,
  predictions: readonly Prediction[],
  now: number
): {
  state: ResultsState
  /** What is given up right now. */
  lost: GivenUp
} {
  const sizes = { ...state.sizes }
  /** Events that Kalshi has just answered about. Nothing is given up without asking once more. */
  const asked = new Set<string>()
  const events = new Map(
    state.events.map((event) => [event.eventTicker, { ...event }])
  )

  for (const [eventTicker, facts] of found) {
    const event = events.get(eventTicker)
    if (!event) continue
    const resolved = event.open.filter((ticker) => facts.resolved.has(ticker))
    const waits = (what: "average" | "tape") =>
      resolved.filter((ticker) => facts.resolved.get(ticker)?.[what])
    const counted = [...event.tapes, ...waits("tape")].filter((ticker) =>
      facts.counted.has(ticker)
    )
    for (const ticker of counted) {
      const tape = facts.counted.get(ticker)
      if (!tape) continue
      const { series, orders } = tape
      sizes[series] = countSizes(sizes[series] ?? newSizeHistory(), orders)
    }
    event.open = without(event.open, (ticker) => facts.resolved.has(ticker))
    event.average = without([...event.average, ...waits("average")], (ticker) =>
      facts.averaged.has(ticker)
    )
    event.tapes = without([...event.tapes, ...waits("tape")], (ticker) =>
      facts.counted.has(ticker)
    )
    if (!facts.wasRead) continue
    asked.add(eventTicker)
    const isNews = resolved.length + counted.length + facts.averaged.size > 0
    if (isNews || event.missedTs === undefined) event.missedTs = now
    if (event.tapes.length === 0)
      event.nextTs =
        now +
        Math.min(LONGEST_PAUSE_MS, Math.max(MINUTE, (now - event.closeTs) / 4))
  }

  for (const { ticker, eventTicker, closeTs } of predictions) {
    if (closeTs <= now) continue
    const event = events.get(eventTicker) ?? {
      eventTicker,
      closeTs,
      open: [],
      average: [],
      tapes: [],
      nextTs: closeTs,
    }
    if (!event.open.includes(ticker)) event.open = [...event.open, ticker]
    events.set(eventTicker, event)
  }

  const hasWaited = (event: FollowedEvent, ms: number): boolean =>
    asked.has(event.eventTicker) && now - (event.missedTs ?? now) > ms
  const unfinished = [...events.values()]
    .map((event) => ({
      ...event,
      nextTs: Math.round(event.nextTs),
      average: hasWaited(event, AVERAGE_WAIT_MS) ? [] : event.average,
    }))
    .filter(
      (event) =>
        event.open.length + event.average.length + event.tapes.length > 0
    )
  const isDropped = (event: FollowedEvent): boolean =>
    hasWaited(event, RESULT_WAIT_MS)
  const lost = { ...NONE_GIVEN_UP }
  for (const { open, tapes } of unfinished.filter(isDropped)) {
    lost.results += open.length
    lost.tapes += tapes.length
  }
  const givenUp = addToDay(state.givenUp ?? [], now, lost)
  return {
    state: {
      events: inOrder(unfinished.filter((event) => !isDropped(event))),
      sizes,
      ...(givenUp.length > 0 && { givenUp }),
    },
    lost,
  }
}
