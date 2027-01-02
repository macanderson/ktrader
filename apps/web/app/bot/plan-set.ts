/**
 * A plan of several strategies as the Bot page edits it, and as the page names
 * it to its server. The page never sends a rule: each strategy names its rule,
 * and the server looks it up. No markup, and at home on both sides.
 */
import type { BotPlan, Rule, RuleMarket } from "@ktrader/core"
import { defaultPlan, planFor, ruleChecksum } from "@ktrader/core"
import type {
  DefaultSeries,
  PlanLeg,
  PlanMarket,
} from "@ktrader/core/plan-legs"
import {
  freeLegId,
  legsKey,
  legsOf,
  rulesOf,
  setProblem,
} from "@ktrader/core/plan-legs"
import {
  findStrategy,
  findVersion,
  STRATEGIES,
  versionName,
  versionOf,
} from "@ktrader/core/strategy/catalog"
import { coinOfTicker, TESTED_SERIES } from "@ktrader/kalshi/coins"
import { DEFAULT_SERIES } from "@ktrader/kalshi/plan-series"

import { marketName } from "../strategies/markets"

import type { BotCommand } from "./api"
import { legName } from "./plan-words"

/** One strategy of a plan, as the page names it to the server. */
export interface SetLeg {
  /** Its name in the ids of its orders. */
  id: string
  /**
   * Names its rule: a name of `strategies/names.ts`, such as `version:learned-odds@5`,
   * or `plan:<checksum>` for a rule that the bot's plan holds already.
   */
  strategy: string
  markets: PlanMarket[]
}

const rulesKey = (plan: BotPlan | null): string =>
  plan === null
    ? "none"
    : plan.kind === "set"
      ? `set-${legsKey(plan.legs)}`
      : `rule-${ruleChecksum(plan.rule)}`

/**
 * Names a plan as it stands. A command that was made for one plan carries it (`onPlan`), so
 * that it is refused once the bot has another plan. Null is a bot that was assigned nothing.
 * The paper run has a name of its own: any change ends it for good, so a page that saw its
 * rule assigned in the ordinary way does not know of it.
 */
export const planKey = (plan: BotPlan | null): string =>
  plan?.kind === "rule" && plan.counted
    ? `counted-${ruleChecksum(plan.rule)}`
    : rulesKey(plan)

/** Whether a bot with this plan trades what is wanted already, on the paper run or not. */
export const tradesAlready = (plan: BotPlan | null, wanted: BotPlan): boolean =>
  rulesKey(plan) === rulesKey(wanted)

/**
 * The same change, made for this plan. For the press after a refusal with `botNow`: the
 * person has seen by then what the change replaces.
 */
export const madeFor = <T extends BotCommand>(
  command: T,
  plan: BotPlan | null
): T & { onPlan: string } => ({ ...command, onPlan: planKey(plan) })

const KEPT = "plan:"
const VERSION = "version:"

/** Names a rule that the bot's plan holds already. */
export const keptRef = (rule: Rule): string => `${KEPT}${ruleChecksum(rule)}`

/**
 * The rule that a name of the kind `plan:<checksum>` stands for. Null when the
 * plan does not hold that rule any more, and undefined for a name of another kind.
 */
export function keptRule(
  strategy: string,
  plan: BotPlan | null
): Rule | null | undefined {
  if (!strategy.startsWith(KEPT)) return undefined
  const rules = rulesOf(plan ?? defaultPlan())
  return rules.find((rule) => keptRef(rule) === strategy) ?? null
}

/** How the page names a rule: as its version of the catalog when it is that very rule, and else as a rule of the plan. */
export function strategyOf(rule: Rule): string {
  const version = versionOf(rule)
  return version !== null && ruleChecksum(version.rule) === ruleChecksum(rule)
    ? `${VERSION}${version.id}`
    : keptRef(rule)
}

/** The rule behind a name, as far as a page can know it: a version of the catalog, or a rule of the plan. Null for any other. */
export function ruleNamed(strategy: string, plan: BotPlan | null): Rule | null {
  const kept = keptRule(strategy, plan)
  if (kept !== undefined) return kept
  return strategy.startsWith(VERSION)
    ? (findVersion(strategy.slice(VERSION.length))?.rule ?? null)
    : null
}

/* What the server reads */

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/** A short word without a blank. Anything longer was not written by the page. */
const isName = (value: unknown, longest: number): value is string =>
  typeof value === "string" &&
  value !== "" &&
  value.length <= longest &&
  !/\s/.test(value)

