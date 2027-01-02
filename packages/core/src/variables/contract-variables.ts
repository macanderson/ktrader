/**
 * The variables of what a contract says of itself, and of the index against its strike: what it is, where its strike
 * stands, how far the index is from paying, how far it may still go, and how much of the average that it settles on is
 * fixed already.
 *
 * Nobody states the age of the facts: none of these is made. `whileOpen` says why most are null outside the contract's
 * own time.
 */
import { CONTRACT } from "../units"
import type { MarketFacts } from "./events"
import { swingOf, swingReads } from "./index-variables"
import type { ReadsFrom } from "./look-back"
import type { Variable } from "./registry"
import type { VariableSettings } from "./settings"
import type { View } from "./view"

const SECOND = 1_000
const DAY_SECONDS = 86_400

/**
 * The facts from the open to the close, and null before and after. The seconds of a market are only worked out again and
 * again in that time (`freshOf` in `seconds.ts`): a number that moves with the clock or the index would stand still
 * outside of it, and look like news.
 */
export function whileOpen(view: View, age: number): MarketFacts | null {
  const facts = view.facts(age)
  const now = view.now()
  return facts && now >= facts.openTs && now <= facts.closeTs ? facts : null
}

/** The nearest edge of the numbers that pay YES, and on which side of it they lie. Null for a contract without a strike. */
function edgeNear(
  { floorStrike, capStrike }: MarketFacts,
  value: number
): { edge: number; side: 1 | -1 } | null {
  if (floorStrike === null)
    return capStrike === null ? null : { edge: capStrike, side: -1 }
  const isFloor =
    capStrike === null ||
    Math.abs(value - floorStrike) <= Math.abs(value - capStrike)
  return isFloor
    ? { edge: floorStrike, side: 1 }
    : { edge: capStrike, side: -1 }
}

/** The average that a contract settles on, as far as it is known at one second. */
interface Average {
  /** How many readings it has. */
  all: number
  /** Those whose time has come, and those of them that nobody has. */
  due: number
  missing: number
  /** The sum of those that are known. */
  sum: number
  /** From the newest reading that can be known to the close. */
  secondsLeft: number
}

/** One reading a second, and the last at the close (`pricing/settlement.ts`). */
function averageOf(view: View, facts: MarketFacts, age: number): Average {
  const all = facts.averageSeconds
  const firstAgo = view.secondsSince(facts.closeTs - (all - 1) * SECOND)
  const due = Math.max(0, Math.min(all, Math.floor(firstAgo - age) + 1))
  const readings =
    due === 0 ? [] : view.indexPath(firstAgo, firstAgo - due + 1, 1)
  const known = readings.filter((one) => one !== null)
  return {
    all,
    due,
    missing: due - known.length,
    sum: known.reduce((sum, one) => sum + one, 0),
    secondsLeft: Math.max(0, age - view.secondsSince(facts.closeTs)),
  }
}

/** Where the average ends when the index stands still from now on. A reading that is missing counts as the index now. */
const expectedEnd = ({ all, due, missing, sum }: Average, now: number) =>
  (sum + (all - due + missing) * now) / all

/**
 * How many seconds of free movement the average still has, as a variance: a move of a second shifts every reading after
 * it. For a minute's average an hour ahead that is about the time to the close less two thirds of the minute.
 */
export function secondsOfMovement(all: number, secondsLeft: number): number {
  const open = Math.min(all, secondsLeft)
  const inside = (open * (open + 1) * (2 * open + 1)) / 6
  return ((secondsLeft - open) * open * open + inside) / (all * all)
}

/** One standard deviation of the settled number, as a share of the index, by the swing of a span. */
function swingToClose(
  view: View,
  average: Average,
  span: number,
  age: number
): number | null {
  const swing = swingOf(view, span, age)
  return swing === null
    ? null
    : swing *
        Math.sqrt(
          secondsOfMovement(average.all, Math.floor(average.secondsLeft))
        )
}

const flag = (is: boolean): number => (is ? 1 : 0)

