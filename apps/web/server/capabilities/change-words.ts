/** The words that every request to the owner is made of. */
import type { BotPlan, Rule } from "@ktrader/core"
import { ruleChecksum } from "@ktrader/core"
import { versionName, versionOf } from "@ktrader/core/strategy/catalog"
import type { BotReading } from "../../app/bot/api"
import type { BotSide } from "../../app/bot/side"
import type { Answer } from "../http"
import { type Plan, yes } from "./handler"
import { legMarkets, plainRule } from "./plain"

export type Detail = Plan["details"][number]
export const detail = (label: string, value: string): Detail => ({
  label,
  value,
})
export const plan = (summary: string, ...details: Detail[]): Answer<Plan> =>
  yes({ summary, details })

/** A bot in a sentence. */
export const botWords = ({
  name,
  side,
}: Pick<BotReading, "name" | "side">): string =>
  name !== null
    ? `the bot "${name}"`
    : side === "real"
      ? "the bot with real money"
      : "the bot on paper"
export const money = (side: BotSide): Detail =>
  detail(
    "Money",
    side === "real" ? "Real money, on your Kalshi account" : "Paper money"
  )

/** A rule for a person, and a mark that changes with the smallest part of it. */
export const ruleDetails = (rule: Rule, name = nameOf(rule)): Detail[] => [
  detail("Strategy", name),
  detail("Rule", plainRule(rule)),
  detail("Fingerprint", ruleChecksum(rule)),
]
export function nameOf(rule: Rule): string {
  const version = versionOf(rule)
  return version ? versionName(version) : "A rule of your own"
}

/** What a plan trades, with a mark for each rule that changes with the smallest part of it. */
export const planDetails = (of: BotPlan): Detail[] =>
  of.kind === "rule"
    ? ruleDetails(of.rule)
    : of.legs.flatMap((leg, index) => [
        detail(
          `Strategy ${index + 1}`,
          `${nameOf(leg.rule)}, named "${leg.id}" in its orders`
        ),
        detail(`Trades ${index + 1}`, legMarkets(leg)),
        detail(`Rule ${index + 1}`, plainRule(leg.rule)),
        detail(`Fingerprint ${index + 1}`, ruleChecksum(leg.rule)),
      ])
