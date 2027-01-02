/**
 * A bot whose rule has a pace of its own, from the events of the feed to the orders that leave:
 * what makes it trade between two turns, and what never does. `live-inputs.test.ts` and
 * `change-meter.test.ts` have the parts, and `sim/pace.test.ts` of the core the rule alone.
 */
import { CONTRACT } from "@ktrader/core"
import type { Book, Order, OrderRequest, Rule } from "@ktrader/core"
import { replayDecision } from "@ktrader/core/records/decision-log"
import type { SavedDecision } from "@ktrader/core/records/decision-log"
import {
  ENTRIES_BY_CHANGE,
  ENTRIES_BY_TURN,
  EXITS_BY_CHANGE,
  EXITS_BY_TURN,
} from "@ktrader/core/rules/pace-test"
import type { paceProblem } from "@ktrader/core/strategy/pace-gate"
import { afterEach, describe, expect, it, vi } from "vitest"

import { ChangeMeter } from "./change-meter"
import { LiveInputs } from "./live-inputs"
import { createPaperGateway } from "./paper-gateway"
import type { PaperGateway } from "./paper-gateway"
import { bench, LIMITS, market, OPEN } from "./testing/bench"
import type { Bench } from "./testing/bench"
import { A, positionOf, setUp, stopAll } from "./testing/exchange-desk"
import type { TraderOptions } from "./trader"

const TICKER = "TEST-1"
const SERIES = "KXBTC15M"
/** Of the gate, for the one test that needs a run from before it closed. */
const gate = vi.hoisted(() => ({ isOpen: false }))
vi.mock("@ktrader/core/strategy/pace-gate", async (original) => {
  const real = await original<{ paceProblem: typeof paceProblem }>()
  return {
    ...real,
    paceProblem: (rule: Rule) => (gate.isOpen ? null : real.paceProblem(rule)),
    planPaceProblem: (...asked: [never, never]) =>
      gate.isOpen
        ? null
        : (
            real as unknown as { planPaceProblem(...a: unknown[]): string }
          ).planPaceProblem(...asked),
  }
})
afterEach(async () => {
  gate.isOpen = false
  await stopAll()
})

/** With the usual odds, which the bench can set for one market. */
const usual = (rule: Rule): Rule => ({
  ...rule,
  entry: { kind: "edge", minEdge: 1, odds: "blended" },
})

/** A bot on paper that hears the whole book of its market as the connection knows it. */
async function paced(rule: Rule, options: Partial<TraderOptions> = {}) {
  const desk = bench(OPEN + 60_500)
  const decisions: SavedDecision[] = []
  let book: Book | null = null
  const live = new LiveInputs({ book: () => book, indexOf: () => "BRTI" })
  const meter = new ChangeMeter({
    steady: () => desk.now,
    load: () => ({ busyMs: 0, cpuMs: 0, memory: 0 }),
  })
  const trader = desk.trader("a", {
    ...{ live, meter },
    decisions: (one) => decisions.push(one),
    series: { updown: SERIES },
    ...options,
  })
  desk.list(market({ seriesTicker: SERIES }))
  await desk.arm(rule)
  /** Shows prices in cents, and odds that leave `edge` cents of them. */
  const show = (bid: number, edge: number, contracts = 100): void => {
    desk.setOdds(TICKER, (bid + 1 + edge) / 100)
    desk.quote(TICKER, bid, bid + 1, contracts)
    const qty = contracts * CONTRACT
    book = {
      ...{ ticker: TICKER, ts: desk.now },
      bids: [{ price: bid * 100, qty }],
      asks: [{ price: (bid + 1) * 100, qty }],
    }
    live.hear({
      ...{ type: "change", ticker: TICKER, ts: desk.now, side: "bid" },
      ...{ price: bid * 100, delta: qty, seenTs: desk.now },
    })
    meter.hear()
  }
  const breakBook = (): void => {
    book = null
    live.hear({
      ...{ type: "gap", stream: "book", tickers: [TICKER] },
      seenTs: desk.now,
    })
  }
  /** Shows the same again at every step for so long, as a quiet market does. */
  const keep = async (ms: number, bid: number, edge: number): Promise<void> => {
    for (let passed = 0; passed < ms; passed += 500) {
      show(bid, edge)
      await desk.run(500)
    }
  }
  return { desk, trader, decisions, live, meter, show, keep, breakBook }
}

