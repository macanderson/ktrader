/**
 * Checks a rule before anything trades on it, wherever it came from: a form, a
 * saved file or a link. What passes makes sense as a whole, not just field by field.
 */
import { z } from "zod"
import { BID_FIRST_LEAD, FEWEST_A_MINUTE, leavesOnlyAtLine } from "../rule"
import type { Entry, Rule, RuleMarket } from "../rule"
import { MOST_DOLLARS, priceFromCents } from "../units"
import { hashOf, onceForEach } from "./hash"

/** Seconds from open to close. For the ladder of an hour, the last quarter that such a rule trades. */
const LIFE: Record<RuleMarket, number> = {
  updown: 900,
  above: 3_600,
  range: 3_600,
  ladder: 900,
}

function between(from: number, to: number) {
  const error = `Has to be a number from ${from} to ${to}.`
  return z.number(error).min(from, error).max(to, error)
}

function whole(from: number, to: number) {
  const error = `Has to be a whole number from ${from} to ${to}.`
  return z.int(error).min(from, error).max(to, error)
}

const stance = z.enum(["follow", "fade"])
const seconds = whole(1, 3_600)
/** Hundredths of a percent. Bitcoin rarely moves 5% in an hour. */
const move = between(0.1, 500)

/** What a contract type calls its model: `modelVersion` in `platform/contract-type.ts`. Letters and signs, without a space. */
const MODEL_VERSION = /^[\x21-\x7e]{1,80}$/
/** What names a model over variables: `modelHash` in `models/model.ts`. */
const MODEL_HASH = /^[0-9a-f]{64}$/

const entry = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("edge"),
    minEdge: between(0, 50),
    maxEdge: between(0, 50).optional(),
    odds: z.enum(["blended", "model"]),
    numbers: z
      .enum(
        ["nightly", "package", "variables"],
        'Has to be "nightly", "package" or "variables", or left out.'
      )
      .optional(),
    modelVersion: z
      .string()
      .regex(
        MODEL_VERSION,
        "Has to be the version of a model, such as sample-1, without a space."
      )
      .optional(),
    waitsForMinute: z.literal(true, "Has to be true, or left out.").optional(),
  }),
  z.strictObject({
    kind: z.literal("price_move"),
    move: between(0.1, 90),
    seconds,
    stance,
  }),
  z.strictObject({
    kind: z.literal("bitcoin_move"),
    bps: move,
    seconds,
    stance,
  }),
  z.strictObject({
    kind: z.literal("leader"),
    pick: z.enum(["leader", "trailer"]),
  }),
  z.strictObject({
    kind: z.literal("last_window"),
    sd: between(0, 10),
    stance,
  }),
  z.strictObject({
    kind: z.literal("big_orders"),
    dollars: between(100, 10_000_000),
    seconds,
    stance,
  }),
  z.strictObject({
    kind: z.literal("always"),
    side: z.enum(["yes", "no", "both"]),
  }),
])

/**
 * How much a rule buys, and how often, is the owner's choice, and the code sets no
 * limit of its own (ADR 0002). So these numbers end only where counting does: at the
 * least that two of them can differ by, and at the most that is still exact.
 */
const beyondCounting = (most: number): string =>
  `Has to be ${most.toLocaleString("en-US")} or less. More cannot be counted exactly.`

function amount(from: number, most: number) {
  const error = `Has to be a number of ${from} or more.`
  return z.number(error).min(from, error).max(most, beyondCounting(most))
}

/** A sum for one trade. A cent is enough to name, because Kalshi sells a hundredth of a contract. */
const stake = amount(0.01, MOST_DOLLARS)
/** Told apart to a hundredth of a percent, as in `tradeHash`. More than 1 bets more than the whole Kelly stake. */
const kellyFraction = amount(
  0.0001,
  Math.floor(Number.MAX_SAFE_INTEGER / 10_000)
)

/** A whole number of 1 or more. */
function count(most: number) {
  const error = "Has to be a whole number of 1 or more."
  // The most comes first: a number far above it is no exact whole number either.
  return z
    .number(error)
    .max(most, { error: beyondCounting(most), abort: true })
    .int({ error, abort: true })
    .min(1, error)
}

const contractsSize = z.strictObject({
  kind: z.literal("contracts"),
  // Each pays a dollar, so as many of them can be counted as dollars.
  contracts: count(MOST_DOLLARS),
})
const dollarsSize = z.strictObject({
  kind: z.literal("dollars"),
  dollars: stake,
})
const kellyShare = {
  kind: z.literal("kelly"),
  fraction: kellyFraction,
}

