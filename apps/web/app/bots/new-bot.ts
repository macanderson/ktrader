/**
 * The form for a new bot: one strategy on one contract type, and with real money its
 * share of the capital. A paper bot can get more strategies later, on its settings tab.
 * Pure: `components/bots/new-bot.tsx` shows it, and the server checks it all again.
 */
import { type BotPlan, defaultPlan } from "@ktrader/core"
import {
  addBot,
  type BotList,
  type ListedBot,
  withRealMoney,
  WHOLE_SHARE,
} from "@ktrader/core/bots/list"
import { STRATEGIES, versionName } from "@ktrader/core/strategy/catalog"

import {
  coinChoices,
  parseEdit,
  type PlanChoice,
  strategyOf,
} from "../bot/plan-set"
import type { BotSide } from "../bot/side"
import type { BotListChange } from "./api"
import { shareWords } from "./words"

export interface NewBotForm {
  side: BotSide
  /** As `strategyChoices` names it. */
  strategy: string
  series: string
  /** Null until the owner types one: `nameOf` then finds one. */
  name: string | null
  /** The share of the capital in percent. Null while nothing, or no number, is typed. Not used on paper. */
  percent: number | null
  starts: boolean
}

/** What the other bots leave to a new one. Both are in `BotsView`. */
export interface Others {
  bots: BotList
  taken: readonly string[]
}

/** Every version that the owner did not delete (`gone`, by `bodyHash`), under its strategy. */
export const newStrategies = (gone: readonly string[] = []): PlanChoice[] =>
  STRATEGIES.flatMap(({ name, versions }) =>
    versions
      .filter(({ hash }) => !gone.includes(hash))
      .map((version) => ({
        value: strategyOf(version.rule),
        label: versionName(version),
        group: name,
      }))
  )

/** Why no bot can be made: every strategy is deleted. Null while one is left. */
export const noneLeft = (gone: readonly string[]): string | null =>
  newStrategies(gone).length > 0
    ? null
    : "Every strategy is deleted. Put one back at the end of the Strategies page, then make a bot."

/** What the form opens with: the strategy that a bot without a choice trades, or the first one left. */
function firstStrategy(gone: readonly string[]): string {
  const choices = newStrategies(gone)
  const standard = strategyOf(defaultPlan().rule)
  return (
    choices.find(({ value }) => value === standard)?.value ??
    choices[0]?.value ??
    ""
  )
}

/** The contracts that the strategy can trade. With real money without those that another bot trades already: Kalshi nets an account by market. */
export function newContracts(
  { side, strategy }: Pick<NewBotForm, "side" | "strategy">,
  { taken }: Pick<Others, "taken">
): PlanChoice[] {
  return coinChoices(strategy, null, "").filter(
    ({ value }) => value !== "" && (side === "paper" || !taken.includes(value))
  )
}

/** The same share for the new bot as the others have on average. */
const fairPercent = (bots: BotList): number =>
  Math.floor(100 / (withRealMoney(bots).length + 1))

/** The form with what goes with it: a contract type that the strategy cannot trade is changed for the first that it can. */
export function fitted(
  form: NewBotForm,
  others: Pick<Others, "taken">
): NewBotForm {
  const contracts = newContracts(form, others)
  return contracts.some(({ value }) => value === form.series)
    ? form
    : { ...form, series: contracts[0]?.value ?? "" }
}

export const emptyForm = (
  others: Others,
  strategy?: string,
  gone: readonly string[] = []
): NewBotForm =>
  fitted(
    {
      ...{ side: "paper", series: "", name: null, starts: true },
      strategy: strategy ?? firstStrategy(gone),
      percent: fairPercent(others.bots),
    },
    others
  )

/** The name, or the name with a number behind it when another bot has it. */
export function freeName(name: string, bots: BotList): string {
  const taken = new Set(bots.map((bot) => bot.name.toLowerCase()))
  for (let turn = 1; ; turn++) {
    const one = turn === 1 ? name : `${name}, ${turn}`
    if (!taken.has(one.toLowerCase())) return one
  }
}

/** What the bot will be called: what was typed, or "Learned odds 13 on Bitcoin" with a number behind it when that is taken. */
export function nameOf(form: NewBotForm, others: Others): string {
  if (form.name !== null) return form.name
  const labelOf = (choices: PlanChoice[], wanted: string): string =>
    choices.find(({ value }) => value === wanted)?.label ?? ""
  const [version = ""] = labelOf(newStrategies(), form.strategy).split(":")
  const [asset = ""] = labelOf(newContracts(form, others), form.series).split(
    ","
  )
  return freeName(`${version} on ${asset}`, others.bots)
}

export type ReadForm =
  | {
      ok: true
      change: Extract<BotListChange, { kind: "create" }>
      /** What the bot trades then. */
      plan: BotPlan
    }
  /** `share` is about that field alone. */
  | { ok: false; share: string | null; problem: string | null }

const BAD_SHARE = "Type a number from 0 to 100."

/** What the form asks the server for, or what is wrong with it. */
export function readForm(form: NewBotForm, others: Others): ReadForm {
  const { side, strategy, series, percent, starts } = form
  const share = percent === null ? null : Math.round(percent * 100)
  if (side === "real" && (share === null || share < 0 || share > WHOLE_SHARE))
    return { ok: false, share: BAD_SHARE, problem: null }
  if (series === "")
    return {
      ok: false,
      share: null,
      problem:
        "A bot with real money trades each contract type of this strategy already. Choose another strategy, or make a paper bot.",
    }
  const parsed = parseEdit(
    [{ id: null, strategy, markets: [{ series, percent: 100, was: null }] }],
    null
  )
  if (!parsed.ok) return { ok: false, share: null, problem: parsed.problem }
  return {
    ok: true,
    change: {
      ...{ kind: "create", name: nameOf(form, others).trim(), side, starts },
      ...(side === "real" ? { series, share } : { series: null, share: null }),
      legs: parsed.legs,
    },
    plan: parsed.plan,
  }
}

/** What the other bots with real money are left with. Null when there is no other, or no share to go by. */
export function othersWords(form: NewBotForm, others: Others): string | null {
  const read = readForm(form, others)
  const { bots } = others
  if (form.side === "paper" || !read.ok || withRealMoney(bots).length === 0)
    return null
  const added: Omit<ListedBot, "archivedTs"> = {
    ...{ id: "", name: "", side: "real", series: form.series },
    ...{ share: read.change.share, version: null, createdTs: 0 },
  }
  const after = withRealMoney(addBot(bots, added)).filter(({ id }) => id !== "")
  return `Then ${after.map(({ name, share }) => `${name} has ${shareWords(share ?? 0)}`).join(", ")}.`
}
