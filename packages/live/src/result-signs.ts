/**
 * The signs of the watch that read a running bot: its orders against their line
 * ("results"), and the odds that a rule trades on against the price ("odds"). What a
 * sign makes of a round is in `@ktrader/core/watch/result-sign`. This file holds which
 * streams there are, which rounds of the signal log they take, and the document that
 * keeps each sign. `jobs/watch-results.ts` feeds them. They tell and stop nothing.
 *
 * A stream is one strategy of one bot on one series of contracts. The strategy goes by the name of its rule without its size (`bodyHash`), so a
 * run with another size goes on with the stream, and another version begins one of its
 * own. Nothing here knows a kind of contract: the series is read off the ticker in the
 * signal log.
 *
 * Each sign has a document of its own, "watch/results.json" and "watch/odds.json". A
 * round is taken once (`addRound`), so whoever reads the log again from its first line
 * comes to the same signs. That is also how the rounds come in that were passed while the
 * watch waited with their series (`ResultSignsRecord.waits`). No bot reads the documents.
 *
 * In this order: the documents and their checks, how often a detector may ring
 * (`streamRunLength`), the rounds in a log (`roundsOf`), which of them a sign may read
 * (`isOpenRound`, `wantsRound`, `isSettledRound`), and taking them (`readsFrom`, `takeRounds`).
 *
 * What is set here was written down before the first real round was read:
 * macanderson/ktrader-data, `notes/watch-results/ENTRY.md`. Another idea is another sign.
 */
import type { BotSide, Rule, SignalEntry } from "@ktrader/core"
import { isSaleSignal, signalCosts } from "@ktrader/core/bot"
import { isOldBot } from "@ktrader/core/bots/list"
import type { ListedBot } from "@ktrader/core/bots/list"
import { bodyHash, versionOf } from "@ktrader/core/strategy/catalog"
import { runLengthFor } from "@ktrader/core/watch/e-detector"
import {
  addRound,
  hasSign,
  readRound,
  resultSignPlan,
  startResultSign,
} from "@ktrader/core/watch/result-sign"
import type {
  Endings,
  ResultSign,
  ResultSignName,
  RoundSignal,
} from "@ktrader/core/watch/result-sign"
import { addJudged, startJudged } from "@ktrader/core/watch/sign-test"
import type { AlarmJudged } from "@ktrader/core/watch/sign-test"
import type { DocumentStore, JsonDocument } from "@ktrader/db"
import { botIdOf, jsonDocument } from "@ktrader/db"
import {
  type Check,
  isAmount,
  isBoolean,
  isCount,
  isId,
  isMoment,
  isNumber,
  isOdds,
  isText,
  listOf,
  oneOf,
  orMissing,
  orNull,
  recordOf,
  shape,
} from "@ktrader/db/check"
import { seriesOf, upDownOf } from "@ktrader/kalshi/coins"
import { isHourly } from "@ktrader/kalshi/tickers"

import { ALARMS_KEPT, isDetector, LINES_KEPT } from "./gap-signs"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** Only rounds that close after this moment count. The log from before it was there when the signs were set. */
export const FIRST_ROUND_TS = Date.UTC(2026, 11, 31)
/** A round is taken this long after its close at the earliest: the bot has written its last fill by then. */
const ROUND_READY_MS = 2 * MINUTE
/**
 * How long a round waits for the result of a market, or for the end of an order. Until
 * then it holds back the later rounds of its stream, because a detector takes them in
 * their order. After that it counts as refused.
 */
export const ROUND_PATIENCE_MS = DAY
/** A stream is one of the detectors that share the owner's number while its newest round is this young. */
export const STREAM_LIVES_MS = 30 * DAY

/**
 * Which bot a stream is of. The two bots from before there was a list go by their side
 * alone, so what was saved of them before the others had signs holds as it is.
 */
export interface StreamBot {
  side: BotSide
  /** For a bot that was made for the list: its id, and what people called it at its newest round. */
  botId?: string
  botName?: string
}
export const streamBotOf = ({ id, side, name }: ListedBot): StreamBot =>
  isOldBot(id) ? { side } : { side, botId: id, botName: name }

