/** The summary of the bots in the words and units that an agent reads. */
import type { OpenProfit } from "@ktrader/core/records/open-profit"

import type {
  BotsSummary,
  Made,
  SideSummary,
} from "../../app/api/bots/summary/summary"

import { at, inDollars } from "./plain"

const plainMade = (made: Made | null) =>
  made && {
    todayDollars: inDollars(made.today),
    last7DaysDollars: inDollars(made.week),
    allTimeDollars: inDollars(made.all),
  }

const plainOpen = ({ trades, unpriced, pnl }: OpenProfit) => ({
  ...{ trades, withoutAPrice: unpriced },
  ifSoldNowDollars: inDollars(pnl),
})

const plainSide = ({ bots, trading, made, open }: SideSummary) => ({
  ...{ bots, trading, made: plainMade(made), open: plainOpen(open) },
})

export const plainSummary = ({ now, sides, bots, problems }: BotsSummary) => ({
  time: at(now),
  ...{ realMoney: plainSide(sides.real), paper: plainSide(sides.paper) },
  bots: bots.map(({ id, name, side, word, trouble, made, open }) => ({
    ...{ bot: id, name, money: side, state: word, needsALook: trouble },
    ...{ made: plainMade(made), open: plainOpen(open) },
  })),
  problems,
})
