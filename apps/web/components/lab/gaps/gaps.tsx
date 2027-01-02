import { connection } from "next/server"

import { SampleNote } from "@/app/journal/sample-note"
import { Problems } from "@/components/held-back"
import { ExperimentsLocked, LabLoading } from "@/components/lab/states"
import { NoAnswer } from "@/components/no-answer"
import { isPractice, type Params } from "@/lib/lab/experiments/address"
import { PRACTICE_NOW, practiceGaps } from "@/lib/lab/gaps/practice"
import { pageReading } from "@/server/pages/ask"

import { GapsView } from "./view"

/** What the gap scanner found, on paper. An agent gets the same from `gap_scan_read`. */
export async function LabGaps({
  searchParams,
}: {
  searchParams: Promise<Params>
}) {
  await connection()
  const practice = isPractice(await searchParams)
  const read = await pageReading("labGaps", null)
  if (!read.ok) return <NoAnswer why={read.why} />
  if (!read.value) return <ExperimentsLocked />
  if (practice)
    return (
      <>
        <SampleNote sample="practice" />
        <GapsView scan={practiceGaps()} now={PRACTICE_NOW} isPractice />
      </>
    )
  if (!read.value.ok) return <Problems problems={[read.value.problem]} />
  return <GapsView scan={read.value.value} now={Date.now()} />
}

export const LabGapsSkeleton = () => <LabLoading what="the gaps" />
