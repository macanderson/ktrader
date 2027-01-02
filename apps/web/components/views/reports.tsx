"use client"

import { lastDays } from "@ktrader/core/records/pulse"
import { Skeleton } from "@ktrader/ui/components/skeleton"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { SwitchField, TextField } from "@ktrader/ui/kit/field"
import { Segmented } from "@ktrader/ui/kit/segmented"
import { timeOfDay } from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"
import { KeyRoundIcon } from "lucide-react"
import * as React from "react"

import { askServer } from "@/app/bot/client"
import {
  STATEMENT_URL,
  type StatementAnswer,
  type StatementAsk,
  type StatementMoney,
  statementQuery,
} from "@/app/reports/api"
import { periodOf, type Span, SPAN_LABELS, SPANS } from "@/app/reports/periods"
import { PAPER_MARK, periodWords } from "@/app/reports/words"
import { Problems } from "@/components/held-back"
import { Charts } from "@/components/reports/charts"
import { BotChoice } from "@/components/reports/choice"
import { Entries } from "@/components/reports/entries"
import { Keep } from "@/components/reports/keep"
import { Lists } from "@/components/reports/lists"
import {
  Cash,
  Groups,
  LiveAgainstTests,
  OpenThen,
  TradingNumbers,
} from "@/components/reports/numbers"
import { PulseTiles } from "@/components/pulse-tiles"
import { ownerFetch } from "@/lib/owner/leave"

type Days = { from: string; to: string }

/**
 * The statement for a choice. While the next one is read, the one before stays on the
 * page, so a change of the days does not blank it.
 */
function useStatement(
  query: string | null,
  /** Goes up when something was changed that the statement shows. */
  round: number
): {
  answer: StatementAnswer | null
  problem: string | null
  isReading: boolean
} {
  const [read, setRead] = React.useState<{
    query: string
    round: number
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
            ? { query, round, answer: reply.value, problem: null }
            : {
                ...{ query, round },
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
  }, [query, round])
  return {
    answer: read?.answer ?? null,
    problem: read?.problem ?? null,
    isReading:
      query !== null && (read?.query !== query || read.round !== round),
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
          The statement of your account or of any bot: what the trades made,
          every confirmation, and the cash.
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
 * The statement of the account at Kalshi, or of bots on paper, for any time frame: the numbers to watch against
 * the period before, charts, every trade and confirmation, and the same as a PDF.
 * It begins as the owner wants a statement by default: without the trades placed by hand,
 * and without balances.
 */
export function ReportsView({ today }: { today: string }) {
  const [span, setSpan] = React.useState<Span>("month")
  const [own, setOwn] = React.useState<Days>(() => lastDays(today, 30))
  const [manual, setManual] = React.useState(false)
  const [balances, setBalances] = React.useState(false)
  const [money, setMoney] = React.useState<StatementMoney>("real")
  const [bots, setBots] = React.useState<string[] | null>(null)
  const [round, setRound] = React.useState(0)

  const days = span === "custom" ? own : periodOf(span, today)
  const isBackwards = days.from !== null && days.from > days.to
  const isPaper = money === "paper"
  // The bots with real money share one balance, and a paper account holds no trade by hand.
  const isWhole = isPaper || bots === null
  const ask: StatementAsk = {
    ...{ ...days, money, bots },
    manual: manual && !isPaper && bots === null,
    balances: balances && isWhole,
  }
  const query = isBackwards ? null : statementQuery(ask)
  const { answer, problem, isReading } = useStatement(query, round)
  const ready = answer?.state === "ready" ? answer : null

  return (
    <>
      <ReportsHeader>
        <Keep
          query={ready && !isReading ? query : null}
          hasCash={ready?.statement.ledger != null}
        />
      </ReportsHeader>

      <div className="mb-8 grid gap-5">
        <div className="flex flex-wrap items-center gap-x-8 gap-y-3">
          <Segmented<StatementMoney>
            label="Which money"
            value={money}
            onChange={(next) => {
              setMoney(next)
              setBots(null)
            }}
            segments={[
              { value: "real", label: "Real money" },
              { value: "paper", label: "Paper" },
            ]}
          />
          {ready?.money === money && ready.bots.length > 0 && (
            <BotChoice
              money={money}
              bots={ready.bots}
              chosen={bots ?? ready.chosen.map(({ id }) => id)}
              onChange={setBots}
            />
          )}
        </div>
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
          {!isPaper && bots === null && (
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
          )}
          {isWhole && (
            <SwitchField
              label="Balances, deposits and withdrawals"
              hint="Off, the page and the PDF show profit alone, and no amount of cash. On, they also show what the account held, and the money paid in and taken out."
              checked={balances}
              onChange={setBalances}
            />
          )}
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
              : answer.state === "no_records"
                ? "No record of the bots on paper"
                : answer.state === "wrong_bots"
                  ? "No statement of these bots"
                  : isPaper
                    ? "The record did not answer"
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
          <Problems
            problems={[
              ...answer.problems,
              ...answer.statement.unread.map(
                ({ list, problem: why }) =>
                  `Not in this statement: ${list}. ${why}.`
              ),
            ]}
          />
          <p className="-mb-4 text-ui text-muted-foreground" aria-live="polite">
            {answer.money === "paper" && (
              <span className="font-medium text-foreground">
                {PAPER_MARK}
                {" · "}
              </span>
            )}
            <span className="font-medium text-foreground">
              {periodWords(answer.statement.period)}
            </span>
            {" · "}
            {isReading
              ? "Reading…"
              : `Read from ${answer.money === "paper" ? "ktrader's record" : "Kalshi"} at ${timeOfDay(answer.readTs)}`}
          </p>
          <PulseTiles pulse={answer.statement.pulse} />
          <Charts statement={answer.statement} />
          <LiveAgainstTests ready={answer} />
          <div className="grid gap-x-12 gap-y-10 xl:grid-cols-2">
            <TradingNumbers ready={answer} />
            <div className="grid content-start gap-y-10">
              <Cash ready={answer}>
                {answer.money === "real" && (
                  <Entries
                    today={today}
                    onChange={() => setRound((count) => count + 1)}
                  />
                )}
              </Cash>
              <Groups ready={answer} />
              <OpenThen ready={answer} />
            </div>
          </div>
          <Lists ready={answer} />
        </div>
      )}
    </>
  )
}
