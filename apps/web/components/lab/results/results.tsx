import { connection } from "next/server"

import { SampleNote } from "@/app/journal/sample-note"
import { Problems } from "@/components/held-back"
import { ExperimentsLocked, LabLoading } from "@/components/lab/states"
import { NoAnswer } from "@/components/no-answer"
import { isPractice, type Params } from "@/lib/lab/experiments/address"
import { practiceResults } from "@/lib/lab/experiments/practice"
import { pageReading } from "@/server/pages/ask"

import { ResultsView } from "./view"

/** What the research has found so far: `/lab`. An agent gets the same from `lab_overview`. */
export async function LabResults({
  searchParams,
}: {
  searchParams: Promise<Params>
}) {
  await connection()
  const practice = isPractice(await searchParams)
  const read = await pageReading("labResults", null)
  if (!read.ok) return <NoAnswer />
  if (!read.value) return <ExperimentsLocked />
  if (practice)
    return (
      <>
        <SampleNote sample="practice" />
        <ResultsView overview={practiceResults()} isPractice />
      </>
    )
  if (!read.value.ok) return <Problems problems={[read.value.problem]} />
  return <ResultsView overview={read.value.value} />
}

export const LabResultsSkeleton = () => <LabLoading what="the results" />
