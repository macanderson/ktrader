import { OddsMark } from "@ktrader/ui/kit/odds-mark"
import type { Quote, Score } from "@ktrader/ui/lib/contract"
import { centsValue, odds, percent } from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"

const DASH = <span className="text-faint">–</span>

function kalshiPrice({ bid, ask }: Pick<Quote, "bid" | "ask">) {
  if (bid !== null && ask !== null)
    return `${centsValue(bid)}–${centsValue(ask)}¢`
  if (ask !== null) return `${centsValue(ask)}¢ to buy`
  if (bid !== null) return `${centsValue(bid)}¢ to sell`
  return null
}

/** How much ktrader's own odds count next to Kalshi's price. */
function weightText(share: number): string {
  if (share > 0)
    return `${percent(share)} of the gap between the two counts. Past results decide how much, anew every night.`
  if (share < 0)
    return `At this point of a contract ktrader's own odds have done worse than Kalshi's price, so ${percent(-share)} of the gap counts in the other direction. Past results decide this anew every night.`
  return "ktrader's own odds do not count right now. They only do where past results show that they know more than Kalshi's price."
}

/** The same question answered twice, by ktrader and by Kalshi's price, and what comes out when both are weighed. */
export function OddsCompare({
  score,
  quote,
  question,
  className,
}: {
  score: Pick<Score, "model" | "blended" | "modelWeight">
  quote: Pick<Quote, "bid" | "ask">
  /** What the odds are of, for example "Bitcoin ends above $50,075.22". */
  question: string
  className?: string
}) {
  const kalshi = kalshiPrice(quote)
  return (
    <figure className={cn("@container/odds", className)}>
      <figcaption className="text-ui text-muted-foreground">
        {question}
      </figcaption>
      <div className="mt-3">
        <OddsMark
          size="large"
          odds={score.model}
          bid={quote.bid}
          ask={quote.ask}
        />
        <div
          aria-hidden="true"
          className="mt-1 flex justify-between text-2xs text-muted-foreground tabular-nums"
        >
          <span>0%</span>
          <span>50%</span>
          <span>100%</span>
        </div>
      </div>
      <dl className="mt-3 grid grid-cols-[auto_auto_auto] justify-between gap-x-3">
        <div>
          <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <span
              aria-hidden="true"
              className="h-3 w-[3px] rounded-full bg-model-mark"
            />
            ktrader
          </dt>
          <dd className="mt-1 text-xl leading-tight display">
            {score.model === null ? DASH : odds(score.model)}
          </dd>
        </div>
        <div>
          <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <span
              aria-hidden="true"
              className="h-2 w-3 rounded-[2px] bg-market"
            />
            Kalshi
          </dt>
          <dd className="mt-1 text-xl leading-tight display whitespace-nowrap">
            {kalshi ?? DASH}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Both combined</dt>
          <dd className="mt-1 text-xl leading-tight display">
            {score.blended === null ? DASH : odds(score.blended)}
          </dd>
        </div>
      </dl>
      {score.model !== null && (
        <p className="mt-2 text-xs text-muted-foreground">
          {weightText(score.modelWeight)}
        </p>
      )}
    </figure>
  )
}
