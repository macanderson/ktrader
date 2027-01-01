/**
 * How much higher than its run length the line of each gap sign lies (`DaySignRule.leanFactor`).
 *
 * The gap of a day leans on the gap of the day before, in some series more than in others.
 * On such days a plain sign rings by mistake more often than its run length says. Each
 * number here is the smallest power of two with which made-up days keep the promise that
 * lean on the day before as the series does. The private plan of the watch has the rule
 * that picks it and the measured leans (macanderson/ktrader-data, `notes/shepherd/PLAN.md`,
 * section 17). They follow from Kalshi's prices, so they do not belong in this file.
 *
 * What the numbers do not do: keep the promise of the real series. The gap also follows a
 * level that moves over weeks while nothing is wrong, and a window can hold one kind of day
 * only. On the made-up days that fit what was measured of that, the numbers here are too
 * low, and no higher one that was tried keeps the promise and still sees half of the
 * falls, with one exception: at the choice with the most false alarms a higher factor was
 * found for two of the series. It was not taken, because that choice would then ring later
 * than those with fewer false alarms (sections 18.8 and 18.9 there). So whoever tells of a
 * gap sign says that it can ring by mistake more often than its number: `watchNews` and
 * the capability `watch_read` do. The test of the sign, by its false alarms, judges it.
 *
 * No number here may follow what a sign has seen since. A sign keeps its evidence when
 * its factor changes with the owner's choice: only the line moves.
 */

/** Once in at most so many years a sign may ring by mistake: the columns of `FACTORS`. */
const YEARS = [1, 2, 4, 8, 12, 60] as const

type Row = readonly [number, number, number, number, number, number]

const BITCOIN: Row = [2, 4, 8, 16, 32, 64]
const NONE: Row = [1, 1, 1, 1, 1, 1]

/** By `Coin.id`. */
const FACTORS: Readonly<Record<string, Row>> = {
  BTC: BITCOIN,
  ETH: NONE,
  SOL: NONE,
  XRP: [1, 1, 1, 2, 2, 4],
}

/** Above so many years for one sign nobody has counted, not even on days that lean on the day before only. */
export const LEAN_COUNTED_YEARS = 60

/**
 * The factor of a coin's 15-minute series. A coin whose lean nobody has measured gets the
 * highest row. Between two columns the higher one holds.
 *
 * @param years Once in so many years the sign may ring by mistake.
 */
export function leanFactorOf(coin: string, years: number): number {
  const row = (Object.hasOwn(FACTORS, coin) && FACTORS[coin]) || BITCOIN
  const column = YEARS.findIndex((most) => years <= most)
  return row[column === -1 ? YEARS.length - 1 : column] ?? 1
}
