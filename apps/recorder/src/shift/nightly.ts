/**
 * The nightly check for hours that were packed from shifts. It is the
 * recorder's own check (`nightly.ts`), unchanged: it reads the manifests, asks
 * Kalshi again and writes one line for the owner. Only its surroundings differ.
 * There is no disk that lasts, so what it fetches goes through a folder that
 * may be thrown away and from there into the stores, and the line is kept in
 * the store as well, where the health answer finds it.
 */
import { mkdir, readFile, rm } from "node:fs/promises"
import { join } from "node:path"

import type { DocumentStore } from "@ktrader/db/blob"
import type { KalshiRest } from "@ktrader/kalshi/rest"

import type { FileEntry } from "../archive"
import {
  DAY,
  dayAt,
  dayStart,
  HOUR,
  hourOf,
  nightlyName,
  REPORT,
  ROOT,
  sealedUntilOf,
} from "../format"
import { reasonOf, sentence } from "../log"
import type { Log } from "../log"
import { runNightly } from "../nightly"
import { sendLine } from "../notify"
import { sha256 } from "../stores"
import { enterFile, FIRST_DAY, manifestOf } from "./packer"
import { SHIFTS } from "./parts"

/** The hour (UTC) from which the day before is checked. The pack job runs ten minutes past it. */
export const NIGHTLY_UTC_HOUR = 6

/** Where the newest nightly line is kept. It holds counts and hours, never a price or a market. */
export const NIGHTLY_STATUS = `${SHIFTS}/nightly.json`
export interface NightlyStatus {
  day: string
  line: string
  checkedTs: number
  complete: boolean
  /** True when the webhook took the line. Null when there is no webhook. */
  posted: boolean | null
}

export interface StoredNightlyOptions {
  primary: DocumentStore
  /** Null when no second store is set up. */
  second: DocumentStore | null
  families: readonly string[]
  extraFamilies?: readonly string[]
  /** The coins whose official index is recorded. */
  coins: readonly string[]
  /** "kraken:BTC" and so on. */
  spot: readonly string[]
  rest: Pick<KalshiRest, "list" | "candles" | "trades">
  /** A folder that may be thrown away. */
  tmpDir: string
  /** Hours that have parts and are not packed yet, as the packer reports them: "stream hour". */
  waiting: readonly string[]
  notify: {
    url: string | null
    topic: string | null
    /** Texts that must never be sent. */
    secrets: readonly string[]
    fetch: typeof globalThis.fetch
    sleep: (ms: number) => Promise<void>
  }
  /**
   * Asked once, when the check is about to read from Kalshi: the other jobs
   * that read in bulk share one allowance. Answers how to give the turn back,
   * or null when another job is reading now.
   */
  turn?: () => Promise<(() => Promise<void>) | null>
  now: () => number
  log: Log
  signal?: AbortSignal
}

export interface NightlyOutcome {
  /** The day that is due. */
  day: string
  /** True when the check ran in this call. */
  ran: boolean
  /** The line that was sent. Null when the check did not run. */
  line: string | null
  posted: boolean | null
  /** Why it did not run, in a sentence. Null when it did. */
  why: string | null
}

/** The day (UTC) whose check is due: the one before the last time the nightly hour struck. */
export function dueDay(now: number): string {
  const today = dayStart(dayAt(now))
  const struck = now >= today + NIGHTLY_UTC_HOUR * HOUR
  return dayAt((struck ? today : today - DAY) - DAY)
}

async function firstDay(store: DocumentStore): Promise<string | null> {
  const found = await store.read(FIRST_DAY)
  if (!found) return null
  const { day } = JSON.parse(new TextDecoder().decode(found.body)) as {
    day?: unknown
  }
  return typeof day === "string" && !Number.isNaN(dayStart(day)) ? day : null
}

/** The newest nightly line. Null when no check has run yet, or the note cannot be read. */
export async function readNightlyStatus(
  store: DocumentStore
): Promise<NightlyStatus | null> {
  try {
    const found = await store.read(NIGHTLY_STATUS)
    if (!found) return null
    return JSON.parse(new TextDecoder().decode(found.body)) as NightlyStatus
  } catch {
    return null
  }
}

/** Runs the check for the day that is due, unless it ran before or cannot run yet. */
export async function nightlyOnStores(
  options: StoredNightlyOptions
): Promise<NightlyOutcome> {
  const { primary, second, now, log } = options
  const day = dueDay(now())
  const skipped = (why: string): NightlyOutcome => ({
    day,
    ran: false,
    line: null,
    posted: null,
    why,
  })
  const report = nightlyName(day, REPORT)
  const manifest = await manifestOf(primary, day)
  if (manifest?.files.some(({ name }) => name === report))
    return skipped(`The check for ${day} ran before.`)
  const first = await firstDay(primary)
  if (first === null || first > day)
    return skipped(
      `Nothing was packed on ${day} or before it, so there is nothing to check.`
    )
  // The day's hours and the first hour after it, which holds what arrived just after midnight,
  // may still be on their way. Later hours are none of this check's business.
  const until = hourOf(dayStart(day) + DAY)
  const late = options.waiting.filter(
    (label) => (label.split(" ")[1] ?? "") <= until
  )
  if (late.length > 0)
    return skipped(
      `${late.length} hours up to ${until} are not packed yet. The check for ${day} waits for them.`
    )

  const giveBack = options.turn ? await options.turn() : undefined
  if (giveBack === null)
    return skipped(
      `Another job is reading from Kalshi in bulk right now. The check for ${day} runs with the next pack job.`
    )
  const dir = join(options.tmpDir, `nightly-${day}`)
  try {
    await mkdir(join(dir, ROOT), { recursive: true })
    /** A file the check wrote into the folder goes into every store, and into the manifests. */
    const save = async (name: string): Promise<void> => {
      const body = new Uint8Array(await readFile(join(dir, name)))
      const sum = sha256(body)
      const copies = { primary: false, second: false }
      const put = async (store: DocumentStore): Promise<boolean> => {
        await store.write(name, body)
        const stored = (await store.read(name))?.body
        return stored !== undefined && sha256(stored) === sum
      }
      copies.primary = await put(primary)
      if (second)
        try {
          copies.second = await put(second)
        } catch (error) {
          log(
            "warn",
            `A file of the nightly check could not be copied to the second store: ${sentence(reasonOf(error))}`
          )
        }
      const entry: FileEntry = {
        name,
        kind: "nightly",
        bytes: body.length,
        sha256: sum,
        sealedUntil: new Date(sealedUntilOf(name) ?? 0).toISOString(),
        copies,
      }
      if (second && copies.second) await enterFile(second, day, entry, now())
      await enterFile(primary, day, entry, now())
    }
    const found = await runNightly({
      day,
      families: options.families,
      extraFamilies: options.extraFamilies,
      coins: options.coins,
      spot: options.spot,
      rest: options.rest,
      manifest: (one) => manifestOf(primary, one),
      dir,
      save,
      hasSecondCopy: second !== null,
      now,
      log,
      signal: options.signal,
    })
    const sent = await sendLine(found.line, {
      statusDir: join(dir, "status"),
      ...options.notify,
      now,
      log,
    })
    const status: NightlyStatus = {
      day,
      line: sent.line,
      checkedTs: found.checkedTs,
      complete: found.complete,
      posted: sent.posted,
    }
    await primary.write(NIGHTLY_STATUS, JSON.stringify(status))
    log("info", sent.line)
    return { day, ran: true, line: sent.line, posted: sent.posted, why: null }
  } finally {
    await rm(dir, { recursive: true, force: true })
    await giveBack?.()
  }
}
