/** `gap_scan_read` and `gap_scan_switch`, as an agent gets them. */
import {
  countClosed,
  countOpened,
  emptyDay,
} from "@ktrader/core/gap-scan/record"
import type { ScanStatus } from "@ktrader/core/gap-scan/report"
import {
  addScanLog,
  saveScanDay,
  scanStatus,
  scanSwitch,
} from "@ktrader/db/gap-scan"
import { beforeEach, expect, it } from "vitest"

import { practiceGaps } from "@/lib/lab/gaps/practice"

import { invokeWithWhy as invoke } from "../testing/invoke"
import { NOW, OWNER, type TestTools, testTools } from "../testing/tools"

import type { GapScanAnswer } from "./gap-scan"
import type { Asker } from "./invoke"

const DAY = 86_400_000
const dayOf = (ts: number): string => new Date(ts).toISOString().slice(0, 10)
const sample = practiceGaps()
const [gap] = sample.log.gaps
const status: ScanStatus | null = sample.status && {
  ...sample.status,
  ts: NOW - 10_000,
}

let tools: TestTools
let asker: Asker
beforeEach(() => {
  tools = testTools()
  asker = { viewer: OWNER, tools, via: "mcp", conversation: null }
})
const read = async (input: object = {}): Promise<GapScanAnswer> => {
  const answer = await invoke("gap_scan_read", input, asker)
  if (!answer.ok) throw new Error(answer.refusal.error)
  return answer.value.value as GapScanAnswer
}

it("is off and empty before it ever ran", async () => {
  expect(await read()).toMatchObject({
    wanted: null,
    health: { state: "off" },
    status: null,
    today: { days: 0, gaps: [], tries: [] },
    log: { gaps: [], tries: [] },
  })
})

it("switches, and says by whom and whether the scanner follows", async () => {
  const done = await invoke("gap_scan_switch", { isOn: true }, asker)
  expect(done.ok).toBe(true)
  expect((await scanSwitch.load(tools.store)).value).toEqual({
    isOn: true,
    changedTs: NOW,
    changedBy: "mcp",
  })
  expect((await read()).health.state).toBe("running")
  // Nothing was heard of it for too long.
  await scanSwitch.save(tools.store, {
    ...{ isOn: true, changedTs: NOW - DAY, changedBy: "mcp" },
  })
  expect((await read()).health.state).toBe("late")
  if (!status) throw new Error("no sample")
  await scanStatus.save(tools.store, status)
  expect((await read()).health.state).toBe("running")
  await invoke("gap_scan_switch", { isOn: false }, asker)
  expect((await read()).health.state).toBe("off")
})

it("keeps today apart from all days, and gives as many lines as asked", async () => {
  if (!gap) throw new Error("no sample")
  for (const ts of [NOW - DAY, NOW]) {
    const day = emptyDay(dayOf(ts))
    const one = { ...gap, openedTs: ts, closedTs: ts + 300 }
    countOpened(day, one)
    countClosed(day, one)
    await saveScanDay(tools.store, day)
    await addScanLog(tools.store, dayOf(ts), ts, {
      gaps: [{ ...one, id: dayOf(ts) }],
      ...{ tries: [], paid: [] },
    })
  }
  const { today, all, log } = await read()
  expect(today.gaps.map(({ gaps }) => gaps)).toEqual([1])
  expect(all.gaps.map(({ gaps }) => gaps)).toEqual([2])
  expect(log.gaps.map(({ id }) => id)).toEqual([dayOf(NOW), dayOf(NOW - DAY)])
  expect((await read({ most: 1 })).log.gaps).toHaveLength(1)
  expect((await read({ most: 0 })).log.gaps).toEqual([])
})
