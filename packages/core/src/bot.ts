/**
 * The trading bot as the rest of the app sees it.
 *
 * The bot is a separate process. The web app never places orders: it writes a
 * `BotControl` document and reads `BotStatus`. A stop is carried out by the bot.
 * If the bot itself is gone nobody can carry it out, so waiting orders expire at
 * the exchange within seconds unless the bot renews them.
 *
 * This file holds what both sides have to agree on: the plan, the commands, the
 * status, the lines of the signal log, and the few decisions that both have to
 * make in the same way (may it trade, is the rule the frozen one, what did a
 * signal cost).
 */
import type { EdgeReading } from "./edge-track"
import type { EndedPaperRun } from "./go-live/ended-paper-runs"
import type { PaperRunSummary } from "./go-live/paper-record"
import type { MarketView } from "./engine"
import type { BotAccounts } from "./kalshi-account"
import { combine } from "./learning/trust"
import type { Trust } from "./learning/trust"
import type { MarketSpec, Side } from "./market"
import type { BotMoney } from "./money"
import type {
  BookSide,
  Fill,
  Order,
  OrderStatus,
  Position,
  RiskLimits,
  RunMode,
  StopReason,
} from "./orders"
import { isSaleOrder } from "./orders"
import { rulesOf, setProblem } from "./plan-legs"
import type { EngineSpeed } from "./records/engine-speed"
import type { LegStatus, PlanMarket, SetPlan } from "./plan-legs"
import { feePerContract } from "./fees"
import { roundingIn, STANDARD_FEES } from "./risk/account"
import { contractKind } from "./rule"
import type { Entry, Rule } from "./rule"
import { FAVORITES_PAY_MORE } from "./rules/favorites"
import { isLadder } from "./rules/ladder"
import { onYesScale } from "./rules/side"
import type { EntrySizer } from "./rules/signal"
import { stepLadder } from "./sim/ladder-step"
import { NEW_RULE_STATE, sinceTurn, stepRule } from "./sim/rule-engine"
import { ENGINE_VERSION, engineNeeded } from "./strategy/version"
import type { RuleState } from "./sim/rule-engine"
import type { SpeedReport } from "./records/speed"
import type { TurnReport } from "./records/turn-counts"
import type { TurnReading } from "./sim/turn-reading"
import { FINE_TAILS } from "./ticks"
import { CENT, CONTRACT, DOLLAR, PRICE_ONE, qtyFromContracts } from "./units"
import type { Micros, Price, Qty } from "./units"

/* The plan */

/**
 * Somebody has two bots that trade next to each other: one with paper money and one
 * with real money. Each has its own commands, settings, strategy, books and log.
 */
export type BotSide = "paper" | "real"

/** One rule. `versionOf` in `strategy/catalog` finds the strategy version it belongs to. */
export interface RulePlan {
  kind: "rule"
  rule: Rule
  /**
   * True for a run whose results are meant to count as proof. The bot then
   * refuses to start unless `checksum` names the rule exactly as its own code
   * would trade it, and stops when that changes during the run.
   */
  counted: boolean
  /** `ruleChecksum` of the rule that was frozen. Null for a run that does not count. */
  checksum: string | null
}

/**
 * What a bot trades: one rule, or several side by side (`plan.ts`). Read it with
 * `legsOf`, which gives the same answer for both.
 */
export type BotPlan = RulePlan | SetPlan

/** A plan that trades this rule, in a run that does not count as proof. */
export const planFor = (rule: Rule): RulePlan => ({
  kind: "rule",
  rule,
  counted: false,
  checksum: null,
})

/**
 * What a bot trades while its owner has not chosen anything: the learned odds in every
 * minute that qualifies, only for the side that costs 70¢ or more, with an order that may
 * pay up to 10¢ more than the price it saw. It is version 5 of "Learned odds" in the
 * catalog.
 */
export const defaultPlan = (): RulePlan => planFor(FAVORITES_PAY_MORE)

/** The rule that a bot with these commands trades. Of a set it is the first one, for whoever can show one rule only. */
export const ruleOf = ({ plan }: Pick<BotControl, "plan">): Rule => {
  const [first] = rulesOf(plan ?? defaultPlan())
  return first ?? FAVORITES_PAY_MORE
}

/** Whether the results of this plan are meant to count as proof. A set never does. */
export const isCounted = (plan: BotPlan | null): boolean =>
  plan?.kind === "rule" && plan.counted

/**
 * Whether the owner's money settings size the trades of this control document.
 * Never on the demo exchange, and never for a plan that counts: its checksum names
 * the size as well, so that size has to be the one that trades.
 */
export const usesMoney = ({
  mode,
  plan,
}: Pick<BotControl, "mode" | "plan">): boolean =>
  mode !== "demo" && !isCounted(plan)

/** The settings that size the trades. Null when the size in the rule does. */
export const moneyOf = (
  control: Pick<BotControl, "mode" | "plan" | "money">
): BotMoney | null => (usesMoney(control) ? control.money : null)

/** Whether the limits are still the ones that nobody chose. */
export const hasDefaultLimits = (limits: RiskLimits): boolean =>
  canonicalJson(limits) === canonicalJson(DEFAULT_LIMITS)

/* Commands: what the owner wants. The page writes them, the bot reads them every few seconds. */

export interface BotControl {
  /** Increases with every change. */
  revision: number
  updatedTs: number
  /** False stops the bot: cancel every order, open nothing. This is also what a missing document means. */
  enabled: boolean
  /** Where orders go. Always `live` on the real-money side, and never there on the paper side. */
  mode: RunMode
  /** Null while nothing was chosen. The first arm then takes `defaultPlan`. */
  plan: BotPlan | null
  /** The only limits there are. */
  limits: RiskLimits
  /** The size of the trades and, on paper, the account. Null when the owner never set them: then the size in the rule counts. */
  money: BotMoney | null
  /** When the permission to trade was given. A run that has ended needs one that is newer than its end. */
  armedTs: number
  /** The permission runs out at this time and has to be given again. Null for one that lasts until the owner stops the bot, 0 for none. */
  armedUntil: number | null
  /** Also sell open positions when stopping, instead of holding them to the result. */
  flattenOnStop: boolean
  /**
   * Orders without an answer that the owner has given up for lost, by our own id.
   * The bot counts them as over once their run has ended. It sends nothing for them.
   */
  clearedOrders: string[]
  /**
   * The account at Kalshi that was picked for real money (`KalshiAccount`). Left out while
   * nobody picked one: the bot then stays in the one that it is in. Only for a bot that
   * `knowsAccounts`: an older one takes commands with it for damaged.
   */
  subaccount?: number
}

/** A part of the commands that the owner chose, and that a damaged document takes with it. */
export type OwnChoice = "plan" | "money" | "limits"

/** Which exchange the bot's process is connected to. */
export interface BotSwitches {
  /** `BOT_ALLOW_DEMO=true`: Kalshi's demo exchange, with its own prices and its own key. */
  allowDemo: boolean
}

export type Permission =
  | { ok: true }
  | {
      ok: false
      /** Why a run that is under way has to end. Null when the reason is not one to end a run for. */
      stop: Extract<StopReason, "stopped_by_owner" | "expired"> | null
      /** One sentence that says what is missing and what to do. */
      reason: string
    }

const no = (
  reason: string,
  stop: Extract<StopReason, "stopped_by_owner" | "expired"> | null = null
): Permission => ({ ok: false, stop, reason })

/**
 * Whether the bot may open positions now. Asked before a run starts and again at
 * every look, by the bot. The page can ask it too, to say what an arm would need.
 *
 * @param lastEndTs When the last run ended by itself, for example at a loss limit. 0 when
 *   there was none, or when the owner's own change ended it, such as another strategy.
 *   A run that ended by itself is not taken up again by an old permission.
 */
