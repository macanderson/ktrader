/** The words of the bench of strategies (`/lab/bench`). */
import type { BenchNeed } from "@ktrader/core/bench/leg-state"
import type { BenchState } from "@ktrader/core/bench/states"
import { CENT } from "@ktrader/core/units"
import { cents, decimal, signedCents } from "@ktrader/ui/lib/format"

import { dayAndTime } from "@/lib/records"
import type { BenchBotTold, BenchMade } from "@/server/capabilities/bench"
import type {
  BenchMoveTold,
  BenchSinceTold,
} from "@/server/capabilities/bench-moves"

export const NOT_KNOWN = "Not known"

export const BENCH_STATE_WORDS: Readonly<
  Record<BenchState, { name: string; means: string }>
> = {
  live: { name: "Live", means: "A bot with real money that is on trades it." },
  resting: {
    name: "Resting",
    means:
      "A bot with real money has it, and its results took its stake below a tenth of a whole one.",
  },
  ready: {
    name: "Ready",
    means: "The judge said yes, and no bot with real money trades it yet.",
  },
  candidate: {
    name: "Candidate",
    means:
      "It is on the list of the judge. Only contracts that open after it was written down count.",
  },
  paper: { name: "On paper", means: "A paper bot has it." },
  retired: { name: "Retired", means: "It was given up, and no bot trades it." },
  idle: { name: "On no bot", means: "None of the others." },
}

/** A count above the list. Null: something that it rests on could not be read. */
export const countWords = (count: number | null): string =>
  count === null ? "Not known yet" : count.toLocaleString("en-US")

/** "Luck alone: about 1": how many would stand above zero if none had an edge (`benchLuck`, a rough number). */
export const luckWords = (byLuck: number): string => {
  const about = Number(byLuck.toFixed(1))
  return `Luck alone: ${
    byLuck === 0
      ? "none"
      : about === 0
        ? "fewer than 0.1"
        : `about ${about.toLocaleString("en-US")}`
  }`
}

const count = (value: number, one: string, many: string): string =>
  `${value.toLocaleString("en-US")} ${value === 1 ? one : many}`

/** "+1.20¢ a contract". What is not known is said, and is never a zero. */
export const madeWords = ({ centsAContractAfterFees }: BenchMade): string =>
  `${signedCents(centsAContractAfterFees * CENT, 2)} a contract`

export const marginWords = ({ plusOrMinusCents }: BenchMade): string =>
  plusOrMinusCents === null
    ? "One day cannot say how sure that is"
    : `Give or take ${cents(plusOrMinusCents * CENT, 2)}`

export const tradesWords = ({ trades, days }: BenchMade): string =>
  `${count(trades, "trade", "trades")} on ${count(days, "day", "days")}`

export const paceWords = (tradesADay: number | null): string =>
  tradesADay === null
    ? "Trades a day not known"
    : `About ${decimal(tradesADay, tradesADay < 10 ? 1 : 0)} trades a day`

/** "Evidence for the judge: 2.5 of 80", with three figures: what a trial needs differs by powers of ten. */
export const needWords = ({ text, have, want }: BenchNeed): string => {
  const figures = (amount: number): string =>
    Number(amount.toPrecision(3)).toLocaleString("en-US")
  return have === null
    ? `${text}: not known, needs ${figures(want)}`
    : `${text}: ${figures(have)} of ${figures(want)}`
}

/** For what nobody can say yet: "3 things that are not known yet". */
export const openNeedsWords = (things: number): string =>
  things === 1
    ? "1 thing that is not known yet"
    : `${things.toString()} things that are not known yet`

const MONEY_WORDS = { real: "real money", paper: "paper" } as const

/** "Heron, real money: 35% of a whole stake". The two oldest bots are called after their money, so it is not said twice. */
export const botWords = ({
  name,
  money,
  isOn,
  stakePercent,
  note,
}: BenchBotTold): string => {
  const isSaid = name.toLowerCase() === MONEY_WORDS[money]
  const on =
    isOn === null ? "not known whether it is on, " : isOn ? "" : "off, "
  const stake =
    stakePercent === null
      ? "stake not known"
      : `${stakePercent.toString()}% of a whole stake`
  return `${name}${isSaid ? "" : `, ${MONEY_WORDS[money]}`}: ${on}${stake}${note === null ? "" : `. ${note}`}`
}

/** When the log has it, in New York: "Jan 2, 3:35 AM". */
export const loggedWords = (iso: string): string => dayAndTime(Date.parse(iso))

/** "Since Jan 2, 3:35 AM". The first row of a strategy is no move, so it says no more than where it was seen. Null for one on no kind of contract. */
export const sinceWords = ({
  since,
  whyNoSince,
}: BenchSinceTold): string | null =>
  since !== null
    ? `${since.isFirstSeen ? "Seen here first" : "Since"} ${loggedWords(since.at)}`
    : whyNoSince === null
      ? null
      : "Not known since when"

/** "Candidate, then ready", and "Seen first: on paper" for one that the log knew nothing of before. */
export const moveWords = ({
  from,
  to,
}: Pick<BenchMoveTold, "from" | "to">): string => {
  const now = BENCH_STATE_WORDS[to].name.toLowerCase()
  return from === null
    ? `Seen first: ${now}`
    : `${BENCH_STATE_WORDS[from].name}, then ${now}`
}

/**
 * What the sentence of a move does not say: "Evidence for the judge: 50 of 40" beside the yes of
 * the judge. Null for every other move. That of a candidate on trial has both numbers in its
 * sentence, and one that waits for the judge has no evidence yet.
 */
export const moveEvidenceWords = ({
  to,
  numbers: { wealth, needs },
}: Pick<BenchMoveTold, "to" | "numbers">): string | null =>
  to !== "ready" || wealth === undefined || needs === undefined
    ? null
    : needWords({ text: "Evidence for the judge", have: wealth, want: needs })
