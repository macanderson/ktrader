/**
 * What the check of the books found, in words: for the panel of the Bot page
 * (`components/views/bot-books.tsx`), the trade record and the agent. The job that
 * compares is `packages/live/src/jobs/books.ts`, the math `core/records/books-check`.
 */
import type {
  BooksAgreement,
  BooksDay,
  BooksDifference,
  CashCheck,
  DifferenceKind,
} from "@ktrader/core/records/books-check"
import { isCashOff } from "@ktrader/core/records/books-check"
import { PRICE_ONE } from "@ktrader/core/units"
import { cents, dayOfYear, dollars } from "@ktrader/ui/lib/format"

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
export function dayWords({ differences, more, waiting }: BooksDay): string {
  const found = differences.length + more
  return [
    found === 0
      ? "Both sides agree"
      : counted(found, "difference", "differences"),
    ...(waiting === 0
      ? []
      : [`${counted(waiting, "result", "results")} still missing`]),
  ].join(", ")
}

export const KIND_WORDS: Record<DifferenceKind, string> = {
  contracts: "Contracts that filled",
  value: "What they traded for",
  fee: "Fee",
  payout: "Payout",
  result: "Result",
}

/** One side of a difference. */
export function amountWords(
  kind: DifferenceKind,
  amount: number | null
): string {
  switch (kind) {
    case "contracts":
      return amount === null
        ? "None"
        : `${contractWords(Math.abs(amount))} of ${amount < 0 ? "NO" : "YES"}`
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
      return amount === null ? "None" : dollars(amount)
  }
}

/** Where a difference is, when no single order or market is off by a cent. */
export const ALL_TOGETHER = "All of the day together"

export const orderWords = ({ orderId }: BooksDifference): string | null =>
  orderId === null ? null : `Order ${orderId}`

export const cashWords = (cash: CashCheck): string =>
  isCashOff(cash)
    ? `The cash differs. On ${momentWords(cash.ts)} the bot counted ${dollars(cash.booked)} and the account at Kalshi held ${dollars(cash.kalshi)}.`
    : `The cash is the same on both sides: ${dollars(cash.kalshi)} on ${momentWords(cash.ts)}.`
