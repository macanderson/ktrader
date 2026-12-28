/** Any rule in one or two plain sentences, so its owner can see at a glance what it does. */
import type { Entry, ExitPlan, Filters, Rule, RuleMarket } from "../rule"

export function describeRule(rule: Rule): string {
  const { market, entry, filters, order, exit, every, maxEntries } = rule
  const buys =
    every !== undefined
      ? `Every ${time(every)}, up to ${maxEntries} times, buys`
      : order.kind === "take"
        ? "Buys"
        : "Waits to buy"
  return `${buys} ${entryWords(entry, market)} ${filterWords(filters)}. ${exitWords(exit)}.`
}

function entryWords(entry: Entry, market: RuleMarket): string {
  const [yes, no] = market === "updown" ? ["UP", "DOWN"] : ["YES", "NO"]
  switch (entry.kind) {
    case "edge": {
      const odds = entry.odds === "blended" ? "the blended" : "ktrader's own"
      return `the side that ${odds} odds put at least ${cents(entry.minEdge)} above its price after the fee`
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

function filterWords({ price, secondsLeft, hours }: Filters): string {
  const clock = hours
    ? `, from ${hour(hours.from)} to ${hour(hours.to)} New York time`
    : ""
  return `when it costs ${price.min} to ${price.max} cents with ${timeRange(secondsLeft)} left${clock}`
}

function exitWords(exit: ExitPlan): string {
  const { target, stop, after, beforeClose, onReversal } = exit
  const reached: string[] = []
  if (target !== null) reached.push(`${article(target)} ${target} cent gain`)
  if (stop !== null) reached.push(`${article(stop)} ${stop} cent loss`)
  if (after !== null) reached.push(time(after))

  const ways: string[] = []
  if (reached.length > 0) ways.push(`after ${list(reached)}`)
  if (onReversal) ways.push("when the signal turns around")
  if (beforeClose !== null) ways.push(`${time(beforeClose)} before the close`)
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

const cents = (amount: number): string =>
  amount === 1 ? "1 cent" : `${amount} cents`

const dollars = (amount: number): string => "$" + amount.toLocaleString("en-US")

/** From hundredths of a percent, without the noise of binary fractions: 0.07%, not 0.07000000000000001%. */
const percent = (bps: number): string => `${Number((bps / 100).toFixed(4))}%`

function time(seconds: number): string {
  if (seconds >= 120 && seconds % 60 === 0) return `${seconds / 60} minutes`
  return seconds === 1 ? "1 second" : `${seconds} seconds`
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
