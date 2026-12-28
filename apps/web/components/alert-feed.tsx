import type { Alert } from "@ktrader/core"
import { contractUrl } from "@ktrader/kalshi/links"
import { buttonVariants } from "@ktrader/ui/components/button"
import { timeWithSeconds } from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"
import { sideWord } from "@ktrader/ui/lib/words"
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ArrowUpRightIcon,
  CheckIcon,
  ChevronRightIcon,
  ClockIcon,
  type LucideIcon,
  NewspaperIcon,
  WavesIcon,
  XIcon,
} from "lucide-react"
import Link from "next/link"

import { type AlertLine, alertLine } from "@/lib/alert-line"

const LOOK: Record<AlertLine["sort"], [icon: LucideIcon, className: string]> = {
  up: [ArrowUpIcon, "bg-up-wash text-up"],
  down: [ArrowDownIcon, "bg-down-wash text-down"],
  order: [WavesIcon, "bg-muted text-size-whale"],
  news: [NewspaperIcon, "bg-warn-wash text-warn"],
  window: [ClockIcon, "bg-muted text-muted-foreground"],
  right: [CheckIcon, "bg-up-wash text-up"],
  wrong: [XIcon, "bg-down-wash text-down"],
}

const ACTION = cn(
  buttonVariants({ variant: "outline" }),
  "h-8 min-w-8 gap-1 rounded-lg px-2 text-ui touch-target @min-[22rem]/panel:px-2.5 @min-[22rem]/panel:text-sm"
)

/** What happened, newest first. Smaller in a narrow column. Each line leads to the contract, the page or the story behind it. */
export function AlertFeed({ alerts }: { alerts: readonly Alert[] }) {
  return (
    <ol className="divide-y">
      {alerts.map((alert) => {
        const line = alertLine(alert)
        const [Icon, look] = LOOK[line.sort]
        return (
          <li
            key={alert.id}
            className="flex items-center gap-2.5 py-2 @min-[22rem]/panel:gap-3 @min-[22rem]/panel:py-2.5"
          >
            <span
              aria-hidden="true"
              className={cn(
                "grid size-7 shrink-0 place-items-center rounded-md @min-[22rem]/panel:size-9 @min-[22rem]/panel:rounded-lg",
                look
              )}
            >
              <Icon className="size-4 @min-[22rem]/panel:size-4.5" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="line-clamp-2 text-ui leading-snug font-medium @min-[22rem]/panel:text-base">
                {line.title}
              </p>
              <p className="truncate text-xs text-muted-foreground tabular-nums">
                {timeWithSeconds(alert.ts).slice(0, -3)} · {line.detail}
              </p>
            </div>
            <Action line={line} />
          </li>
        )
      })}
    </ol>
  )
}

function Action({ line: { link, title } }: { line: AlertLine }) {
  if (link.to === "page")
    return (
      <Link href={link.href} aria-label={title} className={ACTION}>
        <ChevronRightIcon aria-hidden="true" />
      </Link>
    )
  const side = link.to === "contract" ? link.side : null
  const label = side ? `${sideWord(side)}. ${title}` : title
  return (
    <a
      href={
        link.to === "contract" ? contractUrl({ ticker: link.ticker }) : link.url
      }
      target="_blank"
      rel="noopener noreferrer"
      aria-label={
        link.to === "contract"
          ? `${label}. Open on Kalshi in a new tab`
          : `${label}. Open the story in a new tab`
      }
      className={cn(
        ACTION,
        side === "yes" &&
          "border-up-mark/45! text-up hover:bg-up-wash! hover:text-up",
        side === "no" &&
          "border-down-mark/45! text-down hover:bg-down-wash! hover:text-down"
      )}
    >
      {side && <span>{sideWord(side)}</span>}
      <ArrowUpRightIcon aria-hidden="true" />
    </a>
  )
}
