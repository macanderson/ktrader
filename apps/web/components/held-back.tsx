import { cn } from "@ktrader/ui/lib/utils"
import { LockIcon, TriangleAlertIcon } from "lucide-react"

import { type HeldBack, heldBackWords } from "@/lib/records"

/**
 * Says which days are set aside and until when. `what` says what is missing
 * here because of it, as a sentence that begins with "Until then".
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
    <p
      className={cn(
        "flex gap-3 rounded-xl bg-muted px-4 py-3 text-ui text-soft",
        className
      )}
    >
      <LockIcon
        aria-hidden="true"
        className="mt-0.5 size-4 shrink-0 text-muted-foreground"
      />
      <span className="max-w-[75ch]">
        <strong className="font-semibold text-foreground">
          Held back until {words.until}.
        </strong>{" "}
        {words.what.charAt(0).toUpperCase() + words.what.slice(1)} are set aside
        for one test of the strategy. {what} The dates begin at midnight UTC.
      </span>
    </p>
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