/** When each order left, in seconds after the open of the market. */
const secondsOf = (desk: Bench, decisions: SavedDecision[]): number[] => {
  expect(desk.sends.every(({ saved, leased }) => saved && leased)).toBe(true)
  return decisions
    .filter(({ kind }) => kind !== "cancel")
    .map(({ ts }) => (ts - OPEN) / 1_000)
}

describe("a bot with a rule that follows every change", () => {
  /** A good offer that is there from 20 to 25 seconds after a turn. */
  const passing = async (rule: Rule) => {
    const bot = await paced(usual(rule))
    await bot.keep(20_000, 80, -2)
    await bot.keep(5_000, 80, 5)
    await bot.keep(60_000, 80, -2)
    return bot
  }

  it("takes an offer between two turns, which the same rule in turns never sees", async () => {
    const fast = await passing(ENTRIES_BY_CHANGE)
    expect(secondsOf(fast.desk, fast.decisions)).toEqual([81])
    expect(positionOf(fast.trader, TICKER)).toBeGreaterThan(0)
    const slow = await passing(ENTRIES_BY_TURN)
    expect(slow.desk.sends).toEqual([])
  })

  it("sends nothing while the book is broken, and trades on the next whole one", async () => {
    const { desk, show, keep, breakBook } = await paced(
      usual(ENTRIES_BY_CHANGE)
    )
    await keep(20_000, 80, -2)
    show(80, 5)
    breakBook()
    await desk.run(5_000)
    expect(desk.sends).toEqual([])
    show(80, 5)
    await desk.run(500)
    expect(desk.sends).toHaveLength(1)
  })

  it("sends nothing on a price that nobody has proven for five seconds", async () => {
    const { desk, show, keep } = await paced(usual(ENTRIES_BY_CHANGE))
    // The owner's own limit is off, so the rule's own holds.
    await desk.control({ limits: { ...LIMITS, maxQuoteAgeMs: null } })
    await keep(4_000, 80, -2)
    await desk.run(6_000)
    desk.setOdds(TICKER, 0.9)
    await desk.run(30_000)
    expect(desk.sends).toEqual([])
    show(80, 5)
    await desk.run(500)
    expect(desk.sends).toHaveLength(1)
  })

  /** The orders of two minutes of good offers, where the book changes twice a second. A run ends over an order without an answer after that, and a new one begins. */
  const ordersOf = async (isAnswered: boolean): Promise<string[]> => {
    const sent: string[] = []
    const { desk, show } = await paced(
      usual({ ...ENTRIES_BY_CHANGE, maxEntries: 9 }),
      {
        open: (_mode, account, now) => {
          const gateway = createPaperGateway({ account, id: "paper", now })
          const place = (request: OrderRequest): Promise<Order> => {
            sent.push(request.clientId)
            return isAnswered
              ? gateway.place(request)
              : new Promise(() => undefined)
          }
          return {
            gateway: Object.assign(Object.create(gateway) as PaperGateway, {
              place,
            }),
            hear: (event, ts) => gateway.hear(event, ts),
            advance: (ts) => gateway.advance(ts),
          }
        },
      }
    )
    for (let n = 0; n < 250; n++) {
      show(80, 5, 100 + n)
      await desk.run(500)
    }
    return sent
  }

  it("sends one order however many changes and turns come while it has no answer", async () => {
    // The same minutes with answers bring an order a turn, so it is the missing answer that holds it back.
    expect((await ordersOf(true)).length).toBeGreaterThanOrEqual(2)
    expect(await ordersOf(false)).toHaveLength(1)
  })

  it("writes down what it saw, and the same code decides the same on it again", async () => {
    const rule = usual(ENTRIES_BY_CHANGE)
    const { desk, decisions, live, show, keep } = await paced(rule)
    await keep(20_000, 80, -2)
    live.hear({
      type: "print",
      seenTs: desk.now,
      print: {
        ...{ id: "t1", ticker: TICKER, ts: desk.now, price: 8_100 },
        ...{ qty: 3 * CONTRACT, taker: "yes", block: false },
      },
    })
    show(80, 5)
    await desk.run(1_000)
    const [decision] = decisions
    if (!decision) throw new Error("It did not trade.")
    expect(decision).toMatchObject({
      ...{ kind: "buy", leg: null, clientId: desk.sends[0]?.clientId },
      trigger: { type: "change" },
      live: {
        book: { asks: [[8_100, 100 * CONTRACT]] },
        prints: [{ price: 8_100, qty: 3 * CONTRACT, taker: "yes" }],
      },
    })
    // As the store gives it back.
    const kept = JSON.parse(JSON.stringify(decision)) as SavedDecision
    expect(replayDecision(rule, kept).intents).toMatchObject([
      {
        kind: "place",
        request: { book: "bid", price: decision.price, qty: decision.qty },
      },
    ])
  })

  it("tells each turn once, with what it saw at the last look when it bought nothing", async () => {
    const turns: { turn: number; outcome: string }[] = []
    const { desk, show } = await paced(usual(ENTRIES_BY_CHANGE), {
      turns: ({ turn, outcome }) => turns.push({ turn, outcome }),
    })
    for (let n = 0; n < 240; n++) {
      show(80, -2, 100 + n)
      await desk.run(500)
    }
    const minutes = turns.map(({ turn }) => (turn - OPEN) / 60_000)
    expect(minutes).toEqual([...new Set(minutes)])
    expect(minutes.length).toBeGreaterThanOrEqual(2)
    expect(new Set(turns.map(({ outcome }) => outcome))).toEqual(
      new Set(["fair"])
    )
  })

  it("counts the events, the looks and the time to each decision", async () => {
    const { desk, meter, show } = await paced(usual(ENTRIES_BY_CHANGE))
    for (let n = 0; n < 130; n++) {
      show(80, -2, 100 + n)
      show(80, -2, 200 + n)
      await desk.run(500)
    }
    const { engineSpeed } = (await desk.status()) ?? {}
    expect(meter.report(desk.now)).toMatchObject({ capped: 0 })
    expect(engineSpeed).toBeDefined()
    // Two events for every look, so half of them were joined to the other half.
    expect(engineSpeed!.events).toBeGreaterThan(200)
    expect(engineSpeed!.joined / engineSpeed!.events).toBeCloseTo(0.5, 1)
    expect(engineSpeed!.eventToDecision).toMatchObject({ middleMs: 500 })
  })
})

