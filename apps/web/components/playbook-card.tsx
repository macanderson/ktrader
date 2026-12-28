"use client"

import type { Desk } from "@ktrader/core"
import { Skeleton } from "@ktrader/ui/components/skeleton"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { Panel } from "@ktrader/ui/kit/panel"
import { percent, timeOfDay } from "@ktrader/ui/lib/format"
import * as React from "react"

import type { PlaybookAnswer } from "@/app/api/playbook/playbook"
import { HeldBackNote } from "@/components/held-back"
import { MoreLink } from "@/components/more-link"
import { Standings } from "@/components/playbook"
import { isPractice } from "@/lib/feeds"
import { useDesk } from "@/lib/live"
import { ownerFetch } from "@/lib/owner/leave"
import { dayAndTime } from "@/lib/records"

/** The pick changes with every window, and a window is a quarter of an hour. */
const ASK_EVERY_MS = 60_000

type Read =
  /** `answer` is the last one that arrived. Null before the first. */
  { answer: PlaybookAnswer | null; state: "loading" | "ok" | "failed" }

const inPractice = ({ feeds }: Desk): boolean => isPractice(feeds)

/**
 * Which rule of the playbook is on duty, read again every minute while the page
 * is looked at. Practice mode runs without the server, so there it is not read.
 */
export function PlaybookCard() {
  const practice = useDesk(inPractice) ?? false
  const [read, setRead] = React.useState<Read>({
    answer: null,
    state: "loading",
  })
  React.useEffect(() => {
    if (practice) return
    const stop = new AbortController()
    const ask = async (): Promise<void> => {
      try {
        const response = await ownerFetch("/api/playbook", {
          cache: "no-store",
          signal: stop.signal,
        })
        if (!response.ok) throw new Error(`answered ${response.status}`)
        const answer = (await response.json()) as PlaybookAnswer
        setRead({ answer, state: "ok" })
      } catch {
        if (!stop.signal.aborted)
          setRead(({ answer }) => ({ answer, state: "failed" }))
      }
    }
    const askIfSeen = (): void => {
      if (document.visibilityState === "visible") void ask()
    }
    void ask()
    const timer = setInterval(askIfSeen, ASK_EVERY_MS)
    document.addEventListener("visibilitychange", askIfSeen)
    return () => {
      stop.abort()
      clearInterval(timer)
      document.removeEventListener("visibilitychange", askIfSeen)
    }
  }, [practice])

  return (
    <Panel
      title="The playbook"
      description="Which rule may trade the 15-minute window"
      action={<MoreLink href="/bot">Bot</MoreLink>}
    >
      {practice ? (
        <EmptyState
          size="small"
          title="Not part of practice mode"
          description="The playbook follows the real 15-minute windows. Leave practice mode to see which rule is on duty."
        />
      ) : read.answer ? (
        <div className="grid gap-4">
          <PlaybookSummary answer={read.answer} />
          {read.state === "failed" && (
            <p className="text-ui text-muted-foreground">
              This could not be read again just now, so it may be out of date.
              It is tried again every minute.
            </p>
          )}
        </div>
      ) : read.state === "failed" ? (
        <EmptyState
          size="small"
          title="The playbook could not be read"
          description="File storage did not answer. It is tried again every minute."
        />
      ) : (
        <div role="status" aria-label="Loading the playbook">
          <Skeleton className="h-28 rounded-2xl" />
        </div>
      )}
    </Panel>
  )
}

/** What one answer of `GET /api/playbook` says, in words and a table. */
export function PlaybookSummary({ answer }: { answer: PlaybookAnswer }) {
  if (answer.state === "no_record")
    return (
      <EmptyState
        size="small"
        title="No record yet"
        description={
          answer.storage === "memory"
            ? "The playbook follows every rule on paper and has to remember how each one did. Connect file storage to this deployment and set CRON_SECRET, then the minute job starts the record."
            : "The minute job follows every rule on paper. Its first runs read the last six weeks, which takes a few minutes."
        }
      />
    )
  const { rules, duty, since, openTs, through, choice, held } = answer
  const nameOf = (ruleId: string): string =>
    rules.find(({ id }) => id === ruleId)?.name ?? ruleId
  const one = duty && duty.calm.ruleId === duty.wild.ruleId ? duty.calm : null
  return (
    <div className="grid gap-4">
      <div className="grid max-w-[70ch] gap-1.5 text-soft">
        {!duty ? (
          <p>
            <strong className="font-semibold text-foreground">
              Nobody may trade right now.
            </strong>{" "}
            The record has counted every window up to {dayAndTime(through)} and
            is catching up. Until it has, no rule is picked.
          </p>
        ) : !one ? (
          <p>
            <strong className="font-semibold text-foreground">
              It depends on the market.
            </strong>{" "}
            While Bitcoin moves less than usual,{" "}
            {duty.calm.ruleId === null ? "nobody" : nameOf(duty.calm.ruleId)} is
            on duty. While it moves more,{" "}
            {duty.wild.ruleId === null ? "nobody" : nameOf(duty.wild.ruleId)}{" "}
            is.
          </p>
        ) : one.ruleId === null ? (
          <p>
            <strong className="font-semibold text-foreground">
              Nobody is on duty.
            </strong>{" "}
            No rule has earned enough trust on paper to trade the window that
            opened at {timeOfDay(openTs)}. That is the normal answer.
          </p>
        ) : (
          <p>
            <strong className="font-semibold text-foreground">
              {nameOf(one.ruleId)} is on duty
            </strong>{" "}
            for the window that opened at {timeOfDay(openTs)}, at{" "}
            {percent(one.share)} of its full size. Of the rules that have earned
            enough trust on paper, it has the best outlook.
          </p>
        )}
        {one && (
          <p className="text-ui text-muted-foreground">
            {since === null
              ? "No rule was picked for as long as the record goes back."
              : one.ruleId === null
                ? `No rule has been picked since ${dayAndTime(since)}.`
                : `It has been picked for every window since ${dayAndTime(since)}.`}
          </p>
        )}
      </div>
      {choice ? (
        <div className="grid gap-2">
          <p className="text-ui text-muted-foreground">
            How each rule did on paper. Expected is what it makes per contract
            after fees. Trust is the chance that this is more than nothing.
          </p>
          <Standings
            rules={rules}
            standings={choice.standings}
            pickedId={one?.ruleId ?? null}
          />
        </div>
      ) : (
        held && (
          <HeldBackNote
            held={held}
            what="Until then, how each rule did on paper is not shown, because it rests on them."
          />
        )
      )}
    </div>
  )
}
