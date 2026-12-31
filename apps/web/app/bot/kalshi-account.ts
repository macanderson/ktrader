/**
 * The account at Kalshi that the bot with real money trades in: whether it may be
 * changed, and what the Bot page says about it. The page, the server and the capability
 * `bot_set_kalshi_account` ask here, so the three never disagree. `pick-account.tsx`
 * draws it. What the bot does with the choice is in `accountPicked` of its trader.
 */
import {
  accountName,
  type BotAccounts,
  DOLLAR,
  type KalshiAccount,
  knowsAccounts,
} from "@ktrader/core"
import { dollars } from "@ktrader/ui/lib/format"

import type { BotReading, Refusal } from "./api"

/** Why no account can be picked for a bot that has not said which ones there are: one for which `knowsAccounts` is false. */
export function withoutAccounts({
  status,
  statusUnreachable,
}: Pick<BotReading, "status" | "statusUnreachable">): Refusal {
  if (statusUnreachable)
    return {
      reason: "unreachable",
      error:
        "File storage does not answer, so nobody can tell which accounts the bot can use. Try again in a minute.",
    }
  return status === null
    ? {
        reason: "no_bot",
        error:
          "No bot for real money has reported yet, so nobody can tell which accounts it can use. Start the bot's program, then pick the account.",
      }
    : {
        reason: "old_bot",
        // It takes commands that name an account for damaged ones.
        error:
          "The bot on your server is an older version that can't change its account at Kalshi. Update the bot on its server, then pick the account.",
      }
}

/** Why the bot can't be told to trade in this account. Null when it can. */
export function accountProblem(
  { used, usable, isBound }: BotAccounts,
  subaccount: number
): string | null {
  // Also takes back a choice that the bot has not followed yet.
  if (subaccount === used) return null
  if (usable === null)
    return "Kalshi has not said yet which accounts your key can use. Try again in a minute."
  if (!usable.some((one) => one.subaccount === subaccount))
    return `Your key can't use ${accountName(subaccount)}. Use a key for that account, or pick another one.`
  return isBound
    ? `The bot still has orders, or contracts without a result, in ${accountName(used)}. You can pick another account once they have ended.`
    : null
}

const capital = (text: string): string =>
  `${text.charAt(0).toUpperCase()}${text.slice(1)}`

const nameOf = (subaccount: number): string =>
  subaccount === 0 ? "Main account" : capital(accountName(subaccount))

/** Whether an account has cash where no order of the bot can use it. Less than a cent does not count. */
const hasCashElsewhere = ({ cashElsewhere }: KalshiAccount): boolean =>
  cashElsewhere >= DOLLAR / 100

/** An account as the page names it: "Main account: $500.00 in cash". That is all predictions cash in it. */
export const accountLine = (account: KalshiAccount): string => {
  const { subaccount, cash, cashElsewhere } = account
  return `${nameOf(subaccount)}: ${dollars(cash + cashElsewhere)} in cash`
}

/** What the bot could not trade with in these accounts, because it brings that cash to its contracts in no account but the main one, and an older bot in none. Null when there is nothing. */
function outOfReach(
  usable: readonly KalshiAccount[],
  movesCash = false
): string | null {
  const parts = usable
    .filter((one) => hasCashElsewhere(one))
    .filter(({ subaccount }) => !movesCash || subaccount !== 0)
    .map(
      ({ subaccount, cashElsewhere }) =>
        `${dollars(cashElsewhere)} in ${accountName(subaccount)}`
    )
  return parts.length === 0
    ? null
    : `The bot can't use ${parts.join(" and ")} yet: Kalshi keeps it ready for other contracts.`
}

export interface AccountPick {
  /** Every account that can be chosen, by number. */
  choices: readonly { subaccount: number; label: string }[]
  /** What the bot was told, or else the account that it is in. */
  chosen: number
  /** Why nothing else can be chosen right now. Null when something can. */
  locked: string | null
  /** What a change does, or what the last one waits for. */
  note: string
}

/** What there is to choose. Null on paper, for an older bot, and while the bot's own account is the only one. */
export function accountPick({
  status,
  control,
  permission,
}: Pick<BotReading, "status" | "control" | "permission">): AccountPick | null {
  if (!knowsAccounts(status) || status.accounts.usable === null) return null
  const { accounts } = status
  const { used, usable } = status.accounts
  const others = usable.filter(({ subaccount }) => subaccount !== used)
  if (others.length === 0) return null
  const chosen = control.subaccount ?? used
  const choices = usable.map((one) => ({
    subaccount: one.subaccount,
    label: accountLine(one),
  }))
  for (const subaccount of new Set([used, chosen]))
    if (!usable.some((one) => one.subaccount === subaccount))
      choices.push({
        subaccount,
        label: `${nameOf(subaccount)}: your key can't use it`,
      })
  choices.sort((a, b) => a.subaccount - b.subaccount)
  const problems = choices
    .filter(({ subaccount }) => subaccount !== chosen)
    .map(({ subaccount }) => accountProblem(accounts, subaccount))
  const note =
    chosen !== used
      ? `The bot goes to ${accountName(chosen)} as soon as nothing of its own is open in ${accountName(used)}.`
      : permission.ok
        ? "The bot is on. When you pick another account, it ends its run and goes on there in a new one."
        : "The next start trades with the cash of the account that you pick."
  return {
    choices,
    chosen,
    locked: problems.includes(null) ? null : (problems[0] ?? null),
    note: [note, outOfReach(usable, status.movesCash)]
      .filter((sentence) => sentence !== null)
      .join(" "),
  }
}
