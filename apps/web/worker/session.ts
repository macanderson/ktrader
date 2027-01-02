/**
 * What happens inside the worker: feeds the engine, reads it a few times a
 * second and posts the result to the page.
 */
import type { Desk, ParentOrder, Rule } from "@ktrader/core"
import { createEngine } from "@ktrader/core/live/engine"
import { SUGGESTED_BY } from "@ktrader/core/live/risk-profile"
import { numbersOf, onNight } from "@ktrader/core/pricing/nightly"
import { tailsOf } from "@ktrader/core/rules/ladder"
import { readingNow } from "@ktrader/core/sim/turn-reading"
import type { TurnReading } from "@ktrader/core/sim/turn-reading"
import { BITCOIN_15M } from "@ktrader/kalshi/coins"
import type { UpDownSeries } from "@ktrader/kalshi/coins"
import type { ToWorker, Update } from "../lib/live/messages"
import type { Settings } from "../lib/live/settings"
import type { Intake, Source } from "./source"

const SECOND = 1_000
/** Four pictures a second are as many as an eye can use. */
const VISIBLE_MS = 250
/** Out of sight only the alerts count, and an edge has to hold for two seconds anyway. */
const HIDDEN_MS = SECOND
/** Even when nothing arrives, time passes and prices get old. */
const IDLE_MS = SECOND
/** Whoever looked away for this long can wait a moment for the market to come back. */
const AWAY_MS = 120 * SECOND
/** The most orders to hold back for a page that nobody sees. */
const ORDERS_KEPT = 3_000

export interface SessionOptions {
  /** The series that the page is about. Bitcoin's 15-minute contracts unless given. */
  of?: UpDownSeries
  settings: Settings
  visible: boolean
  /** Opens the source of the same series that the engine is about. */
  createSource(engine: Intake, of: UpDownSeries): Source
  post(update: Update): void
}

export interface Session {
  receive(message: Exclude<ToWorker, { type: "start" }>): void
  stop(): void
}

export function startSession(options: SessionOptions): Session {
  const { of = BITCOIN_15M } = options
  let { settings } = options
  let hiddenSince = options.visible ? null : Date.now()
  /** Null while nothing is running. */
  let timer: ReturnType<typeof setTimeout> | null = null
  let hasNews = false
  let readAt = 0
  let desk: Desk | null = null
  let orders: ParentOrder[] = []
  let followed: Rule | null = null

  const engine = createEngine({
    coin: of.coin.id,
    tradingHours: of.coin.tradingHours,
    closes: [],
    learned: {},
    events: [],
    settings: SUGGESTED_BY,
  })
  const intake: Intake = {
    push(event) {
      hasNews = true
      engine.push(event)
    },
    update(inputs) {
      hasNews = true
      engine.update(inputs)
    },
  }
  const source = options.createSource(intake, of)

  const isNeeded = (): boolean =>
    hiddenSince === null ||
    settings.backgroundAlerts ||
    Date.now() - hiddenSince < AWAY_MS

  /** What the rule that is followed makes of the current contract, on the odds that the bot sees (`lookOf` in apps/bot/src/trader.ts). */
  function callOf(rule: Rule, now: number): TurnReading | null {
    const spec = desk?.current?.spec
    if (spec?.kind !== rule.market || spec.status !== "open") return null
    const numbers = numbersOf(rule)
    // Only the bot asks a package for its odds, or scores a model over variables.
    if (numbers === "package" || numbers === "variables") return null
    const view = engine.view(spec.ticker, now, numbers, tailsOf(rule))
    return view && readingNow(rule, onNight(numbers, view))
  }

  function stop(): void {
    if (timer === null) return
    clearTimeout(timer)
    timer = null
    source.close()
  }

  /** Runs now and then again and again, for as long as somebody needs it. */
  function tick(): void {
    if (!isNeeded()) return stop()
    if (timer === null) source.open()
    else clearTimeout(timer)
    timer = setTimeout(tick, hiddenSince === null ? VISIBLE_MS : HIDDEN_MS)

    const now = source.advance(desk)
    if (!hasNews && Date.now() - readAt < IDLE_MS) return
    hasNews = false
    readAt = Date.now()
    const { alerts, ...reading } = engine.read(now)
    desk = reading.desk
    orders = [...orders, ...reading.orders].slice(-ORDERS_KEPT)
    if (hiddenSince !== null) {
      if (alerts.length > 0) options.post({ alerts })
      return
    }
    options.post({
      desk,
      alerts,
      orders,
      ...(followed && { call: callOf(followed, now) }),
    })
    orders = []
  }

  tick()
  return {
    receive(message) {
      if (message.type === "settings") settings = message.settings
      else if (message.type === "follow") followed = message.rule
      else if (message.visible) hiddenSince = null
      else hiddenSince ??= Date.now()
      hasNews = true
      tick()
    },
    stop,
  }
}
