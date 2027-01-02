"use client"

/** The list of sessions: conversations and coding sessions, in groups, a few rows at a time. */
import { Button } from "@ktrader/ui/components/button"
import { Skeleton } from "@ktrader/ui/components/skeleton"
import { Explain } from "@ktrader/ui/kit/explain"
import { Segmented } from "@ktrader/ui/kit/segmented"
import { cn } from "@ktrader/ui/lib/utils"
import { ArrowLeftIcon, ChevronRightIcon, SquarePenIcon } from "lucide-react"
import * as React from "react"

import { StatusDot } from "@/components/agent/sessions/dot"
import { SessionMenu } from "@/components/agent/sessions/menu"
import {
  pullWords,
  SessionMeta,
  whenWords,
} from "@/components/agent/sessions/meta"
import type { SessionListState, SessionStore } from "@/lib/agent/session-store"
import {
  costWords,
  type SessionGroup,
  type SessionRow,
  type SessionsShown,
} from "@/lib/agent/sessions"

export interface SessionListActions {
  onOpen: (row: SessionRow) => void
  onNew: () => void
  onBack: () => void
  /** A session is gone. The one that is open may be it. */
  onDeleted: (row: SessionRow) => void
}

export function SessionList({
  store,
  state,
  openId,
  opening,
  openProblem,
  actions,
}: {
  store: SessionStore
  state: SessionListState
  /** The conversation behind the list. */
  openId: string
  /** The one that is being loaded. */
  opening: string | null
  openProblem: string | null
  actions: SessionListActions
}) {
  const { view, shown, isArchivedShown, isChanging } = state
  const [rowProblem, setRowProblem] = React.useState<string | null>(null)
  const back = React.useRef<HTMLButtonElement>(null)
  React.useEffect(() => back.current?.focus(), [])
  const problems = [openProblem, rowProblem, state.problem, shown?.problem]
  return (
    <section
      aria-label="Sessions"
      className="absolute inset-0 flex flex-col bg-inherit"
    >
      <header className="flex shrink-0 items-center gap-2 border-b py-2 pr-14 pl-2">
        <Button
          ref={back}
          variant="ghost"
          size="icon"
          aria-label="Back to the conversation"
          className="touch-target"
          onClick={actions.onBack}
        >
          <ArrowLeftIcon aria-hidden="true" />
        </Button>
        <h2 className="mr-auto text-base font-medium">Sessions</h2>
        <Button
          variant="outline"
          className="touch-target"
          onClick={actions.onNew}
        >
          <SquarePenIcon aria-hidden="true" />
          New
        </Button>
      </header>
      <div className="flex shrink-0 flex-wrap gap-2 px-4 pt-3 pb-1">
        <Segmented
          label="Which sessions"
          segments={[
            { value: "all", label: "All" },
            { value: "chat", label: "Chats" },
            { value: "coding", label: "Coding" },
          ]}
          value={view.kind}
          onChange={(kind) => store.choose({ kind })}
          className="pointer-coarse:my-1"
        />
        <Segmented
          label="Group by"
          segments={[
            { value: "time", label: "Time" },
            { value: "topic", label: "Topic" },
          ]}
          value={view.by}
          onChange={(by) => store.choose({ by })}
          className="pointer-coarse:my-1"
        />
      </div>
      <div
        aria-busy={shown === null || isChanging}
        className={cn(
          "min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-[max(1rem,env(safe-area-inset-bottom))] transition-opacity",
          isChanging && "opacity-60"
        )}
      >
        {shown && shown.coding !== null && shown.coding.count > 0 && (
          <Total {...shown.coding} />
        )}
        {problems.map(
          (problem, index) =>
            problem && (
              <p
                key={index}
                role="alert"
                className="mx-2 my-2 rounded-lg bg-warn-wash px-3 py-2 text-ui"
              >
                {problem}
              </p>
            )
        )}
        {shown === null ? (
          state.problem === null && <Waiting />
        ) : shown.groups.length === 0 ? (
          <p className="px-2 py-10 text-center text-muted-foreground">
            {shown.archived > 0
              ? "All sessions are archived."
              : view.kind === "coding"
                ? "No coding sessions yet. Ask the agent to build or repair something."
                : "No sessions yet. Write a message to begin one."}
          </p>
        ) : (
          shown.groups.map((group) => (
            <Group
              key={group.id}
              group={group}
              now={state.readAt}
              openId={openId}
              opening={opening}
              isLoading={state.loading === group.id}
              onToggle={() => store.toggle(group.id)}
              onMore={() => void store.more(group.id)}
              rowActions={{
                onOpen: actions.onOpen,
                onProblem: setRowProblem,
                onChanged: store.again,
                onDeleted(row) {
                  store.again()
                  actions.onDeleted(row)
                },
              }}
            />
          ))
        )}
        {shown && (shown.archived > 0 || isArchivedShown) && (
          <Button
            variant="ghost"
            aria-pressed={isArchivedShown}
            className="mt-2 text-muted-foreground touch-target"
            onClick={() => store.showArchived(!isArchivedShown)}
          >
            {isArchivedShown
              ? "Hide archived"
              : `Show archived (${shown.archived})`}
          </Button>
        )}
      </div>
    </section>
  )
}

