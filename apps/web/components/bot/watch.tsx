"use client"

import { RESULT_SIGN_SAYS } from "@ktrader/core/watch/result-sign"
import type { WatchStanding } from "@ktrader/live/gap-sign-standing"
import { Badge } from "@ktrader/ui/components/badge"
import { Skeleton } from "@ktrader/ui/components/skeleton"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { Folded } from "@ktrader/ui/kit/folded"
import { Panel } from "@ktrader/ui/kit/panel"
import { BellRingIcon, TriangleAlertIcon } from "lucide-react"

import { PATHS } from "@/app/bot/api"
import { withBot } from "@/app/bot/side"
import {
  FAILED,
  FALL_NAME,
  falseAlarmWords,
  GAP_NAME,
  SIGNALS_NAME,
  watchRows,
  type WatchRow,
} from "@/app/bot/watch-rows"
import { DataTable } from "@/components/data-table"
import { Problems } from "@/components/held-back"
import { useLater } from "@/lib/fresh"

/** A bot with many strategies has dozens of signs. The others stand folded below these. */
const SHOWN = 6

/** The signs that tell whether the bot's edge fades. They need no run, so they stand here also before the first one. */
export function WatchPanel({ bot }: { bot: string }) {
  const { value, problem } = useLater<WatchStanding>(withBot(PATHS.watch, bot))
  return <WatchView standing={value} problem={problem} />
}

export function WatchView({
  standing,
  problem,
}: {
  /** Null until it has been read. */
  standing: WatchStanding | null
  /** Why it could not be read just now. */
  problem: string | null
}) {
  const rows = standing && watchRows(standing)
  const more = rows?.bot.slice(SHOWN) ?? []
  return (
    <Panel
      title="Signs of a fading edge"
      fact={
        standing &&
        `Results and odds of all bots stay within about ${falseAlarmWords(standing.falseAlarmsAYear)}. Gap signs can add more`
      }
      details={<WatchDetails />}
    >
      {standing === null || rows === null ? (
        problem === null ? (
          <div role="status" aria-label="Loading the signs">
            <Skeleton className="h-64 rounded-xl" />
          </div>
        ) : (
          <EmptyState
            size="small"
            title="The signs could not be read"
            description={problem}
          />
        )
      ) : (
        <div className="grid gap-6">
          <Problems
            problems={[...standing.problems, ...(problem ? [problem] : [])]}
          />
          <Signs title="In the markets" rows={rows.markets} />
          {rows.bot.length === 0 ? (
            <EmptyState
              size="small"
              title="No signs of this bot yet"
              description="They begin with the first round in which one of its strategies wants to buy."
            />
          ) : (
            <Signs title="In this bot" rows={rows.bot.slice(0, SHOWN)} />
          )}
          {more.length > 0 && (
            <Folded title={`More of this bot (${more.length})`}>
              <Signs title="In this bot, the others" rows={more} />
            </Folded>
          )}
          {rows.trial.length > 0 && (
            <Folded title={`On trial (${rows.trial.length})`}>
              <Signs title="On trial, without messages" rows={rows.trial} />
            </Folded>
          )}
        </div>
      )}
    </Panel>
  )
}

/**
 * What each sign promises. It opens in a window, so a test renders it by itself. No time and no share
 * for the gap signs: they differ by coin and by the owner's choice (gap-signs.test.ts in packages/live).
 */
export function WatchDetails() {
  return (
    <>
      <p>
        Each sign gathers evidence of one change for the worse, and rings when
        it has enough. An alarm sends a message and stops nothing. Some alarms
        come by chance. How many a year is your choice in the settings, and the
        signs on results and odds stay within it on average. For the gap signs
        it only sets the line: they can ring by chance more often.
      </p>
      <p>
        <b>{GAP_NAME}.</b> Our odds lie closer to Kalshi&apos;s price than on
        days of the same kind in the weeks before. An alarm says that the market
        has changed, not that the edge is gone. It reads the markets once a day
        and needs no trade, so it is the quickest. A gap that halves at once
        shows within weeks or not at all. The fewer false alarms you choose, the
        more of them it misses. Bitcoin&apos;s sign needs the most evidence and
        misses the most. A slow slide is mostly missed. It is the same for every
        bot.
      </p>
      <p>
        <b>Results.</b> {RESULT_SIGN_SAYS.results}
      </p>
      <p>
        <b>Our odds.</b> {RESULT_SIGN_SAYS.odds}
      </p>
      <p>
        A sign in doubt has come close to its alarm. By chance that happens up
        to ten times as often as an alarm.
      </p>
      <p>
        <b>{FAILED}.</b> Two alarms in its first year after which nothing was
        wrong fail a sign, for all contracts and all bots. It sends no more
        messages and still shows what it reads.
      </p>
      <p>
        <b>On trial.</b> These signs send no message yet. {FALL_NAME} asks how
        far our odds have come towards Kalshi&apos;s price in the last days. It
        takes the place of the gap sign when that one fails its test.{" "}
        {SIGNALS_NAME} asks whether a strategy finds fewer chances to buy than
        before.
      </p>
      <p>
        A round is every market of the same contracts that closed together.
        Results and odds need many of them. Below the way to the alarm stands
        after about how many rounds an edge that is gone shows, and how many
        days that takes at the pace of the strategy. That is often months, and
        an edge that only fades takes longer.
      </p>
    </>
  )
}

const Under = ({ children }: { children: React.ReactNode }) => (
  <span className="block text-xs font-normal text-muted-foreground">
    {children}
  </span>
)

const Signs = ({
  title,
  rows,
}: {
  title: string
  rows: readonly WatchRow[]
}) => (
  <DataTable
    caption={title}
    rows={rows}
    keyOf={({ key }) => key}
    columns={[
      {
        head: title,
        cell: ({ name, about }) => (
          <>
            {name}
            <Under>{about}</Under>
          </>
        ),
      },
      {
        head: "State",
        cell: ({ state, inDoubt, rang }) => (
          <>
            {inDoubt ? (
              <Badge variant="outline" className="bg-warn-wash">
                <TriangleAlertIcon
                  aria-hidden="true"
                  data-icon="inline-start"
                />
                {state}
              </Badge>
            ) : (
              state
            )}
            {rang !== null && (
              <span className="mt-1 flex items-center gap-1 text-xs font-medium text-foreground">
                <BellRingIcon aria-hidden="true" className="size-3.5" />
                {rang}
              </span>
            )}
          </>
        ),
      },
      {
        head: "Way to an alarm",
        numeric: true,
        cell: ({ wayToAlarm, toSee }) => (
          <>
            {/* Rounded down: a sign is never said to be nearer than it is. */}
            {wayToAlarm === null ? "–" : `${Math.floor(wayToAlarm * 100)}%`}
            {toSee !== null && <Under>{toSee}</Under>}
          </>
        ),
      },
      {
        head: "Read",
        numeric: true,
        cell: ({ counted, refused }) => (
          <>
            {counted}
            {refused !== null && <Under>{refused}</Under>}
          </>
        ),
      },
    ]}
  />
)
