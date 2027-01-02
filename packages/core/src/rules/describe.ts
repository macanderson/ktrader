/**
 * Any rule in words, so that its owner can check it before trusting it: part by
 * part under a label each, and as one or two plain sentences. This is the only
 * place that puts a rule into words.
 */
import type {
  Entry,
  ExitPlan,
  Filters,
  OrderStyle,
  Pace,
  Rule,
  RuleMarket,
} from "../rule"
import { turnPause } from "../rule"
import { kellyMoney } from "./size"

export interface RuleWords {
  /** One line for each part of the rule. */
  parts: { label: string; text: string }[]
  sentence: string
}

export function ruleInWords(rule: Rule): RuleWords {
  const { market, entry, filters, order, exit, size } = rule
  const { every, maxEntries, pace } = rule
  const inHour = market === "ladder" ? " an hour" : ""
  const buys =
    every !== undefined
      ? `Every ${time(every)}, ${maxEntries === 1 ? `once${inHour} at most` : `up to ${grouped(maxEntries)} times${inHour}`}, buys`
      : order.kind === "take"
        ? "Buys"
        : "Waits to buy"
  const only = filterWords(filters)
  const more = only.map(({ words }) => words).join("")
  // What says where the numbers come from is set off on both sides.
  const isSetOff = entry.kind === "edge" && entry.numbers !== undefined
  const comma = isSetOff && more.startsWith(" ") ? "," : ""
  return {
    parts: [
      { label: "Market", text: MARKETS[market] },
      { label: "Buys when", text: entryPart(entry) },
      { label: "Only with", text: only.map(({ part }) => part).join(", ") },
      { label: "Orders", text: orderPart(order) },
      { label: "Sells", text: exitPart(exit) },
      {
        label: "Size",
        text: `${sizePart(size)}${stakeModelPart(rule)}`,
      },
      { label: "How often", text: oftenPart(rule) },
      ...(pace ? [{ label: "Pace", text: pacePart(pace) }] : []),
    ],
    sentence: `${buys} ${entryWords(entry, market)}${comma}${more}.${market === "ladder" ? LADDER : ""}${waitsForMinute(entry) ? ` Decides ${MINUTE}.` : ""}${orderWords(order)} ${exitWords(exit)}.${pace ? paceWords(pace) : ""}${stakeModelWords(rule)}`,
  }
}

/** The sentence alone. */
export const describeRule = (rule: Rule): string => ruleInWords(rule).sentence

const MARKETS: Record<RuleMarket, string> = {
  updown: "15-minute up or down",
  above: "Hourly levels",
  range: "Hourly ranges",
  ladder: "Hourly levels, all of one hour together",
}

/** Which contract a ladder rule buys: `nearestStrikes` in `rules/ladder.ts` and `bestStrike` in `sim/ladder-step.ts`. */
const LADDER =
  " Looks at four levels of the hour: the two below and the two above the price at which its last 15-minute window began. Buys the one with the most left after the fee."

/** What a rule that waits for the minute does at each turn (`waitForMinute` in `live/minute-wait.ts`). */
const MINUTE =
  "up to a second late, so that the odds have the minute that just ended"
const waitsForMinute = (entry: Entry): boolean =>
  entry.kind === "edge" && entry.waitsForMinute === true

/* Filters */

interface FilterWords {
  /** For the list of parts. */
  part: string
  /** How the sentence goes on. */
  words: string
}

/**
 * Every filter, in the order in which it is said. A new filter does not compile
 * until it has words here, so none can be left out. Null when it is off.
 */
const FILTERS: {
  [Name in keyof Filters]: (value: Filters[Name]) => FilterWords | null
} = {
  price: ({ min, max }) => ({
    part: `price ${min}¢ to ${max}¢`,
    words: ` when it costs ${min} to ${max} cents`,
  }),
  secondsLeft: (left) => ({
    part: `${span(left.min)} to ${span(left.max)} left`,
    words: ` with ${timeRange(left)} left`,
  }),
  // A spread is never wider than a dollar, so 100 cents is no limit at all.
  maxSpread: (most) =>
    most >= 100
      ? null
      : {
          part: `spread at most ${most}¢`,
          words: ` and a spread of at most ${cents(most)}`,
        },
  hours: (hours) =>
    hours && {
      part: `${hour(hours.from)} to ${hour(hours.to)} New York time`,
      words: `, from ${hour(hours.from)} to ${hour(hours.to)} New York time`,
    },
  skipNews: (skips) =>
    skips
      ? {
          part: "no scheduled news close by",
          words: ", but not around scheduled news",
        }
      : null,
}