/** A strategy of a bot on a series. `streamKey` is its name in both documents. */
export interface StreamId extends StreamBot {
  series: string
  /** `bodyHash` of the rule. */
  hash: string
}
export const streamKey = ({ series, hash, ...bot }: StreamId): string =>
  `${botIdOf(bot)} ${series} ${hash}`

/** One round as a sign took it. */
export interface ResultRound {
  /** When its markets closed. */
  ts: number
  /** `RoundTaken.share`. */
  share: number
  /** False when it gave no evidence. */
  counted: boolean
  /** `RoundRead.measure`, for `soonest`. */
  measure: [number, number] | null
}

export interface SavedResultStream extends StreamId {
  /** The rule's version in the catalog, such as "learned-odds@12". Null for a rule of the owner's own. */
  version: string | null
  /** False when the rule cannot have this sign (`resultSignPlan`): it is then named here and never fed. */
  has: boolean
  /**
   * When its newest round closes, whatever came of it: also one that waits, and one in
   * which no order bought anything, so that it was none for `results`. `state.lastTs` is
   * the newest one that the sign took.
   */
  seenTs: number
  state: ResultSign
  /** The newest rounds, oldest first: `LINES_KEPT` of them. */
  rounds: ResultRound[]
  /** When the rounds closed on which it rang, and on which it got into doubt, oldest first. */
  rang: number[]
  doubted: number[]
  /** What the rounds after each of those alarms say about it, in the order of `rang` (`@ktrader/core/watch/sign-test`). Left out before the first one. */
  judged?: AlarmJudged[]
  /** The runs whose rounds are in it. When one of them is deleted, the stream begins again. */
  runs: string[]
}

/** A line of a signal log. The hash tells whether the log is still the same one. */
export interface LogPlace {
  seq: number
  hash: string
}

export interface ResultSignsRecord {
  /** By the id of the bot: the last line of its log that no round to come needs. Left out for the whole log. */
  read: Record<string, LogPlace>
  /**
   * By bot and series, for each series that the watch waits with: the line before the
   * first round that was passed for that. Null when that round is the first of the log.
   * Once the wait has an end, the log is read again from there (`readsFrom`): the end is
   * written down only when it lies in the past, and the rounds since it are to be taken.
   */
  waits: Record<string, Record<string, LogPlace | null>>
  /** By `streamKey`. */
  streams: Record<string, SavedResultStream>
}

export const isSide = oneOf<BotSide>({ paper: true, real: true })
const isPair: Check<[number, number]> = (value): value is [number, number] =>
  Array.isArray(value) && value.length === 2 && value.every(isNumber)
export const isLogPlace = shape<LogPlace>({ seq: isCount, hash: isId })

const isRecord = shape<ResultSignsRecord>({
  read: recordOf(isLogPlace),
  waits: recordOf(recordOf(orNull(isLogPlace))),
  streams: recordOf(
    shape<SavedResultStream>({
      side: isSide,
      botId: orMissing(isId),
      botName: orMissing(isText),
      series: isId,
      hash: isId,
      version: orNull(isId),
      has: isBoolean,
      seenTs: isMoment,
      state: shape<ResultSign>({
        detector: isDetector,
        lastTs: orNull(isMoment),
        counted: isCount,
        refused: isCount,
        alarms: isCount,
      }),
      rounds: listOf(
        shape<ResultRound>({
          ts: isMoment,
          share: isOdds,
          counted: isBoolean,
          measure: orNull(isPair),
        })
      ),
      rang: listOf(isMoment),
      doubted: listOf(isMoment),
      judged: orMissing(
        listOf(
          shape<AlarmJudged>({
            ts: isMoment,
            count: isCount,
            sum: isNumber,
            weight: isAmount,
          })
        )
      ),
      runs: listOf(isId),
    })
  ),
})

const documentOf = (name: string): JsonDocument<ResultSignsRecord> =>
  jsonDocument(name, (saved) => (isRecord(saved) ? saved : null))

