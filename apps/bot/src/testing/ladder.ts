/**
 * Made-up hours for tests of a ladder rule in the bot: the strikes of an event and the
 * 15-minute window that closes with it. Nothing in the app imports this.
 */
import type { LiveEvent, MarketSpec, Rule } from "@ktrader/core"
import { CONTRACT } from "@ktrader/core"
import type { PlanLeg } from "@ktrader/core/plan-legs"
import { openPositions } from "@ktrader/core/risk/account"
import { LADDER_ABOVE_98 } from "@ktrader/core/rules/ladder-above-98"
import { market, OPEN } from "@ktrader/core/sim/testing"
import { WHOLE_CENTS } from "@ktrader/core/ticks"

import type { Trader, TraderOptions } from "../trader"
import { bench } from "./bench"
import type { Bench } from "./bench"

export const MINUTE = 60_000
export const HOUR = 60 * MINUTE
/** The end of the first hour. */
export const CLOSE = OPEN + HOUR
/** The last quarter of it begins. */
export const QUARTER = CLOSE - 15 * MINUTE

export const WINDOWS = "BTC15"
export const HOURLY = "HOURLY"
/** What a run of one rule trades. */
export const SERIES = { updown: WINDOWS, ladder: HOURLY } as const

/** The 15-minute window that closes at `closeTs`, with its strike. */
export const windowAt = (
  closeTs = CLOSE,
  floorStrike: number | null = 50_040
): MarketSpec => {
  const name = `${WINDOWS}-${(closeTs - OPEN) / HOUR}`
  return market({
    ticker: `${name}-15`,
    eventTicker: name,
    seriesTicker: WINDOWS,
    openTs: closeTs - 15 * MINUTE,
    closeTs,
    floorStrike,
  })
}

/** The name of a strike of the hour that closes at `closeTs`. */
export const strikeAt = (strike: number, closeTs = CLOSE): string =>
  `${HOURLY}-${(closeTs - OPEN) / HOUR}-T${strike}`

/** The strikes around 50,040, a hundred apart. A look is about those from 49,900 to 50,200. */
export const STRIKES = [
  49_700, 49_800, 49_900, 50_000, 50_100, 50_200, 50_300, 50_400,
] as const

/** The event that closes at `closeTs`: one contract for each strike, at whole cents as Kalshi's hourly levels have them. */
export const hourAt = (
  closeTs = CLOSE,
  changes: Partial<MarketSpec> = {},
  strikes: readonly number[] = STRIKES
): MarketSpec[] =>
  strikes.map((floorStrike) =>
    market({
      ticker: strikeAt(floorStrike, closeTs),
      eventTicker: `${HOURLY}-${(closeTs - OPEN) / HOUR}`,
      seriesTicker: HOURLY,
      kind: "above",
      openTs: closeTs - HOUR,
      closeTs,
      floorStrike,
      floorInclusive: false,
      bands: WHOLE_CENTS,
      ...changes,
    })
  )

/** The strikes with their results: YES for all at or below `price`. */
export const settledAt = (
  price: number,
  specs: readonly MarketSpec[]
): MarketSpec[] =>
  specs.map((spec) => ({
    ...spec,
    status: "settled",
    result: price > (spec.floorStrike ?? 0) ? "yes" : "no",
  }))

/** What one strike shows: YES at this many cents, the bid one cent below, and ktrader's own odds of YES in percent. */
export interface Shown {
  ask: number
  bid?: number
  odds: number
}
/** By strike. One that is left out has no price. */
export type Ladder = Readonly<Partial<Record<number, Shown>>>

/** Nothing here is worth buying: far below the lowest price that the rule pays. */
const DULL: Shown = { ask: 50, odds: 50 }
export const DULL_LADDER: Ladder = Object.fromEntries(
  STRIKES.map((strike) => [strike, DULL])
)

