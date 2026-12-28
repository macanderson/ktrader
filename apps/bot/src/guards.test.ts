/**
 * What must never happen, whatever else does: an order for real money, an
 * order sent twice, two traders at once, a signal lost or logged twice, a log
 * that was changed without anyone noticing, and trading on books that cannot
 * be read.
 */
import type { BotControl, RunMode } from "@ktrader/core"
import { CONTRACT, LONGEST_ARM_MS, SIGNAL_GENESIS } from "@ktrader/core"
import { openAccount } from "@ktrader/core/risk/account"
import { openOrders } from "@ktrader/core/risk/order-machine"
import type { DocumentStore } from "@ktrader/db"
import {
  checkSignalLog,
  clearBotOrder,
  readBotControl,
  readBotState,
} from "@ktrader/db"
import { describe, expect, it } from "vitest"

import { bench, frozen, market, OPEN, OWNER, ruleWith } from "./testing/bench"
import type { Bench } from "./testing/bench"
import type { TraderOptions } from "./trader"
import { venueOpener } from "./venues"

const TICKER = "TEST-1"
const HOUR = 3_600_000
/** Buys one YES contract at the price on offer and holds it to the result. */
const TAKE = ruleWith()
/** Bids one cent above the best bid and waits there for up to five minutes. */
const WAIT = ruleWith({
  order: { kind: "wait", offset: 1, cancelAfter: 300, cancelOnMove: null },
})

const placed = (desk: Bench): string[] =>
  desk.trail
    .filter((step) => step.startsWith("place "))
    .map((step) => step.slice(6))

/** A bot as `main.ts` builds it, with the real way to open a place to trade. `asked` lists what it asked for, `opened` what it got. */
function realBot(desk: Bench, allowLive: boolean) {
  const switches = { allowLive, allowDemo: false }
  const asked: RunMode[] = []
  const opened: RunMode[] = []
  const open = venueOpener({ switches, holder: "a", demoKey: null })
  const options: Partial<TraderOptions> = {
    switches,
    open(mode, account, now) {
      asked.push(mode)
      const venue = open(mode, account, now)
      opened.push(venue.gateway.mode)
      const place = venue.gateway.place.bind(venue.gateway)
      venue.gateway.place = (request) => {
        desk.trail.push(`place ${request.clientId}`)
        return place(request)
      }
      return venue
    },
  }
  return { trader: desk.trader("a", options), asked, opened }
}

/** An arm for real money that is as the rules want it: a frozen rule, and a permission of one hour given now. */
const liveArm = (desk: Bench): Partial<BotControl> => ({
  mode: "live",
  plan: frozen(TAKE),
  armedTs: desk.now,
  armedUntil: desk.now + HOUR,
})

