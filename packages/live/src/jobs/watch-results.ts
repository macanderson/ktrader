/**
 * Feeds the signs of the watch that read a running bot (`../result-signs.ts`): the part
 * of the watch job (`watch.ts`) that asks the database and Kalshi.
 *
 * It reads each bot's signal log from the line that the last run came to, asks Kalshi how
 * the markets of the closed rounds ended, and hands each round to both signs. It only
 * reads what the bot wrote. Lines of a run that a person deleted are left out, and a
 * stream that had taken some of them begins again.
 *
 * When the database or Kalshi does not answer, no round is taken and every one waits for
 * the next run. When the time is up, the rounds whose results are in are taken, oldest
 * first, and the next run carries on: a log that is read again from its first line can
 * need more than one run.
 */
import type { BotSide, Ending, Rule, SignalEntry } from "@ktrader/core"
import { endingOf } from "@ktrader/core/market"
import { legsOf } from "@ktrader/core/plan-legs"
import type { WatchChoice } from "@ktrader/core/watch/false-alarms"
import { watchChoiceOf, yearsForEach } from "@ktrader/core/watch/false-alarms"
import {
  hasSign,
  RESULT_SIGNS,
  resultSignPlan,
  startResultSign,
} from "@ktrader/core/watch/result-sign"
import type { ResultSignName } from "@ktrader/core/watch/result-sign"
import type { Db, DocumentStore, Viewer } from "@ktrader/db"
import {
  getRun,
  listDeletedRuns,
  readSettings,
  readSignals,
  updateDocument,
  withoutRuns,
} from "@ktrader/db"
import type { KalshiRest } from "@ktrader/kalshi/rest"

import { watchWaitsUntil } from "../gap-signs"
import {
  firstPlace,
  isDueRound,
  isLiveStream,
  isOpenRound,
  NO_RESULT_SIGNS,
  readResultSigns,
  readsFrom,
  resultSignDocuments,
  ROUND_PATIENCE_MS,
  roundsOf,
  streamKey,
  takeRounds,
  wantsRound,
  withoutRunsOf,
} from "../result-signs"
import type {
  LogPart,
  LogPlace,
  ResultRecords,
  StreamRound,
  TakeRules,
  WaitsUntil,
} from "../result-signs"

const SIDES: readonly BotSide[] = ["paper", "real"]
/** Kalshi's most for one question. */
const TICKERS_AT_ONCE = 100

export interface ResultTools {
  /** Whose bots. */
  viewer: Viewer
  /** The runs, the settings, and which runs were deleted. Null when there is no database. */
  openDb: () => Promise<Db | null>
  rest: Pick<KalshiRest, "markets">
  /** With which series these signs wait. Left out: `watchWaitsUntil`, as every sign of the watch does. */
  waitsUntil?: WaitsUntil
}

/** What a run did for these signs. */
export interface ResultsDid {
  /** Rounds that were written down, for both signs together. */
  rounds: number
  /** Signs that rang on one of them: for the log of this run, like `WatchDid.rang`. */
  rang: { sign: ResultSignName; stream: string; ts: number }[]
}

/** The new part of a bot's log. */
type Log = Pick<LogPart, "side" | "from"> & { entries: SignalEntry[] }

export interface ResultSurvey {
  records: ResultRecords
  logs: Log[]
  /** Whether a round has closed that no sign has been past. */
  hasWork: boolean
}

/** The lines after `place`, or all of them when the log there is another one: the bot puts a broken log aside and begins at line 1. */
async function readLog(
  store: DocumentStore,
  viewer: Viewer,
  side: BotSide,
  place: LogPlace | null
): Promise<Log> {
  const owner = { ...viewer, side }
  if (place) {
    const [first, ...entries] = await readSignals(store, owner, place.seq)
    if (first?.seq === place.seq && first.hash === place.hash)
      return { side, from: place, entries }
  }
  return { side, from: null, entries: await readSignals(store, owner) }
}

