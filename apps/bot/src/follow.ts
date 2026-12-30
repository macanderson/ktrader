/** Keeps the bot's desk on the series that its runs trade, and on those where it still holds something. */
import type { TradedLeg } from "@ktrader/core/plan-legs"
import { modelProblem } from "@ktrader/core/pricing/volatility-coins"
import { openPositions } from "@ktrader/core/risk/account"
import { openOrders } from "@ktrader/core/risk/order-machine"
import { DEFAULT_SERIES } from "@ktrader/kalshi/plan-series"
import type { Desk } from "@ktrader/live/live-desk"

import { legsOfRun } from "./legs"
import type { Log } from "./log"
import type { Books } from "./saved"

/** The strategies of the run that is on. None while no run is on. */
export const legsTraded = ({
  run,
}: Pick<Books, "run">): readonly TradedLeg[] =>
  run?.endedTs === null ? legsOfRun(run, DEFAULT_SERIES) : []

/** The series that the run that is on trades, as its plan says. */
export const seriesTraded = (books: Pick<Books, "run">): string[] =>
  legsTraded(books).flatMap(({ markets }) =>
    markets.map(({ series }) => series)
  )

/**
 * The series that one bot has to hear: those that its run trades, and those of the
 * markets where it holds something or an order waits. What a stopped run holds, or
 * a strategy that left the plan, can only be sold and valued while the bot hears
 * the prices of it.
 */
export function seriesNeeded(
  books: Pick<Books, "run" | "account" | "ledger" | "markets">
): string[] {
  const open = [...openPositions(books.account), ...openOrders(books.ledger)]
  const markets = open.flatMap(({ ticker }) => books.markets[ticker] ?? [])
  return [
    ...new Set([
      ...seriesTraded(books),
      ...markets.map(({ seriesTicker }) => seriesTicker),
    ]),
  ]
}

/**
 * Tells the desk which series to follow, whenever the list changes. Bitcoin's
 * 15-minute contracts need no naming: the desk follows them always, and their hub
 * brings Bitcoin's hourly contracts along.
 *
 * `onNew` runs when the desk began to follow a series: its coin's last hours have
 * to be read before it has odds. A series that nothing delivers is said once. The
 * bot opens nothing there, because it never hears a price of it. A coin that the
 * price model has no numbers for is said too, when its series is first followed:
 * it gets no odds of our own, so a rule that buys on them buys nothing there.
 */
export function seriesFollower(
  desk: Pick<Desk, "follow" | "followed">,
  log: Log,
  onNew: () => void
): (series: readonly string[]) => void {
  let told = ""
  return (series) => {
    const wanted = [...new Set(series)].sort()
    const key = wanted.join(" ")
    if (key === told) return
    told = key
    const before = new Set(desk.followed().map((of) => of.series))
    const unknown = desk.follow(wanted)
    if (unknown.length > 0)
      log(
        "warn",
        `The bot cannot follow ${unknown.join(" and ")}: it follows the up-or-down series of the coins and Bitcoin's hourly contracts. It opens nothing there. Name another series in the plan.`,
        { event: "inputs_failed" }
      )
    const added = desk.followed().filter((of) => !before.has(of.series))
    for (const { coin } of added) {
      const problem = modelProblem(coin.id)
      if (problem !== null) log("warn", problem, { event: "inputs_failed" })
    }
    if (added.length > 0) onNew()
  }
}
