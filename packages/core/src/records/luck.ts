/**
 * How likely luck alone grows an account as much as a bot's trades did: the contracts are
 * thrown again and again as if each was worth just what it cost with its fees. So a small
 * answer speaks for an edge that is left after fees.
 *
 * Where the log leaves a doubt, it goes to luck:
 *  - The chance of a side is the dearest of what was paid with every fee, what was paid, and the
 *    middle price at the signal (`Thrown.chance`). Without the fee in it a bot that earns just
 *    its fees back would look like one with an edge, the more so the more it trades.
 *  - Contracts that were held at the same time are thrown in two ways, whenever they close: all
 *    on one throw, as coins rise and fall together and so do an hour's level and the quarters of
 *    that hour, and each on its own. One throw makes it likelier that all of them win, and a
 *    throw each that one of several does.
 *  - A trade that was sold early is thrown in two ways: as if it had been held, which scatters
 *    more, and with a fair chance of the price it was sold at. A side bought at 4¢ wins one time
 *    in 25, and is worth 10¢ on the way four times in ten.
 * The answer is the largest of these. None of them is the larger one always: which it is hangs
 * on the price, on how many contracts there are and on how many of them paid.
 *
 * What it cannot know, so that the truth can lie higher:
 *  - It takes every fill as real. On paper fills are assumed.
 *  - Results of contracts that were never held at the same time are thrown apart. Where they
 *    hang together all the same, luck does as well more often.
 *  - It is about one bot and one span. Of several that were looked at, the best one is as good
 *    by luck more often.
 */
import type { Random } from "../math/random"
import { PRICE_ONE } from "../units"
import type { Micros, Qty } from "../units"
import type { Side } from "../market"

/** One purchase as it is thrown. */
export interface Thrown {
  ticker: string
  /** What settles on one number (`eventOf`): its trades are one result of the growth. */
  result: string
  /** When the first of it was bought. */
  fromTs: number
  closeTs: number
  side: Side
  qty: Qty
  /** What it cost, with every fee, that of a sale too. */
  cost: Micros
  /** What was sold of it before the result: the contracts, and what they brought after the fee of the sale. */
  sold?: { qty: Qty; value: Micros; fees: Micros } | null
  /** The chance of its side that luck gets at least, 0 to 1. It gets more where that does not pay `cost` back. */
  chance: number
  /** What the account was worth before the first order on its result. */
  worth: Micros
}

/** What pays `good` when its contract draws below `chance`, and `bad` otherwise. */
interface Bet {
  chance: number
  good: Micros
  bad: Micros
}

/** Every contract of one result with its bets, and what the account was worth before it. */
interface Result {
  worth: Micros
  markets: Bet[][]
}

/** The trades on one contract, all held to its result. */
const heldBet = (trades: readonly Thrown[]): Bet => {
  const made = (end: Side): Micros =>
    trades.reduce(
      (sum, { side, qty, cost }) =>
        sum + (side === end ? qty * PRICE_ONE : 0) - cost,
      0
    )
  const qty = trades.reduce((sum, one) => sum + one.qty, 0)
  const yesChance =
    trades.reduce(
      (sum, one) =>
        sum + one.qty * (one.side === "yes" ? one.chance : 1 - one.chance),
      0
    ) / qty
  const [yes, no] = [made("yes"), made("no")]
  const [good, bad] = [Math.max(yes, no), Math.min(yes, no)]
  // What the better side needs so that the trades make nothing on average, after every fee.
  const even = good > bad ? Math.min(1, Math.max(0, -bad / (good - bad))) : 0
  return {
    chance: Math.max(yes >= no ? yesChance : 1 - yesChance, even),
    ...{ good, bad },
  }
}

/**
 * What was sold of a trade, as a fair bet on the price of the sale. Above the cost the side
 * reaches that price or ends worth nothing. Below the cost it falls to that price or wins.
 */
