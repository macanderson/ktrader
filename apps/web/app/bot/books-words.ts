/**
 * What the check of the books found, in words: for the panel of the Bot page
 * (`components/views/bot-books.tsx`) and the agent. The job that
 * compares is `packages/live/src/jobs/books.ts`, the math `core/records/books-check`.
 */
import type {
  BooksAgreement,
  BooksDay,
  BooksDifference,
  CashCheck,
  DifferenceKind,
} from "@ktrader/core/records/books-check"
import { cashOnBothSides, isCashOff } from "@ktrader/core/records/books-check"
import { PRICE_ONE } from "@ktrader/core/units"
import { cents, dayOfYear, dollars } from "@ktrader/ui/lib/format"

import { tickerName } from "@/lib/records"

import type { BotSide } from "./side"
import { contractWords, momentWords } from "./words"

/** "Dec 29" for "2026-12-29", a day of New York. */
export const bookDay = (day: string): string =>
  // Noon in London is the same day in New York.
  dayOfYear(Date.parse(`${day}T12:00:00Z`))

const NOT_THE_SAME: Record<BotSide, string> = {
  real: "the account at Kalshi",
  paper: "the results that Kalshi published",
}
/** The most days that a sentence names. */
const MOST_NAMED = 5

/** Up to which day Kalshi agrees, and which days differ. Null while no day was compared. */
export function agreementWords(
  agreement: BooksAgreement | null,
  side: BotSide
): string | null {
  if (!agreement) return null
  const { through, except } = agreement
  const older = except.length - MOST_NAMED
  const names = except.slice(-MOST_NAMED).map(bookDay)
  if (older > 0) names.push(`${older.toLocaleString("en-US")} older days`)
  const last = names.pop()
  return [
    through === null
      ? "No day agrees with Kalshi yet."
      : `These books agree with ${NOT_THE_SAME[side]} up to ${bookDay(through)}.`,
    ...(last === undefined
      ? []
      : [
          names.length === 0
            ? `${last} differs.`
            : `${names.join(", ")} and ${last} differ.`,
        ]),
  ].join(" ")
}

const counted = (n: number, one: string, many: string): string =>
  `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`

/** What was found on one day. */
export function dayWords({
  differences,
  more,
  waiting,
  runs,
  unfollowed,
}: BooksDay): string {
  const found = differences.length + more
  return [
    found === 0
      ? "Both sides agree"
      : counted(found, "difference", "differences"),
    ...(waiting === 0
      ? []
      : [`${counted(waiting, "result", "results")} still missing`]),
    // The trade record has no result of these, so only the profit shows what the bot went by.
    ...(unfollowed === 0
      ? []
      : [
          `${counted(unfollowed, "market", "markets")} ${runs === 0 ? "not checked" : "checked by the profit alone"}`,
        ]),
  ].join(", ")
}

export const KIND_WORDS: Record<DifferenceKind, string> = {
  contracts: "Contracts that filled",
  value: "What they traded for",
  fee: "Fee",
  payout: "Payout",
  result: "Result",
  profit: "Profit of the run on this day",
}

/** One side of a difference. */
export function amountWords(
  kind: DifferenceKind,
  amount: number | null
): string {
  switch (kind) {
    case "contracts":
      return amount === null ? "None" : contractWords(amount)
    case "result":
      return amount === null
        ? "No result"
        : amount === PRICE_ONE
          ? "YES"
          : amount === 0
            ? "NO"
            : cents(amount)
    case "value":
    case "fee":
    case "payout":
    case "profit":
      return amount === null ? "None" : dollars(amount)
  }
}

/** Where a difference is. */
export function whereWords({ ticker, kind }: BooksDifference): string {
  if (ticker !== null) return tickerName(ticker)
  return kind === "profit"
    ? "One of several markets"
    : // No single order or market is off by a cent.
      "All of the day together"
}

/** The order or the run that a difference is about. */
export function orderWords({ orderId, runId }: BooksDifference): string | null {
  if (orderId !== null) return `Order ${orderId}`
  return runId === undefined ? null : `Run ${runId}`
}

/** Names an amount of cash only when it is all of the account, and the difference otherwise. */
export function cashWords(check: CashCheck): string {
  const { ts, booked, kalshi, part } = check
  const all = cashOnBothSides(check)
  const when = momentWords(ts)
  if (!isCashOff(check))
    return `The cash is the same on both sides${all ? `: ${dollars(all.kalshi)}` : ""} on ${when}.`
  if (all)
    return `The cash differs. On ${when} the bot counted ${dollars(all.booked)} and the account at Kalshi held ${dollars(all.kalshi)}.`
  const more = booked > kalshi ? "more" : "less"
  return `The cash differs. On ${when} the bot counted ${dollars(Math.abs(booked - kalshi))} ${more} than ${part ? "its part of " : ""}the account at Kalshi held.`
}
