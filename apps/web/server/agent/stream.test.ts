import { readEvents } from "@ktrader/agent/sse"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import type { TurnSent } from "../../lib/agent/conversation"

import { STILL_HERE_MS, turnStream } from "./stream"

const END: TurnSent = {
  type: "end",
  ok: true,
  text: "Done.",
  costUsd: 0,
  models: [],
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

it("writes at once and then every 15 seconds while the agent says nothing", async () => {
  let finish = (): void => undefined
  const { stream, work } = turnStream(
    (send) =>
      new Promise((resolve) => {
        finish = () => {
          send(END)
          resolve()
        }
      })
  )
  const reader = stream.getReader()
  const next = async (): Promise<string> =>
    new TextDecoder().decode((await reader.read()).value)
  expect(await next()).toBe(":\n\n")
  // Longer than the 120 seconds of silence after which Vercel gives up.
  for (let beat = 0; beat < 10; beat++) {
    await vi.advanceTimersByTimeAsync(STILL_HERE_MS)
    expect(await next()).toBe(":\n\n")
  }
  finish()
  expect(await next()).toContain('"type":"end"')
  expect((await reader.read()).done).toBe(true)
  await work
  expect(vi.getTimerCount()).toBe(0)
})

it("is read by the page without the signs of life", async () => {
  const { stream } = turnStream((send) => {
    send(END)
    return Promise.resolve()
  })
  const events: unknown[] = []
  for await (const { data } of readEvents(stream)) events.push(JSON.parse(data))
  expect(events).toEqual([END])
})

it("ends with words when the work breaks", async () => {
  const { stream } = turnStream(() => Promise.reject(new Error("no storage")))
  const text = await new Response(stream).text()
  expect(text).toContain("The storage did not answer.")
})

it("tells the work that nobody reads any more, lets it end, and stops writing", async () => {
  let gone: AbortSignal | undefined
  let finish = (): void => undefined
  const { stream, work } = turnStream((send, signal) => {
    gone = signal
    return new Promise((resolve) => {
      finish = () => {
        send(END)
        resolve()
      }
    })
  })
  await stream.cancel()
  expect(gone?.aborted).toBe(true)
  await vi.advanceTimersByTimeAsync(STILL_HERE_MS * 2)
  finish()
  await expect(work).resolves.toBeUndefined()
  expect(vi.getTimerCount()).toBe(0)
})