function filterWords(filters: Filters): FilterWords[] {
  const say = <Name extends keyof Filters>(name: Name): FilterWords | null =>
    FILTERS[name](filters[name])
  return (Object.keys(FILTERS) as (keyof Filters)[])
    .map((name) => say(name))
    .filter((words) => words !== null)
}

/** What a rule says about odds that are not worked out with the fixed numbers. Nothing for those that are. */
function sourceWords({
  numbers,
  modelVersion = "",
}: Extract<Entry, { kind: "edge" }>): string {
  switch (numbers) {
    case undefined:
      return ""
    case "nightly":
      return ", worked out with the numbers that are learned again each night"
    case "package":
      return `, worked out by the model ${modelVersion} of a package`
    case "variables":
      return `, worked out from what the market does right now by ${modelName(modelVersion)}`
  }
}

/* The parts */

function entryPart(entry: Entry): string {
  switch (entry.kind) {
    case "edge":
      return `${entry.odds === "blended" ? "The combined odds beat" : "ktrader's own odds beat"} the price by ${entry.maxEdge === undefined ? `${entry.minEdge}¢ or more` : `at least ${entry.minEdge}¢ and less than ${entry.maxEdge}¢`} after the fee${sourceWords(entry)}`
    case "price_move":
      return `The contract moved ${entry.move}¢ within ${span(entry.seconds)}: ${entry.stance === "follow" ? "go with it" : "bet that it snaps back"}`
    case "bitcoin_move":
      return `Bitcoin moved ${percent(entry.bps)} within ${span(entry.seconds)}: ${entry.stance === "follow" ? "go with it" : "bet that it snaps back"}`
    case "leader":
      return `Buy the side that is ${entry.pick === "leader" ? "ahead" : "behind"}`
    case "last_window":
      return `The last window moved ${entry.sd} standard deviations or more: bet that it ${entry.stance === "follow" ? "goes on" : "turns around"}`
    case "big_orders":
      return `Big orders bought ${dollars(entry.dollars)} more of one side within ${span(entry.seconds)}: ${entry.stance === "follow" ? "join them" : "bet against them"}`
    case "always":
      return entry.side === "both"
        ? "No signal: offer to buy both sides"
        : `No signal: always buy ${entry.side === "yes" ? "YES" : "NO"}`
  }
}

/** Where the bid that goes first stands. The Backtest page says it in the same words. */
export const bidPlace = (
  bidAt: Extract<OrderStyle, { kind: "take" }>["bidAt"]
): string =>
  bidAt === "below_offer" ? "one price step below the offer" : "at the best bid"

function orderPart(order: OrderStyle): string {
  if (order.kind === "take") {
    const { bidAt, bidFirst, maxSlippage, upTo } = order
    if (bidFirst === undefined)
      return upTo === "edge"
        ? "At once, up to the highest price that still leaves the edge it needs after the fee"
        : `At once, up to ${maxSlippage}¢ above the price it saw`
    // What follows the bid is the order that was decided before it.
    const limit =
      upTo === "edge"
        ? "up to the highest price that left the edge it needs at the start"
        : `up to ${maxSlippage}¢ above the price it saw at the start`
    return `Waits ${bidPlace(bidAt)} for ${span(bidFirst)} first, then buys what is left at once, ${limit}`
  }
  const pulled =
    order.cancelOnMove === null
      ? ""
      : `, or once Bitcoin moves ${percent(order.cancelOnMove)} against it`
  return `Waits ${order.offset}¢ better than the best bid, gone after ${span(order.cancelAfter)}${pulled}`
}

function exitPart(exit: ExitPlan): string {
  const ways = [
    exit.target !== null && `up ${exit.target}¢`,
    exit.stop !== null && `down ${exit.stop}¢`,
    exit.stopLine !== undefined && `at ${exit.stopLine}¢ or less`,
    exit.after !== null && `after ${span(exit.after)}`,
    exit.beforeClose !== null && `${span(exit.beforeClose)} before the close`,
    exit.onReversal && "when the signal turns",
  ].filter((way) => way !== false)
  return ways.length === 0
    ? "Never early: hold to the result"
    : `Whatever comes first: ${ways.join(", ")}`
}

function sizePart(size: Rule["size"]): string {
  switch (size.kind) {
    case "contracts":
      return counted(size.contracts, "contract")
    case "dollars":
      return dollars(size.dollars)
    case "kelly": {
      const { bankroll, cap } = kellyMoney(size)
      const most = cap === null ? "" : `, at most ${dollars(cap)} an order`
      const { fraction } = size
      const share = `${fraction} ${fraction > 1 ? "times" : "of"} the Kelly stake`
      return `${share} for a bankroll of ${dollars(bankroll)}${most}`
    }
  }
}

