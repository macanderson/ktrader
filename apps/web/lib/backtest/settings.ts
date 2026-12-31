/**
 * What the form on the Backtest page holds: the data, the rule, the days and
 * the reaction time. Pure, so that what the page sends to the server is tested.
 */
import type { AccountSettings, Reaction, Rule } from "@ktrader/core"
import { BOT_REACTION, HAND_REACTION } from "@ktrader/core"
import { DAYS_OF_A_BACKTEST } from "@ktrader/capabilities/backtest-days"
import { contractKind } from "@ktrader/core/rule"
import { ruleHash } from "@ktrader/core/rules/schema"
import { withBankroll } from "@ktrader/core/rules/size"
import { backtestHash, tradeHash } from "@ktrader/core/rules/trade-hash"
import { STRATEGY_VERSIONS, versionName } from "@ktrader/core/strategy/catalog"

import type { DatasetView, RunView, SavedRuleView, StartRequest } from "./api"
import { missingIn } from "./calendar"
import type { AccountDraft } from "./account"
import { checkAccount, FIRST_ACCOUNT } from "./account"
import { checkDraft, lockedDays, openDays, periodOf } from "./draft"
import type { Draft } from "./draft"

export interface Settings {
  datasetId: string
  /** Where the rule in the form came from: `version:<id>` or `saved:<id>`. */
  source: string
  draft: Draft
  /** The first and the last day of the run, as "2026-10-05". */
  firstDay: string
  lastDay: string
  reaction: Reaction["kind"]
  /** What the account starts with, and how its trades are sized. */
  account: AccountDraft
}

/** The choice that says: the rule is no longer the one that was picked. */
export const CHANGED = "changed"

export const REACTIONS: Record<Reaction["kind"], Reaction> = {
  bot: BOT_REACTION,
  hand: HAND_REACTION,
}

export interface RuleChoice {
  value: string
  label: string
  group: string
  rule: Rule
  /** What the rule bets on, or when it was committed. */
  note: string | null
}

/**
 * The rules to start from for this data: the owner's own first, then ktrader's strategies
 * but those that the owner deleted (`gone`, by `bodyHash`). With nothing left all of them
 * are there, because the form needs a rule to start from.
 */
export function ruleChoices(
  dataset: DatasetView,
  rules: readonly SavedRuleView[],
  gone: readonly string[] = []
): RuleChoice[] {
  const fits = ({ market }: Rule): boolean =>
    contractKind(market) === dataset.info.kind
  const versions = STRATEGY_VERSIONS.filter(({ rule }) => fits(rule))
  const listed = versions.filter(({ hash }) => !gone.includes(hash))
  const isEmpty = listed.length === 0 && !rules.some(({ rule }) => fits(rule))
  return [
    ...rules
      .filter(({ rule }) => fits(rule))
      .map(({ id, name, rule, committedTs }) => ({
        value: `saved:${id}`,
        label: name,
        group: "Your rules",
        // The form has a field for the bankroll and one for the cap, also for an older rule.
        rule: withBankroll(rule),
        note:
          committedTs === null
            ? null
            : "Committed. It cannot be changed: a change makes it another rule.",
      })),
    ...(isEmpty ? versions : listed).map((version) => ({
      value: `version:${version.id}`,
      label: versionName(version),
      group: "Strategies",
      rule: version.rule,
      note: version.note,
    })),
  ]
}

const days = (dataset: DatasetView): Pick<Settings, "firstDay" | "lastDay"> => {
  const open = openDays(dataset).slice(-DAYS_OF_A_BACKTEST)
  return { firstDay: open[0]?.day ?? "", lastDay: open.at(-1)?.day ?? "" }
}

/** The form as it opens: the first rule for this data, on its newest open days. */
export function settingsFor(
  dataset: DatasetView,
  rules: readonly SavedRuleView[],
  gone: readonly string[] = []
): Settings | null {
  const [first] = ruleChoices(dataset, rules, gone)
  if (!first) return null
  return {
    datasetId: dataset.info.id,
    source: first.value,
    draft: first.rule,
    ...days(dataset),
    reaction: "bot",
    account: FIRST_ACCOUNT,
  }
}

/** Another set of data to test on. What was typed about the money and the orders stays. */
export function withDataset(
  settings: Settings,
  dataset: DatasetView,
  rules: readonly SavedRuleView[],
  gone: readonly string[] = []
): Settings {
  const fresh = settingsFor(dataset, rules, gone)
  const { reaction, account } = settings
  return fresh ? { ...fresh, reaction, account } : settings
}

