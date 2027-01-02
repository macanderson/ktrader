/**
 * The record of a prediction that a bot decided by: which model gave which odds, from which inputs, how old
 * each was, and Kalshi's price at the same moment. One line of JSON for each decision
 * (`packages/db/src/bot-predictions.ts` says where), written before the result is known and never changed.
 *
 * It has the inputs themselves beside their hash, so that `rebuiltOdds` can make the same odds again with the
 * code of today. Nothing decides by a row, and nothing may wait for one.
 *
 * Not in it yet: a range whose coverage was checked. `low` and `high` are null until a model states one.
 *
 * Times are epoch milliseconds by the bot's clock, prices YES prices in 1/10,000 dollar, and odds run from 0 to 1.
 */
import type { MarketView } from "../engine"
import { pulled } from "../learning/trust"
import { QUOTE_MS } from "../live/hour"
import { impliedOdds } from "../market"
import { fairValue } from "../pricing/fair-value"
import { ENGINE_VERSION } from "../pricing/engine-version"
import { numbersOf } from "../pricing/nightly"
import type { Rule } from "../rule"
import { tailsOf } from "../rules/ladder"
import { sha256 } from "../strategy/sha256"
import type { Price } from "../units"
import type { TurnOutcome } from "./turn-counts"

/**
 * Everything that odds are made from, in the order of the hash. An input of which the catalog of variables has the same
 * number keeps its name and version there (`packages/core/src/variables/`, the facts of a contract). The others are
 * the engine's own. Another meaning is another version, and a new input goes to the end.
 */
export const ODDS_INPUTS = [
  /** 1 for an up-or-down contract, otherwise 0. */
  { name: "is_updown", version: 1 },
  { name: "floor_strike", version: 1 },
  { name: "cap_strike", version: 1 },
  /** 1 when a number exactly at the lower strike pays YES, otherwise 0. Null without one. */
  { name: "tie_pays_yes", version: 1 },
  { name: "settled_decimals", version: 1 },
  /** 1 when the odds have the tails of a 15-minute contract whatever the contract is: `Tails`. */
  { name: "has_window_tails", version: 1 },
  /** `OddsBasis.mean` and `sd`, in index dollars. */
  { name: "average_mean", version: 1 },
  { name: "average_sd", version: 1 },
  /** `OddsBasis.share`. */
  { name: "own_odds_share", version: 1 },
  /** Kalshi's best prices, while they are fresh enough for odds. */
  { name: "kalshi_bid", version: 1 },
  { name: "kalshi_ask", version: 1 },
  /** What a package of contract types or a model over variables answered. Its own inputs are not known here. */
  { name: "package_odds", version: 1 },
  { name: "package_blended", version: 1 },
] as const satisfies readonly { name: string; version: number }[]

export type OddsInput = (typeof ODDS_INPUTS)[number]["name"]
export type OddsInputs = Record<OddsInput, number | null>

/** Why the odds are Kalshi's price and no more. */
export type FallbackReason =
  /** No forecast, no strike, no answer of the package, or a variable that the model lacks. */
  | "no_own_odds"
  /** There are some, but they rest on an old price of the coin or on that of one exchange, or not on the numbers that the rule asks for. */
  | "own_odds_not_trusted"
  /** Nothing to blend them with. Then there are no odds at all. */
  | "no_kalshi_price"

/** What was decided: a turn of a rule that has turns, an order or a cancel of any other, or its one look a minute that is kept (`sample`). */
export type PredictionUse = "turn" | "order" | "cancel" | "sample"

export interface PredictionRow {
  kind: "prediction"
  /** One for each run, strategy, market, moment and use. */
  id: string
  runId: string
  /** The strategy of a run with several. */
  leg: string | null
  ticker: string
  event: string
  series: string
  openTs: number
  closeTs: number
  /** When the bot looked at what stands below. Of a turn that is the look it was decided at, which can be long before it was told. */
  madeAt: number
  use: PredictionUse
  /** When the turn began, as in the ledger of the turns. Null for any other use. */
  turn: number | null
  /** What a turn came to. Null for any other use. */
  outcome: TurnOutcome | null
  /** The orders that this look placed in the market, by `clientId`. Empty when it placed none, and of a turn that was told at a later look. */
  decisionOf: string[]
  /** Which of the two odds the rule compares with the price. Null for a rule that goes by none. */
  goesBy: "model" | "blended" | null
  modelId: string
  modelVersion: string
  role: "champion" | "shadow" | "baseline"
  inputs: OddsInputs
  /** `hashOf` the inputs. */
  inputsHash: string
  /** How old each input was at `madeAt`, in milliseconds. One that does not age, or whose age nobody knows, is left out. */
  ages: Partial<Record<OddsInput, number>>
  kalshi: { bid: Price | null; ask: Price | null; implied: number | null }
  /** The model's own odds of YES. Null where it has none that it trusts. */
  raw: number | null
  /** The odds of YES that count: `raw` blended with Kalshi's, or Kalshi's alone for a `fallback`. Equal to `raw` for a model that blends nothing. */
  blended: number | null
  low: number | null
  high: number | null
  /** One standard error of `blended` from not knowing the share of our odds better. It is no range of the odds. */
  shareError: number | null
  /** `OddsBasis.liveliness`. */
  liveliness: number | null
  state: "ok" | "fallback"
  why: FallbackReason | null
}

