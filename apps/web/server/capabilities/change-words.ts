/** The words that every request to the owner is made of. */
import type { Rule } from "@ktrader/core"
import { ruleChecksum } from "@ktrader/core"
import { versionName, versionOf } from "@ktrader/core/strategy/catalog"
import type { BotSide } from "../../app/bot/side"
import type { Answer } from "../http"
import { type Plan, yes } from "./handler"
import { plainRule } from "./plain"

export type Detail = Plan["details"][number]
export const detail = (label: string, value: string): Detail => ({
  label,
  value,
})
export const plan = (summary: string, ...details: Detail[]): Answer<Plan> =>
  yes({ summary, details })

export const BOT: Record<BotSide, string> = {
  real: "the bot with real money",
  paper: "the bot on paper",
}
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
