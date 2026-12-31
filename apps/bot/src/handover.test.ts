/**
 * Shifts that a schedule starts, on days when the schedule is not kept.
 *
 * Every two minutes a shift of three minutes is due, so each one overlaps with
 * the next. Then things go wrong: a start comes late, comes twice at the same
 * moment, or does not come at all, and processes die without a word. All
 * processes look at the store at the same time, as they do on real machines.
 * The lease has its real times here. Whatever happens:
 *
 * 1. At most one process trades, and every order leaves under a lease of the
 *    process that sends it.
 * 2. The next process takes over within some seconds after a clean end, and
 *    within the lease's 90 seconds after a death.
 * 3. No order is sent twice, and none is lost: each was saved and logged
 *    before it left, and each has an end.
 * 4. It stays one run with one unbroken signal log, and the money adds up.
 *
 * The same holds for an update on a server, where the new version starts next
 * to the old one. What a bad line and a failing store do is in `sim.test.ts`.
 *
 * A few seeds run with every check. `SIM_SEEDS=500` runs more.
 */
import type { Fill, MarketSpec, Order } from "@ktrader/core"
import { PRICE_ONE } from "@ktrader/core"
import { openPositions } from "@ktrader/core/risk/account"
import { isOver, openOrders } from "@ktrader/core/risk/order-machine"
import { createRandom } from "@ktrader/core/testing/random"
import { readBotState, stopBot } from "@ktrader/db"
import { describe, expect, it } from "vitest"

import { bench, CASH, market, OPEN, OWNER, ruleWith } from "./testing/bench"
import type { Trader } from "./trader"

const SEEDS = Math.min(Number(process.env.SIM_SEEDS ?? 6), 500)
if (!Number.isInteger(SEEDS) || SEEDS < 1)
  throw new Error("SIM_SEEDS has to be a whole number of seeds, 1 or more.")

const SECOND = 1_000
const MINUTE = 60 * SECOND
const STEP = 500
const EVERY = 2 * MINUTE
const SHIFT = 3 * MINUTE
const WINDOW = 15 * MINUTE
/** From ten minutes into the first window to three minutes before the end of the second. */
const BEGIN = OPEN + 10 * MINUTE
const DAY = 17 * MINUTE

/** The lease, one try to take it, and the steps in which both are seen. */
const AFTER_A_DEATH = 90 * SECOND + 2 * SECOND + 2 * STEP
const AFTER_A_CLEAN_END = 2 * SECOND + 2 * STEP

/** Bids, sells what it got some seconds later, and starts over: there is nearly always an order under way. */
const BUSY = ruleWith({
  order: { kind: "wait", offset: 1, cancelAfter: 20, cancelOnMove: null },
  exit: { after: 15, targetStyle: "take" },
  maxEntries: 100,
})

interface Shift {
  name: string
  trader: Trader
  /** When it dies without a word. Null: it does not. */
  diesTs: number | null
}

function must(ok: boolean, what: string): asserts ok {
  if (!ok) throw new Error(what)
}

const newTally = () => ({
  shifts: 0,
  late: 0,
  double: 0,
  missed: 0,
  /** Deaths of the process that traded, and of one that waited. */
  deaths: 0,
  idleDeaths: 0,
  handovers: 0,
  rescues: 0,
  sent: 0,
  fills: 0,
})
type Tally = ReturnType<typeof newTally>

