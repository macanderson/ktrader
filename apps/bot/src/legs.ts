/**
 * One bot, several strategies side by side: the small, pure steps that the
 * trader takes for each of them. A strategy of a run is a leg, and `plan-legs.ts`
 * in `@ktrader/core` says what that is.
 *
 * All legs trade one account, and the exchange keeps one position for each
 * market. So the trader keeps what each leg bought there by itself, as a part: a
 * rule may only see, and sell, what it bought.
 */
import type { Fill, Micros, Order, OrderRequest, Position } from "@ktrader/core"
import { legIdOf, legsOf, orderPrefix } from "@ktrader/core/plan-legs"
import type { DefaultSeries, TradedLeg } from "@ktrader/core/plan-legs"
import { flatPosition } from "@ktrader/core/risk/account"
import type { SavedRun } from "@ktrader/db"

import { shareFill, shareResult } from "./books"
import type { RunGain, Shares } from "./books"

type LegRun = Pick<SavedRun, "id" | "legs">

/** What a run trades: its strategies, or its one rule on the series that are named for it. */
export const legsOfRun = (
  { rule, counted, legs }: Pick<SavedRun, "rule" | "counted" | "legs">,
  defaults: DefaultSeries
): readonly TradedLeg[] =>
  legs ?? legsOf({ kind: "rule", rule, counted, checksum: null }, defaults)

/** The leg of a run that sent an order. Null for a run of one rule, and for an order that no leg of the run sent. */
export function legOfOrder(
  { id, legs }: LegRun,
  { clientId, ticker }: Pick<Order, "clientId" | "ticker">
): string | null {
  if (legs === undefined) return null
  const leg = legIdOf(clientId, id, ticker)
  return leg !== null && legs.some((one) => one.id === leg) ? leg : null
}

/**
 * What each leg of a run holds on each market, by market and then by
 * `orderPrefix(run, leg)`: a position made of the fills of its own orders alone,
 * the way `Shares` are kept for each run. Only runs of several strategies have
 * parts. A market is taken out once its result is counted.
 */
export type Parts = Shares

/** What a leg made, after fees, and the fees in that. By the leg's id. */
export type LegGains = Readonly<Record<string, { pnl: Micros; fees: Micros }>>

/** What one leg holds on a market. */
export const partOf = (
  parts: Parts,
  runId: string,
  leg: string,
  ticker: string
): Position => parts[ticker]?.[orderPrefix(runId, leg)] ?? flatPosition(ticker)

/** The gains with one more. */
export function withGain(
  gains: LegGains | undefined,
  leg: string,
  { pnl, fees }: Pick<RunGain, "pnl" | "fees">
): LegGains {
  const before = gains?.[leg] ?? { pnl: 0, fees: 0 }
  return {
    ...gains,
    [leg]: { pnl: before.pnl + pnl, fees: before.fees + fees },
  }
}

/** What the trader books for the legs of a run: the parts as they are now, and what each leg gained. */
export interface PartsBooked {
  parts: Parts
  gains: { leg: string; pnl: Micros; fees: Micros }[]
}

/**
 * Counts a fill of a run that trades several strategies to the leg that sent
 * its order. A sale that the run made for all of them at once, after a stop, is
 * shared out among the legs that hold that side, in the order of the run's legs.
 *
 * @param result The market's, when that is booked already.
 */
export function partFill(
  parts: Parts,
  run: LegRun,
  fill: Fill,
  result: "yes" | "no" | undefined
): PartsBooked {
  const { legs } = run
  if (legs === undefined) return { parts, gains: [] }
  const own = legOfOrder(run, fill)
  if (own !== null) {
    const { shares, gain } = shareFill(
      parts,
      orderPrefix(run.id, own),
      fill,
      result
    )
    return { parts: shares, gains: [{ ...gain, leg: own }] }
  }
  let booked: PartsBooked = { parts, gains: [] }
  let left = fill.qty
  let feeLeft = fill.fee
  const holders = legs.filter(({ id }) => {
    const { qty } = partOf(parts, run.id, id, fill.ticker)
    return fill.book === "ask" ? qty > 0 : qty < 0
  })
  holders.forEach(({ id }, index) => {
    const held = Math.abs(partOf(parts, run.id, id, fill.ticker).qty)
    const qty = Math.min(left, held)
    if (qty === 0) return
    // The last one takes what rounding left of the fee.
    const isLast = index === holders.length - 1 || qty === left
    const fee = isLast ? feeLeft : Math.round((fill.fee * qty) / fill.qty)
    left -= qty
    feeLeft -= fee
    const { shares, gain } = shareFill(
      booked.parts,
      orderPrefix(run.id, id),
      { ...fill, qty, fee },
      result
    )
    booked = {
      parts: shares,
      gains: [...booked.gains, { ...gain, leg: id }],
    }
  })
  return booked
}