const fields = z.strictObject({
  version: z.literal(1),
  market: z.enum(["updown", "above", "range", "ladder"]),
  entry,
  filters: z.strictObject({
    secondsLeft: z.strictObject({ min: whole(0, 3_600), max: seconds }),
    price: z.strictObject({ min: between(0.1, 99.9), max: between(0.1, 99.9) }),
    maxSpread: between(0.1, 100),
    hours: z.strictObject({ from: whole(0, 23), to: whole(0, 23) }).nullable(),
    skipNews: z.boolean(),
  }),
  order: z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("take"),
      maxSlippage: between(0, 20),
      upTo: z.literal("edge", 'Has to be "edge", or left out.').optional(),
      bidFirst: whole(1, 600).optional(),
      bidAt: z
        .literal("below_offer", 'Has to be "below_offer", or left out.')
        .optional(),
    }),
    z.strictObject({
      kind: z.literal("wait"),
      offset: between(-20, 20),
      cancelAfter: whole(3, 3_600),
      cancelOnMove: move.nullable(),
    }),
  ]),
  exit: z.strictObject({
    target: between(0.1, 99).nullable(),
    stop: between(0.1, 99).nullable(),
    stopLine: between(1, 99).optional(),
    after: seconds.nullable(),
    beforeClose: seconds.nullable(),
    onReversal: z.boolean(),
    targetStyle: z.enum(["wait", "take"]),
  }),
  size: z.discriminatedUnion("kind", [
    contractsSize,
    dollarsSize,
    z.strictObject({
      ...kellyShare,
      bankroll: stake,
      cap: stake.nullable(),
    }),
  ]),
  maxEntries: count(Number.MAX_SAFE_INTEGER),
  cooldown: whole(0, 3_600),
  every: whole(30, 900).optional(),
  pace: z
    .strictObject({
      entries: z.enum(["turn", "change"]),
      exits: z.enum(["turn", "change"]),
      perMinute: whole(FEWEST_A_MINUTE, 600),
      moveBy: between(0.1, 50).optional(),
    })
    .optional(),
  stakeModelVersion: z
    .string()
    .regex(
      MODEL_HASH,
      "The stake goes by one model. Give the hash of its document: 64 digits from 0 to 9 and a to f, or leave this out. A fixed stake does not look at it."
    )
    .optional(),
}) satisfies z.ZodType<Rule>

/** A rule that was saved before a Kelly size had a bankroll and a cap. */
const oldFields = z.strictObject({
  ...fields.shape,
  size: z.discriminatedUnion("kind", [
    contractsSize,
    dollarsSize,
    z.strictObject({ ...kellyShare, maxDollars: stake }),
  ]),
}) satisfies z.ZodType<Rule>

/** Signals that say the same thing from the first second of a contract to the last. */
const NEVER_TURNS: ReadonlySet<Entry["kind"]> = new Set([
  "last_window",
  "always",
])

