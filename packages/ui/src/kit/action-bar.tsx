import type * as React from "react"

import { cn } from "@ktrader/ui/lib/utils"

/**
 * A bar that floats above the page: what happened just now, or how many things are chosen,
 * with the buttons for it. On a phone it stands over the tab bar, in reach of the thumb.
 */
export function ActionBar({
  children,
  actions,
  className,
}: {
  /** What the bar says. It is read out when it changes. */
  children: React.ReactNode
  actions?: React.ReactNode
  className?: string
}) {
  return (
    <div
      className={cn(
        "fixed inset-x-3 bottom-[calc(4.25rem+env(safe-area-inset-bottom))] z-40 flex items-center gap-3 rounded-xl border border-border-strong bg-popover py-2.5 pr-2.5 pl-4 text-popover-foreground shadow-lg md:inset-x-auto md:right-6 md:bottom-6 md:max-w-lg md:min-w-80",
        className
      )}
    >
      <div aria-live="polite" className="min-w-0 flex-1 text-ui text-pretty">
        {children}
      </div>
      <div className="flex shrink-0 items-center gap-1.5">{actions}</div>
    </div>
  )
}