/** What there is to do, by the store alone: a run without a closed round wakes no database. */
export async function surveyResults(
  store: DocumentStore,
  { viewer, waitsUntil = watchWaitsUntil }: ResultTools,
  now: number
): Promise<ResultSurvey> {
  const records = await readResultSigns(store)
  const logs = await Promise.all(
    SIDES.map((side) =>
      readLog(
        store,
        viewer,
        side,
        firstPlace(
          RESULT_SIGNS.map((sign) => readsFrom(records[sign], side, waitsUntil))
        )
      )
    )
  )
  return {
    records,
    logs,
    hasWork: logs.some(({ entries }) =>
      entries.some(
        ({ line }) => line.kind === "signal" && isDueRound(line.closeTs, now)
      )
    ),
  }
}

export const readWatchChoice = async (
  db: Db,
  viewer: Viewer
): Promise<WatchChoice> => watchChoiceOf(await readSettings(db, viewer))

const ruleKey = (runId: string, leg: string | null): string =>
  `${runId} ${leg ?? ""}`

/**
 * The rule of every leg of these runs. A run that the database does not have is left out:
 * the bot could not save its history yet.
 */
async function rulesOfRuns(
  db: Db,
  viewer: Viewer,
  runIds: readonly string[]
): Promise<Map<string, Rule>> {
  const rules = new Map<string, Rule>()
  for (const runId of runIds) {
    const run = await getRun(db, viewer, runId)
    for (const { id, rule } of run ? legsOf(run.plan, {}) : [])
      rules.set(ruleKey(runId, id), rule)
  }
  return rules
}

/**
 * How these markets ended. Null for one without a result yet. Some weeks after its result
 * Kalshi lists a market no more and has it only in its archive (`KalshiRest.cutoff`). A
 * log that is read again from its first line has such markets.
 */
async function endingsOf(
  rest: ResultTools["rest"],
  tickers: readonly string[],
  signal: AbortSignal
): Promise<Map<string, Ending | null>> {
  const endings = new Map<string, Ending | null>()
  for (const archive of [false, true]) {
    const asked = tickers.filter((ticker) => !endings.has(ticker))
    if (asked.length === 0) break
    for (const { spec } of await rest.markets(
      { tickers: asked, archive },
      signal
    ))
      endings.set(spec.ticker, endingOf(spec))
  }
  return new Map(
    tickers.map((ticker) => [ticker, endings.get(ticker) ?? null] as const)
  )
}

/** The markets of these rounds, those of the oldest rounds first. */
const tickersOf = (rounds: readonly StreamRound[]): string[] => [
  ...new Set(
    rounds
      .toSorted((a, b) => a.closeTs - b.closeTs)
      .flatMap(({ signals }) => signals.map(({ line }) => line.ticker))
  ),
]

/**
 * How these markets ended, in their order, for as long as `isOver` allows. One that was
 * not asked about is not in the answer, and its round waits.
 */
async function readEndings(
  rest: ResultTools["rest"],
  tickers: readonly string[],
  isOver: () => boolean,
  signal: AbortSignal
): Promise<Map<string, Ending | null>> {
  const found = new Map<string, Ending | null>()
  for (let at = 0; at < tickers.length && !isOver(); at += TICKERS_AT_ONCE) {
    const asked = tickers.slice(at, at + TICKERS_AT_ONCE)
    try {
      for (const [ticker, ending] of await endingsOf(rest, asked, signal))
        found.set(ticker, ending)
    } catch (error) {
      // What came before the end of the time is kept, or a long log would never be read.
      if (signal.aborted) break
      throw error
    }
  }
  return found
}

/** Whether one of the signs can still take the round. */
const isWanted = (records: ResultRecords, round: StreamRound): boolean =>
  RESULT_SIGNS.some((sign) => {
    const stream = records[sign]?.streams[streamKey(round)]
    return stream
      ? wantsRound(stream, round.closeTs)
      : hasSign(resultSignPlan(round.rule), sign)
  })

/**
 * How many detectors of these signs share the owner's number: one for each stream that
 * has the sign and had a round in the last month, those of this run with them.
 *
 * @param rounds The rounds that these signs may read, taken before or not.
 */
