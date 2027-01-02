/** All bots of the owner: the list, making and putting away, the shares of the capital, and what their runs made. */
import type { InputOf } from "@ktrader/capabilities/registry"
import { accountName } from "@ktrader/core"
import {
  inUse,
  isOldBot,
  sharesProblem,
  withRealMoney,
  withShares,
} from "@ktrader/core/bots/list"
import { ownerOfBot, readBotList, readBotStatus } from "@ktrader/db"

import type { BotTools } from "../../app/api/bot/service"
import { askedContracts, Refused } from "../../app/api/bot/service"
import { changeBots, planOfNewBot } from "../../app/api/bots/changes"
import { readComparedBots } from "../../app/api/bots/compare/compare"
import { readBots } from "../../app/api/bots/list"
import { readListChanges } from "../../app/api/bots/list-log"
import { readRunLedger, readVersionRuns } from "../../app/api/bots/runs"
import { readBotsSummary } from "../../app/api/bots/summary/summary"
import type { BotListChange, VersionBot } from "../../app/bots/api"
import { shareWords } from "../../app/bots/words"
import { marketName } from "../../app/strategies/markets"
import type { Answer } from "../http"

import { readingForStop, readingOf } from "./bot-command"
import { planOfWanted } from "./bot-sets"
import { botWords, detail, money, plan, planDetails } from "./change-words"
import { plainListChanges } from "./given-commands"
import {
  agentOf,
  type ChangeContext,
  type Changes,
  no,
  type Readers,
  yes,
} from "./handler"
import { at, inDollars } from "./plain"
import { plainComparedBots } from "./plain-compare"
import { plainBot, plainLedger, plainLine, plainNewest } from "./plain-runs"
import { plainSummary } from "./plain-summary"

/** Enough to see who made a bot, put one away or set the shares last. */
const NEWEST_CHANGES = 5
/** Bots that were put away pile up for ever, so `bots_list` tells the newest of them. */
const NEWEST_AWAY = 10

/** The calls that make paper bots are long, so `bots_list` tells these at a time. Once they are carried out it tells the next. */
const MOST_TO_MAKE = 15

/** A paper bot that is missing, with the call that makes and starts it. */
const plainToMake = ({
  version,
  change: { name, side, legs },
}: VersionBot): {
  version: string
  toCarryOut: { capability: "bot_create"; input: object }
} => ({
  version,
  toCarryOut: {
    capability: "bot_create",
    input: {
      ...{ name, money: side },
      strategies: legs.map(({ strategy, markets }) => ({
        strategy,
        markets: markets.map(({ series }) => ({ series })),
      })),
    },
  },
})

export const botListReaders: Pick<
  Readers,
  "bots_list" | "bots_summary" | "bots_compare" | "bot_ledger" | "strategy_runs"
> = {
  async bots_list(_, { tools }) {
    const paper = await tools.bot("paper")
    const [answer, listChanges] = await Promise.all([
      readBots(paper),
      readListChanges(paper.store, paper.viewer, NEWEST_CHANGES),
    ])
    if (!answer.ok) return answer
    const { now, bots, away, capital, noNewBot, toMake, problem } = answer.value
    return yes({
      time: at(now),
      capitalDollars: inDollars(capital),
      whyNoNewBot: noNewBot,
      versionsWithoutPaperBot:
        toMake && toMake.slice(0, MOST_TO_MAKE).map(plainToMake),
      versionsLeftOut: Math.max(0, (toMake?.length ?? 0) - MOST_TO_MAKE),
      problem,
      newestChanges: plainListChanges(listChanges),
      bots: bots.map(plainBot),
      putAway: away
        .toSorted((a, b) => (b.bot.archivedTs ?? 0) - (a.bot.archivedTs ?? 0))
        .slice(0, NEWEST_AWAY)
        .map(({ bot, run }) => ({
          bot: bot.id,
          name: bot.name,
          money: bot.side,
          newestRun: run && plainNewest(run),
        })),
      putAwayLeftOut: Math.max(0, away.length - NEWEST_AWAY),
    })
  },

  async bots_summary(_, { tools }) {
    const answer = await readBotsSummary(await tools.bot("paper"), tools.rest, {
      everyPaperBot: true,
    })
    return answer.ok ? yes(plainSummary(answer.value)) : answer
  },

  async bots_compare({ of }, { tools }) {
    const named = of === undefined ? null : await tools.listedBot(of)
    if (named?.ok === false) return named
    const answer = await readComparedBots(await tools.bot("paper"), of)
    return answer.ok ? yes(plainComparedBots(answer.value)) : answer
  },

  async bot_ledger({ bot, run, most, ...asked }, { tools }) {
    const choice = askedContracts(asked)
    if (!choice.ok) return choice
    const listed = await tools.listedBot(bot)
    if (!listed.ok) return listed
    const answer = await readRunLedger(listed.value, run, choice.value)
    return answer.ok
      ? yes(plainLedger(answer.value, most, choice.value))
      : answer
  },

  async strategy_runs({ strategy }, { tools }) {
    const answer = await readVersionRuns(await tools.bot("paper"), strategy)
    if (!answer.ok) return answer
    const { now, runs } = answer.value
    return yes({
      time: at(now),
      runs: runs.map(({ botName, contracts, ...line }) => ({
        botName,
        trades: contracts,
        ...plainLine(line),
      })),
    })
  },
}

