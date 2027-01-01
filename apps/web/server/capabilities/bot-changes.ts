/**
 * The changes to a bot and its runs. The commands are those of the Bot page, through the
 * same service. `changes.ts` says how a change is made.
 */
import type { ChangeName } from "@ktrader/capabilities/registry"
import { readingForStop, readingOf, send } from "./bot-command"
import { botRuns } from "./bot-runs"
import {
  accountName,
  knowsAccounts,
  knowsMoney,
  usesMoney,
} from "@ktrader/core"
import { edgeFollowing, movesCash } from "@ktrader/core/money"
import { paperRunStart } from "@ktrader/core/go-live/paper-run"
import { dollars } from "@ktrader/ui/lib/format"
import {
  boundsSentence,
  moveCashSentence,
  settingsNow,
  sizingSentence,
} from "../../app/bot/money"
import { deletableRun, deleteRun } from "../../app/api/bot/service"
import { dayAndTime } from "../../lib/records"
import { accountProblem, withoutAccounts } from "../../app/bot/kalshi-account"
import { choosesSale, lostOrders } from "../../app/bot/reading"
import {
  OLD_BOT,
  PAPER_RUN_LIMITS_FIXED,
  positionWords,
} from "../../app/bot/words"
import { type Changes, no, yes } from "./handler"
import {
  edgeWords,
  limitChanges,
  nextLimits,
  nextMoney,
  sharesOf,
} from "./bot-money"
import type { botListChanges } from "./bot-list"
import { botWords, detail, money, plan } from "./change-words"

export const botChanges: Pick<
  Changes,
  Exclude<Extract<ChangeName, `bot_${string}`>, keyof typeof botListChanges>
