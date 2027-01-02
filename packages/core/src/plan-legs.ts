/**
 * What a bot trades: one rule, or a set of rules side by side.
 *
 * A set has one leg for each strategy. A leg names its rule and the series of
 * contracts that the rule trades, each with a share of the stake. All legs trade
 * one account, so what one of them makes is there for the others at once.
 *
 * `legsOf` is the only way to read what a plan trades. A plan with one rule is
 * one leg without a name on the series for whoever names none, with the whole
 * stake: it trades exactly as it did before there were sets.
 *
 * A leg keeps its own memory, its own orders and its own position on a market.
 * Its name is part of the id of every order it sends, so an order tells by itself
 * which strategy made it.
 */
import type { BotPlan, EdgeStatus } from "./bot"
import { UNKNOWN_SHARD } from "./market"
import type { MarketSpec } from "./market"
import type { StakeShares } from "./money"
import type { Position } from "./orders"
import { contractKind } from "./rule"
import type { Rule, RuleMarket } from "./rule"
import { hashOf, onceForEach } from "./rules/hash"
import { parseRule } from "./rules/schema"
import { entrySize } from "./rules/signal"
import type { EntrySizer } from "./rules/signal"
import type { Micros } from "./units"

/** One series of contracts that a leg trades. */
export interface PlanMarket {
  /** The exchange's ticker of the series. */
  series: string
  /** The share of the stake that the money settings give one trade. 1 is all of it, and more than 1 is allowed. */
  share: number
  /**
   * With it, `share` is where the stake starts, and the trades of the strategy say
   * where it goes: up to a whole stake while they bring in the edge the rule
   * expects, down to nothing when they do not (`readEdge` with `from`). It changes
   * nothing with a share of 1 or more, or while the stakes do not follow the edge.
   * A bot without `knowsGrowth` takes a document with this field for damaged.
   */
  grows?: true
}

/**
 * Where the stake of this market starts to grow from: its share when it grows.
 * 1 when it does not, which is what `readEdge` takes for a part that only falls.
 */
export const growsFrom = ({
  share,
  grows,
}: Pick<PlanMarket, "share" | "grows">): number =>
  grows && share < 1 ? share : 1

/**
 * What the stake of one trade on this market is multiplied by, for the bot and for the
 * test of a set (`sim/account.ts`).
 *
 * @param read The share that `readEdge` says with `growsFrom(market)` as its `from`, or that `from` itself while the stakes do not follow the edge.
 */
export const stakeShares = (
  market: Pick<PlanMarket, "share" | "grows">,
  read: number
): Required<Pick<StakeShares, "edge" | "share">> =>
  // What a part that grows reads is its share itself, so no edge comes off it a second time.
  growsFrom(market) < 1
    ? { edge: 1, share: read }
    : { edge: read, share: market.share }

/** Whether a market of one of these strategies grows. A bot has to know the field to read them. */
export const someGrow = (
  legs: readonly { markets: readonly Pick<PlanMarket, "grows">[] }[]
): boolean => legs.some(({ markets }) => markets.some(({ grows }) => grows))

/** One strategy of a set. */
export interface PlanLeg {
  /** Its name in the ids of its orders: 1 to 8 lower-case letters and digits, and no two legs of a set share one. */
  id: string
  rule: Rule
  markets: PlanMarket[]
}

/** Several rules side by side. Its results never count as proof: a run that counts trades one frozen rule. */
export interface SetPlan {
  kind: "set"
  legs: PlanLeg[]
}

/** The series that a rule trades when its plan names none, for each kind of market. */
export type DefaultSeries = Readonly<Partial<Record<RuleMarket, string>>>

/** A leg as the bot trades it. */
export interface TradedLeg {
  /** Null for the one rule of a plan without legs. Its orders name no leg. */
  id: string | null
  rule: Rule
  markets: readonly PlanMarket[]
}

/** In place of a series: every series that the bot is shown. Only the leg of a single rule can have it. */
export const EVERY_SERIES = "*"

/**
 * What a plan trades. A single rule trades the series that `defaults` names for
 * its kind of market. Where they name none it trades every market of that kind
 * that the bot is shown, as it did before plans named series.
 */
