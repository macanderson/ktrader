/**
 * Feeds the signs of the watch that read a running bot (`../result-signs.ts`): the part
 * of the watch job (`watch.ts`) that asks the database and Kalshi.
 *
 * It reads the signal log of each bot on the list from the line that the last run came to,
 * asks Kalshi how the markets of the closed rounds ended, and hands each round to both
 * signs. The bots with real money come first in all of it. It only reads what the bot wrote. Lines of a run that a person deleted are left out, and a
 * stream that had taken some of them begins again.
 *
 * When the database or Kalshi does not answer, no round is taken and every one waits for
 * the next run. When the time is up, the rounds whose results are in are taken, those with
 * real money first and then the oldest, and the next run carries on: a log that is read again from its first line can
 * need more than one run.
 */
import type { Ending, Rule, SignalEntry } from "@ktrader/core"
import { OLD_BOTS } from "@ktrader/core/bots/list"
import type { BotList, ListedBot } from "@ktrader/core/bots/list"
import { endingOf } from "@ktrader/core/market"
import { legsOf } from "@ktrader/core/plan-legs"
import type { TradedLeg } from "@ktrader/core/plan-legs"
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
  ownerOfBot,
  readBotList,
  readSettings,
  readSignals,
  updateDocument,
  withoutRuns,
} from "@ktrader/db"
import { DEFAULT_SERIES } from "@ktrader/kalshi/plan-series"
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
  STREAM_LIVES_MS,
  streamBotOf,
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
import { keepFailedSigns } from "../sign-tests"

const NO_BOT_LIST =
  "The list of the bots is damaged. Only the signs of the two old bots were fed, and those of the others wait."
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
type Log = Pick<LogPart, "bot" | "from"> & { entries: SignalEntry[] }

export interface ResultSurvey {
  records: ResultRecords
  logs: Log[]
  /** Whether a round has closed that no sign has been past. */
  hasWork: boolean
  /** Whether the time was up before every log was read. */
  isCut: boolean
  /** Why some bots were left out, for the report. */
  problem: string | null
}

const isReal = ({ side }: Pick<ListedBot, "side">): number =>
  side === "real" ? 1 : 0

/**
 * The bots that the signs read, those with real money first. One that was put away is
 * read for as long as its streams share the owner's number: its last rounds still close.
 */
export const watchedBots = (bots: BotList, now: number): ListedBot[] =>
  bots
    .filter(
      ({ archivedTs }) =>
        archivedTs === null || archivedTs > now - STREAM_LIVES_MS
    )
    .toSorted((a, b) => isReal(b) - isReal(a))

/** The lines after `place`, or all of them when the log there is another one: the bot puts a broken log aside and begins at line 1. */
export async function readLog(
  store: DocumentStore,
  viewer: Viewer,
  listed: ListedBot,
  place: LogPlace | null
): Promise<Log> {
  const owner = ownerOfBot(viewer, listed)
  const bot = streamBotOf(listed)
  if (place) {
    const [first, ...entries] = await readSignals(store, owner, place.seq)
    if (first?.seq === place.seq && first.hash === place.hash)
      return { bot, from: place, entries }
  }
  return { bot, from: null, entries: await readSignals(store, owner) }
}

/** What there is to do, by the store alone: a run without a closed round wakes no database. */
export async function surveyResults(
  store: DocumentStore,
  { viewer, waitsUntil = watchWaitsUntil }: ResultTools,
  now: number,
  isOver: () => boolean
): Promise<ResultSurvey> {
  const [records, list] = await Promise.all([
    readResultSigns(store),
    readBotList(store, viewer),
  ])
  const bots = watchedBots(list?.bots ?? OLD_BOTS, now)
  const logs: Log[] = []
  for (const listed of bots) {
    if (isOver()) break
    const bot = streamBotOf(listed)
    const place = firstPlace(
      RESULT_SIGNS.map((sign) => readsFrom(records[sign], bot, waitsUntil))
    )
    logs.push(await readLog(store, viewer, listed, place))
  }
  return {
    records,
    logs,
    hasWork: logs.some(({ entries }) =>
      entries.some(
        ({ line }) => line.kind === "signal" && isDueRound(line.closeTs, now)
      )
    ),
    isCut: logs.length < bots.length,
    problem: list === null ? NO_BOT_LIST : null,
  }
}

export const readWatchChoice = async (
  db: Db,
  viewer: Viewer
): Promise<WatchChoice> => watchChoiceOf(await readSettings(db, viewer))

/**
 * What these runs trade, leg by leg, with the series of each as the bot takes them. A run that the database does not have is left out:
 * the bot could not save its history yet.
 */
export async function rulesOfRuns(
  db: Db,
  viewer: Viewer,
  runIds: readonly string[]
): Promise<Map<string, TradedLeg[]>> {
  const rules = new Map<string, TradedLeg[]>()
  for (const runId of runIds) {
    const run = await getRun(db, viewer, runId)
    if (run) rules.set(runId, legsOf(run.plan, DEFAULT_SERIES))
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

/** The markets of these rounds: those with real money first, and among them those of the oldest rounds. */
const tickersOf = (rounds: readonly StreamRound[]): string[] => [
  ...new Set(
    rounds
      .toSorted((a, b) => isReal(b) - isReal(a) || a.closeTs - b.closeTs)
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
 * How many detectors share the half of the owner's number for these signs: one for each stream that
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
  now: number
  isOver: () => boolean
  signal: AbortSignal
}

export interface FeedAnswer {
  did: ResultsDid
  /** How many detectors share the half of the owner's number for these signs now. */
  resultDetectors: number
  /** Whether the time was up before every log was read and Kalshi was asked about every round. */
  isCut: boolean
}

/** Gives both signs every round that is settled. */
export async function feedResults({
  store,
  db,
  viewer,
  rest,
  waitsUntil = watchWaitsUntil,
  survey: { records, logs, isCut },
  choice,
  now,
  isOver,
  signal,
}: FeedRequest): Promise<FeedAnswer> {
  const deleted = (await listDeletedRuns(db, viewer)).map(({ runId }) => runId)
  // Before `withoutRunsOf` takes the alarms of a deleted run away.
  await keepFailedSigns(store, now)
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
    rules.get(runId)?.find(({ id }) => id === leg)?.rule ?? null
  const parts: LogPart[] = kept.map(({ bot, from, entries, lines }) => ({
    bot,
    from,
    entries,
    rounds: roundsOf(bot, lines, ruleOf),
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
  const resultDetectors = detectorsOf(records, open, take)
  const years = yearsForEach(choice, "results", resultDetectors)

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
  return {
    did,
    resultDetectors,
    isCut: isCut || endings.size < tickers.length,
  }
}
