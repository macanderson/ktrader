"use client"

import type {
  CalendarEvent,
  Impact,
  NewsItem,
  SourceStatus,
} from "@ktrader/core"
import { Badge } from "@ktrader/ui/components/badge"
import { Countdown } from "@ktrader/ui/kit/countdown"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { FeedDot } from "@ktrader/ui/kit/feed-badge"
import { Panel } from "@ktrader/ui/kit/panel"
import { ago, dayOfYear, timeOfDay } from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"
import { ArrowUpRightIcon, NewspaperIcon } from "lucide-react"

import {
  isQuietNow,
  longWait,
  nextRelease,
  touched,
  touchedWords,
} from "@/app/news/schedule"
import { useClock } from "@/components/live-provider"
import { PageHeader } from "@/components/page-header"
import { RowsSkeleton } from "@/components/rows-skeleton"

const COLUMNS =
  "grid gap-x-10 gap-y-10 xl:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]"

const DAY = 24 * 60 * 60_000

const IMPACT_WORDS: Record<Impact, string> = {
  1: "Background",
  2: "Relevant",
  3: "Can move Bitcoin",
}

export interface NewsData {
  /** Soonest first. */
  events: CalendarEvent[]
  /** Newest first. */
  items: NewsItem[]
  sources: SourceStatus[]
}

/** Why there is no news to show, and what to do about it. */
export interface NewsNotice {
  title: string
  description: string
}

const NO_NEWS: NewsNotice = {
  title: "No news yet",
  description:
    "Interest rate decisions, inflation numbers and exchange trouble move Bitcoin within seconds. They are listed here, and no call is made around them.",
}

/** What is scheduled, what just happened, and whether the sources answer. */
export function NewsView({
  data,
  notice = NO_NEWS,
  setup,
}: {
  data: NewsData | null
  /** What to say while `data` is null. */
  notice?: NewsNotice
  setup?: React.ReactNode
}) {
  const now = useClock()
  if (!data)
    return (
      <div className={COLUMNS}>
        <EmptyState
          size="page"
          icon={<NewspaperIcon />}
          title={notice.title}
          description={notice.description}
        />
        {setup}
      </div>
    )
  const { items, sources } = data
  // The page can stay open past an event.
  const events = data.events.filter(
    ({ quietTo }) => now === null || quietTo > now
  )
  return (
    <div className={COLUMNS}>
      <Panel title="Headlines" description="Newest first">
        {items.length > 0 ? (
          <Headlines items={items} now={now} />
        ) : (
          <EmptyState
            title="No headlines yet"
            description="Headlines about rates, regulation, exchanges and the network show up here."
          />
        )}
      </Panel>
      <div className="grid min-w-0 content-start gap-10">
        <Panel
          title="Scheduled"
          description="No new calls in the quiet time around each"
        >
          {events.length > 0 ? (
            <Calendar events={events} now={now} />
          ) : (
            <EmptyState
              size="small"
              title="Nothing scheduled"
              description="No event that matters is coming up."
            />
          )}
        </Panel>
        <Panel title="Sources">
          <Sources sources={sources} now={now} />
        </Panel>
        {setup}
      </div>
    </div>
  )
}

const ImpactBadge = ({ impact }: { impact: Impact }) => (
  <Badge
    variant="outline"
    className={cn(
      impact === 3 && "border-transparent bg-warn-wash text-warn",
      impact === 1 && "text-muted-foreground"
    )}
  >
    {IMPACT_WORDS[impact]}
  </Badge>
)

