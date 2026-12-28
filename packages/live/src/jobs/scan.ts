/**
 * Looks for prices that need no forecast to be worth a look, and lists the
 * markets next door.
 *
 * - Twins: the 15-minute window that closes on the hour and that hour's "above"
 *   level are almost the same bet. When one of them is cheaper, it says so.
 * - Locks: quotes on one hour's ladder that pay more than they cost whatever
 *   happens.
 * - Other markets: the 15-minute contracts on other coins, with their prices.
 *   ktrader has no odds of its own for them.
 *
 * One document, "scan/latest.json", holds what was found last and a short log of
 * what was found before.
 */
import type { Desk, Lock, MarketKind, MarketSpec, Side } from "@ktrader/core"
import { CONTRACT, DOLLAR, findTwins } from "@ktrader/core"
import { createEngine } from "@ktrader/core/live/engine"
import type { DocumentStore } from "@ktrader/db"
import { jsonDocument, updateDocument } from "@ktrader/db"
import {
  isAmount,
  isCount,
  isId,
  isMoment,
  isNumber,
  isPrice,
  isText,
  listOf,
  oneOf,
  orNull,
  shape,
} from "@ktrader/db/check"
import type { KalshiRest, MarketRow } from "@ktrader/kalshi/rest"

import type { Hub } from "../hub"
import { readDesk } from "./desk"
import { sentenceOf } from "./learn"
import type { JobReport, JobTools } from "./report"
import { abortAt, reportOf } from "./report"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
/** A hub that has no prices after this long has trouble that waiting will not cure. */
const DESK_PATIENCE_MS = 15 * SECOND
const END_MARGIN_MS = 10 * SECOND
/** Other markets are listed when they close within this time. */
const AHEAD_MS = HOUR
/** How many past finds the log keeps. */
const SIGHTINGS_KEPT = 300

/** The 15-minute contracts on the other coins. ktrader lists them and has no opinion on them. */
export const SCAN_SERIES = ["KXETH15M", "KXSOL15M", "KXXRP15M"] as const

/** As much of a contract as a line in a table needs. */
export interface ScanContract {
  ticker: string
  kind: MarketKind
  label: string
  closeTs: number
  floorStrike: number | null
}

export interface ScanTwin {
  side: Side
  cheap: ScanContract
  dear: ScanContract
  /** Saved per contract after fees, in price units (100 = 1¢). */
  saves: number
}

export interface ScanLock extends Lock {
  eventTicker: string
  closeTs: number
}

/** A market ktrader does not follow, as Kalshi lists it. */
export interface OtherMarket extends ScanContract {
  eventTicker: string
  seriesTicker: string
  title: string
  capStrike: number | null
  /** Best prices for YES. Null when nobody is there. */
  bid: number | null
  ask: number | null
  last: number | null
  /** Whole contracts. */
  volume: number
  openInterest: number
}

/** One find of an earlier run. */
export interface Sighting {
  ts: number
  what: "twin" | "lock"
  /** The contracts involved. For a twin the cheap one comes first. */
  tickers: string[]
  /** What it was worth per contract or per set after fees, in price units. */
  worth: number
}

/** "scan/latest.json" */
export interface ScanDocument {
  /** When the prices were read. */
  ts: number
  /** Largest saving first. */
  twins: ScanTwin[]
  /** Largest profit first. */
  locks: ScanLock[]
  /** Soonest to close first. */
  others: OtherMarket[]
  /** Newest first. */
  sightings: Sighting[]
}

const isKind = oneOf<MarketKind>({
  updown: true,
  above: true,
  range: true,
  other: true,
})
const isSide = oneOf<Side>({ yes: true, no: true })
const contractFields = {
  ticker: isId,
  kind: isKind,
  label: isText,
  closeTs: isMoment,
  floorStrike: orNull(isNumber),
}
const isContract = shape<ScanContract>(contractFields)
const isDocument = shape<ScanDocument>({
  ts: isMoment,
  twins: listOf(
    shape<ScanTwin>({
      side: isSide,
      cheap: isContract,
      dear: isContract,
      saves: isNumber,
    })
  ),
  locks: listOf(
    shape<ScanLock>({
      eventTicker: isId,
      closeTs: isMoment,
      legs: listOf(
        shape<Lock["legs"][number]>({
          ticker: isId,
          side: isSide,
          price: isPrice,
        })
      ),
      profit: isNumber,
      sets: isCount,
    })
  ),
  others: listOf(
    shape<OtherMarket>({
      ...contractFields,
      eventTicker: isId,
      seriesTicker: isId,
      title: isText,
      capStrike: orNull(isNumber),
      bid: orNull(isPrice),
      ask: orNull(isPrice),
      last: orNull(isPrice),
      volume: isAmount,
      openInterest: isAmount,
    })
  ),
  sightings: listOf(
    shape<Sighting>({
      ts: isMoment,
      what: oneOf<Sighting["what"]>({ twin: true, lock: true }),
      tickers: listOf(isId),
      worth: isNumber,
    })
  ),
})

const document = jsonDocument<ScanDocument>("scan/latest.json", (saved) =>
  isDocument(saved) ? saved : null
)

/** What the last scan found. Null before the first one. One read. */
export const readScan = async (
  store: DocumentStore
): Promise<ScanDocument | null> => (await document.load(store)).value

