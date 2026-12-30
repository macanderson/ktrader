/**
 * A made-up market in real time, for building and trying the pages: no server,
 * no network and nothing real. Its health line says so.
 */
import { BOOK_LEVELS_SENT } from "@ktrader/core"
import type { CalendarEvent, LiveEvent } from "@ktrader/core"
import { shortenBook } from "@ktrader/core/live/book"
import { learnedWith } from "@ktrader/core/learning/testing"
import { createScenario } from "@ktrader/core/testing/scenario"
import { BITCOIN } from "@ktrader/kalshi/coins"
import type { Intake, Source } from "./source"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const WINDOW = 15 * MINUTE
const HOUR = 60 * MINUTE

/**
 * Goes in front of every name. The made-up day calls its contracts what the real
 * ones of this moment are called, and a button on the page would lead to those.
 */
const PREFIX = "PRACTICE-"
const SERIES = ["KXBTC15M", "KXBTCD", "KXBTC"].map((name) => PREFIX + name)

export function createPracticeSource(engine: Intake): Source {
  // It begins shortly before the running window, so that this one is complete.
  const openTs = Math.floor(Date.now() / WINDOW) * WINDOW
  const scenario = createScenario({
    seed: openTs / WINDOW,
    startTs: openTs - 90 * SECOND,
  })
  // Real odds have to earn half of the say first. Here it makes calls appear now and then.
  const learned = learnedWith(0.5, 0.02, openTs)
  engine.update({
    closes: scenario.closes,
    learned: Object.fromEntries(SERIES.map((name) => [name, learned])),
    events: [madeUpEvent((Math.floor(openTs / HOUR) + 1.5) * HOUR)],
  })
  return {
    open: () => undefined,
    close: () => undefined,
    advance() {
      const now = Date.now()
      while (scenario.now + SECOND <= now)
        for (const event of scenario.next()) engine.push(asSent(event))
      return now
    },
  }
}

const named = <T extends { ticker: string }>(row: T): T => ({
  ...row,
  ticker: PREFIX + row.ticker,
})

/** What is said by contract, under the made-up names. */
const namedKeys = (byTicker: Readonly<Record<string, number>> | undefined) =>
  byTicker &&
  Object.fromEntries(
    Object.entries(byTicker).map(([ticker, ts]) => [PREFIX + ticker, ts])
  )

/**
 * A made-up event as our server would send it to a browser: under a made-up
 * name, and with a book cut to its best prices like a real one.
 */
export function asSent(event: LiveEvent): LiveEvent {
  switch (event.type) {
    case "markets": {
      const markets = event.markets.map((spec) => ({
        ...named(spec),
        eventTicker: PREFIX + spec.eventTicker,
        seriesTicker: PREFIX + spec.seriesTicker,
      }))
      return { ...event, markets }
    }
    case "quotes":
      return { ...event, quotes: event.quotes.map(named) }
    case "book":
      return {
        ...event,
        book: shortenBook(named(event.book), BOOK_LEVELS_SENT),
      }
    case "prints":
      return {
        ...event,
        prints: event.prints.map(named),
        completeFrom: namedKeys(event.completeFrom),
        readAt: namedKeys(event.readAt),
      }
    case "index":
      return { ...event, coin: BITCOIN.id }
    case "hello":
    case "health":
    case "bye":
      return event
  }
}

const madeUpEvent = (ts: number): CalendarEvent => ({
  id: "practice",
  ts,
  title: "Made-up inflation report",
  source: "Practice data",
  url: null,
  impact: 3,
  topic: "inflation",
  quietFrom: ts - 5 * MINUTE,
  quietTo: ts + 10 * MINUTE,
  exact: true,
})