function Headlines({
  items,
  now,
}: {
  items: readonly NewsItem[]
  now: number | null
}) {
  return (
    <ol className="divide-y border-y">
      {items.map((item) => (
        <li
          key={item.id}
          className="group/story relative flex gap-4 py-3.5 pr-7"
        >
          <div className="min-w-0">
            <h3 className="leading-snug font-medium">
              <a
                href={item.url}
                target="_blank"
                rel="noopener noreferrer"
                className="group-hover/story:underline after:absolute after:inset-0 after:rounded-lg"
              >
                {item.title}
                <span className="sr-only"> (opens in a new tab)</span>
              </a>
            </h3>
            <p className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-ui text-muted-foreground">
              <span>{item.source}</span>
              <time dateTime={new Date(item.ts).toISOString()}>
                {now === null || now - item.ts > DAY
                  ? `${dayOfYear(item.ts)}, ${timeOfDay(item.ts)}`
                  : ago(now - item.ts)}
              </time>
              <ImpactBadge impact={item.impact} />
            </p>
          </div>
          <ArrowUpRightIcon
            aria-hidden="true"
            className="absolute top-4 right-0 size-4 text-muted-foreground"
          />
        </li>
      ))}
    </ol>
  )
}

function Calendar({
  events,
  now,
}: {
  events: readonly CalendarEvent[]
  now: number | null
}) {
  const next = now === null ? null : nextRelease(events, now)
  return (
    <ol className="grid gap-3">
      {events.map((event) => (
        <li key={event.id} className="rounded-xl border bg-card p-4">
          <p className="flex flex-wrap items-baseline justify-between gap-x-3 text-ui text-muted-foreground">
            <time dateTime={new Date(event.ts).toISOString()}>
              {dayOfYear(event.ts)}, {event.exact ? "" : "about "}
              {timeOfDay(event.ts)}
            </time>
            {now !== null && (
              <TimeTo event={event} now={now} isNext={event === next} />
            )}
          </p>
          <h3 className="mt-1 font-semibold">{event.title}</h3>
          <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-ui text-muted-foreground">
            <ImpactBadge impact={event.impact} />
            {now !== null && isQuietNow(event, now) ? (
              <span className="font-medium text-warn">
                Quiet now, until {timeOfDay(event.quietTo)}
              </span>
            ) : (
              <span>
                Quiet {timeOfDay(event.quietFrom)} to {timeOfDay(event.quietTo)}
              </span>
            )}
          </p>
          <p className="mt-2 text-ui text-muted-foreground">
            {touchedWords(touched(event))}
          </p>
        </li>
      ))}
    </ol>
  )
}

/** How long until a release. The next one always says so, the others once they are less than a day off. */
function TimeTo({
  event,
  now,
  isNext,
}: {
  event: CalendarEvent
  now: number
  isNext: boolean
}) {
  const left = event.ts - now
  if (left <= 0) return <span>{ago(-left)}</span>
  const days = longWait(left)
  if (days !== null && !isNext) return null
  return (
    <span>
      {isNext ? "Next release in " : "in "}
      {days === null ? (
        <Countdown
          until={event.ts}
          now={now}
          className="font-medium text-foreground"
        />
      ) : (
        <span className="font-medium text-foreground">{days}</span>
      )}
    </span>
  )
}

function Sources({
  sources,
  now,
}: {
  sources: readonly SourceStatus[]
  now: number | null
}) {
  return (
    <ul className="divide-y text-ui">
      {sources.map(({ id, label, okTs, error }) => (
        <li key={id} className="flex items-baseline gap-2.5 py-2">
          <FeedDot state={error ? "down" : okTs ? "live" : "connecting"} />
          <span className="font-medium">{label}</span>
          <span className="ml-auto text-right text-muted-foreground">
            {error ??
              (okTs === null
                ? "Not read yet"
                : now === null
                  ? "Working"
                  : `Read ${ago(now - okTs)}`)}
          </span>
        </li>
      ))}
    </ul>
  )
}

export function NewsHeader() {
  return (
    <PageHeader
      title="News"
      description="What can move Bitcoin from outside the market. Around scheduled events ktrader waits."
    />
  )
}

export function NewsSkeleton() {
  return (
    <div role="status" aria-label="Loading news" className={COLUMNS}>
      <RowsSkeleton rows={10} />
      <RowsSkeleton rows={6} />
    </div>
  )
}
