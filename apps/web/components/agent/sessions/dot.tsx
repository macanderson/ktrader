import { cn } from "@ktrader/ui/lib/utils"

import { type SessionStatus, STATUS_WORDS } from "@/lib/agent/sessions"

/**
 * The colours are never alone: each state has a shape of its own too, and the row says it in a
 * word. Nothing of a session that is done asks for attention.
 */
const LOOKS: Record<SessionStatus, string> = {
  working: "bg-up-mark motion-safe:animate-pulse",
  waiting: "bg-warn ring-3 ring-warn/30",
  failed: "rounded-[1px]! bg-down-mark",
  queued: "border-2 border-dashed border-muted-foreground/70",
  stopped: "border border-muted-foreground/60",
  done: "bg-transparent",
}

export function StatusDot({
  status,
  isNamed = false,
  className,
}: {
  status: SessionStatus
  /** Whether the word is not written beside it, so that a screen reader gets it from here. */
  isNamed?: boolean
  className?: string
}) {
  return (
    <span
      data-status={status}
      title={STATUS_WORDS[status]}
      className={cn(
        "inline-block size-2.5 shrink-0 rounded-full",
        LOOKS[status],
        className
      )}
    >
      {isNamed && <span className="sr-only">{STATUS_WORDS[status]}</span>}
    </span>
  )
}
