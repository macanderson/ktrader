import {
  DIRECTION_TEXT,
  DirectionMark,
  type Direction,
} from "@ktrader/ui/kit/direction"
import type { MarketKind, Plan, Side } from "@ktrader/ui/lib/contract"
import { cents, odds } from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"
import { sideName, sideWord } from "@ktrader/ui/lib/words"

const directionOfSide = (side: Side): Direction =>
  side === "yes" ? "up" : "down"

function noteOn(plan: Plan | null, kind: MarketKind): string {
  if (!plan) return "ktrader has no odds for this contract yet."
  const { finish, side, buyUpTo, sellFrom, proven } = plan
  if (buyUpTo === null && sellFrom === null)
    return "The prices to buy and sell at need fresh odds and a fresh price from Kalshi."
  if (!proven)
    return "Results have not backed these odds yet, so this is not a call. The buy price allows for that."
  if (side !== finish)
    return `A result of ${sideName(kind, finish)} is more likely, but ${sideName(kind, side)} costs less than its chance is worth.`
  return "Selling at that price pays more than waiting for the result. Both prices move with the odds."
}

/**
 * What ktrader would do with a contract, call or no call: how it thinks the
 * contract ends, the most to pay for a side, and the price to get out at.
 */
export function PlanStrip({
  kind,
  plan,
  className,
}: {
  kind: MarketKind
  /** Null while ktrader has no odds. */
  plan: Plan | null
  className?: string
}) {
  // As on the buttons, which open the same side on Kalshi.
  const side = plan && sideWord(plan.side)
  return (
    <div className={cn("rounded-xl border bg-card px-4 py-3.5", className)}>
      <dl className="grid grid-cols-[auto_auto_auto] justify-between gap-x-3">
        <Step
          label="Likely finish"
          value={
            plan && (
              <span
                className={cn(
                  "flex items-center gap-1.5 capitalize",
                  DIRECTION_TEXT[directionOfSide(plan.finish)]
                )}
              >
                <DirectionMark direction={directionOfSide(plan.finish)} />
                {sideName(kind, plan.finish)}
              </span>
            )
          }
          detail={plan && `${odds(plan.finishOdds)} likely`}
        />
        <Step
          label={side ? `Buy ${side} at` : "Buy at"}
          value={plan?.buyUpTo == null ? null : cents(plan.buyUpTo)}
          detail={plan?.buyUpTo == null ? null : "or less"}
        />
        <Step
          label={side ? `Sell ${side} at` : "Sell at"}
          value={
            plan?.sellFrom != null
              ? cents(plan.sellFrom)
              : plan?.buyUpTo != null
                ? "Hold"
                : null
          }
          detail={
            plan?.sellFrom != null
              ? "or more"
              : plan?.buyUpTo != null
                ? "to the result"
                : null
          }
        />
      </dl>
      {/* Room for two lines, so that what is below stays where it is. */}
      <p className="mt-2.5 min-h-[2lh] text-ui text-muted-foreground">
        {noteOn(plan, kind)}
      </p>
    </div>
  )
}

function Step({
  label,
  value,
  detail,
}: {
  label: string
  value: React.ReactNode
  detail: string | null
}) {
  return (
    <div className="min-w-0">
      <dt className="eyebrow whitespace-nowrap text-muted-foreground">
        {label}
      </dt>
      <dd className="mt-1 whitespace-nowrap">
        <span className="block text-xl leading-tight display">
          {value ?? (
            <>
              <span aria-hidden="true">–</span>
              <span className="sr-only">not available</span>
            </>
          )}
        </span>
        <span className="block text-xs text-muted-foreground">
          {detail ?? "\u00a0"}
        </span>
      </dd>
    </div>
  )
}
