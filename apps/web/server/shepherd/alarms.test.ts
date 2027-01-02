import {
  RESULT_SIGN_SAYS,
  startResultSign,
} from "@ktrader/core/watch/result-sign"
import { memoryStore } from "@ktrader/db"
import { gapSignsDocument } from "@ktrader/live/gap-signs"
import {
  NO_RESULT_SIGNS,
  resultSignDocuments,
  streamKey,
} from "@ktrader/live/result-signs"
import type { SavedResultStream } from "@ktrader/live/result-signs"
import { verdictsDocument } from "@ktrader/live/sign-tests"
import { planOf, signAfter, steady } from "@ktrader/live/testing/gap-days"
import { saveWatchChoice } from "@ktrader/live/watch-state"
import { expect, it } from "vitest"

import { readAlarms } from "./alarms"
import { dueWake, NEVER_AWAKE } from "./wake"

const DAY = 86_400_000
/** 29 December 2026, in days since 1970. */
const PLACE = Date.UTC(2026, 11, 29) / DAY
const NOW = (PLACE + 2) * DAY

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
  const alarms = await readAlarms(store, NOW)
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

it("wakes it for an alarm of a sign that reads a bot, and for no doubt", async () => {
  const store = memoryStore()
  const ts = PLACE * DAY
  const stream: SavedResultStream = {
    side: "real",
    series: "KXETH15M",
    hash: "a".repeat(64),
    version: null,
    has: true,
    seenTs: ts,
    state: { ...startResultSign(), lastTs: ts, counted: 4, alarms: 1 },
    rounds: [],
    rang: [ts],
    doubted: [ts - DAY],
    runs: ["one"],
  }
  await resultSignDocuments.results.save(store, {
    ...NO_RESULT_SIGNS,
    streams: { [streamKey(stream)]: stream },
  })
  // The owner wants to hear of doubts. That is about messages to the owner.
  await saveWatchChoice(store, { falseAlarmsAYear: 1, tellsDoubt: true }, NOW)
  const alarms = await readAlarms(store, NOW)
  expect(alarms.map((one) => one.ts)).toEqual([ts])
  expect(alarms[0]?.text).toContain(RESULT_SIGN_SAYS.results)
  expect(alarms[0]?.text).toContain("the bot with real money")
  expect(dueWake(NEVER_AWAKE, alarms, ts + DAY / 2)?.why.alarms).toEqual(alarms)
})

it("reads none while the watch has written nothing down", async () => {
  expect(await readAlarms(memoryStore(), NOW)).toEqual([])
})

it("is not woken by a sign that two false alarms have failed", async () => {
  const store = memoryStore()
  const first = PLACE + 10
  await gapSignsDocument.save(store, {
    signs: {
      "eth-15m": signWith("eth-15m", [first, first + 80]),
      "sol-15m": signWith("sol-15m", [first + 70]),
    },
  })
  const verdict = (dataset: string, place: number) => ({
    ...{ sign: "gap" as const, dataset, place, verdict: "false" as const },
    ...{ why: "The trades went on.", ts: (place + 60) * DAY },
  })
  const now = (first + 140) * DAY
  await verdictsDocument.save(store, { verdicts: [verdict("eth-15m", first)] })
  expect(await readAlarms(store, now)).toHaveLength(3)
  await verdictsDocument.save(store, {
    verdicts: [verdict("eth-15m", first), verdict("sol-15m", first + 70)],
  })
  expect(await readAlarms(store, now)).toEqual([])
})
