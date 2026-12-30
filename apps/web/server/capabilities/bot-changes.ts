/**
 * What the owner has to say yes to about a bot. The commands are those of the Bot page,
 * through the same service. `changes.ts` says how a change is made.
 */
import type { ChangeName } from "@ktrader/capabilities/registry"
import type { BotPlan, RiskLimits } from "@ktrader/core"
import { defaultPlan, knowsMoney, ruleChecksum, usesMoney } from "@ktrader/core"
import type { MoneyShares } from "@ktrader/core/money"
import { edgeFollowing, followsEdge } from "@ktrader/core/money"
import { paperRunStart } from "@ktrader/core/go-live/paper-run"
import { moveProblem } from "@ktrader/core/release"
import { findVersion, versionName } from "@ktrader/core/strategy/catalog"
import { dollars } from "@ktrader/ui/lib/format"
import { readBot, sendCommand } from "../../app/api/bot/service"
import type { BotCommand, BotReading } from "../../app/bot/api"
import { LIMIT_FIELDS } from "../../app/bot/limits"
import {
  boundsSentence,
  followsSentence,
  settingsNow,
  sizingSentence,
} from "../../app/bot/money"
import { setName } from "../../app/bot/plan-words"
import { choosesSale, lostOrders } from "../../app/bot/reading"
import type { BotSide } from "../../app/bot/side"
import {
  lostWords,
  noBotForReal,
  OLD_BOT,
  PAPER_RUN_TERMS,
  positionWords,
  spanWords,
} from "../../app/bot/words"
import { ruleOf } from "../../app/strategies/names"
import type { Answer } from "../http"
import { type Changes, type Context, no, yes } from "./handler"
import { legMarkets, limitNow, plainRule } from "./plain"
import {
  limitChanges,
  nextMoney,
  nextLimits,
  sharesOf,
  edgeWords,
} from "./bot-money"
import {
  type Detail,
  detail,
  plan,
  BOT,
  money,
  ruleDetails,
  nameOf,
} from "./change-words"

const MINUTE = 60_000

/** The bot as it stands. Refuses while its commands cannot be read: nobody should decide on a guess. */
async function readingOf(
  side: BotSide,
  { tools }: Context
): Promise<Answer<BotReading>> {
  const answer = await readBot(await tools.bot(side))
  if (!answer.ok) return answer
  const { controlProblem, storage } = answer.value
  if (storage === "memory")
    return no(
      503,
      "no_file_storage",
      "There is no file storage, so the bot cannot be given a command."
    )
  if (controlProblem === "damaged" || controlProblem === "unreachable")
    return no(
      409,
      "no_commands",
      "The commands of this bot cannot be read, so nobody can tell what this would change. Look at the Bot page."
    )
  return answer
}

const limitDetails = (limits: RiskLimits, shares?: MoneyShares): Detail[] =>
  LIMIT_FIELDS.map((field) =>
    detail(field.label, limitNow(field, limits, shares))
  )

async function send(
  side: BotSide,
  command: BotCommand,
  { tools }: Context,
  done: string
): Promise<Answer<string>> {
  const answer = await sendCommand(await tools.bot(side), command)
  if (!answer.ok) return answer
  return yes(
    answer.value.logged
      ? done
      : `${done} It could not be written to the list of commands.`
  )
}

/** The plan that a start puts on duty: the one that is assigned, or else the first of the catalog. */
const startPlan = ({ control }: BotReading): BotPlan =>
  (paperRunStart(control) === null ? control.plan : null) ?? defaultPlan()

const planName = (of: BotPlan): string =>
  of.kind === "set" ? setName(of.legs) : nameOf(of.rule)

/** What a plan trades, with a mark for each rule that changes with the smallest part of it. */
const planDetails = (of: BotPlan): Detail[] =>
  of.kind === "rule"
    ? ruleDetails(of.rule)
    : of.legs.flatMap((leg, index) => [
        detail(`Strategy ${index + 1}`, nameOf(leg.rule)),
        detail(`Trades ${index + 1}`, legMarkets(leg)),
        detail(`Rule ${index + 1}`, plainRule(leg.rule)),
        detail(`Fingerprint ${index + 1}`, ruleChecksum(leg.rule)),
      ])

