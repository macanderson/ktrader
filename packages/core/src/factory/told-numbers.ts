/**
 * The numbers of variables as a program is told them (`ToldValues`), put back into the rows that a model
 * is scored with. The table `second` of the lake has a variable's value under its column name and the
 * number behind it with `_raw` after it (`packages/live/src/variables/second-table.ts`).
 */
import type { VariableModel } from "../models/model"
import type { ToldValues } from "./program"

export const RAW_SUFFIX = "_raw"

/** The newest row of a subject, and the one before it: a row of the moment a bar ends is not of that bar. */
interface Newest {
  last: ToldValues
  before: ToldValues | null
}

export function toldNumbers() {
  const newest = new Map<string, Newest>()

  const before = (of: string | null, end: number): ToldValues | null => {
    const one = newest.get(of ?? "")
    if (!one) return null
    return one.last.ts < end ? one.last : one.before
  }

  return {
    hear(rows: readonly ToldValues[]): void {
      for (const row of rows) {
        const one = newest.get(row.ticker)
        newest.set(row.ticker, {
          last: row,
          before:
            one && one.last.ts < row.ts ? one.last : (one?.before ?? null),
        })
      }
    },
    forget(ticker: string): void {
      newest.delete(ticker)
    },
    /** What `score` reads at the end of a bar: the newest numbers of seconds that ended before it. */
    rows(
      { registry, form, base }: VariableModel,
      ticker: string,
      index: string | null,
      end: number
    ) {
      const names = { market: new Set<string>(), index: new Set<string>() }
      for (const { of, column } of form.inputs) names[of].add(column)
      if ("column" in base) names.market.add(base.column)
      const columns = { market: [...names.market], index: [...names.index] }
      // Numbers of another registry make `score` give no odds, so one of them decides for both.
      let from = registry.id
      const read = (of: "market" | "index", row: ToldValues | null) => {
        if (!row) return null
        if (row.registry !== registry.id) from = row.registry ?? ""
        const { values } = row
        return {
          of: row.ticker,
          value: columns[of].map((name) => values[name] ?? null),
          raw: columns[of].map((name) => values[name + RAW_SUFFIX] ?? null),
        }
      }
      const market = read("market", before(ticker, end))
      const of = read("index", before(index, end))
      return { registry: from, columns, market, index: of }
    },
  }
}
