/**
 * Checks a rule before anything trades on it, wherever it came from: a form, a
 * saved file or a link. What passes makes sense as a whole, not just field by field.
 */
import { z } from "zod"
import type { Entry, Rule, RuleMarket } from "../rule"

/** Seconds from open to close. */
const LIFE: Record<RuleMarket, number> = {
  updown: 900,
  above: 3_600,
  range: 3_600,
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

const entry = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("edge"),
    minEdge: between(0, 50),
    odds: z.enum(["blended", "model"]),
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

const fields = z.strictObject({
  version: z.literal(1),
  market: z.enum(["updown", "above", "range"]),
  entry,
  filters: z.strictObject({
    secondsLeft: z.strictObject({ min: whole(0, 3_600), max: seconds }),
    price: z.strictObject({ min: between(0.1, 99.9), max: between(0.1, 99.9) }),
    maxSpread: between(0.1, 100),
    hours: z.strictObject({ from: whole(0, 23), to: whole(0, 23) }).nullable(),
    skipNews: z.boolean(),
  }),
  order: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("take"), maxSlippage: between(0, 20) }),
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
    after: seconds.nullable(),
    beforeClose: seconds.nullable(),
    onReversal: z.boolean(),
    targetStyle: z.enum(["wait", "take"]),
  }),
  size: z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("contracts"),
      contracts: whole(1, 10_000),
    }),
    z.strictObject({ kind: z.literal("dollars"), dollars: between(1, 10_000) }),
    z.strictObject({
      kind: z.literal("kelly"),
      fraction: between(0.01, 1),
      maxDollars: between(1, 10_000),
    }),
  ]),
  maxEntries: whole(1, 100),
  cooldown: whole(0, 3_600),
  every: whole(30, 900).optional(),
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
      `This market is only open for ${LIFE[market]} seconds.`,
    ]
  if (price.min >= price.max)
    yield ["filters.price.min", "The lowest price has to be below the highest."]
  if (hours !== null && hours.from === hours.to)
    yield ["filters.hours.to", "Pick a later hour, or trade all day."]

  if (entry.kind === "always" && entry.side === "both" && order.kind === "take")
    yield ["order.kind", "Quoting both sides only works with waiting orders."]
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

  if (every === undefined) return
  const { target, stop, after, beforeClose, onReversal } = exit
  if (order.kind !== "take")
    yield ["every", "Buying in turns only works with orders that buy at once."]
  if (
    [target, stop, after, beforeClose].some((way) => way !== null) ||
    onReversal
  )
    yield ["every", "A rule that buys in turns has to hold to the result."]
  if (size.kind !== "contracts")
    yield [
      "every",
      "A rule that buys in turns needs a fixed number of contracts.",
    ]
}

const ruleSchema = fields.superRefine((rule, context) => {
  for (const [field, message] of contradictions(rule))
    context.addIssue({ code: "custom", path: field.split("."), message })
})

export interface RuleProblem {
  /** Where it is, for example "exit.stop". */
  field: string
  message: string
}

export type ParsedRule =
  { ok: true; rule: Rule } | { ok: false; problems: RuleProblem[] }

export function parseRule(input: unknown): ParsedRule {
  const parsed = ruleSchema.safeParse(input)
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
 * A short name for exactly this rule, to count how many different ones were
 * tried. The order of the keys makes no difference, everything else does.
 */
export function ruleHash(rule: Rule): string {
  const text = JSON.stringify(rule, (_key, value: unknown) =>
    value !== null && typeof value === "object"
      ? Object.fromEntries(
          Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))
        )
      : value
  )
  return hash(text)
}

/** cyrb53: small, quick and 53 bits long, so two rules do not end up with the same one by chance. */
function hash(text: string): string {
  let a = 0xdeadbeef
  let b = 0x41c6ce57
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    a = Math.imul(a ^ code, 2_654_435_761)
    b = Math.imul(b ^ code, 1_597_334_677)
  }
  const mixed = (x: number, y: number): number =>
    Math.imul(x ^ (x >>> 16), 2_246_822_507) ^
    Math.imul(y ^ (y >>> 13), 3_266_489_909)
  a = mixed(a, b)
  b = mixed(b, a)
  const number = 4_294_967_296 * (2_097_151 & b) + (a >>> 0)
  return number.toString(16).padStart(14, "0")
}
