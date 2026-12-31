"use client"

import { Button, buttonVariants } from "@ktrader/ui/components/button"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { Explain } from "@ktrader/ui/kit/explain"
import { Panel } from "@ktrader/ui/kit/panel"
import { cn } from "@ktrader/ui/lib/utils"
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react"
import Link from "next/link"

import { runPath } from "@/app/bot/side"
import type { Reply } from "@/app/bot/store"
import { momentWords } from "@/app/bot/words"
import type { VersionRuns } from "@/app/bots/api"
import { AssignButtons, DeleteSaved } from "@/app/strategies/actions"
import type { StrategyResult } from "@/app/strategies/load"
import { Problems } from "@/components/held-back"
import { PageHeader } from "@/components/page-header"
import { RowsSkeleton } from "@/components/rows-skeleton"
import { endWords, RunTable } from "@/components/run-table"
import { DeletingBar, useDeleting } from "@/components/strategies/deleting"
import { StrategyTrend } from "@/components/strategies/trend"
import { RecentEdges } from "@/components/strategy-results/recent-edges"
import {
  StrategyResults,
  TestLink,
} from "@/components/strategy-results/results"
import { RuleSummary } from "@/components/views/backtest"
import { useLater } from "@/lib/fresh"

export function StrategyHeader({
  title,
  action,
}: {
  title: string
  action?: React.ReactNode
}) {
  return (
    <>
      <p className="mb-1">
        <Link
          href="/strategies"
          className="inline-flex min-h-6 items-center gap-0.5 text-ui font-medium text-soft touch-target hover:text-foreground"
        >
          <ChevronLeftIcon aria-hidden="true" className="-ml-1 size-4" />
          All strategies
        </Link>
      </p>
      <PageHeader title={title} action={action} />
    </>
  )
}

export const StrategySkeleton = () => (
  <>
    <StrategyHeader title="Strategy" />
    <div role="status" aria-label="Loading the strategy">
      <RowsSkeleton rows={9} />
    </div>
  </>
)

/**
 * One version of a strategy: what it does, every run that it took part in against its tests,
 * whether it improves, and the tests themselves. A deleted one has its page still, with the
 * button that puts it back.
 */
export function StrategyView({
  result: { row, title, problems, ...assigning },
  runs,
}: {
  result: StrategyResult
  /** Every run of it. They come after the rest of the page. */
  runs: Promise<Reply<VersionRuns>>
}) {
  const { name, note, ref, rule, isDeleted } = row
  const deleting = useDeleting()
  const isVersion = ref.startsWith("version:")
  const savedId = ref.startsWith("saved:") ? ref.slice("saved:".length) : null
  return (
    <>
      <StrategyHeader
        // "Learned odds 13: favorites" is too long for a heading. What follows the number goes below it.
        title={(isVersion && title.split(": ")[0]) || title}
        action={
          <div className="flex items-center gap-2">
            {savedId !== null ? (
              <DeleteSaved id={savedId} name={title} />
            ) : (
              <Button
                variant="ghost"
                disabled={deleting.isBusy}
                aria-label={`${isDeleted ? "Put back" : "Delete"} ${title}`}
                onClick={() =>
                  void (isDeleted
                    ? deleting.restore([ref])
                    : deleting.remove([row]))
                }
                className="touch-target"
              >
                {isDeleted ? "Put back" : "Delete"}
              </Button>
            )}
            <TestLink strategy={ref} />
          </div>
        }
      />
      <div className="grid gap-10">
        <Problems problems={problems} />
        <div className="grid gap-4">
          {isVersion && name !== null && (
            <p className="text-lg font-medium text-pretty first-letter:uppercase">
              {name}
            </p>
          )}
          {note !== null && (
            <div className="flex max-w-[75ch] items-start gap-1">
              <p className="text-soft">{note}</p>
              {rule.order.kind === "wait" && (
                <Explain about="orders that wait">
                  Its orders wait, and a test cannot know whether they would
                  have been filled. Here one counts as filled only when a trade
                  went through its price.
                </Explain>
              )}
            </div>
          )}
          <div className="flex flex-wrap items-start gap-2.5">
            {!isDeleted && isVersion && (
              <Link
                href={`/bots?new=${encodeURIComponent(ref)}`}
                className={cn(buttonVariants(), "touch-target")}
              >
                New bot with it
              </Link>
            )}
            <AssignButtons row={row} {...assigning} />
          </div>
        </div>
        <Runs strategy={ref} first={runs} />
        <Panel title="Its tests">
          <div className="grid gap-6">
            <StrategyTrend row={row} />
            <StrategyResults row={row} title={title} />
            <RecentEdges row={row} />
          </div>
        </Panel>
        <Panel title="The rule">
          <RuleSummary rule={rule} />
        </Panel>
        <DeletingBar rows={[]} deleting={deleting} />
      </div>
    </>
  )
}

function Runs({
  strategy,
  first,
}: {
  strategy: string
  first: Promise<Reply<VersionRuns>>
}) {
  const { value, problem } = useLater<VersionRuns>(
    `/api/strategies/runs?ref=${encodeURIComponent(strategy)}`,
    first
  )
  return (
    <Panel
      title="Its runs"
      explain="Every run of a bot that traded this strategy, with the trades of this strategy only. Trades is how many it found of those that its tests expect in that time."
    >
      {value === null ? (
        problem === null ? (
          <div role="status" aria-label="Loading the runs">
            <RowsSkeleton rows={4} />
          </div>
        ) : (
          <Problems problems={[problem]} />
        )
      ) : value.runs.length === 0 ? (
        <EmptyState
          size="small"
          title="No bot has traded it yet"
          description="Once a bot has, each run is listed here with its profit and how that compares with the tests."
        />
      ) : (
        <RunTable
          caption="Runs of this strategy, newest first"
          runs={value.runs}
          about={(run) => (
            <>
              <span className="block">
                {run.botName}, {run.contracts}
              </span>
              {endWords(run)}
            </>
          )}
          action={{
            head: "Open the run",
            action: true,
            cell: ({ bot, id, botName, startedTs }) => (
              <Link
                href={runPath(bot, id)}
                aria-label={`Open the run of ${botName} of ${momentWords(startedTs)}`}
                className="inline-flex size-8 items-center justify-center rounded-lg touch-target hover:bg-muted"
              >
                <ChevronRightIcon aria-hidden="true" className="size-4" />
              </Link>
            ),
          }}
        />
      )}
    </Panel>
  )
}