function Total({
  count,
  costUsd,
  isCostReported,
}: NonNullable<SessionsShown["coding"]>) {
  return (
    <p className="flex items-center gap-1 px-2 py-1.5 text-xs text-muted-foreground">
      <span className="figure">
        {count} coding {count === 1 ? "session" : "sessions"},{" "}
        {costWords(costUsd, isCostReported)} in total
      </span>
      <Explain about="the cost of coding sessions">
        What the models cost so far, in all coding sessions together, deleted
        ones included. “About” means that a part is a careful guess: the
        provider did not say what a step cost, mostly because it was cut off.
      </Explain>
    </p>
  )
}

/** Before the first answer. */
function Waiting() {
  return (
    <div role="status" className="grid gap-4 px-2 py-4">
      <span className="sr-only">Loading the sessions</span>
      {[1, 2, 3, 4, 5].map((n) => (
        <div key={n} className="grid gap-1.5">
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-3 w-2/5" />
        </div>
      ))}
    </div>
  )
}

interface RowActions {
  onOpen: (row: SessionRow) => void
  onProblem: (problem: string | null) => void
  onChanged: () => void
  onDeleted: (row: SessionRow) => void
}

const HIDDEN_STATES = ["waiting", "failed", "working"] as const

function Group({
  group: { title, count, states, rows, next },
  now,
  openId,
  opening,
  isLoading,
  onToggle,
  onMore,
  rowActions,
}: {
  group: SessionGroup
  now: number
  openId: string
  opening: string | null
  isLoading: boolean
  onToggle: () => void
  onMore: () => void
  rowActions: RowActions
}) {
  const isOpen = rows.length > 0
  const headingId = React.useId()
  const left = count - rows.length
  return (
    <section aria-labelledby={headingId} className="pt-1">
      <h3 id={headingId}>
        <button
          type="button"
          aria-expanded={isOpen}
          onClick={onToggle}
          className="flex min-h-9 w-full items-center gap-2 rounded-md px-2 text-left text-ui font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-11"
        >
          <ChevronRightIcon
            aria-hidden="true"
            className={cn(
              "size-4 shrink-0 motion-safe:transition-transform",
              isOpen && "rotate-90"
            )}
          />
          <span className="truncate">{title}</span>
          <span className="figure font-normal">{count}</span>
          {!isOpen &&
            HIDDEN_STATES.map(
              (status) =>
                states[status] > 0 && (
                  <span
                    key={status}
                    className="inline-flex items-center gap-1 font-normal"
                  >
                    <StatusDot status={status} isNamed />
                    <span className="figure">{states[status]}</span>
                  </span>
                )
            )}
        </button>
      </h3>
      {isOpen && (
        <ul>
          {rows.map((row) => (
            <Row
              key={`${row.kind}.${row.id}`}
              row={row}
              now={now}
              isCurrent={row.kind === "chat" && row.id === openId}
              isOpening={row.id === opening}
              {...rowActions}
            />
          ))}
        </ul>
      )}
      {isOpen && next !== null && (
        <Button
          variant="ghost"
          size="sm"
          disabled={isLoading}
          className="ml-6 text-muted-foreground touch-target"
          onClick={onMore}
        >
          <span>
            {isLoading ? "Loading" : "Read more"}
            <span className="sr-only"> of {title}</span>
            {!isLoading && `, ${left} left`}
          </span>
        </Button>
      )}
    </section>
  )
}

function Row({
  row,
  now,
  isCurrent,
  isOpening,
  onOpen,
  onProblem,
  onChanged,
  onDeleted,
}: {
  row: SessionRow
  now: number
  isCurrent: boolean
  isOpening: boolean
} & RowActions) {
  const { title, status, note, updatedTs, coding } = row
  return (
    <li
      className={cn(
        "flex items-start gap-1 rounded-lg hover:bg-muted/60",
        isCurrent && "bg-muted"
      )}
    >
      <button
        type="button"
        aria-current={isCurrent ? "true" : undefined}
        onClick={() => onOpen(row)}
        className="flex min-h-11 min-w-0 flex-1 items-start gap-2.5 rounded-lg py-2 pl-2.5 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <StatusDot status={status} className="mt-1.5" />
        <span className="grid min-w-0 flex-1 gap-0.5">
          <span className="truncate font-medium">{title}</span>
          <SessionMeta row={row}>
            {coding?.pull && <span>{pullWords(coding.pull)}</span>}
            <span className="figure">
              {isOpening ? "Opening" : whenWords(updatedTs, now)}
            </span>
          </SessionMeta>
          {note !== null && (
            <span className="line-clamp-2 text-xs break-words text-soft">
              {note}
            </span>
          )}
        </span>
      </button>
      <SessionMenu
        row={row}
        onProblem={onProblem}
        onChanged={onChanged}
        onDeleted={() => onDeleted(row)}
      />
    </li>
  )
}
