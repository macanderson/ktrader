/**
 * The sign of the watch that counts on how many windows a day a strategy wants to buy: an
 * edge that the market takes away can show as fewer chances before it shows as money.
 * What a stream is, the document that keeps each one, and the step that takes a day.
 * `jobs/watch-signals.ts` reads the bots' logs for it.
 *
 * **It counts for nothing yet.** No message, nobody is woken and it has no part in the owner's
 * number of false alarms: it first has to pass its test on days that nobody has seen
 * (macanderson/ktrader-data, `notes/shepherd/PLAN.md`, section 21). What is shown says how
 * far it is, and never how many signals a day had: for a bot in a blind test that would be
 * a look at the test. So no count of a day may leave this document.
 *
 * A day's count stands among those of the same kind in the 56 days before it, like a day of
 * the gap signs, and its kind is the one that the gap sign of the series gave it. A day without
 * a kind, or on which the strategy did not run on this series from midnight to midnight, is
 * refused: it would look like a day with few signals. A run can have the same strategy on
 * another series, and that says nothing about this one.
 */
import type { Rule, SignalEntry } from "@ktrader/core"
import { EVERY_SERIES } from "@ktrader/core/plan-legs"
import type { TradedLeg } from "@ktrader/core/plan-legs"
import { bodyHash, versionOf } from "@ktrader/core/strategy/catalog"
import { addSignDay, startDaySign } from "@ktrader/core/watch/day-sign"
import type {
  DaySign,
  DaySignRule,
  DayReading,
} from "@ktrader/core/watch/day-sign"
import type { Verdict } from "@ktrader/core/watch/sign-test"
import { JUDGED_DAYS } from "@ktrader/core/watch/sign-test"
import type { DocumentStore, JsonDocument } from "@ktrader/db"
import { botIdOf, jsonDocument } from "@ktrader/db"
import {
  isAmount,
  isId,
  isInteger,
  isOdds,
  isText,
  listOf,
  oneOf,
  orMissing,
  orNull,
  recordOf,
  shape,
} from "@ktrader/db/check"
import { seriesOf } from "@ktrader/kalshi/coins"

import { ALARMS_KEPT, isDaySign } from "./gap-signs"
import type { GapSignPlan } from "./gap-signs"
import { leanFactorOf } from "./gap-sign-lean"
import { isLogPlace, isSide, roundMs, streamKey } from "./result-signs"
import type { LogPlace, StreamBot, StreamId } from "./result-signs"

const DAY = 86_400_000
/** The first UTC day that counts. Nothing from before it is read. */
export const SIGNAL_DAYS_FROM = Date.UTC(2027, 0, 3)
/** The runs with the rule may leave this much of a day open: a restart. */
const MOST_OPEN_MS = 30 * 60_000
/** A stream is fed no more when its strategy has not run for so many days. */
export const SIGNAL_DAYS_LIVE = 30
/** An alarm is false when the days after it brought this part of the signals a day of those before it. */
const STILL_THERE = 0.6

/** A day on which it rang. */
export interface SignalDayAlarm {
  /** In days since 1970. */
  place: number
  /** The signals of a whole day in its window, on average. */
  before: number
  verdict: Verdict
}

export interface SavedSignalDays extends StreamId {
  /** The rule's version in the catalog. Null for a rule of the owner's own. */
  version: string | null
  sign: DaySign
  /** How far the sign was on its way to the alarm after its last day, from 0 to 1. */
  share: number
  /** The last day on which the rule ran on the series or wanted to buy. */
  lastSeen: number
  alarms: SignalDayAlarm[]
  /** The runs whose signals are in it. When one of them is deleted, the stream begins again. */
  runs: string[]
}

export interface SignalDaysRecord {
  /** The last day that was taken, for every stream. Null before the first. */
  through: number | null
  /** By bot: the last line of its log that no day to come needs, and the run that was on then. */
  bots: Record<string, { after: LogPlace | null; run: string | null }>
  /** By `streamKey`. */
  streams: Record<string, SavedSignalDays>
}

const isRecord = shape<SignalDaysRecord>({
  through: orNull(isInteger),
  bots: recordOf(shape({ after: orNull(isLogPlace), run: orNull(isId) })),
  streams: recordOf(
    shape<SavedSignalDays>({
      side: isSide,
      botId: orMissing(isId),
      botName: orMissing(isText),
      series: isId,
      hash: isId,
      version: orNull(isId),
      sign: isDaySign,
      share: isOdds,
      lastSeen: isInteger,
      alarms: listOf(
        shape<SignalDayAlarm>({
          place: isInteger,
          before: isAmount,
          verdict: oneOf<Verdict>({ false: true, right: true, open: true }),
        })
      ),
      runs: listOf(isId),
    })
  ),
})

