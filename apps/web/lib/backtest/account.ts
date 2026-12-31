/**
 * The money of a run as it is typed on the Backtest page: what the account starts
 * with, how a trade is sized, whether the stakes follow the measured edge, and the
 * largest order. The ways to size a trade, the measured edge, and their names are
 * the bot's own, so a test and the bot mean the same.
 */
import type { AccountSettings } from "@ktrader/core"
import { DEFAULT_ACCOUNT } from "@ktrader/core/account"
import { DEFAULT_EDGE } from "@ktrader/core/edge-track"
import { edgeFollowing, followsEdge } from "@ktrader/core/money"
import type { MoneySizing } from "@ktrader/core/money"
import { contractsText } from "@ktrader/core/orders"
import {
  DOLLAR,
  MOST_CASH,
  MOST_QTY,
  qtyFromContracts,
  qtyToContracts,
} from "@ktrader/core/units"
import { dollars } from "@ktrader/ui/lib/format"

export type SizingKind = MoneySizing["kind"]

/** What the fields hold. Null for one that is empty, NaN for one that holds no number. */
export interface AccountDraft {
  /** In dollars. */
  start: number | null
  sizing: SizingKind
  /** What was typed for each way to size, so that a look at another one loses nothing. */
  amounts: Record<SizingKind, number | null>
  /** In contracts, to the hundredth. Null for no bound. */
  mostContracts: number | null
  /**
   * Whether a stake by the edge follows the edge that the trades of the run brought
   * in, and the two numbers of that. No other size follows it, so there they wait.
   */
  follows: boolean
  priorOrders: number | null
  halfLifeDays: number | null
}

const A_CENT = DOLLAR / 100

/** What the fields say when another way to size is picked for the first time. */
const FIRST_AMOUNTS: Record<SizingKind, number> = {
  kelly: 50,
  percent: 5,
  dollars: 5,
  contracts: 10,
}

/** The number of a sizing as it is typed: percent, dollars or contracts. */
function amountOf(sizing: MoneySizing): number {
  switch (sizing.kind) {
    case "kelly":
      return Math.round(sizing.fraction * 10_000) / 100
    case "percent":
      return sizing.percent
    case "dollars":
      return sizing.dollars / DOLLAR
    case "contracts":
      return sizing.contracts
  }
}

function sizingOf(kind: SizingKind, amount: number): MoneySizing {
  switch (kind) {
    case "kelly":
      return { kind, fraction: amount / 100 }
    case "percent":
      return { kind, percent: amount }
    case "dollars":
      return { kind, dollars: inCents(amount) }
    case "contracts":
      return { kind, contracts: amount }
  }
}

/** Dollars as typed, as whole cents of an account. */
const inCents = (typed: number): number => Math.round(typed * 100) * A_CENT

/** These settings as the form shows them. */
export const accountDraft = ({
  start,
  money,
  mostContracts,
}: AccountSettings): AccountDraft => ({
  start: start / DOLLAR,
  sizing: money.sizing.kind,
  amounts: { ...FIRST_AMOUNTS, [money.sizing.kind]: amountOf(money.sizing) },
  mostContracts,
  ...edgeFollowing(money),
})

/** What the form opens with: a hundred dollars, and half of the Kelly stake that follows the measured edge. */
export const FIRST_ACCOUNT: AccountDraft = accountDraft(DEFAULT_ACCOUNT)

const NO_NUMBER = "Enter a number."

const numberOr = (typed: number | null, other: number): number =>
  typed === null || Number.isNaN(typed) ? other : typed

function dollarsProblem(amount: number | null): string | null {
  if (amount === null || Number.isNaN(amount)) return NO_NUMBER
  if (inCents(amount) <= 0) return "Enter at least $0.01."
  return inCents(amount) > MOST_CASH
    ? `Enter at most ${dollars(MOST_CASH)}.`
    : null
}

/** The largest order, to the hundredth of a contract. Empty is an answer here: no bound. */
function largestProblem(contracts: number | null): string | null {
  if (contracts === null) return null
  if (Number.isNaN(contracts)) return NO_NUMBER
  const qty = qtyFromContracts(contracts)
  if (!(qty >= 1)) return `Enter at least ${contractsText(1)}.`
  return qty > MOST_QTY ? `Enter at most ${contractsText(MOST_QTY)}.` : null
}