function soldBet(
  { cost, qty, chance }: Thrown,
  sold: NonNullable<Thrown["sold"]>
): Bet {
  // For one contract, without the fee of the sale: `sale` has that one in it.
  const paid = (cost - sold.fees) / qty
  const sale = sold.value / sold.qty
  const worth = Math.max(paid, chance * PRICE_ONE)
  return sale >= paid
    ? {
        chance: Math.min(1, worth / sale),
        good: (sale - paid) * sold.qty,
        bad: -paid * sold.qty,
      }
    : {
        chance: Math.min(1, (worth - sale) / (PRICE_ONE - sale)),
        good: (PRICE_ONE - paid) * sold.qty,
        bad: (sale - paid) * sold.qty,
      }
}

/** The trades on one contract with their sales: one bet for each, and one for all that was held. */
function exitBets(trades: readonly Thrown[]): Bet[] {
  const bets: Bet[] = []
  const held: Thrown[] = []
  for (const one of trades) {
    const { sold, qty, cost } = one
    if (!sold || sold.qty <= 0) {
      held.push(one)
      continue
    }
    bets.push(soldBet(one, sold))
    const left = qty - sold.qty
    if (left > 0)
      held.push({ ...one, qty: left, cost: ((cost - sold.fees) * left) / qty })
  }
  return held.length === 0 ? bets : [...bets, heldBet(held)]
}

/** Trades that were held at the same time, straight or through others between them. */
function heldTogether(trades: readonly Thrown[]): Thrown[][] {
  const groups: Thrown[][] = []
  let until = -Infinity
  for (const one of [...trades].sort((a, b) => a.fromTs - b.fromTs)) {
    const last = groups.at(-1)
    if (last && one.fromTs < until) last.push(one)
    else groups.push([one])
    until = Math.max(until, one.closeTs)
  }
  return groups
}

function groupBy<T>(list: readonly T[], keyOf: (one: T) => string): T[][] {
  const groups = new Map<string, T[]>()
  for (const one of list) {
    const key = keyOf(one)
    const group = groups.get(key)
    if (group) group.push(one)
    else groups.set(key, [one])
  }
  return [...groups.values()]
}

/**
 * @param log The growth of the bot on these trades, as `Growth.log`.
 * @param throws More give a finer answer: it is never below 1 in `throws` + 1.
 * @returns The chance from 0 to 1, never 0. Null without a trade.
 */
export function luckOf(
  trades: readonly Thrown[],
  log: number,
  random: Pick<Random, "uniform">,
  throws: number
): number | null {
  if (trades.length === 0) return null
  const together = heldTogether(trades)
  const worldOf = (betsOf: (trades: readonly Thrown[]) => Bet[]): Result[][] =>
    together.map((group) =>
      groupBy(group, ({ result }) => result).map((own) => ({
        worth: own[0]?.worth ?? 0,
        markets: groupBy(own, ({ ticker }) => ticker).map(betsOf),
      }))
    )
  const worlds = [worldOf((own) => [heldBet(own)])]
  if (trades.some(({ sold }) => sold)) worlds.push(worldOf(exitBets))
  const canPart = together.some(
    (group) => new Set(group.map(({ ticker }) => ticker)).size > 1
  )
  let luck = 0
  for (const world of worlds)
    for (const apart of canPart ? [false, true] : [false])
      luck = Math.max(luck, shareAsGood(world, apart, log, random, throws))
  return luck
}

/** @param apart Whether each contract gets a throw of its own, and not each group that was held together. */
function shareAsGood(
  world: readonly Result[][],
  apart: boolean,
  log: number,
  random: Pick<Random, "uniform">,
  throws: number
): number {
  let asGood = 0
  for (let n = 0; n < throws; n++) {
    let grown = 0
    for (const results of world) {
      let drawn = random.uniform()
      for (const { worth, markets } of results) {
        let pnl = 0
        for (const bets of markets) {
          if (apart) drawn = random.uniform()
          for (const { chance, good, bad } of bets)
            pnl += drawn < chance ? good : bad
        }
        grown += Math.log(Math.max(0, 1 + pnl / worth))
      }
    }
    // The same throws as the bot's own add up to the same number only about.
    if (grown >= log - 1e-9) asGood++
  }
  return (asGood + 1) / (throws + 1)
}
