"use client"

import {
  ARTIFACT_KIND_WORDS,
  ARTIFACT_KINDS,
  type ArtifactKind,
} from "@ktrader/capabilities/artifact-kind"
import { Button } from "@ktrader/ui/components/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@ktrader/ui/components/dropdown-menu"
import { Skeleton } from "@ktrader/ui/components/skeleton"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { type Choice, SelectField, TextField } from "@ktrader/ui/kit/field"
import { LibraryIcon } from "@ktrader/ui/kit/icons"
import { fullDate } from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"
import {
  EllipsisIcon,
  MessageSquareIcon,
  PencilIcon,
  PrinterIcon,
  Trash2Icon,
} from "lucide-react"
import Link from "next/link"
import * as React from "react"

import {
  AT_ONCE,
  LIBRARY_URL,
  libraryQuery,
  type LibraryShown,
  pictureUrl,
  type ReportRow,
  type Sort,
} from "@/app/library/api"
import { Problems } from "@/components/held-back"
import { PageHeader } from "@/components/page-header"
import { openChat } from "@/lib/agent/open-chat"

import { DeleteReport, RenameReport } from "./change"
import { ExportReport } from "./export"
import { useAnswer } from "./use-answer"

const KINDS: readonly [
  Choice<ArtifactKind | "all">,
  ...Choice<ArtifactKind>[],
] = [
  { value: "all", label: "All types" },
  ...ARTIFACT_KINDS.map((value) => ({
    value,
    label: value === "other" ? "Other" : ARTIFACT_KIND_WORDS[value],
  })),
]
const TIMES = [
  { value: "0", label: "Any time" },
  { value: "1", label: "Last 24 hours" },
  { value: "7", label: "Last 7 days" },
  { value: "30", label: "Last 30 days" },
  { value: "90", label: "Last 90 days" },
  { value: "365", label: "Last 12 months" },
] as const
const SORTED = [
  { value: "newest", label: "Newest first" },
  { value: "oldest", label: "Oldest first" },
  { value: "name", label: "By name" },
] as const

/** The last word that was typed, once nobody has typed for a moment. */
function useSettled(text: string): string {
  const [settled, setSettled] = React.useState(text)
  React.useEffect(() => {
    const timer = setTimeout(() => setSettled(text), 250)
    return () => clearTimeout(timer)
  }, [text])
  return settled
}

export const LibraryHeader = () => (
  <PageHeader
    title="Library"
    explain="The reports that K Agent made for you. Each keeps the numbers that it was made with. Open one to read it, print it or save it as a PDF."
  />
)

export function LibrarySkeleton() {
  return (
    <>
      <LibraryHeader />
      <Waiting />
    </>
  )
}

const GRID = "grid gap-4 sm:grid-cols-2 xl:grid-cols-3"

const Waiting = () => (
  <div role="status" aria-label="Loading the library" className={GRID}>
    {[0, 1, 2].map((at) => (
      <Skeleton key={at} className="h-72 rounded-xl" />
    ))}
  </div>
)