export function permission(
  control: BotControl,
  switches: BotSwitches,
  lastEndTs: number,
  now: number
): Permission {
  const { mode, plan, armedTs, armedUntil } = control
  if (!control.enabled)
    return no("The bot is switched off.", "stopped_by_owner")
  if (plan === null) return no("No strategy is chosen.", "stopped_by_owner")
  if (mode === "demo" && !switches.allowDemo)
    return no(
      "The demo exchange is not allowed here. Set BOT_ALLOW_DEMO=true in the bot's environment.",
      "stopped_by_owner"
    )
  // Asked this way round, a time that is no number is a no as well.
  if (armedUntil !== null && !(armedUntil > now))
    return no(
      "The permission to trade has run out. Start the bot again.",
      "expired"
    )
  if (!(armedTs <= now + 60_000))
    return no(
      "The permission is dated in the future. Start the bot again.",
      "expired"
    )
  if (!(armedTs > lastEndTs))
    return no("The last run has ended. Start the bot again for a new one.")
  return { ok: true }
}

/* The frozen rule */

/**
 * A name for exactly what a rule decides, as this version of the code would
 * trade it. It changes when the rule's settings change, and when the code changes
 * what the rule engine does with them or how learned trust blends our odds with
 * Kalshi's: the rule is run on a few hundred made-up markets and its answers are
 * part of the name.
 *
 * `behaviourChecksum` looks closer, on markets that are made for the rule.
 *
 * It does not cover the model behind our own odds or what the learner has
 * learned so far. Both reach the rule as numbers, and those change every night.
 */
export function ruleChecksum(rule: Rule): string {
  return checksumLike("r1-", rule)
}

/**
 * What the rule does on each of the made-up markets: without a position, with
 * one, and half a minute or one turn later. Exported so that a test can tell that the
 * markets really make the rule act.
 */
export function probeAnswers(rule: Rule, sizeOf?: EntrySizer): unknown[][] {
  const answers: unknown[][] = []
  const next = sequence(20_261_228)
  const everyMs = (rule.every ?? 0) * 1_000
  for (let n = 0; n < PROBES; n++) {
    const probe = probeView(next)
    // A rule that buys in turns does nothing in between, so it is asked at its turns.
    const early =
      everyMs > 0 ? sinceTurn(everyMs, probe.spec.closeTs, probe.ts) : 0
    const view = { ...probe, ts: probe.ts - early }
    const fresh = stepRule(rule, NEW_RULE_STATE, view, sizeOf)
    // The same market with a position, which is what the exits decide about.
    const held = (1 + Math.floor(next() * 5)) * CONTRACT
    const side = next() < 0.5 ? 1 : -1
    const paid = Math.floor(next() * 80 + 10) * 100
    const holding: MarketView = {
      ...view,
      position: {
        ticker: view.spec.ticker,
        qty: side * held,
        cost: paid * held,
        realized: 0,
        fees: 0,
      },
    }
    const first = stepRule(rule, NEW_RULE_STATE, holding, sizeOf)
    const later = { ...holding, ts: holding.ts + (everyMs || 30_000) }
    answers.push([
      fresh.intents,
      first.intents,
      stepRule(rule, first.state, later, sizeOf).intents,
      blendProbe(next),
    ])
  }
  return answers
}

/**
 * Why a plan cannot be traded as it is. Null when it can.
 *
 * @param engine The engine of the code that would trade it. A rule that needs a newer one is never started: this code would trade it as if what is new were not there.
 */
export function planProblem(
  plan: BotPlan | null,
  engine: number = ENGINE_VERSION
): string | null {
  if (plan === null) return "No strategy is chosen."
  const needed = Math.max(...rulesOf(plan).map(engineNeeded))
  if (needed > engine)
    return `This strategy needs engine ${needed}, and this version has engine ${engine}. Update the bot first.`
  if (plan.kind === "set") return setProblem(plan.legs)
  if (!plan.counted) return null
  const checksum = checksumLike(plan.checksum ?? "", plan.rule)
  return plan.checksum === checksum
    ? null
    : `The plan froze the rule ${plan.checksum ?? "without a checksum"}. This bot would trade it as ${checksum}. A run that counts needs the same rule.`
}

const PROBES = 240
const PROBE_OPEN = Date.UTC(2026, 11, 28, 15)
const PROBE_SPEC: MarketSpec = {
  ticker: "PROBE-1",
  eventTicker: "PROBE",
  seriesTicker: "PROBE",
  kind: "updown",
  title: "A made-up market",
  label: "Up",
  openTs: PROBE_OPEN,
  closeTs: PROBE_OPEN + 900_000,
  floorStrike: 50_000,
  capStrike: null,
  floorInclusive: true,
  bands: FINE_TAILS,
  fees: { kind: "quadratic", multiplier: 1 },
  shard: 2,
  status: "open",
  result: null,
  settledAt: null,
}
const PROBE_TRUST: Trust = [
  { share: 0.1, error: 0.05 },
  { share: 0.35, error: 0.1 },
  { share: 0.6, error: 0.2 },
  { share: -0.2, error: 0.3 },
  { share: 0.9, error: 0.15 },
]

/** Always the same numbers between 0 and 1. */
function sequence(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0
    return state / 4_294_967_296
  }
}

function probeView(next: () => number): MarketView {
  const pick = (limit: number): number => Math.floor(next() * limit)
  const kinds = ["updown", "above", "range"] as const
  const spec: MarketSpec = { ...PROBE_SPEC, kind: kinds[pick(3)] ?? "updown" }
  const ts = spec.openTs + pick(900) * 1_000
  const bid = (2 + pick(94)) * 100
  const ask = bid + (1 + pick(4)) * 100
  const model = (1 + pick(999)) / 1_000
  const mid = (bid + ask) / 2
  const index = 50_000 + pick(400) - 200
  // Fixed for this market, so that the past is the same however often it is asked for.
  const drift = (pick(9) - 4) * 100
  const wobble = pick(41) - 20
  const net = (pick(2_001) - 1_000) * 10_000
  return {
    ts,
    spec,
    bid: next() < 0.03 ? null : bid,
    ask: next() < 0.03 ? null : ask,
    bidQty: (1 + pick(50)) * CONTRACT,
    askQty: (1 + pick(50)) * CONTRACT,
    quoteAgeMs: pick(3_000),
    model: next() < 0.05 ? null : model,
    blended:
      next() < 0.05 ? null : (model + (mid / PRICE_ONE) * (1 + pick(3))) / 4,
    lastWindowSd: (pick(600) - 300) / 100,
    newsWindow: next() < 0.1,
    past: {
      mid: (secondsAgo) => mid + (drift * secondsAgo) / 60,
      index: (secondsAgo) => index - wobble * (secondsAgo / 60),
      bigNet: (seconds) => net * seconds,
    },
    position: { ticker: spec.ticker, qty: 0, cost: 0, realized: 0, fees: 0 },
    orders: [],
  }
}

/** How trust turns two odds into one, to nine digits: the last ones can differ from one computer to the next. */
function blendProbe(next: () => number): string {
  const ts = PROBE_SPEC.openTs + Math.floor(next() * 900) * 1_000
  const model = (1 + Math.floor(next() * 999)) / 1_000
  const market = (1 + Math.floor(next() * 99)) / 100
  const { odds, share, error } = combine(
    PROBE_TRUST,
    PROBE_SPEC,
    ts,
    model,
    market
  )
  return [odds, share, error].map((value) => value.toPrecision(9)).join()
}

