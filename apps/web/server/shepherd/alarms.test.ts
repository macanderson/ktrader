import { memoryStore } from "@ktrader/db"
import { gapSignsDocument } from "@ktrader/live/gap-signs"
import { planOf, signAfter, steady } from "@ktrader/live/testing/gap-days"
import { expect, it } from "vitest"

import { readAlarms } from "./alarms"
import { dueWake, NEVER_AWAKE } from "./wake"

const DAY = 86_400_000
/** 29 December 2026, in days since 1970. */
const PLACE = Date.UTC(2026, 11, 29) / DAY

const signWith = (dataset: string, alarms: number[]) => ({
  ...signAfter(planOf(dataset), steady(3)),
  alarms,
})

it("reads each alarm of the watch with the end of its day and the contracts it is about", async () => {
  const store = memoryStore()
  await gapSignsDocument.save(store, {
    signs: {
      "eth-15m": signWith("eth-15m", [PLACE - 40, PLACE]),
      "sol-15m": signWith("sol-15m", []),
    },
  })
  const alarms = await readAlarms(store)
  expect(alarms.map(({ id, ts }) => ({ id, ts }))).toEqual(
    [PLACE - 40, PLACE].map((place) => ({
      id: `faded-gap-eth-15m-${(place + 1) * DAY}`,
      ts: (place + 1) * DAY,
    }))
  )
  expect(alarms[1]?.text).toContain("(Ethereum's 15-minute windows)")
  // The shepherd acts on it, so it reads the same two limits as the owner.
  expect(alarms[1]?.text).toContain("does not say that the edge is gone")
  expect(alarms[1]?.text).toContain("can ring by chance more often than that")
  // The old one wakes nobody.
  const due = dueWake(NEVER_AWAKE, alarms, (PLACE + 1) * DAY + DAY / 2)
  expect(due?.why.alarms).toEqual([alarms[1]])
})

it("reads none while the watch has written nothing down", async () => {
  expect(await readAlarms(memoryStore())).toEqual([])
})