function detectorsOf(
  records: ResultRecords,
  rounds: readonly StreamRound[],
  { now, waitsUntil }: TakeRules
): number {
  return RESULT_SIGNS.reduce((sum, sign) => {
    const known = Object.values(records[sign]?.streams ?? {}).filter(
      ({ has, series, seenTs }) =>
        has && isOpenRound(series, seenTs, { waitsUntil })
    )
    const read = rounds
      .filter(({ rule }) => hasSign(resultSignPlan(rule), sign))
      .map((round) => ({ ...round, seenTs: round.closeTs }))
    const live = [...known, ...read].filter((one) => isLiveStream(one, now))
    return sum + new Set(live.map(streamKey)).size
  }, 0)
}

export interface FeedRequest extends ResultTools {
  store: DocumentStore
  db: Db
  survey: ResultSurvey
  choice: WatchChoice
  /** Detectors of the watch beside these: one for each gap sign. */
  others: number
  now: number
  isOver: () => boolean
  signal: AbortSignal
}

export interface FeedAnswer {
  did: ResultsDid
  /** How many detectors share the owner's number now. */
  detectors: number
  /** Whether the time was up before Kalshi was asked about every round. */
  isCut: boolean
}

/** Gives both signs every round that is settled. */
export async function feedResults({
  store,
  db,
  viewer,
  rest,
  waitsUntil = watchWaitsUntil,
  survey: { records, logs },
  choice,
  others,
  now,
  isOver,
  signal,
}: FeedRequest): Promise<FeedAnswer> {
  const deleted = (await listDeletedRuns(db, viewer)).map(({ runId }) => runId)
  const kept = logs.map((log) => ({
    ...log,
    lines: withoutRuns(log.entries, deleted),
  }))
  const rules = await rulesOfRuns(db, viewer, [
    ...new Set(
      kept.flatMap(({ lines }) =>
        lines.flatMap(({ line }) =>
          line.kind === "signal" ? [line.runId] : []
        )
      )
    ),
  ])
  const ruleOf = (runId: string, leg: string | null): Rule | null =>
    rules.get(ruleKey(runId, leg)) ?? null
  const parts: LogPart[] = kept.map(({ side, from, entries, lines }) => ({
    side,
    from,
    entries,
    rounds: roundsOf(side, lines, ruleOf),
    again:
      lines.find(
        ({ line }) =>
          line.kind === "signal" &&
          line.closeTs > now - ROUND_PATIENCE_MS &&
          ruleOf(line.runId, line.leg ?? null) === null
      )?.seq ?? null,
  }))

  const take: TakeRules = { now, waitsUntil }
  const open = parts
    .flatMap(({ rounds }) => rounds)
    .filter(({ series, closeTs }) => isOpenRound(series, closeTs, take))
  const tickers = tickersOf(
    open.filter(
      (round) => isDueRound(round.closeTs, now) && isWanted(records, round)
    )
  )
  const endings = await readEndings(rest, tickers, isOver, signal)
  const detectors = others + detectorsOf(records, open, take)
  const years = yearsForEach(choice, detectors)

  const did: ResultsDid = { rounds: 0, rang: [] }
  for (const sign of RESULT_SIGNS) {
    let before = NO_RESULT_SIGNS
    let after = NO_RESULT_SIGNS
    await updateDocument(store, resultSignDocuments[sign], (saved) => {
      const { streams, ...places } = saved ?? NO_RESULT_SIGNS
      before = {
        ...places,
        streams: Object.fromEntries(
          Object.entries(streams).map(([key, stream]) => [
            key,
            withoutRunsOf(stream, deleted),
          ])
        ),
      }
      after = parts.reduce(
        (record, part) => takeRounds(sign, record, part, endings, years, take),
        before
      )
      return after
    })
    for (const [stream, { state, rang }] of Object.entries(after.streams)) {
      const { counted, refused, lastTs } =
        before.streams[stream]?.state ?? startResultSign()
      did.rounds += state.counted + state.refused - counted - refused
      for (const ts of rang)
        if (ts > (lastTs ?? 0)) did.rang.push({ sign, stream, ts })
    }
  }
  return { did, detectors, isCut: endings.size < tickers.length }
}