/** The same value with the keys of every object in order. */
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted)
  if (value === null || typeof value !== "object") return value
  return Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, inner]) => [key, sorted(inner)])
  )
}

/** The text of a value that is the same however its keys were ordered. The signal log's hashes are made of it. */
export const canonicalJson = (value: unknown): string =>
  JSON.stringify(sorted(value))

/** cyrb53: 53 bits, as 14 hexadecimal digits. Good against a change by accident, not against a forger. */
function cyrb53(text: string, seed: number): string {
  let a = 0xdeadbeef ^ seed
  let b = 0x41c6ce57 ^ seed
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    a = Math.imul(a ^ code, 2_654_435_761)
    b = Math.imul(b ^ code, 1_597_334_677)
  }
  a =
    Math.imul(a ^ (a >>> 16), 2_246_822_507) ^
    Math.imul(b ^ (b >>> 13), 3_266_489_909)
  b =
    Math.imul(b ^ (b >>> 16), 2_246_822_507) ^
    Math.imul(a ^ (a >>> 13), 3_266_489_909)
  const value = 4_294_967_296 * (2_097_151 & b) + (a >>> 0)
  return value.toString(16).padStart(14, "0")
}

/* The second kind of name, r2- */

/**
 * Names what a rule decides more closely than `ruleChecksum` does. The made-up
 * markets are built from the rule: most lie inside its hours, its time window and
 * its price range, their moves are about as large as the ones it waits for, and
 * its own orders have been waiting for several lengths of time. So the name also
 * changes when the code treats waiting orders, a rule with other hours or an
 * hourly rule differently.
 *
 * The bot keeps this name of every run next to the other one and goes by both.
 */
export function behaviourChecksum(rule: Rule): string {
  return checksumLike("r2-", rule)
}

/* The third kind of name, r3- */

/**
 * Whether a rule's prices all lie where the markets of r1- and r2- offer nothing:
 * between two whole cents, below 2 or above 98. It never orders on those markets, so
 * neither name would notice a change in how it trades. A run of such a rule freezes
 * `tenthsChecksum` too. Every other rule has the two names it always had.
 */
export function needsTenths({ filters: { price } }: Rule): boolean {
  const { least, most } = WHOLE_CENTS
  return (
    Math.max(Math.ceil(price.min), least) >
    Math.min(Math.floor(price.max), most)
  )
}

/**
 * Names what a rule decides on the markets of `behaviourChecksum`, offered at every
 * tenth of a cent in its price range, with odds that go closer to certain.
 */
export function tenthsChecksum(rule: Rule): string {
  return checksumLike("r3-", rule)
}

/**
 * What this code calls a rule whose frozen name is `frozen`, made in the same way
 * as that name was. So a rule that was frozen under r1- keeps its old markets.
 *
 * @param sizeOf How the size in the rule is read. A run that an older bot started
 *   reads it in whole contracts, and its frozen name was made that way: `ruleSizer`.
 */
export function checksumLike(
  frozen: string,
  rule: Rule,
  sizeOf?: EntrySizer
): string {
  const [kind, answers] = frozen.startsWith("r3-")
    ? ["r3-", ruleProbes(rule, sizeOf, TENTHS)]
    : frozen.startsWith("r2-")
      ? ["r2-", ruleProbes(rule, sizeOf)]
      : ["r1-", probeAnswers(rule, sizeOf)]
  const text = JSON.stringify([
    sorted(rule),
    answers,
    // Only here. Any other rule that is under way froze its name without them.
    ...(isLadder(rule) ? [ladderProbes(rule, sizeOf)] : []),
  ])
  return `${kind}${cyrb53(text, 1)}${cyrb53(text, 2)}`
}

/** Where a made-up market can stand. */
interface Grid {
  /** From one price to the next. */
  step: Price
  /** The lowest and the highest offer, in steps. */
  least: number
  most: number
  /** The least and the most that our own odds say. */
  odds: readonly [least: number, most: number]
}

/** The markets of r2-. Never change them: runs that are under way froze a name that was made on them. */
const WHOLE_CENTS: Grid = {
  step: CENT,
  least: 2,
  most: 98,
  odds: [0.001, 0.999],
}

/** The markets of r3-: every price that Kalshi has. Never change them either. */
export const TENTHS: Grid = {
  step: CENT / 10,
  least: 1,
  most: 999,
  odds: [0.000_01, 0.999_99],
}

/**
 * What the rule does on each of the markets made for it: with nothing open, with
 * its own order waiting, and with a position. Exported for tests.
 */
export function ruleProbes(
  rule: Rule,
  sizeOf?: EntrySizer,
  grid: Grid = WHOLE_CENTS
): unknown[][] {
  const next = sequence(20_270_107)
  return Array.from({ length: PROBES }, () => {
    const probe = fittingProbe(rule, next, grid)
    return [
      stepRule(rule, NEW_RULE_STATE, probe.view, sizeOf).intents,
      ...whileWaiting(rule, probe, next, sizeOf),
      ...whileHolding(rule, probe, next, sizeOf),
      blendProbe(next),
    ]
  })
}

/**
 * Which strike a ladder rule buys, and at which price, when it looks at four that are
 * offered at any tenth of a cent. The other probes show it one contract at a time.
 * Exported for tests.
 */
export function ladderProbes(rule: Rule, sizeOf?: EntrySizer): unknown[] {
  const next = sequence(20_261_230)
  return Array.from({ length: PROBES }, () => {
    const { view } = fittingProbe(rule, next, TENTHS)
    const views = [0, 1, 2, 3].map((n): MarketView => {
      const ticker = `${PROBE_SPEC.ticker}-${n}`
      const { spec, position, ...offered } = fittingProbe(
        rule,
        next,
        TENTHS
      ).view
      return {
        ...offered,
        ts: view.ts,
        spec: {
          ...spec,
          ticker,
          openTs: view.spec.openTs,
          closeTs: view.spec.closeTs,
          floorStrike: PROBE_INDEX + (n - 2) * 100,
        },
        position: { ...position, ticker },
      }
    })
    const step = stepLadder(rule, NEW_RULE_STATE, views, sizeOf)
    return [step.view?.spec.ticker, step.intents]
  })
}

/** Midnight in New York. */
const PROBE_MIDNIGHT = Date.UTC(2026, 11, 28, 5)
const PROBE_INDEX = 50_000

interface FittingProbe {
  view: MarketView
  /** The side whose price is in the rule's range. */
  side: Side
  /** The best offer and the best bid for that side. */
  offer: Price
  bid: Price
}

const within = (value: number, low: number, high: number): number =>
  Math.min(high, Math.max(low, value))

/** From twice as much one way to twice as much the other way. */
const around = (next: () => number, amount: number): number =>
  ((Math.floor(next() * 41) - 20) / 10) * amount

/**
 * Where the edges lie that a rule with a highest edge buys, in cents: `half` to each side
 * of `middle`. Null for any other rule. Few of the edges made for those would lie in here,
 * and a name made on markets without orders notices no change in how the rule trades.
 * The other rules keep theirs, because runs that are under way froze names made on them.
 */
const edgesBetween = (entry: Entry) =>
  entry.kind === "edge" && entry.maxEdge !== undefined
    ? {
        middle: (entry.maxEdge + entry.minEdge) / 2,
        half: (entry.maxEdge - entry.minEdge) / 2,
      }
    : null

