/** How old the bot's numbers were at each decision: what an agent reads is what the bot wrote down. */
import type { SignalLine } from "@ktrader/core"
import { signalCosts } from "@ktrader/core"
import { writeBotStatus } from "@ktrader/db"
import { beforeEach, expect, it } from "vitest"

import {
  botStatus,
  NOW,
  OWNER,
  type TestTools,
  testTools,
} from "../testing/tools"

import { invoke } from "./invoke"
import { signalTiming } from "./timings"

const TICKER = "KXBTC15M-26DEC301800-00"
const TURN = NOW - 60_000
const DECISION = {
  ticker: TICKER,
  openTs: TURN - 60_000,
  closeTs: TURN + 840_000,
  turn: TURN,
  ts: TURN + 26,
  ageMs: 40,
  side: null,
  why: null,
  qty: null,
  limit: null,
  highest: null,
  needed: 100,
  sides: [],
  leg: "btc",
  refused: null,
  indexDelayMs: 980,
  minuteAgeMs: 59_000,
}

let tools: TestTools
beforeEach(async () => {
  tools = testTools()
  const { indexDelayMs: _, minuteAgeMs: __, ...unknown } = DECISION
  await writeBotStatus(
    tools.store,
    { ...OWNER, side: "paper" },
    {
      ...botStatus("paper"),
      turns: [DECISION, { ...unknown, ageMs: null, why: "missed" }],
      speed: {
        sinceTs: NOW - 3_600_000,
        day: { index: { count: 12, middleMs: 1_000, slowMs: 1_900 } },
      },
    }
  )
})

const status = async (input: object): Promise<Record<string, unknown>> => {
  const read = await invoke(
    "bot_status",
    { side: "paper", ...input },
    { viewer: OWNER, tools, via: "app", conversation: "talk" }
  )
  if (!read.ok || read.value.kind !== "done") throw new Error("No status.")
  return read.value.value as Record<string, unknown>
}

it("gives the age of the index at each decision, and null where nobody can tell", async () => {
  const { timings } = await status({ timings: true })
  expect(timings).toMatchObject({
    speed: {
      last24Hours: [
        {
          step: "Index behind the price",
          times: 12,
          middleMs: 1_000,
          slowestTenthMs: 1_900,
        },
      ],
    },
    decisions: [
      {
        strategy: "btc",
        ticker: TICKER,
        decidedAfterMs: 26,
        priceAgeMs: 40,
        indexBehindPriceMs: 980,
        indexAgeMs: 1_020,
        newestMinuteBehindIndexMs: 59_000,
      },
      { priceAgeMs: null, indexBehindPriceMs: null, indexAgeMs: null },
    ],
  })
})

it("leaves them out unless they are asked for", async () => {
  expect(await status({})).not.toHaveProperty("timings")
})

it("puts the age and the price seen beside a signal, also one that bought nothing", () => {
  const line: SignalLine = {
    kind: "signal",
    ts: NOW,
    runId: "r1",
    ticker: TICKER,
    closeTs: NOW + 60_000,
    side: "no",
    reason: "The odds beat the price",
    quote: { ts: NOW - 40, bid: 2_200, bidQty: 100, ask: 2_300, askQty: 100 },
    book: null,
    model: 0.2,
    blended: 0.2,
    index: 50_000,
    indexDelayMs: 980,
    order: {
      clientId: "r1-btc-1",
      book: "ask",
      price: 2_300,
      qty: 100,
      expiresTs: null,
    },
    refused: null,
  }
  const entry = { seq: 7, line, prev: "", hash: "" }
  expect(signalTiming(entry, signalCosts([entry])[0])).toEqual({
    clientId: "r1-btc-1",
    sawCents: 78,
    priceAgeMs: 40,
    indexBehindPriceMs: 980,
    newestMinuteBehindIndexMs: null,
  })
  const over: SignalLine = {
    kind: "order",
    ts: NOW,
    signal: 7,
    clientId: "r1-btc-1",
    status: "canceled",
    filledQty: 0,
    error: null,
  }
  expect(signalTiming({ ...entry, line: over })).toEqual({})
})