/** The prices of an hour at one moment. Hourly contracts have no order book in the stream, so these are quotes alone. */
export const quotesOf = (
  ladder: Ladder,
  ts: number,
  closeTs = CLOSE,
  contracts = 1_000
): LiveEvent => ({
  type: "quotes",
  quotes: Object.entries(ladder).flatMap(([strike, shown]) =>
    shown
      ? [
          {
            ticker: strikeAt(Number(strike), closeTs),
            ts,
            bid: (shown.bid ?? shown.ask - 1) * 100,
            bidQty: contracts * CONTRACT,
            ask: shown.ask * 100,
            askQty: contracts * CONTRACT,
            last: null,
          },
        ]
      : []
  ),
})

/** When the night was that all odds here come from. */
export const NIGHT = OPEN - 10 * HOUR

/** Sets the odds of a night on every strike, with the tails that a ladder rule has to ask for. */
export function tonight(desk: Bench, ladder: Ladder, closeTs = CLOSE): void {
  for (const [strike, shown] of Object.entries(ladder))
    if (shown)
      desk.setNight(strikeAt(Number(strike), closeTs), {
        nightTs: NIGHT,
        model: shown.odds / 100,
        tails: "window",
      })
}

/** Lets time pass until `ts`, with these prices, told anew every second. Strikes that `ladder` leaves out are not told. */
export async function until(
  desk: Bench,
  ts: number,
  ladder: Ladder,
  closeTs = CLOSE
): Promise<void> {
  tonight(desk, ladder, closeTs)
  while (desk.now < ts) {
    desk.feed(quotesOf(ladder, desk.now, closeTs))
    await desk.run(Math.min(1_000, ts - desk.now))
  }
}

/** The strategy as a part of a plan that trades several. */
export const ladderLeg = (id = "hour", share = 1): PlanLeg => ({
  id,
  rule: LADDER_ABOVE_98,
  markets: [{ series: HOURLY, share }],
})

/** Two strikes that the rule buys. The one at 49,900 has more left after its price. */
export const TWO: Ladder = {
  ...DULL_LADDER,
  49_900: { ask: 99, odds: 99.8 },
  50_000: { ask: 99, odds: 99.5 },
}
/** One that it buys. */
export const ONE: Ladder = { ...DULL_LADDER, 50_000: { ask: 99, odds: 99.5 } }

/** A bot on paper that has traded this rule since a minute before the last quarter of the first hour, and what its live log says. */
export async function ladderBot(
  changes: Parameters<Bench["arm"]>[1] = {},
  {
    rule = LADDER_ABOVE_98,
    start = QUARTER - MINUTE,
    options = {},
  }: { rule?: Rule; start?: number; options?: Partial<TraderOptions> } = {}
): Promise<{ desk: Bench; trader: Trader; lines: string[] }> {
  const desk = bench(start)
  const lines: string[] = []
  const trader = desk.trader("a", {
    series: SERIES,
    trace: ({ text }) => lines.push(text),
    ...options,
  })
  desk.list(windowAt(), ...hourAt())
  await desk.arm(rule, { armedUntil: desk.now + 100 * HOUR, ...changes })
  return { desk, trader, lines }
}

/** The orders that left, each without its run: the strategy, the market and the number. */
export const sentBy = (desk: Bench, trader: Trader): string[] => {
  const { run, pastRuns = [] } = trader.state ?? {}
  const runs = [...pastRuns.map(({ row }) => row.id), run?.id ?? ""]
  return desk.sends.map(({ clientId }) => {
    const id = runs.find((one) => clientId.startsWith(`${one}-`)) ?? ""
    return clientId.slice(id.length + 1)
  })
}

/** What the account holds, in contracts of YES by market. */
export const heldOn = (trader: Trader): Record<string, number> =>
  Object.fromEntries(
    openPositions(trader.state!.account).map(({ ticker, qty }) => [
      ticker,
      qty / CONTRACT,
    ])
  )

export const countsOf = async (desk: Bench) => (await desk.status())?.counts
