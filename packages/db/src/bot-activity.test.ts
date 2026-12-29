import type { ActivityLine } from "@ktrader/core"
import { describe, expect, it } from "vitest"

import { memoryStore } from "./blob"
import {
  activityOf,
  mergeActivity,
  MOST_ACTIVITY,
  readBotActivity,
} from "./bot-activity"
import type { Viewer } from "./viewer"

const owner: Viewer = { userId: "owner", role: "owner" }
const other: Viewer = { userId: "other", role: "owner" }

const line = (n: number, ts = n): ActivityLine => ({
  id: `a-${n}`,
  ts,
  level: "info",
  kind: "minute",
  ticker: "TEST-1",
  text: `Line ${n}`,
})

describe("the bot's live log", () => {
  it("comes back as it was saved, for its owner only", async () => {
    const store = memoryStore()
    expect(await readBotActivity(store, owner)).toEqual({ state: "missing" })
    await activityOf(owner).save(store, { lines: [line(1), line(2)] })
    expect(await readBotActivity(store, owner)).toEqual({
      state: "ready",
      lines: [line(1), line(2)],
    })
    expect(await readBotActivity(store, other)).toEqual({ state: "missing" })
  })

  it("says that it is damaged and never passes on half of it", async () => {
    const store = memoryStore()
    for (const body of ["{", '{"lines":[{"id":"a"}]}', "[]"]) {
      await store.write("bot/owner/activity.json", body)
      expect(await readBotActivity(store, owner)).toEqual({ state: "damaged" })
    }
  })

  it("merges by time, lists no line twice and forgets the oldest", () => {
    expect(
      mergeActivity([line(1), line(3)], [line(3), line(2)]).map(({ id }) => id)
    ).toEqual(["a-1", "a-2", "a-3"])
    const many = Array.from({ length: MOST_ACTIVITY }, (_, n) => line(n))
    const merged = mergeActivity(many, [line(MOST_ACTIVITY)])
    expect(merged).toHaveLength(MOST_ACTIVITY)
    expect(merged[0]?.id).toBe("a-1")
    expect(merged.at(-1)?.id).toBe(`a-${MOST_ACTIVITY}`)
  })
})