export function contractOf({
  ageSeconds,
  indexSpansSeconds = [],
}: VariableSettings): Variable[] {
  const age = ageSeconds.facts
  if (age === undefined) return []
  const base = { version: 1, of: "market", unit: "itself" } as const

  const fact = (
    name: string,
    rawUnit: string,
    meaning: string,
    read: (facts: MarketFacts) => number | null
  ): Variable => ({
    ...base,
    name,
    rawUnit,
    meaning,
    inputs: { facts: age },
    raw(view) {
      const facts = view.facts(age)
      return facts && read(facts)
    },
  })
  const isKind = (kind: MarketFacts["kind"], what: string) =>
    fact(
      `is_${kind}`,
      "1 or 0",
      `1 when the contract pays ${what}, otherwise 0.`,
      (facts) => flag(facts.kind === kind)
    )

  /** Those that need the index too, from the open to the close. */
  const against = (
    name: string,
    rawUnit: string,
    meaning: string,
    read: (view: View, facts: MarketFacts, now: number) => number | null,
    index: ReadsFrom = {}
  ): Variable => ({
    ...base,
    name,
    rawUnit,
    meaning: `${meaning} Null without a fresh reading of its index or a strike that it needs, and outside the contract's own time.`,
    inputs: { facts: age, index: ageSeconds.index, clock: 0 },
    readsFrom: { index },
    raw(view) {
      const facts = whileOpen(view, age)
      const now = facts && view.index(ageSeconds.index)
      return facts && now !== null ? read(view, facts, now) : null
    },
  })
  /** The readings of the average that the contract settles on, those that are missing left out. */
  const OF_AVERAGE = { since: "average", withHoles: true } as const
  const EDGE =
    "The edge is the strike, for a range the nearer one. Above zero the contract would pay YES."

  return [
    isKind("updown", "when the price is up at the end"),
    isKind("above", "above or below one strike"),
    isKind("range", "between two strikes"),
    fact(
      "floor_strike",
      "$",
      "The strike that the number has to be above. Null without one.",
      ({ floorStrike }) => floorStrike
    ),
    fact(
      "cap_strike",
      "$",
      "The strike that the number has to stay below. Null without one.",
      ({ capStrike }) => capStrike
    ),
    fact(
      "tie_pays_yes",
      "1 or 0",
      "1 when a number exactly at the lower strike pays YES, otherwise 0. Null without one.",
      ({ floorStrike, floorInclusive }) =>
        floorStrike === null ? null : flag(floorInclusive)
    ),
    fact(
      "settles_on_average_of",
      "readings",
      "Over how many readings, one a second, the settled number is averaged. 1: the reading at the close alone. Null for a contract that settles on no official index.",
      ({ index, averageSeconds }) => (index === null ? null : averageSeconds)
    ),
    fact(
      "settled_decimals",
      "decimals",
      "How many decimals the settled number is rounded to.",
      ({ decimals }) => decimals
    ),
    fact(
      "contract_length",
      "seconds",
      "From the open to the close.",
      ({ openTs, closeTs }) => (closeTs - openTs) / SECOND
    ),
    fact(
      "strikes_in_event",
      "contracts",
      "How many contracts the event has. More than one: a ladder.",
      ({ eventStrikes }) => eventStrikes && eventStrikes.length
    ),
    fact(
      "strike_rank",
      "rank",
      "Where the strike stands among those of its event: 1 is the lowest. Null without a strike, and while the others are not known.",
      ({ eventStrikes, floorStrike, capStrike }) => {
        const own = floorStrike ?? capStrike
        return own === null || !eventStrikes?.includes(own)
          ? null
          : 1 + eventStrikes.filter((one) => one < own).length
      }
    ),
    fact(
      "result_before",
      "1 or -1",
      "How the contract ended that closed when this one opened: 1 for YES, -1 for NO. Null until Kalshi has said it.",
      ({ before }) => before && (before === "yes" ? 1 : -1)
    ),
    {
      ...base,
      name: "listed_for",
      rawUnit: "seconds",
      meaning:
        "How long ago Kalshi listed the contract. Null when nobody said, and outside the contract's own time.",
      inputs: { facts: age, clock: 0 },
      raw(view) {
        const listed = whileOpen(view, age)?.listedTs ?? null
        return listed === null ? null : view.secondsSince(listed)
      },
    },
    {
      ...base,
      name: "series_age",
      rawUnit: "days",
      meaning:
        "How long ago the first contract of the series was listed. Null when nobody said, and outside the contract's own time.",
      inputs: { facts: age, clock: 0 },
      raw(view) {
        const since = whileOpen(view, age)?.seriesSinceTs ?? null
        return since === null ? null : view.secondsSince(since) / DAY_SECONDS
      },
    },
    {
      ...base,
      name: "contracts_so_far",
      rawUnit: "contracts",
      meaning:
        "All contracts that traded since the open, without block trades. Null when one of them may be missing, and outside the contract's own time.",
      inputs: { facts: age, trades: ageSeconds.trades, clock: 0 },
      readsFrom: { trades: { since: "open" } },
      raw(view) {
        const facts = whileOpen(view, age)
        const qty = facts && view.qtySince(facts.openTs, ageSeconds.trades)
        return qty === null ? null : qty / CONTRACT
      },
    },
    against(
      "edge_distance",
      "$",
      `How far the index is from the edge, in dollars. ${EDGE}`,
      (_, facts, now) => {
        const near = edgeNear(facts, now)
        return near && near.side * (now - near.edge)
      }
    ),
    against(
      "edge_distance_bps",
      "1/100 % of the index",
      `How far the index is from the edge, as a share of the index. ${EDGE}`,
      (_, facts, now) => {
        const near = edgeNear(facts, now)
        return near && (near.side * (now - near.edge) * 10_000) / now
      }
    ),
    against(
      "average_fixed_share",
      "share",
      "How much of the average that the contract settles on is over: 0 before its first reading, 1 after its last.",
      (view, facts) => {
        const { due, all } = averageOf(view, facts, ageSeconds.index)
        return due / all
      }
    ),
    against(
      "average_missing",
      "readings",
      "How many readings of that average are over and were never heard.",
      (view, facts) => averageOf(view, facts, ageSeconds.index).missing,
      OF_AVERAGE
    ),
    against(
      "average_so_far_bps",
      "1/100 % of the index",
      `How far the average of its readings so far is from the edge. ${EDGE} Null before the first one.`,
      (view, facts, now) => {
        const { sum, due, missing } = averageOf(view, facts, ageSeconds.index)
        if (due === missing) return null
        const average = sum / (due - missing)
        const near = edgeNear(facts, average)
        return near && (near.side * (average - near.edge) * 10_000) / now
      },
      OF_AVERAGE
    ),
    against(
      "average_slack_bps",
      "1/100 % of the index",
      "How far the readings still to come may be on the wrong side of the index as it is now, on average, before the contract changes sides. Below zero: how far they have to move to make it pay YES. Null once the last one is over.",
      (view, facts, now) => {
        const average = averageOf(view, facts, ageSeconds.index)
        const left = average.all - average.due
        const end = expectedEnd(average, now)
        const near = left === 0 ? null : edgeNear(facts, end)
        // What the whole average has to spare, the readings to come carry alone.
        return (
          near &&
          (near.side * (end - near.edge) * average.all * 10_000) / (left * now)
        )
      },
      OF_AVERAGE
    ),
    against(
      "index_move_window_before",
      "share of the index",
      "How far the index moved in the time before the open that is as long as the contract. Null when that is longer ago than the index is remembered.",
      (view, { openTs, closeTs }) => {
        const open = view.secondsSince(openTs)
        const [before, after] = [
          view.index(open + (closeTs - openTs) / SECOND),
          // At the open itself its reading is not there yet.
          open < ageSeconds.index ? null : view.index(open),
        ]
        return before === null || after === null ? null : after / before - 1
      },
      { since: "window_before" }
    ),
    ...indexSpansSeconds.flatMap((span) => [
      against(
        `swing_to_close_${span}s`,
        "share of the index",
        `One standard deviation of the number that the contract settles on, by the swing of the last ${span} s. What is fixed of the average does not move any more.`,
        (view, facts) =>
          swingToClose(
            view,
            averageOf(view, facts, ageSeconds.index),
            span,
            ageSeconds.index
          ),
        swingReads(span, ageSeconds.index)
      ),
      against(
        `edge_distance_moves_${span}s`,
        "standard deviations",
        `How far the average would end from the edge if the index stood still from now on, in multiples of swing_to_close_${span}s. ${EDGE} Null when nothing can move it any more.`,
        (view, facts, now) => {
          const average = averageOf(view, facts, ageSeconds.index)
          const swing = swingToClose(view, average, span, ageSeconds.index)
          const end = expectedEnd(average, now)
          const near = edgeNear(facts, end)
          return near && swing
            ? (near.side * (end - near.edge)) / (swing * now)
            : null
        },
        { ...swingReads(span, ageSeconds.index), ...OF_AVERAGE }
      ),
    ]),
  ]
}