function fittingProbe(
  rule: Rule,
  next: () => number,
  { step, least: lowest, most: highest, odds }: Grid
): FittingProbe {
  const pick = (limit: number): number => Math.floor(next() * limit)
  const { entry, filters, order } = rule
  const perCent = CENT / step
  // Some markets lie outside, so that the filters have something to turn down.
  const isInside = next() < 0.85

  const { hours } = filters
  const hour =
    isInside && hours
      ? (hours.from + pick((hours.to - hours.from + 24) % 24 || 24)) % 24
      : pick(24)
  const lasts = rule.market === "updown" ? 900 : 3_600
  const openTs =
    PROBE_MIDNIGHT +
    hour * 3_600_000 +
    (rule.market === "updown" ? pick(4) * 900_000 : 0)
  const closeTs = openTs + lasts * 1_000
  const window = isInside ? filters.secondsLeft : { min: 0, max: lasts }
  const least = within(Math.ceil(window.min), 1, lasts)
  const most = within(Math.floor(window.max), least, lasts)
  const anywhere = least + pick(most - least + 1)
  // Half of them at whole minutes and at the ends of the window, where a rule changes its mind.
  const left =
    next() < 0.5
      ? within(Math.round(anywhere / 60) * 60, least, most)
      : anywhere
  const looked = closeTs - left * 1_000
  // A rule that buys in turns does nothing in between, so it is asked at its turns.
  const ts = rule.every
    ? looked - sinceTurn(rule.every * 1_000, closeTs, looked)
    : looked

  const side: Side = next() < 0.5 ? "yes" : "no"
  const range = isInside ? filters.price : { min: 1, max: 99 }
  const cheapest = within(Math.ceil(range.min * perCent), lowest, highest)
  const dearest = within(Math.floor(range.max * perCent), cheapest, highest)
  const offer = (cheapest + pick(dearest - cheapest + 1)) * step
  const spread = 1 + pick(within(Math.floor(filters.maxSpread), 1, 4))
  const isWide = next() < 0.05
  const bid = Math.max(
    step,
    offer - spread * step - (isWide ? Math.ceil(filters.maxSpread) * CENT : 0)
  )
  const [yesBid, yesAsk] =
    side === "yes" ? [bid, offer] : [PRICE_ONE - offer, PRICE_ONE - bid]
  const mid = (yesBid + yesAsk) / 2

  const edge = entry.kind === "edge" ? entry.minEdge + 2 / perCent : 5
  const between = edgesBetween(entry)
  const oddsOfYes = (): number => {
    const worth =
      between === null
        ? offer / PRICE_ONE + around(next, edge) / 100
        : (offer + feePerContract(offer, PROBE_SPEC.fees, "taker")) /
            PRICE_ONE +
          (between.middle + around(next, between.half)) / 100
    const own = within(worth, ...odds)
    return side === "yes" ? own : 1 - own
  }
  const model = oddsOfYes()
  const blended = oddsOfYes()

  // What the past shows is fixed for this market. Each move is spread evenly over its seconds.
  const move =
    entry.kind === "price_move"
      ? { by: around(next, entry.move) * CENT, seconds: entry.seconds }
      : { by: around(next, 5) * CENT, seconds: 60 }
  const pull = order.kind === "wait" ? (order.cancelOnMove ?? 5) : 5
  const rise =
    entry.kind === "bitcoin_move"
      ? { bps: around(next, entry.bps), seconds: entry.seconds }
      : { bps: around(next, pull), seconds: 60 }
  const net =
    entry.kind === "big_orders"
      ? { dollars: around(next, entry.dollars), seconds: entry.seconds }
      : { dollars: around(next, 1_000), seconds: 60 }

  const ticker = PROBE_SPEC.ticker
  return {
    side,
    offer,
    bid,
    view: {
      ts,
      spec: {
        ...PROBE_SPEC,
        kind: contractKind(rule.market),
        openTs,
        closeTs,
      },
      bid: next() < 0.03 ? null : yesBid,
      ask: next() < 0.03 ? null : yesAsk,
      bidQty: (1 + pick(50)) * CONTRACT,
      askQty: (1 + pick(50)) * CONTRACT,
      quoteAgeMs: pick(3_000),
      model: next() < 0.05 ? null : model,
      blended: next() < 0.05 ? null : blended,
      lastWindowSd: around(next, entry.kind === "last_window" ? entry.sd : 1),
      newsWindow: next() < 0.1,
      past: {
        mid: (secondsAgo) => mid - (move.by * secondsAgo) / move.seconds,
        index: (secondsAgo) =>
          PROBE_INDEX * (1 - (rise.bps * secondsAgo) / (10_000 * rise.seconds)),
        bigNet: (seconds) =>
          Math.round((net.dollars * DOLLAR * seconds) / net.seconds),
      },
      position: { ticker, qty: 0, cost: 0, realized: 0, fees: 0 },
      orders: [],
    },
  }
}

const probeOrder = (
  { spec }: MarketView,
  changes: Pick<Order, "book" | "price" | "qty" | "status" | "createdTs">
): Order => ({
  clientId: "probe-1",
  ticker: spec.ticker,
  tif: "gtc",
  postOnly: true,
  reduceOnly: false,
  expiresTs: null,
  reason: "",
  orderId: "probe",
  filledQty: 0,
  avgPrice: null,
  fees: 0,
  updatedTs: changes.createdTs,
  error: null,
  ...changes,
})

/** How long an own order has been waiting, in seconds: not at all, half of its time, all of it, and longer. */
function agesOf({ order }: Rule): number[] {
  const life = order.kind === "wait" ? order.cancelAfter : 3
  return [0, Math.floor(life / 2), life, life + 30]
}

/** What the rule does about its own order to get in. */
function whileWaiting(
  rule: Rule,
  { view, side, bid }: FittingProbe,
  next: () => number,
  sizeOf: EntrySizer | undefined
): unknown[] {
  const { order } = rule
  const pull = order.kind === "wait" ? (order.cancelOnMove ?? 5) : 5
  const index =
    next() < 0.05 ? null : PROBE_INDEX * (1 + around(next, pull) / 10_000)
  const waiting = (age: number, status: OrderStatus): Order =>
    probeOrder(view, {
      book: side === "yes" ? "bid" : "ask",
      price: onYesScale(side, bid),
      qty: CONTRACT,
      status,
      createdTs: view.ts - age * 1_000,
    })
  const since = (age: number): RuleState => ({
    ...NEW_RULE_STATE,
    sent: 1,
    attempt: { side, ts: view.ts - age * 1_000, index },
  })
  const answer = (state: RuleState, one: Order): unknown =>
    stepRule(rule, state, { ...view, orders: [one] }, sizeOf).intents
  return [
    ...agesOf(rule).map((age) => answer(since(age), waiting(age, "resting"))),
    answer(since(1), waiting(1, "pending")),
    answer(since(1), waiting(1, "unknown")),
    // Left over: the rule does not remember why it is there.
    answer({ ...NEW_RULE_STATE, sent: 1 }, waiting(1, "resting")),
  ]
}

