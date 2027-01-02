import {
  type Position,
  SIGNAL_GENESIS,
  type SignalEntry,
  type SignalLine,
} from "@ktrader/core"
import { STANDARD_FEES } from "@ktrader/core/risk/account"
import { CENT, CONTRACT } from "@ktrader/core/units"
import {
  appendSignals,
  chainSignal,
  NO_SIGNALS,
  type Viewer,
  writeBotStatus,
} from "@ktrader/db"
import { tenantDocuments } from "@ktrader/db/tenant-documents"
import { BITCOIN_15M } from "@ktrader/kalshi/coins"
import { currentWindow } from "@ktrader/kalshi/tickers"
import { describe, expect, it, vi } from "vitest"

import { botStatus, NOW, OWNER, testTools } from "../../../server/testing/tools"
import type { PositionMarks } from "../../bot/marks"
import {
  createEntryReader,
  createMarketsReader,
  type MarkSources,
  type MarkSpec,
  readPositionMarks,
} from "./marks"
import type { BotTools } from "./service"

const PAPER = { ...OWNER, side: "paper" } as const
const open = currentWindow(NOW, BITCOIN_15M)
if (open === null) throw new Error("Bitcoin trades at the time of the test.")
const TICKER = open.ticker
const DOLLARS = 1_000_000

/** Ten NO contracts at 37¢, with 17¢ of fees. */
const HELD: Position = {
  ticker: TICKER,
  qty: -10 * CONTRACT,
  cost: 3.7 * DOLLARS,
  realized: 0,
  fees: 0.17 * DOLLARS,
}

const spec = (ticker: string, over: Partial<MarkSpec> = {}): MarkSpec => ({
  ticker,
  kind: "updown",
  openTs: open.openTs,
  closeTs: open.closeTs,
  floorStrike: 94_000,
  capStrike: null,
  floorInclusive: true,
  fees: STANDARD_FEES,
  ...over,
})
const level = (cents: number, contracts: number) => ({
  price: cents * CENT,
  qty: contracts * CONTRACT,
})

/** Kalshi and Kraken as the test wants them, each counting how often it was asked. */
const sources = (over: Partial<MarkSources> = {}) => {
  const made = {
    specs: vi.fn<MarkSources["specs"]>(async (tickers) =>
      tickers.map((ticker) => spec(ticker))
    ),
    books: vi.fn<MarkSources["books"]>(async (tickers) =>
      tickers.map((ticker) => ({
        ticker,
        ts: NOW,
        bids: [level(61, 300), level(60, 500)],
        asks: [level(63, 200), level(64, 400), level(70, 100)],
      }))
    ),
    prices: vi.fn<MarkSources["prices"]>(
      async () => new Map([["BTC", 93_906]])
    ),
    ...over,
  }
  return { ...made, read: createMarketsReader(made) }
}

/** The bot wants to buy NO, with Bitcoin at `index`, and its order is filled. */
const bought = (index: number, ticker = TICKER): SignalLine[] => [
  {
    ...{ kind: "signal", ts: NOW - 120_000, runId: "run", ticker, side: "no" },
    closeTs: open.closeTs,
    reason: "",
    quote: { ts: NOW, bid: 61 * CENT, bidQty: 1, ask: 63 * CENT, askQty: 1 },
    book: null,
    model: 0.3,
    blended: null,
    index,
    order: {
      clientId: "buy",
      book: "ask",
      price: 63 * CENT,
      qty: 10 * CONTRACT,
      expiresTs: null,
    },
    refused: null,
  },
]

async function bench(
  positions: Position[],
  lines: SignalLine[] = [],
  viewer: Viewer = OWNER
): Promise<BotTools> {
  const tools = await testTools(viewer).bot("paper")
  const entries: SignalEntry[] = []
  for (const line of lines)
    entries.push(chainSignal(entries.at(-1) ?? NO_SIGNALS, line))
  if (entries.length > 0) await appendSignals(tools.store, PAPER, entries)
  const { seq, hash } = entries.at(-1) ?? NO_SIGNALS
  await writeBotStatus(tools.store, PAPER, {
    ...botStatus("paper"),
    positions,
    signals: { seq, hash },
  })
  return { ...tools, caller: "person" }
}

