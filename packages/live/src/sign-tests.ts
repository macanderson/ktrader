/**
 * How each sign of the watch stands in the test of its first twelve months
 * (`@ktrader/core/watch/sign-test`), over all its series and streams. Whoever tells the
 * owner or wakes the shepherd asks here first: a sign that failed is silent (`watchNews`).
 *
 * The alarms on results and odds are judged by the rounds after them
 * (`SavedResultStream.judged`), and those on signals a day by the days after them
 * (`signal-days.ts`). Those that read the markets are judged by the research tables, which
 * the app does not have: whoever has read them writes the verdict down with the capability
 * `watch_judge`, and it is kept in "watch/verdicts.json". A verdict is given once and never
 * changed.
 *
 * Nothing brings a sign back that has failed. Its alarms can go: a run is deleted, or the
 * verdicts are damaged. So that it failed is written down by itself, in "watch/failed-signs.json"
 * (`keepFailedSigns`), and `signTests` goes by that first.
 */
import { RESULT_SIGNS } from "@ktrader/core/watch/result-sign"
import type { ResultSignName } from "@ktrader/core/watch/result-sign"
import {
  FALSE_ALARMS_FAIL,
  JUDGED_DAYS,
  JUDGED_MS,
  signTestOf,
  verdictOf,
} from "@ktrader/core/watch/sign-test"
import type { JudgedAlarm, SignTest } from "@ktrader/core/watch/sign-test"
import type { DocumentStore, JsonDocument } from "@ktrader/db"
import { jsonDocument, updateDocument } from "@ktrader/db"
import {
  isId,
  isInteger,
  isMoment,
  isText,
  listOf,
  oneOf,
  orMissing,
  shape,
} from "@ktrader/db/check"

import { FALL_FIRST_DAY, readFallSigns } from "./fall-signs"
import type { FallSignsRecord } from "./fall-signs"
import { FIRST_DAY, readGapSigns } from "./gap-signs"
import type { GapSignsRecord } from "./gap-signs"
import {
  FIRST_ROUND_TS,
  readResultSigns,
  ROUND_PATIENCE_MS,
} from "./result-signs"
import type { ResultRecords } from "./result-signs"
import { readSignalDays, SIGNAL_DAYS_FROM } from "./signal-days"
import type { SignalDaysRecord } from "./signal-days"

const DAY = 86_400_000

/** The signs that read the markets, by the name that `watch_judge` takes: the gap by its rank, and by its fall. */
export type MarketSignName = "gap" | "fall"
export type WatchSignName = MarketSignName | ResultSignName | "signals"
const SIGN_NAMES: readonly WatchSignName[] = [
  "gap",
  "fall",
  ...RESULT_SIGNS,
  "signals",
]

/** What the research tables say of one alarm. */
export interface MarketVerdict {
  sign: MarketSignName
  /** The sign's series: `GapSignPlan.dataset`. */
  dataset: string
  /** The UTC day on which it rang, in days since 1970. */
  place: number
  verdict: "false" | "right"
  /** What the tables showed. */
  why: string
  /** When it was written down. */
  ts: number
}

interface VerdictsRecord {
  verdicts: MarketVerdict[]
}

const isRecord = shape<VerdictsRecord>({
  verdicts: listOf(
    shape<MarketVerdict>({
      sign: oneOf<MarketSignName>({ gap: true, fall: true }),
      dataset: isId,
      place: isInteger,
      verdict: oneOf<MarketVerdict["verdict"]>({ false: true, right: true }),
      why: isText,
      ts: isMoment,
    })
  ),
})

/** "watch/verdicts.json" */
export const verdictsDocument: JsonDocument<VerdictsRecord> = jsonDocument(
  "watch/verdicts.json",
  (saved) => (isRecord(saved) ? saved : null)
)

/** When each sign failed, for those that have: `SignTest.failedTs`. */
export type FailedSigns = Partial<Record<WatchSignName, number>>
interface FailedSignsRecord {
  failed: FailedSigns
}
const isFailedRecord = shape<FailedSignsRecord>({
  failed: shape<FailedSigns>({
    gap: orMissing(isMoment),
    fall: orMissing(isMoment),
    results: orMissing(isMoment),
    odds: orMissing(isMoment),
    signals: orMissing(isMoment),
  }),
})

/** "watch/failed-signs.json": only added to. */
export const failedSignsDocument: JsonDocument<FailedSignsRecord> =
  jsonDocument("watch/failed-signs.json", (saved) =>
    isFailedRecord(saved) ? saved : null
  )

export const readVerdicts = async (
  store: DocumentStore
): Promise<MarketVerdict[]> =>
  (await verdictsDocument.load(store)).value?.verdicts ?? []

/** Every document of the watch that an alarm or its verdict is in. */
export interface WatchRecords {
  gaps: GapSignsRecord | null
  falls: FallSignsRecord | null
  streams: Readonly<ResultRecords>
  signals: SignalDaysRecord | null
  verdicts: readonly MarketVerdict[]
  failed: FailedSigns
}

export async function readWatchRecords(
  store: DocumentStore
): Promise<WatchRecords> {
  const [gaps, falls, streams, signals, verdicts, failed] = await Promise.all([
    readGapSigns(store),
    readFallSigns(store),
    readResultSigns(store),
    readSignalDays(store),
    readVerdicts(store),
    failedSignsDocument.load(store),
  ])
  return {
    ...{ gaps, falls, streams, signals, verdicts },
    failed: failed.value?.failed ?? {},
  }
}