/** The document of each sign. */
export const resultSignDocuments: Readonly<
  Record<ResultSignName, JsonDocument<ResultSignsRecord>>
> = {
  results: documentOf("watch/results.json"),
  odds: documentOf("watch/odds.json"),
}

/** Null for a sign that has read nothing, and for a document that is damaged. */
export type ResultRecords = Record<ResultSignName, ResultSignsRecord | null>

/**
 * Both signs as they stand. Their numbers are worked out from Kalshi's prices: they are
 * the owner's, as those of `readGapSigns` are.
 */
export async function readResultSigns(
  store: DocumentStore
): Promise<ResultRecords> {
  const [results, odds] = await Promise.all([
    resultSignDocuments.results.load(store),
    resultSignDocuments.odds.load(store),
  ])
  return { results: results.value, odds: odds.value }
}

export const NO_RESULT_SIGNS: ResultSignsRecord = {
  read: {},
  waits: {},
  streams: {},
}

/**
 * How long a round of the series lasts. A series that is in no list counts as one of 15
 * minutes: too many rounds a year make a sign ring less often, never more.
 */
export const roundMs = (series: string): number =>
  isHourly(series) ? HOUR : (upDownOf(series)?.minutes ?? 15) * MINUTE

/** The run length of a stream's detector, when each may ring by mistake once in `years` years. */
export const streamRunLength = (series: string, years: number): number =>
  runLengthFor(roundMs(series), years)

/** Whether the strategy still trades the series: it had a round in the last `STREAM_LIVES_MS`. */
export const isLiveStream = (
  { seenTs }: Pick<SavedResultStream, "seenTs">,
  now: number
): boolean => seenTs > now - STREAM_LIVES_MS

/** All signals to buy of one strategy on the markets of one series that closed together. */
export interface StreamRound extends StreamId {
  rule: Rule
  closeTs: number
  signals: RoundSignal[]
  /** The runs that the signals are of. */
  runs: string[]
  /** The number of its first signal in the log. */
  first: number
  /** Whether every order of it is over. Its last fill is in the log then. */
  isOver: boolean
}

/** What a rule was in a run, by the run and the name of the leg. Null for a run that nobody knows. */
export type RuleOfSignal = (runId: string, leg: string | null) => Rule | null

/**
 * The rounds in a part of one bot's signal log, oldest first.
 *
 * @param entries The lines without those of deleted runs (`withoutRuns`). A fill and the
 *   end of an order count for a signal among them.
 */
export function roundsOf(
  bot: StreamBot,
  entries: readonly SignalEntry[],
  ruleOf: RuleOfSignal
): StreamRound[] {
  const costs = new Map(signalCosts(entries).map((cost) => [cost.seq, cost]))
  const over = new Set(
    entries.flatMap(({ line }) => (line.kind === "order" ? [line.signal] : []))
  )
  const rounds = new Map<string, StreamRound>()
  const hashes = new Map<Rule, string>()
  for (const { seq, line } of entries) {
    if (line.kind !== "signal" || isSaleSignal(line)) continue
    const rule = ruleOf(line.runId, line.leg ?? null)
    if (!rule) continue
    const hash = hashes.get(rule) ?? bodyHash(rule)
    hashes.set(rule, hash)
    const { closeTs, ticker, runId } = line
    const id: StreamId = { ...bot, series: seriesOf(ticker), hash }
    const key = `${streamKey(id)} ${closeTs}`
    const round = rounds.get(key) ?? {
      ...id,
      rule,
      closeTs,
      signals: [],
      runs: [],
      first: seq,
      isOver: true,
    }
    round.signals.push({ line, cost: costs.get(seq) ?? null })
    if (!round.runs.includes(runId)) round.runs.push(runId)
    round.isOver &&= line.order === null || over.has(seq)
    rounds.set(key, round)
  }
  return [...rounds.values()].sort((a, b) => a.closeTs - b.closeTs)
}

/** Until when the watch waits with a series: `watchWaitsUntil` in gap-signs.ts. */
export type WaitsUntil = (series: string) => number | null

/** What decides whether a round is taken now. */
export interface TakeRules {
  now: number
  waitsUntil: WaitsUntil
}

