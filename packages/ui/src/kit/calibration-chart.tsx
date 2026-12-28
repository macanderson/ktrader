"use client"

import { useReading } from "@ktrader/ui/hooks/use-reading"
import { ChartTable, Legend, Plot } from "@ktrader/ui/kit/plot"
import type { CalibrationBin } from "@ktrader/ui/lib/contract"
import { odds, percent } from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"

const QUARTERS = [0, 0.25, 0.5, 0.75, 1]

const count = (n: number) => `${n} ${n === 1 ? "call" : "calls"}`

/**
 * Do 70% calls come true 70% of the time? Every dot on the diagonal means yes.
 * The bar through a dot is where the true rate probably lies: with few calls it
 * is long, and a dot off the line then says little.
 */
export function CalibrationChart({
  bins,
  className,
}: {
  bins: readonly CalibrationBin[]
  className?: string
}) {
  const used = bins.filter((bin) => bin.n > 0)
  const reading = useReading(used.map((bin) => bin.predicted * 100))
  const shown = reading.index === null ? null : used[reading.index]
  if (used.length === 0) return null
  const sentence = shown
    ? `Said ${odds(shown.predicted)}, happened ${percent(shown.actual)} of the time (${count(shown.n)}, likely ${percent(shown.low)} to ${percent(shown.high)}).`
    : "On the line, the odds are exactly right. Below it they are too confident of YES, above it not confident enough."
  return (
    <figure className={cn("max-w-md min-w-0", className)}>
      <figcaption className="mb-3 min-h-10 text-ui text-muted-foreground">
        {sentence}
      </figcaption>
      <Plot
        {...reading.props}
        role="slider"
        aria-label="How often each kind of call came true"
        aria-valuemin={0}
        aria-valuemax={used.length - 1}
        aria-valuenow={reading.index ?? 0}
        aria-valuetext={shown ? sentence : "Use the arrow keys to read a point"}
        className="aspect-[4/3] h-auto border-b border-l border-border-strong"
        rows={QUARTERS.map((share) => ({
          at: (1 - share) * 100,
          label: percent(share),
        }))}
        columns={QUARTERS.map((share) => ({
          at: share * 100,
          label: percent(share),
        }))}
        marks={used.map((bin, i) => (
          <span
            key={bin.from}
            aria-hidden="true"
            className={
              reading.index === null || reading.index === i
                ? undefined
                : "opacity-35"
            }
          >
            <span
              className="absolute w-0.5 -translate-x-1/2 rounded-full bg-model-mark/45"
              style={{
                left: `${bin.predicted * 100}%`,
                top: `${(1 - bin.high) * 100}%`,
                bottom: `${bin.low * 100}%`,
              }}
            />
            <span
              className="absolute size-2.5 -translate-1/2 rounded-full bg-model-mark ring-2 ring-background"
              style={{
                left: `${bin.predicted * 100}%`,
                top: `${(1 - bin.actual) * 100}%`,
              }}
            />
          </span>
        ))}
      >
        <path
          d="M0 100L100 0"
          vectorEffect="non-scaling-stroke"
          strokeWidth={1.5}
          className="fill-none stroke-faint [stroke-dasharray:5_4]"
        />
      </Plot>
      <Legend
        className="mt-2"
        items={[
          {
            label: "Said (across), happened (up)",
            mark: <span className="size-2 rounded-full bg-model-mark" />,
          },
          {
            label: "Probably true rate",
            mark: <span className="h-3 w-0.5 rounded-full bg-model-mark/45" />,
          },
          {
            label: "Exactly right",
            mark: (
              <span className="w-3.5 border-t-[1.5px] border-dashed border-faint" />
            ),
          },
        ]}
      />
      <ChartTable
        caption="How often each kind of call came true"
        head={["Said", "Happened", "Likely between", "Calls"]}
        rows={used.map((bin) => [
          odds(bin.predicted),
          percent(bin.actual, 1),
          `${percent(bin.low)} – ${percent(bin.high)}`,
          String(bin.n),
        ])}
      />
    </figure>
  )
}