/** What the rule does about a position: at once, later on, and with an order of its own next to it. */
function whileHolding(
  rule: Rule,
  { view, side, bid }: FittingProbe,
  next: () => number,
  sizeOf: EntrySizer | undefined
): unknown[] {
  const { exit } = rule
  const contracts = 1 + Math.floor(next() * 5)
  const qty = qtyFromContracts(contracts)
  const swing = Math.max(exit.stop ?? 0, exit.target ?? 0, 5)
  const paid =
    within(Math.round(bid / CENT - around(next, swing)), 1, 99) * CENT
  const holding: MarketView = {
    ...view,
    position: {
      ...view.position,
      qty: side === "yes" ? qty : -qty,
      cost: paid * qty,
    },
  }
  const first = stepRule(rule, NEW_RULE_STATE, holding, sizeOf)
  const after = (seconds: number, orders: Order[] = []): unknown =>
    stepRule(
      rule,
      first.state,
      { ...holding, ts: view.ts + seconds * 1_000, orders },
      sizeOf
    ).intents
  const left = (view.spec.closeTs - view.ts) / 1_000

  const target = within(paid + (exit.target ?? 10) * CENT, CENT, 99 * CENT)
  const offered = (
    price: Price,
    status: OrderStatus,
    size: Qty = qty
  ): Order[] => [
    probeOrder(view, {
      book: side === "yes" ? "ask" : "bid",
      price: onYesScale(side, Math.round(price)),
      qty: size,
      status,
      createdTs: view.ts,
    }),
  ]
  const [, , life = 0] = agesOf(rule)
  const rest = (age: number): Order[] => [
    probeOrder(view, {
      book: side === "yes" ? "bid" : "ask",
      price: onYesScale(side, bid),
      qty: CONTRACT,
      status: "resting",
      createdTs: view.ts + (2 - age) * 1_000,
    }),
  ]
  return [
    first.intents,
    after(rule.every ?? 30),
    after(exit.after ?? 60),
    after(Math.max(0, left - (exit.beforeClose ?? 10))),
    // The order at the profit target: as it should be, at another price, too small, and lost.
    after(2, offered(target, "resting")),
    after(2, offered(target - CENT, "resting")),
    after(2, offered(target, "resting", CONTRACT)),
    after(2, offered(target, "unknown")),
    // The rest of the order that got in.
    after(2, rest(0)),
    after(2, rest(life)),
  ]
}

/* Status: what the bot says about itself */

export type BotState =
  /** No permission to trade. */
  | "off"
  /** Taking over: reading open orders and positions back. Nothing is sent yet. */
  | "starting"
  | "running"
  /** Told to stop: canceling orders and, if asked, selling positions. */
  | "stopping"
  /**
   * Opens nothing new until something changes: a new start after one of the owner's
   * limits for the run, the next day when its problem is `DAY_PAUSE`, a result when
   * other books wait for the old ones. After an end over something it could not
   * know the bot is `starting`, because it goes on by itself.
   */
  | "halted"

/** The problem of a bot that lost its limit for the day. That is no end: the run waits for the next day. */
export const DAY_PAUSE =
  "The loss of the day reached your limit. The bot opens nothing new until midnight in New York, or until a win brings the loss below the limit. Then it goes on by itself. What it holds is still managed."

/** The process that holds the lease. Exactly one trades at a time. */
export interface BotShift {
  /** Names the process. A new one for every start. */
  holder: string
  startedTs: number
  /** When it hands over to the next one. Null for a process that runs until it is stopped. */
  endsTs: number | null
  /** Nobody else may take over before this moment, unless the holder gives the lease up. */
  leaseUntil: number
}

/** The rule that the run trades, as the bot's own code names it. */
export interface BotRule {
  checksum: string
  /** Whether the run counts as proof. */
  counted: boolean
}

/** The end of the signal log's chain. A check of the log has to arrive at the same two values. */
export interface SignalHead {
  /** Lines written so far. */
  seq: number
  /** Hash of the last line. 64 zeros while there is none. */
  hash: string
}

export interface BotStatus {
  runId: string | null
  /** Epoch ms of the last sign of life. The page calls the bot offline after a minute of silence. */
  heartbeatTs: number
  /** The revision of the commands that the bot has read last. */
  revision: number
  mode: RunMode
  state: BotState
  stopReason: StopReason | null
  /** One plain sentence about what it is doing or why it stopped. */
  note: string
  /** The limits in force, every one a sum or none. A limit that the owner gave as a share of the account is the sum that it stands for right now. */
  limits: RiskLimits
  /** The money that is not in a trade. For real money it is what Kalshi says. */
  cash: Micros
  /** Most that open positions and orders could still lose. */
  atRisk: Micros
  pnlToday: Micros
  pnlTotal: Micros
  feesTotal: Micros
  /** How far the run is below its best point. With `limits`, `pnlToday` and `pnlTotal` this gives the distance to each stop. */
  drawdown: Micros
  openOrders: Order[]
  positions: Position[]
  /** The permission that the bot goes by, as it read it. 0 when there is none, null when it lasts until the owner stops the bot. */
  armedUntil: number | null
  /** Null while no run has started. */
  rule: BotRule | null
  shift: BotShift
  signals: SignalHead
  /** Why no order that opens a position would go out right now, although the bot may trade, or why what is held cannot be sold. Null when nothing is in the way. */
  problem: string | null
}

/**
 * How Kalshi answered one bot process, over all its connections. Nothing is decided by it:
 * it shows from outside whether the pings do what `checkLine` in packages/kalshi/src/socket.ts
 * needs them for.
 */
export interface PingReport {
  /** When the process started. */
  sinceTs: number
  /** Connections that came about. More than there are at once: Kalshi or the way to it closed one. */
  opened: number
  sent: number
  /** Those that were answered before the next ping, which waits for five seconds. */
  answered: number
  /** The longest that one of these answers took. */
  slowestMs: number
}

/** A time in which Kalshi's messages reached the bot late on one of its connections or more, on and off: never a minute without a late one in between. */
export interface LateSpell {
  sinceTs: number
  /** When one last came late. */
  lastTs: number
  /** For how long of it they were late. A line that is away, or that says nothing, does not count. */
  lateMs: number
  worstMs: number
  /** How much of that time the bot's thread had work, in percent. */
  busy: number
  /** How much of it the thread had a processor. Far below `busy`, something else on the server had it. */
  processor: number
}

/** Whether Kalshi's messages reach the thread of the bot in time, and whether it keeps up with them (`apps/bot/src/late-messages.ts`). Nothing is decided by it. */
export interface LateMessagesReport {
  /** The longest that the thread stood still in the last hour. Every connection waits then. */
  longestPauseMs: number
  /** The newest one since the process started. */
  spell: LateSpell | null
  /** The name of the thread (`Crew.threadOf` in `apps/bot/src/crew.ts`). Left out by an older bot. */
  thread?: string
}

/**
 * What the bot adds to the status it writes. A field may be missing: an older bot
 * does not know it, and a reader that does not know it leaves it out.
 */
