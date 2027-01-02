/** What a rule did, day by day and window by window, in the form that is stored, and read back to compare rules of different datasets. */
import type { Looks } from "@ktrader/core/search/looks"
import { FIXED_STAKE } from "@ktrader/core/search/round"
import type { SearchTrade } from "@ktrader/core/search/score"
import type { Track } from "@ktrader/core/search/together"
import { CONTRACT } from "@ktrader/core/units"
import type { DocumentStore } from "@ktrader/db"

import { tracksDocument } from "./records"
import type { StoredTrack, Survivor } from "./records"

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

/**
 * The growth of some rules by day, as their rounds stored it, on one list of days: those on
 * which any of them traded. So two rules that were found on different series can be compared.
 */
export async function storedDays(
  store: DocumentStore,
  rules: readonly Pick<Survivor, "hash" | "round">[]
): Promise<Pick<Track, "growth" | "traded">[]> {
  const byRound = new Map<number, StoredTrack[]>()
  for (const { round } of rules)
    if (!byRound.has(round)) {
      const { value } = await tracksDocument(round).load(store)
      if (!value)
        throw new Error(`The days of round ${round.toString()} are missing.`)
      byRound.set(round, value.tracks)
    }
  const own = rules.map(({ hash, round }) => {
    const track = byRound.get(round)?.find((one) => one.hash === hash)
    if (!track) throw new Error(`The days of rule ${hash} are missing.`)
    return new Map(track.days.map(([day, , , growth]) => [day, growth]))
  })
  const days = [...new Set(own.flatMap((one) => [...one.keys()]))].sort()
  return own.map((one) => ({
    growth: Float64Array.from(days, (day) => one.get(day) ?? 0),
    traded: Uint8Array.from(days, (day) => (one.has(day) ? 1 : 0)),
  }))
}
