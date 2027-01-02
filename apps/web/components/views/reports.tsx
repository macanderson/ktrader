"use client"

import { lastDays } from "@ktrader/core/records/pulse"
import { buttonVariants } from "@ktrader/ui/components/button"
import { Skeleton } from "@ktrader/ui/components/skeleton"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { SwitchField, TextField } from "@ktrader/ui/kit/field"
import { Segmented } from "@ktrader/ui/kit/segmented"
import { timeOfDay } from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"
import { DownloadIcon, KeyRoundIcon } from "lucide-react"
import * as React from "react"

import { askServer } from "@/app/bot/client"
import {
  STATEMENT_PDF_URL,
  STATEMENT_URL,
  type StatementAnswer,
  type StatementAsk,
  statementQuery,
} from "@/app/reports/api"
import { periodOf, type Span, SPAN_LABELS, SPANS } from "@/app/reports/periods"
import { periodWords } from "@/app/reports/words"
import { Problems } from "@/components/held-back"
import { Charts } from "@/components/reports/charts"
import { BySeries, Lists } from "@/components/reports/lists"
import { PulseTiles } from "@/components/pulse-tiles"
import { Cash, MoreNumbers } from "@/components/reports/summary"
import { ownerFetch } from "@/lib/owner/leave"

type Days = { from: string; to: string }

/**
 * The statement for a choice. While the next one is read, the one before stays on the
 * page, so a change of the days does not blank it.
 */
function useStatement(query: string | null): {
  answer: StatementAnswer | null
  problem: string | null
  isReading: boolean
} {
  const [read, setRead] = React.useState<{
    query: string
    answer: StatementAnswer | null
    problem: string | null
  } | null>(null)
  React.useEffect(() => {
    if (query === null) return
    // An answer that comes after the next choice is dropped. The request is not stopped:
    // the server keeps the ledger, so the answer costs it nothing.
    let isStale = false
    void askServer<StatementAnswer>(ownerFetch, STATEMENT_URL + query, {}).then(
      (reply) => {
        if (isStale) return
        setRead((before) =>
          reply.ok
            ? { query, answer: reply.value, problem: null }
            : {
                query,
                answer: before?.answer ?? null,
                problem:
                  reply.refusal === "offline"
                    ? "The server did not answer. What you see is from before."
                    : reply.refusal.error,
              }
        )
      }
    )
    return () => {
      isStale = true
    }
  }, [query])
  return {
    answer: read?.answer ?? null,
    problem: read?.problem ?? null,
    isReading: query !== null && read?.query !== query,
  }
}

/** The two days of a time frame of the owner's own. What is half typed stays here. */
function OwnDays({
  shown,
  last,
  onDays,
}: {
  shown: Days
  /** Today. */
  last: string
  onDays: (days: Days) => void
}) {
  const [typed, setTyped] = React.useState(shown)
  const type = (next: Days): void => {
    setTyped(next)
    if (next.from !== "" && next.to !== "") onDays(next)
  }
  return (
    <div className="grid max-w-md grid-cols-2 gap-4">
      <TextField
        label="First day"
        type="date"
        value={typed.from}
        max={last}
        onChange={(from) => type({ ...typed, from })}
      />
      <TextField
        label="Last day"
        type="date"
        value={typed.to}
        max={last}
        error={
          shown.from > shown.to
            ? "It is before the first day. Pick a later one."
            : undefined
        }
        onChange={(to) => type({ ...typed, to })}
      />
    </div>
  )
}

export function ReportsHeader({ children }: { children?: React.ReactNode }) {
  return (
    <header className="mb-6 flex flex-wrap items-end justify-between gap-x-8 gap-y-4">
      <div className="min-w-0">
        <h1 className="text-2xl display">Reports</h1>
        <p className="mt-1 text-ui text-muted-foreground">
          Your account at Kalshi: what the trades made, every confirmation, and
          a statement to keep.
        </p>
      </div>
      {children}
    </header>
  )
}

export function ReportsSkeleton() {
  return (
    <>
      <ReportsHeader />
      <Waiting />
    </>
  )
}

function Waiting() {
  return (
    <div aria-busy="true" className="grid gap-8">
      <span className="sr-only">Reading your account at Kalshi</span>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,13rem),1fr))] gap-4">
        {Array.from({ length: 7 }, (_, at) => (
          <Skeleton key={at} className="h-32 rounded-xl" />
        ))}
      </div>
      <div className="grid gap-8 xl:grid-cols-2">
        <Skeleton className="h-64 rounded-xl" />
        <Skeleton className="h-64 rounded-xl" />
      </div>
    </div>
  )
}