async function run(seed: number): Promise<Tally> {
  const random = createRandom(seed)
  const pick = (limit: number): number => Math.floor(random.uniform() * limit)
  const chance = (p: number): boolean => random.uniform() < p
  const tally = newTally()
  const desk = bench(BEGIN)

  /* The markets: two windows, one after the other, each with a result. */

  const windows = [0, 1].map((n) => ({
    spec: market({
      ticker: `TEST-${n + 1}`,
      openTs: OPEN + n * WINDOW,
      closeTs: OPEN + (n + 1) * WINDOW,
    }),
    result: chance(0.5) ? ("yes" as const) : ("no" as const),
  }))
  const specsNow = (): MarketSpec[] =>
    windows
      .filter(({ spec }) => desk.now >= spec.openTs)
      .map(({ spec, result }) =>
        desk.now >= spec.closeTs
          ? { ...spec, status: "settled", result, settledAt: 50_000 }
          : spec
      )

  /* The history, as the database would have it. */

  const orders = new Map<string, Order>()
  const fills = new Map<string, Fill>()

  /* The schedule: when each process starts, and whether it dies. */

  const starts: { ts: number; name: string; diesAfter: number | null }[] = []
  const begin = desk.now
  for (let n = 0; n * EVERY < DAY; n++) {
    if (n > 0 && chance(0.15)) {
      tally.missed++
      continue
    }
    const isLate = chance(0.3)
    if (isLate) tally.late++
    const ts = Math.min(
      begin + n * EVERY + (isLate ? (1 + pick(300)) * STEP : 0),
      begin + DAY - STEP
    )
    const isDouble = chance(0.3)
    if (isDouble) tally.double++
    for (const twin of isDouble ? ["a", "b"] : ["a"])
      starts.push({
        ts,
        name: `shift-${n}${twin}`,
        diesAfter: chance(0.5) ? (1 + pick(SHIFT / STEP)) * STEP : null,
      })
  }

  // A start can be so late that the next one overtakes it.
  starts.sort((a, b) => a.ts - b.ts)

  let alive: Shift[] = []
  const start = (
    name: string,
    lasts: number | null,
    diesAfter: number | null
  ): Shift => {
    const trader = desk.trader(name, {
      shiftEndsTs: lasts === null ? null : desk.now + lasts,
      // The end of the night comes sooner than a quarter of an hour.
      timing: { historyMs: 5_000 },
      saveHistory(history) {
        for (const order of history.orders ?? [])
          orders.set(order.clientId, order)
        for (const fill of history.fills ?? []) fills.set(fill.id, fill)
        return Promise.resolve()
      },
    })
    const shift = {
      name,
      trader,
      diesTs: diesAfter === null ? null : desk.now + diesAfter,
    }
    alive.push(shift)
    tally.shifts++
    return shift
  }

  /* One step, and what has to be true after it. */

  let middle = 50
  /** Who traded last, how that ended, and since when nobody did although somebody was there to. */
  let last: { name: string; isDead: boolean } | null = null
  let idleSince = desk.now

  async function step(): Promise<void> {
    while (starts[0] && starts[0].ts <= desk.now) {
      const { name, diesAfter } = starts[0]
      starts.shift()
      start(name, SHIFT, diesAfter)
    }
    desk.list(...specsNow())
    middle = Math.min(80, Math.max(20, middle + pick(5) - 2))
    for (const { ticker, status } of specsNow())
      if (status === "open") desk.quote(ticker, middle - 2, middle + 2)
    await desk.run(STEP, "at once")

    const holders = alive.filter(({ trader }) => trader.isHolding)
    must(
      holders.length <= 1,
      `${holders.map(({ name }) => name).join(" and ")} trade at the same time`
    )
    const [holder] = holders
    if (holder && holder.name !== last?.name) {
      if (last?.isDead) tally.rescues++
      else if (last) tally.handovers++
      last = { name: holder.name, isDead: false }
    }
    for (const shift of alive) {
      if (shift.trader.isGone) desk.kill(shift.trader)
      else if (shift.diesTs !== null && desk.now >= shift.diesTs) {
        desk.kill(shift.trader)
        if (shift === holder) {
          tally.deaths++
          last = { name: shift.name, isDead: true }
        } else tally.idleDeaths++
      } else continue
      alive = alive.filter((one) => one !== shift)
    }
    if (holder || alive.length === 0) idleSince = desk.now
    const most = last?.isDead ? AFTER_A_DEATH : AFTER_A_CLEAN_END
    must(
      desk.now - idleSince <= most,
      `nobody has traded for ${(desk.now - idleSince) / SECOND} seconds after ${last?.name ?? "the start"}`
    )
  }

  await desk.arm(BUSY)
  while (desk.now < begin + DAY) await step()

  // The evening: one process stays, the owner stops the bot, and every result comes in.
  const night = start("night", null, null)
  while (alive.length > 1 || !night.trader.isHolding) await step()
  await stopBot(desk.store, OWNER, desk.now)
  // What is held then stays held until its market has closed and the result is booked.
  while (desk.now < OPEN + 2 * WINDOW + 30 * SECOND) await step()
  const status = night.trader.status
  night.trader.leave()
  while (alive.length > 0) await step()

  /* No order twice, and none lost. */

  const { saved } = await readBotState(desk.store, OWNER)
  must(saved !== null, "nothing was ever saved")
  must(saved.lease.leaseUntil === 0, "the lease was not given back")
  must(openOrders(saved.ledger).length === 0, "an order that never ended")
  must(
    openPositions(saved.account).length === 0,
    "a position whose result was never booked"
  )
  must(
    saved.unsaved.orders.length + saved.unsaved.fills.length === 0,
    "something never reached the history"
  )
  tally.sent = desk.sends.length
  tally.fills = fills.size
  must(
    new Set(desk.sends.map(({ clientId }) => clientId)).size === tally.sent,
    "an order was sent twice"
  )
  for (const { clientId, ...send } of desk.sends) {
    must(send.leased, `${clientId} left without the lease`)
    must(send.saved, `${clientId} left before it was saved`)
    must(
      send.reduceOnly || send.logged,
      `${clientId} left before its signal was in the log`
    )
    const order = orders.get(clientId)
    must(order !== undefined, `${clientId} is not in the history`)
    must(isOver(order), `${clientId} is still ${order.status} in the history`)
  }

  /* One run, one chain, every signal once. */

  const check = await desk.checkLog(night.trader)
  must(status !== null && check.ok, `the log is broken: ${check.problem}`)
  const entries = await desk.signals()
  entries.forEach(({ seq }, at) => {
    must(seq === at + 1, `line ${at + 1} of the log has the number ${seq}`)
  })
  const lines = entries.map(({ line }) => line)
  const kinds = lines.map(({ kind }) => kind)
  must(kinds.filter((kind) => kind === "run").length === 1, "a second run")
  const stops = lines.flatMap((line) =>
    line.kind === "stop" ? [line.reason] : []
  )
  must(stops.join() === "stopped_by_owner", `the run ended: ${stops.join()}`)
  const signals = lines.flatMap((line) =>
    line.kind === "signal" && line.order ? [line.order.clientId] : []
  )
  must(new Set(signals).size === signals.length, "a signal was logged twice")
  // The log has every fill of an order that opens a position. Those that close one have no signal.
  const closing = new Set(
    desk.sends.flatMap((send) => (send.reduceOnly ? [send.clientId] : []))
  )
  const qtyByOrder = (all: { clientId: string; qty: number }[]): string[] => {
    const sums = new Map<string, number>()
    for (const { clientId, qty } of all)
      sums.set(clientId, (sums.get(clientId) ?? 0) + qty)
    return [...sums].map(([id, qty]) => `${id} ${qty}`).sort()
  }
  const told = lines.flatMap((line) => (line.kind === "fill" ? [line] : []))
  const opened = [...fills.values()].filter((one) => !closing.has(one.clientId))
  must(
    qtyByOrder(told).join() === qtyByOrder(opened).join(),
    "the log and the history differ in fills"
  )

  /* The money, counted once more from nothing but the fills. */

  let cash = CASH
  for (const { ticker, book, price, qty, fee } of fills.values()) {
    const sign = book === "bid" ? 1 : -1
    cash -= sign * price * qty + fee
    // In this plain count a NO contract is a YES contract sold: it costs a dollar when YES wins.
    const { result } = windows.find(({ spec }) => spec.ticker === ticker) ?? {}
    if (result === "yes") cash += sign * qty * PRICE_ONE
  }
  must(
    saved.account.cash === cash,
    `the cash differs: ${saved.account.cash} and ${cash}`
  )
  return tally
}

