import { countOpened, emptyDay, type Gap } from "@ktrader/core/gap-scan/record"
import { expect, it } from "vitest"

import { memoryStore } from "./blob"
import {
  addScanLog,
  loadScanDay,
  loadScanDays,
  readScanLog,
  saveScanDay,
  scanSwitch,
} from "./gap-scan"

const gap: Gap = {
  ...{ id: "run/1", line: "sample", family: "sample", version: 1 },
  ...{ relation: "order", certainty: "sure", why: null, floor: 1, legs: [] },
  ...{ qty: 100, cost: 900_000, fees: 10_000, profit: 90_000 },
  ...{ bestProfit: 90_000, openedTs: 1, closedTs: 2, ending: null },
  ...{ payTs: 3, isConfirmed: null },
}

it("keeps a day as it was counted, and the days in their order", async () => {
  const store = memoryStore()
  const day = emptyDay("2027-01-04")
  countOpened(day, gap)
  await saveScanDay(store, day)
  await saveScanDay(store, emptyDay("2027-01-03"))
  expect(await loadScanDay(store, "2027-01-04")).toEqual(day)
  expect((await loadScanDays(store)).map(({ day }) => day)).toEqual([
    "2027-01-03",
    "2027-01-04",
  ])
  expect((await loadScanDays(store, 1)).map(({ day }) => day)).toEqual([
    "2027-01-04",
  ])
  await expect(loadScanDay(store, "../bot")).rejects.toThrow(/not a day/)
})

it("adds to the log and reads the newest part first", async () => {
  const store = memoryStore()
  const log = (id: string) => ({
    gaps: [{ ...gap, id }],
    ...{ tries: [], paid: [] },
  })
  await addScanLog(store, "2027-01-04", 900, log("old"))
  await addScanLog(store, "2027-01-04", 1_000, log("new"))
  const ids = async (parts: number) =>
    (await readScanLog(store, "2027-01-04", parts)).map(
      ({ gaps }) => gaps[0]?.id
    )
  expect(await ids(5)).toEqual(["new", "old"])
  expect(await ids(1)).toEqual(["new"])
  expect(await readScanLog(store, "2027-01-05", 5)).toEqual([])
})

it("is off until somebody switches it on", async () => {
  const store = memoryStore()
  expect((await scanSwitch.load(store)).value).toBeNull()
  const wanted = { isOn: true, changedTs: 5, changedBy: "a test" }
  await scanSwitch.save(store, wanted)
  expect((await scanSwitch.load(store)).value).toEqual(wanted)
})
