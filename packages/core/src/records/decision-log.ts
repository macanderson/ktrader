/**
 * What a rule with a pace of its own saw when it sent or canceled an order: the event that
 * started the look, the top of the whole book, the newest trades, the age of each, the odds,
 * and what the rule remembered. It is enough to make the same decision again with the same
 * code: `replayDecision`. Only looks that send or cancel something are kept. One that does
 * nothing leaves no trace, because there are many a second.
 *
 * The bot keeps them beside its turns (`packages/db/src/bot-turns.ts`).
 */
import type { LiveMarket, MarketView } from "../engine"
import type { Print } from "../market"
import type { Rule } from "../rule"
import { stepRule } from "../sim/rule-engine"
import type { RuleState } from "../sim/rule-engine"
import type { Micros, Price, Qty } from "../units"

/** Price steps of each side of the book that are kept, the best first. */
const LEVELS_KEPT = 10
const PRINTS_KEPT = 10

type Levels = readonly (readonly [Price, Qty])[]

/** What the live feed had brought, cut to what is near the price. */
interface SavedMarket extends Pick<LiveMarket, "ages" | "arePrintsWhole"> {
  /** Null while the book was not known. */
  book: { ts: number; bids: Levels; asks: Levels } | null
  prints: readonly Pick<Print, "ts" | "price" | "qty" | "taker">[]
}

/** The prices of before that a rule can ask for, by how many seconds ago. */
type SavedPast = Record<
  string,
  { mid: number | null; index: number | null; bigNet: Micros | null }
>

export interface SavedDecision {
  ts: number
  runId: string
  /** The strategy of a run of several. Null for a run with one. */
  leg: string | null
  clientId: string
  kind: "buy" | "sell" | "cancel"
  reason: string
  /** The event that the look answered, and how long before the look it came. Null when nothing was heard. */
  trigger: { type: string; agoMs: number } | null
  view: Omit<MarketView, "past" | "live" | "basis">
  past: SavedPast
  live: SavedMarket | null
  state: RuleState
  /** The limit of the order on the YES scale, and how many contracts it was for. Null for a cancel. */
  price: Price | null
  qty: Qty | null
}

export type DecisionMade = Pick<
  SavedDecision,
  | "runId"
  | "leg"
  | "clientId"
  | "kind"
  | "reason"
  | "trigger"
  | "state"
  | "price"
  | "qty"
>

const levelsOf = (
  levels: readonly { price: Price; qty: Qty }[]
): (readonly [Price, Qty])[] =>
  levels.slice(0, LEVELS_KEPT).map(({ price, qty }) => [price, qty] as const)

export function savedDecision(
  rule: Rule,
  seen: MarketView,
  made: DecisionMade
): SavedDecision {
  const { past, live, ...view } = seen
  // It stands in the record of the prediction (`prediction-row.ts`), and no rule reads it.
  delete view.basis
  const { entry } = rule
  const moments = [0, ...("seconds" in entry ? [entry.seconds] : [])]
  return {
    ts: view.ts,
    ...made,
    view,
    past: Object.fromEntries(
      moments.map((ago) => [
        String(ago),
        {
          mid: past.mid(ago),
          index: past.index(ago),
          bigNet: past.bigNet(ago),
        },
      ])
    ),
    live: live
      ? {
          ages: live.ages,
          arePrintsWhole: live.arePrintsWhole,
          book: live.book && {
            ts: live.book.ts,
            bids: levelsOf(live.book.bids),
            asks: levelsOf(live.book.asks),
          },
          prints: live.prints
            .slice(-PRINTS_KEPT)
            .map(({ ts, price, qty, taker }) => ({ ts, price, qty, taker })),
        }
      : null,
  }
}

/** The market as the rule saw it. */
export function viewOfDecision({
  view,
  past,
  live,
}: SavedDecision): MarketView {
  const { ticker } = view.spec
  const sides = (levels: Levels) =>
    levels.map(([price, qty]) => ({ price, qty }))
  return {
    ...view,
    past: {
      mid: (ago) => past[ago]?.mid ?? null,
      index: (ago) => past[ago]?.index ?? null,
      bigNet: (ago) => past[ago]?.bigNet ?? null,
    },
    ...(live && {
      live: {
        ages: live.ages,
        arePrintsWhole: live.arePrintsWhole,
        book: live.book && {
          ...{ ticker, ts: live.book.ts },
          ...{ bids: sides(live.book.bids), asks: sides(live.book.asks) },
        },
        prints: live.prints.map((print, n) => ({
          ...print,
          ...{ id: `${ticker}-${n}`, ticker, block: false },
        })),
      },
    }),
  }
}

/** What the rule does in that moment, by the code that runs now. The size comes from the order: it rested on the whole account. */
export const replayDecision = (
  rule: Rule,
  decision: SavedDecision
): ReturnType<typeof stepRule> =>
  stepRule(rule, decision.state, viewOfDecision(decision), () =>
    Math.abs(decision.qty ?? 0)
  )