describe("real money", () => {
  it("is refused without BOT_ALLOW_LIVE in the bot's own environment", async () => {
    const desk = bench()
    const { trader, asked } = realBot(desk, false)
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    await desk.arm(TAKE, liveArm(desk))
    await desk.run(20_000)
    expect(asked).not.toContain("live")
    expect(placed(desk)).toEqual([])
    expect(trader.state?.run).toBe(null)
    expect(trader.state?.ledger).toEqual({})
    expect(await desk.status()).toMatchObject({
      state: "off",
      runId: null,
      liveAllowed: false,
      note: "Real money is not allowed here. Set BOT_ALLOW_LIVE=true in the bot's environment.",
    })
  })

  it.each<[string, (desk: Bench) => Partial<BotControl>, string]>([
    [
      "that has run out",
      (desk) => ({ armedTs: desk.now - 2 * HOUR, armedUntil: desk.now - HOUR }),
      "The permission to trade has run out. Arm the bot again.",
    ],
    [
      "that was given for longer than a week",
      (desk) => ({
        armedTs: desk.now - HOUR,
        armedUntil: desk.now + 7 * 24 * HOUR,
      }),
      "A permission for real money lasts 7 days at most. Arm the bot again.",
    ],
    [
      "that is dated in the future",
      (desk) => ({ armedTs: desk.now + HOUR, armedUntil: desk.now + 2 * HOUR }),
      "The permission is dated in the future. Arm the bot again.",
    ],
    [
      "that was never given",
      () => ({ armedTs: 0, armedUntil: 0 }),
      "The permission to trade has run out. Arm the bot again.",
    ],
  ])("is refused with the switch but an arm %s", async (_name, arm, note) => {
    const desk = bench()
    const { trader, asked } = realBot(desk, true)
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    await desk.arm(TAKE, { ...liveArm(desk), ...arm(desk) })
    await desk.run(20_000)
    expect(asked).not.toContain("live")
    expect(placed(desk)).toEqual([])
    expect(trader.state?.run).toBe(null)
    expect(await desk.status()).toMatchObject({ state: "off", note })
  })

  it("is refused with the switch and a fresh arm when the rule is not frozen", async () => {
    const desk = bench()
    const { trader, asked } = realBot(desk, true)
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    await desk.arm(TAKE, {
      ...liveArm(desk),
      plan: { kind: "rule", rule: TAKE, counted: false, checksum: null },
    })
    await desk.run(20_000)
    expect(asked).not.toContain("live")
    expect(trader.state?.run).toBe(null)
    expect(await desk.status()).toMatchObject({
      state: "off",
      note: "Real money needs a frozen rule: a plan that counts, with its checksum.",
    })
  })

  it("is refused with an arm that is older than the end of the last run", async () => {
    const desk = bench()
    const { trader, asked } = realBot(desk, true)
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    // A paper run, armed for a month, is stopped by the owner.
    await desk.arm(TAKE, { armedUntil: desk.now + LONGEST_ARM_MS.paper })
    await desk.run(8_000)
    expect(trader.state?.run?.endedTs).toBe(null)
    await desk.control({ enabled: false })
    await desk.run(8_000)
    expect(trader.state?.run?.endedTs).not.toBe(null)
    // Switched to real money and on again, with the permission of before.
    await desk.control({ enabled: true, mode: "live", plan: frozen(TAKE) })
    await desk.run(20_000)
    expect(asked).toEqual(["paper"])
    expect(placed(desk)).toHaveLength(1)
    expect(trader.state?.mode).toBe("paper")
    expect((await desk.status())?.state).toBe("off")
  })

  it("is not connected in this version, even with the switch, a frozen rule and a fresh arm", async () => {
    const desk = bench()
    const { trader, asked, opened } = realBot(desk, true)
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    await desk.arm(TAKE, liveArm(desk))
    await desk.run(60_000)
    // The bot asked for a place to trade with real money, and there is none.
    expect(asked).toContain("live")
    expect(opened).not.toContain("live")
    expect(placed(desk)).toEqual([])
    expect(trader.state?.run).toBe(null)
    expect(trader.state?.ledger).toEqual({})
    const note =
      "This version of the bot does not trade with real money. It trades on paper and on the demo exchange."
    expect(await desk.status()).toMatchObject({
      state: "starting",
      runId: null,
      note,
      problem: note,
      openOrders: [],
      positions: [],
    })
  })

  it("never comes from the demo switch", () => {
    const desk = bench()
    const switches = { allowLive: false, allowDemo: true }
    const open = venueOpener({ switches, holder: "a", demoKey: null })
    expect(() => open("live", openAccount(0), desk.now)).toThrow(
      "does not trade with real money"
    )
    expect(() => open("demo", openAccount(0), desk.now)).toThrow(
      "KALSHI_DEMO_API_KEY_ID"
    )
    const closed = venueOpener({
      switches: { allowLive: true, allowDemo: false },
      holder: "a",
      demoKey: null,
    })
    expect(() => closed("demo", openAccount(0), desk.now)).toThrow(
      "BOT_ALLOW_DEMO=true"
    )
    expect(() => closed("live", openAccount(0), desk.now)).toThrow(
      "does not trade with real money"
    )
  })
})

describe("the demo exchange", () => {
  it("is refused without BOT_ALLOW_DEMO in the bot's own environment", async () => {
    const desk = bench()
    const { trader, asked } = realBot(desk, false)
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    await desk.arm(TAKE, { mode: "demo" })
    await desk.run(20_000)
    expect(asked).not.toContain("demo")
    expect(placed(desk)).toEqual([])
    expect(trader.state?.run).toBe(null)
    expect(await desk.status()).toMatchObject({
      state: "off",
      note: "The demo exchange is not allowed here. Set BOT_ALLOW_DEMO=true in the bot's environment.",
    })
  })
})

