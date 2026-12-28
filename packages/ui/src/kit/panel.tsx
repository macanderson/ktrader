import * as React from "react"

import { cn } from "@ktrader/ui/lib/utils"

/** A titled block of the page. The heading, not a box, is what separates it from its neighbours. */
export function Panel({
  title,
  description,
  action,
  children,
  className,
}: {
  title: React.ReactNode
  description?: React.ReactNode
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
          "mb-3 flex items-end justify-between gap-4",
          action && "min-h-9"
        )}
      >
        <div className="min-w-0 self-start">
          <h2 id={id} className="text-base font-semibold tracking-tight">
            {title}
          </h2>
          {description && (
            <p className="text-ui text-muted-foreground">{description}</p>
          )}
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </header>
      {children}
    </section>
  )
}
