import type { Said as Answer } from "@ktrader/agent/testing/openrouter"
import { fakeOpenRouter } from "@ktrader/agent/testing/openrouter"
import { type FakeEngine, fakeEngine } from "@ktrader/agent/testing/engine"
import { openRouter } from "@ktrader/agent/openrouter"
import { connectStella } from "@ktrader/agent/stella"
import type { ApprovalCard } from "@ktrader/capabilities/approval"
import { readBotControl, readOwnTrades, writeBotStatus } from "@ktrader/db"
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest"

import { botStatus, OWNER, type TestTools, testTools } from "../testing/tools"

import type { Said, TurnSent } from "../../lib/agent/conversation"
import { answerMessage } from "./turn"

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
async function say(message: string, answers: Answer[], history: Said[] = []) {
  const router = fakeOpenRouter(
    (_, count) => answers[count - 1] ?? { text: "" }
  )
  const sent: TurnSent[] = []
  await answerMessage(
    { conversation: "talk", message, history },
    { viewer: OWNER, tools },
    {
      stella: connectStella(engine),
      ask: openRouter({ key: "key", fetch: router.fetch }),
      offers: () =>
        Promise.resolve([
          { id: "maker/small", grade: 1, price: null, context: null },
        ]),
      limitUsd: 1,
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
  calls: [{ name: "bot_start", input: { side: "real", minutes: null } }],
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

it("tells the model why the bot with real money does not take a strategy", async () => {
  const { cards, asked } = await say("Trade the first version", [
    {
      calls: [
        {
          name: "bot_assign_strategy",
          input: { side: "real", strategy: "version:learned-odds@1" },
        },
      ],
    },
    { text: "It is not one of the best." },
  ])
  expect(cards).toEqual([])
  expect(JSON.stringify(asked[1]?.messages)).toContain(
    "not one of our best strategies"
  )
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
      ask: openRouter({ key: "key" }),
      offers: () => Promise.resolve([]),
      limitUsd: 1,
      send: (event) => sent.push(event),
      signal: new AbortController().signal,
    }
  )
  expect(sent.at(-1)).toMatchObject({ type: "end", ok: false })
  quiet.mockRestore()
})