/** Counts the result of a market to every leg that traded there, of whichever run. */
export function partResult(
  parts: Parts,
  ticker: string,
  result: "yes" | "no"
): {
  parts: Parts
  gains: (PartsBooked["gains"][number] & { runId: string })[]
} {
  const { shares, gains } = shareResult(parts, ticker, result)
  return {
    parts: shares,
    gains: gains.map(({ runId: key, pnl, fees }) => {
      // A run's id has no dash, and neither has a leg's.
      const dash = key.lastIndexOf("-")
      return { runId: key.slice(0, dash), leg: key.slice(dash + 1), pnl, fees }
    }),
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const isPosition = (value: unknown): value is Position =>
  isRecord(value) &&
  typeof value.ticker === "string" &&
  ["qty", "cost", "realized", "fees"].every((key) =>
    Number.isSafeInteger(value[key])
  )

/**
 * The parts as they were saved, on the markets that still wait for a result.
 * A bot from before sets does not keep them. What a part says is never sold
 * blindly: a sale is cut to what the account holds, so a part that an older bot
 * left behind can do no more than keep a leg from buying again.
 */
export function partsOf(shares: Shares, value: unknown): Parts {
  if (!isRecord(value)) return {}
  return Object.fromEntries(
    Object.entries(value).flatMap(([ticker, byLeg]) =>
      shares[ticker] !== undefined &&
      isRecord(byLeg) &&
      Object.values(byLeg).every(isPosition)
        ? [[ticker, byLeg as Record<string, Position>] as const]
        : []
    )
  )
}

/** The gains of the legs as they were saved. What cannot be read is left out. */
export function gainsOf(value: unknown): LegGains | undefined {
  if (!isRecord(value)) return undefined
  return Object.fromEntries(
    Object.entries(value).flatMap(([leg, gain]) =>
      isRecord(gain) &&
      Number.isSafeInteger(gain.pnl) &&
      Number.isSafeInteger(gain.fees)
        ? [[leg, { pnl: gain.pnl as number, fees: gain.fees as number }]]
        : []
    )
  )
}

/** The orders of a market that a leg sees: its own. A run of one rule sees every order there, as it always did. */
export const ordersOfLeg = (
  orders: readonly Order[],
  run: LegRun,
  leg: string | null,
  ticker: string
): Order[] =>
  orders.filter(
    (one) =>
      one.ticker === ticker && (leg === null || legOfOrder(run, one) === leg)
  )

/**
 * How much of a leg's sale the account can make. The exchange keeps one position
 * for each market, so where another leg holds the other side there is less to
 * sell than the leg bought, or nothing. A sale never opens a position: what does
 * not go stays until the result, and the leg gets the result of what it bought.
 *
 * @param held What the account holds on the market, in contracts of YES.
 * @param orders Every open order of the account.
 */
export function sellable(
  { ticker, book, qty, reduceOnly, clientId }: OrderRequest,
  held: number,
  orders: readonly Order[]
): number {
  const onSide = book === "ask" ? held : -held
  // An order that can only close is cut by the exchange itself. One that waits could open what others already sell.
  const offered = reduceOnly
    ? 0
    : orders
        .filter(
          (one) =>
            one.ticker === ticker &&
            one.book === book &&
            one.clientId !== clientId
        )
        .reduce((sum, one) => sum + one.qty - one.filledQty, 0)
  return Math.max(0, Math.min(qty, onSide - offered))
}
