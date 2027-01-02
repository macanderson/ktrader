/**
 * Where the gap scanner (`apps/gap-scan`) keeps what it found, and its switch. Everything under
 * `gap-scan/` is of paper and apart from every bot: no journal, no run and no balance has any of
 * it. One process writes, all but the switch, which a person or an agent sets.
 */
import type { PaperState } from "@ktrader/core/gap-scan/paper"
import type { Gap, ScanDay, Try } from "@ktrader/core/gap-scan/record"
import type { ScanStatus, ScanSwitch } from "@ktrader/core/gap-scan/report"

import type { DocumentStore } from "./blob"
import {
  type Check,
  isBoolean,
  isMoment,
  isNumber,
  isText,
  listOf,
  recordOf,
  shape,
} from "./check"
import { fromJson, type JsonDocument, jsonDocument } from "./documents"

const FOLDER = "gap-scan/"

const isRecord = recordOf((part): part is unknown => part !== undefined)

/** Its own process wrote the document, so the parts that are read are checked and no more. */
const withParts =
  <T extends object>(parts: { [K in keyof T]?: Check<T[K]> }) =>
  (saved: unknown): T | null => {
    if (!isRecord(saved)) return null
    const isWhole = Object.entries(parts).every(([key, check]) =>
      (check as Check<unknown>)((saved as Record<string, unknown>)[key])
    )
    return isWhole ? (saved as T) : null
  }

const isSwitch = shape<ScanSwitch>({
  isOn: isBoolean,
  changedTs: isMoment,
  changedBy: isText,
})

export const scanSwitch: JsonDocument<ScanSwitch> = jsonDocument(
  `${FOLDER}switch.json`,
  (saved) => (isSwitch(saved) ? saved : null)
)

const isAny: Check<never> = (part): part is never => part !== undefined

export const scanStatus: JsonDocument<ScanStatus> = jsonDocument(
  `${FOLDER}status.json`,
  withParts<ScanStatus>({
    run: isText,
    startedTs: isMoment,
    ts: isMoment,
    state: isAny,
    books: isAny,
    leftOut: isAny,
    lines: isAny,
    load: isAny,
    open: listOf(isAny),
  })
)

export const scanPaper: JsonDocument<PaperState> = jsonDocument(
  `${FOLDER}paper.json`,
  withParts<PaperState>({ purses: isAny, waiting: listOf(isAny) })
)

const isDay = /^\d{4}-\d{2}-\d{2}$/

const dayDocument = (day: string): JsonDocument<ScanDay> => {
  if (!isDay.test(day)) throw new Error(`not a day: ${day}`)
  return jsonDocument(
    `${FOLDER}days/${day}.json`,
    withParts<ScanDay>({
      day: isText,
      watchedMs: isNumber,
      gaps: isAny,
      tries: isAny,
      ignored: isAny,
    })
  )
}

export const loadScanDay = async (
  store: DocumentStore,
  day: string
): Promise<ScanDay | null> => (await dayDocument(day).load(store)).value

export const saveScanDay = (
  store: DocumentStore,
  day: ScanDay
): Promise<void> => dayDocument(day.day).save(store, day)

/** Every day that was counted, the oldest first. `most` keeps the newest of them. */
export async function loadScanDays(
  store: DocumentStore,
  most = 60
): Promise<ScanDay[]> {
  const names: string[] = []
  for (let next: string | null = null; ;) {
    const page = await store.list(`${FOLDER}days/`, next)
    names.push(...page.documents.map(({ name }) => name))
    next = page.next
    if (next === null) break
  }
  const days = await Promise.all(
    names
      .slice(-most)
      .map((name) => loadScanDay(store, name.slice(-15, -".json".length)))
  )
  return days.filter((day) => day !== null)
}

/** One part of the log: what ended since the part before. */
export interface ScanLog {
  /** The gaps that closed, whole. */
  gaps: Gap[]
  tries: Try[]
  /** Tries from before whose results became known. */
  paid: Try[]
}

const logFolder = (day: string): string => `${FOLDER}log/${day}/`

/** Adds a part. Nothing that was written down is ever changed. */
export async function addScanLog(
  store: DocumentStore,
  day: string,
  ts: number,
  log: ScanLog
): Promise<void> {
  const name = `${logFolder(day)}${String(ts).padStart(15, "0")}.json`
  await store.write(name, JSON.stringify(log))
}

/** The newest parts of a day's log, the newest first. Kept small: a day can hold thousands of gaps. */
export async function readScanLog(
  store: DocumentStore,
  day: string,
  parts: number
): Promise<ScanLog[]> {
  const names: string[] = []
  for (let next: string | null = null; ;) {
    const page = await store.list(logFolder(day), next)
    names.push(...page.documents.map(({ name }) => name))
    next = page.next
    if (next === null) break
  }
  const read = await Promise.all(
    names
      .slice(-parts)
      .reverse()
      .map((name) => store.read(name))
  )
  const isLog = withParts<ScanLog>({
    gaps: listOf(isAny),
    tries: listOf(isAny),
    paid: listOf(isAny),
  })
  return read
    .map((found) => found && isLog(fromJson(found.body)))
    .filter((log) => log !== null)
}