/** The first digits of a model's hash tell two of them apart. Nobody reads 64. */
const modelName = (hash: string): string => `model ${hash.slice(0, 8)}`

function stakeModelPart({ size, stakeModelVersion }: Rule): string {
  if (stakeModelVersion === undefined) return ""
  const model = modelName(stakeModelVersion)
  return size.kind === "kelly"
    ? `, by the odds of ${model} alone. Buys nothing while it has no odds or no edge`
    : `. A Kelly stake of the bot goes by the odds of ${model}`
}

function stakeModelWords({ stakeModelVersion }: Rule): string {
  return stakeModelVersion === undefined
    ? ""
    : ` A Kelly stake goes by the odds of ${modelName(stakeModelVersion)} alone, and buys nothing without an edge by them.`
}

function oftenPart(rule: Rule): string {
  const { market, entry, order, every, maxEntries, cooldown } = rule
  if (every !== undefined) {
    const pause = turnPause(every, cooldown)
    const apart =
      maxEntries > 1 && pause > every ? `, ${span(pause)} apart at least` : ""
    // A turn that bids first sends up to two orders and counts once, when it bought something.
    const isBidFirst = order.kind === "take" && order.bidFirst !== undefined
    const thing = isBidFirst ? "purchase" : "order"
    const per = market === "ladder" ? "an hour" : "per contract"
    return `Every ${span(every)} while it holds, up to ${counted(maxEntries, thing)} ${per}${apart}${waitsForMinute(entry) ? `, decided ${MINUTE}` : ""}`
  }
  return maxEntries === 1
    ? "Once per contract"
    : `Up to ${grouped(maxEntries)} times per contract, ${span(cooldown)} apart`
}

/** How often it decides, for a rule that says so itself. */
function pacePart({ entries, exits, perMinute, moveBy }: Pace): string {
  return [
    `buys ${entries === "change" ? "at the first change of the market that is good enough" : "in its turns"}`,
    `looks whether to get out ${exits === "change" ? "at every change" : "in its turns"}`,
    moveBy !== undefined &&
      `moves its order up once others bid ${moveBy}¢ more`,
    `up to ${grouped(perMinute)} orders and cancels a minute`,
  ]
    .filter((part) => part !== false)
    .join(", ")
}

/** The same as one or two sentences. */
function paceWords({ entries, exits, moveBy }: Pace): string {
  const buys =
    entries === "change" ? "at every change of the market" : "in its turns"
  const leaves =
    exits === entries
      ? ""
      : exits === "change"
        ? "at every change"
        : "in its turns"
  const how = leaves === "" ? "to buy or to get out" : "to buy"
  const more = leaves === "" ? "" : `, and whether to get out ${leaves}`
  const moves =
    moveBy === undefined
      ? ""
      : ` Moves its order up once others bid ${cents(moveBy)} more.`
  return ` Looks whether ${how} ${buys}${more}.${moves}`
}

/* The sentences */

function entryWords(entry: Entry, market: RuleMarket): string {
  const [yes, no] = market === "updown" ? ["UP", "DOWN"] : ["YES", "NO"]
  switch (entry.kind) {
    case "edge": {
      const odds = entry.odds === "blended" ? "the blended" : "ktrader's own"
      const below =
        entry.maxEdge === undefined
          ? ""
          : ` and less than ${cents(entry.maxEdge)}`
      return `the side that ${odds} odds put at least ${cents(entry.minEdge)}${below} above its price after the fee${sourceWords(entry)}`
    }
    case "price_move": {
      const went = entry.stance === "follow" ? "rose" : "fell"
      return `the side that ${went} by at least ${cents(entry.move)} within ${time(entry.seconds)}`
    }
    case "bitcoin_move": {
      const gains = entry.stance === "follow" ? "gains" : "loses"
      return `the side that ${gains} when Bitcoin moves at least ${percent(entry.bps)} within ${time(entry.seconds)}`
    }
    case "leader":
      return `the side that is ${entry.pick === "leader" ? "ahead" : "behind"}`
    case "last_window": {
      const same = entry.stance === "follow" ? "won" : "lost"
      return `the side that ${same} the last window if Bitcoin moved at least ${entry.sd} standard deviations in it`
    }
    case "big_orders": {
      const more = entry.stance === "follow" ? "more" : "less"
      return `the side on which big orders spent at least ${dollars(entry.dollars)} ${more} within ${time(entry.seconds)}`
    }
    case "always":
      return { yes, no, both: `both ${yes} and ${no}` }[entry.side]
  }
}

