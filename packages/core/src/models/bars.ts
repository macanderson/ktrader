/**
 * The odds of a model over variables on saved markets, from rows of `second` (`variables/seconds.ts`):
 * for each bar the numbers that stood before its end go through `score`, as in the bot. One place turns a
 * model into odds, so the simulator, the judge (`factory/rule-program.ts`) and the bot cannot drift apart.
 *
 * A market says which model its odds are of, and `marketsWith` (pricing/nightly.ts) gives the odds of no
 * other.
 */
import type { MarketBars } from "../backtest"
import { marketsWith } from "../pricing/nightly"
import { PRICE_ONE } from "../units"
import type { SecondRow, Seconds } from "../variables/seconds"
import { modelHash } from "./model"
import type { VariableModel } from "./model"
import { score } from "./score"

/** What a runner of the variables made, as it gave it out: rows of markets and of indexes. */
export interface ModelRows {
  /** `Registry.id` of that runner. */
  registry: string
  columns: Seconds["columns"]
  /** A second in which nothing changed has no row. The last one stands until the next. */
  rows: readonly Pick<SecondRow, "of" | "ts" | "raw" | "value">[]
  /** The index that these markets settle on, such as "BRTI". Null when the model reads none. */
  index: string | null
}

type Numbers = Pick<SecondRow, "of" | "raw" | "value">

/**
 * For a model on the nightly odds and a market that carries them beside its fixed ones. The bars that
 * a program is told have one set of odds, so the judge cannot swap them, and the simulator must not.
 */
export const NIGHTLY_BESIDE =
  "This model builds on the nightly odds, and these markets have the fixed ones as their own. Put the nightly ones in their place first (`marketsWith`)."

/** Whether `market` is one that `NIGHTLY_BESIDE` is about. */
export const hasNightlyBeside = (
  { base }: VariableModel,
  { numbers, hasNightly }: { numbers?: string; hasNightly: boolean }
): boolean =>
  "pricing" in base &&
  base.pricing === "nightly" &&
  numbers === undefined &&
  hasNightly

/**
 * Our own odds of one bar, as the model's base names them. Null for a base that is a column, where the
 * bar has none, and on a market whose odds are of other numbers than the model was fitted on.
 */
export function pricingOf(
  { base }: VariableModel,
  { numbers }: Pick<MarketBars, "numbers">,
  odds: number
): number | null {
  if (!("pricing" in base) || odds === 0) return null
  const wanted = base.pricing === "nightly" ? "nightly" : undefined
  return numbers === wanted ? odds / PRICE_ONE : null
}

/** The odds at the end of one bar, as `MarketBars.odds` holds them: 0 for none. */
export function barOdds(
  model: VariableModel,
  ticker: string,
  pricing: number | null,
  rows: Pick<ModelRows, "registry" | "columns"> & {
    market: Numbers | null
    index: Numbers | null
  }
): number {
  return score(model, pricing, { ...rows, ticker }).odds ?? 0
}

type Row = ModelRows["rows"][number]

interface Grouped {
  /** How long the list was: rows that were pushed since are not in `subjects`. */
  length: number
  subjects: Map<string, Row[]>
}

const grouped = new WeakMap<ModelRows["rows"], Grouped>()

/**
 * The rows of one subject, oldest first. A list of rows is gone through once, however many markets
 * are marked from it: once for each of them, a month of rows would take hours.
 */
function rowsOf(rows: ModelRows["rows"], of: string | null): readonly Row[] {
  let known = grouped.get(rows)
  if (known?.length !== rows.length) {
    const subjects = new Map<string, Row[]>()
    for (const row of rows) {
      const own = subjects.get(row.of)
      if (own) own.push(row)
      else subjects.set(row.of, [row])
    }
    for (const own of subjects.values()) own.sort((a, b) => a.ts - b.ts)
    known = { length: rows.length, subjects }
    grouped.set(rows, known)
  }
  return known.subjects.get(of ?? "") ?? []
}

/** Reads the rows of one subject forwards: the newest of a second that ended before `end`. */
function reader(
  { rows }: ModelRows,
  of: string | null
): (end: number) => Numbers | null {
  const own = rowsOf(rows, of)
  let next = 0
  return (end) => {
    while ((own[next]?.ts ?? Infinity) < end) next++
    return own[next - 1] ?? null
  }
}

/** The model's odds at the end of every bar, and the market whose own odds were its base. */
function oddsOfBars(
  market: MarketBars,
  rows: ModelRows,
  model: VariableModel
): { from: MarketBars; odds: Uint16Array } {
  const { base } = model
  if ("pricing" in base && market.numbers === "variables")
    throw new Error(
      "This market has a model's odds in place of our own, which this model builds on. Put the stake's odds on first."
    )
  const { numbers, nightly } = market
  if (hasNightlyBeside(model, { numbers, hasNightly: nightly !== undefined }))
    throw new Error(NIGHTLY_BESIDE)
  const [from = market] =
    "pricing" in base
      ? marketsWith(base.pricing === "nightly" ? "nightly" : undefined, [
          market,
        ])
      : [market]
  const { ticker, openTs, closeTs, stepMs } = from
  const ofMarket = reader(rows, ticker)
  const ofIndex = reader(rows, rows.index)
  const odds = from.odds.map((own, bar) => {
    const end = Math.min(closeTs, openTs + (bar + 1) * stepMs)
    const { registry, columns } = rows
    return barOdds(model, ticker, pricingOf(model, from, own), {
      registry,
      columns,
      market: ofMarket(end),
      index: ofIndex(end),
    })
  })
  return { from, odds }
}

/** The market with this model's odds in place of its own: what a rule that names it enters by. */
export function withModelOdds(
  market: MarketBars,
  rows: ModelRows,
  model: VariableModel
): MarketBars {
  const { from, odds } = oddsOfBars(market, rows, model)
  return {
    ...from,
    odds,
    numbers: "variables",
    modelVersion: modelHash(model),
  }
}

/**
 * The market with this model's odds beside its own, for the stake of a rule that names it
 * (`Rule.stakeModelVersion`). Before `withModelOdds`, where both are wanted.
 */
export function withStakeOdds(
  market: MarketBars,
  rows: ModelRows,
  model: VariableModel
): MarketBars {
  const { odds } = oddsOfBars(market, rows, model)
  return { ...market, stakeOdds: { modelVersion: modelHash(model), odds } }
}