/**
 * Whether a round is any sign's to read. One of a series that the watch waits with is
 * not, and nothing of it may be looked at: `WATCH_WAITS` in gap-signs.ts.
 */
export function isOpenRound(
  series: string,
  closeTs: number,
  { waitsUntil }: Pick<TakeRules, "waitsUntil">
): boolean {
  const until = waitsUntil(series)
  return until !== null && closeTs > Math.max(FIRST_ROUND_TS, until)
}

const startStream = (
  bot: StreamBot,
  { series, hash, rule, closeTs }: StreamRound,
  sign: ResultSignName
): SavedResultStream => ({
  ...bot,
  series,
  hash,
  version: versionOf(rule)?.id ?? null,
  has: hasSign(resultSignPlan(rule), sign),
  seenTs: closeTs,
  state: startResultSign(),
  rounds: [],
  rang: [],
  doubted: [],
  runs: [],
})

/** Whether a sign can still take a round that closed then. Kalshi is asked for no other (`jobs/watch-results.ts`). */
export const wantsRound = (
  { has, state: { lastTs } }: Pick<SavedResultStream, "has" | "state">,
  closeTs: number
): boolean => has && (lastTs === null || closeTs > lastTs)

/**
 * The stream without anything of the runs that were deleted. What a detector has taken
 * cannot be taken out of it, so the whole stream begins again at zero. It keeps the time
 * of its last round, so that no round is taken twice.
 */
export const withoutRunsOf = (
  stream: SavedResultStream,
  deleted: readonly string[]
): SavedResultStream =>
  stream.runs.some((id) => deleted.includes(id))
    ? {
        ...stream,
        state: { ...startResultSign(), lastTs: stream.state.lastTs },
        rounds: [],
        rang: [],
        doubted: [],
        judged: undefined,
        runs: [],
      }
    : stream

const newest = <T>(list: readonly T[], one: T, kept: number): T[] =>
  [...list, one].slice(-kept)

/** One stream after one more round. The same one when the round is not after its last. */
function takeRound(
  sign: ResultSignName,
  stream: SavedResultStream,
  round: StreamRound,
  endings: Endings,
  years: number
): SavedResultStream {
  const { closeTs, rule, signals } = round
  const read = readRound(sign, resultSignPlan(rule), signals, endings)
  if (!read) return stream
  const taken = addRound(
    stream.state,
    closeTs,
    read.evidence,
    streamRunLength(stream.series, years)
  )
  if (!taken) return stream
  const { share, alarm, doubt } = taken
  const judged = addJudged(stream.judged ?? [], closeTs, read.judged)
  if (alarm) judged.push(startJudged(closeTs))
  return {
    ...stream,
    state: taken.sign,
    rounds: newest(
      stream.rounds,
      {
        ts: closeTs,
        share,
        counted: read.evidence !== null,
        measure: read.measure && [...read.measure],
      },
      LINES_KEPT
    ),
    rang: alarm ? newest(stream.rang, closeTs, ALARMS_KEPT) : stream.rang,
    doubted: doubt
      ? newest(stream.doubted, closeTs, ALARMS_KEPT)
      : stream.doubted,
    ...(judged.length > 0 ? { judged: judged.slice(-ALARMS_KEPT) } : {}),
    runs: [...new Set([...stream.runs, ...round.runs])],
  }
}

/** Whether a round has closed long enough ago to be looked at. */
export const isDueRound = (closeTs: number, now: number): boolean =>
  closeTs <= now - ROUND_READY_MS

/**
 * Whether nothing more will be known of a round, so that a sign can take it. A market
 * that nobody has asked Kalshi about is missing in `endings`, and no patience ends that.
 */
function isSettledRound(
  { closeTs, signals, isOver }: StreamRound,
  endings: Endings,
  now: number
): boolean {
  const ends = signals.map(({ line }) => endings.get(line.ticker))
  if (!isDueRound(closeTs, now) || ends.includes(undefined)) return false
  return (isOver && !ends.includes(null)) || closeTs <= now - ROUND_PATIENCE_MS
}