export interface BotStatusDetails {
  /** What the bot's own orders hold. `positions` is what the account holds on the bot's markets, so it also has what a person bought there by hand. An older bot leaves this out: read it with `botsPositions`. */
  ownPositions?: readonly Position[]
  /** When the positions were last compared with the exchange's. Null when they were not yet. */
  positionsCheckedTs?: number | null
  /** Since when no prices have arrived. Null while they do. The reader counts the seconds. */
  quietSinceTs?: number | null
  /** The profit of the run alone. `pnlTotal` also has what the same day brought before the run, because the stops count that. */
  pnlRun?: Micros
  /** The fees of the run alone. `feesTotal` also has those from before it, where the books of a paper run went on after a stop. */
  feesRun?: Micros
  /** The settings that size its trades, null when the size in the rule does. A bot that leaves this out does not know these settings and cannot read commands that have them. */
  money?: BotMoney | null
  /** `openedTs` of the money settings that its paper account was opened with, 0 for an account that nobody asked for. */
  paperOpenedTs?: number
  /** The paper run as counted so far, with its verdicts. Null while the paper account is not one of a run. A bot that leaves this out cannot keep a run. */
  paperRecord?: PaperRunSummary | null
  /** What the paper runs before had shown when another paper account took the place of theirs, oldest first. A bot that leaves this out forgets a run with its account. */
  endedPaperRuns?: readonly EndedPaperRun[]
  /** Where the prices come from that it decides on and fills against. */
  prices?: BotPrices
  /** Of which coins Kalshi sends the official index to the bot's key, as one sentence. Null while Kalshi has not said. */
  indexes?: string | null
  /** Why something that is held and still trades could not be sold. Null when nothing waits for that. The bot may go on buying all the same, so it is no `problem`. */
  unsold?: string | null
  /** What the run trades, as `bodyHash` names it. Null while no run has started. */
  strategy?: string | null
  /** True for a bot that can read a limit that is not set and a permission without an end. An older one takes such commands for damaged and stays off. */
  openEnds?: boolean
  /** The newest turns that it decided, oldest first, as `withTurn` keeps them. A new process goes on with those of the one before. A bot that leaves this out does not report them. */
  turns?: BotTurn[]
  /** How many turns it took and what came of them. They are part of its books, so a new process goes on with them. */
  counts?: TurnReport
  /** How late the numbers were that its turns were decided on, for the last day. */
  speed?: SpeedReport
  /** How far Kalshi's clock is ahead of the one of the bot's computer, below zero when it is behind. Only while the two differ by half a second or more. The bot goes by Kalshi's. */
  clockGapMs?: number
  /** When the process that learns on the bot's server in place of the web app last ended because memory ran out. Only until a later one ends well or the web app learns again. */
  learnerOutOfMemoryTs?: number
  /** How Kalshi answers the bot's pings. In a quiet market only the answers keep a steady price fresh. */
  pings?: PingReport
  /** Whether Kalshi's messages come in time. Bots on paper that share a thread say the same. */
  lateMessages?: LateMessagesReport
  /** How fast it follows the market and what that costs, by its last whole minute. Left out before the first one is over. */
  engineSpeed?: EngineSpeed
  /** True for a bot that reads amounts that are shares of the account, and the setting for the edge following. An older one takes commands with them for damaged and stays off. */
  shares?: boolean
  /** What the account is worth right now: its cash, what is open at what it cost, and the cash that the bot is bringing from `cashElsewhere`. Stakes and shares of the account are worked out from it. */
  worth?: Micros
  /** For real money: all of the capital that the bots with real money share, and the part `of / whole` of it that this one uses right now (`bots/capital.ts`). Left out before the first look at the account. */
  capital?: { all: Micros; of: number; whole: number }
  /** True for a bot whose process reads the list of bots (`bots/list.ts`). An older one runs the two old bots only, whatever is on the list. */
  listed?: boolean
  /** Cash of the account that is not in `cash`, because Kalshi keeps it on another of its exchanges, where the bot cannot use it, or has it on its way from there. Left out while there is none or nobody could ask. */
  cashElsewhere?: Micros
  /** Whether the bot brings that cash to its own exchange during a run with real money. False for one that trades in a numbered subaccount: Kalshi lets a bot move cash in the main account only. Both can read `moveCash` in the money settings. An older one leaves this out, takes settings with it for damaged and stays off. */
  movesCash?: boolean
  /** Why such a bot leaves that cash where it is, in one or two sentences. Left out while it is on its way or about to be. */
  cashStuck?: string
  /** How much of the edge that the rule expected the trades of the strategy on duty brought in, and what that does to the stakes. Without a run it is about the strategy that is assigned. Null when there is none, and for several strategies at once: each has its own in `legs`. */
  edge?: EdgeStatus | null
  /** True for a bot that can trade a plan of several strategies. An older one takes commands with such a plan for damaged and stays off. */
  sets?: boolean
  /** True for a bot that can read `grows` on a market of a set (`PlanMarket`). An older one takes a plan with it for damaged and stays off. */
  grows?: boolean
  /** The engine that it has: `ENGINE_VERSION` of its code. A bot that leaves this out has the first one. It refuses a rule that needs a newer one, so the web app asks `engineGap` first. */
  engine?: number
  /** The strategies of the run on duty, where it trades several: what each one made and whether its edge holds. Left out for a run of one rule. */
  legs?: LegStatus[]
  /** True while the run on duty sizes its orders the way of the older bot that started it: `SizeChoices`. The owner's next start takes the new way. */
  oldSizes?: boolean
  /**
   * For each series that a strategy of the run on duty trades by the nightly numbers
   * (`entry.numbers`): midnight UTC of the night that its odds rest on. Null where there
   * is none, and then that strategy buys nothing there. Left out when no strategy of the
   * run goes by them.
   */
  nights?: Readonly<Record<string, number | null>>
  /** The accounts at Kalshi, for the bot with real money. A bot that leaves this out trades in the one that its server names, and takes commands that pick one for damaged. */
  accounts?: BotAccounts
}

/** What the bot says about the edge following: `edge-track.ts`. */
export interface EdgeStatus extends EdgeReading {
  /** Whether the stakes follow the share right now: the owner's setting, and only for a stake by the edge. */
  follows: boolean
  /** What it does right now, in one sentence. */
  sentence: string
}

/** One decision of the bot: what it saw at its turn, and what it made of it. */
export interface BotTurn extends TurnReading {
  /** The strategy that decided it, where the run trades several (`PlanLeg.id`). An older bot leaves it out. */
  leg?: string
  /** Why the order that the rule wanted was not sent. Null when it was sent, or when the rule wanted none. */
  refused: string | null
  /** How late its numbers were, as `MarketView` has it. Left out while nobody can tell, and by an older bot. */
  indexDelayMs?: number
  minuteAgeMs?: number
}

/** Turns in the status for each market of a strategy: those of one window, and a few of the one before. */
export const TURNS_TOLD = 20
/** The turns of a strategy that trades no more leave the list after this long. */
const TURNS_GONE_MS = 60 * 60_000

/**
 * The list with one more turn. A turn that the same strategy decided again replaces
 * what was there. Each strategy has room of its own, `TURNS_TOLD` for each of its
 * `markets`, so that none pushes out what another decided.
 */
export function withTurn(
  turns: readonly BotTurn[],
  added: BotTurn,
  markets = 1
): BotTurn[] {
  const kept = turns.filter(({ leg, ticker, turn }) =>
    leg === added.leg
      ? ticker !== added.ticker || turn !== added.turn
      : turn > added.turn - TURNS_GONE_MS
  )
  const own = kept.filter(({ leg }) => leg === added.leg)
  const tooMany = own.length + 1 - TURNS_TOLD * markets
  const gone = new Set(own.slice(0, Math.max(0, tooMany)))
  return [...kept.filter((one) => !gone.has(one)), added]
}

export interface BotPrices {
  /** The real exchange, or Kalshi's demo exchange with its made-up market. */
  source: "kalshi" | "kalshi_demo"
  /** When the newest price that it has was quoted. Null before the first one. */
  lastTs: number | null
}

/** Whether a bot can read commands with money settings. Nobody has to read them while no bot has reported. */
export const knowsMoney = (
  status: Pick<BotStatusDetails, "money"> | null
): boolean => status === null || status.money !== undefined

/** Whether a bot can trade a plan of several strategies. Nobody has to read one while no bot has reported. */
export const knowsSets = (
  status: Pick<BotStatusDetails, "sets"> | null
): boolean => status === null || status.sets === true

/** Whether the bot's program runs the bots of the list (`bots/list.ts`). Nobody has to read it while no bot has reported. */
export const knowsList = (
  status: Pick<BotStatusDetails, "listed"> | null
): boolean => status === null || status.listed === true

/** Whether a bot can trade a part that grows. Nobody has to read one while no bot has reported. */
export const knowsGrowth = (
  status: Pick<BotStatusDetails, "grows"> | null
): boolean => status === null || status.grows === true

/** Whether a bot can read limits that are not set and a permission without an end. */
export const knowsOpenEnds = (
  status: Pick<BotStatusDetails, "openEnds"> | null
): boolean => status === null || status.openEnds === true

/** Whether a bot can read amounts that are shares of the account, and the setting for the edge following. */
export const knowsShares = (
  status: Pick<BotStatusDetails, "shares"> | null
): boolean => status === null || status.shares === true

