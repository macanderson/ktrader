/**
 * Whose trades the trades of a run are. A run trades one rule or a set of them, and
 * the id of every order names the strategy of the set that sent it. Here each
 * strategy of a set stands as a run of its own, so `results.ts` and `compare.ts`
 * put every trade under the rule that made it.
 */
import type { BotPlan } from "../bot"
import { botOfRun } from "../bots/run-id"
import type { RunMode } from "../orders"
import { legsOf } from "../plan-legs"
import { joinClosed } from "../records/bot-trades"
import type { TradeTally } from "../records/bot-trades"
import type { StrategyRun } from "./results"

type RunTally = TradeTally & { runId: string }

/** The fills that one strategy of a run made on one market. `leg` is null for a run of one rule, and for a sale that a run made of everything at once. */
export type LegTally = RunTally & { leg: string | null }

/** How a strategy of a run is named where a run can stand: "mabc/eth". A run's own id has no slash. */
export const legRunId = (runId: string, leg: string | null): string =>
  leg === null ? runId : `${runId}/${leg}`

/** The run and the strategy that `legRunId` made a name of. */
export function runAndLeg(name: string): { runId: string; leg: string | null } {
  const at = name.lastIndexOf("/")
  return at < 0
    ? { runId: name, leg: null }
    : { runId: name.slice(0, at), leg: name.slice(at + 1) }
}

/** What goes with `part` of `whole` contracts, rounded down. In two steps, so that no number gets too large to be exact. */
const shareOf = (total: number, part: number, whole: number): number =>
  Math.floor(total / whole) * part +
  Math.floor(((total % whole) * part) / whole)

/** A sale takes contracts of YES from those who hold them, or contracts of NO, by buying YES back. */
const SALES = [
  {
    qty: "noQty",
    value: "noValue",
    held: ({ yesQty, noQty }: TradeTally) => yesQty - noQty,
  },
  {
    qty: "yesQty",
    value: "yesValue",
    held: ({ yesQty, noQty }: TradeTally) => noQty - yesQty,
  },
] as const

/** Whose money a run traded. The demo exchange and the bot on paper are one bot and two accounts. */
const accountOf = (run: { id: string; mode: RunMode }): string =>
  `${run.mode} ${botOfRun(run)}`

const NONE = { yesQty: 0, yesValue: 0, noQty: 0, noValue: 0 }

/**
 * What `holders` made on a market once a sale of all they hold is shared out among
 * them: to each in turn up to what it holds, at the price of the sale and with its
 * part of the fee. What the sale took beyond that was nobody's: a trade by hand.
 */
function soldFor(sale: RunTally, holders: readonly RunTally[]): RunTally[] {
  const after = holders.map((one) => ({ ...one }))
  for (const { qty, value, held } of SALES) {
    const left = {
      qty: sale[qty],
      value: sale[value],
      fees: shareOf(sale.fees, sale[qty], sale.yesQty + sale.noQty),
    }
    for (const one of after) {
      const part = Math.min(left.qty, held(one))
      if (part <= 0) continue
      const paid = shareOf(left.value, part, left.qty)
      const fees = shareOf(left.fees, part, left.qty)
      one[qty] += part
      one[value] += paid
      one.closed = joinClosed(one.closed, {
        ...NONE,
        [qty]: part,
        [value]: paid,
      })
      one.fees += fees
      one.ts = Math.max(one.ts, sale.ts)
      left.qty -= part
      left.value -= paid
      left.fees -= fees
    }
  }
  return after
}

/**
 * Every strategy that the runs traded as a run of its own, named by `legRunId`, and
 * the trades of each. A run of one rule is its strategy, and keeps every trade.
 *
 * When a run of several strategies is stopped, one order sells what the account
 * holds on a market. It names no strategy, so it is shared out the way the bot's own
 * books do that: to the strategies of the run in the order of the set, each with
 * what this run bought before what an earlier one did, and then to whoever else
 * held something there in a run of the same bot and mode: an order sells nothing
 * of another account. A trade of a strategy that the set does not have, or of a
 * run that is not in the list, is left out.
 */
export function legRuns(
  planned: readonly {
    id: string
    mode: RunMode
    plan: BotPlan
    startedTs: number
  }[],
  tallies: readonly LegTally[]
): { runs: (StrategyRun & { account: string })[]; tallies: RunTally[] } {
  const known = new Map(
    planned.map(({ id, mode, plan, startedTs }) => [
      id,
      {
        account: accountOf({ id, mode }),
        isSet: plan.kind === "set",
        legs: legsOf(plan, {}).map((leg) => leg.id),
        startedTs,
      },
    ])
  )
  const markets = new Map<string, RunTally[]>()
  const sales: {
    sale: RunTally
    order: (string | null)[]
    from: number
    account: string
  }[] = []
  for (const { leg, ...tally } of tallies) {
    const run = known.get(tally.runId)
    if (run === undefined) continue
    // Whatever the ids of its orders look like, a run of one rule has one strategy.
    const own = run.isSet ? leg : null
    if (run.isSet && own === null)
      sales.push({
        ...{ sale: tally, order: run.legs },
        ...{ from: run.startedTs, account: run.account },
      })
    else if (run.legs.includes(own))
      markets.set(tally.ticker, [
        ...(markets.get(tally.ticker) ?? []),
        { ...tally, runId: legRunId(tally.runId, own) },
      ])
  }
  for (const { sale, order, from, account } of sales.sort(
    (a, b) => a.sale.ts - b.sale.ts
  )) {
    const onMarket = (markets.get(sale.ticker) ?? []).map((tally) => {
      const { runId, leg } = runAndLeg(tally.runId)
      const at = order.indexOf(leg)
      return {
        tally,
        place: at < 0 ? order.length : at,
        isOwn: runId === sale.runId,
        // Not another account's, and a later run had bought nothing yet when this one was stopped.
        canHold:
          known.get(runId)?.account === account &&
          (known.get(runId)?.startedTs ?? 0) <= from,
      }
    })
    const holders = onMarket
      .filter(({ canHold }) => canHold)
      .sort(
        (a, b) =>
          a.place - b.place ||
          Number(b.isOwn) - Number(a.isOwn) ||
          (a.tally.runId < b.tally.runId ? -1 : 1)
      )
    markets.set(sale.ticker, [
      ...onMarket.filter(({ canHold }) => !canHold).map(({ tally }) => tally),
      ...soldFor(
        sale,
        holders.map(({ tally }) => tally)
      ),
    ])
  }
  return {
    runs: planned.flatMap(({ id, mode, plan, startedTs }) =>
      legsOf(plan, {}).map(({ id: leg, rule }) => ({
        id: legRunId(id, leg),
        rule,
        startedTs,
        account: accountOf({ id, mode }),
      }))
    ),
    tallies: [...markets.values()].flat(),
  }
}