const countProblem =
  (least: 0 | 1) =>
  (amount: number | null): string | null => {
    if (amount === null) return NO_NUMBER
    return Number.isSafeInteger(amount) && amount >= least
      ? null
      : `Enter a whole number, ${least} or more.`
  }

/** A share of the Kelly stake: any share above nothing. More than 100% bets more than the whole stake. */
function kellyProblem(amount: number | null): string | null {
  if (amount === null) return NO_NUMBER
  return amount > 0 && Number.isFinite(amount) ? null : "Enter more than 0%."
}

/** A share of the account in each trade. No trade can cost more than the account holds. */
function shareProblem(amount: number | null): string | null {
  if (amount === null) return NO_NUMBER
  return amount > 0 && amount <= 100
    ? null
    : "Enter more than 0% and up to 100%."
}

const AMOUNT_PROBLEMS: Record<
  SizingKind,
  (amount: number | null) => string | null
> = {
  kelly: kellyProblem,
  percent: shareProblem,
  dollars: dollarsProblem,
  // Whole ones: every bot reads this number with `isCount` (packages/db/src/check.ts).
  contracts: countProblem(1),
}

export interface AccountProblems {
  start: string | null
  amount: string | null
  mostContracts: string | null
  priorOrders: string | null
  halfLifeDays: string | null
}

export type CheckedAccount =
  | { ok: true; account: AccountSettings }
  | { ok: false; problems: AccountProblems }

/** The form as settings for the engine, or what is wrong with each field that is wrong. */
export function checkAccount({
  start,
  sizing,
  amounts,
  mostContracts,
  follows,
  priorOrders,
  halfLifeDays,
}: AccountDraft): CheckedAccount {
  const amount = amounts[sizing]
  /** Whether anything goes by the two numbers of the measured edge. */
  const isFollowing = sizing === "kelly" && follows
  const problems: AccountProblems = {
    start: dollarsProblem(start),
    amount: AMOUNT_PROBLEMS[sizing](amount),
    mostContracts: largestProblem(mostContracts),
    priorOrders: isFollowing ? countProblem(0)(priorOrders) : null,
    halfLifeDays: isFollowing ? countProblem(1)(halfLifeDays) : null,
  }
  if (
    start === null ||
    amount === null ||
    Object.values(problems).some((problem) => problem !== null)
  )
    return { ok: false, problems }
  return {
    ok: true,
    account: {
      start: inCents(start),
      money: {
        ...DEFAULT_ACCOUNT.money,
        sizing: sizingOf(sizing, amount),
        edge: {
          follows,
          // Without a number only where nothing goes by it.
          priorOrders: numberOr(priorOrders, DEFAULT_EDGE.priorOrders),
          halfLifeDays: numberOr(halfLifeDays, DEFAULT_EDGE.halfLifeDays),
        },
      },
      mostContracts:
        mostContracts === null
          ? null
          : qtyToContracts(qtyFromContracts(mostContracts)),
    },
  }
}

/** Whether the stakes of both follow the measured edge alike. Where neither follows it, its numbers play no part. */
function sameFollowing(
  a: AccountSettings["money"],
  b: AccountSettings["money"]
): boolean {
  if (followsEdge(a) !== followsEdge(b)) return false
  const [one, other] = [edgeFollowing(a), edgeFollowing(b)]
  return (
    !followsEdge(a) ||
    (one.priorOrders === other.priorOrders &&
      one.halfLifeDays === other.halfLifeDays)
  )
}

/** Whether a rule would make the same money with both. */
export const sameAccount = (a: AccountSettings, b: AccountSettings): boolean =>
  a.start === b.start &&
  a.mostContracts === b.mostContracts &&
  a.money.minTrade === b.money.minTrade &&
  a.money.maxTrade === b.money.maxTrade &&
  a.money.sizing.kind === b.money.sizing.kind &&
  amountOf(a.money.sizing) === amountOf(b.money.sizing) &&
  sameFollowing(a.money, b.money)
