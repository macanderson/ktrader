import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { Explain } from "@ktrader/ui/kit/explain"
import { Panel } from "@ktrader/ui/kit/panel"
import {
  CircleCheckIcon,
  CircleHelpIcon,
  ListChecksIcon,
  TriangleAlertIcon,
} from "lucide-react"
import Link from "next/link"
import * as React from "react"

import { changesPath, experimentPath } from "@/lib/lab/experiments/address"
import type { ChangesPage } from "@/lib/lab/experiments/load"
import { Problems } from "@/components/held-back"
import { MoreLink } from "@/components/more-link"
import { growthWords } from "@/lib/lab/experiments/words"
import { dayAndTime } from "@/lib/records"
import type { LoggedChange } from "@/server/capabilities/change-log"

const STATES: Readonly<
  Record<LoggedChange["state"], { icon: typeof CircleCheckIcon; words: string }>
> = {
  done: { icon: CircleCheckIcon, words: "Done" },
  not_done: { icon: TriangleAlertIcon, words: "Not done" },
  unknown: { icon: CircleHelpIcon, words: "Not known" },
}

/** Everything that was changed about the trading, newest first. */
export function ChangesView({
  page,
  isOlder = false,
  isPractice = false,
}: {
  page: ChangesPage
  /** Whether newer changes than these are on another page. */
  isOlder?: boolean
  isPractice?: boolean
}) {
  const { changes, problems, older } = page
  return (
    <Panel
      title="Changes"
      explain="Strategy versions, bots, money, limits and settings: what was changed, by whom, and whether it was made. Why it was made and what was expected of it stand beside it since 1 January 2027. New experiments are on their own list."
      action={
        isOlder && (
          <MoreLink href={changesPath(null, isPractice)}>Newest</MoreLink>
        )
      }
    >
      {problems.length > 0 && (
        <div className="mb-4">
          <Problems problems={problems} />
        </div>
      )}
      {changes.length > 0 ? (
        <ul className="divide-y rounded-xl border bg-card">
          {changes.map((one) => (
            <li key={one.id}>
              <ChangeRow change={one} isPractice={isPractice} />
            </li>
          ))}
        </ul>
      ) : (
        problems.length === 0 && (
          <EmptyState
            icon={<ListChecksIcon />}
            title={isOlder ? "No older changes" : "No change yet"}
            description={
              isOlder
                ? "These were the first ones."
                : "The next change to a bot, a strategy or the money is here."
            }
          />
        )
      )}
      {older !== null && (
        <nav aria-label="More changes" className="mt-4 flex justify-end">
          <MoreLink href={changesPath(older, isPractice)}>
            Older changes
          </MoreLink>
        </nav>
      )}
    </Panel>
  )
}

function ChangeRow({
  change: one,
  isPractice,
}: {
  change: LoggedChange
  isPractice: boolean
}) {
  const { icon: Icon, words } = STATES[one.state]
  return (
    <article className="grid gap-1.5 px-4 py-4 md:px-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 className="min-w-0 font-semibold break-words">{one.what}</h3>
        <span className="inline-flex items-center gap-1.5 text-ui font-medium">
          <Icon aria-hidden="true" className="size-4 shrink-0" />
          {words}
        </span>
      </div>
      <p className="text-ui text-muted-foreground tabular-nums">
        {[dayAndTime(one.ts), one.bot?.name, `by ${one.by}`]
          .filter((part) => part !== undefined)
          .join(", ")}
      </p>
      {one.about !== null && (
        <p className="max-w-[85ch] text-ui break-words tabular-nums">
          {one.about}
        </p>
      )}
      {one.outcome !== null && (
        <p className="max-w-[85ch] text-ui break-words text-muted-foreground tabular-nums">
          {one.outcome}
        </p>
      )}
      <Why change={one} isPractice={isPractice} />
      {one.details.length > 0 && (
        <details className="text-ui">
          <summary className="w-fit cursor-pointer rounded-md text-xs text-muted-foreground underline decoration-border-strong underline-offset-4 touch-target hover:text-foreground">
            Details
          </summary>
          <dl className="mt-1.5 grid max-w-[85ch] grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-x-3 gap-y-1">
            {one.details.map(({ label, value }, index) => (
              <React.Fragment key={index}>
                <dt className="break-words text-muted-foreground">{label}</dt>
                <dd className="break-words tabular-nums">{value}</dd>
              </React.Fragment>
            ))}
          </dl>
        </details>
      )}
    </article>
  )
}

/** Why it was made and what was expected of it. Nothing for a click of a person, who is not asked. */
function Why({
  change: { reason, expected, expectedPercentADay, experiment, since },
  isPractice,
}: {
  change: LoggedChange
  isPractice: boolean
}) {
  const rows = [
    { label: "Why", value: reason },
    { label: "Expected", value: expected },
    {
      label: "Expected growth",
      value: expectedPercentADay !== null && growthWords(expectedPercentADay),
    },
    {
      label: "Since then",
      value: since !== null && (
        <>
          {growthWords(since.percentADay)}, over {since.days}{" "}
          {since.days === 1 ? "day" : "days"} and {since.trades}{" "}
          {since.trades === 1 ? "trade" : "trades"}
          <Explain about="Since then" className="ml-1">
            How the account of the bot grew in the week after the change, or up
            to now. Everything that the bot made in that time is in it, also
            after another change. Few trades say little.
          </Explain>
        </>
      ),
    },
    {
      label: "Experiment",
      value: experiment !== null && (
        <Link
          href={experimentPath(experiment, isPractice)}
          className="rounded-md underline underline-offset-4 touch-target"
        >
          {experiment}
        </Link>
      ),
    },
  ].filter(({ value }) => value !== null && value !== false)
  if (rows.length === 0) return null
  return (
    <dl className="grid max-w-[85ch] gap-x-3 gap-y-1 text-ui sm:grid-cols-[8rem_minmax(0,1fr)]">
      {rows.map(({ label, value }) => (
        <React.Fragment key={label}>
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="break-words tabular-nums">{value}</dd>
        </React.Fragment>
      ))}
    </dl>
  )
}
