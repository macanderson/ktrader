/** The look at some days of a bot in plain numbers, for `bot_review`. */
import type { LookAverage, LookPart } from "@ktrader/core/records/bot-look"
import { REAL_OVER_PAPER } from "@ktrader/core/records/bot-pairs"

import type { Look } from "../../app/api/bot/look"
import { strategyName } from "../../app/bot/words"

import { plainGrowth } from "./capture"
import { at, inCents, inContracts, inDollars } from "./plain"
import { plainAgainst } from "./plain-runs"

/** Hundredths of a cent: the edges of favorites are a fraction of one. */
const cents = (value: number): number => inCents(Math.round(value))

const plainAverage = (one: LookAverage | null) =>
  one && {
    centsAContract: cents(one.average),
    plusOrMinusCents: one.margin === null ? null : cents(one.margin),
    from: one.count,
    momentsOfClose: one.moments,
  }

const plainPart = (part: LookPart) => ({
  orders: part.orders,
  ordersThatBought: part.filled,
  contracts: inContracts(part.contracts),
  paidOverTheOfferSeen: plainAverage(part.overSeen),
  gainAfter3Minutes: plainAverage(part.gain3m),
  withoutAPriceAfter3Minutes: part.withoutPriceAfter,
  waitingForATest: part.waiting,
  madeAfterFees: part.made && {
    centsAContract: cents(part.made.average),
    plusOrMinusCents: cents(part.made.margin),
    trades: part.made.trades,
    days: part.made.days,
  },
  madeDollars: inDollars(part.pnl),
})

/** Never as zero: a chance that small is said as what it is at most. */
const inPercentOfLuck = (chance: number | null): number | null =>
  chance === null ? null : Math.max(0.01, Math.round(chance * 10_000) / 100)

export const plainLook = ({
  from,
  to,
  daysOn,
  growth,
  luck,
  open,
  all,
  favorites,
  strategies,
  days,
  book,
  runs,
  waiting,
  pairs,
}: Look) => ({
  ...{ from, to },
  daysTraded: Math.round(daysOn * 100) / 100,
  growth: plainGrowth(growth),
  luckDoesAsWellPercent: inPercentOfLuck(luck),
  tradesWithoutResultYet: open,
  all: plainPart(all),
  favoritesFrom70Cents: plainPart(favorites),
  strategies: strategies.map(({ hash, ...part }) => ({
    strategy: strategyName(hash),
    ...plainPart(part),
  })),
  days,
  takenAtOnce: book && {
    contracts: inContracts(book.taken),
    onOfferAtTheSignal: inContracts(book.onOffer),
  },
  runs: runs.map(({ id, fromTs, toTs, tests }) => ({
    ...{ run: id, from: at(fromTs), to: at(toTs) },
    againstTheTests: plainAgainst(tests),
  })),
  noPriceAfterASignalOf: waiting,
  ...(pairs && {
    against: {
      paidMoreThanTheOther: plainAverage(pairs.over),
      atMostCents: REAL_OVER_PAPER / 100,
      isWithin: pairs.isWithin,
      tradesOnlyThisBotMade: pairs.onlyFirst,
      tradesOnlyTheOtherMade: pairs.onlyOther,
    },
  }),
})