> = {
  ...botRuns,

  bot_stop: {
    async prepare({ bot, sells }, context) {
      const read = await readingForStop(bot, context)
      if (!read.ok) return read
      const reading = read.value
      const { controlProblem, statusUnreachable } = reading
      const isReadable = controlProblem === null || controlProblem === "missing"
      // Whether a choice to sell is taken, nobody can tell without the commands and the status.
      const canTellSale = isReadable && !statusUnreachable
      // The stop goes ahead all the same, and drops the choice where it cannot tell: `saleOf`.
      if (
        sells !== undefined &&
        (reading.side === "real" || (canTellSale && !choosesSale(reading)))
      )
        return no(
          400,
          "bad_request",
          "Whether it sells what it holds can be chosen on paper only. Leave that out."
        )
      return plan(
        `Stop ${botWords(reading)}.`,
        money(reading.side),
        // Without a choice the stored setting stays, whatever the bot says of itself.
        ...((sells === undefined ? isReadable : canTellSale)
          ? [
              detail(
                "What it holds",
                positionWords(sells ?? reading.control.flattenOnStop)
              ),
            ]
          : [])
      )
    },
    run: ({ bot, sells }, context) =>
      send(
        bot,
        { kind: "stop", ...(sells !== undefined && { sells }) },
        context,
        (name) => `Stopped ${name}.`
      ),
  },

  bot_set_limits: {
    async prepare({ bot, limits }, context) {
      const read = await readingOf(bot, context)
      if (!read.ok) return read
      if (paperRunStart(read.value.control) !== null)
        return no(409, "paper_run", PAPER_RUN_LIMITS_FIXED)
      const now = settingsNow(read.value)
      const next = nextLimits(limits, read.value)
      if (!next.ok) return next
      const changed = limitChanges(
        { limits: now.limits, shares: now.money.shares },
        { limits: next.value.limits, shares: sharesOf(next.value) }
      )
      return changed.length === 0
        ? no(409, "no_change", "These limits are set like this already.")
        : plan(
            `Change the limits of ${botWords(read.value)}.`,
            money(read.value.side),
            ...changed
          )
    },
    async run({ bot, limits }, context) {
      const read = await readingOf(bot, context)
      if (!read.ok) return read
      const next = nextLimits(limits, read.value)
      return next.ok
        ? send(
            bot,
            // What was not asked about stays as it was read, so it has to be the same still.
            { ...next.value, onRevision: read.value.control.revision },
            context,
            (name) => `Changed the limits of ${name}.`
          )
        : next
    },
  },

  bot_set_money: {
    async prepare(input, context) {
      const read = await readingOf(input.bot, context)
      if (!read.ok) return read
      if (!usesMoney(read.value.control))
        return no(
          409,
          "not_paper",
          "These settings are not used on the demo exchange, nor for a rule that is frozen as proof."
        )
      if (!knowsMoney(read.value.status)) return no(409, "old_bot", OLD_BOT)
      const next = nextMoney(input, read.value)
      if (!next.ok) return next
      const now = settingsNow(read.value)
      const { money: size, limits, newAccount } = next.value
      const [before, after] = [boundsSentence(now.money), boundsSentence(size)]
      const [edge, nextEdge] = [
        edgeWords(edgeFollowing(now.money)),
        edgeWords(edgeFollowing(size)),
      ]
      const changed = [
        ...(JSON.stringify(now.money.sizing) === JSON.stringify(size.sizing)
          ? []
          : [
              detail("Size now", sizingSentence(now.money.sizing)),
              detail("Size from then on", sizingSentence(size.sizing)),
            ]),
        ...(before === after
          ? []
          : [
              detail("Bounds of a trade now", before),
              detail("Bounds from then on", after),
            ]),
        ...(edge === nextEdge
          ? []
          : [
              detail("Measured edge now", edge),
              detail("Measured edge from then on", nextEdge),
            ]),
        ...(movesCash(now.money) === movesCash(size)
          ? []
          : [detail("Cash from then on", moveCashSentence(size))]),
        ...(newAccount
          ? [
              detail(
                "New paper account",
                `${dollars(size.bankroll)}. The old one ends.`
              ),
            ]
          : []),
        ...limitChanges(
          { limits: now.limits, shares: now.money.shares },
          { limits, shares: size.shares }
        ),
      ]
      return changed.length === 0
        ? no(409, "no_change", "These settings are like this already.")
        : plan(
            `Change the trade settings of ${botWords(read.value)}.`,
            money(read.value.side),
            ...changed
          )
    },
    async run(input, context) {
      const read = await readingOf(input.bot, context)
      if (!read.ok) return read
      const next = nextMoney(input, read.value)
      return next.ok
        ? send(
            input.bot,
            { ...next.value, onRevision: read.value.control.revision },
            context,
            (name) => `Changed the trade settings of ${name}.`
          )
        : next
    },
  },

  bot_set_kalshi_account: {
    async prepare({ bot, subaccount }, context) {
      const read = await readingOf(bot, context)
      if (!read.ok) return read
      const { side, status, control } = read.value
      if (side !== "real")
        return no(
          400,
          "bad_request",
          "A bot on paper trades in no account at Kalshi. Name a bot with real money."
        )
      if (!knowsAccounts(status)) {
        const { reason, error } = withoutAccounts(read.value)
        return no(409, reason, error)
      }
      const { accounts } = status
      const now = control.subaccount ?? accounts.used
      if (subaccount === now)
        return no(409, "no_change", "The bot trades in this account already.")
      const problem = accountProblem(accounts, subaccount)
      return problem === null
        ? plan(
            `Change the account at Kalshi of ${botWords(read.value)}.`,
            money(side),
            detail("Account now", accountName(now)),
            detail("Account from then on", accountName(subaccount))
          )
        : no(409, "bad_account", problem)
    },
    run: ({ bot, subaccount }, context) =>
      send(
        bot,
        { kind: "kalshi_account", subaccount },
        context,
        (name) => `Told ${name} to trade in ${accountName(subaccount)}.`
      ),
  },

  bot_clear_order: {
    async prepare({ bot, clientId }, context) {
      const read = await readingOf(bot, context)
      if (!read.ok) return read
      const order = lostOrders(read.value, read.value.now).find(
        (one) => one.clientId === clientId
      )
      return order
        ? plan(
            `Give up an order of ${botWords(read.value)} that got no answer.`,
            money(read.value.side),
            detail("Contract", order.ticker),
            detail("Order", clientId),
            detail("Why it was sent", order.reason)
          )
        : no(
            409,
            "not_lost",
            "This is no order that got lost, so there is nothing to give up."
          )
    },
    run: ({ bot, clientId }, context) =>
      send(
        bot,
        { kind: "clear", clientId },
        context,
        () => "Gave up the order."
      ),
  },

  bot_run_delete: {
    async prepare({ runId }, { tools }) {
      const found = await deletableRun(await tools.bot("paper"), runId)
      if (!found.ok) return found
      const { id, mode, startedTs, endedTs, pnl } = found.value
      return plan(
        mode === "paper"
          ? "Delete a whole run on paper, with its orders, trades and profit. It cannot be undone."
          : `Delete a whole run ${mode === "live" ? "with real money" : "on the demo exchange"} from ktrader, with its orders, trades and profit. Kalshi keeps its own record. It cannot be undone.`,
        detail("Run", id),
        detail("Started", dayAndTime(startedTs)),
        detail("Ended", endedTs === null ? "Cut off" : dayAndTime(endedTs)),
        detail("Profit", dollars(pnl))
      )
    },
    async run({ runId }, { tools }) {
      const answer = await deleteRun(await tools.bot("paper"), { runId })
      return answer.ok ? yes("Deleted the run.") : answer
    },
  },
}