/**
 * Whether this has the shape of what the page sends for a plan of several
 * strategies. What is wrong with the plan itself is `setProblem`'s to say, in words.
 */
export const isSetLegs = (value: unknown): value is SetLeg[] =>
  Array.isArray(value) &&
  value.every(
    (leg) =>
      isRecord(leg) &&
      isName(leg.id, 64) &&
      isName(leg.strategy, 200) &&
      Array.isArray(leg.markets) &&
      leg.markets.every(
        (market) =>
          isRecord(market) &&
          isName(market.series, 64) &&
          typeof market.share === "number" &&
          Number.isFinite(market.share) &&
          (market.grows === undefined || market.grows === true)
      )
  )

/** The same strategies with nothing else in them: what is written to the list of commands. */
export const onlyLegs = (legs: readonly SetLeg[]): SetLeg[] =>
  legs.map(({ id, strategy, markets }) => ({
    id,
    strategy,
    markets: markets.map(({ series, share, grows }) => ({
      series,
      share,
      ...(grows && { grows }),
    })),
  }))

/**
 * The strategies with their rules. Null when one of the rules is not there any
 * more. `find` looks up every name that is not a rule of the plan, and may reject.
 */
export async function legsFor(
  sent: readonly SetLeg[],
  plan: BotPlan | null,
  find: (strategy: string) => Promise<Rule | null>
): Promise<PlanLeg[] | null> {
  const legs: PlanLeg[] = []
  for (const { id, strategy, markets } of onlyLegs(sent)) {
    const kept = keptRule(strategy, plan)
    const rule = kept === undefined ? await find(strategy) : kept
    if (rule === null) return null
    legs.push({ id, rule, markets })
  }
  return legs
}

/**
 * The plan that these strategies make. One strategy with the whole stake on the
 * series that a plan with one rule trades is such a plan: the bot trades it as
 * before, with the same order ids and one record.
 */
export function planOfLegs(
  legs: readonly PlanLeg[],
  defaults: DefaultSeries = DEFAULT_SERIES
): BotPlan {
  const [only] = legs
  const [market] = only?.markets ?? []
  const isOneRule =
    legs.length === 1 &&
    only !== undefined &&
    only.markets.length === 1 &&
    market !== undefined &&
    market.share === 1 &&
    market.series === defaults[only.rule.market]
  return isOneRule ? planFor(only.rule) : { kind: "set", legs: [...legs] }
}

/* What the page edits */

/** One coin of a strategy in the editor. */
export interface EditMarket {
  series: string
  /** The share of the stake in percent, as typed. Null while it is empty, NaN while it is no number. */
  percent: number | null
  /** The share that the plan holds for this line. Null for a line that was added. */
  was: number | null
  /** True for a share of an added line that is the owner's: another rule on the line does not change it. */
  isOwn?: true
  /** `PlanMarket.grows`. Kept while the share is 100 or more, where it means nothing and is not sent. */
  grows?: true
}

/** One strategy in the editor. */
export interface EditLeg {
  /** Its name in the plan as it stands. Null for one that was added, and for one that gets a new name. */
  id: string | null
  /** Names its rule, as `SetLeg.strategy` does. */
  strategy: string
  markets: EditMarket[]
}

/** 50 for half the stake. Four decimals at most. */
export const percentOf = (share: number): number =>
  Number((share * 100).toFixed(4))

/** The share behind a number of percent. Null when it is not above zero. */
export const shareOf = (percent: number | null): number | null =>
  percent !== null && Number.isFinite(percent) && percent > 0
    ? Number((percent / 100).toFixed(6))
    : null

/** A line that was left as it is keeps the very share that the plan holds. */
const shareOfLine = ({ percent, was }: EditMarket): number | null =>
  was !== null && percent === percentOf(was) ? was : shareOf(percent)

/** The editor's strategies for a plan. Without a plan they are what a first start would take. */
export const editOf = (plan: BotPlan | null): EditLeg[] =>
  legsOf(plan ?? defaultPlan(), DEFAULT_SERIES).map(
    ({ id, rule, markets }) => ({
      id,
      strategy: strategyOf(rule),
      markets: markets.map(({ series, share, grows }) => ({
        series,
        percent: percentOf(share),
        was: share,
        ...(grows && { grows }),
      })),
    })
  )

