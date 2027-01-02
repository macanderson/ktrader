import { expect, it } from "vitest"

import { askModel } from "./ask"
import { saidWithout } from "./refusal"
import { connectStella } from "./stella"
import { AT_OPENROUTER } from "./testing/provider"

// Made up for these tests. They open nothing.
const KEY = "sk-made-up-key-0123456789"
const answers =
  (answer: () => Response): typeof fetch =>
  () =>
    Promise.resolve(answer())

const ask = (answer: () => Response): Promise<unknown> =>
  askModel({ provider: AT_OPENROUTER, key: KEY, fetch: answers(answer) })(
    { messages: [] },
    { text: () => undefined, signal: new AbortController().signal }
  )

it("leaves no part of the key where a long refusal is cut", () => {
  // The cut at 300 letters falls into the middle of the key.
  const said = saidWithout(KEY, "x".repeat(290) + KEY)
  expect(said).toBe("x".repeat(290) + "[hidden]")
  expect(saidWithout(KEY, KEY + "y".repeat(400))).toHaveLength(300)
})

it("keeps what was said when there is no key", () => {
  expect(saidWithout("", "Who are you?")).toBe("Who are you?")
})

it("does not repeat the key that a provider refused, before the stream or in it", async () => {
  await expect(
    ask(() => new Response(`No such key: ${KEY}`, { status: 401 }))
  ).rejects.toThrow(/^maker\/model answered 401: No such key: \[hidden\]$/)
  const broken = JSON.stringify({ error: { message: `Lost ${KEY}` } })
  await expect(ask(() => new Response(`data: ${broken}\n\n`))).rejects.toThrow(
    /^maker\/model: Lost \[hidden\]$/
  )
})

it("does not repeat the token that Stella refused", async () => {
  const stella = connectStella({
    url: "https://stella.test",
    token: KEY,
    fetch: answers(
      () => new Response(`Bearer ${KEY} is unknown`, { status: 401 })
    ),
  })
  await expect(
    stella.start({} as never, new AbortController().signal)
  ).rejects.toThrow(/^K Agent answered 401: Bearer \[hidden\] is unknown$/)
})
