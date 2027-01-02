"use client"

import { Button, buttonVariants } from "@ktrader/ui/components/button"
import { Checkbox } from "@ktrader/ui/components/checkbox"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@ktrader/ui/components/dialog"
import { Skeleton } from "@ktrader/ui/components/skeleton"
import { SelectField } from "@ktrader/ui/kit/field"
import { cn } from "@ktrader/ui/lib/utils"
import { DownloadIcon, PrinterIcon } from "lucide-react"
import * as React from "react"

import {
  type Paper,
  type PaperAsk,
  type PaperShown,
  paperUrl,
  pdfUrl,
  type Turn,
} from "@/app/library/api"
import { Problems } from "@/components/held-back"

import { IsolatedFrame } from "./frame"
import { useAnswer } from "./use-answer"

const PAPERS = [
  { value: "letter", label: "US Letter" },
  { value: "a4", label: "A4" },
] as const
const TURNS = [
  { value: "auto", label: "By itself" },
  { value: "portrait", label: "Upright" },
  { value: "landscape", label: "On its side" },
] as const

const pagesWords = (count: number): string =>
  `${count} ${count === 1 ? "page" : "pages"}`

/**
 * The pages before they are printed. What it shows and the file come from the same layout on the
 * server, so they are the same in every browser. Mounted while it is open.
 */
export function ExportReport({
  id,
  title,
  version,
  onClose,
}: {
  id: string
  title: string
  version: number
  onClose: () => void
}) {
  const [paper, setPaper] = React.useState<Paper>("letter")
  const [turn, setTurn] = React.useState<Turn>("auto")
  /** Null until somebody touches the box: the length of the report and what was asked for decide. */
  const [cover, setCover] = React.useState<boolean | null>(null)
  const ask: PaperAsk = { version, paper, turn, cover }
  const { value, problem, isReading } = useAnswer<PaperShown>(paperUrl(id, ask))
  const box = React.useId()
  const isReady = value !== null && !isReading && problem === null
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="h-[min(56rem,calc(100dvh-2rem))] grid-rows-[auto_minmax(0,1fr)] sm:max-w-5xl">
        <DialogHeader className="pr-8">
          <DialogTitle>Print or save as PDF</DialogTitle>
          <DialogDescription className="truncate">{title}</DialogDescription>
        </DialogHeader>
        <div className="grid min-h-0 grid-rows-[minmax(0,1fr)_auto] gap-4 md:grid-cols-[minmax(0,1fr)_16rem] md:grid-rows-1">
          <div
            aria-busy={isReading}
            className="relative min-h-0 overflow-hidden rounded-lg border bg-muted"
          >
            {value === null ? (
              problem === null && <Skeleton className="size-full" />
            ) : (
              <IsolatedFrame
                title="Pages before they are printed"
                html={value.html}
                className={cn(
                  "size-full",
                  isReading && "opacity-60 transition-opacity"
                )}
              />
            )}
          </div>
          <div className="grid content-start gap-4">
            <div className="grid grid-cols-2 gap-3 md:grid-cols-1">
              <SelectField
                label="Paper"
                value={paper}
                onChange={setPaper}
                choices={PAPERS}
              />
              <SelectField
                label="Direction"
                hint="By itself turns the pages on their side when a table is too wide for an upright page."
                value={turn}
                onChange={setTurn}
                choices={TURNS}
              />
            </div>
            <label htmlFor={box} className="flex items-start gap-2.5">
              <Checkbox
                id={box}
                className="mt-0.5"
                checked={cover ?? value?.hasCover ?? false}
                disabled={value === null}
                onCheckedChange={setCover}
              />
              Cover page and table of contents
            </label>
            <p role="status" className="text-ui text-muted-foreground">
              {value === null
                ? "Laying out the pages"
                : value.hasCover
                  ? `${pagesWords(value.pages)}, ${value.ownPages} without the cover and the contents`
                  : pagesWords(value.pages)}
            </p>
            <Problems problems={problem === null ? [] : [problem]} />
            <div className="grid grid-cols-2 gap-2 md:grid-cols-1">
              {/* A link with no address is no link, so both wait as buttons. */}
              {isReady ? (
                <>
                  <a
                    href={pdfUrl(id, ask, false)}
                    target="_blank"
                    rel="noreferrer"
                    className={cn(buttonVariants(), "touch-target")}
                  >
                    <PrinterIcon aria-hidden="true" />
                    Open to print
                  </a>
                  <a
                    href={pdfUrl(id, ask, true)}
                    download
                    className={cn(
                      buttonVariants({ variant: "outline" }),
                      "touch-target"
                    )}
                  >
                    <DownloadIcon aria-hidden="true" />
                    Download PDF
                  </a>
                </>
              ) : (
                <>
                  <Button disabled className="touch-target">
                    <PrinterIcon aria-hidden="true" />
                    Open to print
                  </Button>
                  <Button variant="outline" disabled className="touch-target">
                    <DownloadIcon aria-hidden="true" />
                    Download PDF
                  </Button>
                </>
              )}
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