/**
 * The series that the editor offers for a rule on this kind of market: the ones
 * that a rule was tested on. The first is the one that a plan with one rule
 * trades. The bot trades whatever series a plan names, so a line keeps a series
 * from outside this list (`coinChoices`).
 */
export function seriesFor(market: RuleMarket): string[] {
  const first = DEFAULT_SERIES[market]
  const others =
    market === "updown" ? TESTED_SERIES.map(({ series }) => series) : []
  return [...new Set([...(first === undefined ? [] : [first]), ...others])]
}

/** One entry of a list to choose from. */
export interface PlanChoice {
  value: string
  label: string
  group?: string
}

const NOT_HELD = "A rule that the plan no longer holds"

/**
 * The rules to choose from: what the plan holds that is no version of the
 * catalog, then every version of the catalog that the owner did not delete (`gone`, by
 * `bodyHash`), under its strategy. `now` is what the strategy names at the moment, and it
 * is always one of the choices.
 */
export function strategyChoices(
  plan: BotPlan | null,
  now: string,
  gone: readonly string[] = []
): PlanChoice[] {
  const held = rulesOf(plan ?? defaultPlan())
  const kept = new Map(
    held
      .filter((rule) => strategyOf(rule).startsWith(KEPT))
      .map((rule) => [keptRef(rule), legName(rule)])
  )
  // A deleted version stays a choice for the plan that holds it.
  const heldIds = new Set(held.map(strategyOf))
  const catalog = STRATEGIES.flatMap(({ name, versions }) =>
    versions
      .filter(
        ({ id, hash }) => !gone.includes(hash) || heldIds.has(`${VERSION}${id}`)
      )
      .map((version) => ({
        value: `${VERSION}${version.id}`,
        label: versionName(version),
        group: name,
      }))
  )
  const choices: PlanChoice[] = [
    ...[...kept].map(([value, label]) => ({
      value,
      label,
      group: "Assigned now",
    })),
    ...catalog,
  ]
  return choices.some(({ value }) => value === now)
    ? choices
    : [{ value: now, label: NOT_HELD }, ...choices]
}

/** The coins to choose from on one line of a strategy: those that fit its rule, and the one the line names now. */
export function coinChoices(
  strategy: string,
  plan: BotPlan | null,
  now: string
): PlanChoice[] {
  const rule = ruleNamed(strategy, plan)
  const fits = rule === null ? [] : seriesFor(rule.market)
  return [...new Set([...fits, now])].map((series) => ({
    value: series,
    label: marketName(series, rule),
  }))
}

/**
 * One more strategy: the rule of the last one, on the first coin that fits it
 * and that no strategy with this rule trades yet, with the last one's share.
 */
export function addLeg(
  legs: readonly EditLeg[],
  plan: BotPlan | null
): EditLeg[] {
  const last = legs.at(-1)
  const strategy = last?.strategy ?? strategyOf(defaultPlan().rule)
  const rule = ruleNamed(strategy, plan)
  const fits = rule === null ? [] : seriesFor(rule.market)
  const taken = new Set(
    legs
      .filter((leg) => leg.strategy === strategy)
      .flatMap(({ markets }) => markets.map(({ series }) => series))
  )
  const before = last?.markets.at(-1)
  const series =
    fits.find((one) => !taken.has(one)) ??
    fits[0] ??
    before?.series ??
    seriesFor("updown")[0] ??
    ""
  const percent = before?.percent ?? 100
  const grows = before?.grows
  const line = { series, percent, was: null, ...(grows && { grows }) }
  return [...legs, { id: null, strategy, markets: [line] }]
}

/** The share that a rule's strategy starts with, in percent (`startShare` in the catalog). It is only where the form starts. */
const startPercent = (rule: Rule | null): number => {
  const version = rule === null ? null : versionOf(rule)
  const strategy = version === null ? null : findStrategy(version.strategyId)
  return percentOf(strategy?.startShare ?? 1)
}

/**
 * The strategy with another rule. Where the new rule cannot trade one of its
 * coins, the strategy moves to the first coin that the rule can trade, and
 * gets a new name there. A line that was added takes the share that the new rule's
 * strategy starts with, when the old one starts with another. A share that the plan
 * holds or that the owner typed stays.
 */
