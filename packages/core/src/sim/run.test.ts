/** All parts together: rules on a made-up live stream, through the limits, on the paper exchange. */
import { describe, expect, it } from "vitest"

import { DEFAULT_LIMITS } from "../bot"
import type { MarketView } from "../engine"
import { createEngine } from "../live/engine"
import type { MarketSpec } from "../market"
import type { Order, FullLimits } from "../orders"
import {
  flatPosition,
  marketRisk,
  openAccount,
  openPositions,
  pnlOnDay,
  recordFill,
  recordResult,
  STANDARD_FEES,
  totalPnl,
  totalRisk,
} from "../risk/account"
import type { Account } from "../risk/account"
import { checkOrder, lossStop } from "../risk/limits"
import {
  commandsOf,
  endOrder,
  noteOrder,
  openOrders,
  ordersToRenew,
  recoverLedger,
  startOrder,
} from "../risk/order-machine"
import type { OrderLedger } from "../risk/order-machine"
import type { Rule } from "../rule"
import { SAMPLE_RULES } from "../testing/sample-rules"
import type { LiveEvent } from "../stream"
import { createRandom } from "../testing/random"
import { createScenario } from "../testing/scenario"
import { DOLLAR } from "../units"
import { createPaperExchange } from "./paper-exchange"
import type { PaperEvent } from "./paper-exchange"
import { NEW_RULE_STATE, stepRule } from "./rule-engine"
import type { RuleState } from "./rule-engine"
import { OPEN, ruleWith } from "./testing"

const CASH = 100 * DOLLAR
/** What a rule sees of each market, apart from its own orders. */
type Views = ReadonlyMap<string, Omit<MarketView, "position" | "orders">>

/**
 * One rule trading on paper, the way the bot does it. Now and then the answer to an
 * order comes seconds late, a cancel never arrives, or the bot dies and starts again
 * with what it saved.
 */
function createRun(
  rule: Rule,
  limits: FullLimits,
  chance: (p: number) => boolean
) {
  const paper = createPaperExchange({
    account: openAccount(CASH),
    delayMs: 120,
  })
  /** On disk. */
  let saved: {
    rules: Record<string, RuleState>
    ledger: OrderLedger
    account: Account
  } = { rules: {}, ledger: {}, account: openAccount(CASH) }
  let sentTimes: number[] = []
  /** Orders whose answer got lost, and their news with the time it gets through after all. */
  const lost = new Set<string>()
  let late: { at: number; order: Order }[] = []
  const ids: string[] = []
  const refusals = new Set<string>()

  function note(order: Order): void {
    saved = { ...saved, ledger: noteOrder(saved.ledger, order) }
  }

  function hear(events: readonly PaperEvent[], now: number): void {
    for (const event of events) {
      if (event.type === "fill") {
        saved.account = recordFill(saved.account, event.fill)
        // Whoever sees a trade of an order knows that it exists.
        lost.delete(event.fill.clientId)
      }
      if (event.type !== "order") continue
      if (lost.has(event.order.clientId))
        late.push({ at: now + 4_000, order: event.order })
      else note(event.order)
    }
    for (const { at, order } of late) if (at <= now) note(order)
    late = late.filter(({ at }) => at > now)
  }

  function restart(): void {
    saved = JSON.parse(JSON.stringify(saved)) as typeof saved
    saved.ledger = recoverLedger(saved.ledger)
    // The exchange is asked what became of the orders without an answer.
    paper.openOrders().forEach(note)
  }

  function trade(
    seen: Omit<MarketView, "position" | "orders">,
    now: number
  ): void {
    const { spec, quoteAgeMs } = seen
    const { ticker } = spec
    const { account } = saved
    const step = stepRule(rule, saved.rules[ticker] ?? NEW_RULE_STATE, {
      ...seen,
      position: account.positions[ticker] ?? flatPosition(ticker),
      orders: openOrders(saved.ledger).filter((one) => one.ticker === ticker),
    })
    saved = { ...saved, rules: { ...saved.rules, [ticker]: step.state } }
    for (const command of commandsOf("run", step, now)) {
      if (command.kind === "cancel") {
        const { clientId } = command
        saved.ledger = endOrder(saved.ledger, clientId, now)
        if (!chance(0.1)) paper.cancel(clientId, now)
        continue
      }
      const { request } = command
      const orders = openOrders(saved.ledger)
      const context = { now, spec, quoteAgeMs, account, orders, limits }
      const check = checkOrder(request, { ...context, sentTimes })
      if (!check.ok) {
        refusals.add(check.reason.replaceAll(/\d[\d.]*/g, "#"))
        continue
      }
      const ledger = startOrder(saved.ledger, command, now)
      if (!ledger) throw new Error("An order would have been sent twice.")
      saved = { ...saved, ledger }
      ids.push(request.clientId)
      sentTimes = [...sentTimes.filter((ts) => ts > now - 60_000), now]
      const answer = paper.place(request, now)
      if (chance(0.03)) {
        lost.add(request.clientId)
        note({ ...answer, status: "unknown" })
      }
    }
  }

  /** The first promise that is broken, whatever may still happen from here. */
  function brokenPromise(now: number): string | null {
    const { account } = saved
    // On a market that is over nothing trades any more, even if the news is late.
    const orders = openOrders(saved.ledger).filter(
      ({ ticker }) => !account.results[ticker]
    )
    const risk = totalRisk(openPositions(account), orders, () => STANDARD_FEES)
    if (risk > limits.maxOpenLoss) return `${risk} at risk`
    if (risk - totalPnl(account) > limits.maxTotalLoss) return "total loss"
    if (-pnlOnDay(account, now) > limits.maxDailyLoss) return "daily loss"
    if (account.cash < 0) return "debts"
    for (const position of Object.values(account.positions)) {
      const here = orders.filter(({ ticker }) => ticker === position.ticker)
      const worst =
        marketRisk(position, here, STANDARD_FEES) +
        position.fees -
        position.realized
      if (worst > limits.maxMarketLoss) return `${worst} at risk on one market`
    }
    const known = new Set(openOrders(saved.ledger).map((one) => one.clientId))
    return paper.openOrders().every(({ clientId }) => known.has(clientId))
      ? null
      : "an order out of sight"
  }

  return {
    ids,
    refusals,
    tick(events: readonly LiveEvent[], views: Views, now: number): void {
      for (const event of events) {
        hear(paper.push(event, now), now)
        if (event.type !== "markets") continue
        for (const { ticker, result } of event.markets)
          if (result)
            saved.account = recordResult(saved.account, ticker, result, now)
      }
      hear(paper.advance(now), now)
      if (chance(0.005)) restart()
      for (const seen of views.values())
        if (
          seen.spec.kind === rule.market &&
          !lossStop(saved.account, limits, now)
        )
          trade(seen, now)
      for (const { order, expiresTs } of ordersToRenew(saved.ledger, now))
        paper.renew(order.clientId, expiresTs, now)
      const broken = brokenPromise(now)
      if (broken !== null) throw new Error(`${broken} after ${ids.at(-1)}`)
    },
    /** Our books, and those of the exchange. */
    books: () => [saved.account, paper.account()] as const,
  }
}

