import { afterEach, beforeEach, expect, it } from "vitest"

import { askModel } from "./ask"
import type { Provider } from "./provider"
import { openPurse } from "./purse"
import { connectStella } from "./stella"
import { type ClaudeSaid, fakeAnthropic } from "./testing/anthropic"
import { type FakeEngine, fakeEngine } from "./testing/engine"
import { fakeOpenAi, type FakeOpenAi } from "./testing/openai"
import { AT_ANTHROPIC, AT_OPENROUTER } from "./testing/provider"
import {
  type ModelAsker,
  runTurn,
  type TurnEvent,
  type TurnParts,
} from "./turn"

let engine: FakeEngine
beforeEach(async () => {
  engine = await fakeEngine()
})
afterEach(() => engine.close())

const askerAt = (
  provider: Provider,
  fetch: FakeOpenAi["fetch"]
): ModelAsker => ({
  provider,
  ask: askModel({ provider, key: "made-up", fetch }),
})

const turn = (
  { fetch }: Pick<FakeOpenAi, "fetch">,
  over: Partial<TurnParts> = {},
  provider: Provider = AT_OPENROUTER
) => {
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
      askers: [askerAt(provider, fetch)],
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
      purse: openPurse(0.5),
      ...over,
    }),
  }
}
const callsStatus = {
  calls: [{ name: "bot_status", input: { bot: "paper" } }],
}

it("calls a tool, answers with what it said and adds up the cost", async () => {
  const router = fakeOpenAi((_, count) =>
    count === 1 ? callsStatus : { text: "The bot is on." }
  )
  const run = turn(router)
  expect(await run.end).toEqual({
    ok: true,
    text: "The bot is on.",
    costUsd: 0.002,
    models: ["maker/model"],
  })
  expect(run.called).toEqual([["bot_status", { bot: "paper" }]])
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
    fakeOpenAi((_, count) => (count === 1 ? callsStatus : { text: "On." }))
  )
  expect(await run.end).toMatchObject({ ok: true, text: "On." })
  expect(run.called).toHaveLength(1)
})

it("asks the same model again when it is down, broke off or said nothing", async () => {
  const router = fakeOpenAi((_, count) =>
    count === 1
      ? { status: 503 }
      : count === 2
        ? { text: "  ", cost: 0.01 }
        : { text: "Yes." }
  )
  const run = turn(router)
  expect(await run.end).toMatchObject({ ok: true, models: ["maker/model"] })
  expect((await run.end).costUsd).toBeCloseTo(0.011)
  expect(run.text()).toBe("Yes.")
  expect(new Set(router.asked.map(({ model }) => model))).toEqual(
    new Set(["maker/model"])
  )
})

it("does not run a call that broke, and gives up after three tries", async () => {
  const router = fakeOpenAi(() => ({
    calls: [{ name: "bot_status", input: '{"side": ' }],
  }))
  const run = turn(router)
  const end = await run.end
  expect(end).toMatchObject({ ok: false, models: [] })
  expect(end.text).toContain("could not be used")
  expect(run.called).toEqual([])
  expect(router.asked).toHaveLength(3)
})

it("does not run a tool that is not there", async () => {
  const run = turn(
    fakeOpenAi((_, count) =>
      count === 1
        ? { calls: [{ name: "approve", input: {} }] }
        : { text: "I cannot." }
    )
  )
  expect(await run.end).toMatchObject({ ok: true })
  expect(run.called).toEqual([])
})

it("stops at the limit and says so", async () => {
  const run = turn(fakeOpenAi(() => ({ ...callsStatus, cost: 0.3 })))
  const end = await run.end
  expect(end).toMatchObject({ ok: false, costUsd: 0.6 })
  expect(end.text).toContain("more than one message may cost")
})

it("says when the key is refused, and does not try again", async () => {
  const router = fakeOpenAi(() => ({ status: 402 }))
  const end = await turn(router).end
  expect(end.text).toContain("OpenRouter refused the key")
  expect(router.asked).toHaveLength(1)
})

