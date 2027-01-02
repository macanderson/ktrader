/** What is being read ends with its signal, also when the connection itself does not hear it. */
import { expect, it } from "vitest"

import { askModel } from "./ask"
import { readEvents } from "./sse"
import { connectStella } from "./stella"
import { AT_OPENROUTER } from "./testing/provider"

/** As from a `fetch` of Node 22 that no longer hears its signal: it says this and then stays open. */
function deaf(said: object) {
  const seen = { isLeft: false }
  const body = new ReadableStream<Uint8Array>({
    start: (on) =>
      on.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(said)}\n\n`)),
    cancel: () => void (seen.isLeft = true),
  })
  return { body, seen, fetch: () => Promise.resolve(new Response(body)) }
}

it("stops reading, and gives the connection back", async () => {
  const { body, seen } = deaf({ seq: 1 })
  const stop = new AbortController()
  const events = readEvents(body, stop.signal)
  expect((await events.next()).value).toMatchObject({ data: '{"seq":1}' })
  const next = events.next()
  stop.abort()
  await expect(next).rejects.toBe(stop.signal.reason)
  expect(seen.isLeft).toBe(true)
})

it("does not begin to read what is over already", async () => {
  const { body, seen } = deaf({ seq: 1 })
  const reason = new Error("Over.")
  await expect(readEvents(body, AbortSignal.abort(reason)).next()).rejects.toBe(
    reason
  )
  expect(seen.isLeft).toBe(true)
})

it("ends a turn of Stella", async () => {
  const { seen, fetch } = deaf({ seq: 1, type: "event" })
  const stop = new AbortController()
  const frames = connectStella({
    url: "https://stella.test",
    token: "made-up",
    fetch,
  }).frames("turn", stop.signal)
  await frames.next()
  const next = frames.next()
  stop.abort()
  await expect(next).rejects.toBe(stop.signal.reason)
  expect(seen.isLeft).toBe(true)
})

const askDeaf = (silenceMs?: number) => {
  const { seen, fetch } = deaf({ choices: [{ delta: { content: "I" } }] })
  const stop = new AbortController()
  let begin = (): void => undefined
  const begun = new Promise<void>((resolve) => (begin = resolve))
  const answer = askModel({
    provider: AT_OPENROUTER,
    key: "made-up-key",
    fetch,
    ...(silenceMs !== undefined && { silenceMs }),
  })(
    { messages: [{ role: "user", content: "Is the bot on?" }] },
    { text: begin, signal: stop.signal }
  )
  return { seen, stop, begun, answer }
}

it("ends the answer of a model", async () => {
  const { seen, stop, begun, answer } = askDeaf()
  await begun
  stop.abort()
  await expect(answer).rejects.toBe(stop.signal.reason)
  expect(seen.isLeft).toBe(true)
})

it("gives up on a model that says nothing more", async () => {
  const { seen, answer } = askDeaf(20)
  await expect(answer).rejects.toThrow("took too long")
  expect(seen.isLeft).toBe(true)
})