/** Whether a bot can read the setting for the cash on Kalshi's other exchanges. */
export const knowsMoveCash = (
  status: Pick<BotStatusDetails, "movesCash"> | null
): boolean => status === null || status.movesCash !== undefined

/** Whether that setting changes anything for a bot: Kalshi lets it move cash. */
export const canMoveCash = (
  status: Pick<BotStatusDetails, "movesCash"> | null
): boolean => status === null || status.movesCash === true

/**
 * What the bot holds of its own orders. Whatever is shown or counted as a trade of the
 * bot reads this. What the account is worth reads `positions`.
 */
export const botsPositions = (
  status: (Pick<BotStatus, "positions"> & BotStatusDetails) | null | undefined
): readonly Position[] => status?.ownPositions ?? status?.positions ?? []

/** Whether a bot can go to the account at Kalshi that was picked. A bot that has not reported has not said which accounts there are. */
export const knowsAccounts = <T extends Pick<BotStatusDetails, "accounts">>(
  status: T | null
): status is T & { accounts: BotAccounts } => status?.accounts !== undefined

/** The bot writes a sign of life at least every 30 seconds. After a minute without one it is taken to be gone. */
export const BOT_SILENT_MS = 60_000

/** How long the exchange may take to pay a result out. Until then it shows less cash than the books of the bot. */
export const PAYOUT_MS = 5 * 60_000

/** Whether the last sign of life is too old for the bot to be running. A time that is no number counts as silence. */
export const isBotSilent = (heartbeatTs: number, now: number): boolean =>
  !(now - heartbeatTs <= BOT_SILENT_MS)

/** The losses that end a run, as `lossStop` names them. */
export type LossStop = Extract<
  StopReason,
  "daily_loss" | "total_loss" | "drawdown"
>

/** How far a run is from one of its stops. */
export interface StopDistance {
  stop: LossStop
  /** The limit in force. */
  limit: Micros
  /** What the run can still lose before this stop ends it. Zero or less: the stop is reached. */
  left: Micros
}

/**
 * The distance to each stop, from the numbers of a status: the loss of the
 * day, the loss of the run, and the fall from the best point. They are the
 * three that `lossStop` asks about, in the same order as on the page. A limit
 * that is not set is no stop and is left out.
 */
export function stopDistances({
  limits,
  pnlToday,
  pnlTotal,
  drawdown,
}: Pick<
  BotStatus,
  "limits" | "pnlToday" | "pnlTotal" | "drawdown"
>): StopDistance[] {
  const stops: [stop: LossStop, limit: Micros | null, lost: Micros][] = [
    ["daily_loss", limits.maxDailyLoss, -pnlToday],
    ["total_loss", limits.maxTotalLoss, -pnlTotal],
    ["drawdown", limits.maxDrawdown, drawdown],
  ]
  return stops.flatMap(([stop, limit, lost]) =>
    limit === null ? [] : [{ stop, limit, left: limit - lost }]
  )
}

export type BotEvent =
  | { type: "state"; ts: number; state: BotState; note: string }
  | { type: "order"; ts: number; order: Order }
  | { type: "fill"; ts: number; fill: Fill }
  /** An order the rule wanted and the limits refused. */
  | { type: "refused"; ts: number; ticker: string; reason: string }
  | { type: "settled"; ts: number; ticker: string; pnl: Micros }

/** The limits that a run went on with after the owner had changed them. */
export interface LimitChange {
  /** When the bot began to go by them. */
  ts: number
  limits: RiskLimits
}

export interface EquityPoint {
  ts: number
  pnl: Micros
}

/** What a document has that nobody has set limits in. The first arm on paper puts `PAPER_LIMITS` in their place. */
export const DEFAULT_LIMITS = {
  maxOrderContracts: 10,
  maxMarketLoss: 10_000_000,
  maxOpenLoss: 25_000_000,
  maxDailyLoss: 25_000_000,
  maxTotalLoss: 100_000_000,
  // The same as the total loss: a run that is ahead may give back as much as a new run may lose, and no more.
  maxDrawdown: 100_000_000,
  maxOrdersPerMinute: 30,
  maxOpenOrders: 10,
  maxQuoteAgeMs: 2_000,
  minSecondsToClose: 20,
} satisfies RiskLimits

/* The signal log */

/** The best prices of a market at one moment, as the bot saw them. Null where nobody was. */
export interface SeenQuote {
  /** The time the price carries, which is at or before the moment it was looked at. */
  ts: number
  bid: Price | null
  bidQty: Qty
  ask: Price | null
  askQty: Qty
}

/** The best prices and sizes of each side of the book, best first. */
export interface SeenBook {
  ts: number
  bids: [price: Price, qty: Qty][]
  asks: [price: Price, qty: Qty][]
}

/** How long after a signal the price is written down again, to tell what the signal was worth. */
export const QUOTE_AFTER_MS = [60_000, 180_000, 300_000] as const
export type QuoteAfterMs = (typeof QUOTE_AFTER_MS)[number]

/**
 * One line of the signal log. A line is written once, in the order of `seq`, and
 * never changed. What is known only later (a fill, the price some minutes on)
 * gets a line of its own that points back with `signal`.
 */
export type SignalLine =
  /** A run starts: which rule, with which limits. */
  | {
      kind: "run"
      ts: number
      runId: string
      mode: RunMode
      rule: BotRule
      limits: RiskLimits
      /** The strategies of a run that trades several: each one as the bot's code names its rule, and where it trades. Then `rule` is the first of them. */
      legs?: { id: string; checksum: string; markets: PlanMarket[] }[]
    }
  /** The limits changed while the run was on. From this line on these are in force. */
  | { kind: "limits"; ts: number; runId: string; limits: RiskLimits }
  /** The rule wants to buy, or to leave its sale at the target (`isSaleSignal`). Written before the order leaves and before the window's result is known. */
  | {
      kind: "signal"
      ts: number
      runId: string
      /** The strategy that wants it, where the run trades several. */
      leg?: string
      ticker: string
      closeTs: number
      side: Side
      /** The rule's own words for why. */
      reason: string
      /** The quote at the decision. */
      quote: SeenQuote
      /** The best prices and sizes of the book at that moment. Null when the book was not known. */
      book: SeenBook | null
      /** The odds of YES the rule went by, 0 to 1. Null when there were none. */
      model: number | null
      blended: number | null
      /** Bitcoin at that moment. */
      index: number | null
      /** How far the index in the odds was behind the quote, as `MarketView` has it. Below zero when it was ahead. This and the next are left out while nobody can tell, and by an older bot. */
      indexDelayMs?: number
      /** From the end of the newest minute in the forecast to that reading of the index. */
      minuteAgeMs?: number
      /** Midnight UTC of the night whose numbers gave these odds. Left out where the rule goes by the usual numbers. */
      nightTs?: number
      /** What the account was worth at that moment, as `BotStatus.worth` counts it. The capture ledger divides what the orders made by it (`capture/growth.ts`). Left out by an older bot. */
      worth?: Micros
      /** Until when the markets had closed from which the trust behind `blended` was learned. Left out where nothing was learned from odds like these, and by an older bot. */
      through?: number
      /** The order that goes out for it. Null when the limits refused it. */
      order: {
        clientId: string
        book: BookSide
        price: Price
        qty: Qty
        expiresTs: number | null
      } | null
      /** Why the limits refused it. Null when the order goes out. */
      refused: string | null
    }
  /** A fill of a signal's order: the price really paid. */
  | {
      kind: "fill"
      ts: number
      signal: number
      clientId: string
      /** YES price, as everywhere. */
      price: Price
      qty: Qty
      fee: Micros
      maker: boolean
      /** When the exchange says it traded. */
      fillTs: number
    }
  /** A signal's order is over. The fills in `filledQty` are written down before this line. One that turns up later all the same gets a line of its own after it. */
  | {
      kind: "order"
      ts: number
      signal: number
      clientId: string
      status: OrderStatus
      filledQty: Qty
      error: string | null
      /** From the index reading to the answer. Left out for an order that never left, after a restart in between, and by an older bot. */
      times?: OrderLineTimes
    }
  /** The quote some minutes after a signal. Null with the reason when there was none to see. */
  | {
      kind: "quote"
      ts: number
      signal: number
      ticker: string
      afterMs: QuoteAfterMs
      quote: SeenQuote | null
      why: string | null
    }
  /** A run ends. */
  | {
      kind: "stop"
      ts: number
      runId: string
      reason: StopReason
      note: string
    }

