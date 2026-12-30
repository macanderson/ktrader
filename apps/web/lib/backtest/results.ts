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
import { ruleHash } from "@ktrader/core/rules/schema"
import { tradeHash } from "@ktrader/core/rules/trade-hash"
import type { CatalogVersion } from "@ktrader/core/strategy/catalog"
import { findStrategy, versionOf } from "@ktrader/core/strategy/catalog"
import type { TriesBar } from "@ktrader/core/tries"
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
 * How the trades of the account differ from what the rule asked for or from what
 * the exchange would have filled: trades that were cut, trades larger than the
 * best price usually offers, and trades that were left out.
 */
export function limitsWords({
  capped,
  beyondOffer = 0,
  skipped,
  trades,
  settings,
}: AccountResult): string[] {
  const { mostContracts, usualOffer } = settings
  return [
    ...(capped > 0 && mostContracts !== null
      ? [
          `${capped.toLocaleString("en-US")} of ${counted(trades, "trade", "trades")} ${capped === 1 ? "was" : "were"} cut to ${counted(mostContracts, "contract", "contracts")}, the largest order in the settings.`,
        ]
      : []),
    // The engine cuts nothing here, because the data does not say how much was on offer (`AccountResult.beyondOffer`).
    ...(beyondOffer > 0 && typeof usualOffer === "number"
      ? [
          `${beyondOffer.toLocaleString("en-US")} of ${counted(trades, "trade", "trades")} (${partOf(beyondOffer, trades)}) ${beyondOffer === 1 ? "was" : "were"} larger than the ${counted(usualOffer, "contract", "contracts")} that the best price usually offers. This result fills ${beyondOffer === 1 ? "it" : "them"} whole at one price. At the exchange the part above that costs more or does not fill.`,
        ]
      : []),
    ...(skipped > 0
      ? [
          `${counted(skipped, "trade was", "trades were")} left out, because the account did not have the money for a hundredth of a contract.`,
        ]
      : []),
  ]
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
      return counted(sizing.contracts, "contract", "contracts")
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
    const each = `On average it made ${perContract(all.net)}`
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
