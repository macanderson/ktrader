import { askModel } from "@ktrader/agent/ask"
import { connectStella } from "@ktrader/agent/stella"
import { type FakeEngine, fakeEngine } from "@ktrader/agent/testing/engine"
import { openPurse } from "@ktrader/agent/purse"
import { fakeOpenAi, type Said as Answer } from "@ktrader/agent/testing/openai"
import { AT_OPENROUTER } from "@ktrader/agent/testing/provider"
import type { ApprovalCard } from "@ktrader/capabilities/approval"
import { NAMES } from "@ktrader/capabilities/registry"
import { readBotControl, readOwnTrades, writeBotStatus } from "@ktrader/db"
import type { Viewer } from "@ktrader/db"
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest"

import { botStatus, OWNER, type TestTools, testTools } from "../testing/tools"
import { withWhy } from "../testing/invoke"

import type { Said, TurnSent } from "../../lib/agent/conversation"
import { answerMessage, type CallBook } from "./turn"

/** Lets every call through. `run.test.ts` has the real one. */
const NO_BOOK: CallBook = {
  begin: () => Promise.resolve(null),
  end: () => Promise.resolve(),
}

const REAL = { ...OWNER, side: "real" } as const
let engine: FakeEngine
let tools: TestTools
beforeAll(async () => {
  engine = await fakeEngine()
  vi.spyOn(console, "log").mockImplementation(() => undefined)
})
afterAll(() => engine.close())
beforeEach(async () => {
  tools = testTools()
  await writeBotStatus(tools.store, REAL, botStatus("live"))
})

const isOn = async (): Promise<boolean> =>
  (await readBotControl(tools.store, REAL)).control.enabled

/** Sends one message, with a model that answers as told. */
async function say(
  message: string,
  answers: Answer[],
  history: Said[] = [],
  viewer: Viewer = OWNER
) {
  const router = fakeOpenAi((_, count) => answers[count - 1] ?? { text: "" })
  const sent: TurnSent[] = []
  await answerMessage(
    { conversation: "talk", message, history },
    { viewer, tools },
    {
      stella: connectStella(engine),
      askers: [
        {
          provider: AT_OPENROUTER,
          ask: askModel({
            provider: AT_OPENROUTER,
            key: "key",
            fetch: router.fetch,
          }),
        },
      ],
      purse: openPurse(1),
      book: NO_BOOK,
      soFar: null,
      send: (event) => sent.push(event),
      signal: new AbortController().signal,
    }
  )
  const cards = sent.flatMap((event): ApprovalCard[] =>
    event.type === "approval" ? [event.approval] : []
  )
  return { sent, cards, asked: router.asked, end: sent.at(-1) }
}
const START: Answer = {
  calls: [
    {
      name: "bot_start",
      input: withWhy("bot_start", { bot: "real", minutes: null }),
    },
  ],
}
const ORDER = "Turn on the live money trade bot"

it("turns the bot with real money on at once when it is told to, and shows what it did", async () => {
  const { cards, end, asked } = await say(ORDER, [START, { text: "It is on." }])
  expect(cards).toMatchObject([{ title: "Start the bot", state: "done" }])
  expect(end).toMatchObject({ type: "end", ok: true, text: "It is on." })
  expect(JSON.stringify(asked[1]?.messages)).toContain(
    "Started the bot with real money."
  )
  expect(await isOn()).toBe(true)
})

const NOTE: Answer = {
  calls: [
    {
      name: "own_price_save",
      input: { ticker: "KXBTC15M-26DEC281430-30", contract: "yes", cents: 40 },
    },
  ],
}
const NOTE_IT = "Note that I paid 40 cents for this contract"
const noted = async (): Promise<number> =>
  (await readOwnTrades(tools.store, REAL))?.length ?? 0

it("changes what is saved at once too", async () => {
  const { cards, end } = await say(NOTE_IT, [NOTE, { text: "It is noted." }])
  expect(cards).toMatchObject([{ title: "Note your own price", state: "done" }])
  expect(end).toMatchObject({ type: "end", ok: true, text: "It is noted." })
  expect(await noted()).toBe(1)
})

it("gives the bot with real money any strategy, at once", async () => {
  const { cards } = await say("Trade the first version", [
    {
      calls: [
        {
          name: "bot_assign_strategy",
          input: withWhy("bot_assign_strategy", {
            bot: "real",
            strategy: "version:learned-odds@1",
          }),
        },
      ],
    },
    { text: "It trades it now." },
  ])
  expect(cards).toMatchObject([{ title: "Assign a strategy", state: "done" }])
})

it("takes a history that holds what older versions wrote", async () => {
  const { end } = await say(
    "Hello",
    [{ text: "Hi." }],
    [
      { role: "agent", text: "Shall I?" },
      { role: "event", text: "The owner approved it." },
    ]
  )
  expect(end).toMatchObject({ type: "end", ok: true, text: "Hi." })
})

