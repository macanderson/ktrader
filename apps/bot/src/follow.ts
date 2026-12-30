/** Keeps the bot's desk on the series that its runs trade. */
import { modelProblem } from "@ktrader/core/pricing/volatility-coins"
import type { Desk } from "@ktrader/live/live-desk"

import type { Log } from "./log"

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
