"use client"

/**
 * Which strategies users can trade: every version and every saved rule, with what is known of
 * it, and who has it. The form of one is in `sharing-form.tsx`. Nothing is saved before "Save".
 */
import { Button } from "@ktrader/ui/components/button"
import { Input } from "@ktrader/ui/components/input"
import { Skeleton } from "@ktrader/ui/components/skeleton"
import { Segmented } from "@ktrader/ui/kit/segmented"
import { cn } from "@ktrader/ui/lib/utils"
import * as React from "react"

import { wordsOf } from "@/lib/agent/client"
import type { SharingShown } from "@/lib/sharing/api"
import { readSharing } from "@/lib/sharing/client"
import { groupsOf } from "@/lib/sharing/rows"

import { SharingStrategy } from "./sharing-strategy"

export function SharingSettings() {
  const [shown, setShown] = React.useState<SharingShown | null>(null)
  const [problem, setProblem] = React.useState<string | null>(null)
  const read = React.useCallback(
    () =>
      readSharing().then(
        (next) => {
          setShown(next)
          setProblem(null)
        },
        (error: unknown) => {
          setProblem(wordsOf(error))
        }
      ),
    []
  )
  React.useEffect(() => void read(), [read])
  if (shown)
    return <SharingList shown={shown} problem={problem} onChanged={read} />
  if (problem === null)
    return (
      <div role="status" className="grid gap-4">
        <span className="sr-only">Loading your strategies</span>
        <Skeleton className="h-9" />
        <Skeleton className="h-20" />
        <Skeleton className="h-20" />
      </div>
    )
  return (
    <div className="grid justify-items-start gap-3">
      <p role="alert">{problem}</p>
      <Button
        variant="outline"
        className="touch-target"
        onClick={() => {
          setProblem(null)
          void read()
        }}
      >
        Try again
      </Button>
    </div>
  )
}

type Filter = "all" | "shared"

export function SharingList({
  shown,
  problem,
  onChanged,
}: {
  shown: SharingShown
  /** Why it could not be read again. */
  problem: string | null
  /** Reads the list again. */
  onChanged: () => Promise<void>
}) {
  const [filter, setFilter] = React.useState<Filter>("all")
  const [text, setText] = React.useState("")
  const groups = groupsOf(shown.rows, { onlyShared: filter === "shared", text })
  const notes = problem ? [problem, ...shown.problems] : shown.problems
  return (
    <div className="grid gap-6">
      {notes.map((note) => (
        <p key={note} role="status" className="rounded-lg bg-warn-wash p-3">
          {note}
        </p>
      ))}
      {shown.users.length === 0 && (
        <p className="rounded-lg bg-muted p-3">
          Nobody else uses ktrader yet. What you share with all users is there
          for whoever comes later.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Segmented<Filter>
          label="Which strategies to show"
          value={filter}
          onChange={setFilter}
          segments={[
            { value: "all", label: "All" },
            { value: "shared", label: "Shared" },
          ]}
        />
        <Input
          type="search"
          aria-label="Find a strategy"
          placeholder="Find a strategy"
          value={text}
          onChange={(event) => {
            setText(event.target.value)
          }}
          className="min-w-48 flex-1 touch-target"
        />
      </div>
      {groups.length === 0 && (
        <p className="text-soft">
          {text.trim() !== ""
            ? "No strategy has this in its name."
            : filter === "shared"
              ? "Nothing is shared with anybody."
              : "There is no strategy yet."}
        </p>
      )}
      {groups.map(({ group, rows }) => (
        <section key={group} aria-label={group}>
          <h3 className="mb-2 font-medium">{group}</h3>
          <ul className={cn("divide-y rounded-xl border")}>
            {rows.map((row) => (
              <SharingStrategy
                key={row.strategy}
                row={row}
                users={shown.users}
                onChanged={onChanged}
              />
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}
