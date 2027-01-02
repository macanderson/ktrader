import {
  daysIn,
  PULSE_KEYS,
  type Pulse,
  type PulseKey,
} from "@ktrader/core/records/pulse"
import { MetricRow, MetricTile } from "@ktrader/ui/kit/metric-tile"
import {
  decimal,
  dollars,
  percent,
  signedDecimal,
  signedDollars,
} from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"

/** A difference between two shares: 0.012 is "+1.2 points". */
const points = (change: number): string =>
  `${signedDecimal(change * 100, 1)} points`

/** A share that can be a loss, with its sign: "+12.3%". */
const signedPercent = (share: number): string =>
  `${signedDecimal(share * 100, 1)}%`

/** Each number of a pulse as people read it. `say` is the number, `change` the difference to the period before. */
const TILES: Record<
  PulseKey,
  {
    label: string
    explain: string
    say: (value: number) => string
    change: (change: number) => string
  }
> = {
  profit: {
    label: "Profit",
    explain:
      "What the trades of these days made after fees. A trade counts on the day of its result. Open trades are not in it.",
    say: signedDollars,
    change: signedDollars,
  },
  return: {
    label: "Return",
    explain:
      "The profit for each dollar that the contracts cost. 5% is five cents for each dollar.",
    say: signedPercent,
    change: points,
  },
  winRate: {
    label: "Win rate",
    explain: "The share of the trades that made money.",
    say: (value) => percent(value, 1),
    change: points,
  },
  trades: {
    label: "Trades",
    explain:
      "How many trades got their result. More trades are neither good nor bad, so this one says more or less.",
    say: (value) => decimal(value, 0),
    change: (change) => signedDecimal(change, 0),
  },
  perTrade: {
    label: "Profit per trade",
    explain: "What one trade made on average, after fees.",
    say: signedDollars,
    change: signedDollars,
  },
  fees: {
    label: "Fees",
    explain:
      "What the exchange took. The profit is already after fees. More fees are neither good nor bad, so this one says more or less.",
    say: (value) => dollars(value),
    change: signedDollars,
  },
  fall: {
    label: "Largest fall",
    explain:
      "The most that the profit fell from a high of its own, from the end of one day to the end of a later one. A smaller fall is better.",
    say: (value) => dollars(value),
    change: signedDollars,
  },
}

/** "7 days", "1 day". */
export const daysWords = (count: number): string =>
  count === 1 ? "1 day" : `${decimal(count, 0)} days`

/** Why a number stands without a verdict. */
function aloneWords({ period, before, metrics }: Pulse): string {
  if (before === null) return "Since the first trade"
  const days = daysWords(daysIn(period))
  return metrics.trades.value === 0
    ? `No trades in these ${days}`
    : `No trades in the ${days} before`
}

/**
 * The numbers to watch of one pulse (`pulseOf` in `@ktrader/core/records/pulse`), a tile
 * each in the order of `PULSE_KEYS`: the number, its line over the period, and whether it
 * is better or worse than in the period before. The profit is twice as wide as the others.
 */
export function PulseTiles({
  pulse,
  className,
}: {
  pulse: Pulse
  className?: string
}) {
  const against =
    pulse.before === null ? "" : `the ${daysWords(daysIn(pulse.before))} before`
  const alone = aloneWords(pulse)
  return (
    <div className={cn("@container/pulse", className)}>
      <MetricRow className="grid-cols-2 @[44rem]/pulse:grid-cols-4">
        {PULSE_KEYS.map((key) => {
          const { label, explain, say, change } = TILES[key]
          const metric = pulse.metrics[key]
          return (
            <MetricTile
              key={key}
              label={label}
              explain={explain}
              value={metric.value === null ? null : say(metric.value)}
              verdict={metric.verdict}
              change={metric.change === null ? null : change(metric.change)}
              against={against}
              alone={alone}
              line={metric.line}
              className={key === "profit" ? "col-span-2" : undefined}
            />
          )
        })}
      </MetricRow>
    </div>
  )
}