/**
 * The statement of the account at Kalshi for any time frame: the numbers to watch against
 * the period before, charts, every trade and confirmation, and the same as a PDF.
 * It begins as the owner wants a statement by default: without the trades placed by hand,
 * and without balances.
 */
export function ReportsView({ today }: { today: string }) {
  const [span, setSpan] = React.useState<Span>("month")
  const [own, setOwn] = React.useState<Days>(() => lastDays(today, 30))
  const [manual, setManual] = React.useState(false)
  const [balances, setBalances] = React.useState(false)

  const days = span === "custom" ? own : periodOf(span, today)
  const isBackwards = days.from !== null && days.from > days.to
  const ask: StatementAsk = { ...days, manual, balances }
  const query = isBackwards ? null : statementQuery(ask)
  const { answer, problem, isReading } = useStatement(query)
  const ready = answer?.state === "ready" ? answer : null

  return (
    <>
      <ReportsHeader>
        <a
          href={ready && query !== null ? STATEMENT_PDF_URL + query : undefined}
          aria-disabled={ready ? undefined : true}
          download
          className={cn(
            buttonVariants(),
            "touch-target",
            !ready && "pointer-events-none opacity-50"
          )}
        >
          <DownloadIcon aria-hidden="true" />
          Download PDF
        </a>
      </ReportsHeader>

      <div className="mb-8 grid gap-5">
        <div className="-mx-4 overflow-x-auto px-4 md:mx-0 md:px-0">
          <Segmented<Span>
            label="Time frame"
            value={span}
            onChange={setSpan}
            className="w-max"
            segments={SPANS.map((value) => ({
              value,
              label: SPAN_LABELS[value],
            }))}
          />
        </div>
        {span === "custom" && (
          <OwnDays shown={own} last={today} onDays={setOwn} />
        )}
        <div className="flex flex-wrap gap-x-10 gap-y-4">
          <SwitchField
            label="Trades placed by hand"
            hint="Off, the statement counts only what ktrader's bots traded. On, it also counts the orders that you placed yourself at Kalshi."
            checked={manual}
            onChange={setManual}
            fact={
              ready && !ready.statement.tellsManual
                ? "Kalshi's lists did not say who placed every order, so all trades are counted."
                : ready && !manual && ready.statement.leftOut.trades > 0
                  ? `${ready.statement.leftOut.trades} left out`
                  : undefined
            }
          />
          <SwitchField
            label="Balances, deposits and withdrawals"
            hint="Off, the page and the PDF show profit alone, and no amount of cash. On, they also show what the account held, and the money paid in and taken out."
            checked={balances}
            onChange={setBalances}
          />
        </div>
      </div>

      {problem !== null && (
        <div className="mb-6">
          <Problems problems={[problem]} />
        </div>
      )}

      {answer === null ? (
        problem === null && <Waiting />
      ) : answer.state !== "ready" ? (
        <EmptyState
          size="page"
          icon={<KeyRoundIcon />}
          title={
            answer.state === "no_key"
              ? "No key to read the account"
              : "Kalshi did not answer"
          }
          description={answer.problem}
        />
      ) : (
        <div
          aria-busy={isReading || undefined}
          className={cn(
            "grid gap-y-10 transition-opacity",
            isReading && "opacity-60"
          )}
        >
          <p className="-mb-4 text-ui text-muted-foreground" aria-live="polite">
            <span className="font-medium text-foreground">
              {periodWords(answer.statement.period)}
            </span>
            {" · "}
            {isReading
              ? "Reading…"
              : `Read from Kalshi at ${timeOfDay(answer.readTs)}`}
          </p>
          <PulseTiles pulse={answer.statement.pulse} />
          <Charts statement={answer.statement} />
          {answer.statement.cash && <Cash cash={answer.statement.cash} />}
          <div className="grid gap-x-12 gap-y-10 xl:grid-cols-2">
            <MoreNumbers
              stats={answer.statement.stats}
              fall={answer.statement.fall}
            />
            <BySeries series={answer.statement.series} />
          </div>
          <Lists statement={answer.statement} />
        </div>
      )}
    </>
  )
}
