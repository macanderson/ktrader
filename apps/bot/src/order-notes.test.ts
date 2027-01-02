/**
 * The notes of orders, in these parts:
 *
 * 1. the place in the line of an order that waits at the exchange, by a clock that a test moves
 * 2. that nothing of it holds up an order, a cancel or the take after a bid
 * 3. orders on paper
 */
import type {
  LiveEvent,
  Order,
  OrderRequest,
  OrderStatus,
  QueueAnswer,
} from "@ktrader/core"
import { CONTRACT, DOLLAR } from "@ktrader/core"
import type { OrderNote } from "@ktrader/core/records/study-log"
import { openAccount } from "@ktrader/core/risk/account"
import { KalshiGateway } from "@ktrader/kalshi/gateway"
import { StepClock } from "@ktrader/kalshi/testing/step-clock"
import { systemClock } from "@ktrader/live/clock"
import { afterEach, describe, expect, it } from "vitest"

import { END_AFTER_MS, NO_ANSWER_MS, OrderNotes } from "./order-notes"
import { OrderTimes } from "./order-times"
import { createPaperGateway, PAPER_DELAY_MS } from "./paper-gateway"
import { bench, market, OPEN, ruleWith } from "./testing/bench"
import {
  A,
  CREATE,
  GATEWAY_TIMING,
  later,
  setUp,
  stopAll,
} from "./testing/exchange-desk"
import type { TraderOptions } from "./trader"

afterEach(stopAll)

const START = OPEN + 60_000
const said = (position: string): QueueAnswer => ({
  ...{ position, error: null, reach: "answered", isLimited: false },
})
const bid: OrderRequest = {
  ...{ clientId: "mrun1-m-1", ticker: "TEST-1", book: "bid", price: 4_800 },
  ...{ qty: 500, tif: "gtc", postOnly: true, reduceOnly: false },
  ...{ expiresTs: START + 5_000, reason: "test" },
}
const bookOf = (ts: number, qty: number, seq: number): LiveEvent => ({
  type: "book",
  book: {
    ...{ ticker: "TEST-1", ts, seq },
    bids: [{ price: 4_800, qty }],
    asks: [{ price: 5_000, qty: 700 }],
  },
})

/** A gateway whose exchange does what a test says, and the notes of its orders. */
function following(queuePositionOf: (orderId: string) => Promise<QueueAnswer>) {
  const step = new StepClock(START)
  const notes: OrderNote[] = []
  const calls: string[] = []
  const listeners: ((order: Order) => void)[] = []
  const answers: ((order: Order) => void)[] = []
  const asked: number[] = []
  const log = new OrderNotes({
    clock: { now: step.now, ...step.timers },
    momentsOf: () => null,
  })
  const gateway: Parameters<OrderNotes["follow"]>[1] = {
    mode: "live",
    place: ({ clientId }) => {
      calls.push(`place ${clientId}`)
      return new Promise((answer) => answers.push(answer))
    },
    onOrder: (listener) => {
      listeners.push(listener)
      return () => undefined
    },
    queuePositionOf: (orderId) => {
      asked.push(step.now() - START)
      return queuePositionOf(orderId)
    },
  }
  log.follow("real", gateway, (note) => notes.push(note))
  /** The exchange's stream says how the order is. */
  const tell = (status: OrderStatus, filledQty = 0): void => {
    const order: Order = {
      ...{ ...bid, orderId: "K-1", status, filledQty, avgPrice: null },
      ...{ fees: 0, createdTs: START, updatedTs: step.now(), error: null },
    }
    for (const listener of listeners) listener(order)
  }
  const goTo = async (ms: number): Promise<void> => {
    while (step.now() < START + ms) {
      step.runUntil(Math.min(step.now() + 10, START + ms))
      await Promise.resolve()
      await Promise.resolve()
    }
  }
  return { step, log, gateway, notes, asked, calls, answers, tell, goTo }
}