/** Everything that is wrong with the fields taken together, with the field to point at. */
function* contradictions({
  market,
  entry,
  filters,
  order,
  exit,
  size,
  every,
  pace,
  stakeModelVersion,
}: Rule): Generator<[field: string, message: string]> {
  const { secondsLeft, price, hours } = filters
  if (secondsLeft.min >= secondsLeft.max)
    yield [
      "filters.secondsLeft.min",
      "The least time left has to be below the most.",
    ]
  if (secondsLeft.max > LIFE[market])
    yield [
      "filters.secondsLeft.max",
      market === "ladder"
        ? `A rule for all levels of an hour buys only in the last ${LIFE[market]} seconds of the hour.`
        : `This market is only open for ${LIFE[market]} seconds.`,
    ]
  if (price.min >= price.max)
    yield ["filters.price.min", "The lowest price has to be below the highest."]
  if (hours !== null && hours.from === hours.to)
    yield ["filters.hours.to", "Pick a later hour, or trade all day."]

  if (entry.kind === "always" && entry.side === "both" && order.kind === "take")
    yield ["order.kind", "Quoting both sides only works with waiting orders."]
  if (order.kind === "take" && order.upTo !== undefined) {
    // Only this signal says what a contract is worth, and so how far a price may go.
    if (entry.kind !== "edge")
      yield [
        "order.upTo",
        "A rule can pay up to the edge only when its signal is that the odds beat the price. Choose that signal, or leave this out.",
      ]
    if (order.maxSlippage !== 0)
      yield [
        "order.maxSlippage",
        "An order that pays up to the edge takes its limit from the edge. Set this to 0.",
      ]
  }
  // The engine counts hundredths of a cent, so two that are the same there leave nothing to buy.
  if (
    entry.kind === "edge" &&
    entry.maxEdge !== undefined &&
    priceFromCents(entry.maxEdge) <= priceFromCents(entry.minEdge)
  )
    yield [
      "entry.maxEdge",
      "The highest edge has to be above the lowest one. Pick a higher number, or leave this out.",
    ]
  if (entry.kind === "edge") {
    const isOfPackage = entry.numbers === "package"
    const isOfVariables = entry.numbers === "variables"
    // Another model gives other odds, and that is another strategy. So a rule names the one it was made for.
    if (isOfPackage && entry.modelVersion === undefined)
      yield [
        "entry.modelVersion",
        "Odds from a package of contract types come from one version of its model. Name the version that this rule was made for.",
      ]
    if (!isOfPackage && !isOfVariables && entry.modelVersion !== undefined)
      yield [
        "entry.modelVersion",
        'Only odds from a package or from a model over variables name a model. Set the numbers to "package" or "variables", or leave this out.',
      ]
    if (isOfVariables) {
      if (!MODEL_HASH.test(entry.modelVersion ?? ""))
        yield [
          "entry.modelVersion",
          "Odds from a model over variables come from one model. Give the hash of its document: 64 digits from 0 to 9 and a to f.",
        ]
      // The blend is learned from our own pricing model's trust, which says nothing of this model.
      if (entry.odds !== "model")
        yield [
          "entry.odds",
          'The odds of a model over variables are not mixed with the price. Set this to "model".',
        ]
      if (market !== "updown")
        yield [
          "entry.numbers",
          "A model over variables reads the whole order book, which the bot hears of up-or-down contracts alone. Choose that market, or leave this out.",
        ]
    }
    if (isOfPackage && market === "ladder")
      yield [
        "entry.numbers",
        "A rule for all levels of an hour goes by ktrader's own odds with tails that no package has. Choose another market, or leave this out.",
      ]
  }
  if (stakeModelVersion !== undefined && market !== "updown")
    yield [
      "stakeModelVersion",
      "A model over variables reads the whole order book, which the bot hears of up-or-down contracts alone. Choose that market, or leave this out.",
    ]
  if (entry.kind === "last_window" && market !== "updown")
    yield [
      "entry.kind",
      "Only the 15-minute markets have a previous window to go by.",
    ]
  if (entry.kind === "bitcoin_move" && market === "range")
    yield [
      "entry.kind",
      "Bitcoin moving up or down does not say whether it ends inside a range.",
    ]
  if (
    entry.kind === "price_move" &&
    entry.seconds + secondsLeft.min > LIFE[market]
  )
    yield [
      "entry.seconds",
      "The contract is not open long enough to look back that far.",
    ]

  if (exit.stop !== null && exit.stop >= price.min)
    yield [
      "exit.stop",
      `A contract bought at ${price.min}¢ cannot fall by ${exit.stop}¢. Lower the stop or raise the lowest price.`,
    ]
  if (exit.stopLine !== undefined && exit.stopLine >= price.min)
    yield [
      "exit.stopLine",
      `A contract bought at ${price.min}¢ is at this line already and would be sold at once. Lower the line or raise the lowest price.`,
    ]
  if (exit.target !== null && price.min + exit.target >= 100)
    yield ["exit.target", "No contract this rule buys can rise that far."]
  if (exit.after !== null && exit.after >= secondsLeft.max)
    yield ["exit.after", "The contract closes before this time is over."]
  if (exit.beforeClose !== null && exit.beforeClose >= secondsLeft.min)
    yield [
      "exit.beforeClose",
      "The rule may still buy when it is already time to sell. Raise the least time left or sell closer to the close.",
    ]
  if (exit.onReversal && NEVER_TURNS.has(entry.kind))
    yield ["exit.onReversal", "This signal never turns around."]

  if (market === "ladder") {
    // The blended odds do not fit: they are learned from odds with other tails (`tailsOf`).
    if (entry.kind !== "edge" || entry.odds !== "model")
      yield [
        entry.kind === "edge" ? "entry.odds" : "entry.kind",
        "A rule for all levels of an hour picks the level by ktrader's own odds. Choose the signal that those odds beat the price.",
      ]
    if (every === undefined)
      yield [
        "every",
        "A rule for all levels of an hour buys in turns. Say how often it looks.",
      ]
    // By the time the bid is over, another strike can be the best one.
    if (order.kind === "take" && order.bidFirst !== undefined)
      yield [
        "order.bidFirst",
        "A rule for all levels of an hour buys at once. Leave this out.",
      ]
  }

  if (
    order.kind === "take" &&
    order.bidAt !== undefined &&
    order.bidFirst === undefined
  )
    yield [
      "order.bidAt",
      "This says where the first bid stands, and the rule sends none. Say for how many seconds it bids first, or leave this out.",
    ]

  if (order.kind === "take" && order.bidFirst !== undefined) {
    const longest = (every ?? 0) - BID_FIRST_LEAD
    if (every === undefined)
      yield [
        "order.bidFirst",
        "A rule can bid first only when it buys in turns. Say how often it buys, or leave this out.",
      ]
    else if (order.bidFirst > longest)
      yield [
        "order.bidFirst",
        `The wait at the bid has to end ${BID_FIRST_LEAD} seconds before the next turn, so that what is left can still be bought. Here that is ${longest} seconds at most.`,
      ]
  }

  if (
    entry.kind === "edge" &&
    entry.waitsForMinute !== undefined &&
    every === undefined
  )
    yield [
      "entry.waitsForMinute",
      "Only a rule that buys in turns can wait for the minute. Say how often it buys, or leave this out.",
    ]

  if (pace !== undefined) {
    // Kalshi's whole book comes for the up-or-down contracts alone, and no change is decided without one.
    if (market !== "updown")
      yield [
        "pace",
        "Only a rule for up-or-down contracts can have a pace of its own: the bot hears the whole order book of no others.",
      ]
    if (
      every === undefined &&
      (pace.entries === "turn" || pace.exits === "turn")
    )
      yield [
        "pace",
        'A rule without turns has no turn to decide in. Set both to "change", or say how often it buys.',
      ]
    if (pace.moveBy !== undefined && order.kind !== "wait")
      yield [
        "pace.moveBy",
        "Only an order that waits can move. Choose such an order, or leave this out.",
      ]
  }

  if (every === undefined) return
  if (order.kind !== "take")
    yield ["every", "Buying in turns only works with orders that buy at once."]
  if (!leavesOnlyAtLine({ exit }))
    yield [
      "every",
      "A rule that buys in turns has to hold to the result. It can only sell at a stop line.",
    ]
  if (size.kind !== "contracts")
    yield [
      "every",
      "A rule that buys in turns needs a fixed number of contracts.",
    ]
}