const marksOf = async (
  tools: BotTools,
  from = sources(),
  entries = createEntryReader()
): Promise<PositionMarks> => {
  const answer = await readPositionMarks(tools, from.read, entries)
  if (!answer.ok) throw new Error(answer.refusal.error)
  return answer.value
}

describe("the marks of what a bot holds", () => {
  it("have both sides with their book, the coin now and at the buy, and the distance to the strike", async () => {
    const tools = await bench([HELD], bought(94_470))
    const { now, marks, problems } = await marksOf(tools)
    expect({ now, problems }).toEqual({ now: NOW, problems: [] })
    expect(marks).toEqual([
      {
        ticker: TICKER,
        qty: -10 * CONTRACT,
        sides: {
          yes: {
            bid: 61 * CENT,
            ask: 63 * CENT,
            bids: { levels: 2, qty: 800 * CONTRACT },
            asks: { levels: 3, qty: 700 * CONTRACT },
          },
          no: {
            bid: 37 * CENT,
            ask: 39 * CENT,
            bids: { levels: 3, qty: 700 * CONTRACT },
            asks: { levels: 2, qty: 800 * CONTRACT },
          },
        },
        worth: {
          side: "no",
          qty: 10 * CONTRACT,
          entry: 37 * CENT,
          exit: 37 * CENT,
          // Sold at what was paid, the fees are lost: 17¢ for the buy, and 7% of 37¢ × 63¢ a contract for the sale.
          ifSold: -(0.17 + 0.16317) * DOLLARS,
          ifWon: (10 - 3.7 - 0.17) * DOLLARS,
          ifLost: -(3.7 + 0.17) * DOLLARS,
        },
        coin: "Bitcoin",
        spot: 93_906,
        strike: { floor: 94_000, cap: null },
        gap: { level: 94_000, dollars: -94, share: -0.001, side: "no" },
        entry: {
          spot: 94_470,
          ts: NOW - 120_000,
          gap: { level: 94_000, dollars: 470, share: 0.005, side: "yes" },
        },
        closeTs: open.closeTs,
      },
    ])
  })

  it("ask nobody while nothing is open", async () => {
    const from = sources()
    const tools = await bench([{ ...HELD, qty: 0 }])
    expect(await marksOf(tools, from)).toEqual({
      now: NOW,
      marks: [],
      problems: [],
    })
    expect(from.specs).not.toHaveBeenCalled()
    expect(from.books).not.toHaveBeenCalled()
    expect(from.prices).not.toHaveBeenCalled()
  })

  it("leave out what a source does not give, and say so", async () => {
    const down = () => Promise.reject(new Error("no answer"))
    const tools = await bench([HELD])
    const { marks, problems } = await marksOf(
      tools,
      sources({ books: down, prices: down })
    )
    expect(marks[0]).toMatchObject({
      sides: null,
      worth: { exit: null, ifSold: null, ifLost: -3.87 * DOLLARS },
      spot: null,
      strike: { floor: 94_000, cap: null },
      gap: null,
      entry: null,
    })
    expect(problems).toEqual([
      "Kalshi did not answer, so the prices of both sides may be missing or old.",
      "Kraken did not answer, so the price of the coin right now is missing.",
    ])
  })

  it("take the level of an hourly contract from its ticker when Kalshi does not say", async () => {
    const hourly = "KXBTCD-26DEC2815-T93999.99"
    const tools = await bench(
      [{ ...HELD, ticker: hourly, qty: 10 * CONTRACT }],
      bought(94_470, hourly).map((line) => ({ ...line, side: "yes" }))
    )
    const { marks } = await marksOf(tools, sources({ specs: async () => [] }))
    expect(marks[0]).toMatchObject({
      sides: null,
      strike: { floor: 93_999.99, cap: null, floorInclusive: false },
      gap: { level: 93_999.99, side: "no" },
      entry: { spot: 94_470, gap: { side: "yes" } },
    })
  })

  it("say nothing of a coin for a market that is about none", async () => {
    const from = sources()
    const tools = await bench([{ ...HELD, ticker: "TEST-1" }])
    const { marks } = await marksOf(tools, from)
    expect(marks[0]).toMatchObject({ coin: null, spot: null, gap: null })
    expect(from.prices).not.toHaveBeenCalled()
  })

  it("keep a market that is sealed and over from an agent, and show it to a person", async () => {
    // The contract before the one that trades: sealed for an agent since 6 December 2026.
    const over = currentWindow(open.openTs - 1, BITCOIN_15M)?.ticker ?? ""
    const tools = await bench([{ ...HELD, ticker: over }])
    const asAgent = sources()
    const { marks } = await marksOf({ ...tools, caller: "agent" }, asAgent)
    expect(asAgent.books).not.toHaveBeenCalled()
    expect(marks[0]).toMatchObject({ sides: null, strike: null, gap: null })
    const asPerson = sources()
    expect((await marksOf(tools, asPerson)).marks[0]?.sides).not.toBeNull()
  })

  it("refuse an account without the bot", async () => {
    const tools = await bench([HELD], [], { userId: "someone", role: "member" })
    expect(await readPositionMarks(tools, sources().read)).toMatchObject({
      ok: false,
      status: 403,
    })
  })
})