describe("the place in the line of an order that waits", () => {
  it("is read when the order is accepted, twice a second while it waits, and once more at its end", async () => {
    let ahead = 30
    const desk = following(() => Promise.resolve(said(`${(ahead -= 2)}.00`)))
    desk.log.hear(bookOf(START - 90, 2_800, 11), START - 60)
    void desk.gateway.place(bid)
    await desk.goTo(80)
    desk.tell("resting")
    await desk.goTo(100)
    desk.log.hear(bookOf(START + 95, 3_300, 12), START + 110)
    await desk.goTo(3_000)
    desk.tell("resting", 200)
    await desk.goTo(5_000)
    desk.tell("canceled", 200)
    await desk.goTo(6_000)

    expect(desk.notes).toHaveLength(1)
    const [note] = desk.notes
    expect(note).toMatchObject({
      ...{ kind: "order", ts: START, mode: "live", clientId: bid.clientId },
      ...{ orderId: "K-1", ticker: "TEST-1", book: "bid", price: 4_800 },
      ...{ qty: 500, status: "canceled", filledQty: 200 },
      ...{ acceptedTs: START + 80, overTs: START + 5_000 },
      before: {
        ...{ heardTs: START - 60, ts: START - 90, seq: 11, qty: 2_800 },
        ...{ bid: 4_800, bidQty: 2_800, ask: 5_000, askQty: 700 },
      },
      accepted: { heardTs: START + 110, ts: START + 95, seq: 12, qty: 3_300 },
    })
    expect(note).not.toHaveProperty("paper")
    const queue = note?.queue ?? []
    expect(queue.map(({ phase }) => phase)).toEqual([
      "first",
      ...Array<string>(9).fill("waiting"),
      "end",
    ])
    expect(desk.asked).toEqual([
      80,
      580,
      1_080,
      1_580,
      2_080,
      2_580,
      3_080,
      3_580,
      4_080,
      4_580,
      5_000 + END_AFTER_MS,
    ])
    expect(queue[0]).toMatchObject({
      ...{ askedTs: START + 80, position: "28.00", unit: "contracts" },
      ...{ error: null, remainingQty: 500, book: { seq: 11 } },
    })
    expect(queue[1]).toMatchObject({ position: "26.00", book: { seq: 12 } })
    expect(queue.at(-1)).toMatchObject({
      ...{ position: "8.00", remainingQty: 300 },
    })
  })

  it("is missing and not zero when the order filled before the first question, and is asked for at the end", async () => {
    const desk = following(() => Promise.resolve(said("0.00")))
    void desk.gateway.place(bid)
    await desk.goTo(80)
    desk.tell("resting")
    desk.tell("filled", 500)
    await desk.goTo(1_000)
    expect(desk.asked).toEqual([80 + END_AFTER_MS])
    const first = {
      ...{ phase: "first", askedTs: null, answeredTs: null, position: null },
      error: "The order was over before the first question.",
    }
    const end = { phase: "end", position: "0.00", error: null }
    expect(desk.notes[0]?.queue).toMatchObject([first, end])
    // The stream can say that it is filled and never that it waited.
    const other = following(() => Promise.resolve(said("0.00")))
    void other.gateway.place(bid)
    other.tell("filled", 500)
    await other.goTo(1_000)
    expect(other.notes[0]).toMatchObject({
      ...{ acceptedTs: null, queue: [first, end] },
    })
  })

  it("is missing with the reason when the exchange has none, and is asked for again", async () => {
    const answers = [
      () => Promise.resolve({ ...said(""), position: null, error: "500" }),
      () => Promise.reject(new Error("No way.")),
      () => {
        throw new Error("Broken.")
      },
    ]
    const desk = following(
      () => answers.shift()?.() ?? Promise.resolve(said("3.00"))
    )
    void desk.gateway.place(bid)
    desk.tell("resting")
    await desk.goTo(1_700)
    desk.tell("canceled")
    await desk.goTo(3_000)
    const said3 = { position: "3.00", error: null }
    expect(desk.notes[0]?.queue).toMatchObject([
      { position: null, error: "500" },
      { position: null, error: "Error: No way." },
      { position: null, error: "Error: Broken." },
      said3,
      said3,
    ])
  })

  it("is asked for once at a time while the exchange is slow, and given up when it never answers", async () => {
    const slow = following(
      () =>
        new Promise((answer) => {
          slow.step.timers.after(1_200, () => answer(said("7.00")))
        })
    )
    void slow.gateway.place(bid)
    slow.tell("resting")
    await slow.goTo(3_000)
    // Over while a question is out: the last one waits for its answer.
    slow.tell("filled", 500)
    await slow.goTo(8_000)
    expect(slow.asked).toHaveLength(4)
    const [first, second] = slow.asked
    expect((second ?? 0) - (first ?? 0)).toBeGreaterThanOrEqual(1_200)
    expect(slow.notes[0]?.queue?.map(({ phase }) => phase)).toEqual([
      ...["first", "waiting", "waiting", "end"],
    ])

    const silent = following(() => new Promise(() => undefined))
    void silent.gateway.place(bid)
    silent.tell("resting")
    await silent.goTo(1_000)
    silent.tell("canceled")
    await silent.goTo(1_000 + 2 * NO_ANSWER_MS)
    const nothing = {
      ...{ answeredTs: null, position: null },
      error: "There was no answer in time.",
    }
    expect(silent.notes[0]?.queue).toMatchObject([nothing, nothing])
  })

  it("has a time of an answer only when one came, and keeps its pace when nothing was sent", async () => {
    const reaches = (["sent", "kept", "answered"] as const).map(
      (reach): QueueAnswer => ({
        ...{ position: null, error: reach, reach, isLimited: false },
      })
    )
    const desk = following(() =>
      Promise.resolve(reaches.shift() ?? said("3.00"))
    )
    void desk.gateway.place(bid)
    desk.tell("resting")
    await desk.goTo(1_700)
    desk.tell("canceled")
    await desk.goTo(3_000)
    expect(desk.asked).toEqual([0, 500, 1_000, 1_500, 1_700 + END_AFTER_MS])
    const ts = expect.any(Number) as number
    expect(desk.notes[0]?.queue).toMatchObject([
      { error: "sent", askedTs: ts, answeredTs: null },
      { error: "kept", askedTs: null, answeredTs: null },
      { error: "answered", askedTs: ts, answeredTs: ts },
      { position: "3.00", askedTs: ts, answeredTs: ts },
      { position: "3.00", askedTs: ts, answeredTs: ts },
    ])
  })

  it("is asked for less often after the rate limit was near", async () => {
    const limited = "Not asked: the rate limit is near."
    const desk = following(() =>
      Promise.resolve(
        desk.asked.length === 1
          ? {
              ...{ position: null, error: limited },
              ...{ reach: "kept", isLimited: true },
            }
          : said("3.00")
      )
    )
    void desk.gateway.place(bid)
    desk.tell("resting")
    await desk.goTo(4_900)
    desk.tell("canceled")
    await desk.goTo(6_000)
    const [first, second, third] = desk.asked
    expect((second ?? 0) - (first ?? 0)).toBeGreaterThanOrEqual(2_000)
    expect((third ?? 0) - (second ?? 0)).toBe(500)
    expect(desk.notes[0]?.queue?.[0]).toMatchObject({
      ...{ askedTs: null, answeredTs: null, position: null, error: limited },
    })
  })

  it("has no note for an order that never left, and keeps what is known of one that is out when the process ends", async () => {
    const desk = following(() => Promise.resolve(said("3.00")))
    desk.gateway.reachOf = () => "kept"
    void desk.gateway.place(bid)
    desk.tell("rejected")
    await desk.goTo(1_000)
    expect(desk.notes).toEqual([])

    const other = following(() => Promise.resolve(said("3.00")))
    void other.gateway.place(bid)
    other.tell("resting")
    await other.goTo(700)
    other.log.close("another bot")
    expect(other.notes).toEqual([])
    other.tell("canceled")
    other.log.close("real")
    expect(other.notes).toMatchObject([{ status: "canceled" }])
    expect(other.notes[0]?.queue).toHaveLength(2)
    await other.goTo(5_000)
    expect(other.asked).toHaveLength(2)
  })
})

