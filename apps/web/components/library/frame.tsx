import { SANDBOX } from "@ktrader/reports/sandbox"
import { cn } from "@ktrader/ui/lib/utils"

/**
 * A report in a frame of its own. What is in it cannot reach this page, its session or the
 * network: `packages/reports/src/frame.ts`. Nothing listens to what it says either.
 */
export const IsolatedFrame = ({
  title,
  html,
  className,
}: {
  title: string
  html: string
  className?: string
}) => (
  <iframe
    title={title}
    srcDoc={html}
    sandbox={SANDBOX}
    referrerPolicy="no-referrer"
    className={cn("block border-0", className)}
  />
)
