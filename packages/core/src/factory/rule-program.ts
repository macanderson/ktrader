/**
 * A JSON rule as a program, so that fakes, plants and rules go the same way through the judge as any
 * other candidate (`program.ts`). Were they replayed by another path, a leak in the programs' path would
 * let a worthless program pass and never a fake.
 *
 * It builds the past of each market from what it is told, and learns how far our odds can be trusted from
 * the results as they come. `program.test.ts` holds its trades against those of `replayRun`.
 *
 * A rule that names a model over variables gets the model, and this scores the numbers it is told, as
 * `models/bars.ts` does on saved markets. The odds that a bar came with are then only a model's base.
 */
import type { MarketBars } from "../backtest"
import type { Intent, MarketView } from "../engine"
import { learnFrom, trustAt } from "../learning/trust"
import type { Learned, Trust } from "../learning/trust"
import { STANDARD_FEES } from "../risk/account"
import {
  barOdds,
  pricingOf,
  hasNightlyBeside,
  NIGHTLY_BESIDE,
} from "../models/bars"
import { modelHash } from "../models/model"
import type { VariableModel } from "../models/model"
import type { Rule } from "../rule"
import { isLadder } from "../rules/ladder"
import { showBar, viewOf } from "../sim/contract-books"
import type { Now } from "../sim/contract-books"
import { noSavedOdds } from "../sim/backtest"
import { NEW_RULE_STATE, stepRule } from "../sim/rule-engine"
import type { RuleState } from "../sim/rule-engine"
import type { PlantInput } from "./planted-days"
import { bandsOf } from "./program"
import type { Look, News, OpenedMarket, Program } from "./program"
import { toldNumbers } from "./told-numbers"

interface Known {
  bars: MarketBars
  now: Now
  view: MarketView
  state: RuleState
  /** Learned by the first look. It stays for the life of the market, as in a backtest. */
  trust: Trust | null
  isTraded: boolean
}

/** A model that a rule may name, and the id of the index that its series settles on. */
export interface RuleModel {
  model: VariableModel
  /** Null when the model reads none. The numbers of the index are told under it. */
  index: string | null
}

const byHash = (models: readonly RuleModel[]): Map<string, RuleModel> =>
  new Map(models.map((one) => [modelHash(one.model), one]))

/** The models that the rule names, of those that are at hand. */
function namedBy(rule: Rule, models: readonly RuleModel[]) {
  const found = byHash(models)
  const { entry, stakeModelVersion } = rule
  return {
    entry:
      entry.kind === "edge" && entry.numbers === "variables"
        ? found.get(entry.modelVersion ?? "")
        : undefined,
    stake: found.get(stakeModelVersion ?? ""),
  }
}

/** Why this rule cannot run as a program. Null when it can. */
export function ruleProgramProblem(
  rule: Rule,
  models: readonly RuleModel[] = []
): string | null {
  if (isLadder(rule)) return "It trades the hour as one market."
  // `startReplay` gives the bid that a turn begins with a clock of its own.
  if (
    rule.every !== undefined &&
    (rule.order.kind !== "take" || rule.order.bidFirst !== undefined)
  )
    return "It buys in turns and waits with a bid."
  const named = namedBy(rule, models)
  for (const one of [named.entry, named.stake])
    if (
      one &&
      one.index === null &&
      one.model.form.inputs.some(({ of }) => of === "index")
    )
      return "Its model reads an index, and none is named."
  // The bars have no odds of a package or of a model, and those they have are not that.
  return noSavedOdds(rule, {
    hasEntryModel: named.entry !== undefined,
    hasStakeModel: named.stake !== undefined,
  })
}

function emptyBars({
  series: _,
  isTraded: __,
  hasNightly: ___,
  history,
  ...market
}: OpenedMarket & { closeTs: number }): MarketBars {
  const bars = Math.ceil((market.closeTs - market.openTs) / market.stepMs)
  return {
    ...market,
    history: Float64Array.from(history),
    bid: new Uint16Array(bars),
    ask: new Uint16Array(bars),
    low: new Uint16Array(bars),
    high: new Uint16Array(bars),
    odds: new Uint16Array(bars),
    bigNet: new Float32Array(bars),
    index: new Float64Array(bars),
    // Nobody reads it before `see` brings the result.
    result: "no",
  }
}