describe("a restart on paper", () => {
  it("in the middle of an order reads it back and does not place it again", async () => {
    const desk = bench()
    const old = desk.trader("a")
    desk.list(market())
    desk.quote(TICKER, 48, 52)
    await desk.arm(WAIT)
    await desk.run(8_000)
    const [waiting] = openOrders(old.state?.ledger ?? {})
    expect(waiting).toMatchObject({ status: "resting", price: 4_900 })
    expect(placed(desk)).toEqual([waiting?.clientId])

    // The process is gone without a word. A new one waits until the lease has run out, and takes over.
    desk.kill(old)
    const next = desk.trader("b")
    desk.list(market())
    await desk.run(60_000)
    expect(next.isHolding).toBe(false)
    await desk.run(60_000)
    expect(next.isHolding).toBe(true)
    desk.quote(TICKER, 48, 52)
    await desk.run(8_000)
    // The paper exchange of the old process ended with it, and so did the order that waited there.
    expect(next.state?.ledger[waiting?.clientId ?? ""]?.order).toMatchObject({
      status: "canceled",
      filledQty: 0,
      error: "It ended with the process that had placed it.",
    })
    // The same run goes on. The rule's next order is a new one with a new id and a new line.
    expect(next.state?.run?.id).toBe(old.state?.run?.id)
    const ids = placed(desk)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids).toHaveLength(2)
    expect(ids.filter((id) => id === waiting?.clientId)).toHaveLength(1)
    const lines = (await desk.signals()).map(({ line }) => line)
    const signals = lines.flatMap((line) =>
      line.kind === "signal" && line.order ? [line.order.clientId] : []
    )
    expect(signals).toEqual(ids)
    expect(await desk.checkLog(next)).toMatchObject({ ok: true })
  })

  it("after a fill keeps the position and buys nothing more", async () => {
    const desk = bench()
    const old = desk.trader("a")
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    await desk.arm(TAKE)
    await desk.run(8_000)
    expect(old.state?.account.positions[TICKER]?.qty).toBe(CONTRACT)

    desk.kill(old)
    const next = desk.trader("b")
    desk.list(market())
    await desk.run(120_000)
    expect(next.isHolding).toBe(true)
    desk.quote(TICKER, 48, 50)
    await desk.run(20_000)
    expect(next.state?.account).toEqual(old.state?.account)
    expect(placed(desk)).toHaveLength(1)
    const lines = (await desk.signals()).map(({ line }) => line)
    expect(lines.filter(({ kind }) => kind === "signal")).toHaveLength(1)
    expect(lines.filter(({ kind }) => kind === "fill")).toHaveLength(1)
    expect(lines.filter(({ kind }) => kind === "run")).toHaveLength(1)
  })
})

describe("an order that nobody can find", () => {
  it("counts as open, holds the rule still, and ends the run after two minutes", async () => {
    const desk = bench()
    const open = venueOpener({
      switches: { allowLive: false, allowDemo: false },
      holder: "a",
      demoKey: null,
    })
    const asked: string[] = []
    // The order leaves, and no answer and no news ever comes back.
    const trader = desk.trader("a", {
      open(mode, account, now) {
        const venue = open(mode, account, now)
        venue.gateway.place = (request) => {
          asked.push(request.clientId)
          return new Promise(() => undefined)
        }
        return venue
      },
    })
    desk.list(market(), market({ ticker: "TEST-2" }))
    desk.quote(TICKER, 48, 50)
    await desk.arm(TAKE)
    await desk.run(8_000)
    expect(asked).toHaveLength(1)
    expect(openOrders(trader.state?.ledger ?? {})).toMatchObject([
      { status: "pending", qty: CONTRACT },
    ])

    // Fifteen seconds without an answer: nobody knows whether it exists.
    desk.quote(TICKER, 48, 50)
    await desk.run(20_000)
    const [lost] = openOrders(trader.state?.ledger ?? {})
    expect(lost).toMatchObject({ status: "unknown", filledQty: 0 })
    // It counts at its full size, at its limit of 51 cents with the fee, and the rule sends nothing else for that market.
    expect((await desk.status())?.atRisk).toBe(51 * CONTRACT * 100 + 17_500)
    expect(asked).toHaveLength(1)
    expect((await desk.status())?.state).toBe("running")

    // Two minutes after its last chance to trade, the bot stops and calls the owner.
    await desk.run(120_000)
    expect(trader.state?.run).toMatchObject({ stopReason: "unknown_order" })
    const status = await desk.status()
    expect(status).toMatchObject({
      state: "halted",
      stopReason: "unknown_order",
    })
    expect(status?.note).toContain("TEST-1")
    // The order stays in the books as open: only the owner can say what became of it.
    expect(status?.openOrders).toMatchObject([{ status: "unknown" }])
    desk.quote("TEST-2", 30, 40)
    await desk.run(20_000)
    expect(asked).toHaveLength(1)
    expect((await readBotControl(desk.store, OWNER)).control.enabled).toBe(
      false
    )
  })
})

