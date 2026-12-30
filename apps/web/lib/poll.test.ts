import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { Reply } from "../app/bot/store"
import { createPoll } from "./poll"

const EVERY_MS = 10_000

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

function bench() {
  const page = { isSeen: true, show: (): void => undefined }
  const ask = vi.fn<() => Promise<Reply<string>>>()
  ask.mockResolvedValue({ ok: true, value: "one" })
  const poll = createPoll({
    ask,
    everyMs: EVERY_MS,
    isSeen: () => page.isSeen,
    onSeen(listener) {
      page.show = listener
      return () => {
        page.show = () => undefined
      }
    },
  })
  poll.subscribe(() => undefined)
  return { page, ask, poll }
}

describe("asking again and again", () => {
  it("asks at once and again every few seconds, until it is stopped", async () => {
    const { ask, poll } = bench()
    const stop = poll.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(poll.get().value).toBe("one")
    await vi.advanceTimersByTimeAsync(2 * EVERY_MS)
    expect(ask).toHaveBeenCalledTimes(3)
    stop()
    await vi.advanceTimersByTimeAsync(5 * EVERY_MS)
    expect(ask).toHaveBeenCalledTimes(3)
  })

  it("does not ask while nobody looks, and asks at once when the page is shown", async () => {
    const { page, ask, poll } = bench()
    page.isSeen = false
    poll.start()
    await vi.advanceTimersByTimeAsync(3 * EVERY_MS)
    expect(ask).not.toHaveBeenCalled()
    page.isSeen = true
    page.show()
    await vi.advanceTimersByTimeAsync(0)
    expect(ask).toHaveBeenCalledTimes(1)
  })

  it("keeps what it has when the server does not answer, and says so", async () => {
    const { ask, poll } = bench()
    poll.start()
    await vi.advanceTimersByTimeAsync(0)
    ask.mockResolvedValueOnce({ ok: false, refusal: "offline" })
    await vi.advanceTimersByTimeAsync(EVERY_MS)
    expect(poll.get().value).toBe("one")
    expect(poll.get().problem).toContain("did not answer")
    await vi.advanceTimersByTimeAsync(EVERY_MS)
    expect(poll.get().problem).toBeNull()
  })

  it("waits its turn when the page came with an answer, and asks at once when it is started again", async () => {
    const ask = vi.fn<() => Promise<Reply<string>>>()
    ask.mockResolvedValue({ ok: true, value: "newer" })
    const poll = createPoll({
      first: "from the page",
      ask,
      everyMs: EVERY_MS,
      isSeen: () => true,
      onSeen: () => () => undefined,
    })
    poll.subscribe(() => undefined)
    const stop = poll.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(poll.get().value).toBe("from the page")
    expect(ask).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(EVERY_MS)
    expect(poll.get().value).toBe("newer")
    stop()
    poll.start()
    expect(ask).toHaveBeenCalledTimes(2)
  })
})