const NO_CREDIT = {
  status: 400,
  message:
    "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.",
}

it("goes on with the next key once the first has no credit left, and stays there", async () => {
  const claude = fakeAnthropic((_, count) =>
    count === 1 ? { ...callsStatus, text: "Let me look." } : NO_CREDIT
  )
  const router = fakeOpenAi(() => ({ text: "The bot is on." }))
  const run = turn(router, {
    askers: [
      askerAt(AT_ANTHROPIC, claude.fetch),
      askerAt(AT_OPENROUTER, router.fetch),
    ],
  })
  expect(await run.end).toMatchObject({
    ok: true,
    text: "The bot is on.",
    models: ["claude-opus-5-6", "maker/model"],
  })
  // What the first one had begun goes along, and nothing is done twice.
  expect(run.called).toHaveLength(1)
  expect(router.asked).toHaveLength(1)
  expect(router.asked[0]?.messages.at(-1)).toMatchObject({
    role: "tool",
    content: "It is on.",
  })
})

it("goes on with the next key when a provider stays down, and says what the last one answered", async () => {
  const claude = fakeAnthropic(() => ({ status: 529 }))
  const router = fakeOpenAi(() => ({ status: 402, message: "No credits." }))
  const end = await turn(router, {
    askers: [
      askerAt(AT_ANTHROPIC, claude.fetch),
      askerAt(AT_OPENROUTER, router.fetch),
    ],
  }).end
  expect(claude.asked).toHaveLength(2)
  expect(router.asked).toHaveLength(1)
  expect(end).toMatchObject({ ok: false, models: [] })
  expect(end.text).toContain("OpenRouter refused the key")
})

it("does not go on for a request that the provider does not take", async () => {
  const claude = fakeAnthropic(() => ({ status: 404, message: "No model." }))
  const router = fakeOpenAi(() => ({ text: "Yes." }))
  const end = await turn(router, {
    askers: [
      askerAt(AT_ANTHROPIC, claude.fetch),
      askerAt(AT_OPENROUTER, router.fetch),
    ],
  }).end
  expect(end.text).toContain("No model.")
  expect(router.asked).toHaveLength(0)
})

it("passes on what the provider said about a request that it does not take", async () => {
  const router = fakeOpenAi(() => ({
    status: 404,
    message: "maker/model does not exist.",
  }))
  const end = await turn(router).end
  expect(end.text).toContain("maker/model does not exist.")
  expect(router.asked).toHaveLength(1)
})

it("does not make up a cost that the provider does not say", async () => {
  const run = turn(
    fakeOpenAi((_, count) =>
      count === 1 ? { ...callsStatus, cost: null } : { text: "On." }
    )
  )
  expect(await run.end).toMatchObject({ ok: true, costUsd: null })
})

it("holds the limit with a model whose price nobody knows, and lets Stella hold it too", async () => {
  // At the dearest price that is known a million tokens read are 10 dollars or more.
  const claude = fakeAnthropic(() => ({
    ...callsStatus,
    usage: { read: 30_000 },
  }))
  const purse = openPurse(0.5)
  const run = turn(
    claude,
    { purse },
    { ...AT_ANTHROPIC, model: "claude-opus-99" }
  )
  const end = await run.end
  expect(end).toMatchObject({ ok: false, costUsd: null })
  expect(end.text).toContain("more than one message may cost")
  expect(claude.asked).toHaveLength(2)
  expect(purse.spentUsd).toBeGreaterThanOrEqual(0.5)
  expect(engine.costs.reduce((sum, cost) => sum + cost)).toBeCloseTo(
    purse.spentUsd
  )
})

it("counts an answer that broke off, and says that nobody knows the sum", async () => {
  const purse = openPurse(0.5)
  const run = turn(
    fakeOpenAi((_, count) =>
      count === 1
        ? { text: "The bot is ".repeat(300), breaksOff: true }
        : { text: "On.", cost: 0.01 }
    ),
    { purse }
  )
  expect(await run.end).toMatchObject({ ok: true, text: "On.", costUsd: null })
  expect(purse.spentUsd).toBeGreaterThan(0.05)
})

