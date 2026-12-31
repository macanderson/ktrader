import { learnedWith } from "@ktrader/core/learning/testing"
import type { EngineInputs } from "@ktrader/core/live/engine"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { StartData } from "../lib/live/start"
import { createStartLoader } from "./start-data"

const MINUTE = 60_000
const closes = [{ ts: 1, close: 50_000 }]

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

const nightly = { nights: {}, learned: {} }
const all: StartData = { closes, events: [], nightly, learned: {} }

/** A server that gives these answers in turn, and the last one for ever. An error stands for a broken connection. */
function server(...answers: (Partial<StartData> | number | Error)[]) {
  const received: Partial<EngineInputs>[] = []
  const asked: number[] = []
  const loader = createStartLoader({
    url: "https://ktrader.test/api/start",
    onData: (inputs) => received.push(inputs),
    fetch: (url) => {
      expect(url).toBe("https://ktrader.test/api/start")
      asked.push(Date.now())
      const answer = answers.length > 1 ? answers.shift() : answers[0]
      if (answer instanceof Error) return Promise.reject(answer)
      const ok = typeof answer !== "number"
      return Promise.resolve({ ok, json: () => Promise.resolve(answer) })
    },
  })
  /** Checks four times a second, as the session does. Returns how often the server was asked. */
  async function run(ms: number, lacksHistory = false): Promise<number> {
    const before = asked.length
    for (let passed = 0; passed < ms; passed += 250) {
      loader.check(lacksHistory)
      await vi.advanceTimersByTimeAsync(250)
    }
    return asked.length - before
  }
  const missing = () => loader.trouble().map(({ id }) => id)
  return { received, run, missing, loader }
}

it("loads once, and again when it has grown old", async () => {
  const { received, run, missing } = server(all)
  expect(await run(14 * MINUTE)).toBe(1)
  expect(received).toEqual([all])
  expect(missing()).toEqual([])
  expect(await run(2 * MINUTE)).toBe(1)
})

it("asks every minute while the prices are too few for odds, and says so", async () => {
  const { run, missing } = server(all)
  // The odds need a moment after the answer. Nothing is wrong yet.
  await run(1_500, true)
  expect(missing()).toEqual([])
  expect(await run(3 * MINUTE, true)).toBe(3)
  expect(missing()).toEqual(["history"])
  await run(1_000)
  expect(missing()).toEqual([])
})

it("tries again after a failure, with longer and longer pauses", async () => {
  const { received, run, missing } = server(500, new Error("offline"), all)
  expect(missing()).toEqual([])
  expect(await run(1_000)).toBe(1)
  expect(missing()).toEqual(["history", "calendar", "learned", "nightly"])
  expect(await run(1_500)).toBe(1)
  expect(await run(4_000)).toBe(0)
  expect(received).toEqual([])
  expect(await run(1_500)).toBe(1)
  expect(received).toEqual([all])
  expect(missing()).toEqual([])
})

it("uses the parts that arrived and asks again for the others", async () => {
  const learned = { KXBTC15M: learnedWith(0.2, 0.1, Date.now()) }
  const { received, run, missing, loader } = server(
    { learned, nightly, closes: [] },
    { events: [] },
    { closes }
  )
  await run(1_000)
  expect(received).toEqual([{ learned, nightly }])
  expect(missing()).toEqual(["history", "calendar"])
  expect(loader.trouble()[0]?.note).toContain("no odds")
  await run(2_000)
  expect(missing()).toEqual(["history"])
  await run(5_000)
  expect(missing()).toEqual([])
  expect(await run(10 * MINUTE)).toBe(0)
})

it("does not complain when only a refresh fails", async () => {
  const { run, missing } = server(all, 500)
  await run(16 * MINUTE)
  expect(missing()).toEqual([])
  // One minute between tries is as long as it gets.
  expect(await run(3 * MINUTE)).toBeGreaterThanOrEqual(3)
})

it("survives an answer that is not what it should be", async () => {
  for (const answer of ["gone", null, []]) {
    const { received, run, missing } = server(answer as StartData)
    await run(1_000)
    expect(received).toEqual([{}])
    expect(missing()).toHaveLength(4)
  }
})

it("says so when the server answers that the owner's session has ended", async () => {
  const onSignedOut = vi.fn<() => void>()
  const statuses = [500, 403, 401]
  const loader = createStartLoader({
    url: "https://ktrader.test/api/start",
    onData: () => undefined,
    onSignedOut,
    fetch: () =>
      Promise.resolve({
        ok: false,
        status: statuses.shift() ?? 401,
        json: () => Promise.resolve({ reason: "signed_out" }),
      }),
  })
  // A server in trouble and a refusal for another reason are not an ended session.
  loader.check(false)
  await vi.advanceTimersByTimeAsync(250)
  expect(onSignedOut).not.toHaveBeenCalled()
  for (let passed = 0; passed < 2_500; passed += 250) {
    loader.check(false)
    await vi.advanceTimersByTimeAsync(250)
  }
  expect(onSignedOut).not.toHaveBeenCalled()
  for (let passed = 0; passed < 5 * MINUTE; passed += 250) {
    loader.check(false)
    await vi.advanceTimersByTimeAsync(250)
  }
  expect(onSignedOut).toHaveBeenCalled()
})