describe("a bot whose exits follow every change", () => {
  const sold = async (rule: Rule): Promise<number | undefined> => {
    const { decisions, keep } = await paced(usual(rule))
    // It bids at the turn, and buys once the wait at the bid is over.
    await keep(80_000, 80, 5)
    await keep(100_000, 45, -2)
    const sale = decisions.find(({ kind }) => kind === "sell")
    return sale && (sale.ts - OPEN) / 1_000
  }

  it("sells at its line at once, and the slow one at its next turn", async () => {
    const fast = await sold(EXITS_BY_CHANGE)
    const slow = await sold(EXITS_BY_TURN)
    expect(fast).toBeDefined()
    expect(slow).toBeDefined()
    expect(slow! % 60).toBeLessThanOrEqual(5)
    expect(slow! - fast!).toBeGreaterThan(10)
  })
})

describe("real money", () => {
  it("does not start on such a rule, says why, and sends nothing", async () => {
    const desk = await setUp("real")
    desk.show(A, 80, 81)
    desk.trader("a")
    await desk.arm(ENTRIES_BY_CHANGE)
    await desk.until(async () => {
      expect((await desk.status())?.note).toMatch(/trades on paper only/)
    })
    expect(await desk.status()).toMatchObject({ runId: null })
    expect(desk.created()).toEqual([])
  })

  it("starts on the same rule in turns", async () => {
    const desk = await setUp("real")
    desk.show(A, 80, 81)
    desk.trader("a")
    await desk.arm(ENTRIES_BY_TURN)
    await desk.until(async () => {
      expect(await desk.status()).toMatchObject({ state: "running" })
    })
  })

  it("opens nothing more in a run that is on when the gate is closed", async () => {
    gate.isOpen = true
    const desk = await setUp("real")
    desk.show(A, 80, 81)
    desk.trader("a")
    await desk.arm(ENTRIES_BY_CHANGE)
    await desk.until(async () => {
      expect(await desk.status()).toMatchObject({ state: "running" })
    })
    gate.isOpen = false
    await desk.until(async () => {
      const status = await desk.status()
      expect(status?.state).toBe("halted")
      expect(status?.note).toMatch(/trades on paper only/)
    })
  })
})
