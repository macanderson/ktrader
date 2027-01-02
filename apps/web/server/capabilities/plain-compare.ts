/** All bots side by side in the words and units that an agent reads, and what one run did. */
import type { Activity } from "@ktrader/core/records/activity"
import type { Alike, ComparedRun } from "@ktrader/core/records/bot-compare"
import { FEWEST_SHARED_DAYS } from "@ktrader/core/search/together"

import {
  type ComparedBot,
  type ComparedBots,
  MARGIN_WORDS,
  STANDING_WORDS,
} from "../../app/bots/compare"

import { at, inCents, inContracts, inDollars, inPercent } from "./plain"

const hundredths = (value: number): number => Math.round(value * 100) / 100

/** Four numbers that are easily taken for each other. Null when the bot did not count this run. */
export const plainActivity = ({
  checked,
  cheap,
  orders,
  contracts,
}: Activity) => ({
  minutesChecked: checked,
  minutesCheapEnough: cheap,
  ordersSent: orders,
  contractsBought: inContracts(contracts),
})

const plainAlike = (alike: Alike) =>
  alike.kind === "main"
    ? "This is the main paper bot."
    : alike.kind === "too_early"
      ? {
          verdict: STANDING_WORDS.too_early,
          daysOnWhichBothTraded: alike.days,
          daysNeeded: FEWEST_SHARED_DAYS,
        }
      : {
          correlationOfTheDays: hundredths(alike.value),
          from: hundredths(alike.low),
          to: hundredths(alike.high),
          daysOnWhichBothTraded: alike.days,
        }

const plainResult = ({
  settled,
  open,
  days,
  each,
  growth,
  fall,
  alike,
}: ComparedRun) => ({
  growthPercentADay: inPercent(growth),
  tradesOver: settled,
  tradesOpen: open,
  daysWithATrade: days,
  forOneContract: each && {
    madeCents: inCents(Math.round(each.net)),
    marginCents: each.margin === null ? null : inCents(Math.round(each.margin)),
  },
  deepestFall: {
    percentOfTheAccount: inPercent(fall.share),
    dollars: inDollars(fall.money),
  },
  alikeWithTheMainPaperBot: plainAlike(alike),
})

const plainCompared = (one: ComparedBot) => ({
  bot: one.bot.id,
  name: one.bot.name,
  money: one.bot.side,
  verdict: STANDING_WORDS[one.standing],
  ...(one.result && {
    runStarted: at(one.startedTs),
    ...plainResult(one.result),
    ...plainActivity(one.did),
  }),
})

export const plainComparedBots = ({
  now,
  tries,
  bots,
  leftOut,
  problem,
}: ComparedBots) => ({
  time: at(now),
  howToReadAVerdict: MARGIN_WORDS,
  botsThatTheMarginsAreFor: tries,
  paperBotsLeftOut: leftOut,
  problem,
  bots: bots.map(plainCompared),
})
