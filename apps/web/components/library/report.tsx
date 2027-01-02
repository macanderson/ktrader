"use client"

import { Button, buttonVariants } from "@ktrader/ui/components/button"
import { Skeleton } from "@ktrader/ui/components/skeleton"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { InlineSelect } from "@ktrader/ui/kit/field"
import { LibraryIcon } from "@ktrader/ui/kit/icons"
import { fullDate, timeOfDay } from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"
import {
  ChevronLeftIcon,
  MessageSquareIcon,
  PencilIcon,
  PrinterIcon,
  Trash2Icon,
} from "lucide-react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { useTheme } from "next-themes"
import * as React from "react"

import { type ReportShown, reportShownUrl } from "@/app/library/api"
import { Problems } from "@/components/held-back"
import { openChat } from "@/lib/agent/open-chat"

import { DeleteReport, RenameReport } from "./change"
import { ExportReport } from "./export"
import { IsolatedFrame } from "./frame"
import { useAnswer } from "./use-answer"

/** What is left of the window below the bar and the controls. The report scrolls by itself. */
const FRAME = "h-[calc(100dvh-15rem)] min-h-96 w-full md:h-[calc(100dvh-11rem)]"

const BackLink = () => (
  <Link
    href="/library"
    className="-ml-1 inline-flex min-h-6 items-center gap-0.5 rounded-md px-1 text-ui font-medium text-soft touch-target hover:text-foreground"
  >
    <ChevronLeftIcon aria-hidden="true" className="size-4" />
    Library
  </Link>
)

export const ReportSkeleton = () => (
  <div className="grid gap-4">
    <BackLink />
    <div role="status" aria-label="Loading the report">
      <Skeleton className={cn(FRAME, "rounded-xl")} />
    </div>
  </div>
)

/** One report: its page in an isolated frame, and what can be done with it. */
export function ReportView({ id }: { id: string }) {
  const { resolvedTheme } = useTheme()
  const router = useRouter()
  const [version, setVersion] = React.useState<number | null>(null)
  const [open, setOpen] = React.useState<"export" | "rename" | "delete" | null>(
    null
  )
  const { value, problem, reason, isReading, again } = useAnswer<ReportShown>(
    reportShownUrl(id, version, resolvedTheme === "dark" ? "dark" : "light")
  )
  const close = () => setOpen(null)

  if (reason === "no_report")
    return (
      <div className="grid gap-4">
        <BackLink />
        <EmptyState
          size="page"
          icon={<LibraryIcon />}
          title="This report is not here"
          description="It was deleted, or it is not in your library."
          action={
            <Link
              href="/library"
              className={cn(
                buttonVariants({ variant: "outline" }),
                "touch-target"
              )}
            >
              See all reports
            </Link>
          }
        />
      </div>
    )
  if (value === null)
    return problem === null ? (
      <ReportSkeleton />
    ) : (
      <div className="grid gap-4">
        <BackLink />
        <Problems problems={[problem]} />
        <Button
          variant="outline"
          className="w-fit touch-target"
          onClick={again}
        >
          Try again
        </Button>
      </div>
    )
  const { report } = value
  const { conversation, title, versions } = report
  return (
    <div className="grid gap-4">
      <h1 className="sr-only">{title}</h1>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <BackLink />
        {versions.length > 1 && (
          <InlineSelect
            label="Version"
            value={String(value.version)}
            onChange={(next) => setVersion(Number(next))}
            choices={versions.toReversed().map((one) => ({
              value: String(one.version),
              label: `Version ${one.version}, ${fullDate(one.madeTs)}, ${timeOfDay(one.madeTs)}`,
            }))}
          />
        )}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {conversation !== null && (
            <Button
              variant="ghost"
              className="touch-target max-sm:size-9 max-sm:px-0"
              onClick={() => openChat(conversation)}
            >
              <MessageSquareIcon aria-hidden="true" />
              <span className="max-sm:sr-only">Conversation</span>
            </Button>
          )}
          <Button
            variant="ghost"
            className="touch-target max-sm:size-9 max-sm:px-0"
            onClick={() => setOpen("rename")}
          >
            <PencilIcon aria-hidden="true" />
            <span className="max-sm:sr-only">Rename</span>
          </Button>
          <Button
            variant="ghost"
            className="touch-target max-sm:size-9 max-sm:px-0"
            onClick={() => setOpen("delete")}
          >
            <Trash2Icon aria-hidden="true" />
            <span className="max-sm:sr-only">Delete</span>
          </Button>
          <Button className="touch-target" onClick={() => setOpen("export")}>
            <PrinterIcon aria-hidden="true" />
            Print or PDF
          </Button>
        </div>
      </div>
      <Problems problems={problem === null ? [] : [problem]} />
      <div
        aria-busy={isReading}
        className="overflow-hidden rounded-xl border bg-card"
      >
        <IsolatedFrame title={title} html={value.html} className={FRAME} />
      </div>
      {open === "export" && (
        <ExportReport
          {...{ id, title }}
          version={value.version}
          onClose={close}
        />
      )}
      {open === "rename" && (
        <RenameReport
          report={report}
          onClose={close}
          onDone={() => {
            close()
            again()
          }}
        />
      )}
      {open === "delete" && (
        <DeleteReport
          report={report}
          onClose={close}
          onDone={() => router.push("/library")}
        />
      )}
    </div>
  )
}
