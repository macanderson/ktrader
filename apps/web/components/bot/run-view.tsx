"use client"

import {
  choiceKey,
  choiceWords,
  type ContractChoice,
  EVERY_CONTRACT,
  isEveryContract,
} from "@ktrader/kalshi/contract-choice"
import { directionOf } from "@ktrader/ui/kit/direction"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { EquityChart } from "@ktrader/ui/kit/equity-chart"
import { Panel } from "@ktrader/ui/kit/panel"
import { StatRow, StatTile } from "@ktrader/ui/kit/stat-tile"
import { Button } from "@ktrader/ui/components/button"
import {
  decimal,
  percent,
  signedCents,
  signedDollars,
} from "@ktrader/ui/lib/format"
import Link from "next/link"
import * as React from "react"

import { withBot } from "@/app/bot/side"
import { paidDollars, signedPaidDollars } from "@/app/bot/small-money"
import { momentWords } from "@/app/bot/words"
import type { RunLedger, RunPart, RunTotals } from "@/app/bots/api"
import { versionPath } from "@/app/strategies/version-path"
import { AgainstTests } from "@/components/against-tests"
import { ActivityPanel } from "@/components/bots/activity"
import { ChoiceSums } from "@/components/choice-sums"
import { DataTable } from "@/components/data-table"
import { Problems } from "@/components/held-back"
import { MonthsAgainstTests } from "@/components/projected-months"
import { resultColumns } from "@/components/result-columns"
import { endWords, RunTable } from "@/components/run-table"
import { RowsSkeleton } from "@/components/rows-skeleton"
import { DeleteRun, type DeleteRunHandler } from "@/components/views/delete-run"
import { useLater } from "@/lib/fresh"

import { RunTrades } from "./run-trades"

type Run = NonNullable<RunLedger["run"]>

const count = (n: number): string => n.toLocaleString("en-US")
/** The trades of a run are those that are over and those still open, wherever they are counted. */
const sumsOf = ({ stats: { settled, net, fees }, open }: RunTotals) => ({
  trades: settled + open.trades,
  net,
  fees,
})
/** A number that is not known shows as a dash. */
const known = <T,>(value: T | null, words: (value: T) => string) =>
  value === null ? null : words(value)

const RunSkeleton = () => (
  <div role="status" aria-label="Loading the profit and loss">
    <RowsSkeleton rows={9} />
  </div>
)

type RunTabProps = {
  bot: string
  /** The run that the address names. Null for the newest. */
  asked: string | null
  onAsked: (run: string | null) => void
  /** The newest run. Null until it has been read. */
  ledger: RunLedger | null
  /** Why it could not be read. */
  failed: string | null
  onDelete: DeleteRunHandler
}

/** What the bot made: its newest run, or an older one that was chosen below, against what the tests of its strategies had shown. */
export function RunTab({
  choice = EVERY_CONTRACT,
  ...props
}: RunTabProps & {
  /** The contracts that the run, its trades and the list of runs are narrowed to. */
  choice?: ContractChoice
}) {
  if (isEveryContract(choice)) return <Runs {...props} />
  const query = new URLSearchParams(choiceKey(choice))
  if (props.asked !== null) query.set("run", props.asked)
  const path = `${withBot("/api/bots/run", props.bot)}&${query.toString()}`
  // It asks one address for as long as it lives.
  return <ChosenRuns key={path} {...props} path={path} choice={choice} />
}

/** The same of some contracts: the server narrows the run, as it counts everything of it. */
function ChosenRuns({
  path,
  choice,
  onDelete,
  ...props
}: RunTabProps & { path: string; choice: ContractChoice }) {
  const { value, problem, again } = useLater<RunLedger>(path)
  // A backend older than the pages narrows nothing, and must not pass for having done it.
  if (value?.run && value.run.every === undefined)
    return (
      <EmptyState
        size="small"
        title="The runs cannot be narrowed yet"
        description="The server is older than this page. Show all contracts, or load the page again in a few minutes."
      />
    )
  return (
    <Runs
      {...props}
      ledger={value}
      failed={problem}
      words={choiceWords(choice)}
      onDelete={async (id) => {
        const deleted = await onDelete(id)
        if (deleted.ok) again()
        return deleted
      }}
    />
  )
}

