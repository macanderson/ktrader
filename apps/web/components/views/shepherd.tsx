import { Skeleton } from "@ktrader/ui/components/skeleton"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { ShepherdIcon } from "@ktrader/ui/kit/icons"
import { Panel } from "@ktrader/ui/kit/panel"
import { StatRow, StatTile } from "@ktrader/ui/kit/stat-tile"
import { ChevronDownIcon } from "lucide-react"
import type { Route } from "next"

import type {
  ShepherdReading,
  WakeChange,
  WakeShown,
} from "@/app/shepherd/load"
import { CHANGE_STATES } from "@/components/agent/approval"
import { Problems } from "@/components/held-back"
import { MoreLink } from "@/components/more-link"
import { PageHeader } from "@/components/page-header"
import { dayAndTime } from "@/lib/records"

export function ShepherdHeader() {
  return (
    <PageHeader
      title="Shepherd"
      explain="An agent that looks after ktrader by itself. It wakes once a day and at every alarm, changes what has to change and writes a report."
    />
  )
}

export function ShepherdSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading the shepherd's reports"
      className="grid gap-10"
    >
      <Skeleton className="h-16 max-w-2xl rounded-xl" />
      <Skeleton className="h-96 rounded-xl" />
    </div>
  )
}

const inDollars = (amount: number): string => `$${amount.toFixed(2)}`

/** What the shepherd reported, the newest wake open and the others behind their headings. */
export function ShepherdView({
  reading,
  isOlder = false,
}: {
  reading: ShepherdReading
  /** Whether newer wakes than these are on another page. */
  isOlder?: boolean
}) {
  const { whyOff, limitDollars, nextTs, problems, wakes, older } = reading
  const isOn = whyOff === null
  const lastCost = wakes[0]?.costDollars ?? null
  return (
    <div className="grid gap-10">
      <div className="grid gap-6">
        {problems.length > 0 && <Problems problems={problems} />}
        <StatRow className="max-w-3xl">
          <StatTile label="State" value={isOn ? "On" : "Off"} />
          <StatTile
            label="Next daily wake"
            value={isOn && nextTs !== null ? dayAndTime(nextTs) : null}
            explain="An alarm wakes it sooner."
          />
          {!isOlder && (
            <StatTile
              label="Last wake cost"
              value={lastCost === null ? null : inDollars(lastCost)}
              note={limitDollars !== null && `Limit ${inDollars(limitDollars)}`}
              explain="What the models took. It is not known while a wake goes on, and when the provider did not say it."
            />
          )}
        </StatRow>
        {!isOn && <p className="max-w-[75ch] text-ui">{whyOff}</p>}
      </div>
      <Panel
        title="Reports"
        action={
          isOlder && (
            <MoreLink href={"/shepherd" as Route}>Newest reports</MoreLink>
          )
        }
      >
        {wakes.length === 0 ? (
          <EmptyState
            icon={<ShepherdIcon />}
            title={isOlder ? "No older reports" : "No report yet"}
            description={
              isOlder
                ? "These were the first ones."
                : isOn
                  ? "The first one is here after the next wake."
                  : "The shepherd writes its first one after it is switched on."
            }
          />
        ) : (
          <ul className="divide-y rounded-xl border bg-card">
            {wakes.map((wake, index) => (
              <li key={wake.wake}>
                <Wake wake={wake} isOpen={index === 0} />
              </li>
            ))}
          </ul>
        )}
        {older !== null && (
          <nav aria-label="More reports" className="mt-4 flex justify-end">
            <MoreLink
              href={`/shepherd?before=${encodeURIComponent(older)}` as Route}
            >
              Older reports
            </MoreLink>
          </nav>
        )}
      </Panel>
    </div>
  )
}

/** How it ended, in a few words beside its time. */
function standing({ startedTs, isOver, problem, changes }: WakeShown): string {
  if (startedTs === null) return "Cannot be read"
  if (!isOver) return "Awake now"
  if (problem !== null) return "Did not end well"
  const made = changes?.filter(({ state }) => state === "done").length
  if (made === undefined) return "Changes unknown"
  return made === 0 ? "No changes" : made === 1 ? "1 change" : `${made} changes`
}

function Wake({ wake, isOpen }: { wake: WakeShown; isOpen: boolean }) {
  const { startedTs, alarms, isResearch, report, problem, changes } = wake
  const { costDollars } = wake
  return (
    <details open={isOpen} className="group">
      <summary className="relative flex cursor-pointer flex-wrap items-baseline gap-x-4 gap-y-1 py-3 pr-11 pl-4 md:pr-12 md:pl-5">
        <ChevronDownIcon
          aria-hidden="true"
          className="absolute top-3.5 right-4 size-4 text-muted-foreground group-open:rotate-180 md:right-5"
        />
        <h3 className="font-semibold tabular-nums">
          {startedTs === null ? "Unknown time" : dayAndTime(startedTs)}
        </h3>
        {startedTs !== null && (
          <span className="text-ui text-muted-foreground">
            {alarms.length > 0
              ? `Alarm: ${alarms.join(", ")}`
              : isResearch
                ? "Research"
                : "Daily"}
          </span>
        )}
        <span className="text-ui text-muted-foreground tabular-nums md:ml-auto">
          {standing(wake)}
          {costDollars !== null && `, ${inDollars(costDollars)}`}
        </span>
      </summary>
      <div className="grid gap-5 px-4 pb-5 md:px-5">
        {problem !== null && <Problems problems={[problem]} />}
        {report.length > 0 && (
          <div className="grid max-w-[75ch] gap-4">
            {report.map(({ name, text }, index) => (
              <section key={index}>
                {name !== null && <h4 className="font-semibold">{name}</h4>}
                <p className="break-words whitespace-pre-wrap">{text}</p>
              </section>
            ))}
          </div>
        )}
        {changes !== null && changes.length > 0 && (
          <Changes changes={changes} />
        )}
      </div>
    </details>
  )
}

function Changes({ changes }: { changes: WakeChange[] }) {
  return (
    <section>
      <h4 className="font-semibold">What it did</h4>
      <ul className="mt-2 grid max-w-[75ch] gap-3">
        {changes.map(({ ts, summary, state, outcome }, index) => {
          const { icon: Icon, words } = CHANGE_STATES[state]
          return (
            <li key={index} className="flex gap-2.5 text-ui">
              <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
              <div className="min-w-0">
                <p className="break-words">{summary}</p>
                <p className="break-words text-muted-foreground tabular-nums">
                  {words}
                  {ts !== null && `, ${dayAndTime(ts)}`}
                  {outcome !== null && `. ${outcome}`}
                </p>
              </div>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