export const botChanges: Pick<Changes, Extract<ChangeName, `bot_${string}`>> = {
  bot_start: {
    async prepare({ side, minutes }, context) {
      const read = await readingOf(side, context)
      if (!read.ok) return read
      const reading = read.value
      const { lost = [], planProblem } = reading
      if (lost.length > 0) return no(409, "lost_settings", lostWords(lost))
      // Without a plan the start puts the first strategy of the catalog on duty.
      if (reading.control.plan !== null && planProblem !== null)
        return no(409, "bad_plan", planProblem)
      const missing = noBotForReal(reading, reading.now)
      if (missing !== null) return no(409, "no_bot", missing)
      const { money: size, limits } = settingsNow(reading)
      const until =
        minutes === null
          ? "until you stop it"
          : `for ${spanWords(minutes * MINUTE)}`
      return plan(
        `Start ${BOT[side]}, ${until}. It then buys and sells by itself.`,
        money(side),
        ...planDetails(startPlan(reading)),
        // Otherwise the rule itself says how much, and so do its words above.
        ...(usesMoney(reading.control)
          ? [
              detail("Size", sizingSentence(size.sizing)),
              detail("Bounds of a trade", boundsSentence(size)),
              ...(followsEdge(size)
                ? [detail("Measured edge", followsSentence(size))]
                : []),
            ]
          : []),
        ...limitDetails(limits, size.shares)
      )
    },
    run: ({ side, minutes }, context) =>
      send(
        side,
        { kind: "arm", forMs: minutes === null ? null : minutes * MINUTE },
        context,
        `Started ${BOT[side]}.`
      ),
  },

  bot_stop: {
    async prepare({ side, sells }, context) {
      const read = await readingOf(side, context)
      if (!read.ok) return read
      const reading = read.value
      if (sells !== undefined && !choosesSale(reading))
        return no(
          400,
          "bad_request",
          "Whether it sells what it holds can be chosen on paper only. Leave that out."
        )
      return plan(
        `Stop ${BOT[side]}.`,
        money(side),
        detail(
          "What it holds",
          positionWords(sells ?? reading.control.flattenOnStop)
        )
      )
    },
    run: ({ side, sells }, context) =>
      send(
        side,
        { kind: "stop", ...(sells !== undefined && { sells }) },
        context,
        `Stopped ${BOT[side]}.`
      ),
  },

  bot_set_limits: {
    async prepare({ side, limits }, context) {
      const read = await readingOf(side, context)
      if (!read.ok) return read
      const now = settingsNow(read.value)
      const next = nextLimits(side, limits, read.value)
      if (!next.ok) return next
      const changed = limitChanges(
        { limits: now.limits, shares: now.money.shares },
        { limits: next.value.limits, shares: sharesOf(next.value) }
      )
      return changed.length === 0
        ? no(409, "no_change", "These limits are set like this already.")
        : plan(`Change the limits of ${BOT[side]}.`, money(side), ...changed)
    },
    async run({ side, limits }, context) {
      const read = await readingOf(side, context)
      if (!read.ok) return read
      const next = nextLimits(side, limits, read.value)
      return next.ok
        ? send(side, next.value, context, `Changed the limits of ${BOT[side]}.`)
        : next
    },
  },

  bot_set_money: {
    async prepare(input, context) {
      const { side } = input
      const read = await readingOf(side, context)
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
            `Change the trade settings of ${BOT[side]}.`,
            money(side),
            ...changed
          )
    },
    async run(input, context) {
      const read = await readingOf(input.side, context)
      if (!read.ok) return read
      const next = nextMoney(input, read.value)
      return next.ok
        ? send(
            input.side,
            next.value,
            context,
            `Changed the trade settings of ${BOT[input.side]}.`
          )
        : next
    },
  },

  bot_start_paper_run: {
    async prepare(_, context) {
      const read = await readingOf("paper", context)
      return read.ok
        ? plan(
            "Start the bot on paper on the paper run. One that is under way goes on.",
            money("paper"),
            detail("Terms", PAPER_RUN_TERMS)
          )
        : read
    },
    run: (_, context) =>
      send(
        "paper",
        { kind: "paper_run", starts: true },
        context,
        "Started the paper run."
      ),
  },

  bot_assign_strategy: {
    async prepare({ side, strategy }, context) {
      const read = await readingOf(side, context)
      if (!read.ok) return read
      const rule = await ruleOf(strategy, await context.tools.bot(side))
      if (rule === null)
        return no(
          404,
          "no_such_strategy",
          "There is no strategy with this name."
        )
      return plan(
        `Put another strategy on duty for ${BOT[side]}.`,
        money(side),
        detail("Strategy now", planName(startPlan(read.value))),
        ...ruleDetails(rule),
        detail(
          "When",
          read.value.permission.ok
            ? "At once, because the bot is on"
            : "From the next start on"
        )
      )
    },
    run: ({ side, strategy }, context) =>
      send(
        side,
        { kind: "assign", strategy },
        context,
        `Assigned the strategy to ${BOT[side]}.`
      ),
  },

  bot_clear_order: {
    async prepare({ side, clientId }, context) {
      const read = await readingOf(side, context)
      if (!read.ok) return read
      const order = lostOrders(read.value, read.value.now).find(
        (one) => one.clientId === clientId
      )
      return order
        ? plan(
            `Give up an order of ${BOT[side]} that got no answer.`,
            money(side),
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
    run: ({ side, clientId }, context) =>
      send(side, { kind: "clear", clientId }, context, "Gave up the order."),
  },

  bot_move: {
    async prepare({ commit: to, paper, real }, context) {
      const read = await readingOf("paper", context)
      if (!read.ok) return read
      const { release, now } = read.value
      const problem = moveProblem(
        release,
        { commit: to, strategies: { paper, real } },
        now
      )
      if (release === null || problem !== null)
        return no(409, "not_ready", problem ?? "No other version is ready.")
      const strategy = (id: string | null): string => {
        const version = id === null ? undefined : findVersion(id)
        return id === null
          ? "Stays as it is"
          : version
            ? versionName(version)
            : id
      }
      return plan(
        "Move both bots to another version. Both restart, the one with real money too.",
        detail("Version now", release.current.commit.slice(0, 7)),
        detail("Version from then on", to.slice(0, 7)),
        detail("Strategy on paper", strategy(paper)),
        detail("Strategy with real money", strategy(real))
      )
    },
    run: ({ commit: to, paper, real }, context) =>
      send(
        "paper",
        { kind: "move", commit: to, strategies: { paper, real } },
        context,
        "Asked the bot's server to move to the other version."
      ),
  },
}
