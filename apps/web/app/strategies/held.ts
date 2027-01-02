/**
 * What a bot trades, or will from its next start on, as far as a button that gives it one
 * strategy needs to know it. No markup, and at home on both sides: the page reads it with
 * the rest, and works it out again from the bot that comes with a refusal (`Sent.botNow`).
 */
import { type BotPlan, defaultPlan, knowsSets } from "@ktrader/core"
import { planKey } from "@ktrader/core/plan-key"
import { rulesOf } from "@ktrader/core/plan-legs"

import type { BotReading } from "../bot/api"
import { endsPaperRunWords } from "../bot/plan-words"
import { isPlanUnknown } from "../bot/reading"
import type { BotSide } from "../bot/side"
import type { StrategiesRead } from "./load"

export interface Held {
  /** What any other strategy does to the paper run that the bot is on (`endsPaperRunWords`). Null while it is on none. */
  paperRunEnds: string | null
  /** How many strategies it trades. 1 for a bot that nobody can read. */
  strategiesOn: number
  /** True for a bot that was given a strategy and can trade another one beside it. */
  canAdd: boolean
  /**
   * Names the plan that all of this is about (`planKey`), and the one that "Assign" replaces.
   * A bot that nobody can read has the name of none, so the server refuses the press if it has one.
   */
  onPlan: string
}

/**
 * What the page that was read says of one bot. A backend that is some minutes older than the
 * page leaves `onPlan` out (`docs/web-on-aws.md`, "New versions"). The name then is one that no
 * plan has: the server refuses the press, and a newer one says with it what the bot trades now.
 */
export const heldOnPage = (
  side: BotSide,
  {
    paperRunEnds,
    strategiesOn,
    canAdd,
    onPlan,
  }: Pick<StrategiesRead, "paperRunEnds" | "strategiesOn" | "canAdd"> &
    Partial<Pick<StrategiesRead, "onPlan">>
): Held => ({
  paperRunEnds: side === "paper" ? paperRunEnds : null,
  strategiesOn: strategiesOn[side],
  canAdd: canAdd[side],
  onPlan: onPlan?.[side] ?? "not-told",
})

/** The plan of the next start of a bot, or of the run it is on. Null while nobody can tell. */
export const assignedPlan = (reading: BotReading | null): BotPlan | null =>
  reading === null || isPlanUnknown(reading)
    ? null
    : (reading.control.plan ?? defaultPlan())

export function heldBy(reading: BotReading | null): Held {
  const plan = assignedPlan(reading)
  return {
    paperRunEnds: reading && endsPaperRunWords(reading),
    strategiesOn: plan === null ? 1 : rulesOf(plan).length,
    // A bot that nobody chose a strategy for has none to keep: its first start would take the default one.
    canAdd:
      plan !== null &&
      reading !== null &&
      reading.control.plan !== null &&
      knowsSets(reading.status),
    onPlan: planKey(reading?.control.plan ?? null),
  }
}