describe("the readers behind the marks", () => {
  it("ask Kalshi and Kraken once for all who ask within a moment, and again after it", async () => {
    const from = sources()
    const [first, second] = await Promise.all([
      from.read([TICKER], NOW),
      from.read([TICKER], NOW + 1_000),
    ])
    expect(second).toBe(first)
    expect(from.books).toHaveBeenCalledTimes(1)
    await from.read([TICKER], NOW + 1_500)
    expect(from.books).toHaveBeenCalledTimes(2)
    expect(from.prices).toHaveBeenCalledTimes(2)
    // The description of a market that names its strike is asked for once.
    expect(from.specs).toHaveBeenCalledTimes(1)
  })

  it("ask for a market's description again until it names its strike", async () => {
    const from = sources({
      specs: vi
        .fn<MarkSources["specs"]>()
        .mockResolvedValueOnce([spec(TICKER, { floorStrike: null })])
        .mockResolvedValue([spec(TICKER)]),
    })
    const first = await from.read([TICKER], NOW)
    expect(first.specs.get(TICKER)?.floorStrike).toBeNull()
    const second = await from.read([TICKER], NOW + 2_000)
    expect(second.specs.get(TICKER)?.floorStrike).toBe(94_000)
    await from.read([TICKER], NOW + 4_000)
    expect(from.specs).toHaveBeenCalledTimes(2)
  })

  it("read the signal log again only when what the bot holds has changed", async () => {
    const tools = await bench([HELD], bought(94_470))
    const read = vi.spyOn(tools.store, "read")
    const entries = createEntryReader()
    const logReads = () =>
      read.mock.calls.filter(([name]) => name.includes("signals")).length
    await marksOf(tools, sources(), entries)
    const once = logReads()
    expect(once).toBeGreaterThan(0)
    // Each request has its tenant's sight of the store anew.
    const again = { ...tools, store: tenantDocuments(tools.store, OWNER) }
    await marksOf(again, sources(), entries)
    expect(logReads()).toBe(once)
    await writeBotStatus(tools.store, PAPER, {
      ...botStatus("paper"),
      positions: [{ ...HELD, qty: -20 * CONTRACT }],
      signals: { seq: 1, hash: SIGNAL_GENESIS },
    })
    await marksOf(tools, sources(), entries)
    expect(logReads()).toBeGreaterThan(once)
  })
})
