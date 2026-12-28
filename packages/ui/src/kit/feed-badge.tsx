import { cva } from "class-variance-authority"

import type { FeedHealth, FeedState } from "@ktrader/ui/lib/contract"
import { delay } from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"
import { FEED_WORDS } from "@ktrader/ui/lib/words"

/** Four states, four shapes: ringed dot, square, hollow dashed ring, pulsing ring. */
const feedDot = cva("inline-block size-2 shrink-0", {
  variants: {
    state: {
      connecting:
        "rounded-full border-2 border-faint motion-safe:animate-pulse",
      live: "rounded-full bg-foreground ring-2 ring-foreground/25",
      delayed: "rounded-[2px] bg-warn-solid ring-1 ring-warn",
      down: "-m-px size-2.5 rounded-full border-2 border-dashed border-down",
    },
  },
})

export function FeedDot({
  state,
  className,
}: {
  state: FeedState
  className?: string
}) {
  return (
    <span aria-hidden="true" className={cn(feedDot({ state }), className)} />
  )
}

/** One data source: what it is, whether it is alive, and how late it runs. */
export function FeedBadge({
  feed,
  className,
}: {
  feed: Pick<FeedHealth, "label" | "state" | "delayMs" | "note">
  className?: string
}) {
  const arriving = feed.state === "live" || feed.state === "delayed"
  return (
    <span
      title={feed.note ?? undefined}
      className={cn(
        "inline-flex items-center gap-2 text-xs whitespace-nowrap",
        className
      )}
    >
      <FeedDot state={feed.state} />
      <span className="font-medium">{feed.label}</span>
      <span
        className={
          feed.state === "down"
            ? "text-down"
            : feed.state === "delayed"
              ? "text-warn"
              : "text-muted-foreground"
        }
      >
        {FEED_WORDS[feed.state]}
        {arriving && feed.delayMs !== null && (
          <span className="tabular-nums"> · {delay(feed.delayMs)}</span>
        )}
      </span>
    </span>
  )
}