/** "watch/signal-days.json" */
export const signalDaysDocument: JsonDocument<SignalDaysRecord> = jsonDocument(
  "watch/signal-days.json",
  (saved) => (isRecord(saved) ? saved : null)
)
export const readSignalDays = async (
  store: DocumentStore
): Promise<SignalDaysRecord | null> =>
  (await signalDaysDocument.load(store)).value

export const NO_SIGNAL_DAYS: SignalDaysRecord = {
  through: null,
  bots: {},
  streams: {},
}

/**
 * How the sign is set: as the gap sign of the series, but that counts are whole numbers, and
 * that its line is the highest there is, because nobody has measured how much these days lean
 * on the day before.
 *
 * @param years Once in so many years it may ring by mistake.
 */
export const signalDayRule = (
  { rule }: GapSignPlan,
  years: number
): DaySignRule => ({
  ...rule.sign,
  step: 1,
  leanFactor: leanFactorOf("none measured", years),
})

/** The stream as it begins again once a run of it was deleted. It keeps its last day, so none is taken twice. */
export const withoutSignalRuns = (
  stream: SavedSignalDays,
  deleted: readonly string[]
): SavedSignalDays =>
  stream.runs.some((id) => deleted.includes(id))
    ? {
        ...stream,
        sign: { ...startDaySign(), lastPlace: stream.sign.lastPlace },
        share: 0,
        alarms: [],
        runs: [],
      }
    : stream

/** What a run trades, leg by leg. Empty for a run that nobody knows. */
export type LegsOfRun = (runId: string) => readonly TradedLeg[]

/** What one bot did, for the days of its streams. */
export interface BotLog {
  bot: StreamBot
  /** The lines without those of deleted runs. */
  entries: readonly SignalEntry[]
  /** The run that was on before the first of them. */
  run: string | null
  legsOf: LegsOfRun
}

interface Span {
  runId: string
  from: number
  to: number
}

/** When each run was on. One that has no end yet, or broke off without a word, lasts until the next begins. */
export function spansOf({
  entries,
  run,
}: Pick<BotLog, "entries" | "run">): Span[] {
  const spans: Span[] = []
  let on: { runId: string; from: number } | null =
    run === null ? null : { runId: run, from: -Infinity }
  const end = (to: number): void => {
    if (on) spans.push({ ...on, to })
    on = null
  }
  for (const { line } of entries) {
    if (line.kind === "run") {
      end(line.ts)
      on = { runId: line.runId, from: line.ts }
    } else if (line.kind === "stop") end(line.ts)
  }
  end(Infinity)
  return spans
}

/** What a day held for one stream. */
interface StreamDay {
  id: StreamId
  rule: Rule
  /** The windows in which the rule wanted to buy, by their close. */
  closes: Set<number>
  runs: Set<string>
}

/** Every stream that wanted to buy in a window of these series that opened on the day. */
function wantedOn(
  { bot, entries, legsOf }: BotLog,
  place: number,
  isRead: (series: string) => boolean
): Map<string, StreamDay> {
  const days = new Map<string, StreamDay>()
  for (const { line } of entries) {
    if (line.kind !== "signal") continue
    const { ticker, closeTs, runId, leg = null } = line
    const series = seriesOf(ticker)
    if (!isRead(series)) continue
    if (Math.floor((closeTs - roundMs(series)) / DAY) !== place) continue
    const rule = legsOf(runId).find((one) => one.id === leg)?.rule
    if (!rule) continue
    const id: StreamId = { ...bot, series, hash: bodyHash(rule) }
    const key = streamKey(id)
    const day = days.get(key) ?? {
      id,
      rule,
      closes: new Set(),
      runs: new Set(),
    }
    day.closes.add(closeTs)
    day.runs.add(runId)
    days.set(key, day)
  }
  return days
}

/** Whether a leg trades this rule on this series. */
const isLegOf = (
  { rule, markets }: TradedLeg,
  { hash, series }: Pick<StreamId, "hash" | "series">
): boolean =>
  markets.some(
    (market) => market.series === EVERY_SERIES || market.series === series
  ) && bodyHash(rule) === hash

