import { connection } from "next/server"

import { SampleNote } from "@/app/journal/sample-note"
import { Problems } from "@/components/held-back"
import { ExperimentsLocked, LabLoading } from "@/components/lab/states"
import { NoAnswer } from "@/components/no-answer"
import { isPractice, type Params } from "@/lib/lab/experiments/address"
import { practiceSearch } from "@/lib/lab/search/practice"
import { pageReading } from "@/server/pages/ask"

import { SearchView } from "./view"

/** How the search for strategies stands: `/lab/search`. An agent gets the same from `search_read`. */
export async function LabSearch({
  searchParams,
}: {
  searchParams: Promise<Params>
}) {
  await connection()
  const params = await searchParams
  const read = await pageReading("labSearch", null)
  if (!read.ok) return <NoAnswer why={read.why} />
  if (!read.value) return <ExperimentsLocked />
  if (isPractice(params))
    return (
      <>
        <SampleNote sample="practice" />
        <SearchView search={practiceSearch} isPractice />
      </>
    )
  return read.value.search ? (
    <SearchView search={read.value.search} />
  ) : (
    <Problems
      problems={[
        "The state of the search could not be read. Load the page again in a minute.",
      ]}
    />
  )
}

export const LabSearchSkeleton = () => <LabLoading what="the search" />