export function legsOf(plan: BotPlan, defaults: DefaultSeries): TradedLeg[] {
  if (plan.kind === "set") return plan.legs
  const series = defaults[plan.rule.market] ?? EVERY_SERIES
  return [{ id: null, rule: plan.rule, markets: [{ series, share: 1 }] }]
}

/** Every rule of a plan, the first leg's first. */
export const rulesOf = (plan: BotPlan): Rule[] =>
  plan.kind === "set" ? plan.legs.map(({ rule }) => rule) : [plan.rule]

/** Every series that a plan names, each once, in the order of the plan. Whoever shows the bot its markets has to follow these. */
export const seriesOfPlan = (
  plan: BotPlan,
  defaults: DefaultSeries
): string[] => [
  ...new Set(
    legsOf(plan, defaults).flatMap(({ markets }) =>
      markets.flatMap(({ series }) => (series === EVERY_SERIES ? [] : [series]))
    )
  ),
]

/** The leg's entry for this market. Null when the leg does not trade it: another series, or another kind of market than its rule is for. */
export const marketOf = (
  { rule, markets }: Pick<TradedLeg, "rule" | "markets">,
  { seriesTicker, kind }: Pick<MarketSpec, "seriesTicker" | "kind">
): PlanMarket | null =>
  kind === contractKind(rule.market)
    ? (markets.find(
        ({ series }) => series === EVERY_SERIES || series === seriesTicker
      ) ?? null)
    : null

/**
 * The exchange (`MarketSpec.shard`) that a bot has to be on to trade these legs:
 * the one that lists the next market of the first leg. Kalshi runs several side by
 * side, keeps the cash, orders and positions of an account apart on each, and may
 * list new markets on another one than before. A bot is on one at a time, so the
 * first leg decides, and legs whose markets are elsewhere wait.
 *
 * Null while no market of the first leg is listed, as for a moment between two
 * windows, and when Kalshi does not say where it is. Then the bot stays where it
 * is: what the other legs trade must not draw it away and back again at the end of
 * every window.
 */
export function shardToTrade(
  legs: readonly Pick<TradedLeg, "rule" | "markets">[],
  specs: Iterable<MarketSpec>,
  now: number
): number | null {
  const [first] = legs
  if (!first) return null
  let next: MarketSpec | null = null
  for (const spec of specs)
    if (
      spec.closeTs > now &&
      (next === null || spec.closeTs < next.closeTs) &&
      marketOf(first, spec) !== null
    )
      next = spec
  return next === null || next.shard === UNKNOWN_SHARD ? null : next.shard
}

const LEG_ID = /^[a-z0-9]{1,8}$/

/** Whether this can name a leg. It becomes part of an order id, which is short and takes few signs. */
export const isLegId = (id: unknown): id is string =>
  typeof id === "string" && LEG_ID.test(id)

/**
 * A name that no leg has yet. With a `hint`, such as the symbol of the coin it
 * trades, the name says what the leg is: "eth", then "eth2". Without one, or with
 * one that makes no name, it is "s1", "s2" and so on.
 */
export function freeLegId(
  legs: readonly Pick<PlanLeg, "id">[],
  hint = ""
): string {
  const taken = new Set(legs.map(({ id }) => id))
  // Room for a number behind it.
  const word = hint
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(0, 6)
  if (word !== "" && !taken.has(word)) return word
  const stem = word === "" ? "s" : word
  let n = word === "" ? 1 : 2
  while (taken.has(`${stem}${n}`)) n++
  return `${stem}${n}`
}

/** One strategy of a run that trades several, as the bot's status shows it. */
export interface LegStatus {
  id: string
  /** What it trades, as `bodyHash` names its rule. */
  strategy: string
  markets: PlanMarket[]
  /** What it made since the run started, after fees, and the fees in that. */
  pnl: Micros
  fees: Micros
  /** How much of the edge that its rule expected its own trades brought in. Null while the size in the rule counts. */
  edge: EdgeStatus | null
}

/** A ticker of a series as an exchange writes one: letters, digits and a few signs, without a blank. */
const isSeries = (series: unknown): series is string =>
  typeof series === "string" && /^[\w.:-]{1,64}$/.test(series)

