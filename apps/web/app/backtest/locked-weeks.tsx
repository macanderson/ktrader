"use client"

import type { Rule } from "@ktrader/core"
import { describeRule } from "@ktrader/core/rules/describe"
import { Button } from "@ktrader/ui/components/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@ktrader/ui/components/dialog"
import { TextField } from "@ktrader/ui/kit/field"
import { Panel } from "@ktrader/ui/kit/panel"
import { signedCents } from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"
import { BACKTEST_WORDS } from "@ktrader/ui/lib/words"
import { CheckIcon, CircleDashedIcon, LockIcon } from "lucide-react"
import * as React from "react"

import type { DatasetView, RunView } from "@/lib/backtest/api"
import { dayOf, daysWords, dayWords, lockedDays } from "@/lib/backtest/draft"
import { missingEventsOf, missingWords } from "@/lib/backtest/missing"
import type { LockSteps } from "@/lib/backtest/settings"

const counted = (count: number, one: string, many: string): string =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`

/**
 * What is locked, until when and why, and the three steps that take one rule
 * to its one look. The server decides each of them: this only asks.
 */
export function LockedWeeks({
  dataset,
  rule,
  steps,
  name,
  hasDatabase,
  isBusy,
  onCommit,
  onLook,
}: {
  dataset: DatasetView
  /** The rule in the settings, when it is one. */
  rule: Rule | null
  steps: LockSteps
  /** A name to offer for the rule when it is committed. */
  name: string
  hasDatabase: boolean
  /** A run is under way. */
  isBusy: boolean
  /** Saves the rule and calls it final. Answers with what went wrong, or null. */
  onCommit: (name: string) => Promise<string | null>
  onLook: (ruleId: string) => void
}) {
  const locked = lockedDays(dataset)
  const [first, last] = [locked[0], locked.at(-1)]
  if (!first || !last)
    return (
      <Panel title="Locked weeks">
        <p className="text-ui text-muted-foreground">
          Nothing is locked in this data yet. The newest four weeks are kept
          back as soon as the data reaches them: it ends on{" "}
          {dayWords(dayOf(dataset.info.to - 1))}, and the lock begins on{" "}
          {dayWords(dayOf(dataset.info.lockedFrom))}.
        </p>
      </Panel>
    )
  const contracts = locked.reduce((sum, day) => sum + day.markets, 0)
  const days = daysWords(first.day, last.day)
  const missing = missingEventsOf(
    locked,
    dataset.emptyDays.filter((day) => day.locked)
  )
  return (
    <Panel title="Locked weeks">
      <div className="rounded-xl border bg-card p-4 text-ui">
        <p className="flex items-start gap-2.5 font-medium">
          <LockIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          <span>
            {days}: {counted(locked.length, "day", "days")},{" "}
            {counted(contracts, "contract", "contracts")}
          </span>
        </p>
        <p className="mt-2 text-muted-foreground">
          No test runs on these days. A rule that is tuned on the days it is
          tested on always looks good, so the newest weeks are kept back until a
          rule is final.
          {dataset.opensTs !== null &&
            ` The oldest of them opens on ${dayWords(dayOf(dataset.opensTs))}, when a newer week takes its place.`}
        </p>
        <p className="mt-2 text-muted-foreground">
          Before that, a committed rule may look at them once. The look is used
          up as soon as its run starts, even when you stop the run.
        </p>
        {missingWords(missing).map((text) => (
          <p key={text} className="mt-2">
            {text}
          </p>
        ))}
        <ol className="mt-4 grid gap-3 border-t pt-4">
          <Step done={steps.tested} title="Run it on the open days">
            {steps.tested
              ? "This rule has a result on the open days."
              : "This rule has no result on the open days yet."}
          </Step>
          <Step done={steps.committed !== null} title="Commit it">
            {steps.committed ? (
              `Committed as "${steps.committed.name}" on ${dayWords(dayOf(steps.committed.committedTs ?? 0))}. It cannot be changed any more.`
            ) : !hasDatabase ? (
              "A committed rule is kept in the database, and there is none. Connect a Neon database to the project on Vercel and deploy again."
            ) : !rule ? (
              "The rule in the settings cannot run yet. Correct it first."
            ) : (
              <CommitRule rule={rule} name={name} onCommit={onCommit} />
            )}
          </Step>
          <Step done={steps.look !== null} title="Look at the locked weeks">
            {steps.look ? (
              <LookWords look={steps.look} />
            ) : steps.committed && steps.tested ? (
              <OpenLook
                days={days}
                count={locked.length}
                isBusy={isBusy}
                onLook={() => {
                  if (steps.committed) onLook(steps.committed.id)
                }}
              />
            ) : (
              "Open to this rule after the two steps above."
            )}
          </Step>
        </ol>
      </div>
    </Panel>
  )
}

function Step({
  done,
  title,
  children,
}: {
  done: boolean
  title: string
  children: React.ReactNode
}) {
  const Icon = done ? CheckIcon : CircleDashedIcon
  return (
    <li className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2.5">
      <Icon
        aria-hidden="true"
        className={cn("mt-0.5 size-4", !done && "text-muted-foreground")}
      />
      <div className="grid justify-items-start gap-1">
        <p className="font-medium">
          {title}
          <span className="sr-only">{done ? ": done" : ": not yet"}</span>
        </p>
        <div className="text-muted-foreground">{children}</div>
      </div>
    </li>
  )
}

function LookWords({ look: { ts, end } }: { look: RunView }) {
  const when = dayWords(dayOf(ts))
  if (end?.kind === "result") {
    const { stats, verdict } = end
    return (
      <>
        Used on {when}:{" "}
        {stats.trades === 0
          ? "it never traded"
          : `${signedCents(stats.net, 2)} a contract after fees`}
        . {BACKTEST_WORDS[verdict].title}. This rule has no second look.
      </>
    )
  }
  return (
    <>Used on {when}, and no result came back. This rule has no second look.</>
  )
}

function CommitRule({
  rule,
  name,
  onCommit,
}: {
  rule: Rule
  name: string
  onCommit: (name: string) => Promise<string | null>
}) {
  const [isOpen, setOpen] = React.useState(false)
  const [typed, setTyped] = React.useState<string | null>(null)
  const [state, setState] = React.useState<"idle" | "saving" | string>("idle")
  const value = typed ?? name
  async function commit(): Promise<void> {
    setState("saving")
    const problem = await onCommit(value)
    setState(problem ?? "idle")
    if (problem === null) setOpen(false)
  }
  return (
    <>
      <Button
        variant="outline"
        onClick={() => setOpen(true)}
        className="touch-target"
      >
        Commit this rule
      </Button>
      <Dialog open={isOpen} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Commit this rule</DialogTitle>
            <DialogDescription>
              A committed rule is final. It cannot be changed afterwards: a
              change makes it another rule, which has to be committed on its
              own. In return it gets one look at the locked weeks.
            </DialogDescription>
          </DialogHeader>
          <p className="rounded-lg border bg-card p-3 text-ui">
            {describeRule(rule)}
          </p>
          <form
            id="commit-rule"
            onSubmit={(event) => {
              event.preventDefault()
              void commit()
            }}
          >
            <TextField
              label="Name"
              value={value}
              maxLength={80}
              error={
                state !== "idle" && state !== "saving"
                  ? state
                  : value.trim() === ""
                    ? "Give the rule a name."
                    : null
              }
              onChange={setTyped}
            />
          </form>
          <DialogFooter>
            <DialogClose
              render={<Button variant="outline" className="touch-target" />}
            >
              Not now
            </DialogClose>
            <Button
              type="submit"
              form="commit-rule"
              disabled={state === "saving" || value.trim() === ""}
              className="touch-target"
            >
              {state === "saving" ? "Committing" : "Commit the rule"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

function OpenLook({
  days,
  count,
  isBusy,
  onLook,
}: {
  days: string
  count: number
  isBusy: boolean
  onLook: () => void
}) {
  const [isOpen, setOpen] = React.useState(false)
  return (
    <>
      <Button
        variant="outline"
        disabled={isBusy}
        onClick={() => setOpen(true)}
        className="touch-target"
      >
        Open the locked weeks
      </Button>
      {isBusy && <p className="mt-1">Wait for the run that is under way.</p>}
      <Dialog open={isOpen} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Use this rule&apos;s one look?</DialogTitle>
            <DialogDescription>
              The committed rule runs on the{" "}
              {counted(count, "locked day", "locked days")}, {days}. Whatever
              comes out stands. The look cannot be repeated. It is used up as
              soon as the run starts, even when you stop the run or close the
              page.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose
              render={<Button variant="outline" className="touch-target" />}
            >
              Not now
            </DialogClose>
            <Button
              onClick={() => {
                setOpen(false)
                onLook()
              }}
              className="touch-target"
            >
              Open the locked weeks
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
