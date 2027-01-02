"use client"

import type { ArtifactCard } from "@ktrader/capabilities/artifact"
import { Button, buttonVariants } from "@ktrader/ui/components/button"
import { cn } from "@ktrader/ui/lib/utils"
import { DownloadIcon, LibraryIcon } from "lucide-react"
import Link from "next/link"
import * as React from "react"

import { askServer } from "@/app/bot/client"
import {
  STATEMENT_CSV_URL,
  STATEMENT_PDF_URL,
  STATEMENT_SAVE_URL,
} from "@/app/reports/api"
import { ownerFetch } from "@/lib/owner/leave"

function Download({
  href,
  isMain,
  children,
}: {
  /** Undefined while there is nothing to download. */
  href: string | undefined
  isMain?: boolean
  children: React.ReactNode
}) {
  return (
    <a
      href={href}
      aria-disabled={href === undefined ? true : undefined}
      download
      className={cn(
        buttonVariants({ variant: isMain ? "default" : "outline" }),
        "touch-target",
        href === undefined && "pointer-events-none opacity-50"
      )}
    >
      <DownloadIcon aria-hidden="true" />
      {children}
    </a>
  )
}

/** The same statement to keep: as a PDF, as tables for a spreadsheet, and in the library. */
export function Keep({
  query,
  hasCash,
}: {
  /** The choice, as in the address. Null while no statement of it is ready. */
  query: string | null
  hasCash: boolean
}) {
  const [saved, setSaved] = React.useState<{
    query: string
    card: ArtifactCard | null
    problem: string | null
  } | null>(null)
  const [isBusy, setBusy] = React.useState(false)
  const save = async (asked: string): Promise<void> => {
    setBusy(true)
    const reply = await askServer<ArtifactCard>(
      ownerFetch,
      STATEMENT_SAVE_URL + asked,
      { method: "POST" }
    )
    setBusy(false)
    setSaved({
      query: asked,
      card: reply.ok ? reply.value : null,
      problem: reply.ok
        ? null
        : reply.refusal === "offline"
          ? "ktrader's server did not answer. Check your connection and try again."
          : reply.refusal.error,
    })
  }
  const list = (name: "trades" | "cash"): string | undefined =>
    query === null
      ? undefined
      : `${STATEMENT_CSV_URL}${query}${query === "" ? "?" : "&"}list=${name}`
  // What was said about another choice is no answer to this one.
  const said = saved?.query === query ? saved : null
  return (
    <div className="grid justify-items-start gap-2 md:justify-items-end">
      <div className="flex flex-wrap gap-2">
        <Download
          isMain
          href={query === null ? undefined : STATEMENT_PDF_URL + query}
        >
          Download PDF
        </Download>
        <Download href={list("trades")}>Trades as CSV</Download>
        {hasCash && <Download href={list("cash")}>Cash as CSV</Download>}
        <Button
          variant="outline"
          className="touch-target"
          disabled={query === null || isBusy}
          onClick={() => query !== null && void save(query)}
        >
          <LibraryIcon aria-hidden="true" />
          {isBusy ? "Saving…" : "Save to library"}
        </Button>
      </div>
      <p role="status" className="text-ui text-muted-foreground empty:hidden">
        {said?.card && (
          <>
            Saved.{" "}
            <Link
              href={`/library/${said.card.id}`}
              className="font-medium text-foreground underline underline-offset-4"
            >
              Open it in the library
            </Link>
          </>
        )}
        {said?.problem}
      </p>
    </div>
  )
}