describe("a rule on the paper account", () => {
  it(
    "passes no limit, sends nothing twice and always adds up",
    { timeout: 30_000 },
    () => {
      const random = createRandom(21)
      const chance = (p: number): boolean => random.uniform() < p
      const tight: FullLimits = {
        ...DEFAULT_LIMITS,
        maxMarketLoss: 4_000_000,
        maxOpenLoss: 6_000_000,
        maxDailyLoss: 7_000_000,
        maxTotalLoss: 12_000_000,
        maxOrdersPerMinute: 12,
        maxOpenOrders: 3,
      }
      // Rules that trade all the time, to run into every limit there is.
      const busy = {
        size: { kind: "contracts", contracts: 9 },
        maxEntries: 100,
        exit: { target: 1, stop: 1, after: 5 },
      } as const
      const quoting = ruleWith({
        ...busy,
        entry: { kind: "always", side: "both" },
        order: { kind: "wait", offset: 1, cancelAfter: 20, cancelOnMove: 1 },
      })
      const restless = [
        createRun(ruleWith(busy), tight, chance),
        createRun(quoting, tight, chance),
      ]
      const runs = [
        ...SAMPLE_RULES.map(({ rule }) =>
          createRun(rule, DEFAULT_LIMITS, chance)
        ),
        ...restless,
      ]

      const scenario = createScenario({
        seed: 8,
        startTs: OPEN - 60_000,
        rungs: 2,
      })
      const engine = createEngine({
        closes: scenario.closes,
        learned: {},
        events: [],
        settings: { bankroll: CASH, risk: "standard" },
      })
      let specs: MarketSpec[] = []
      for (let second = 0; second < 20 * 60; second++) {
        // Every now and then no prices come through for some seconds.
        const isDown = second % 200 > 195
        const events = scenario
          .next()
          .filter(({ type }) => !isDown || type === "markets")
        const { now } = scenario
        for (const event of events) {
          engine.push(event)
          if (event.type === "markets") specs = event.markets
        }
        const views = new Map(
          specs.flatMap(({ ticker, status }) => {
            const view = status === "open" ? engine.view(ticker, now) : null
            return view ? [[ticker, view] as const] : []
          })
        )
        for (const run of runs) run.tick(events, views, now)
      }

      for (const { ids, books } of runs) {
        expect(new Set(ids).size).toBe(ids.length)
        const [ours, theirs] = books()
        expect(ours.cash).toBe(theirs.cash)
        expect(ours.positions).toEqual(theirs.positions)
      }
      for (const { refusals, books } of restless) {
        expect(refusals.size).toBeGreaterThanOrEqual(3)
        expect(books()[0].fillIds.length).toBeGreaterThan(20)
      }
    }
  )
})