/**
 * What sets an order apart from one that buys at once at the price it saw, as
 * sentences of their own: whether a bid goes first, and how far the order goes
 * when the price has moved on the way. Nothing for the plain order.
 */
function orderWords(order: OrderStyle): string {
  if (order.kind !== "take") return ""
  const { bidAt, bidFirst, maxSlippage, upTo } = order
  if (bidFirst === undefined) {
    if (upTo === "edge")
      return " Pays more when the price has moved, as long as that edge is left."
    return maxSlippage > 0
      ? ` Pays up to ${cents(maxSlippage)} more than the price it saw when the price has moved.`
      : ""
  }
  // What follows the bid is the order that was decided before it.
  const limit =
    upTo === "edge"
      ? "up to the highest price that had that edge at the start"
      : maxSlippage > 0
        ? `for up to ${cents(maxSlippage)} more than the price it saw at the start`
        : "for no more than the price it saw at the start"
  return ` Waits ${bidPlace(bidAt)} for ${time(bidFirst)} first, then buys what is left at once, ${limit}.`
}

function exitWords(exit: ExitPlan): string {
  const { target, stop, stopLine, after, beforeClose, onReversal } = exit
  const reached: string[] = []
  if (target !== null) reached.push(`${article(target)} ${target} cent gain`)
  if (stop !== null) reached.push(`${article(stop)} ${stop} cent loss`)
  if (after !== null) reached.push(time(after))

  const ways: string[] = []
  if (reached.length > 0) ways.push(`after ${list(reached)}`)
  if (onReversal) ways.push("when the signal turns around")
  if (beforeClose !== null) ways.push(`${time(beforeClose)} before the close`)
  if (stopLine !== undefined)
    ways.push(
      `once the best bid for what it holds is at ${cents(stopLine)} or less`
    )
  if (ways.length === 0) return "Holds to the result"
  const always = after !== null || beforeClose !== null
  return `Sells ${list(ways)}${always ? "" : ", otherwise holds to the result"}`
}

/** "a, b or c". Parts with an "or" of their own are kept apart by one more comma. */
function list(parts: string[]): string {
  const last = parts.at(-1) ?? ""
  if (parts.length < 2) return last
  const comma = parts.some((part) => part.includes(" or ")) ? "," : ""
  return `${parts.slice(0, -1).join(", ")}${comma} or ${last}`
}

/** An 8 cent gain, an 11, an 18 and an 80, but a 4. */
function article(amount: number): string {
  const spoken = String(amount)
  const vowel = spoken.startsWith("8") || [11, 18].includes(Math.floor(amount))
  return vowel ? "an" : "a"
}

const cents = (amount: number): string => counted(amount, "cent")

const grouped = (count: number): string =>
  count.toLocaleString("en-US", { maximumFractionDigits: 20 })

/** "1 contract", but "2,000 contracts" and "0.5 contracts". */
const counted = (count: number, thing: string): string =>
  `${grouped(count)} ${thing}${count === 1 ? "" : "s"}`

/** "$1,000", and with its cents when it is no whole sum: "$1,234.50". */
const dollars = (amount: number): string =>
  "$" +
  amount.toLocaleString("en-US", {
    minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
  })

/** From hundredths of a percent, without the noise of binary fractions: 0.07%, not 0.07000000000000001%. */
const percent = (bps: number): string => `${Number((bps / 100).toFixed(4))}%`

function time(seconds: number): string {
  if (seconds >= 120 && seconds % 60 === 0) return `${seconds / 60} minutes`
  return seconds === 1 ? "1 second" : `${seconds} seconds`
}

/** Shorter, for the parts: "45 s", "10 min", "1 h". */
function span(seconds: number): string {
  if (seconds < 60 || seconds % 60 !== 0) return `${seconds} s`
  return seconds < 3_600 ? `${seconds / 60} min` : `${seconds / 3_600} h`
}

function timeRange({ min, max }: { min: number; max: number }): string {
  if (min === 0) return `up to ${time(max)}`
  if (max < 120 || max % 60 !== 0) return `${min} to ${max} seconds`
  return min % 60 === 0
    ? `${min / 60} to ${max / 60} minutes`
    : `${time(min)} to ${time(max)}`
}

const hour = (value: number): string =>
  `${((value + 11) % 12) + 1} ${value < 12 ? "AM" : "PM"}`