describe("clearing an order that nobody can find", () => {
  const ordersOf = async (desk: Bench) => (await desk.status())?.openOrders

  /** Lets time pass with a fresh price every second. */
  async function trade(desk: Bench, ms: number): Promise<void> {
    for (let passed = 0; passed < ms; passed += 1_000) {
      desk.quote(TICKER, 48, 50)
      await desk.run(1_000)
    }
  }

  /** A bot whose orders get lost on the way while `line.isDown`. */
  function lossy() {
    const open = venueOpener({
      switches: { allowLive: false, allowDemo: false },
      holder: "a",
      demoKey: null,
    })
    const line = { isDown: true }
    const asked: string[] = []
    const options: Partial<TraderOptions> = {
      open(mode, account, now) {
        const venue = open(mode, account, now)
        const place = venue.gateway.place.bind(venue.gateway)
        venue.gateway.place = (request) => {
          asked.push(request.clientId)
          return line.isDown ? new Promise(() => undefined) : place(request)
        }
        return venue
      },
    }
    return { options, asked, line }
  }

  it("lets the bot be armed again, which it cannot be before", async () => {
    const desk = bench()
    const { options, asked, line } = lossy()
    const trader = desk.trader("a", options)
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    await desk.arm(TAKE)
    await trade(desk, 160_000)
    expect(trader.state?.run).toMatchObject({ stopReason: "unknown_order" })
    const [lost] = (await ordersOf(desk)) ?? []
    expect(lost).toMatchObject({ status: "unknown", clientId: asked[0] })
    line.isDown = false

    // Armed again with the order still in the books, the new run ends at once and sends nothing.
    await desk.arm(TAKE)
    await trade(desk, 8_000)
    expect(trader.state?.run).toMatchObject({ stopReason: "unknown_order" })
    expect(asked).toHaveLength(1)

    await clearBotOrder(desk.store, OWNER, desk.now, asked[0] ?? "")
    await trade(desk, 8_000)
    expect(await desk.status()).toMatchObject({ openOrders: [], atRisk: 0 })
    // Clearing sends nothing and starts nothing.
    expect(asked).toHaveLength(1)
    expect((await desk.status())?.state).toBe("halted")
    // It is in the signal log, in the chain, as the end of the order.
    const lines = (await desk.signals()).map((entry) => entry.line)
    const ends = lines.filter((one) => one.kind === "order")
    expect(ends).toMatchObject([
      { clientId: asked[0], status: "rejected", filledQty: 0 },
    ])
    expect(ends[0]?.error).toContain("The owner cleared it")
    expect(await desk.checkLog(trader)).toMatchObject({ ok: true })

    await desk.arm(TAKE)
    await trade(desk, 10_000)
    expect((await desk.status())?.state).toBe("running")
    expect(asked).toHaveLength(2)
    expect(asked[1]).not.toBe(asked[0])
    expect(Object.values(trader.state?.account.positions ?? {})).toMatchObject([
      { ticker: TICKER, qty: CONTRACT },
    ])
  })

  it("changes nothing while the run goes on, or for an order that is not lost", async () => {
    const desk = bench()
    const { options, asked } = lossy()
    const trader = desk.trader("a", options)
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    await desk.arm(TAKE)
    await trade(desk, 30_000)
    await clearBotOrder(desk.store, OWNER, desk.now, asked[0] ?? "")
    await clearBotOrder(desk.store, OWNER, desk.now, "no-such-order")
    await trade(desk, 10_000)
    // The exchange can still answer, so the order counts and the run goes on.
    expect((await desk.status())?.state).toBe("running")
    expect(await ordersOf(desk)).toMatchObject([{ status: "unknown" }])
    expect(trader.state?.ledger["no-such-order"]).toBe(undefined)
    // Once it is hopeless the run ends over it all the same. Only then is it cleared.
    await trade(desk, 120_000)
    expect(trader.state?.run).toMatchObject({ stopReason: "unknown_order" })
    expect(await ordersOf(desk)).toEqual([])
  })

  it("lets the next process start when the exchange cannot say what became of it", async () => {
    const desk = bench()
    const { options, asked, line } = lossy()
    const old = desk.trader("a", options)
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    await desk.arm(TAKE)
    await trade(desk, 20_000)
    expect(await ordersOf(desk)).toMatchObject([{ status: "unknown" }])
    desk.kill(old)
    line.isDown = false

    const next = desk.trader("b", {
      open(mode, account, now) {
        const venue = options.open?.(mode, account, now)
        if (!venue) throw new Error("There is no place to trade.")
        const start = venue.gateway.start.bind(venue.gateway)
        // As at a real exchange: it does not start before it knows about every open order.
        venue.gateway.start = (unsettled) =>
          unsettled?.length
            ? Promise.reject(new Error("Nobody knows about an earlier order."))
            : start()
        return venue
      },
    })
    desk.list(market())
    await trade(desk, 160_000)
    expect(next.isHolding).toBe(true)
    expect(next.state?.run).toMatchObject({ stopReason: "unknown_order" })
    await clearBotOrder(desk.store, OWNER, desk.now, asked[0] ?? "")
    await trade(desk, 40_000)
    await desk.arm(TAKE)
    await trade(desk, 10_000)
    expect((await desk.status())?.state).toBe("running")
    expect(await ordersOf(desk)).toEqual([])
    expect(asked).toHaveLength(2)
  })
})

