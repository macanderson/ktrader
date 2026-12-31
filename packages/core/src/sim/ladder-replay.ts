/**
 * Replays the last quarter of one hour, bar by bar, with a ladder rule trading its
 * strikes as one market: one look over all of them when a bar ends, one order at most
 * (`stepLadder`), and one memory and one count of orders for the hour.
 *
 * How an order fills stands at the head of `replay.ts`, and `contract-books.ts` does it
 * for both. A ladder rule only buys at once and holds to the result (`rules/schema.ts`),
 * so there are no orders here that wait or that sell.
 */
import type { LadderHour } from "../backtest"
import type { MarketView } from "../engine"
import type { Order, OrderRequest } from "../orders"
import {
  newOrder,
  nothingBooked,
  openBooks,
  priceMet,
  sendOff,
  showBar,
  viewOf,
  withTurnFreed,
  wouldMeet,
} from "./contract-books"
import type { Arriving, ContractBooks, Now } from "./contract-books"
import { stepLadder } from "./ladder-step"
import type { ReplaySettings, ReplaySteps } from "./replay"
import { NEW_RULE_STATE } from "./rule-engine"
import type { RuleState } from "./rule-engine"

/** One strike of the hour. */
interface Strike {
  bars: LadderHour["strikes"][number]
  view: MarketView
  books: ContractBooks
}

export function startHour(
  hour: LadderHour,
  settings: ReplaySettings
): ReplaySteps {
  const { rule, delayMs, fees, bands, sizeOf, fit, gone } = settings
  const { openTs, closeTs, stepMs } = hour
  const now: Now = { ts: openTs, bar: -1 }
  const booked = nothingBooked()
  const strikes = hour.strikes.map((bars): Strike => ({
    bars,
    view: viewOf(bars, settings, now, hour.ticker),
    // The rule only gets flat by buying the other side.
    books: openBooks(bars, fees, booked, () => "reversal", hour.ticker),
  }))
  const strikeOf = (wanted: string): Strike | undefined =>
    strikes.find(({ bars }) => bars.ticker === wanted)

  let state: RuleState = NEW_RULE_STATE
  let arriving: Arriving | null = null
  let [sent, missed] = [0, 0]
  /** The bar that is next to end. */
  let bar = 0
  let isOver = closeTs <= openTs

  const endOf = (which: number): number =>
    Math.min(closeTs, openTs + (which + 1) * stepMs)
  const entries = (): Order[] => (arriving ? [arriving.order] : [])

  function look(ts: number): void {
    now.ts = ts
    now.bar = bar
    for (const { bars, view, books } of strikes) {
      showBar(view, bars, settings, now, true)
      view.position = books.position()
      view.orders = entries().filter(({ ticker }) => ticker === bars.ticker)
    }
    const before = state
    const views = strikes.map(({ view }) => view)
    const step = stepLadder(rule, before, views, sizeOf, delayMs)
    state = step.state
    for (const intent of step.intents)
      if (intent.kind === "place") send(intent.request, before)
  }

  function send(
    request: Omit<OrderRequest, "clientId">,
    before: RuleState
  ): void {
    const at = now.ts + delayMs
    const strike = strikeOf(request.ticker)
    if (at >= closeTs || !strike) return
    const { bars, books } = strike
    const clientId = String(sent + 1)
    const out = entries().filter(({ ticker }) => ticker === request.ticker)
    const qty = fit
      ? fit({ ...request, clientId }, now.ts, books.position(), out, false)
      : request.qty
    if (!(qty > 0)) {
      state = withTurnFreed(rule, state, before, now.ts, closeTs)
      return
    }
    sent++
    const order = newOrder(request, clientId, qty, at)
    arriving = sendOff(bars, order, gone, now, books.leaves(order.book))
  }

  function arrive(due: Arriving): void {
    const strike = strikeOf(due.order.ticker)
    const met =
      strike && priceMet(strike.bars, due, bands, now, endOf(now.bar + 1))
    // An order that found its price gone, or nobody there, was one of the hour's all the same.
    if (met === undefined || met === null) missed++
    else strike?.books.fill(due.order, met, due.order.qty, due.at)
  }

  return {
    nextTs() {
      if (isOver) return null
      const end = endOf(bar)
      return arriving && arriving.at < end ? arriving.at : end
    },
    step() {
      if (isOver) return
      const end = endOf(bar)
      if (arriving && arriving.at < end) {
        const due = arriving
        arriving = null
        arrive(due)
        return
      }
      if (end >= closeTs) {
        isOver = true
        for (const { books } of strikes) books.settle()
        return
      }
      look(end)
      // With all its orders used up and nothing held, the rule has nothing left to do in this hour.
      isOver =
        state.entries >= rule.maxEntries &&
        !arriving &&
        !strikes.some(({ books }) => books.isTrading())
      bar++
    },
    positions: () => strikes.map(({ books }) => books.position()),
    entries,
    fills: () => booked.fills,
    traded: () => booked.fills.map(({ clientId }) => clientId),
    rounding: () => booked.rounding,
    meets(order) {
      const strike = strikeOf(order.ticker)
      if (!strike) return null
      const { bars, books } = strike
      return wouldMeet(bars, order, settings, now, books.leaves(order.book))
    },
    result: () => ({ trades: booked.trades, unfilled: 0, missed }),
  }
}
