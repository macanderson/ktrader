import {
  DIRECTION_TEXT,
  DirectionMark,
  type Direction,
} from "@ktrader/ui/kit/direction"
import type {
  Confidence,
  MarketKind,
  Plan,
  Side,
} from "@ktrader/ui/lib/contract"
import { cents, odds, oddsValue, percent } from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"
import { sideName, sideWord } from "@ktrader/ui/lib/words"

const directionOfSide = (side: Side): Direction =>
  side === "yes" ? "up" : "down"

function noteOn(
  plan: Plan | null,
  kind: MarketKind,
  block: string | null
): string {
  if (!plan) return "ktrader has no odds for this contract yet."
  const { finish, side, edge, buyUpTo, sellFrom, proven, basis } = plan
  if (basis.confidence === "against")
    return "No price to buy or sell at, because past results speak against these odds."
  if (buyUpTo === null && sellFrom === null)
    return "The prices to buy and sell at need fresh odds and a fresh price from Kalshi."
  if (block !== null)
    return "The card above says why this is no moment to buy. The price to sell at still stands."
  if (!proven)
    return "Not proven, so this is not a call. The buy price allows for that."
  if (side !== finish && !(edge !== null && edge > 0))
    return "Too close to even to call. The pick stays until the odds have clearly moved."
  if (side !== finish)
    return `A result of ${sideName(kind, finish)} is more likely, but ${sideName(kind, side)} costs less than its chance is worth.`
  return "Selling at that price pays more than waiting for the result. Both prices move with the odds."
}

const CONFIDENCE: Record<Confidence, string> = {
  against: "Results speak against it",
  unproven: "Not proven",
  unknown: "Not known right now",
  margin: "Within the margin of error",
  backed: "Backed by results",
}

/** "62–64%", or "63%" when both ends read the same. */
const range = (low: number, high: number): string =>
  oddsValue(low) === oddsValue(high)
    ? odds(low)
    : `${oddsValue(low)}–${odds(high)}`

/** How often a pick with these odds is wrong, if the odds are right. */
function missesOf(finishOdds: number): string {
  const misses = Math.round((1 - finishOdds) * 100)
  return misses < 1 ? "fewer than 1" : `about ${misses}`
}

/** What the confidence rests on, in at most three lines on a phone. */
function reasonFor({ finishOdds, basis }: Plan): string {
  const { confidence, low, high } = basis
  if (confidence === "against")
    return "At this point of a contract ktrader's odds have done worse than Kalshi's price. Results decide this anew every night."
  if (confidence === "unproven")
    return "Past results give ktrader's odds no weight against Kalshi's price. How often a pick like this is right is not known."
  if (low === null || high === null)
    return "This needs fresh odds and a fresh price from Kalshi."
  const wrong = `At these odds ${missesOf(finishOdds)} in 100 picks are wrong.`
  return confidence === "margin"
    ? `Likely ${range(low, high)}. Kalshi's odds are inside that range, so the difference may be luck. ${wrong}`
    : `Likely ${range(low, high)}, and past results back the difference from Kalshi. ${wrong}`
}

/**
 * What ktrader would do with a contract, call or no call: how it thinks the
 * contract ends, the most to pay for a side, and the price to get out at. Below
 * that, where the odds come from and how far they can be relied on.
 */
export function PlanStrip({
  kind,
  plan,
  block,
  className,
}: {
  kind: MarketKind
  /** Null while ktrader has no odds. */
  plan: Plan | null
  /** Takes the place of the price to buy at while no trade is allowed. */
  block: string | null
  className?: string
}) {
  // As on the buttons, which open the same side on Kalshi.
  const side = plan && sideWord(plan.side)
  const buyUpTo = plan?.buyUpTo == null ? null : cents(plan.buyUpTo)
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
                  // No colour until results back it, as on the card above.
                  plan.proven && DIRECTION_TEXT[directionOfSide(plan.finish)]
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
          value={
            block === null ? (
              buyUpTo
            ) : (
              <span className="font-sans text-ui font-medium tracking-normal">
                {block}
              </span>
            )
          }
          detail={block === null ? buyUpTo && "or less" : "not now"}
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
        {noteOn(plan, kind, block)}
      </p>
      <Sureness kind={kind} plan={plan} />
    </div>
  )
}

function Sureness({ kind, plan }: { kind: MarketKind; plan: Plan | null }) {
  const basis = plan?.basis
  const says = (chance: number | null | undefined) =>
    chance == null ? null : odds(chance)
  const finish = plan && `for ${sideName(kind, plan.finish)}`
  return (
    <div className="mt-3 border-t pt-3">
      <p className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span className="eyebrow text-muted-foreground">Confidence</span>
        <span className="text-ui font-semibold">
          {basis ? CONFIDENCE[basis.confidence] : "No odds yet"}
        </span>
      </p>
      <dl className="mt-2.5 grid grid-cols-[auto_auto_auto] justify-between gap-x-3">
        <Step
          label="ktrader says"
          value={says(basis?.ktrader)}
          detail={finish}
        />
        <Step label="Kalshi says" value={says(basis?.kalshi)} detail={finish} />
        <Step
          label="Our weight"
          value={basis && basis.kalshi !== null ? percent(basis.weight) : null}
          detail="from results"
        />
      </dl>
      {/* Room for the longest reason: three lines on a phone, two on a wide card. */}
      <p className="mt-2.5 min-h-[3lh] text-ui text-muted-foreground @md/call:min-h-[2lh]">
        {plan ? reasonFor(plan) : null}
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