describe("a process that takes over", () => {
  it("names the books to hear all the way through", async () => {
    const desk = bench(BEGIN)
    const one = desk.trader("a")
    await desk.arm(BUSY)
    await desk.run(2 * SECOND)
    const two = desk.trader("b")
    await desk.run(2 * SECOND)
    expect(two.isHolding).toBe(false)

    // Other bots of the thread look while this one waits for the store, and the desk drops what none of them names.
    const heard: boolean[] = []
    const read = desk.store.read.bind(desk.store)
    desk.store.read = (name) => {
      heard.push(two.booksToHear !== null)
      return read(name)
    }
    one.leave()
    await desk.run(10 * SECOND)
    expect(two.isHolding).toBe(true)
    expect(heard).not.toContain(false)
  })
})

describe("shifts on a schedule that is not kept", () => {
  it(
    `hand over without two traders, a lost order or a broken log on ${SEEDS} days`,
    { timeout: 60_000 + SEEDS * 15_000 },
    async () => {
      const total = newTally()
      const failed: string[] = []
      for (let seed = 1; seed <= SEEDS; seed++) {
        try {
          const tally = await run(seed)
          for (const key of Object.keys(tally) as (keyof Tally)[])
            total[key] += tally[key]
        } catch (error) {
          failed.push(
            `seed ${seed}: ${error instanceof Error ? error.message : String(error)}`
          )
        }
      }
      process.stderr.write(`shifts: ${JSON.stringify(total)}\n`)
      expect(failed).toEqual([])
      // The checks had something to check.
      expect(total.sent).toBeGreaterThan(SEEDS * 10)
      expect(total.fills).toBeGreaterThan(SEEDS)
      if (SEEDS < 6) return
      for (const key of [
        "late",
        "double",
        "missed",
        "deaths",
        "idleDeaths",
        "handovers",
        "rescues",
      ] as const)
        expect(total[key], key).toBeGreaterThan(0)
    }
  )
})