/** Why a set cannot be traded as it is, in one sentence. Null when it can. */
export function setProblem(legs: readonly PlanLeg[]): string | null {
  if (legs.length === 0) return "The set has no strategy. Add one."
  const seen = new Set<string>()
  for (const [index, { id, rule, markets }] of legs.entries()) {
    const name = `Strategy ${index + 1}`
    if (!isLegId(id))
      return `${name} has a name that does not fit into an order. Use 1 to 8 lower-case letters and digits.`
    if (seen.has(id))
      return `Two strategies of the set are both named "${id}". Give each its own name.`
    seen.add(id)
    const parsed = parseRule(rule)
    if (!parsed.ok) {
      const [first] = parsed.problems
      return `The rule of ${name.toLowerCase()} is not valid${first ? `: ${first.message}` : "."}`
    }
    if (markets.length === 0)
      return `${name} names no series to trade. Add one.`
    const series = new Set<string>()
    for (const market of markets) {
      if (!isSeries(market.series))
        return `${name} names a series without a ticker. Choose the series it trades.`
      if (series.has(market.series))
        return `${name} names the series ${market.series} twice. Keep one of the two.`
      series.add(market.series)
      if (!Number.isFinite(market.share) || market.share <= 0)
        return `${name} has no share above zero for ${market.series}. Set one: 1 is the whole stake.`
    }
  }
  return null
}

/** A name for a set as it is: the same legs, rules, series and shares give the same name. */
export const legsKey = onceForEach(
  (legs: readonly Pick<PlanLeg, "id" | "rule" | "markets">[]): string =>
    hashOf({
      legs: legs.map(({ id, rule, markets }) => ({
        id,
        rule,
        markets: markets.map(({ series, share, grows }) => ({
          series,
          share,
          // Left out where it is not set, so that a set from before keeps its name.
          ...(grows && { grows }),
        })),
      })),
    })
)

/**
 * The sizer of one leg on one market: what `sizeOf` gives, times the share, to
 * the hundredth of a contract. Less than a hundredth buys nothing. With a share
 * of 1 it is `sizeOf` itself, so a plan with one rule sizes as before.
 *
 * @param sizeOf Left out, the size that is written in the rule.
 */
export function shareSizer(
  sizeOf: EntrySizer | undefined,
  share: number
): EntrySizer | undefined {
  if (share === 1) return sizeOf
  const whole = sizeOf ?? entrySize
  return (rule, side, price, view) =>
    // A hair above, so that a share that gives exactly 29 hundredths does not give 28.
    Math.floor(whole(rule, side, price, view) * share + 1e-9)
}

/**
 * The same sizer, asked with another position. A leg's rule sees what the leg
 * bought itself, because a rule sells what it finds. In a run without `ownOnly`
 * (`SizeChoices` in `money.ts`) its stake also counts what the account holds on the
 * market and no leg bought: there that is bought already, whoever bought it.
 *
 * @param sizeOf Left out, the size that is written in the rule.
 * @param position What counts as already bought on the market.
 */
export const sizedWith =
  (sizeOf: EntrySizer | undefined, position: Position): EntrySizer =>
  (rule, side, price, view) =>
    (sizeOf ?? entrySize)(rule, side, price, { ...view, position })

/** Where the memory of a leg's rule on one market is kept. Without a leg it is the ticker, as it always was. */
export const ruleKey = (legId: string | null, ticker: string): string =>
  legId === null ? ticker : `${legId}|${ticker}`

/** The market that a key of `ruleKey` is about. */
export const tickerOfRuleKey = (key: string): string =>
  key.slice(key.indexOf("|") + 1)

/** What stands before the market in the ids of a leg's orders: the run, and the leg when it has a name. */
export const orderPrefix = (runId: string, legId: string | null): string =>
  legId === null ? runId : `${runId}-${legId}`

/**
 * The leg that sent an order, read off the order's own id. Null for an order of a
 * plan with one rule, and for one that this run did not send.
 */
export function legIdOf(
  clientId: string,
  runId: string,
  ticker: string
): string | null {
  if (!clientId.startsWith(`${runId}-`)) return null
  const rest = clientId.slice(runId.length + 1)
  // The same way an order id writes a ticker.
  const market = ticker.replaceAll(".", "_")
  if (rest.startsWith(`${market}-`)) return null
  const at = rest.indexOf(`-${market}-`)
  const id = at < 0 ? null : rest.slice(0, at)
  return isLegId(id) ? id : null
}
