/** What a rule did, day by day and window by window, in the form that is stored. */
import type { Looks } from "@ktrader/core/search/looks"
import { FIXED_STAKE } from "@ktrader/core/search/round"
import type { SearchTrade } from "@ktrader/core/search/score"
import { CONTRACT } from "@ktrader/core/units"

import type { StoredTrack } from "./records"

const MINUTE = 60_000

export function storedTrack(
  looks: Looks,
  hash: string,
  trades: readonly SearchTrade[]
): StoredTrack {
  const days = new Map<string, { pnl: number; qty: number; growth: number }>()
  const windows: StoredTrack["windows"] = []
  for (const { row, qty, paid, fees, pnl } of trades) {
    const market = looks.markets[Math.floor(row / (looks.each * 2))]
    const day = looks.days[looks.dayOf[row >>> 1] ?? 0]
    if (!market || day === undefined) continue
    const sum = days.get(day) ?? { pnl: 0, qty: 0, growth: 0 }
    days.set(day, {
      pnl: sum.pnl + pnl,
      qty: sum.qty + qty,
      growth: sum.growth + (100 * FIXED_STAKE * pnl) / (paid + fees),
    })
    windows.push([
      market.openTs / MINUTE,
      (row & 1) === 0 ? "yes" : "no",
      Math.round(pnl / CONTRACT),
    ])
  }
  return {
    hash,
    days: [...days].map(([day, { pnl, qty, growth }]) => [
      day,
      Math.round(pnl / CONTRACT),
      qty / CONTRACT,
      Number(growth.toFixed(4)),
    ]),
    windows,
  }
}