describe("the notes are never in the way", () => {
  it("of the moment an order leaves, whatever the questions do", async () => {
    const desk = following(() => {
      throw new Error("Broken.")
    })
    desk.log.hear(bookOf(START - 90, 2_800, 11), START - 60)
    const placed = desk.gateway.place(bid)
    // It went in the same call, with no turn of the loop in between.
    expect(desk.calls).toEqual([`place ${bid.clientId}`])
    const order = { ...bid, orderId: "K-1", status: "resting" } as Order
    desk.answers[0]?.(order)
    expect(await placed).toBe(order)
  })

  it("of a cancel and the next order at Kalshi while a question hangs there", async () => {
    const desk = await setUp()
    desk.show(A, 45, 47)
    const { exchange, clock } = desk
    const gateway = new KalshiGateway({
      ...{ mode: "demo", credentials: exchange.credentials, shard: 2 },
      ...{ hosts: exchange.hosts, timing: GATEWAY_TIMING, now: clock.now },
    })
    const notes: OrderNote[] = []
    const log = new OrderNotes({
      clock: { ...systemClock, now: clock.now },
      momentsOf: () => null,
    })
    log.follow("demo", gateway, (note) => notes.push(note))
    await gateway.start()
    try {
      const expiresTs = Math.floor(clock.now() / 1_000 + 10) * 1_000
      const waiting = { ...bid, ticker: A, price: 4_500, expiresTs }
      const QUEUE = "GET /portfolio/orders/"
      const { arrived, release } = exchange.hold(QUEUE, "answer")
      const order = await gateway.place(waiting)
      expect(order).toMatchObject({ status: "resting", error: null })
      await arrived
      // The question is out and is not answered until the end of this test.
      await gateway.cancel(order)
      const take: OrderRequest = {
        ...{ ...waiting, clientId: "mrun1-m-2", price: 4_700 },
        ...{ postOnly: false },
      }
      const taken = await gateway.place(take)
      expect(taken).toMatchObject({ status: "filled", filledQty: 500 })
      const calls = exchange.requests.map(({ call }) => call)
      expect(calls.filter((call) => call === CREATE)).toHaveLength(2)
      expect(calls.filter((call) => call.startsWith(QUEUE))).toHaveLength(1)
      expect(notes.filter(({ clientId }) => clientId === bid.clientId)).toEqual(
        []
      )
      release()
      for (let i = 0; i < 200 && notes.length < 2; i++) await later(10)
      const note = notes.find(({ clientId }) => clientId === bid.clientId)
      expect(note).toMatchObject({ mode: "demo", status: "canceled" })
      const position = { position: "5.00", error: null }
      expect(note?.queue).toMatchObject([
        { phase: "first", ...position },
        { phase: "end", ...position },
      ])
      // An order that got all it wanted at once was in no line.
      expect(
        notes.find(({ clientId }) => clientId === take.clientId)
      ).not.toHaveProperty("queue")
    } finally {
      await gateway.halt()
      gateway.stop()
    }
  })
})

