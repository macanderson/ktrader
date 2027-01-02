import { daysIn, PULSE_KEYS, type Pulse } from "@ktrader/core/records/pulse"
import { MetricRow, MetricTile } from "@ktrader/ui/kit/metric-tile"
import { cn } from "@ktrader/ui/lib/utils"

import { beforeWords, daysWords, PULSE_WORDS } from "@/lib/pulse-words"

/** Why a number stands without a verdict. */
function aloneWords({ period, before, metrics }: Pulse): string {
  if (before === null) return "Since the first trade"
  const count = daysIn(period)
  if (count === 1)
    return metrics.trades.value === 0
      ? "No trades on this day"
      : "No trades on the day before"
  return metrics.trades.value === 0
    ? `No trades in these ${daysWords(count)}`
    : `No trades in the ${daysWords(count)} before`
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
  const against = pulse.before === null ? "" : beforeWords(daysIn(pulse.before))
  const alone = aloneWords(pulse)
  return (
    <div className={cn("@container/pulse", className)}>
      <MetricRow className="grid-cols-2 @[44rem]/pulse:grid-cols-4">
        {PULSE_KEYS.map((key) => {
          const { label, explain, say, change } = PULSE_WORDS[key]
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