/**
 * The form with the rule that a link names, as in `/backtest?rule=version:learned-odds@2`,
 * on the first data that this rule is for. A deleted strategy has its name still. Null when
 * no rule has that name.
 */
export function settingsWith(
  source: string,
  datasets: readonly DatasetView[],
  rules: readonly SavedRuleView[]
): Settings | null {
  for (const dataset of datasets) {
    const choice = ruleChoices(dataset, rules).find(
      ({ value }) => value === source
    )
    const fresh = choice && settingsFor(dataset, rules)
    if (fresh) return withRule(fresh, choice)
  }
  return null
}

/** Another rule to start from. What was typed over the old one is gone. */
export function withRule(
  settings: Settings,
  choice: RuleChoice | undefined
): Settings {
  return choice
    ? { ...settings, source: choice.value, draft: choice.rule }
    : settings
}

/** What the rule picker shows: the rule that was picked, or that it has been changed since. */
export function sourceOf(
  { source, draft }: Settings,
  choices: readonly RuleChoice[]
): string {
  const picked = choices.find(({ value }) => value === source)
  const { rule } = checkDraft(draft)
  return picked && rule && ruleHash(rule) === ruleHash(picked.rule)
    ? source
    : CHANGED
}

export type RunProblem =
  | { field: "rule"; text: string }
  | { field: "firstDay" | "lastDay"; text: string }
  | { field: "account"; text: string }

/** Why the form cannot start a run yet, or the request that starts one. */
export function openRequest(
  settings: Settings,
  dataset: DatasetView
):
  | { ok: true; request: StartRequest; account: AccountSettings }
  | { ok: false; problem: RunProblem } {
  const { firstDay, lastDay, draft } = settings
  const no = (problem: RunProblem) => ({ ok: false as const, problem })
  const { rule, problems } = checkDraft(draft)
  if (!rule) {
    const [text = "It is not a valid rule."] = problems.values()
    return no({ field: "rule", text })
  }
  const money = checkAccount(settings.account)
  if (!money.ok) {
    const text = Object.values(money.problems).find((one) => one !== null)
    return no({ field: "account", text: text ?? "Check the money settings." })
  }
  if (firstDay === "") return no({ field: "firstDay", text: "Pick a day." })
  if (lastDay === "") return no({ field: "lastDay", text: "Pick a day." })
  const period = periodOf(dataset, firstDay, lastDay)
  if (!period)
    return no({ field: "lastDay", text: "The last day is before the first." })
  if (period.days.length === 0)
    return no({
      field: "lastDay",
      text:
        openDays(dataset).length === 0
          ? "This data has no open days yet."
          : "No open day lies between these two.",
    })
  return {
    ok: true,
    request: {
      datasetId: dataset.info.id,
      locked: false,
      rule,
      reaction: REACTIONS[settings.reaction],
      from: period.from,
      to: period.to,
    },
    account: money.account,
  }
}

/** How far a rule is on its way to the locked weeks of a dataset. */
export interface LockSteps {
  /** How many days are locked. Zero when the data ends before the lock. */
  days: number
  /** It has shown a result on the open days. */
  tested: boolean
  /** The committed rule that trades exactly like this one, in the bot too, if there is one. */
  committed: SavedRuleView | null
  /** Its look at the locked weeks, once it has been asked for. */
  look: RunView | null
}

export function lockSteps(
  dataset: DatasetView,
  rules: readonly SavedRuleView[],
  rule: Rule | null
): LockSteps {
  const days = lockedDays(dataset).length
  if (!rule) return { days, tested: false, committed: null, look: null }
  // The names that the server goes by: worked out from the rules, because an older record holds other hashes.
  const missing = dataset.ignored ?? missingIn(dataset.days)
  const here = backtestHash(rule, missing)
  // A commitment is for the bot too, and the bot can tell rules apart that are one rule here.
  const everywhere = tradeHash(rule)
  return {
    days,
    tested: dataset.tested.includes(here),
    committed:
      rules.find(
        (saved) =>
          saved.committedTs !== null && tradeHash(saved.rule) === everywhere
      ) ?? null,
    look:
      dataset.looks.find((run) => backtestHash(run.rule, missing) === here) ??
      null,
  }
}

/** "1.2 MB", or kilobytes for what is smaller. */
export function megabytes(bytes: number): string {
  if (bytes <= 0) return "0 kB"
  if (bytes < 100_000) return `${Math.max(1, Math.round(bytes / 1_000))} kB`
  return `${(bytes / 1_000_000).toFixed(1)} MB`
}