export function withStrategy(
  leg: EditLeg,
  strategy: string,
  plan: BotPlan | null
): EditLeg {
  const rule = ruleNamed(strategy, plan)
  const start = startPercent(rule)
  const isOther = start !== startPercent(ruleNamed(leg.strategy, plan))
  const markets = leg.markets.map((market) =>
    isOther && market.was === null && !market.isOwn
      ? { ...market, percent: start }
      : market
  )
  const fits = rule === null ? null : seriesFor(rule.market)
  if (fits === null || markets.every(({ series }) => fits.includes(series)))
    return { ...leg, strategy, markets }
  const [first] = markets
  const isOwn = first !== undefined && (first.was !== null || first.isOwn)
  return {
    id: null,
    strategy,
    markets: [
      {
        series: fits[0] ?? first?.series ?? "",
        percent: first?.percent ?? start,
        was: null,
        ...(isOwn && { isOwn }),
        ...(first?.grows && { grows: first.grows }),
      },
    ],
  }
}

/**
 * The strategy with another coin on one of its lines. A strategy that trades
 * one coin is named after it, so on another coin it gets a new name: its record
 * and the measure of its edge start again there.
 */
export function withSeries(
  leg: EditLeg,
  line: number,
  series: string
): EditLeg {
  const markets = leg.markets.map((market, at) =>
    at === line ? { ...market, series } : market
  )
  return { ...leg, id: leg.markets.length === 1 ? null : leg.id, markets }
}

/** The strategy with another share on one of its lines. */
export const withPercent = (
  leg: EditLeg,
  line: number,
  percent: number | null
): EditLeg => ({
  ...leg,
  markets: leg.markets.map((market, at) =>
    at === line
      ? { ...market, percent, ...(market.was === null && { isOwn: true }) }
      : market
  ),
})

/** The strategy with a share that grows, or one that only falls, on one of its lines. */
export const withGrows = (
  leg: EditLeg,
  line: number,
  grows: boolean
): EditLeg => ({
  ...leg,
  markets: leg.markets.map((market, at) => {
    if (at !== line) return market
    const rest = { ...market }
    delete rest.grows
    return grows ? { ...rest, grows } : rest
  }),
})

/** What the editor's strategies come to. */
export type ParsedEdit =
  | {
      ok: true
      /** What the page sends. */
      legs: SetLeg[]
      /** What the bot's commands will hold. */
      plan: BotPlan
    }
  | {
      ok: false
      /** What is wrong with a share, by strategy and by line. Null where nothing is. */
      shares: (string | null)[][]
      /** What else is wrong, in one sentence. Null when only shares are. */
      problem: string | null
    }

export const BAD_SHARE =
  "Enter a share above zero, in percent. 100 is the whole stake."

/** What a strategy is named after: the coin of its first line. */
const hintOf = (series: string | undefined): string =>
  series === undefined ? "" : (coinOfTicker(series)?.id ?? series)

/**
 * Reads the editor. Every strategy that has no name gets one after its coin,
 * and the whole is checked the way the bot checks a plan.
 */
export function parseEdit(
  edit: readonly EditLeg[],
  plan: BotPlan | null
): ParsedEdit {
  const sizes = edit.map(({ markets }) => markets.map(shareOfLine))
  const shares = sizes.map((lines) =>
    lines.map((share) => (share === null ? BAD_SHARE : null))
  )
  if (shares.some((lines) => lines.some((one) => one !== null)))
    return { ok: false, shares, problem: null }
  const taken = edit.flatMap(({ id }) => (id === null ? [] : [{ id }]))
  const legs: SetLeg[] = []
  const withRules: PlanLeg[] = []
  for (const [index, { id, strategy, markets }] of edit.entries()) {
    const rule = ruleNamed(strategy, plan)
    if (rule === null)
      return {
        ok: false,
        shares,
        problem: `Strategy ${index + 1} names a rule that is not there any more. Choose another one.`,
      }
    const name = id ?? freeLegId(taken, hintOf(markets[0]?.series))
    if (id === null) taken.push({ id: name })
    const sized = markets.map(({ series, grows }, line) => {
      const share = sizes[index]?.[line] ?? 0
      return { series, share, ...(grows && share < 1 && { grows }) }
    })
    legs.push({ id: name, strategy, markets: sized })
    withRules.push({ id: name, rule, markets: sized })
  }
  const problem = setProblem(withRules)
  return problem === null
    ? { ok: true, legs, plan: planOfLegs(withRules) }
    : { ok: false, shares, problem }
}
