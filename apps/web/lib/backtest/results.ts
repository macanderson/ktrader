/**
 * What the Backtest page says about a result: the strategy it belongs to, what it
 * means for money, and how sure that is. Pure, so that every sentence is tested.
 * The numbers are the engine's.
 */
import type {
  AccountRange,
  AccountResult,
  AccountSettings,
  BacktestResult,
  BacktestVerdict,
  Rule,
} from "@ktrader/core"
import { sharePercent } from "@ktrader/core/edge-track"
import { contractsText } from "@ktrader/core/orders"
import { bidPlace } from "@ktrader/core/rules/describe"
import { ruleHash } from "@ktrader/core/rules/schema"
import { tradeHash } from "@ktrader/core/rules/trade-hash"
import type { CatalogVersion } from "@ktrader/core/strategy/catalog"
import { findStrategy, versionOf } from "@ktrader/core/strategy/catalog"
import type { TriesBar } from "@ktrader/core/tries"
import { qtyFromContracts } from "@ktrader/core/units"
import type { Micros } from "@ktrader/core/units"
import {
  betweenDollars,
  eachDollars,
  perContract,
  percent,
  plainDollars,
} from "@ktrader/ui/lib/format"

import type { SavedRuleView } from "./api"

const counted = (count: number, one: string, many: string): string =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`

/** "1 contract", "2,000 contracts", "0.50 contracts". */
const contracts = (count: number): string =>
  `${contractsText(qtyFromContracts(count))} ${count === 1 ? "contract" : "contracts"}`

export interface StrategyName {
  /** "Learned odds, version 2", or the name of the owner's own rule. */
  title: string
  /** What sets it apart, in a few words. */
  note: string
  /** The version of the catalog that the rule is, whatever its size. Null for a rule of the owner's own. */
  version: CatalogVersion | null
}

/** Which strategy a result belongs to. `saved` are the owner's rules. */
export function strategyOf(
  rule: Rule,
  saved: readonly Pick<SavedRuleView, "name" | "rule">[] = []
): StrategyName {
  const version = versionOf(rule)
  if (version) {
    const { strategyId, n, name } = version
    return {
      title: `${findStrategy(strategyId)?.name ?? strategyId}, version ${n}`,
      note: name,
      version,
    }
  }
  // Two saved rules can trade alike. Then the one that was written down like this comes first.
  const own =
    saved.find((one) => ruleHash(one.rule) === ruleHash(rule)) ??
    saved.find((one) => tradeHash(one.rule) === tradeHash(rule))
  return own
    ? { title: own.name, note: "Your own rule", version: null }
    : {
        title: "A rule of your own",
        note: "Not saved, and not one of the strategies",
        version: null,
      }
}

export const profitOf = ({ end, settings }: AccountResult): Micros =>
  end - settings.start

const MONTH = 30

/** The profit in an average month of 30 days. Null when the run is too short to have one. */
export const monthlyProfit = (account: AccountResult): Micros | null =>
  account.monthlyGrowth === null || account.days <= 0
    ? null
    : Math.round((profitOf(account) * MONTH) / account.days)

/** "14 a day", or "0.4 a day" for a rule that skips days. */
export function tradesADay(trades: number, days: number): string | null {
  if (days <= 0) return null
  const rate = trades / days
  return `${rate.toLocaleString("en-US", { maximumFractionDigits: rate < 10 ? 1 : 0 })} a day`
}

/** How many of a hundred. All and none are said only when it was all or none. */
const inHundred = (share: number): string => {
  const of = Math.round(share * 100)
  if (share < 1 && of === 100) return "more than 99"
  if (share > 0 && of === 0) return "fewer than 1"
  return String(of)
}

/** A part of all in percent. All and none are said only when it was all or none. */
const partOf = (count: number, all: number): string => {
  const share = count / all
  const text = percent(share)
  if (share < 1 && text === "100%") return "more than 99%"
  if (share > 0 && text === "0%") return "less than 1%"
  return text
}

/** How sure the end of the account is, going by the same days drawn again. */
export function rangeWords(
  range: AccountRange | null,
  tradingDays: number
): string {
  if (!range)
    return `It traded on ${counted(tradingDays, "day", "days")}, too few to say how far another stretch of days could end from this.`
  const { paths, low, middle, high, profitable } = range
  return `We drew the days of this test again ${paths.toLocaleString("en-US")} times. In 9 of 10 reshuffled histories it ended ${betweenDollars(low, high)}, and in the middle one at ${plainDollars(middle)}. It made money in ${inHundred(profitable)} of 100.`
}

/**
 * How the orders of the account differ from what the rule asked for or from what
 * the exchange would have filled, a sentence for each kind: cut, made smaller,
 * larger than the best price usually offers, left out, and too late. All of them
 * count orders. A rule that buys in turns has several to a trade, so none of them is
 * a part of `trades`. A count that a result from before does not have is not mentioned.
 */
export function limitsWords({
  trades,
  orders,
  capped,
  trimmed = 0,
  skipped,
  unstaked = 0,
  cutToBook = 0,
  beyondOffer = 0,
  missed = 0,
  settings: { mostContracts, usualOffer, money },
}: AccountResult): string[] {
  const were = (count: number): string => (count === 1 ? "was" : "were")
  /** "312 of 900 orders". Without the whole for a result from before it was counted. */
  const some = (count: number): string => {
    if (orders === undefined) return counted(count, "order", "orders")
    // Beside this the page says how many trades there were, and nowhere how many orders.
    const within =
      orders > trades ? ` in ${counted(trades, "trade", "trades")}` : ""
    return `${count.toLocaleString("en-US")} of ${counted(orders, "order", "orders")}${within}`
  }
  const leftOut = (count: number, why: string): string =>
    `${counted(count, "order", "orders")} ${were(count)} left out, because ${why}.`
  const words: string[] = []
  if (capped > 0 && mostContracts !== null)
    words.push(
      `${some(capped)} ${were(capped)} cut to ${contracts(mostContracts)}, the largest order in the settings.`
    )
  if (trimmed > 0)
    words.push(
      `${some(trimmed)} ${were(trimmed)} made smaller, because the account did not have the money for all of the stake.`
    )
  if (cutToBook > 0)
    words.push(
      `${some(cutToBook)} ${were(cutToBook)} made smaller, because the order books offered no more at the price of the signal when the bot looked at them.`
    )
  // These were held to no look at an order book, so the engine cut nothing (`AccountResult.beyondOffer`).
  if (beyondOffer > 0 && typeof usualOffer === "number") {
    const share =
      orders === undefined ? "" : ` (${partOf(beyondOffer, orders)})`
    words.push(
      `${some(beyondOffer)}${share} ${were(beyondOffer)} larger than the ${contracts(usualOffer)} that the best price usually offers. This result fills ${beyondOffer === 1 ? "it" : "them"} whole at one price. At the exchange the part above that costs more or does not fill.`
    )
  }
  if (skipped > 0)
    words.push(
      leftOut(
        skipped,
        money.minTrade > 0
          ? `what was left of ${skipped === 1 ? "it" : "them"} was less than the smallest trade in the settings`
          : "the account did not have the money for a hundredth of a contract"
      )
    )
  if (unstaked > 0)
    words.push(
      leftOut(
        unstaked,
        money.sizing.kind === "kelly"
          ? "the odds did not beat the price with its fee, and then a size by the edge is nothing"
          : "the money in each trade does not pay for a hundredth of a contract"
      )
    )
  if (missed > 0)
    words.push(
      `${counted(missed, "order", "orders")} bought nothing, because the price had gone past ${missed === 1 ? "its" : "their"} limit by the time ${missed === 1 ? "it" : "they"} arrived.`
    )
  return words
}

/** How the stakes followed the measured edge. Null where they did not, and in a result from before they could. */
export function edgeWords({
  edge,
  trades,
}: Pick<AccountResult, "edge" | "trades">): string | null {
  if (!edge || trades === 0) return null
  const { lowest, reading } = edge
  const followed = "Stakes followed the measured edge, as the bot's do"
  if (lowest >= 1)
    return `${followed}. The trades brought in enough of it for the full stake each time.`
  const least =
    lowest > 0
      ? `The smallest was ${sharePercent(lowest)} of the full stake`
      : "At the lowest point a signal bought only a hundredth of a contract"
  const last =
    reading.share >= 1
      ? "stakes were full again"
      : reading.share > 0
        ? `they were at ${sharePercent(reading.share)} of the full stake`
        : "that was still so"
  return `${followed}. ${least}, and at the end of the test ${last}.`
}

/** What became of the bids of a rule that bids before it buys. Null for a rule that sent none. */
export function bidsWords({
  rule: { order },
  bids,
}: Pick<BacktestResult, "rule" | "bids">): string | null {
  if (!bids || bids.sent === 0) return null
  const { sent, filled, unseen } = bids
  const { bidFirst: seconds = 0, bidAt } = order.kind === "take" ? order : {}
  const waits = `Each turn first waits ${bidPlace(bidAt)} for ${counted(seconds, "second", "seconds")}, and then buys the rest at once.`
  if (unseen === sent)
    return `${waits} The prices in this data are too far apart to show whether such a bid filled, so the test counts every one as not filled. What a filled bid saves is not in this result.`
  const some =
    unseen > 0
      ? ` For ${unseen.toLocaleString("en-US")} more this data cannot say, and they count as not filled.`
      : ""
  return `${waits} ${filled.toLocaleString("en-US")} of ${counted(sent, "bid", "bids")} filled.${some}`
}

/** The size of a trade within a sentence: "half of the Kelly stake". */
export function sizingWords({ money: { sizing } }: AccountSettings): string {
  switch (sizing.kind) {
    case "kelly":
      return sizing.fraction === 0.5
        ? "half of the Kelly stake"
        : `${percent(sizing.fraction, sizing.fraction * 100 === Math.round(sizing.fraction * 100) ? 0 : 1)} of the Kelly stake`
    case "percent":
      return `${sizing.percent}% of the account`
    case "dollars":
      return plainDollars(sizing.dollars)
    case "contracts":
      return contracts(sizing.contracts)
  }
}

/**
 * What the verdict means for money, and how sure that is. `bar` is what the tries
 * on this data ask of the result: with it this says the same as `triesWords`.
 */
export function moneyMeaning(
  {
    verdict,
    account,
    all,
    tried,
  }: Pick<BacktestResult, "verdict" | "account" | "all" | "tried">,
  bar?: Pick<TriesBar, "clears" | "margin">
): string {
  const tries = counted(tried, "try", "tries")
  const moreThanLuck = `more than luck explains after ${tries}`
  // The verdict asks for more than the whole time: each half has to hold too. So a
  // result that clears the bar over the whole time could be luck for that reason alone.
  // Under the bar the reader sees how much is missing.
  const couldBeLuck = (came: string, made: string): string => {
    if (bar?.clears)
      return `${came}, ${moreThanLuck} over the whole time, but not in both halves of it, so it can still be luck.`
    if (!bar || bar.margin === null)
      return `${came}, too little to rule luck out after ${tries}.`
    return `${came}. After ${tries} a contract has to make ${eachDollars(bar.margin)} to be more than luck${made}.`
  }
  // Without an account, one contract at a time is all that is known.
  if (!account || account.trades === 0) {
    const each =
      all.net < 0
        ? `On average it lost ${perContract(-all.net)}`
        : `On average it made ${perContract(all.net)}`
    switch (verdict) {
      case "loses":
        return `On average it lost ${perContract(-all.net)} after fees.`
      case "too_few":
        return `${each} on ${counted(all.days, "day", "days")}, too few to expect the same again.`
      case "could_be_luck":
        return couldBeLuck(each, "")
      case "promising":
        return `${each}, ${moreThanLuck}.`
    }
  }
  const profit = profitOf(account)
  const start = plainDollars(account.settings.start)
  const sum = plainDollars(Math.abs(profit))
  const isUp = profit > 0
  const came = isUp
    ? `It made ${sum} on ${start}`
    : profit < 0
      ? `It lost ${sum} of ${start}`
      : `It ended with the ${start} it started with`
  switch (verdict) {
    case "loses":
      return isUp
        ? `The average contract lost money, and the account still ended ${sum} up, so the profit comes from how the trades were sized.`
        : `${came}. On average each contract lost ${eachDollars(-all.net)} after fees.`
    case "too_few":
      return `${came} on ${counted(account.tradingDays, "day", "days")} with a trade, too few to expect the same again.`
    case "could_be_luck":
      return isUp
        ? couldBeLuck(came, `, and this rule made ${eachDollars(all.net)}`)
        : `${came}, although the average contract made money, so the loss comes from how the trades were sized.`
    case "promising":
      return isUp
        ? `${came}, ${moreThanLuck}.`
        : `${came}, although the average contract made money, so the loss comes from how the trades were sized.`
  }
}

/** How many runs came before this one, and what that many ask of a result. */
export function triesWords(
  { net }: Pick<BacktestResult["all"], "net">,
  { tries, margin, clears }: TriesBar,
  verdict: BacktestVerdict
): string {
  const before =
    tries === 1
      ? "No run came before this one."
      : `${counted(tries - 1, "run", "runs")} came before this one.`
  if (margin === null)
    return `${before} A single day cannot say how much could be luck.`
  const asked = `After ${counted(tries, "try", "tries")}, a result has to make ${perContract(margin)} to be more than luck.`
  // The verdict asks for more than the average: the first and the second half each have to hold.
  if (clears && verdict === "could_be_luck")
    return `${before} ${asked} This one does over the whole time, but not in both halves of it, so it can still be luck.`
  return `${before} ${asked} This one ${clears ? "does" : net > 0 ? "does not" : "lost money"}.`
}
