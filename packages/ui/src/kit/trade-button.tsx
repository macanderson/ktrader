import { cva } from "class-variance-authority"
import { ArrowUpRightIcon } from "lucide-react"

import { buttonVariants } from "@ktrader/ui/components/button"
import { DirectionMark } from "@ktrader/ui/kit/direction"
import type { Price, Side } from "@ktrader/ui/lib/contract"
import { cents } from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"
import { sideWord } from "@ktrader/ui/lib/words"

const tradeButton = cva(
  "@container/trade flex min-h-14 min-w-0 items-center rounded-xl border px-3 transition-[background-color,border-color,translate] duration-150 active:translate-y-px sm:px-4",
  {
    variants: {
      side: { yes: "", no: "" },
      emphasis: { solid: "border-transparent", quiet: "bg-transparent" },
    },
    compoundVariants: [
      {
        side: "yes",
        emphasis: "solid",
        className:
          "bg-up-solid text-up-ink hover:bg-[color-mix(in_oklch,var(--up-solid),var(--foreground)_10%)] [&_[data-sub]]:text-up-ink-soft",
      },
      {
        side: "no",
        emphasis: "solid",
        className:
          "bg-down-solid text-down-ink hover:bg-[color-mix(in_oklch,var(--down-solid),var(--foreground)_10%)] [&_[data-sub]]:text-down-ink-soft",
      },
      {
        side: "yes",
        emphasis: "quiet",
        className:
          "border-up-mark/45 text-up hover:border-up-mark hover:bg-up-wash",
      },
      {
        side: "no",
        emphasis: "quiet",
        className:
          "border-down-mark/45 text-down hover:border-down-mark hover:bg-down-wash",
      },
    ],
  }
)

/** Opens the exact contract on Kalshi. ktrader never places the order: that happens there, by hand. */
export function TradeButton({
  side,
  price,
  note = price === null ? "No offer now" : "on Kalshi",
  href,
  emphasis = "quiet",
  className,
}: {
  side: Side
  /** What that side costs now. Null when nobody is selling, or when the price is too old to show. */
  price: Price | null
  /** The small line under the words. Without a price it says why there is none. */
  note?: string
  href: string
  emphasis?: "solid" | "quiet"
  className?: string
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={cn(tradeButton({ side, emphasis }), className)}
    >
      <span className="flex w-full min-w-0 items-center gap-1.5 @[10.5rem]/trade:gap-3">
        <DirectionMark
          direction={side === "yes" ? "up" : "down"}
          className="@max-[10.5rem]/trade:hidden"
        />
        <span className="min-w-0 flex-1 leading-tight">
          <span className="block text-base font-semibold whitespace-nowrap">
            Buy {sideWord(side)}
          </span>
          <span
            data-sub=""
            className="block truncate text-xs font-medium text-muted-foreground"
          >
            {note}
          </span>
        </span>
        {price !== null && (
          <span className="text-lg font-semibold whitespace-nowrap tabular-nums @max-[7.5rem]/trade:text-base">
            {cents(price)}
          </span>
        )}
        <ArrowUpRightIcon
          aria-hidden="true"
          className="size-4 shrink-0 @max-[9rem]/trade:hidden"
        />
        <span className="sr-only">(opens in a new tab)</span>
      </span>
    </a>
  )
}

/** The same way out when there is no side to pick. */
export function ContractButton({
  href,
  className,
  children,
}: {
  href: string
  className?: string
  children: string
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={cn(
        buttonVariants({ variant: "outline" }),
        "h-11 px-4",
        className
      )}
    >
      {children}
      <ArrowUpRightIcon aria-hidden="true" />
      <span className="sr-only">(opens in a new tab)</span>
    </a>
  )
}