/**
 * When an order went out, by the bot's clock in whole milliseconds. What nobody can tell
 * is left out. `records/order-delay.ts` makes the seconds of a day out of it, and
 * `records/reaction.ts` the time that the bot needs to react.
 */
export interface OrderLineTimes {
  /** The moment that the index reading behind the odds describes. */
  indexTs?: number
  /** When the bot heard that reading. */
  indexHeardTs?: number
  /** When the look began that decided it. Left out for a sale, which takes a shorter way. */
  lookTs?: number
  /** When the order was handed to the place to trade. */
  sentTs: number
  /** When the exchange says it took the order in. That is its own clock, which the bot's follows. */
  exchangeTs?: number
  /** When the exchange had answered. */
  answeredTs?: number
}

/** A line with its place in the chain. `hash` covers `seq`, `prev` and the line. */
export interface SignalEntry {
  /** Counts from 1, without gaps. */
  seq: number
  /** The hash of the line before. 64 zeros for the first one. */
  prev: string
  hash: string
  line: SignalLine
}

export const SIGNAL_GENESIS = "0".repeat(64)

/** The text that the hash of a line is made of. */
export const signalText = (
  seq: number,
  prev: string,
  line: SignalLine
): string => `${seq}\n${prev}\n${canonicalJson(line)}`

/**
 * Whether the line of a signal is about the sale that a rule leaves in the book at its target. It
 * has a line because it waits for the log before it leaves, as a purchase does. It buys nothing,
 * and its `side` is the other one than it sells, so whoever counts or shows purchases leaves it out.
 */
export const isSaleSignal = ({
  reason,
}: Pick<Extract<SignalLine, { kind: "signal" }>, "reason">): boolean =>
  isSaleOrder({ reduceOnly: false, reason })

/**
 * Where the price 3 minutes after a signal comes from: a quote with both sides, one whose empty
 * side was filled in (`middleOf`), or nowhere, because a side was empty at another price, the
 * market had closed by then, or the bot did not see it.
 */
export type PriceAfter =
  | "both_sides"
  | "empty_side_filled_in"
  | "empty_side_left_out"
  | "market_closed"
  | "not_seen"

/** What one signal cost and what it was worth afterwards, all in price units of the side it bought. */
export interface SignalCost {
  seq: number
  ts: number
  ticker: string
  side: Side
  /** The best offer for that side at the decision. Null when nobody offered. */
  quoted: Price | null
  /** Contracts that filled. */
  filledQty: Qty
  /** What a contract cost on average, without and with the fee. Null when nothing filled. */
  paid: number | null
  paidWithFee: number | null
  /**
   * How much of `paidWithFee` Kalshi's rounding took (`roundingIn`). On an order of a hundredth of
   * a contract it is up to a cent, so whoever judges the prices takes it out. The log does
   * not say what the market charges: the usual fees stand for it, so a small order at rest on
   * a market that charges such orders seems up to that fee cheaper. Null when nothing filled.
   */
  rounding: number | null
  /** The middle of the spread for that side (`middleOf`) 1, 3 and 5 minutes after the decision. Null where it was not seen. */
  after: Record<QuoteAfterMs, number | null>
  /** What `after[180000]` rests on, or why it is null. */
  after3m: PriceAfter
  /**
   * Gate 4: the price 3 minutes later minus the price paid, fee included. Above
   * zero the signal was worth more than it cost. Null when nothing filled or
   * there was no price to see 3 minutes later.
   */
  gain3m: number | null
}

/** Within so much of 0 or $1 the market has decided, and the side that nobody quotes any more stands at the end of its range. */
const NEAR_THE_END = CENT

/**
 * The middle of a quote, in the price of YES. A side that is as good as won has no offer, and
 * one that is as good as lost has no bid. Such a quote counts with $1 or nothing in the empty
 * place: left out, the average of favorites would lack those that went best. That is off by half
 * a cent at most. Null where one side is missing at any other price: a contract at 90¢ still
 * loses one time in ten, so that is a thin book and says nothing.
 */
function middleOf({ bid, ask }: Pick<SeenQuote, "bid" | "ask">): number | null {
  const low = bid ?? (ask !== null && ask <= NEAR_THE_END ? 0 : null)
  const high =
    ask ?? (bid !== null && bid >= PRICE_ONE - NEAR_THE_END ? PRICE_ONE : null)
  return low === null || high === null ? null : (low + high) / 2
}

/** Reads from the log what every signal cost. Lines of other kinds, signals that the limits refused and sales (`isSaleSignal`) are left out. */
export function signalCosts(entries: readonly SignalEntry[]): SignalCost[] {
  const forSide = (side: Side, yes: number): number =>
    side === "yes" ? yes : PRICE_ONE - yes
  const costs = new Map<number, SignalCost>()
  const totals = new Map<
    number,
    { value: number; fees: number; rounding: number }
  >()
  for (const { seq, line } of entries) {
    if (line.kind === "signal" && line.order && !isSaleSignal(line)) {
      const { side, quote } = line
      const offer = side === "yes" ? quote.ask : quote.bid
      costs.set(seq, {
        seq,
        ts: line.ts,
        ticker: line.ticker,
        side,
        quoted: offer === null ? null : forSide(side, offer),
        filledQty: 0,
        paid: null,
        paidWithFee: null,
        rounding: null,
        after: { 60000: null, 180000: null, 300000: null },
        after3m:
          line.ts + 180_000 >= line.closeTs ? "market_closed" : "not_seen",
        gain3m: null,
      })
      totals.set(seq, { value: 0, fees: 0, rounding: 0 })
    }
    if (line.kind === "fill") {
      const cost = costs.get(line.signal)
      const total = totals.get(line.signal)
      if (!cost || !total) continue
      cost.filledQty += line.qty
      total.value += forSide(cost.side, line.price) * line.qty
      total.fees += line.fee
      total.rounding += roundingIn(line, STANDARD_FEES)
      cost.paid = total.value / cost.filledQty
      cost.paidWithFee = (total.value + total.fees) / cost.filledQty
      cost.rounding = total.rounding / cost.filledQty
    }
    if (line.kind === "quote" && line.quote) {
      const cost = costs.get(line.signal)
      const middle = middleOf(line.quote)
      if (!cost) continue
      if (middle !== null) cost.after[line.afterMs] = forSide(cost.side, middle)
      const { bid, ask } = line.quote
      if (line.afterMs === 180_000 && (bid !== null || ask !== null))
        cost.after3m =
          bid !== null && ask !== null
            ? "both_sides"
            : middle === null
              ? "empty_side_left_out"
              : "empty_side_filled_in"
    }
  }
  return [...costs.values()].map((cost) => {
    const later = cost.after[180000]
    const { paidWithFee } = cost
    return {
      ...cost,
      gain3m:
        later === null || paidWithFee === null ? null : later - paidWithFee,
    }
  })
}
