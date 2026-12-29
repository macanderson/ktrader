import type { ActivityLine } from "@ktrader/core"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { createFeed, FEED_EVERY_MS, linesFor } from "./activity-feed"
import type { BotActivity } from "./api"
import type { Reply } from "./store"

const line = (
  id: string,
  kind: ActivityLine["kind"],
  level: ActivityLine["level"] = "info"
): ActivityLine => ({ id, ts: 1, level, kind, ticker: null, text: id })

const answer = (...lines: ActivityLine[]): Reply<BotActivity> => ({
  ok: true,
  value: { now: 1, state: "ready", lines },
})

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

function bench() {
  const page = { isSeen: true, show: (): void => undefined }
  const ask = vi.fn<() => Promise<Reply<BotActivity>>>()
  ask.mockResolvedValue(answer(line("one", "bot")))
  const feed = createFeed({
    ask,
    isSeen: () => page.isSeen,
    onSeen(listener) {
      page.show = listener
      return () => {
        page.show = () => undefined
      }
    },
  })
  feed.subscribe(() => undefined)
  return { page, ask, feed }
}

describe("the feed of the live log", () => {
  it("asks at once and again every few seconds, until it is stopped", async () => {
    const { ask, feed } = bench()
    const stop = feed.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(feed.get().activity?.lines).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(2 * FEED_EVERY_MS)
    expect(ask).toHaveBeenCalledTimes(3)
    stop()
    await vi.advanceTimersByTimeAsync(5 * FEED_EVERY_MS)
    expect(ask).toHaveBeenCalledTimes(3)
  })

  it("does not ask while nobody looks, and asks at once when the page is shown", async () => {
    const { page, ask, feed } = bench()
    page.isSeen = false
    feed.start()
    await vi.advanceTimersByTimeAsync(3 * FEED_EVERY_MS)
    expect(ask).not.toHaveBeenCalled()
    page.isSeen = true
    page.show()
    await vi.advanceTimersByTimeAsync(0)
    expect(ask).toHaveBeenCalledTimes(1)
  })

  it("keeps the lines it has when the server does not answer, and says so", async () => {
    const { ask, feed } = bench()
    feed.start()
    await vi.advanceTimersByTimeAsync(0)
    ask.mockResolvedValueOnce({ ok: false, refusal: "offline" })
    await vi.advanceTimersByTimeAsync(FEED_EVERY_MS)
    expect(feed.get().activity?.lines).toHaveLength(1)
    expect(feed.get().problem).toContain("did not answer")
    await vi.advanceTimersByTimeAsync(FEED_EVERY_MS)
    expect(feed.get().problem).toBeNull()
  })
})

describe("the filter of the live log", () => {
  it("shows one kind of line, or everything that went wrong", () => {
    const lines = [
      line("decision", "minute"),
      line("sent", "order"),
      line("refused", "order", "warn"),
      line("failed", "bot", "error"),
    ]
    const ids = (shown: Parameters<typeof linesFor>[1]) =>
      linesFor(lines, shown).map(({ id }) => id)
    expect(ids("all")).toHaveLength(4)
    expect(ids("minute")).toEqual(["decision"])
    expect(ids("order")).toEqual(["sent", "refused"])
    expect(ids("trouble")).toEqual(["refused", "failed"])
  })
})