/** The part of one bot's log that is handed in. */
export interface LogPart {
  bot: StreamBot
  /** The line before the first of `entries`. Null when they are the whole log. */
  from: LogPlace | null
  /** `roundsOf` that part. */
  rounds: readonly StreamRound[]
  /** The lines as they are in the log, also those of deleted runs. */
  entries: readonly SignalEntry[]
  /** A line that has to be read again whatever becomes of the rounds: the first of a run that nobody knows yet. */
  again?: number | null
}

/** The line after which a sign has to read a bot's log now. Null for the whole log. */
export function readsFrom(
  record: ResultSignsRecord | null,
  bot: StreamBot,
  waitsUntil: WaitsUntil
): LogPlace | null {
  const id = botIdOf(bot)
  const passed = Object.entries(record?.waits[id] ?? {}).flatMap(
    ([series, place]) => (waitsUntil(series) === null ? [] : [place])
  )
  return firstPlace([record?.read[id] ?? null, ...passed])
}

/** The one that comes first in the log. */
export const firstPlace = (
  places: readonly (LogPlace | null)[]
): LogPlace | null =>
  places.reduce((a, b) =>
    a === null || b === null ? null : a.seq <= b.seq ? a : b
  )

/**
 * A sign's document after the rounds of one bot that can be taken now, each stream's in
 * their order. A round that still waits holds back the later ones of its stream, and the
 * log is read again from it the next time. One of a series that the watch waits with
 * holds back nothing: its place is kept in `waits`.
 *
 * A round from before the signs were set (`FIRST_ROUND_TS`), or from before the end of a
 * wait, is nobody's. It begins no stream: a strategy that has traded nothing since would
 * be named for good.
 *
 * @param endings How the markets ended: null for one that Kalshi was asked about and gave no result for.
 * @param years Once in so many years each detector may ring by mistake (`yearsForEach`).
 */
export function takeRounds(
  sign: ResultSignName,
  before: ResultSignsRecord,
  { bot, from, rounds, entries, again }: LogPart,
  endings: Endings,
  years: number,
  rules: TakeRules
): ResultSignsRecord {
  const id = botIdOf(bot)
  const streams = { ...before.streams }
  const held = new Set<string>()
  /** The first line that a later run needs again. */
  let needed = again ?? Infinity
  /** By series, the first line that was passed because the watch waits with it. */
  const passed = new Map<string, number>()
  for (const round of rounds) {
    const { series, closeTs, first } = round
    const until = rules.waitsUntil(series)
    if (closeTs <= Math.max(FIRST_ROUND_TS, until ?? 0)) continue
    const key = streamKey(round)
    const found = streams[key] ?? startStream(bot, round, sign)
    const seenTs = Math.max(found.seenTs, closeTs)
    const stream = { ...found, ...bot, seenTs }
    streams[key] = stream
    if (until === null) {
      passed.set(series, Math.min(passed.get(series) ?? Infinity, first))
      continue
    }
    if (!wantsRound(stream, closeTs)) continue
    if (held.has(key) || !isSettledRound(round, endings, rules.now)) {
      held.add(key)
      needed = Math.min(needed, first)
      continue
    }
    streams[key] = takeRound(sign, stream, round, endings, years)
  }
  const lineBefore = (seq: number): LogPlace | null => {
    const last = entries.findLast((entry) => entry.seq < seq)
    return last ? { seq: last.seq, hash: last.hash } : from
  }
  const read = { ...before.read }
  const last = lineBefore(needed)
  if (last) read[id] = last
  else delete read[id]
  const waits: Record<string, LogPlace | null> = {}
  for (const [series, first] of passed) waits[series] = lineBefore(first)
  // A place from an earlier run lies further up, or in a log that the bot has put aside
  // since. In that case this is the whole of the new one, and `passed` has all of it.
  if (from !== null)
    for (const [series, place] of Object.entries(before.waits[id] ?? {}))
      if (rules.waitsUntil(series) === null) waits[series] = place
  return { streams, read, waits: { ...before.waits, [id]: waits } }
}