describe("a shift handover", () => {
  it("leaves exactly one trader at a time, no order twice, and every signal once", async () => {
    const desk = bench()
    const old = desk.trader("a")
    desk.list(market(), market({ ticker: "TEST-2" }))
    desk.quote(TICKER, 48, 52)
    await desk.arm(WAIT)
    await desk.run(8_000)
    expect(openOrders(old.state?.ledger ?? {})).toHaveLength(1)

    // The next shift starts while the old one still trades. It waits.
    const next = desk.trader("b")
    desk.list(market(), market({ ticker: "TEST-2" }))
    desk.quote(TICKER, 48, 52)
    const holders: string[] = []
    const step = async (ms: number): Promise<void> => {
      for (let passed = 0; passed < ms; passed += 500) {
        await desk.run(500)
        const holding = [old, next].filter((trader) => trader.isHolding)
        expect(holding.length).toBeLessThanOrEqual(1)
        const state = await readBotState(desk.store, OWNER)
        holders.push(state.saved?.lease.holder ?? "")
      }
    }
    await step(10_000)
    expect(old.isHolding).toBe(true)
    expect(next.isHolding).toBe(false)
    const before = placed(desk)

    // A second market gets a price at the very moment the old shift is told to leave.
    old.leave()
    desk.quote("TEST-2", 30, 40)
    for (let steps = 0; steps < 60 && !old.isGone; steps++) await step(500)
    expect(old.isGone).toBe(true)
    // The old shift took its order off before it let go, and placed none after it was told to leave.
    expect(placed(desk)).toEqual(before)
    expect(Object.values(old.state?.ledger ?? {})).toMatchObject([
      { order: { status: "canceled", filledQty: 0 } },
    ])
    expect(desk.gateways[0]?.problem).not.toBe(null)
    await step(10_000)
    expect(next.isHolding).toBe(true)
    // The lease went from one to the other once, and never back.
    const changes = holders.filter((holder, at) => holder !== holders[at - 1])
    expect(changes).toEqual(["a", "b"])

    // The new shift goes on with the same run and places the orders the rule wants now.
    desk.quote(TICKER, 48, 52)
    desk.quote("TEST-2", 30, 40)
    await step(10_000)
    expect(next.state?.run?.id).toBe(old.state?.run?.id)
    const ids = placed(desk)
    expect(ids.length).toBeGreaterThan(before.length)
    expect(new Set(ids).size).toBe(ids.length)
    const lines = (await desk.signals()).map(({ line }) => line)
    const signals = lines.flatMap((line) =>
      line.kind === "signal" && line.order ? [line.order.clientId] : []
    )
    // Every order has its line, once, and there is no line without an order.
    expect(signals).toEqual(ids)
    // Each one left after it was saved and after its line was in the log.
    expect(desk.sends.every(({ saved, logged }) => saved && logged)).toBe(true)
    expect(lines.filter(({ kind }) => kind === "run")).toHaveLength(1)
    const seqs = (await desk.signals()).map(({ seq }) => seq)
    expect(seqs).toEqual(seqs.map((_, at) => at + 1))
    expect(await desk.checkLog(next)).toMatchObject({ ok: true })
    // Every order that the new shift placed is on the new shift's exchange, none on the old one's.
    const [, second] = desk.gateways
    const open = await second?.openOrders()
    expect(open?.map(({ clientId }) => clientId).sort()).toEqual(
      openOrders(next.state?.ledger ?? {})
        .map(({ clientId }) => clientId)
        .sort()
    )
  })

  it("stops a process that slept through its lease, before it can send anything", async () => {
    const desk = bench()
    const old = desk.trader("a")
    desk.list(market(), market({ ticker: "TEST-2" }))
    desk.quote(TICKER, 48, 52)
    await desk.arm(WAIT)
    await desk.run(8_000)
    expect(openOrders(old.state?.ledger ?? {})).toHaveLength(1)
    expect(desk.gateways[0]?.problem).toBe(null)

    // It hangs for two minutes. Its lease runs out, and another process takes over.
    desk.kill(old)
    const next = desk.trader("b")
    desk.list(market(), market({ ticker: "TEST-2" }))
    await desk.run(120_000)
    expect(next.isHolding).toBe(true)
    const sent = desk.sends.length

    // It wakes up, still sure that it trades, with a price in front of it that its rule would buy.
    expect(old.isHolding).toBe(true)
    const quote = {
      ticker: "TEST-2",
      ts: desk.now,
      bid: 3_000,
      bidQty: 10_000,
      ask: 3_400,
      askQty: 10_000,
      last: null,
    }
    old.hear({ type: "quotes", quotes: [quote] }, desk.now)
    await old.look(desk.now)
    await old.look(desk.now + 500)
    // Its save is refused, because the books are no longer its own. It sends nothing and closes its gateway.
    expect(old.isHolding).toBe(false)
    expect(old.state).toBe(null)
    expect(desk.sends).toHaveLength(sent)
    expect(desk.gateways[0]?.problem).toBe("The gateway is not running.")
    const stored = await readBotState(desk.store, OWNER)
    expect(stored.saved?.lease.holder).toBe("b")
    expect(stored.saved?.ledger).toEqual(next.state?.ledger)
  })

  it("ends a shift after its time, and the next one starts where it stopped", async () => {
    const desk = bench()
    const old = desk.trader("a", { shiftEndsTs: desk.now + 20_000 })
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    await desk.arm(TAKE)
    await desk.run(10_000)
    expect(await desk.status()).toMatchObject({
      state: "running",
      shift: { holder: "a", endsTs: OPEN + 80_000 },
    })
    const next = desk.trader("b")
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    await desk.run(30_000)
    expect(old.isGone).toBe(true)
    expect(next.isHolding).toBe(true)
    expect(next.state?.account).toEqual(old.state?.account)
    expect(placed(desk)).toHaveLength(1)
    expect(await desk.status()).toMatchObject({
      state: "running",
      runId: old.state?.run?.id,
      shift: { holder: "b", endsTs: null },
      positions: [{ ticker: TICKER, qty: CONTRACT }],
    })
  })
})

