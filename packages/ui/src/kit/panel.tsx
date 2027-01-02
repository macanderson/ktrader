import * as React from "react"

import { Explain } from "@ktrader/ui/kit/explain"
import { cn } from "@ktrader/ui/lib/utils"

/** As far back as the icon is wide. */
const BESIDE_LAST_WORD = "-ml-6 align-middle"

/** A titled block of the page. The heading, not a box, is what separates it from its neighbours. */
export function Panel({
  title,
  explain,
  details,
  fact,
  action,
  children,
  className,
}: {
  title: string
  /** What the block shows and how to read it. It stands behind an icon beside the title. */
  explain?: React.ReactNode
  /** The same for more than about three sentences. It opens in a window. */
  details?: React.ReactNode
  /** Something that changes and that belongs to the whole block: "2 open, 1 order waiting". */
  fact?: React.ReactNode
  /** A link or a control at the end of the heading row. */
  action?: React.ReactNode
  children: React.ReactNode
  className?: string
}) {
  const id = React.useId()
  return (
    <section
      aria-labelledby={id}
      className={cn("@container/panel min-w-0", className)}
    >
      <header
        className={cn(
          "mb-3 flex items-center justify-between gap-4 md:mb-4",
          action && "min-h-9"
        )}
      >
        <div className="min-w-0">
          {/* The heading leaves the icon its room after the last word, and the icon takes none of its own, so it never stands on a line alone. */}
          <div className="text-xl headline">
            <h2
              id={id}
              className={cn("inline", (explain || details) && "pr-7")}
            >
              {title}
            </h2>
            {explain && (
              <Explain about={title} className={BESIDE_LAST_WORD}>
                {explain}
              </Explain>
            )}
            {details && (
              <Explain about={title} isLong className={BESIDE_LAST_WORD}>
                {details}
              </Explain>
            )}
          </div>
          {fact && <p className="mt-1 text-ui text-muted-foreground">{fact}</p>}
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </header>
      {children}
    </section>
  )
}