/** For how long of the day runs that `trades` is true for were on. */
function coveredMs(
  spans: readonly Span[],
  trades: (runId: string) => boolean,
  place: number
): number {
  const [from, to] = [place * DAY, (place + 1) * DAY]
  return spans.reduce(
    (sum, span) =>
      trades(span.runId)
        ? sum + Math.max(0, Math.min(to, span.to) - Math.max(from, span.from))
        : sum,
    0
  )
}

/** The signals of a whole day after `place`, on average, over the days of the window. Null without one. */
function perDayAfter({ past }: DaySign, place: number): number | null {
  const after = past.filter((one) => one.place > place)
  return after.length === 0
    ? null
    : after.reduce((sum, { value }) => sum + value, 0) / after.length
}

/** The alarms with a verdict for each that can be judged now: `JUDGED_DAYS` after it. */
const judged = (
  alarms: readonly SignalDayAlarm[],
  sign: DaySign,
  today: number
): SignalDayAlarm[] =>
  alarms.map((alarm) => {
    if (alarm.verdict !== "open" || today !== alarm.place + JUDGED_DAYS)
      return alarm
    const after = perDayAfter(sign, alarm.place)
    return after === null
      ? alarm
      : {
          ...alarm,
          verdict: after >= STILL_THERE * alarm.before ? "false" : "right",
        }
  })

/** What the day before it left of a stream, and the day's reading. */
function takeDay(
  stream: SavedSignalDays,
  rule: DaySignRule,
  place: number,
  reading: DayReading | null
): SavedSignalDays {
  const { sign, share, alarm } = addSignDay(rule, stream.sign, {
    place,
    reading,
  })
  const alarms = judged(stream.alarms, sign, place)
  if (alarm) {
    const window = stream.sign.past
    const before =
      window.reduce((sum, { value }) => sum + value, 0) / window.length
    alarms.push({ place, before, verdict: "open" })
  }
  return { ...stream, sign, share, alarms: alarms.slice(-ALARMS_KEPT) }
}

export interface SignalDay {
  place: number
  /** The gap signs that have begun: only their series are read. */
  plans: readonly GapSignPlan[]
  /** The kind that the gap sign of a series gave the day. Null without one. */
  kindOf: (dataset: string) => string | null
  /** Once in so many years each stream may ring by mistake. */
  years: number
}

/** The streams after one more day of one bot. Those of the others are left as they are. */
export function takeSignalDay(
  streams: SignalDaysRecord["streams"],
  log: BotLog,
  { place, plans, kindOf, years }: SignalDay
): SignalDaysRecord["streams"] {
  const planOf = new Map(plans.map((plan) => [plan.series, plan]))
  const wanted = wantedOn(log, place, (series) => planOf.has(series))
  const spans = spansOf(log)
  const next = { ...streams }
  for (const [key, { id, rule }] of wanted)
    next[key] ??= {
      ...id,
      version: versionOf(rule)?.id ?? null,
      sign: startDaySign(),
      share: 0,
      lastSeen: place,
      alarms: [],
      runs: [],
    }
  for (const [key, stream] of Object.entries(next)) {
    const plan = planOf.get(stream.series)
    if (botIdOf(stream) !== botIdOf(log.bot) || !plan) continue
    const day = wanted.get(key)
    const open =
      DAY -
      coveredMs(
        spans,
        (runId) => log.legsOf(runId).some((leg) => isLegOf(leg, stream)),
        place
      )
    const lastSeen = day || open < DAY ? place : stream.lastSeen
    if (place > lastSeen + SIGNAL_DAYS_LIVE) continue
    const kind = kindOf(plan.dataset)
    const isWhole = kind !== null && open <= MOST_OPEN_MS
    next[key] = takeDay(
      {
        ...stream,
        ...log.bot,
        lastSeen,
        runs: [...new Set([...stream.runs, ...(day?.runs ?? [])])],
      },
      signalDayRule(plan, years),
      place,
      isWhole ? { value: day?.closes.size ?? 0, kind } : null
    )
  }
  return next
}

/** Where the next day's reading of a log begins: after the last line from before it, with the run that was on then. */
export function signalDaysGoOn(
  { entries, run }: Pick<BotLog, "entries" | "run">,
  from: LogPlace | null,
  through: number
): SignalDaysRecord["bots"][string] {
  const next = entries.findIndex(({ line }) => line.ts >= (through + 1) * DAY)
  const before = next === -1 ? entries : entries.slice(0, next)
  const last = before.at(-1)
  const on = spansOf({ entries: before, run }).at(-1)
  return {
    after: last ? { seq: last.seq, hash: last.hash } : from,
    run: on?.to === Infinity ? on.runId : null,
  }
}