function Runs({
  bot,
  asked,
  onAsked,
  ledger,
  failed,
  onDelete,
  words = null,
}: RunTabProps & {
  /** What is chosen, in words. Null for every contract. */
  words?: string | null
}) {
  if (ledger === null)
    return failed === null ? (
      <RunSkeleton />
    ) : (
      <EmptyState
        size="small"
        title="The profit and loss could not be read"
        description={failed}
      />
    )
  const [newest] = ledger.runs
  if (ledger.run === null || newest === undefined)
    return (
      <EmptyState
        title="No run yet"
        description="A run lasts from a start of the bot to its end. Start the bot, and its trades and its profit show up here."
      />
    )
  // One that the address names can be older than all of these.
  const shown = asked ?? newest.id
  // The run that is going on cannot go. An older one on paper without an end was cut off. One on an exchange needs its end.
  const canGo = ({ id, mode, endedTs }: RunLedger["runs"][number]) =>
    endedTs !== null || (mode === "paper" && id !== newest.id)
  return (
    <div className="grid gap-10">
      {shown === ledger.run.id ? (
        <OneRun
          run={ledger.run}
          now={ledger.now}
          words={words}
          back={
            shown === newest.id ? undefined : (
              <Button
                variant="outline"
                onClick={() => onAsked(null)}
                className="touch-target"
              >
                Newest run
              </Button>
            )
          }
        />
      ) : (
        <OlderRun
          key={shown}
          path={`${withBot("/api/bots/run", bot)}&run=${encodeURIComponent(shown)}`}
          onBack={() => onAsked(null)}
        />
      )}
      <Panel
        title="Runs"
        explain="A run lasts from a start of the bot to its end. Choose one to see its trades and its profit above."
      >
        <RunTable
          caption="Runs of this bot, newest first"
          runs={ledger.runs}
          about={endWords}
          action={{
            head: "Above",
            cell: (run) => (
              <span className="flex flex-col items-end gap-2">
                {run.id === shown ? (
                  <span className="text-muted-foreground">Shown</span>
                ) : (
                  <Button
                    variant="outline"
                    aria-label={`Show the run of ${momentWords(run.startedTs)}`}
                    onClick={() =>
                      onAsked(run.id === newest.id ? null : run.id)
                    }
                    className="touch-target"
                  >
                    Show
                  </Button>
                )}
                {canGo(run) && (
                  <DeleteRun
                    id={run.id}
                    mode={run.mode}
                    started={momentWords(run.startedTs)}
                    onDelete={async (id) => {
                      const deleted = await onDelete(id)
                      if (deleted.ok && id === shown) onAsked(null)
                      return deleted
                    }}
                  />
                )}
              </span>
            ),
          }}
        />
      </Panel>
    </div>
  )
}

function OlderRun({ path, onBack }: { path: string; onBack: () => void }) {
  const { value, problem } = useLater<RunLedger>(path)
  const back = (
    <Button variant="outline" onClick={onBack} className="touch-target">
      Newest run
    </Button>
  )
  if (value?.run) return <OneRun run={value.run} now={value.now} back={back} />
  return (
    <div className="grid justify-items-start gap-4">
      {problem === null ? (
        <div className="w-full">
          <RunSkeleton />
        </div>
      ) : (
        <Problems problems={[problem]} />
      )}
      {back}
    </div>
  )
}

