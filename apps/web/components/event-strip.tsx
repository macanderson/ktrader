import type { CalendarEvent } from "@ktrader/core"
import { Countdown } from "@ktrader/ui/kit/countdown"
import { timeOfDay } from "@ktrader/ui/lib/format"
import { ChevronRightIcon, TriangleAlertIcon } from "lucide-react"
import Link from "next/link"

import { eventNotice } from "@/lib/event-notice"

/** Warns from an hour before an event until the quiet time after it ends. */
export function EventStrip({
  event,
  now,
}: {
  event: CalendarEvent | null
  now: number | null
}) {
  if (!event || now === null) return null
  const notice = eventNotice(event, now)
  if (!notice) return null
  return (
    <aside
      aria-label="Next event"
      className="relative mb-4 flex items-center gap-x-4 gap-y-0.5 rounded-xl bg-warn-wash py-2.5 pr-10 pl-4 text-ui hover:bg-[color-mix(in_oklch,var(--warn-wash),var(--foreground)_4%)]"
    >
      <TriangleAlertIcon
        aria-hidden="true"
        className="size-4 shrink-0 text-warn"
      />
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-4">
        <p>
          <Link
            href="/news"
            className="font-semibold after:absolute after:inset-0 after:rounded-xl"
          >
            {event.title}
          </Link>{" "}
          {event.ts > now ? (
            <>
              in{" "}
              <Countdown until={event.ts} now={now} className="font-semibold" />
            </>
          ) : (
            `at ${timeOfDay(event.ts)}`
          )}
        </p>
        <p className="text-muted-foreground">
          {notice === "quiet"
            ? "No new calls until "
            : `No new calls from ${timeOfDay(event.quietFrom)} to `}
          {timeOfDay(event.quietTo)}
        </p>
      </div>
      <ChevronRightIcon
        aria-hidden="true"
        className="absolute right-3 size-4 text-muted-foreground"
      />
    </aside>
  )
}