/** The program that trades `rule`. One program goes through one run of days. */
export function ruleProgram(
  rule: Rule,
  {
    delayMs,
    fees = STANDARD_FEES,
    bands,
    models = [],
  }: { delayMs: number; models?: readonly RuleModel[] } & Pick<
    PlantInput,
    "fees" | "bands"
  >
): Program {
  const problem = ruleProgramProblem(rule, models)
  if (problem !== null)
    throw new Error(`This rule cannot run as a program. ${problem}`)
  const known = new Map<string, Known>()
  const learns = rule.entry.kind === "edge" && rule.entry.odds === "blended"
  let learned: Learned | null = null
  const named = namedBy(rule, models)
  const numbers = toldNumbers()
  /** The odds of one of the rule's models at the end of a bar of this market. */
  const oddsAtEnd = (
    { model, index }: RuleModel,
    { bars }: Known,
    bar: number,
    own: number
  ): number => {
    const end = Math.min(bars.closeTs, bars.openTs + (bar + 1) * bars.stepMs)
    return barOdds(
      model,
      bars.ticker,
      pricingOf(model, bars, own),
      numbers.rows(model, bars.ticker, index, end)
    )
  }

  return {
    see({ opened, bars, values, results }: News): void {
      if (named.entry || named.stake) numbers.hear(values)
      const ended = results.flatMap(({ ticker, result }) => {
        const one = known.get(ticker)
        known.delete(ticker)
        numbers.forget(ticker)
        return one?.isTraded ? [{ ...one.bars, result }] : []
      })
      if (learns && ended.length > 0)
        learned = learnFrom(learned, ended).learned
      for (const market of opened) {
        const { closeTs } = market
        // No rule trades a kind that can close early.
        if (closeTs === null) continue
        const { numbers: own, hasNightly = false } = market
        for (const one of [named.entry, named.stake])
          if (one && hasNightlyBeside(one.model, { numbers: own, hasNightly }))
            throw new Error(NIGHTLY_BESIDE)
        const now = { ts: market.openTs, bar: -1 }
        const made = emptyBars({ ...market, closeTs })
        if (named.stake)
          made.stakeOdds = {
            modelVersion: rule.stakeModelVersion ?? "",
            odds: new Uint16Array(made.odds.length),
          }
        known.set(market.ticker, {
          bars: made,
          now,
          view: viewOf(made, { fees, bands: bands ?? bandsOf(market) }, now),
          state: NEW_RULE_STATE,
          trust: null,
          isTraded: market.isTraded,
        })
      }
      for (const { ticker, bar, ...told } of bars) {
        const one = known.get(ticker)
        if (!one) continue
        one.now.bar = bar
        for (const column of [
          "bid",
          "ask",
          "low",
          "high",
          "odds",
          "bigNet",
          "index",
        ] as const)
          one.bars[column][bar] = told[column]
        if (named.entry)
          one.bars.odds[bar] = oddsAtEnd(named.entry, one, bar, told.odds)
        if (named.stake && one.bars.stakeOdds)
          one.bars.stakeOdds.odds[bar] = oddsAtEnd(
            named.stake,
            one,
            bar,
            told.odds
          )
      }
    },
    decide({
      ts,
      ticker,
      isBarEnd,
      position,
      orders,
    }: Look): readonly Intent[] {
      const one = known.get(ticker)
      if (!one || one.bars.kind !== rule.market) return []
      one.trust ??= learns ? trustAt(learned, one.bars.openTs) : []
      one.now.ts = ts
      const { trust } = one
      showBar(
        one.view,
        one.bars,
        { trust, isQuiet: () => false },
        one.now,
        isBarEnd
      )
      one.view.position = position
      one.view.orders = orders
      const { state, intents } = stepRule(
        rule,
        one.state,
        one.view,
        undefined,
        delayMs
      )
      one.state = state
      return intents
    },
  }
}
