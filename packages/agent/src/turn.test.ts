import { afterEach, beforeEach, expect, it } from "vitest"

import type { Offer } from "./models"
import { openRouter } from "./openrouter"
import { connectStella } from "./stella"
import { type FakeEngine, fakeEngine } from "./testing/engine"
import { fakeOpenRouter, type FakeOpenRouter } from "./testing/openrouter"
import { runTurn, type TurnEvent, type TurnParts } from "./turn"

let engine: FakeEngine
beforeEach(async () => {
  engine = await fakeEngine()
})
afterEach(() => engine.close())

const offers: Offer[] = (
  [
    ["cheap/one", 1],
    ["better/two", 2],
    ["best/three", 3],
  ] as const
).map(([id, grade]) => ({
  id,
  grade,
  price: { input: grade * 1e-6, cached: grade * 1e-7, output: grade * 1e-6 },
  context: 200_000,
}))

const turn = (router: FakeOpenRouter, over: Partial<TurnParts> = {}) => {
  const events: TurnEvent[] = []
  const called: [string, unknown][] = []
  return {
    events,
    called,
    text: () =>
      events.reduce(
        (all, event) =>
          event.type === "answer"
            ? ""
            : event.type === "text"
              ? all + event.text
              : all,
        ""
      ),
    end: runTurn({
      stella: connectStella(engine),
      ask: openRouter({ key: "made-up", fetch: router.fetch }),
      offers,
      grade: 1,
      messages: [
        { role: "system", content: "Rules." },
        { role: "user", content: "Is the bot on?" },
      ],
      tools: [
        {
          name: "bot_status",
          description: "Reads the status.",
          input: { type: "object" },
          readOnly: true,
        },
      ],
      callTool: (name, input) => {
        called.push([name, input])
        return Promise.resolve({ ok: true, text: "It is on." })
      },
      emit: (event) => events.push(event),
      signal: new AbortController().signal,
      limitUsd: 0.5,
      ...over,
    }),
  }
}
const callsStatus = {
  calls: [{ name: "bot_status", input: { side: "paper" } }],
}

it("calls a tool, answers with what it said and adds up the cost", async () => {
  const router = fakeOpenRouter((_, count) =>
    count === 1 ? callsStatus : { text: "The bot is on." }
  )
  const run = turn(router)
  expect(await run.end).toEqual({
    ok: true,
    text: "The bot is on.",
    costUsd: 0.002,
    models: ["cheap/one"],
  })
  expect(run.called).toEqual([["bot_status", { side: "paper" }]])
  expect(run.text()).toBe("The bot is on.")
  expect(router.asked[1]?.messages.at(-1)).toEqual({
    role: "tool",
    tool_call_id: "call-1",
    content: "It is on.",
  })
  expect(engine.turns[0]?.budget).toEqual({
    mode: "enforced",
    turn_limit_usd: 0.5,
  })
})

it("goes on after the stream broke, without doing anything twice", async () => {
  engine.dropAfter = 2
  const run = turn(
    fakeOpenRouter((_, count) => (count === 1 ? callsStatus : { text: "On." }))
  )
  expect(await run.end).toMatchObject({ ok: true, text: "On." })
  expect(run.called).toHaveLength(1)
})

it("takes the next model when one is down", async () => {
  const router = fakeOpenRouter(({ model }) =>
    model === "cheap/one" ? { status: 503 } : { text: "Yes." }
  )
  expect(await turn(router).end).toMatchObject({
    ok: true,
    models: ["better/two"],
  })
})

it("takes a better model after broken calls or an empty answer", async () => {
  const router = fakeOpenRouter(({ model }) =>
    model === "cheap/one"
      ? { calls: [{ name: "bot_status", input: '{"side": ' }], cost: 0.01 }
      : model === "better/two"
        ? { text: "  " }
        : { text: "Yes." }
  )
  const run = turn(router)
  expect(await run.end).toMatchObject({ ok: true, models: ["best/three"] })
  expect((await run.end).costUsd).toBeCloseTo(0.012)
  expect(run.text()).toBe("Yes.")
})

it("takes a better model once two calls had a wrong input", async () => {
  const router = fakeOpenRouter((_, count) =>
    count <= 2 ? callsStatus : { text: "Yes." }
  )
  const run = turn(router, {
    callTool: () =>
      Promise.resolve({ ok: false, text: "side: wrong", misused: true }),
  })
  expect(await run.end).toMatchObject({ models: ["cheap/one", "better/two"] })
})

it("does not run a tool that is not there", async () => {
  const run = turn(
    fakeOpenRouter((_, count) =>
      count === 1
        ? { calls: [{ name: "approve", input: {} }] }
        : { text: "I cannot." }
    )
  )
  expect(await run.end).toMatchObject({ ok: true })
  expect(run.called).toEqual([])
})

it("stops at the limit and says so", async () => {
  const run = turn(
    fakeOpenRouter(() => ({ ...callsStatus, cost: 0.3 })),
    { limitUsd: 0.5 }
  )
  const end = await run.end
  expect(end).toMatchObject({ ok: false, costUsd: 0.6 })
  expect(end.text).toContain("more than one message may cost")
})

it("says when the key is refused, and tries no other model", async () => {
  const router = fakeOpenRouter(() => ({ status: 402 }))
  const end = await turn(router).end
  expect(end.text).toContain("OpenRouter refused the key")
  expect(router.asked).toHaveLength(1)
})

it("cancels at Stella when the owner stops it", async () => {
  const stop = new AbortController()
  const run = turn(
    fakeOpenRouter(() => callsStatus),
    {
      signal: stop.signal,
      callTool: () => {
        stop.abort()
        return Promise.resolve({ ok: true, text: "" })
      },
    }
  )
  await expect(run.end).rejects.toThrow()
  expect(engine.cancelled).toBe(1)
})

it("gives a model its own thoughts back, and no other model's", async () => {
  const thought = { index: 0, type: "reasoning.text" }
  const router = fakeOpenRouter(({ model }, count) =>
    count === 1
      ? {
          ...callsStatus,
          thoughts: [
            { ...thought, text: "Let me " },
            { ...thought, text: "look.", signature: "s" },
          ],
        }
      : count === 2
        ? callsStatus
        : count === 3 && model === "cheap/one"
          ? { status: 503 }
          : { text: "On." }
  )
  await turn(router).end
  const sent = (at: number) =>
    router.asked[at]?.messages.find(({ role }) => role === "assistant")
      ?.reasoning_details
  expect(sent(1)).toEqual([
    { ...thought, text: "Let me look.", signature: "s" },
  ])
  expect(router.asked[3]?.model).toBe("better/two")
  expect(sent(3)).toBeUndefined()
})

it("keeps the token out of an error", async () => {
  await expect(
    turn(
      fakeOpenRouter(() => ({ text: "x" })),
      {
        stella: connectStella({ url: engine.url, token: "wrong-secret" }),
      }
    ).end
  ).rejects.toThrow(/^Stella answered 401: (?!.*wrong-secret)/)
})
