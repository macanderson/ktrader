"use client"

import { STOP_WORDS } from "@ktrader/ui/lib/words"

import type { RunLine } from "@/app/bots/api"
import { momentWords } from "@/app/bot/words"
import { type Column, DataTable } from "@/components/data-table"
import { resultColumns } from "@/components/result-columns"

/** How a run ended, or that it goes on. */
export const endWords = ({
  endedTs,
  stopReason,
}: Pick<RunLine, "endedTs" | "stopReason">): string =>
  endedTs === null
    ? "Still open"
    : `${stopReason ? STOP_WORDS[stopReason].title : "Ended"}, ${momentWords(endedTs)}`

/** Runs, newest first: what each one made, and how that compares with the tests. */
export function RunTable<Run extends RunLine>({
  caption,
  runs,
  about,
  action,
}: {
  caption: string
  runs: readonly Run[]
  /** What stands under the moment a run began. */
  about: (run: Run) => React.ReactNode
  action?: Pick<Column<Run>, "head" | "cell" | "action">
}) {
  return (
    <DataTable
      caption={caption}
      rows={runs}
      keyOf={({ id }) => id}
      columns={[
        {
          head: "Run",
          cell: (run) => (
            <span>
              <span className="block font-medium tabular-nums">
                {momentWords(run.startedTs)}
              </span>
              <span className="block text-xs text-muted-foreground">
                {about(run)}
              </span>
            </span>
          ),
        },
        ...resultColumns<Run>((run) => run),
        ...(action ? [{ numeric: true, ...action }] : []),
      ]}
    />
  )
}