function marketAlarms(
  name: MarketSignName,
  { gaps, falls, verdicts }: WatchRecords
): JudgedAlarm[] {
  const signs: Readonly<Record<string, { alarms: number[] }>> =
    (name === "gap" ? gaps : falls)?.signs ?? {}
  return Object.entries(signs).flatMap(([dataset, { alarms }]) =>
    alarms.map((place) => {
      const told = verdicts.find(
        (one) =>
          one.sign === name && one.dataset === dataset && one.place === place
      )
      return {
        about: dataset,
        ts: place * DAY,
        verdict: told?.verdict ?? "open",
        knownTs: told?.ts ?? 0,
      }
    })
  )
}

const streamAlarms = (
  name: ResultSignName,
  { streams }: WatchRecords,
  now: number
): JudgedAlarm[] =>
  Object.values(streams[name]?.streams ?? {}).flatMap(
    ({ series, rang, judged = [] }) =>
      rang.map((ts): JudgedAlarm => {
        const sums = judged.find((one) => one.ts === ts)
        // A round waits so long for its result before it is taken.
        const knownTs = ts + JUDGED_MS + ROUND_PATIENCE_MS
        return {
          about: series,
          ts,
          verdict: sums ? verdictOf(name, sums, now >= knownTs) : "open",
          knownTs,
        }
      })
  )

/** `signal-days.ts` judges these by itself, `JUDGED_DAYS` after each. */
const signalAlarms = ({ signals }: WatchRecords): JudgedAlarm[] =>
  Object.values(signals?.streams ?? {}).flatMap(({ series, alarms }) =>
    alarms.map(({ place, verdict }) => ({
      about: series,
      ts: place * DAY,
      verdict,
      knownTs: (place + 1 + JUDGED_DAYS) * DAY,
    }))
  )

export type SignTests = Readonly<Record<WatchSignName, SignTest>>

/** How the test of every sign stands at this moment. */
export function signTests(records: WatchRecords, now: number): SignTests {
  const ofStreams = (name: ResultSignName): SignTest =>
    // The bots see the same windows, so alarms on one series are near each other for one reason.
    signTestOf(streamAlarms(name, records, now), FIRST_ROUND_TS, JUDGED_MS)
  /** As it was written down when it failed, whatever became of its alarms since. */
  const held = (name: WatchSignName, test: SignTest): SignTest => {
    const failedTs = records.failed[name]
    return failedTs === undefined
      ? test
      : {
          ...test,
          falseAlarms: Math.max(test.falseAlarms, FALSE_ALARMS_FAIL),
          failedTs,
        }
  }
  return {
    gap: held("gap", signTestOf(marketAlarms("gap", records), FIRST_DAY, 0)),
    fall: held(
      "fall",
      signTestOf(marketAlarms("fall", records), FALL_FIRST_DAY, 0)
    ),
    results: held("results", ofStreams("results")),
    odds: held("odds", ofStreams("odds")),
    signals: held(
      "signals",
      signTestOf(signalAlarms(records), SIGNAL_DAYS_FROM, JUDGED_MS)
    ),
  }
}

/**
 * Writes down which signs have failed by now. Whoever takes an alarm or a verdict out of a
 * document calls it first. A damaged record stays as it is: written over, a failure whose
 * alarms are gone would be lost. `readWatchStanding` tells of it.
 *
 * @returns Every record of the watch, with what was found.
 */
export async function keepFailedSigns(
  store: DocumentStore,
  now: number
): Promise<WatchRecords> {
  const records = await readWatchRecords(store)
  const tests = signTests(records, now)
  const found: FailedSigns = {}
  for (const name of SIGN_NAMES) {
    const { failedTs } = tests[name]
    if (failedTs !== null && records.failed[name] === undefined)
      found[name] = failedTs
  }
  if (Object.keys(found).length === 0) return records
  await updateDocument(store, failedSignsDocument, (saved, isDamaged) =>
    isDamaged ? null : { failed: { ...found, ...saved?.failed } }
  )
  return { ...records, failed: { ...found, ...records.failed } }
}

/** Why a verdict cannot be written down now. Null when it can. */
export function verdictProblem(
  records: WatchRecords,
  { sign, dataset, place }: Pick<MarketVerdict, "sign" | "dataset" | "place">,
  now: number
): string | null {
  const alarms =
    (sign === "gap" ? records.gaps : records.falls)?.signs[dataset]?.alarms ??
    []
  if (!alarms.includes(place))
    return "This sign did not ring on that day. watch_read names the days in rangOn."
  if (now < (place + 1 + JUDGED_DAYS) * DAY)
    return `An alarm is judged by the ${JUDGED_DAYS} days after it, and those are not over yet.`
  return records.verdicts.some(
    (one) => one.sign === sign && one.dataset === dataset && one.place === place
  )
    ? "This alarm has its verdict. It is given once."
    : null
}

/** Writes a verdict down. Answers with why it did not, or null. */
export async function writeVerdict(
  store: DocumentStore,
  verdict: MarketVerdict
): Promise<string | null> {
  if (store.kind === "memory") return "Verdicts need file storage."
  const records = await readWatchRecords(store)
  let problem: string | null = null
  await updateDocument(store, verdictsDocument, (saved, isDamaged) => {
    const verdicts = saved?.verdicts ?? []
    problem = isDamaged
      ? "The stored verdicts cannot be read. Nothing is written down until they are put right."
      : verdictProblem({ ...records, verdicts }, verdict, verdict.ts)
    return problem === null ? { verdicts: [...verdicts, verdict] } : null
  })
  await keepFailedSigns(store, verdict.ts)
  return problem
}