/** Rows that are not there, so that nobody takes the log for whole. */
export interface PredictionsLost {
  kind: "predictions_lost"
  ts: number
  /** Dropped because the store did not answer for too long. */
  lines: number
  /** Predictions that could not be written down at all. */
  faults: number
}

/** What the trader hands over of one decision. Cheap to make: everything is worked out later, by `predictionRow`. */
export interface PredictionSeen {
  runId: string
  leg: string | null
  rule: Pick<Rule, "entry" | "market">
  /** The look that it was decided at. Nobody changes one. */
  view: MarketView
  use: PredictionUse
  turn: number | null
  outcome: TurnOutcome | null
  decisionOf: string[]
}

/** The hash over name, version and value of every input. JSON brings each number back as it was, so a saved row gives the same one. */
export const hashOf = (inputs: OddsInputs): string =>
  sha256(
    ODDS_INPUTS.map(
      ({ name, version }) => `${name}_v${version}=${inputs[name] ?? "null"}`
    ).join("\n")
  )

const DAY = 86_400_000
/** Odds that are not made by this engine: by a package, or by a model over variables (`models/`). A row names them by these. */
const isForeign = (numbers: string | undefined): boolean =>
  numbers === "package" || numbers === "variables"

interface Model {
  id: string
  version: string
  isForeign: boolean
  /** Whether `blended` is a number of its own. */
  blends: boolean
}

/** Whose odds a rule was shown. Those from other numbers or with other tails are other odds, so they have a name of their own. */
function modelFor(
  rule: PredictionSeen["rule"],
  { nightTs }: { nightTs?: number | null }
): Model {
  const { entry } = rule
  const numbers = numbersOf(rule)
  if (numbers !== undefined && isForeign(numbers))
    return {
      id: numbers,
      version: (entry.kind === "edge" && entry.modelVersion) || "unknown",
      isForeign: true,
      // A model over variables says one number. `view.blended` is then not its own.
      blends: numbers === "package",
    }
  const tails = tailsOf(rule)
  const parts = [
    "engine",
    ...(nightTs == null ? [] : ["nightly"]),
    ...(tails === undefined ? [] : ["window-tails"]),
  ]
  return {
    id: parts.join("-"),
    version: ENGINE_VERSION,
    isForeign: false,
    blends: tails === undefined,
  }
}

function inputsOf({ rule, view }: PredictionSeen, model: Model): OddsInputs {
  const { spec, basis = null } = view
  const isPriced = view.quoteAgeMs <= QUOTE_MS
  return {
    is_updown: spec.kind === "updown" ? 1 : 0,
    floor_strike: spec.floorStrike,
    cap_strike: spec.capStrike,
    tie_pays_yes:
      spec.floorStrike === null ? null : spec.floorInclusive ? 1 : 0,
    settled_decimals: spec.decimals ?? 2,
    has_window_tails: tailsOf(rule) === undefined ? 0 : 1,
    average_mean: basis?.mean ?? null,
    average_sd: basis?.sd ?? null,
    own_odds_share: basis && model.blends ? basis.share : null,
    kalshi_bid: isPriced ? view.bid : null,
    kalshi_ask: isPriced ? view.ask : null,
    package_odds: model.isForeign ? view.model : null,
    package_blended: model.isForeign && model.blends ? view.blended : null,
  }
}

function agesOf(
  { ts, quoteAgeMs, indexTs, minuteTs, nightTs }: SeenView,
  inputs: OddsInputs,
  model: Model
): PredictionRow["ages"] {
  const since = (then: number | null | undefined): number | null =>
    then == null ? null : Math.round(ts - then)
  const price = Number.isFinite(quoteAgeMs) ? Math.round(quoteAgeMs) : null
  const ages: Partial<Record<OddsInput, number | null>> = {
    average_mean: since(indexTs),
    // The swing is as old as the newest minute in it.
    average_sd: since(minuteTs),
    // Both are learned at midnight UTC.
    own_odds_share: since(nightTs ?? Math.floor(ts / DAY) * DAY),
    kalshi_bid: price,
    kalshi_ask: price,
    // A package answers every minute. No view says of which second the variables of a model are.
    package_odds: model.id === "package" ? since(minuteTs) : null,
    package_blended: since(minuteTs),
  }
  return Object.fromEntries(
    Object.entries(ages).filter(
      ([name, age]) => age !== null && inputs[name as OddsInput] !== null
    )
  )
}

