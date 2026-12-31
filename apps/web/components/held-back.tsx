import { Explain } from "@ktrader/ui/kit/explain"
import { cn } from "@ktrader/ui/lib/utils"
import { LockIcon, TriangleAlertIcon } from "lucide-react"

import { type HeldBack, heldBackWords } from "@/lib/records"

/**
 * Says until when some days are set aside, and behind the icon which ones. `what` says what is
 * missing here because of it, as a sentence that begins with "Until then".
 */
export function HeldBackNote({
  held,
  what,
  className,
}: {
  held: HeldBack
  what: string
  className?: string
}) {
  const words = heldBackWords(held)
  return (
    <div
      className={cn(
        "flex w-fit items-center gap-2 rounded-xl bg-muted py-2.5 pr-3 pl-4 text-ui",
        className
      )}
    >
      <LockIcon
        aria-hidden="true"
        className="size-4 shrink-0 text-muted-foreground"
      />
      <p className="font-semibold">
        Some days are held back until {words.until}
      </p>
      <Explain about="the days that are held back">
        {words.what.charAt(0).toUpperCase() + words.what.slice(1)} are set aside
        for one test of the strategy. {what} The dates begin at midnight UTC.
      </Explain>
    </div>
  )
}

/** What could not be read, and what to do about it. Shows nothing when all went well. */
export function Problems({ problems }: { problems: readonly string[] }) {
  if (problems.length === 0) return null
  return (
    <div
      role="alert"
      className="flex gap-3 rounded-xl bg-warn-wash px-4 py-3 text-ui"
    >
      <TriangleAlertIcon
        aria-hidden="true"
        className="mt-0.5 size-4 shrink-0 text-warn"
      />
      <div className="grid max-w-[75ch] gap-1">
        {problems.map((problem) => (
          <p key={problem}>{problem}</p>
        ))}
      </div>
    </div>
  )
}