describe("an order on paper", () => {
  const RULE = ruleWith({
    ...{ every: 60, maxEntries: 13 },
    entry: { kind: "edge", minEdge: 1, odds: "model" },
    order: { kind: "take", maxSlippage: 10, bidFirst: 5 },
  })
  /** Two minutes of a bot on paper that bids first and then takes what the bid left. */
  const traded = async (isNoted: boolean) => {
    const desk = bench()
    const notes: OrderNote[] = []
    const times = new OrderTimes(
      () => desk.now,
      () => undefined
    )
    const log = new OrderNotes({
      clock: {
        ...{ ...systemClock, now: () => desk.now },
        // The end of a note waits for time that the bench does not have.
        after: (_ms, run) => systemClock.after(0, run),
      },
      momentsOf: (clientId) => times.momentsOf(clientId),
    })
    const open: TraderOptions["open"] = (_mode, account, now) => {
      const gateway = createPaperGateway({
        ...{ account, id: "paper", now },
        ...(isNoted && { trace: (step) => log.hearPaper(step) }),
      })
      if (isNoted) {
        times.follow(gateway)
        log.follow("paper", gateway, (note) => notes.push(note))
      }
      return {
        gateway,
        hear: (event, ts) => gateway.hear(event, ts),
        advance: (ts) => gateway.advance(ts),
      }
    }
    const store = isNoted ? times.watch(desk.store) : desk.store
    const trader = desk.trader("a", {
      ...{ open, store },
      ...(isNoted && { orderClock: times }),
    })
    desk.list(market())
    desk.setOdds("TEST-1", 0.7)
    await desk.arm(RULE)
    for (let step = 0; step < 300; step++) {
      log.hear(bookOf(desk.now, 10_000, step), desk.now)
      desk.quote("TEST-1", 48, 50)
      if (step % 3 === 0)
        desk.feed({
          type: "prints",
          prints: [
            {
              ...{ id: `p${step}`, ticker: "TEST-1", ts: desk.now },
              ...{ price: 4_800, qty: 2_000, taker: "no", block: false },
            },
          ],
        })
      await desk.run(500)
      await later(1)
    }
    return { trader, notes, signals: await desk.signals() }
  }

  it("says when it would have left and arrived, what that assumes, and how the line moved, and has no time of an exchange", async () => {
    const { notes } = await traded(true)
    const waited = notes.find(({ postOnly }) => postOnly)
    const { paper, times } = waited ?? {}
    expect(waited).toMatchObject({ mode: "paper", before: { from: "book" } })
    expect(waited).not.toHaveProperty("queue")
    expect(times).not.toHaveProperty("exchangeTs")
    expect(times?.decidedTs).toEqual(expect.any(Number))
    expect(paper).toMatchObject({
      arrivesTs: (times?.sentTs ?? 0) + PAPER_DELAY_MS,
      delayMs: PAPER_DELAY_MS,
      delayFrom: expect.stringContaining("PAPER_DELAY_MS") as string,
      queueLeftOut: 0,
    })
    expect(paper?.arrival?.ts).toBeLessThanOrEqual(paper?.arrivesTs ?? 0)
    const [first, ...moves] = paper?.queue ?? []
    expect(first).toMatchObject({ by: "arrival", ahead: 100 * CONTRACT })
    expect(moves.length).toBeGreaterThan(0)
    expect(moves.every(({ by, print }) => (by === "trade") === !!print)).toBe(
      true
    )
    const take = notes.find(({ postOnly }) => !postOnly)
    expect(take?.paper?.fills).toMatchObject([{ maker: false, price: 5_000 }])
  })

  it("is played exactly as it is without notes", async () => {
    const [with_, without] = [await traded(true), await traded(false)]
    expect(with_.notes.length).toBeGreaterThan(2)
    const books = ({ trader }: typeof with_) => [
      trader.state?.account,
      Object.values(trader.state?.ledger ?? {}).map(({ order }) => order),
      trader.state?.rules,
    ]
    expect(books(with_)).toEqual(books(without))
  })
})

it("leaves a paper gateway's answers alone when a note fails", async () => {
  const log = new OrderNotes({
    clock: systemClock,
    momentsOf: () => {
      throw new Error("Broken.")
    },
  })
  const gateway = createPaperGateway({
    ...{ account: openAccount(100 * DOLLAR), id: "paper", now: START },
    trace: (step) => log.hearPaper(step),
  })
  log.follow("paper", gateway, () => {
    throw new Error("Broken.")
  })
  await gateway.start()
  const placed = gateway.place(bid)
  gateway.advance(START + PAPER_DELAY_MS)
  expect((await placed).status).toBe("rejected")
  log.close()
})
