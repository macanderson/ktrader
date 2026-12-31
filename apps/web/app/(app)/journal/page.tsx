import { can } from "@ktrader/db"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { ChevronLeftIcon, ChevronRightIcon, LockIcon } from "lucide-react"
import type { Metadata } from "next"
import Link from "next/link"
import { connection } from "next/server"
import { Suspense } from "react"

import { journalPath, journalRequest, type Show } from "@/app/journal/address"
import { cachedJournal } from "@/app/journal/cached"
import { JournalContracts, JournalFilter } from "@/app/journal/filter"
import { type JournalRead, readJournal } from "@/app/journal/load"
import { SampleNote } from "@/app/journal/sample-note"
import { requestSources } from "@/app/journal/sources"
import { SetupStatus } from "@/components/setup"
import {
  JournalHeader,
  type JournalList,
  JournalSkeleton,
  JournalView,
} from "@/components/views/journal"
import { dayAndTime } from "@/lib/records"

export const metadata: Metadata = { title: "Journal" }

export default function JournalPage({ searchParams }: PageProps<"/journal">) {
  return (
    <>
      <JournalHeader />
      <Suspense fallback={<JournalSkeleton />}>
        <JournalBody searchParams={searchParams} />
      </Suspense>
    </>
  )
}

const KIND: Record<Show, string> = {
  scored:
    "One for each contract: the prediction made with five minutes left, which is the one the score counts.",
  calls: "Only the times ktrader said buy.",
  all: "Every minute of a 15-minute window. For an hourly contract, the scored one, the one before it and the calls.",
}

/** What the list says about its rows: which predictions they are, where they come from and how new they are. */
function listWords(
  show: Show,
  { from, ts }: Pick<JournalRead, "from" | "ts">
): Pick<JournalList, "explain" | "fact"> {
  const source =
    from === "recent"
      ? " From the last hour: without a database nothing older is kept."
      : show === "all"
        ? " Up to a quarter of an hour behind."
        : ""
  return {
    explain: `${KIND[show]}${source}`,
    fact: ts === null ? undefined : `Last written ${dayAndTime(ts)}`,
  }
}

const LINK =
  "inline-flex min-h-6 items-center gap-0.5 rounded-md text-ui font-medium text-soft touch-target hover:text-foreground"

/** Read when the page is asked for. */
async function JournalBody({
  searchParams,
}: Pick<PageProps<"/journal">, "searchParams">) {
  await connection()
  const [params, sources] = await Promise.all([searchParams, requestSources()])
  if (!can(sources.viewer, "journal"))
    return (
      <EmptyState
        size="page"
        icon={<LockIcon />}
        title="The journal is the owner's"
        description="It holds Kalshi's prices, which are for the account holder only."
      />
    )
  const request = journalRequest(params)
  const read = await readJournal(sources, request, (quarter, asked) =>
    cachedJournal(
      sources.sample,
      quarter,
      asked.show,
      asked.before,
      asked.choice
    )
  )
  const { show, before, choice } = request
  const list: JournalList = {
    ...listWords(show, read),
    action: <JournalFilter show={show} choice={choice} />,
    empty:
      show === "calls"
        ? "ktrader has not said buy yet. Wait is the normal answer."
        : "No prediction of this kind has been written yet.",
    footer: (before !== null || read.older !== null) && (
      <nav
        aria-label="More predictions"
        className="mt-4 flex items-center justify-between gap-4"
      >
        {before !== null ? (
          <Link href={journalPath(show, null, choice)} className={LINK}>
            <ChevronLeftIcon aria-hidden="true" className="size-4" />
            Newest
          </Link>
        ) : (
          <span />
        )}
        {read.older !== null && (
          <Link href={journalPath(show, read.older, choice)} className={LINK}>
            Older
            <ChevronRightIcon aria-hidden="true" className="size-4" />
          </Link>
        )}
      </nav>
    ),
  }
  return (
    <>
      <SampleNote sample={sources.sample} />
      <JournalContracts show={show} tickers={read.series} choice={choice} />
      <JournalView
        data={read.data}
        held={read.held}
        problems={read.problems}
        list={list}
        empty={
          read.problems.length > 0
            ? {
                title: "Nothing to show",
                description:
                  "The journal could not be read just now. What was written down is still there.",
              }
            : read.storage === "memory"
              ? {
                  title: "No predictions yet",
                  description:
                    "Nothing is being kept yet. Connect file storage and switch on the scheduled jobs: the settings they need are listed on this page. The first predictions are here a minute later.",
                }
              : undefined
        }
        setup={
          sources.sample === null && (
            <SetupStatus only={["journal", "storage", "jobs"]} />
          )
        }
      />
    </>
  )
}
