/**
 * Feeds the signs of the watch that read a running bot (`../result-signs.ts`): the part
 * of the watch job (`watch.ts`) that asks the database and Kalshi.
 *
 * It reads each bot's signal log from the line that the last run came to, asks Kalshi how
 * the markets of the closed rounds ended, and hands each round to both signs. It only
 * reads what the bot wrote. Lines of a run that a person deleted are left out, and a
 * stream that had taken some of them begins again.
 *
 * Nothing is taken in part: when the database or Kalshi does not answer, every round
 * waits for the next run.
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
  isDueRound,
  isLiveStream,
  isOpenRound,
  isSettledRound,
  NO_RESULT_SIGNS,
  readResultSigns,
  resultSignDocuments,
  ROUND_PATIENCE_MS,
  roundsOf,
  streamKey,
  takeRounds,
  withoutRunsOf,
} from "../result-signs"
import type {
  LogPart,
  LogPlace,
  ResultRecords,
  ResultSignsRecord,
  SavedResultStream,
  StreamRound,
  TakeRules,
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
}

/** What a run did for these signs. */
export interface ResultsDid {
  /** Rounds that were written down, for both signs together. */
  rounds: number
  /** Signs that rang on one of them: for the log of this run, like `WatchDid.rang`. */
  rang: { sign: ResultSignName; stream: string; ts: number }[]
}

/** The new part of a bot's log. */
interface Log {
  side: BotSide
  entries: SignalEntry[]
}

export interface ResultSurvey {
  records: ResultRecords
  logs: Log[]
  /** Whether a round has closed that no sign has been past. */
  hasWork: boolean
}

/** The lines after `place`, or all of them when the log there is another one: the bot puts a broken log aside and begins at line 1. */
async function linesAfter(
  store: DocumentStore,
  viewer: Viewer,
  side: BotSide,
  place: LogPlace | null
): Promise<SignalEntry[]> {
  const owner = { ...viewer, side }
  if (place) {
    const [first, ...rest] = await readSignals(store, owner, place.seq)
    if (first?.seq === place.seq && first.hash === place.hash) return rest
  }
  return readSignals(store, owner)
}

/** What there is to do, by the store alone: a run without a closed round wakes no database. */
export async function surveyResults(
  store: DocumentStore,
  viewer: Viewer,
  now: number
): Promise<ResultSurvey> {
  const records = await readResultSigns(store)
  const logs = await Promise.all(
    SIDES.map(async (side): Promise<Log> => {
      const places = RESULT_SIGNS.map(
        (sign) => records[sign]?.read[side] ?? null
      )
      const from = places.reduce((a, b) =>
        a === null || b === null ? null : a.seq <= b.seq ? a : b
      )
      return { side, entries: await linesAfter(store, viewer, side, from) }
    })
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
 * How the markets of these rounds ended, the oldest rounds first, for as long as
 * `isOver` allows. Null for a market without a result yet. One that was not asked about
 * is not in the answer, and its round waits.
 */
async function readEndings(
  rest: ResultTools["rest"],
  rounds: readonly StreamRound[],
  isOver: () => boolean,
  signal: AbortSignal
): Promise<Map<string, Ending | null>> {
  const tickers = [
    ...new Set(
      rounds
        .toSorted((a, b) => a.closeTs - b.closeTs)
        .flatMap(({ signals }) => signals.map(({ line }) => line.ticker))
    ),
  ]
  const endings = new Map<string, Ending | null>()
  for (let at = 0; at < tickers.length && !isOver(); at += TICKERS_AT_ONCE) {
    const asked = tickers.slice(at, at + TICKERS_AT_ONCE)
    const rows = await rest.markets({ tickers: asked }, signal)
    for (const ticker of asked) endings.set(ticker, null)
    for (const { spec } of rows)
      if (endings.has(spec.ticker)) endings.set(spec.ticker, endingOf(spec))
  }
  return endings
}

const streamsOf = (record: ResultSignsRecord | null): SavedResultStream[] =>
  Object.values(record?.streams ?? {})

/** How many detectors of these signs share the owner's number: the streams that are fed today, with those that a round of this run begins. */
function detectorsOf(
  records: ResultRecords,
  rounds: readonly StreamRound[],
  now: number
): number {
  return RESULT_SIGNS.reduce((sum, sign) => {
    const live = streamsOf(records[sign]).filter((one) =>
      isLiveStream(one, now)
    )
    const fed = rounds.filter(({ rule }) => hasSign(resultSignPlan(rule), sign))
    return sum + new Set([...live, ...fed].map(streamKey)).size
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

/** Gives both signs every round that is settled. Answers what it did, and how many detectors share the number now. */
export async function feedResults({
  store,
  db,
  viewer,
  rest,
  survey: { records, logs },
  choice,
  others,
  now,
  isOver,
  signal,
}: FeedRequest): Promise<{ did: ResultsDid; detectors: number }> {
  const deleted = (await listDeletedRuns(db, viewer)).map(({ runId }) => runId)
  const kept = logs.map(({ side, entries }) => ({
    side,
    entries,
    lines: withoutRuns(entries, deleted),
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
  const parts: LogPart[] = kept.map(({ side, entries, lines }) => ({
    side,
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

  const take: TakeRules = { now, waitsUntil: watchWaitsUntil }
  const open = parts
    .flatMap(({ rounds }) => rounds)
    .filter(
      ({ series, closeTs }) =>
        isDueRound(closeTs, now) && isOpenRound(series, closeTs, take)
    )
  const endings = await readEndings(rest, open, isOver, signal)
  const detectors =
    others +
    detectorsOf(
      records,
      open.filter((round) => isSettledRound(round, endings, now)),
      now
    )
  const years = yearsForEach(choice, detectors)

  const did: ResultsDid = { rounds: 0, rang: [] }
  for (const sign of RESULT_SIGNS) {
    let before = NO_RESULT_SIGNS
    let after = NO_RESULT_SIGNS
    await updateDocument(store, resultSignDocuments[sign], (saved) => {
      const { read, streams } = saved ?? NO_RESULT_SIGNS
      before = {
        read,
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
  return { did, detectors }
}
