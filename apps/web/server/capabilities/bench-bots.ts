/** Which bot has which leg of the bench (`bench-legs.ts`), whether it is on, and where its stake stands. */
import { isBotSilent, type Rule } from "@ktrader/core"
import type { BenchBot, BenchReport } from "@ktrader/core/bench/bots"
import { benchStakeOf } from "@ktrader/core/bench/stake"
import type { BenchSource } from "@ktrader/core/bench/states"
import { inUse, isOldBot, OLD_BOTS } from "@ktrader/core/bots/list"
import type { ListedBot } from "@ktrader/core/bots/list"
import { legsOf } from "@ktrader/core/plan-legs"
import type { PlanMarket } from "@ktrader/core/plan-legs"
import { readBotList } from "@ktrader/db"
import { DEFAULT_SERIES } from "@ktrader/kalshi/plan-series"

import type { BotTools } from "../../app/api/bot/service"
import { readOne } from "../../app/api/bots/list"
import type { BotReading } from "../../app/bot/api"
import { isPlanUnknown } from "../../app/bot/reading"
import { hashOf } from "../../app/strategies/hash"
import { assignedPlan } from "../../app/strategies/held"
import { type OnDuty, onDutyOf, runningStatus } from "../../app/strategies/load"
import { dayAndTime } from "../../lib/records"
import { logError } from "../log"

export interface BotOnLeg {
  /** `bodyHash` of the rule. */
  hash: string
  series: string
  /** Null where only the run under way has it: a report names a rule by its hash. */
  rule: Rule | null
  bot: BenchBot
}

const LIST_PROBLEM =
  "The list of bots could not be read, so only the two bots from before the list are shown by name here. What the other bots traded stands without their names. Load the page again in a minute."

/**
 * What the bot last said of its run, also when that is long ago: a silent bot may trade on, and
 * its stake stands where it said. Null where it said of no run, and for a silent one that is
 * known to be off.
 */
const lastRunOf = (reading: BotReading): BotReading["status"] =>
  reading.status?.state === "running" &&
  (isPlanUnknown(reading) || reading.permission.ok)
    ? reading.status
    : runningStatus(reading)

const reportOf = ({
  status,
  statusUnreachable,
  now,
}: BotReading): BenchReport =>
  status === null
    ? { how: statusUnreachable ? "unread" : "none", last: null }
    : {
        how: isBotSilent(status.heartbeatTs, now) ? "silent" : "reports",
        // For a person and an agent alike, so it says whose clock it is.
        last: `${dayAndTime(status.heartbeatTs)} New York time`,
      }

/** @param one A strategy on one series that it trades or will trade. `isRunning`: its last run has it. */
function botOnLeg(bot: ListedBot, reading: BotReading, one: OnDuty): BotOnLeg {
  const plan = assignedPlan(reading)
  const status = lastRunOf(reading)
  const isIt = ({ series }: PlanMarket): boolean => series === one.series
  const planned = (plan ? legsOf(plan, DEFAULT_SERIES) : []).find(
    ({ rule, markets }) => hashOf(rule) === one.hash && markets.some(isIt)
  )
  const running = status?.legs?.find(
    ({ strategy, markets }) => strategy === one.hash && markets.some(isIt)
  )
  const market = (planned ?? running)?.markets.find(isIt) ?? {
    series: one.series,
    share: 1,
  }
  const told = !one.isRunning
    ? null
    : status?.legs
      ? (running ?? null)
      : // A run of one rule trades it with the whole stake.
        { markets: [market], edge: status?.edge }
  const isRunning = one.isRunning && runningStatus(reading) !== null
  return {
    hash: one.hash,
    series: one.series,
    rule: planned?.rule ?? null,
    bot: {
      ...{ id: bot.id, name: bot.name, side: bot.side, isRunning },
      // Commands that cannot be read are told as "off", and the run goes on all the same.
      isOn: isRunning
        ? true
        : isPlanUnknown(reading)
          ? null
          : reading.permission.ok,
      stake: benchStakeOf(market, told),
      report: reportOf(reading),
    },
  }
}

/** A bot that nobody gave a strategy reads as having the default one, which its first start would take. It has no leg until it is on. */
const hasPlanOrRun = (reading: BotReading): boolean =>
  reading.control.plan !== null ||
  reading.permission.ok ||
  lastRunOf(reading) !== null

const problemsOf = (bot: ListedBot, reading: BotReading): string[] => [
  // `readEverything` says it of the two bots from before the list.
  ...(isPlanUnknown(reading) && !isOldBot(bot.id)
    ? [
        `The commands of the bot "${bot.name}" could not be read, so it is not known what it trades.`,
      ]
    : []),
  ...(reading.statusUnreachable
    ? [
        `What the bot "${bot.name}" reports could not be read, so it is not known whether it trades now and with what stake.`,
      ]
    : []),
]

export async function readBotsOnLegs(
  tools: BotTools
): Promise<{ found: BotOnLeg[]; unread: BenchSource[]; problems: string[] }> {
  // Null for a damaged list as well, so the two are one.
  const list = await readBotList(tools.store, tools.viewer).catch(
    (error: unknown) => {
      logError("reading the list of bots for the bench", error)
      return null
    }
  )
  const bots = await Promise.all(
    inUse(list?.bots ?? OLD_BOTS).map(async (bot) => ({
      bot,
      reading: await readOne(tools, bot),
    }))
  )
  return {
    found: bots
      .filter(({ reading }) => hasPlanOrRun(reading))
      .flatMap(({ bot, reading }) =>
        onDutyOf(reading, lastRunOf(reading)).map((one) =>
          botOnLeg(bot, reading, one)
        )
      ),
    unread: list
      ? bots.flatMap(({ bot: { side }, reading }) =>
          isPlanUnknown(reading) || reading.statusUnreachable
            ? [`${side}_bots` as const]
            : []
        )
      : ["real_bots", "paper_bots"],
    problems: [
      ...(list ? [] : [LIST_PROBLEM]),
      ...bots.flatMap(({ bot, reading }) => problemsOf(bot, reading)),
    ],
  }
}