it("runs a whole turn with Anthropic, and tells Stella who answers", async () => {
  const answers: ClaudeSaid[] = [
    { thinking: "Look first.", ...callsStatus },
    { text: "The bot is on." },
  ]
  const claude = fakeAnthropic((_, count) => answers[count - 1] ?? {})
  const run = turn(claude, {}, AT_ANTHROPIC)
  expect(await run.end).toMatchObject({
    ok: true,
    text: "The bot is on.",
    models: ["claude-opus-5-6"],
  })
  // Twice 100 tokens read and 10 written.
  expect((await run.end).costUsd).toBeCloseTo(0.0012, 10)
  expect(run.called).toEqual([["bot_status", { bot: "paper" }]])
  expect(JSON.stringify(claude.asked[1]?.messages)).toContain("signed 1")
  expect(engine.turns[0]).toMatchObject({
    provider_id: "api.anthropic.com",
    engine: { max_output_tokens: 16_000 },
  })
})

it("cancels at Stella when the owner stops it", async () => {
  const stop = new AbortController()
  const run = turn(
    fakeOpenAi(() => callsStatus),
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

it("ends only after a tool that had begun, also when the owner stops it", async () => {
  const stop = new AbortController()
  let finish = (): void => undefined
  let isOver = false
  const run = turn(
    fakeOpenAi(() => callsStatus),
    {
      signal: stop.signal,
      callTool: () =>
        new Promise((resolve) => {
          finish = () => resolve({ ok: true, text: "" })
          stop.abort()
        }),
    }
  )
  const end = run.end.catch(() => undefined).then(() => (isOver = true))
  await expect.poll(() => engine.cancelled).toBe(1)
  // Everything that the turn itself still does after the cancel is done by then.
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(isOver).toBe(false)
  finish()
  await end
})

it("does not wait for a Stella that hangs to let a turn go", async () => {
  const stop = new AbortController()
  const purse = openPurse(0.5)
  const run = turn(
    fakeOpenAi(() => callsStatus),
    {
      purse,
      signal: stop.signal,
      stella: connectStella({
        ...engine,
        cancelMs: 1,
        fetch: (url, init) =>
          (url as string).endsWith("/cancel")
            ? new Promise((_, reject) => {
                init?.signal?.addEventListener("abort", () =>
                  reject(new Error("Nobody waits."))
                )
              })
            : fetch(url, init),
      }),
      callTool: () => {
        stop.abort()
        return Promise.resolve({ ok: true, text: "" })
      },
    }
  )
  await expect(run.end).rejects.toThrow()
  // What it cost is known all the same.
  expect(purse.costUsd).toBe(0.001)
})

it("keeps the token out of an error", async () => {
  await expect(
    turn(
      fakeOpenAi(() => ({ text: "x" })),
      {
        stella: connectStella({ url: engine.url, token: "wrong-secret" }),
      }
    ).end
  ).rejects.toThrow(/^K Agent answered 401: (?!.*wrong-secret)/)
})

it("passes thoughts on only to who reads them, and a call with its input and answer", async () => {
  const answers = [
    { thought: "Look first.", ...callsStatus },
    { thoughts: [{ index: 0, text: "Now say it." }], text: "On." },
  ]
  const thoughts = async (showsThinking: boolean) => {
    const run = turn(
      fakeOpenAi((_, count) => answers[count - 1] ?? { text: "" }),
      { showsThinking }
    )
    await run.end
    const tools = run.events.filter(({ type }) => type === "tool")
    expect(tools).toMatchObject([
      { state: "started", input: { bot: "paper" } },
      { state: "done", answer: { text: "It is on." } },
    ])
    return run.events.flatMap((event) =>
      event.type === "thinking" ? [event.text] : []
    )
  }
  expect(await thoughts(true)).toEqual(["Look first.", "Now say it."])
  expect(await thoughts(false)).toEqual([])
})
