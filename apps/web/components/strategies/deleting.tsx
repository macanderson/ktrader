"use client"

import { Button } from "@ktrader/ui/components/button"
import { ActionBar } from "@ktrader/ui/kit/action-bar"
import { Folded } from "@ktrader/ui/kit/folded"
import { dayOfYear } from "@ktrader/ui/lib/format"
import { XIcon } from "lucide-react"
import * as React from "react"

import { changeListed, useRequest } from "@/app/strategies/actions"
import type { DeletedRow, StrategyRow } from "@/app/strategies/load"
import type { StrategyRef } from "@/app/strategies/names"

import { deletedWords, keepsWords } from "./deleting-words"

/** What the page shows after strategies were deleted or put back. */
interface Notice {
  text: string
  /** What "Undo" puts back. */
  undo: StrategyRef[]
}

/**
 * Deleting strategies from the list. It happens at once, because it can be undone here and
 * later on: `DeletedStrategies` puts any of them back.
 */
export function useDeleting() {
  const { busy, ended, isReading, run, forget } = useRequest()
  const [selected, setSelected] = React.useState<readonly StrategyRef[] | null>(
    null
  )
  const [notice, setNotice] = React.useState<Notice | null>(null)
  // The page takes a moment to be read again. What is deleted goes from it right away.
  const [hidden, setHidden] = React.useState<readonly StrategyRef[]>([])
  const remove = async (rows: readonly StrategyRow[]): Promise<void> => {
    const refs = rows.map(({ ref }) => ref)
    setNotice(null)
    const { ok } = await run("delete", () => changeListed("delete", refs))
    if (!ok) return
    setSelected(null)
    setHidden((before) => [...before, ...refs])
    setNotice({ text: deletedWords(rows), undo: refs })
  }
  const restore = async (refs: readonly StrategyRef[]): Promise<void> => {
    const { ok } = await run("restore", () => changeListed("restore", refs))
    if (!ok) return
    setHidden((before) => before.filter((ref) => !refs.includes(ref)))
    setNotice(null)
  }
  return {
    isBusy: busy !== null || isReading,
    /** Null while nobody is choosing. */
    selected,
    select: setSelected,
    toggle: (ref: StrategyRef) =>
      setSelected((before) =>
        before?.includes(ref)
          ? before.filter((one) => one !== ref)
          : [...(before ?? []), ref]
      ),
    isHidden: (ref: StrategyRef) => hidden.includes(ref),
    ...{ remove, restore, notice },
    problem: ended?.ok === false ? ended.text : null,
    close: () => {
      setNotice(null)
      forget()
    },
  }
}

export type Deleting = ReturnType<typeof useDeleting>

/** The bar over the page: how many are chosen, then what was deleted, with the way back. */
export function DeletingBar({
  rows,
  deleting,
}: {
  /** The strategies that the list shows, which is what "All" chooses. */
  rows: readonly StrategyRow[]
  deleting: Deleting
}) {
  const { selected, notice, problem, isBusy } = deleting
  const { select, remove, restore, close } = deleting
  if (selected !== null) {
    const chosen = rows.filter(({ ref }) => selected.includes(ref))
    const isAll = chosen.length === rows.length
    return (
      <ActionBar
        actions={
          <>
            <Button
              variant="ghost"
              onClick={() => select(isAll ? [] : rows.map(({ ref }) => ref))}
              className="touch-target"
            >
              {isAll ? "None" : "All"}
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                select(null)
                close()
              }}
              className="touch-target"
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={isBusy || chosen.length === 0}
              onClick={() => void remove(chosen)}
              className="touch-target"
            >
              Delete{chosen.length > 0 && ` ${chosen.length}`}
            </Button>
          </>
        }
      >
        {problem ?? `${chosen.length} chosen`}
      </ActionBar>
    )
  }
  if (notice === null && problem === null) return null
  return (
    <ActionBar
      actions={
        <>
          {notice && (
            <Button
              variant="outline"
              disabled={isBusy}
              onClick={() => void restore(notice.undo)}
              className="touch-target"
            >
              Undo
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon"
            aria-label="Close"
            onClick={close}
            className="touch-target"
          >
            <XIcon aria-hidden="true" />
          </Button>
        </>
      }
    >
      {problem ?? notice?.text}
    </ActionBar>
  )
}

/** What the owner deleted, folded up at the end of the page, each with the button that puts it back. */
export function DeletedStrategies({
  rows,
  deleting: { isBusy, restore },
}: {
  rows: readonly DeletedRow[]
  deleting: Deleting
}) {
  if (rows.length === 0) return null
  return (
    <Folded title={`Deleted (${rows.length})`}>
      <ul aria-label="Deleted strategies" className="divide-y border-y">
        {rows.map(({ ref, name, deletedTs, assigned }) => (
          <li key={ref} className="flex items-center gap-4 py-2.5">
            <span className="grid min-w-0 flex-1">
              <span className="font-medium text-pretty">{name}</span>
              <span className="text-xs text-muted-foreground">
                {[`Deleted ${dayOfYear(deletedTs)}`, keepsWords(assigned)]
                  .filter((words) => words !== null)
                  .join(". ")}
              </span>
            </span>
            <Button
              variant="outline"
              disabled={isBusy}
              aria-label={`Put back ${name}`}
              onClick={() => void restore([ref])}
              className="touch-target"
            >
              Put back
            </Button>
          </li>
        ))}
      </ul>
    </Folded>
  )
}
