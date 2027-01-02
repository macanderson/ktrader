/**
 * How the lake is (every recorded row as Parquet in S3, asked with ClickHouse: `apps/lake`), for `system_health`. Its server
 * writes `lake/health.json` every ten minutes: `terraform/live/lake/server/state.sh`. Nothing else of the lake
 * reaches the app.
 */
import { type DocumentStore, jsonDocument } from "@ktrader/db"

const MINUTE = 60_000
const DAY = 86_400_000
/** Three reports that did not come. */
const SILENT_MS = 35 * MINUTE
/** The loader works in rounds of some minutes. The owner's alarm by mail rings at 30: `terraform/live/lake/server.tf`. */
const BEHIND_MINUTES = 30
/** A day is counted some hours after its end, one an hour. */
const COUNTED_WITHIN_MS = 2 * DAY

interface LakeState {
  version: 1
  at: string
  /** The first UTC day of the recorders. */
  first: string
  health: { ok: boolean; problems: string[]; behindMinutes: number }
  /** The days with files of the tape in the lake. */
  loaded: { day: string; files: number; rows: number }[]
  /** The days that were counted against their raw files. */
  counted: { day: string; at: string; state: "verified" | "differs" }[]
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null

const document = jsonDocument<LakeState>("lake/health.json", (saved) =>
  isRecord(saved) &&
  saved.version === 1 &&
  typeof saved.at === "string" &&
  typeof saved.first === "string" &&
  isRecord(saved.health) &&
  Array.isArray(saved.health.problems) &&
  Array.isArray(saved.loaded) &&
  Array.isArray(saved.counted)
    ? (saved as unknown as LakeState)
    : null
)

export interface LakeHealth {
  ok: boolean
  /** What is wrong, in words. Empty when all is well. */
  problems: string[]
  /** When the lake's server last said how it is. */
  saidAt: string | null
  firstDay: string | null
  newestDay: string | null
  /** How far the newest loaded file is behind what the recorders wrote. */
  behindMinutes: number | null
  /** Finished days whose every line was counted in the raw files and in the lake, with the same result. */
  verifiedDays: number
  lastVerifiedDay: string | null
  /** Finished days that were not counted yet. */
  unverified: string[]
  /** Finished days whose count did not agree. */
  differing: string[]
  /** Days without any file of the tape in the lake. */
  missing: string[]
}

const dayOf = (ts: number): string => new Date(ts).toISOString().slice(0, 10)

export async function readLakeHealth(
  store: DocumentStore,
  now: number
): Promise<LakeHealth> {
  const { value: state } = await document.load(store)
  if (!state)
    return {
      ok: false,
      problems: [
        "The lake's server has not written down how it is. Update it: terraform/live/lake/README.md.",
      ],
      ...{ saidAt: null, firstDay: null, newestDay: null, behindMinutes: null },
      ...{ verifiedDays: 0, lastVerifiedDay: null },
      ...{ unverified: [], differing: [], missing: [] },
    }
  const { first, health, loaded, counted } = state
  const has = new Set(loaded.map(({ day }) => day))
  const results = new Map(counted.map(({ day, state }) => [day, state]))
  const finished: string[] = []
  for (let ts = Date.parse(first); ts + DAY <= now; ts += DAY)
    finished.push(dayOf(ts))
  const verified = finished.filter((day) => results.get(day) === "verified")
  const unverified = finished.filter((day) => !results.has(day))
  const differing = finished.filter((day) => results.get(day) === "differs")
  // None at all: the tables are being made anew from the bucket, and nobody can tell.
  const missing = has.size === 0 ? [] : finished.filter((day) => !has.has(day))
  const waiting = unverified.filter(
    (day) => Date.parse(day) + DAY + COUNTED_WITHIN_MS < now
  )
  const list = (days: string[]): string => days.slice(0, 10).join(", ")
  const problems = [
    ...(now - Date.parse(state.at) <= SILENT_MS
      ? []
      : [`The lake's server has said nothing since ${state.at}.`]),
    ...health.problems,
    ...(health.behindMinutes <= BEHIND_MINUTES
      ? []
      : [`The lake is ${health.behindMinutes} minutes behind the recorders.`]),
    ...(has.size > 0
      ? []
      : ["The lake's tables name no day. They are made anew, or it is empty."]),
    ...(missing.length === 0
      ? []
      : [`The lake has nothing of these days: ${list(missing)}.`]),
    ...(differing.length === 0
      ? []
      : [
          `The lake does not agree with the raw files of these days: ${list(differing)}. \`sudo lake check <day>\` on its server says where.`,
        ]),
    ...(waiting.length === 0
      ? []
      : [
          `Nobody has counted these days against their raw files: ${list(waiting)}.`,
        ]),
  ]
  return {
    ok: problems.length === 0,
    problems,
    saidAt: state.at,
    firstDay: loaded[0]?.day ?? null,
    newestDay: loaded.at(-1)?.day ?? null,
    behindMinutes: health.behindMinutes,
    verifiedDays: verified.length,
    lastVerifiedDay: verified.at(-1) ?? null,
    ...{ unverified, differing, missing },
  }
}
