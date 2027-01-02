/**
 * The odds that a model gives at one second:
 * `sigmoid(logit(base) + intercept + sum(weight * clip((x - center) / scale, -clip, clip)))`.
 *
 * An input that is not known gives no odds. Nothing is filled in: a study that wants "is
 * missing" as an input fits it as one of its own.
 */
import { logit, sigmoid } from "../learning/odds"
import { PRICE_ONE } from "../units"
import type { Price } from "../units"
import type { SecondRow, Seconds } from "../variables/seconds"
import type { ModelInput, VariableModel } from "./model"

/** The numbers of one market and of its index, as a runner of the variables has them. */
export interface ScoreRows {
  /** The market that the odds are of. */
  ticker: string
  /** `Registry.id` of the runner that made the rows. */
  registry: string
  columns: Seconds["columns"]
  /** Null while there is none. */
  market: Pick<SecondRow, "of" | "raw" | "value"> | null
  /** Of the index that this market settles on. Nothing here can tell another index from it. */
  index: Pick<SecondRow, "raw" | "value"> | null
}

/**
 * Why there are no odds: the rows are of another registry or of a market that the model was not
 * fitted on, or the first number that was not there.
 */
export type Missing =
  "registry" | "asset" | "base" | Pick<ModelInput, "column" | "of" | "part">

export type Score =
  { odds: Price; missing: null } | { odds: null; missing: Missing }

/** All series share one registry, so its id does not tell whose row it is. */
const isOfAsset = ({ asset }: VariableModel, rows: ScoreRows): boolean =>
  rows.ticker.split("-", 1)[0] === asset &&
  (rows.market === null || rows.market.of === rows.ticker)

const none = (missing: Missing): Score => ({ odds: null, missing })

function numberOf(
  { columns, ...rows }: ScoreRows,
  { column, of, part }: Pick<ModelInput, "column" | "of" | "part">
): number | null {
  const found = rows[of]?.[part][columns[of].indexOf(column)]
  return found === undefined || found === null || !Number.isFinite(found)
    ? null
    : found
}

/** A price in 1/10,000, never 0 or 1: in `MarketBars.odds` 0 stands for no odds. */
const toPrice = (odds: number): Price =>
  Math.min(PRICE_ONE - 1, Math.max(1, Math.round(odds * PRICE_ONE)))

/**
 * The base as log-odds. A column holds them already. Our own odds are taken as the simulator
 * keeps them (`toPrice`), so that a bot and a replay that agree to 1/10,000 give the same
 * answer. A settled 0 or 1 is not refused: `logit` has its floor (`LEAST_ODDS`).
 */
function baseOf(
  { base }: VariableModel,
  pricing: number | null,
  rows: ScoreRows
): number | null {
  if ("column" in base)
    return numberOf(rows, { column: base.column, of: "market", part: "raw" })
  // Also refuses NaN: no comparison with it is true.
  return pricing !== null && pricing >= 0 && pricing <= 1
    ? logit(toPrice(pricing) / PRICE_ONE)
    : null
}

/**
 * `model` has to have come through `parseModel`. `pricing` is the probability of YES by our own
 * pricing model, the one that `model.base.pricing` names. A model with a column as its base does
 * not read it.
 */
export function score(
  model: VariableModel,
  pricing: number | null,
  rows: ScoreRows
): Score {
  if (rows.registry !== model.registry.id) return none("registry")
  if (!isOfAsset(model, rows)) return none("asset")
  const base = baseOf(model, pricing, rows)
  if (base === null) return none("base")
  // There is one form. Another one has no `inputs`, so it will not compile until it is scored here.
  const { intercept, inputs } = model.form
  let sum = base + intercept
  for (const input of inputs) {
    const x = numberOf(rows, input)
    const { column, of, part, center, scale, clip, weight } = input
    if (x === null) return none({ column, of, part })
    sum += weight * Math.min(clip, Math.max(-clip, (x - center) / scale))
  }
  return { odds: toPrice(sigmoid(sum)), missing: null }
}