function makesSense(rule: Rule, context: z.RefinementCtx): void {
  for (const [field, message] of contradictions(rule))
    context.addIssue({ code: "custom", path: field.split("."), message })
}
/** For whoever has to say in JSON Schema what a rule looks like. `parseRule` is still what decides. */
export const ruleSchema = fields.superRefine(makesSense)
const oldRuleSchema = oldFields.superRefine(makesSense)

const has = <K extends string>(
  value: unknown,
  key: K
): value is Record<K, unknown> =>
  typeof value === "object" && value !== null && key in value

const hasOldSize = (input: unknown): boolean =>
  has(input, "size") && has(input.size, "maxDollars")

export interface RuleProblem {
  /** Where it is, for example "exit.stop". */
  field: string
  message: string
}

export type ParsedRule =
  { ok: true; rule: Rule } | { ok: false; problems: RuleProblem[] }

/** A valid rule comes back as it is, also one with a size from before: `ruleChecksum` names its exact settings. */
export function parseRule(input: unknown): ParsedRule {
  const schema = hasOldSize(input) ? oldRuleSchema : ruleSchema
  const parsed = schema.safeParse(input)
  if (parsed.success) return { ok: true, rule: parsed.data }
  return {
    ok: false,
    problems: parsed.error.issues.map(({ path, message }) => ({
      field: path.join("."),
      message,
    })),
  }
}

/**
 * A short name for exactly these settings. The order of the keys makes no
 * difference, everything else does. Whether two rules trade alike is a question
 * for `tradeHash`.
 */
export const ruleHash = onceForEach((rule: Rule): string => hashOf(rule))
