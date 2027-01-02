import { describe, expect, it } from "vitest"

import { FIRST_THREAD, isPaperThread } from "./crew"
import { yieldToReal } from "./thread-priority"

describe("who goes first when the processor is short", () => {
  it("lets the threads of paper bots wait, and never the first one or one with real money", () => {
    const asked: [number, number][] = []
    const ask = (thread: string): boolean =>
      yieldToReal(thread, (...one) => asked.push(one))
    expect(["real", "b0a9z1", FIRST_THREAD].map(ask)).toEqual([
      ...[false, false, false],
    ])
    expect(asked).toEqual([])
    expect(isPaperThread("paper-2")).toBe(true)
    if (process.platform !== "linux") return
    expect(ask("paper-2")).toBe(true)
    // 0 is the thread that asks, and no other.
    expect(asked).toEqual([[0, 5]])
  })

  it("goes on as before where that is not allowed", () => {
    expect(
      yieldToReal("paper-2", () => {
        throw new Error("EACCES")
      })
    ).toBe(false)
  })
})
