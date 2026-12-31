"use client"

import { BITCOIN_15M, BITCOIN_HOURLY, upDownOf } from "@ktrader/kalshi/coins"
import type { SeriesFacts } from "@ktrader/kalshi/contract-kinds"
import { contractUrl, seriesUrl } from "@ktrader/kalshi/links"
import { currentWindow, nextWindow } from "@ktrader/kalshi/tickers"
import { Countdown } from "@ktrader/ui/kit/countdown"
import { Explain } from "@ktrader/ui/kit/explain"
import { ContractButton } from "@ktrader/ui/kit/trade-button"

import { HourLive } from "@/components/contract/hour-live"
import { UpDownLive } from "@/components/contract/up-down-live"
import { useClock } from "@/components/live-provider"

const [LEVELS, RANGES] = BITCOIN_HOURLY

/** What a contract type does right now: prices and odds where this app follows them, and else the way to Kalshi. */
export function ContractLive({
  facts,
  setup,
}: {
  facts: SeriesFacts
  /** What to set up when nothing arrives. */
  setup?: React.ReactNode
}) {
  if (facts.series === BITCOIN_15M.series) return <UpDownLive setup={setup} />
  if (facts.series === LEVELS) return <HourLive family="above" setup={setup} />
  if (facts.series === RANGES) return <HourLive family="ranges" setup={setup} />
  return <OnKalshi series={facts.series} />
}

/** The timetable of a coin's up-or-down contracts is known without a feed, so the clock and the link are real. */
function OnKalshi({ series }: { series: string }) {
  const now = useClock()
  const upDown = upDownOf(series)
  const open = now !== null && upDown ? currentWindow(now, upDown) : null
  const next = now !== null && upDown && !open ? nextWindow(now, upDown) : null
  return (
    <section
      aria-label="On Kalshi"
      className="flex flex-wrap items-center gap-x-6 gap-y-3 rounded-xl border bg-card px-4 py-3"
    >
      {(open ?? next) && (
        <p className="flex items-baseline gap-2">
          <Countdown
            until={open?.closeTs ?? next?.openTs ?? 0}
            now={now}
            className="text-2xl display"
          />
          <span className="text-ui text-muted-foreground">
            {open ? "to close" : "to open"}
          </span>
        </p>
      )}
      <div className="flex min-w-0 flex-1 items-center gap-1 text-ui text-muted-foreground">
        <p>No live odds here yet</p>
        <Explain about="live odds">
          ktrader shows no odds of its own for these contracts yet. A bot that
          trades them reads their prices by itself.
        </Explain>
      </div>
      <ContractButton
        className="w-auto"
        href={open ? contractUrl({ ticker: open.ticker }) : seriesUrl(series)}
      >
        Open on Kalshi
      </ContractButton>
    </section>
  )
}