function OneRun({
  run,
  now,
  back,
  words = null,
}: {
  run: Run
  /** What the run is narrowed to, in words. Null for every contract. */
  words?: string | null
  now: number
  /** Leads back to the newest run, when this is an older one. */
  back?: React.ReactNode
}) {
  const { totals, against, curve, parts, months, trades, knowsEdges, did } = run
  const { stats, open } = totals
  return (
    <>
      <Panel
        title="Profit and loss"
        fact={`Run of ${momentWords(run.startedTs)}. ${endWords(run)}`}
        explain="Counted from what was bought and sold and from the results of the markets, after fees. The bot saves its trades about every 15 minutes, so the newest ones can be missing."
        action={back}
      >
        <div className="grid gap-7 rounded-xl border bg-card p-4 md:p-6">
          {words !== null && run.every && (
            <ChoiceSums
              words={words}
              chosen={sumsOf(totals)}
              every={sumsOf(run.every)}
            />
          )}
          <StatRow className="grid-cols-2 sm:grid-cols-4">
            <StatTile
              size="large"
              label="Profit"
              value={signedPaidDollars(stats.net)}
              direction={directionOf(stats.net)}
              note={`${paidDollars(stats.fees)} in fees`}
            />
            <StatTile
              size="large"
              label="Trades"
              value={count(sumsOf(totals).trades)}
              note={
                open.trades === 0
                  ? "None open"
                  : `${count(open.trades)} open for ${paidDollars(open.paid)}`
              }
            />
            <StatTile
              size="large"
              label="Win rate"
              value={known(stats.winRate, (rate) => percent(rate))}
              note={known(
                stats.neededWinRate,
                (rate) => `Breaks even at ${percent(rate)}`
              )}
            />
            <StatTile
              size="large"
              label="Return"
              explain="The profit as a share of everything that was paid for contracts."
              value={known(stats.returnOnPaid, (share) => percent(share, 1))}
              note={`${paidDollars(stats.paid)} paid`}
            />
          </StatRow>
          <AgainstTests against={against} totals={totals} />
          {curve.length > 1 && <EquityChart points={curve} />}
          <MoreNumbers totals={totals} />
        </div>
      </Panel>
      {did && <ActivityPanel did={did} />}
      {months != null && <MonthsAgainstTests months={months} />}
      <RunTrades trades={trades} now={now} knowsEdges={knowsEdges} />
      {parts.length > 1 && <Parts parts={parts} />}
    </>
  )
}

/** What else tells whether a strategy is winning. */
function MoreNumbers({
  totals: { stats, heldToClose, sold, byEdge, gain3m, maxDrawdown },
}: {
  totals: RunTotals
}) {
  if (stats.settled === 0) return null
  return (
    <StatRow className="border-t pt-6">
      <StatTile
        label="Average win"
        value={known(stats.averageWin, signedPaidDollars)}
      />
      <StatTile
        label="Average loss"
        value={known(stats.averageLoss, (lost) => signedPaidDollars(-lost))}
      />
      <StatTile
        label="Profit factor"
        value={known(stats.profitFactor, (factor) =>
          factor === "endless" ? "∞" : decimal(factor, 2)
        )}
        explain="Dollars won for each dollar lost. Above 1 the trades made money."
      />
      <StatTile
        label="Deepest fall"
        value={paidDollars(maxDrawdown)}
        explain="The most that the profit fell from a top it had reached."
      />
      <StatTile
        label="Held to the close"
        value={count(heldToClose)}
        note={`${count(sold)} sold before`}
      />
      {byEdge !== null && (
        <StatTile
          label="By its edges"
          value={signedDollars(byEdge.expected)}
          note={`${signedDollars(byEdge.made)} came of them`}
          explain="What the trades would have made if every edge had come true, and what those same trades made."
        />
      )}
      {gain3m !== null && (
        <StatTile
          label="After 3 minutes"
          value={signedCents(gain3m)}
          explain="How far the price was above what a contract cost with its fee, three minutes after the trade."
        />
      )}
    </StatRow>
  )
}

/** Each strategy of a run that trades several, with its own trades only. */
const Parts = ({ parts }: { parts: readonly RunPart[] }) => (
  <Panel title="By strategy">
    <DataTable
      caption="What each strategy of the run made"
      rows={parts}
      keyOf={({ leg, series }) => `${leg} ${series}`}
      columns={[
        {
          head: "Strategy",
          cell: ({ strategy, hash, contracts }) => {
            const path = versionPath(hash)
            return (
              <span>
                {path === null ? (
                  strategy
                ) : (
                  <Link
                    href={path}
                    className="underline underline-offset-4 hover:text-foreground"
                  >
                    {strategy}
                  </Link>
                )}
                <span className="block text-xs text-muted-foreground">
                  {contracts}
                </span>
              </span>
            )
          },
        },
        {
          head: "Edge",
          numeric: true,
          wideOnly: true,
          cell: ({ totals: { edge } }) =>
            edge === null ? "–" : signedCents(edge),
        },
        ...resultColumns<RunPart>((part) => part),
      ]}
    />
  </Panel>
)