it("draws a chart for the owner and gives the model a summary", async () => {
  const { sent, asked } = await say("Draw Bitcoin", [
    {
      calls: [
        {
          name: "chart_draw",
          input: {
            title: "Bitcoin",
            minutes: 1_440,
            panes: [{ series: [{ data: "coin_price" }] }],
          },
        },
      ],
    },
    { text: "It rose." },
  ])
  expect(sent.find(({ type }) => type === "chart")).toMatchObject({
    chart: { title: "Bitcoin", panes: [{ unit: "dollars" }] },
  })
  expect(JSON.stringify(asked[1]?.messages).length).toBeLessThan(20_000)
})

it("says why when the agent's server cannot be reached", async () => {
  const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined)
  const sent: TurnSent[] = []
  await answerMessage(
    { conversation: "talk", message: "Hello", history: [] },
    { viewer: OWNER, tools },
    {
      stella: connectStella({ url: "http://127.0.0.1:1", token: "x" }),
      askers: [
        {
          provider: AT_OPENROUTER,
          ask: askModel({ provider: AT_OPENROUTER, key: "key" }),
        },
      ],
      purse: openPurse(1),
      book: NO_BOOK,
      soFar: null,
      send: (event) => sent.push(event),
      signal: new AbortController().signal,
    }
  )
  expect(sent.at(-1)).toMatchObject({ type: "end", ok: false })
  quiet.mockRestore()
})

it("sends the page each step with its input, its output and its time", async () => {
  const { sent } = await say(ORDER, [START, { text: "It is on." }])
  const steps = sent.filter((event) => event.type === "tool")
  expect(steps).toMatchObject([
    { state: "started", isChange: true },
    { state: "done", ms: expect.any(Number) as number },
  ])
  expect(JSON.parse(steps[0]?.input ?? "")).toMatchObject({ bot: "real" })
  expect(JSON.parse(steps[1]?.output ?? "")).toHaveProperty("done")
})

it("searches the web for what ktrader does not know, answers with links and counts the cost", async () => {
  const url = "https://example.com/feed"
  Object.assign(tools, {
    env: { ...tools.env, OPENROUTER_API_KEY: "a-made-up-router-key" },
  })
  const sent: string[] = []
  tools.askProvider = (_, init) => {
    sent.push(init?.body as string)
    return Promise.resolve(
      Response.json({
        choices: [
          {
            message: {
              content: "A direct feed is the fastest.",
              annotations: [{ url_citation: { title: "Feed", url } }],
            },
          },
        ],
        usage: { cost: 0.02 },
      })
    )
  }
  const search = "fastest bitcoin price data feed"
  const { asked, end } = await say(
    "Where can I get the fastest Bitcoin price data?",
    [
      { calls: [{ name: "web_search", input: { search } }] },
      { text: `A direct feed.\nFeed: ${url}` },
    ],
    [{ role: "user", text: "My balance is 5000 dollars." }]
  )
  expect(JSON.stringify(asked[1]?.messages)).toContain(url)
  expect(end).toMatchObject({ ok: true, text: `A direct feed.\nFeed: ${url}` })
  expect(end?.type === "end" && end.costUsd).toBeCloseTo(0.022, 10)
  // The one who searches hears nothing of the conversation.
  expect(sent).toHaveLength(1)
  expect(sent[0]).toContain(search)
  expect(sent[0]).not.toContain("5000")
})

it("tells the agent of a member of no tool that is the super user's alone", async () => {
  const offeredTo = async (viewer: Viewer): Promise<string[]> => {
    const { asked } = await say("Hello", [{ text: "Hello." }], [], viewer)
    const offered = asked[0]?.tools as { function: { name: string } }[]
    return offered.map(({ function: { name } }) => name)
  }
  const forUsers = NAMES.filter((name) => name.startsWith("shared_strateg"))
  expect(forUsers).toHaveLength(3)
  // The owner's agent has all but those with which a user starts what the owner shared with them.
  expect(await offeredTo(OWNER)).toEqual([
    ...NAMES.filter((name) => !forUsers.includes(name)),
    "ask_owner",
  ])
  const anna: Viewer = { accountId: "anna", userId: "user-a", role: "member" }
  const names = await offeredTo(anna)
  expect(names).toEqual(expect.arrayContaining(["settings_read", ...forUsers]))
  for (const name of [
    ...["issue_create", "issues_list", "coding_start"],
    ...["strategy_sharing_read", "strategy_share"],
  ])
    expect(names).not.toContain(name)
})

it("asks the owner with a tool, which changes nothing", async () => {
  const { sent, cards, asked, end } = await say("Look at the spread", [
    { calls: [{ name: "ask_owner", input: { question: "Which market?" } }] },
    { text: "" },
  ])
  expect(sent).toContainEqual({ type: "question", text: "Which market?" })
  expect(end).toMatchObject({ type: "end", ok: true })
  expect(cards).toEqual([])
  expect(JSON.stringify(asked[1]?.messages)).not.toContain("does not exist")
  expect(await isOn()).toBe(false)
})
