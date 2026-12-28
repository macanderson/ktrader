import type { Entry, ExitPlan, Filters, OrderStyle, Rule } from "@ktrader/core"

const MARKETS: Record<Rule["market"], string> = {
  updown: "15-minute up or down",
  above: "Hourly levels",
  range: "Hourly ranges",
}

const span = (seconds: number): string => {
  if (seconds < 60 || seconds % 60 !== 0) return `${seconds} s`
  return seconds < 3600 ? `${seconds / 60} min` : `${seconds / 3600} h`
}
const bps = (value: number) => `${value / 100}%`
const hour = (value: number) =>
  `${((value + 11) % 12) + 1} ${value % 24 < 12 ? "AM" : "PM"}`

function entryWords(entry: Entry): string {
  switch (entry.kind) {
    case "edge":
      return `${entry.odds === "blended" ? "The combined odds beat" : "ktrader's own odds beat"} the price by ${entry.minEdge}¢ or more after the fee`
    case "price_move":
      return `The contract moved ${entry.move}¢ within ${span(entry.seconds)}: ${entry.stance === "follow" ? "go with it" : "bet that it snaps back"}`
    case "bitcoin_move":
      return `Bitcoin moved ${bps(entry.bps)} within ${span(entry.seconds)}: ${entry.stance === "follow" ? "go with it" : "bet that it snaps back"}`
    case "leader":
      return `Buy the side that is ${entry.pick === "leader" ? "ahead" : "behind"}`
    case "last_window":
      return `The last window moved ${entry.sd} standard deviations or more: bet that it ${entry.stance === "follow" ? "goes on" : "turns around"}`
    case "big_orders":
      return `Big orders bought $${entry.dollars.toLocaleString("en-US")} more of one side within ${span(entry.seconds)}: ${entry.stance === "follow" ? "join them" : "bet against them"}`
    case "always":
      return entry.side === "both"
        ? "No signal: offer to buy both sides"
        : `No signal: always buy ${entry.side === "yes" ? "YES" : "NO"}`
  }
}

function filterWords(filters: Filters): string {
  const { secondsLeft, price, maxSpread, hours, skipNews } = filters
  return [
    `${span(secondsLeft.min)} to ${span(secondsLeft.max)} left`,
    `price ${price.min}¢ to ${price.max}¢`,
    `spread at most ${maxSpread}¢`,
    hours && `${hour(hours.from)} to ${hour(hours.to)} New York time`,
    skipNews && "no scheduled news close by",
  ]
    .filter(Boolean)
    .join(", ")
}

function orderWords(order: OrderStyle): string {
  if (order.kind === "take")
    return `At once, up to ${order.maxSlippage}¢ above the best offer`
  const pulled =
    order.cancelOnMove === null
      ? ""
      : `, or once Bitcoin moves ${bps(order.cancelOnMove)} against it`
  return `Waits ${order.offset}¢ better than the best bid, gone after ${span(order.cancelAfter)}${pulled}`
}

function exitWords(exit: ExitPlan): string {
  const ways = [
    exit.target !== null && `up ${exit.target}¢`,
    exit.stop !== null && `down ${exit.stop}¢`,
    exit.after !== null && `after ${span(exit.after)}`,
    exit.beforeClose !== null && `${span(exit.beforeClose)} before the close`,
    exit.onReversal && "when the signal turns",
  ].filter(Boolean)
  return ways.length === 0
    ? "Never early: hold to the result"
    : `Whatever comes first: ${ways.join(", ")}`
}

function sizeWords(size: Rule["size"]): string {
  switch (size.kind) {
    case "contracts":
      return `${size.contracts} contracts`
    case "dollars":
      return `$${size.dollars}`
    case "kelly":
      return `${size.fraction} of the Kelly stake, at most $${size.maxDollars}`
  }
}

/** A rule in words its owner can check before trusting it. */
export function ruleWords(rule: Rule): { label: string; text: string }[] {
  const again =
    rule.every !== undefined
      ? `Every ${span(rule.every)} while it holds, up to ${rule.maxEntries} orders per contract`
      : rule.maxEntries === 1
        ? "Once per contract"
        : `Up to ${rule.maxEntries} times per contract, ${span(rule.cooldown)} apart`
  return [
    { label: "Market", text: MARKETS[rule.market] },
    { label: "Buys when", text: entryWords(rule.entry) },
    { label: "Only with", text: filterWords(rule.filters) },
    { label: "Orders", text: orderWords(rule.order) },
    { label: "Sells", text: exitWords(rule.exit) },
    { label: "Size", text: sizeWords(rule.size) },
    { label: "How often", text: again },
  ]
}