type SeenView = MarketView & { nightTs?: number | null }

export function predictionRow(seen: PredictionSeen): PredictionRow {
  const { runId, leg, rule, use, turn, outcome, decisionOf } = seen
  const view: SeenView = seen.view
  const { spec, ts, bid, ask, model: raw } = view
  const basis = view.basis ?? null
  const model = modelFor(rule, view)
  const inputs = inputsOf(seen, model)
  const implied = impliedOdds({
    bid: inputs.kalshi_bid,
    ask: inputs.kalshi_ask,
  })
  // Those of others need not be blended.
  const own =
    model.blends && !(model.isForeign && view.blended === null)
      ? view.blended
      : raw
  const why: FallbackReason | null =
    raw === null
      ? basis && !model.isForeign
        ? "own_odds_not_trusted"
        : "no_own_odds"
      : own === null
        ? "no_kalshi_price"
        : null
  return {
    kind: "prediction",
    id: [runId, leg ?? "", spec.ticker, ts, use].join("/"),
    ...{ runId, leg },
    ticker: spec.ticker,
    event: spec.eventTicker,
    series: spec.seriesTicker,
    ...{ openTs: spec.openTs, closeTs: spec.closeTs, madeAt: ts },
    ...{ use, turn, outcome, decisionOf },
    goesBy: rule.entry.kind === "edge" ? rule.entry.odds : null,
    modelId: model.id,
    modelVersion: model.version,
    role: "champion",
    inputs,
    inputsHash: hashOf(inputs),
    ages: agesOf(view, inputs, model),
    kalshi: { bid, ask, implied },
    raw,
    blended: why === null ? own : implied,
    ...{ low: null, high: null },
    shareError: (why === null && model.blends && basis?.error) || null,
    liveliness: basis?.liveliness ?? null,
    state: why === null ? "ok" : "fallback",
    why,
  }
}

/** The odds of a row, made again. */
export interface Rebuilt {
  inputsHash: string
  raw: number | null
  blended: number | null
}

/**
 * Makes the odds of a row again from its inputs, with the code of today. Null for odds that this code cannot make: those of
 * a package or of a model over variables, and those of another version of the engine.
 *
 * The inputs say what the odds were made from and not whether they were trusted. So where the row has none of our own, only
 * Kalshi's price is made again.
 */
export function rebuiltOdds({
  inputs,
  modelId,
  modelVersion,
  raw: saved,
}: Pick<
  PredictionRow,
  "inputs" | "modelId" | "modelVersion" | "raw"
>): Rebuilt | null {
  const inputsHash = hashOf(inputs)
  const market = impliedOdds({ bid: inputs.kalshi_bid, ask: inputs.kalshi_ask })
  if (saved === null) return { inputsHash, raw: null, blended: market }
  if (isForeign(modelId) || modelVersion !== ENGINE_VERSION) return null
  const { average_mean: mean, average_sd: sd } = inputs
  if (mean === null || sd === null) return null
  const fair = fairValue(
    {
      ticker: "",
      kind: inputs.is_updown === 1 ? "updown" : "above",
      closeTs: 0,
      floorStrike: inputs.floor_strike,
      capStrike: inputs.cap_strike,
      floorInclusive: inputs.tie_pays_yes === 1,
      decimals: inputs.settled_decimals ?? undefined,
    },
    { ts: 0, closeTs: 0, mean, sd },
    inputs.has_window_tails === 1 ? "window" : undefined
  )
  const raw = fair?.yes ?? null
  const { own_odds_share: share } = inputs
  const blended =
    share === null || raw === null
      ? raw
      : market === null
        ? null
        : pulled(market, raw, share)
  return { inputsHash, raw, blended }
}

/** Rebuilt odds further off than this are other odds. */
const SAME = 1e-9
const isSame = (a: number | null, b: number | null): boolean =>
  a === null || b === null ? a === b : Math.abs(a - b) <= SAME

/** What is wrong with a row when it is made again: `hash` or `odds`. Null when it is the same, and `unknown` when this code cannot make it. */
export function rebuildProblem(
  row: PredictionRow
): "hash" | "odds" | "unknown" | null {
  // Also of odds that cannot be made again.
  if (hashOf(row.inputs) !== row.inputsHash) return "hash"
  const again = rebuiltOdds(row)
  if (again === null) return "unknown"
  return isSame(again.raw, row.raw) && isSame(again.blended, row.blended)
    ? null
    : "odds"
}
