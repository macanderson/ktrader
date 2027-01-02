/** The look at some days of a bot in plain numbers, for `bot_review`. */
import type { LookAverage, LookPart } from "@ktrader/core/records/bot-look"
import { REAL_OVER_PAPER } from "@ktrader/core/records/bot-pairs"
import type { Alone, LookPairs } from "@ktrader/core/records/bot-pairs"

import type { PairedArm, Paired } from "@ktrader/core/records/paired"

import type { Look } from "../../app/api/bot/look"
import { strategyName } from "../../app/bot/words"

import { plainGrowth } from "./capture"
import { at, inCents, inContracts, inDollars } from "./plain"
import { plainAgainst } from "./plain-runs"

/** Hundredths of a cent: the edges of favorites are a fraction of one. */
const cents = (value: number): number => inCents(Math.round(value))

/** An amount of money in cents. */
const centsOf = (money: number): number => Math.round(money / 100) / 100

const plainAverage = (one: LookAverage | null) =>
  one && {
    centsAContract: cents(one.average),
    plusOrMinusCents: one.margin === null ? null : cents(one.margin),
    from: one.count,
    momentsOfClose: one.moments,
    days: one.days,
  }

const plainPart = (part: LookPart) => ({
  orders: part.orders,
  ordersThatBought: part.filled,
  contracts: inContracts(part.contracts),
  paidOverTheOfferSeen: plainAverage(part.overSeen),
  gainAfter3Minutes: plainAverage(part.gain3m),
  thatGainWithoutFilledInPrices: plainAverage(part.gain3mBothSides),
  priceAfter3Minutes: {
    bothSidesQuoted: part.priceAfter.both_sides,
    emptySideFilledIn: part.priceAfter.empty_side_filled_in,
    emptySideLeftOut: part.priceAfter.empty_side_left_out,
    marketHadClosed: part.priceAfter.market_closed,
    notSeen: part.priceAfter.not_seen,
  },
  waitingForATest: part.waiting,
  madeAfterFees: part.made && {
    centsAContract: cents(part.made.average),
    plusOrMinusCents: cents(part.made.margin),
    trades: part.made.trades,
    days: part.made.days,
  },
  madeDollars: inDollars(part.pnl),
})

const plainAlone = ({ trades, contracts, open, pnl }: Alone) => ({
  trades,
  contracts: inContracts(contracts),
  withoutResultYet: open,
  madeDollars: inDollars(pnl),
})

const inShare = (share: number | null): number | null =>
  share === null ? null : Math.round(share * 1_000) / 10

const plainPairs = (pairs: LookPairs) => ({
  paidMoreThanTheOther: plainAverage(pairs.over),
  paidMoreWithFees: plainAverage(pairs.overWithFee),
  atMostCents: REAL_OVER_PAPER / 100,
  isWithin: pairs.isWithin,
  bothTookAtOnce: plainAverage(pairs.kinds.bothTook),
  bothWaited: plainAverage(pairs.kinds.bothWaited),
  someTookAndSomeWaited: plainAverage(pairs.kinds.other),
  waitedPercentOfContracts: {
    thisBot: inShare(pairs.waited.first),
    theOther: inShare(pairs.waited.other),
  },
  onlyThisBotMade: plainAlone(pairs.onlyFirst),
  onlyTheOtherMade: plainAlone(pairs.onlyOther),
  // Not rounded: whoever reads several weeks as one adds these up.
  pairsByDay: pairs.days.map(({ sum, ...day }) => ({
    ...day,
    sumOfCents: sum / 100,
  })),
})

const plainArm = (arm: PairedArm) => ({
  windowsWithAnOrder: arm.asked,
  windowsBought: arm.bought,
  orders: arm.orders,
  contractsAskedFor: inContracts(arm.contractsAsked),
  contractsBought: inContracts(arm.contracts),
  paidCentsAContract: arm.price === null ? null : cents(arm.price),
  stakeDollarsAWindow: arm.stake === null ? null : inDollars(arm.stake),
  feesDollars: inDollars(arm.fees),
  madeDollars: inDollars(arm.net),
  largestFallDollars: inDollars(arm.fall),
})

/** A window more is worth cents at most, so to a hundredth of one. */
const plainWindows = (one: Paired) => ({
  windows: one.windows,
  momentsOfClose: one.moments,
  withoutResultYet: one.waiting,
  bothBought: one.both,
  onlyThisBotBought: {
    windows: one.onlyFast.windows,
    madeDollars: inDollars(one.onlyFast.net),
  },
  onlyTheOtherBought: {
    windows: one.onlySlow.windows,
    madeDollars: inDollars(one.onlySlow.net),
  },
  thisBot: plainArm(one.fast),
  theOther: plainArm(one.slow),
  madeMoreThanTheOther: one.difference && {
    centsAWindow: centsOf(one.difference.average),
    plusOrMinusCents: centsOf(one.difference.margin),
    atLeastCents: centsOf(one.difference.atLeast),
    luckDoesAsWellPercent: inPercentOfLuck(one.difference.luck),
    scatterCentsOfAWindow: centsOf(one.difference.spread),
  },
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
  windows,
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
  ...(pairs && { against: plainPairs(pairs) }),
  ...(windows && { windowByWindow: plainWindows(windows) }),
})