/** Percent as the list keeps a share. */
const share = (percent: number): number => Math.round(percent * 100)

type Create = Extract<BotListChange, { kind: "create" }>

/** The change that the page would send for the same bot. */
async function creationOf(
  input: InputOf<"bot_create">,
  tools: BotTools
): Promise<Answer<Create>> {
  const { name, money: side, series, sharePercent, strategies, starts } = input
  const { subaccount } = input
  const old = ownerOfBot(tools.viewer, { id: side, side })
  const status = await readBotStatus(tools.store, old)
  const wanted = await planOfWanted(strategies, null, side, status, tools)
  if (!wanted.ok) return wanted
  const { legs } = wanted.value
  return yes({
    ...{ kind: "create", name: name.trim(), side, series, legs, starts },
    share: sharePercent === null ? null : share(sharePercent),
    ...(subaccount !== null && { subaccount }),
  })
}

/** Sends a change of the list, and says what came of it. */
async function change(
  context: ChangeContext,
  asked: BotListChange,
  done: string
): Promise<Answer<string>> {
  const answer = await changeBots(
    await context.tools.bot("paper"),
    asked,
    agentOf(context)
  )
  if (!answer.ok) return answer
  const { bot, problem } = answer.value
  if (problem !== null) return yes(problem)
  return yes(
    asked.kind === "create" && bot ? `${done} Its id is ${bot.id}.` : done
  )
}

const sharesOf = ({
  shares,
}: InputOf<"bot_shares_set">): Answer<Record<string, number>> => {
  const asked = Object.fromEntries(
    shares.map(({ bot, percent }) => [bot, share(percent)])
  )
  return Object.keys(asked).length === shares.length
    ? yes(asked)
    : no(400, "bad_bot", "Name each bot once.")
}

export const botListChanges: Pick<
  Changes,
  "bot_create" | "bot_rename" | "bot_shares_set" | "bot_put_away"
> = {
  bot_create: {
    async prepare(input, context) {
      const tools = await context.tools.bot("paper")
      const creation = await creationOf(input, tools)
      if (!creation.ok) return creation
      const { name, side, series, share: part, starts } = creation.value
      try {
        const { trades, account } = await planOfNewBot(tools, creation.value)
        return plan(
          `Make the bot "${name}"${starts ? " and start it. It then buys and sells by itself" : ""}.`,
          money(side),
          ...(series === null || part === null
            ? []
            : [
                detail("Contract type", marketName(series)),
                detail("Share of the capital", shareWords(part)),
              ]),
          ...(account === null
            ? []
            : [detail("Account at Kalshi", accountName(account))]),
          ...planDetails(trades)
        )
      } catch (error) {
        if (error instanceof Refused)
          return no(409, error.reason, error.problem)
        throw error
      }
    },
    async run(input, context) {
      const tools = await context.tools.bot("paper")
      const creation = await creationOf(input, tools)
      if (!creation.ok) return creation
      const { name, starts } = creation.value
      return change(
        context,
        creation.value,
        `Made the bot "${name}"${starts ? " and started it" : ""}.`
      )
    },
  },

  bot_rename: {
    async prepare({ bot, name }, context) {
      const read = await readingOf(bot, context)
      return read.ok
        ? plan(`Call ${botWords(read.value)} "${name.trim()}".`)
        : read
    },
    run: ({ bot, name }, context) =>
      change(
        context,
        { kind: "rename", bot, name },
        `It is called "${name.trim()}" now.`
      ),
  },

  bot_shares_set: {
    async prepare(input, context) {
      const asked = sharesOf(input)
      if (!asked.ok) return asked
      const { store, viewer } = await context.tools.bot("paper")
      const list = await readBotList(store, viewer)
      if (list === null)
        return no(503, "unreachable", "The list of the bots cannot be read.")
      const problem = sharesProblem(list.bots, asked.value)
      if (problem !== null) return no(400, "bad_bot", problem)
      const before = new Map(list.bots.map((bot) => [bot.id, bot.share ?? 0]))
      return plan(
        "Share out the capital of the bots with real money.",
        money("real"),
        ...withRealMoney(withShares(list.bots, asked.value)).map((bot) =>
          detail(
            bot.name,
            `From ${shareWords(before.get(bot.id) ?? 0)} to ${shareWords(bot.share ?? 0)}`
          )
        )
      )
    },
    async run(input, context) {
      const asked = sharesOf(input)
      return asked.ok
        ? change(
            context,
            { kind: "shares", shares: asked.value },
            "Shared out the capital."
          )
        : asked
    },
  },

  bot_put_away: {
    async prepare({ bot }, context) {
      // Putting a bot away stops it, so it goes ahead where a stop does.
      const read = await readingForStop(bot, context)
      if (!read.ok) return read
      const words = botWords(read.value)
      if (isOldBot(bot))
        return no(
          409,
          "bad_bot",
          `This is one of the first two bots, and they stay on the list. bot_stop stops it.`
        )
      const { store, viewer } = await context.tools.bot("paper")
      const list = await readBotList(store, viewer)
      if (!inUse(list?.bots ?? []).some(({ id }) => id === bot))
        return no(409, "bad_bot", "This bot was put away already.")
      return plan(
        `Stop ${words} and put it away. Its runs stay.`,
        money(read.value.side)
      )
    },
    run: ({ bot }, context) =>
      change(context, { kind: "put_away", bot }, "Stopped it and put it away."),
  },
}
