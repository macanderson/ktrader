import { connection } from "next/server"

import { SampleNote } from "@/app/journal/sample-note"
import { ExperimentsLocked, LabLoading } from "@/components/lab/states"
import { NoAnswer } from "@/components/no-answer"
import {
  beforeIn,
  isPractice,
  type Params,
} from "@/lib/lab/experiments/address"
import { practiceChanges } from "@/lib/lab/experiments/practice"
import { pageReading } from "@/server/pages/ask"

import { ChangesView } from "./list-view"

/** Everything that was changed about the trading: `/lab/changes`. */
export async function LabChanges({
  searchParams,
}: {
  searchParams: Promise<Params>
}) {
  await connection()
  const params = await searchParams
  const before = beforeIn(params)
  const read = await pageReading("changes", { before })
  if (!read.ok) return <NoAnswer why={read.why} />
  if (!read.value) return <ExperimentsLocked />
  if (isPractice(params))
    return (
      <>
        <SampleNote sample="practice" />
        <ChangesView page={practiceChanges} isPractice />
      </>
    )
  return <ChangesView page={read.value} isOlder={before !== null} />
}

export const LabChangesSkeleton = () => <LabLoading what="the changes" />