export interface ScanRequest extends JobTools {
  /** A hub of its own, ready to start. It needs no Bitcoin price. */
  openHub: () => Hub
  rest: Pick<KalshiRest, "markets">
  series?: readonly string[]
}

export interface ScanDid {
  state: "done" | "no_file_storage"
  twins: number
  locks: number
  others: number
  /** What could not be read. The rest was still saved. */
  problems: string[]
}

const contractOf = (spec: MarketSpec): ScanContract => ({
  ticker: spec.ticker,
  kind: spec.kind,
  label: spec.label,
  closeTs: spec.closeTs,
  floorStrike: spec.floorStrike,
})

const otherOf = ({
  spec,
  quote,
  volume,
  openInterest,
}: MarketRow): OtherMarket => ({
  ...contractOf(spec),
  eventTicker: spec.eventTicker,
  seriesTicker: spec.seriesTicker,
  title: spec.title,
  capStrike: spec.capStrike,
  bid: quote.bid,
  ask: quote.ask,
  last: quote.last,
  volume: volume / CONTRACT,
  openInterest: openInterest / CONTRACT,
})

/** What a desk holds that needs no forecast. */
export function findsOn(
  desk: Desk,
  now: number
): Pick<ScanDocument, "twins" | "locks"> {
  return {
    twins: findTwins(desk.current, desk.hours, now)
      .map(({ side, cheap, dear, saves }) => ({
        side,
        cheap: contractOf(cheap),
        dear: contractOf(dear),
        saves,
      }))
      .sort((a, b) => b.saves - a.saves),
    locks: desk.hours
      .flatMap(({ eventTicker, closeTs, locks }) =>
        locks.map((lock) => ({ ...lock, eventTicker, closeTs }))
      )
      .sort((a, b) => b.profit * b.sets - a.profit * a.sets),
  }
}

export async function runScan(
  request: ScanRequest
): Promise<JobReport<ScanDid>> {
  const { store, clock, rest, signal, series = SCAN_SERIES } = request
  const startedTs = clock.now()
  const end = request.deadline - END_MARGIN_MS
  const did: ScanDid = {
    state: "done",
    twins: 0,
    locks: 0,
    others: 0,
    problems: [],
  }
  const done = (left: string | null = null) =>
    reportOf("scan", request, startedTs, { did, left })
  if (store.kind === "memory") {
    did.state = "no_file_storage"
    return done("The scan needs file storage. Nothing was read.")
  }
  const attempt = async <T>(
    work: () => Promise<T>,
    otherwise: T
  ): Promise<T> => {
    try {
      return await work()
    } catch (error) {
      did.problems.push(sentenceOf(error))
      return otherwise
    }
  }

  // Kalshi's list of markets may not answer. The job answers anyway.
  const listing = abortAt(clock, end, signal)
  const [found, others] = await Promise.all([
    attempt(
      async () => {
        const { desk, ts, isWhole } = await readDesk({
          openHub: request.openHub,
          // No odds are needed here, so the engine gets nothing to make them from.
          engine: createEngine({
            closes: [],
            learned: {},
            events: [],
            settings: { bankroll: DOLLAR, risk: "standard" },
          }),
          clock,
          listenMs: 0,
          needsIndex: false,
          until: Math.min(startedTs + DESK_PATIENCE_MS, end),
          signal,
        })
        if (!isWhole)
          did.problems.push("Kalshi's Bitcoin prices did not arrive in time.")
        return { ts, ...findsOn(desk, ts) }
      },
      { ts: startedTs, twins: [], locks: [] }
    ),
    Promise.all(
      series.map((seriesTicker) =>
        attempt(
          () =>
            rest.markets(
              {
                seriesTicker,
                status: "open",
                closesFrom: startedTs,
                closesTo: startedTs + AHEAD_MS,
              },
              listing.signal
            ),
          []
        )
      )
    ),
  ])

  listing.cancel()

  const latest: Omit<ScanDocument, "sightings"> = {
    ...found,
    others: others
      .flat()
      .map(otherOf)
      .sort((a, b) => a.closeTs - b.closeTs || (a.ticker < b.ticker ? -1 : 1)),
  }
  const seen: Sighting[] = [
    ...latest.twins.map(({ cheap, dear, saves }) => ({
      ts: latest.ts,
      what: "twin" as const,
      tickers: [cheap.ticker, dear.ticker],
      worth: saves,
    })),
    ...latest.locks.map(({ legs, profit }) => ({
      ts: latest.ts,
      what: "lock" as const,
      tickers: legs.map(({ ticker }) => ticker),
      worth: profit,
    })),
  ]
  did.twins = latest.twins.length
  did.locks = latest.locks.length
  did.others = latest.others.length

  const saved = await attempt(async () => {
    await updateDocument(store, document, (before) => {
      // Two runs can get here together. The one with the newer prices stays.
      if (before && before.ts >= latest.ts) return null
      const sightings = [...seen, ...(before?.sightings ?? [])]
      return { ...latest, sightings: sightings.slice(0, SIGHTINGS_KEPT) }
    })
    return true
  }, false)
  return done(
    saved ? null : "The scan could not be saved. The next run tries again."
  )
}
