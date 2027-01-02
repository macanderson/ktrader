/** `read fills` on made-up hours and a made-up signal log. */
import { writeFileSync } from "node:fs"
import { join } from "node:path"

import type { SignalLine } from "@ktrader/core"
import { afterEach, describe, expect, it } from "vitest"

import { DAY, HOUR, hourStart } from "../format"
import type { Line } from "../format"
import { cleanFolders, tempFolder } from "../testing/files"
import { recording } from "../testing/stored"
import type { Recording } from "../testing/stored"
import { readCommand, UsageError } from "./read-command"

afterEach(cleanFolders)

const T = hourStart("2027-01-05T15")
const ETH = "KXETH15M-27JAN051615-15"
const BTC = "KXBTC15M-27JAN051615-15"
const OPEN_AT = T + 2 * HOUR + 28 * DAY

const kalshi = (ts: number) => ({
  ...{ ts, seenTs: ts + 20, sentTs: ts + 1, seq: 1 },
})
const book = (ts: number, ticker: string): Line => ({
  ...{ t: "snapshot", ...kalshi(ts), src: "kalshi" },
  msg: {
    market_ticker: ticker,
    yes_dollars_fp: [["0.5000", "4.00"]],
    no_dollars_fp: [["0.6000", "5.00"]],
  },
})
const trade = (ts: number, qty: string): Line => ({
  ...{ t: "trade", ...kalshi(ts) },
  msg: {
    ...{ trade_id: `t${ts}`, market_ticker: ETH, ts_ms: ts, count_fp: qty },
    ...{ yes_price_dollars: "0.5000", taker_outcome_side: "no" },
  },
})

interface Sent {
  ticker: string
  ts: number
  price: number
  qty: number
  /** When it filled as an order that waits. */
  waitedUntil?: number
}
const log = (orders: Sent[]): string =>
  orders
    .flatMap(({ ticker, ts, price, qty, waitedUntil }, n): SignalLine[] => {
      const clientId = `secret-${n}`
      const signal = n * 3 + 1
      const fillTs = waitedUntil ?? ts
      return [
        {
          ...{ kind: "signal", ts: ts - 300, runId: "r", ticker },
          ...{ closeTs: T + 75 * 60_000, side: "yes", reason: "Cheap." },
          quote: { ts, bid: 5_000, bidQty: 400, ask: 6_000, askQty: 500 },
          ...{ book: null, model: null, blended: null, index: null },
          order: { clientId, book: "bid", price, qty, expiresTs: null },
          refused: null,
        },
        {
          ...{ kind: "fill", ts: fillTs, signal, clientId, price, qty, fee: 0 },
          ...{ maker: waitedUntil !== undefined, fillTs },
        },
        {
          ...{ kind: "order", ts: fillTs, signal, clientId, filledQty: qty },
          ...{ status: "filled", error: null },
          times: { sentTs: ts - 250, answeredTs: ts },
        },
      ]
    })
    .map((line, i) =>
      JSON.stringify({ seq: i + 1, prev: `h${i}`, hash: `h${i + 1}`, line })
    )
    .join("\n")

const stored = async (): Promise<Recording> => {
  const test = await recording(["KXETH15M", "KXBTC15M"], "2027-01-05T15")
  const lines: [string, Line][] = [
    ["KXETH15M", book(T + 50 * 60_000, ETH)],
    ["KXETH15M", trade(T + HOUR + 60_000, "6.00")],
    ["KXBTC15M", book(T + 50 * 60_000, BTC)],
  ]
  await test.record(lines, "2027-01-05T17")
  return test
}

async function run(
  test: Recording,
  text: string,
  { now = OPEN_AT, bot = "paper", more = [] as string[] } = {}
) {
  const file = join(tempFolder(), "log.jsonl")
  writeFileSync(file, text)
  const out: string[] = []
  await readCommand({
    args: ["fills", bot, file, ...more],
    ...{ primary: test.primary, second: test.second, now },
    out: (words) => out.push(words),
    log: () => undefined,
  })
  return out.join("")
}

/** One that took at 15:55, one that waited across the top of the hour. */
const ORDERS: Sent[] = [
  { ticker: ETH, ts: T + 55 * 60_000, price: 6_000, qty: 600 },
  {
    ...{ ticker: ETH, ts: T + 56 * 60_000, price: 5_000, qty: 200 },
    waitedUntil: T + HOUR + 60_500,
  },
]

describe("holding the fills of a bot against the recorded books", () => {
  it("tells sums alone, over the hours that the orders need", async () => {
    const text = await run(await stored(), log(ORDERS))
    const nothing = { orders: 0, contracts: 0 }
    expect(JSON.parse(text)).toMatchObject({
      ordersThatFilled: 2,
      notOpened: {
        ...{ shutUntilTheJanuaryTest: 0, sealedForFourWeeks: 0 },
        notRecorded: 0,
      },
      bought: {
        ...{ orders: 2, bookNotKnown: 0, arrivalNotKnown: 0 },
        takenAtOnce: {
          ...{ orders: 1, contracts: 6, onOfferInTheBook: 5 },
          paidOverTheBook: {
            ...{ centsAContract: 0, plusOrMinusCents: null },
            ...{ orders: 1, days: 1 },
          },
        },
        waited: {
          filledForSure: { orders: 1, contracts: 2 },
          ...{ onlyIfOthersLeft: nothing, nobodyTradedThere: nothing },
        },
      },
      soldAtTheTarget: { orders: 0 },
    })
    expect(text).not.toMatch(/secret|KXETH/)
  })

  it("opens no sealed hour, whatever the reason, and counts the orders that need one", async () => {
    const test = await stored()
    const btc = { ticker: BTC, ts: T + 55 * 60_000, price: 6_000, qty: 100 }
    const more = ["--unseal", "A reason that is long enough to be kept."]
    const sums = async (now: number, orders: Sent[]) =>
      JSON.parse(await run(test, log(orders), { now, more })) as {
        notOpened: object
        bought: { orders: number }
      }
    // The second order needs the later hour too, whose seal ends an hour later.
    const first = await sums(OPEN_AT - 1, [...ORDERS, btc])
    expect(first.notOpened).toEqual({
      ...{ shutUntilTheJanuaryTest: 1, sealedForFourWeeks: 1 },
      notRecorded: 0,
    })
    expect(first.bought.orders).toBe(1)
    const years = await sums(OPEN_AT + 365 * DAY, [
      btc,
      { ...btc, ticker: ETH, ts: T - HOUR },
    ])
    expect(years.notOpened).toEqual({
      ...{ shutUntilTheJanuaryTest: 1, sealedForFourWeeks: 0 },
      notRecorded: 1,
    })
    expect(years.bought.orders).toBe(0)
    expect(await test.primary.list("recordings/unsealed/")).toEqual([])
  })

  it("asks for the real bot or the main paper one, and for lines of a signal log", async () => {
    const test = await stored()
    await expect(run(test, log(ORDERS), { bot: "b12345" })).rejects.toThrow(
      /blind test/
    )
    const noHash = log(ORDERS).replace('"hash":"h1"', '"hash":""')
    for (const text of ["[]", `${log(ORDERS)}\nnothing`, noHash])
      await expect(run(test, text)).rejects.toThrow(UsageError)
  })
})
