/** `watch_judge` as an agent calls it: two false alarms, and the sign sends no more messages. */
import { gapSignsDocument, startSavedGapSign } from "@ktrader/live/gap-signs"
import type { WatchStanding } from "@ktrader/live/gap-sign-standing"
import { readWatchNews, saveWatchState } from "@ktrader/live/watch-state"
import { expect, it } from "vitest"

import { invokeWithWhy as invoke } from "../testing/invoke"
import { OWNER, testTools } from "../testing/tools"

import type { Asker } from "./invoke"

const DAY = 86_400_000
const DATES = ["2027-01-05", "2027-01-20"]

it("fails a sign with the second false alarm, for good", async () => {
  const tools = testTools()
  const asker: Asker = { viewer: OWNER, tools, via: "mcp", conversation: null }
  const places = DATES.map((date) => Date.parse(date) / DAY)
  const last = places[1] ?? 0
  tools.clock.now = (last + 57) * DAY
  // The newest alarm is of this week, so the owner hears of it.
  const signs = {
    "eth-15m": { ...startSavedGapSign(), alarms: [...places, last + 55] },
  }
  await gapSignsDocument.save(tools.store, { signs })
  const heard = async () => {
    await saveWatchState(tools.store, null, tools.clock.now)
    return (await readWatchNews(tools.store, tools.clock.now)).length
  }
  const judge = (day: string) =>
    invoke(
      "watch_judge",
      {
        ...{ sign: "gap", series: "eth-15m", day, verdict: "false" },
        why: "The trades a day went on as before.",
      },
      asker
    )
  const told = async () => {
    const answer = await invoke("watch_read", {}, asker)
    if (!answer.ok || answer.value.kind !== "done")
      throw new Error(JSON.stringify(answer))
    return (answer.value.value as WatchStanding).tests.gap
  }

  expect(await judge(DATES[0] ?? "")).toMatchObject({ ok: true })
  expect(await told()).toMatchObject({ falseAlarms: 1, failed: false })
  const before = await heard()
  expect(before).toBeGreaterThan(0)

  expect(await judge(DATES[0] ?? "")).toMatchObject({
    ...{ ok: false, status: 409 },
    refusal: { reason: "no_verdict" },
  })
  expect(await judge(DATES[1] ?? "")).toMatchObject({ ok: true })
  expect(await told()).toMatchObject({ falseAlarms: 2, failed: true })
  expect(await heard()).toBe(0)
})