/** Rewrites the stored signal log as text. */
async function rewrite(
  store: DocumentStore,
  change: (lines: string[]) => string[]
): Promise<void> {
  const { documents } = await store.list("bot/owner/signals/", null)
  const [first] = documents
  if (!first) throw new Error("There is no signal log.")
  const found = await store.read(first.name)
  if (!found) throw new Error("There is no signal log.")
  const lines = new TextDecoder().decode(found.body).trimEnd().split("\n")
  const text = `${change(lines).join("\n")}\n`
  await store.compareAndSwap(
    first.name,
    new TextEncoder().encode(text),
    found.etag
  )
}

/** A day with a trade in it, so that the log has something to change. */
async function tradedDay() {
  const desk = bench()
  const trader = desk.trader("a")
  desk.list(market())
  desk.quote(TICKER, 48, 50)
  await desk.arm(TAKE)
  await desk.run(8_000)
  const entries = await desk.signals()
  expect(entries.map(({ line }) => line.kind)).toEqual([
    "run",
    "signal",
    "fill",
    "order",
  ])
  expect(await desk.checkLog(trader)).toMatchObject({ ok: true, count: 4 })
  return { desk, trader, entries }
}

describe("the signal log", () => {
  it("is a chain: every line holds the hash of the one before it", async () => {
    const { entries } = await tradedDay()
    expect(entries[0]?.prev).toBe(SIGNAL_GENESIS)
    for (const [at, entry] of entries.entries()) {
      expect(entry.seq).toBe(at + 1)
      if (at > 0) expect(entry.prev).toBe(entries[at - 1]?.hash)
    }
  })

  it.each<[string, (lines: string[]) => string[], number | null]>([
    [
      "a price in a line was changed",
      (lines) =>
        lines.map((line, at) =>
          at === 1 ? line.replace('"price":5000', '"price":4000') : line
        ),
      2,
    ],
    [
      "a line in the middle was removed",
      (lines) => lines.filter((_, at) => at !== 2),
      3,
    ],
    // Nothing in what is left is wrong: it is the head in the bot's status that tells.
    ["the last line was removed", (lines) => lines.slice(0, -1), null],
    [
      "two lines changed places",
      (lines) => [
        lines[0] ?? "",
        lines[2] ?? "",
        lines[1] ?? "",
        lines[3] ?? "",
      ],
      2,
    ],
    ["a line was added twice", (lines) => [...lines, lines[3] ?? ""], 5],
  ])("is found out when %s", async (_name, change, at) => {
    const { desk, trader } = await tradedDay()
    await rewrite(desk.store, change)
    const check = await desk.checkLog(trader)
    expect(check.ok).toBe(false)
    expect(check.at).toBe(at)
    expect(check.problem).not.toBe(null)
  })

  it("is found out when the whole end was cut off and the chain still fits", async () => {
    const { desk, trader } = await tradedDay()
    await rewrite(desk.store, (lines) => lines.slice(0, 2))
    // The chain of what is left is whole. Only the head that the bot has in its status tells.
    expect(await checkSignalLog(desk.store, OWNER)).toMatchObject({
      ok: true,
      count: 2,
    })
    const check = await desk.checkLog(trader)
    expect(check.ok).toBe(false)
  })

  it("stops the run when the log was changed under the bot, sells, and begins a new log", async () => {
    const { desk, trader, entries } = await tradedDay()
    await desk.control({ flattenOnStop: true })
    await rewrite(desk.store, (lines) => lines.slice(0, -1))
    // A minute after the signal the bot adds the price of that moment. The line does not follow what is there.
    desk.quote(TICKER, 49, 51)
    await desk.run(70_000)
    expect(trader.state?.run).toMatchObject({ stopReason: "too_many_errors" })
    expect(trader.state?.run?.note).toContain(
      "The signal log already has another line"
    )
    expect((await desk.status())?.state).toBe("halted")
    desk.quote(TICKER, 49, 51)
    await desk.run(8_000)
    // What was held is sold, whatever became of the log.
    expect((await desk.status())?.positions).toEqual([])
    expect(desk.sends.at(-1)?.reduceOnly).toBe(true)
    // The same arm does not start another run.
    await desk.run(20_000)
    expect(desk.sends).toHaveLength(2)

    // The old lines are kept as they were found, and the new log says where the old one ended.
    const { documents } = await desk.store.list("bot/owner/", null)
    const kept = documents.filter(({ name }) => /\/signals-\d+\//.test(name))
    expect(kept).toHaveLength(1)
    const old = await desk.store.read(kept[0]?.name ?? "")
    expect(new TextDecoder().decode(old?.body).trim().split("\n")).toEqual(
      entries.slice(0, -1).map((entry) => JSON.stringify(entry))
    )
    const lines = await desk.signals()
    const last = entries.at(-1)
    expect(lines.map(({ line }) => line.kind)).toEqual(["quote", "stop"])
    expect(lines[0]?.line).toMatchObject({
      signal: 0,
      oldSignal: 2,
      previous: { seq: last?.seq, hash: last?.hash },
    })
    expect(await desk.checkLog(trader)).toMatchObject({ ok: true })

    // And the owner can arm it again.
    await desk.arm(TAKE)
    desk.list(market(), market({ ticker: "TEST-2" }))
    // The commands are read every five seconds, and a price that old is too old.
    await desk.run(6_000)
    desk.quote("TEST-2", 48, 50)
    await desk.run(4_000)
    expect((await desk.status())?.state).toBe("running")
    expect(desk.sends).toHaveLength(3)
    expect(desk.sends.at(-1)?.logged).toBe(true)
    expect(await desk.checkLog(trader)).toMatchObject({ ok: true })
  })

  it("has each signal before the result of its market is known", async () => {
    const desk = bench()
    const trader = desk.trader("a")
    const spec = market()
    desk.list(spec)
    desk.quote(TICKER, 48, 50)
    await desk.arm(TAKE)
    await desk.run(8_000)
    // The line is in the store, and the result is not known to anyone yet.
    const early = await desk.signals()
    const signal = early.find(({ line }) => line.kind === "signal")
    expect(signal?.line.ts).toBeLessThan(spec.closeTs)
    expect(trader.state?.results).toEqual({})
    expect(trader.state?.account.results).toEqual({})
    const sentAt = desk.trail.findIndex((step) => step.startsWith("place"))
    expect(desk.trail.slice(0, sentAt)).toContain("log")

    // The result comes. What the log says about the signal is what it said before.
    desk.feed({
      type: "markets",
      markets: [{ ...spec, status: "determined", result: "yes" }],
    })
    await desk.run(8_000)
    expect(trader.state?.account.results[TICKER]).toBe("yes")
    const late = await desk.signals()
    expect(late.slice(0, early.length)).toEqual(early)
    // Whatever was written after the result hangs on the chain behind the signal.
    expect(late.length).toBeGreaterThanOrEqual(early.length)
    expect(await desk.checkLog(trader)).toMatchObject({ ok: true })
  })

  it("has no signal for a market whose result is known", async () => {
    const desk = bench()
    const trader = desk.trader("a")
    desk.list(market({ status: "determined", result: "yes" }))
    desk.quote(TICKER, 48, 50)
    await desk.arm(TAKE)
    await desk.run(20_000)
    expect(placed(desk)).toEqual([])
    expect(trader.state?.ledger).toEqual({})
    const lines = (await desk.signals()).map(({ line }) => line)
    expect(lines.filter(({ kind }) => kind === "signal")).toEqual([])
  })
})

describe("books that cannot be read", () => {
  it.each<
    [string, (saved: Record<string, Record<string, unknown>>) => void, string]
  >([
    [
      "settled",
      (saved) => delete saved.account?.settled,
      'The saved books have no "settled".',
    ],
    [
      "peak",
      (saved) => delete saved.account?.peak,
      'The saved books have no "peak".',
    ],
  ])("without %s are refused, in plain words", async (_name, damage, words) => {
    const desk = bench()
    const old = desk.trader("a")
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    await desk.arm(TAKE)
    await desk.run(8_000)
    expect(old.state?.account.positions[TICKER]?.qty).toBe(CONTRACT)
    await damageState(desk.store, damage)

    desk.kill(old)
    const said: string[] = []
    const next = desk.trader("b", {
      log: (_level, message) => {
        said.push(message)
      },
    })
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    await desk.run(120_000)
    expect(next.isHolding).toBe(false)
    expect(next.state).toBe(null)
    expect(placed(desk)).toHaveLength(1)
    expect(said.join("\n")).toContain(words)
    expect(said.join("\n")).toContain(
      "The bot does not trade on books it cannot read."
    )
    const status = await desk.status()
    expect(status).toMatchObject({ state: "halted", shift: { holder: "b" } })
    expect(status?.problem).toContain(words)
  })

  it.each<[string, string]>([
    ["booked", 'A saved order has no "booked".'],
    ["mayHaveClosed", 'A saved order has no "mayHaveClosed".'],
  ])(
    "with an order without %s are refused, in plain words",
    async (field, words) => {
      const desk = bench()
      const old = desk.trader("a")
      desk.list(market())
      desk.quote(TICKER, 48, 52)
      await desk.arm(WAIT)
      await desk.run(8_000)
      expect(openOrders(old.state?.ledger ?? {})).toHaveLength(1)
      await damageState(desk.store, (saved) => {
        for (const tracked of Object.values(saved.ledger ?? {}))
          delete (tracked as Record<string, unknown>)[field]
      })

      desk.kill(old)
      const next = desk.trader("b")
      desk.list(market())
      desk.quote(TICKER, 48, 52)
      await desk.run(120_000)
      expect(next.isHolding).toBe(false)
      expect(placed(desk)).toHaveLength(1)
      const status = await desk.status()
      expect(status?.state).toBe("halted")
      expect(status?.problem).toContain(words)
      expect(status?.problem).toContain(
        "The bot does not trade on books it cannot read."
      )
    }
  )
})

async function damageState(
  store: DocumentStore,
  damage: (saved: Record<string, Record<string, unknown>>) => void
): Promise<void> {
  const name = "bot/owner/state.json"
  const found = await store.read(name)
  if (!found) throw new Error("There is no saved state.")
  const saved = JSON.parse(new TextDecoder().decode(found.body)) as Record<
    string,
    Record<string, unknown>
  >
  damage(saved)
  await store.compareAndSwap(
    name,
    new TextEncoder().encode(JSON.stringify(saved)),
    found.etag
  )
}
