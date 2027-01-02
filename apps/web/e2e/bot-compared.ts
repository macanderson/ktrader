/**
 * Bots that have traded for 24 days, for the scene "compared": one that is clear of its margin,
 * one that loses for sure, one that makes the trades of the main paper bot, one that is new, and
 * one that was put away. Every number is made up.
 */
import { bot, type Sample } from "./bot-many"

const DAYS = 24
const A_DAY = 8

/** Wins of each day out of eight, over and over. */
const winning =
  (...wins: readonly number[]) =>
  (trade: number): boolean =>
    // 3 has no divisor with 8, so the wins of a day are spread over it.
    ((trade % A_DAY) * 3) % A_DAY <
    (wins[Math.floor(trade / A_DAY) % wins.length] ?? 0)

const long = (
  series: string,
  contracts: number,
  won: (trade: number) => boolean
): Omit<Sample, "bot"> => ({
  ...{ strategy: "learned-odds@13", isOn: true, price: 5_000 },
  ...{ series, contracts },
  runs: [{ hoursAgo: DAYS * 24, hours: DAYS * 24, trades: DAYS * A_DAY, won }],
})

const BOTS: readonly Sample[] = [
  {
    bot: bot("real", "real", "Real money", { share: 10_000 }),
    ...long("KXETH15M", 12, winning(5, 3, 6, 4, 5)),
  },
  {
    bot: bot("paper", "paper", "Paper"),
    ...long("KXBTC15M", 20, winning(4, 5, 3, 6, 4, 5)),
  },
  {
    bot: bot("b00001", "paper", "Same trades"),
    ...long("KXBTC15M", 40, () => false),
  },
  {
    bot: bot("b00002", "paper", "Just begun"),
    ...long("KXSOL15M", 20, () => true),
    runs: [{ hoursAgo: 20, hours: 20, trades: 6, won: () => true }],
  },
  {
    bot: bot("b00003", "paper", "Leaks"),
    ...long("KXDOGE15M", 10, winning(2, 3, 1, 2)),
  },
  {
    bot: bot("b00004", "paper", "Steady"),
    ...long("KXXRP15M", 20, winning(6, 7, 5, 6, 6)),
  },
  {
    bot: bot("b00005", "paper", "Given up"),
    ...long("KXSOL15M", 10, () => false),
    isOn: false,
    runs: [{ hoursAgo: 400, hours: 20, trades: 9, won: () => false }],
  },
]

export const COMPARED = { bots: BOTS, away: "b00005" }