export function LibraryView() {
  const [typed, setTyped] = React.useState("")
  const search = useSettled(typed)
  const [kind, setKind] = React.useState<ArtifactKind | "all">("all")
  const [time, setTime] = React.useState<(typeof TIMES)[number]["value"]>("0")
  const [sort, setSort] = React.useState<Sort>("newest")
  const [most, setMost] = React.useState(AT_ONCE)
  const [open, setOpen] = React.useState<{
    what: "export" | "rename" | "delete"
    report: ReportRow
  } | null>(null)
  const { value, problem, isReading, again } = useAnswer<LibraryShown>(
    LIBRARY_URL +
      libraryQuery({
        ...{ search, sort, most },
        kind: kind === "all" ? null : kind,
        days: time === "0" ? null : Number(time),
      })
  )
  const close = () => setOpen(null)
  const done = () => {
    close()
    again()
  }

  if (value?.all === 0)
    return (
      <>
        <LibraryHeader />
        <EmptyState
          size="page"
          icon={<LibraryIcon />}
          title="No reports yet"
          description="Ask K Agent for one, such as a report of how your bots did last week. It stays here, to read again, to print or to save as a PDF."
        />
      </>
    )
  return (
    <>
      <LibraryHeader />
      <search className="mb-6 grid grid-cols-2 items-end gap-3 md:grid-cols-[minmax(0,2fr)_repeat(3,minmax(0,1fr))]">
        <TextField
          label="Search"
          value={typed}
          onChange={setTyped}
          placeholder="Name, time or first words"
          maxLength={100}
          className="max-md:col-span-2"
        />
        <SelectField
          label="Type"
          value={kind}
          onChange={setKind}
          choices={KINDS}
        />
        <SelectField
          label="Date"
          value={time}
          onChange={setTime}
          choices={TIMES}
        />
        <SelectField
          label="Sort"
          value={sort}
          onChange={setSort}
          choices={SORTED}
          className="max-md:col-span-2"
        />
      </search>
      <div className="grid gap-4">
        <Problems problems={problem === null ? [] : [problem]} />
        {problem !== null && (
          <Button
            variant="outline"
            className="w-fit touch-target"
            onClick={again}
          >
            Try again
          </Button>
        )}
        {value === null ? (
          problem === null && <Waiting />
        ) : value.found === 0 ? (
          <EmptyState
            title="No report fits"
            description="Try other words, another type or a longer time."
          />
        ) : (
          <>
            <ul aria-label="Reports" aria-busy={isReading} className={GRID}>
              {value.reports.map((report) => (
                <ReportCard
                  key={report.id}
                  report={report}
                  onAct={(what) => setOpen({ what, report })}
                />
              ))}
            </ul>
            <div className="flex items-center justify-between gap-4 text-ui text-muted-foreground">
              <p role="status">
                {value.found === 1 ? "1 report" : `${value.found} reports`}
              </p>
              {value.found > value.reports.length && (
                <Button
                  variant="outline"
                  className="touch-target"
                  disabled={isReading}
                  onClick={() => setMost(most + AT_ONCE)}
                >
                  Show more
                </Button>
              )}
            </div>
          </>
        )}
      </div>
      {open?.what === "export" && (
        <ExportReport
          id={open.report.id}
          title={open.report.title}
          version={open.report.versions.at(-1)?.version ?? 1}
          onClose={close}
        />
      )}
      {open?.what === "rename" && (
        <RenameReport report={open.report} onClose={close} onDone={done} />
      )}
      {open?.what === "delete" && (
        <DeleteReport report={open.report} onClose={close} onDone={done} />
      )}
    </>
  )
}

/** Tall enough for a finger. */
const ENTRY = "pointer-coarse:min-h-11"

function ReportCard({
  report: {
    id,
    title,
    kind,
    period,
    begins,
    updatedTs,
    versions,
    conversation,
  },
  onAct,
}: {
  report: ReportRow
  onAct: (what: "export" | "rename" | "delete") => void
}) {
  return (
    <li className="relative flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card has-[a:focus-visible]:ring-3 has-[a:focus-visible]:ring-ring/50">
      {/* The top of its first page. A picture runs no script. */}
      <div className="h-36 overflow-hidden border-b bg-muted px-6 pt-4">
        {/* eslint-disable-next-line @next/next/no-img-element -- It is drawn for this card, and nothing outside may keep it. */}
        <img
          src={pictureUrl(id, versions.at(-1)?.version ?? 1)}
          alt=""
          loading="lazy"
          className="w-full rounded-t-sm shadow-sm"
        />
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5 p-4">
        <div className="flex items-start gap-2">
          <h2 className="min-w-0 flex-1 text-base leading-snug font-semibold wrap-break-word">
            {/* The whole card leads to the report. What lies above it has a button of its own. */}
            <Link
              href={`/library/${id}`}
              className="outline-none after:absolute after:inset-0"
            >
              {title}
            </Link>
          </h2>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`More for ${title}`}
                  className="relative -mt-1.5 -mr-2 shrink-0 text-muted-foreground touch-target"
                />
              }
            >
              <EllipsisIcon aria-hidden="true" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuItem
                className={ENTRY}
                onClick={() => onAct("export")}
              >
                <PrinterIcon aria-hidden="true" />
                Print or save as PDF
              </DropdownMenuItem>
              <DropdownMenuItem
                className={ENTRY}
                onClick={() => onAct("rename")}
              >
                <PencilIcon aria-hidden="true" />
                Rename
              </DropdownMenuItem>
              {conversation !== null && (
                <DropdownMenuItem
                  className={ENTRY}
                  onClick={() => openChat(conversation)}
                >
                  <MessageSquareIcon aria-hidden="true" />
                  Open the conversation
                </DropdownMenuItem>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem
                variant="destructive"
                className={ENTRY}
                onClick={() => onAct("delete")}
              >
                <Trash2Icon aria-hidden="true" />
                Delete
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <p className="line-clamp-2 text-ui text-soft">{begins}</p>
        <p
          className={cn(
            "mt-auto flex flex-wrap gap-x-3 pt-1 text-xs text-muted-foreground"
          )}
        >
          <span>{ARTIFACT_KIND_WORDS[kind]}</span>
          {period !== null && <span>{period}</span>}
          <span>{fullDate(updatedTs)}</span>
          {versions.length > 1 && <span>{versions.length} versions</span>}
        </p>
      </div>
    </li>
  )
}
