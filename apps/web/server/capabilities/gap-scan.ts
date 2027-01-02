/**
 * The gap scanner (`apps/gap-scan`, docs/gap-scan.md) for the Lab and for agents: what it found
 * and its switch. The process reads the switch twice a minute, so nothing here starts or stops a
 * program. It knows no order and no bot.
 */
import type { Gap, Try } from "@ktrader/core/gap-scan/record"
import {
  gapScanReport,
  type ScanHealth,
  scanHealth,
  type ScanReport,
  type ScanStatus,
  type ScanSwitch,
} from "@ktrader/core/gap-scan/report"
import type { DocumentStore } from "@ktrader/db"
import {
  loadScanDays,
  readScanLog,
  scanStatus,
  scanSwitch,
} from "@ktrader/db/gap-scan"

import type { Answer } from "../http"
import { agentOf, type Change, type Reader, yes } from "./handler"
import type { Tools } from "./tools"

/** Parts of the log that are looked through for the newest lines. Most parts hold several. */
const PARTS = 20
const DAY = 86_400_000
const dayOf = (ts: number): string => new Date(ts).toISOString().slice(0, 10)

export interface GapScanAnswer {
  /** Null until somebody has switched it. It is off then. */
  wanted: ScanSwitch | null
  health: ScanHealth
  /** Null when the scanner never ran. */
  status: ScanStatus | null
  today: ScanReport
  all: ScanReport
  log: { gaps: Gap[]; tries: Try[] }
}

export async function gapScanOf(
  { store, now }: { store: DocumentStore; now: number },
  most: number
): Promise<GapScanAnswer> {
  const today = dayOf(now)
  const [wanted, status, days, log] = await Promise.all([
    scanSwitch.load(store),
    scanStatus.load(store),
    loadScanDays(store),
    newestLog(store, [today, dayOf(now - DAY)], most),
  ])
  return {
    wanted: wanted.value,
    health: scanHealth(wanted.value, status.value, now),
    status: status.value,
    today: gapScanReport(days.filter(({ day }) => day === today)),
    all: gapScanReport(days),
    log,
  }
}

async function newestLog(
  store: DocumentStore,
  days: readonly string[],
  most: number
): Promise<GapScanAnswer["log"]> {
  const gaps: Gap[] = []
  const tries: Try[] = []
  if (most === 0) return { gaps, tries }
  for (const day of days) {
    if (gaps.length >= most && tries.length >= most) break
    for (const part of await readScanLog(store, day, PARTS)) {
      gaps.push(...part.gaps.toReversed())
      tries.push(...part.tries.toReversed())
    }
  }
  return { gaps: gaps.slice(0, most), tries: tries.slice(0, most) }
}

/** Says what the scanner should do. Its process follows within half a minute. */
export async function switchGapScan(
  { store, now }: Pick<Tools, "store" | "now">,
  isOn: boolean,
  changedBy: string
): Promise<Answer<ScanSwitch>> {
  const wanted: ScanSwitch = { isOn, changedTs: now(), changedBy }
  await scanSwitch.save(store, wanted)
  return yes(wanted)
}

export const readGapScan: Reader<"gap_scan_read"> = async (
  { most },
  { tools }
) => yes(await gapScanOf({ store: tools.store, now: tools.now() }, most))

const gapScanSwitch: Change<"gap_scan_switch"> = {
  prepare: ({ isOn, reason }) =>
    Promise.resolve(
      yes({
        summary: isOn
          ? "Switch the gap scanner on. It watches and writes down, and never places an order."
          : "Switch the gap scanner off. What it found stays.",
        details: [{ label: "Why", value: reason }],
      })
    ),
  async run({ isOn }, context) {
    const done = await switchGapScan(
      context.tools,
      isOn,
      agentOf(context).agentId
    )
    return done.ok
      ? yes(
          `The gap scanner is switched ${isOn ? "on" : "off"}. It follows within half a minute.`
        )
      : done
  },
  next: ({ isOn }) =>
    isOn
      ? "gap_scan_read in two minutes: health.state has to be running and status.state watching."
      : "gap_scan_read: status.state has to be off within a minute.",
}

export const gapScanChanges = { gap_scan_switch: gapScanSwitch }
