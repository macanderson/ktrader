import { connection } from "next/server"

import { SampleNote } from "@/app/journal/sample-note"
import {
  experimentsAsked,
  isPractice,
  type Params,
} from "@/lib/lab/experiments/address"
import { practiceExperiments } from "@/lib/lab/experiments/practice"
import { Problems } from "@/components/held-back"
import { NoAnswer } from "@/components/no-answer"
import { ExperimentsView } from "@/components/lab/experiments/list-view"
import { ExperimentsLocked, LabLoading } from "@/components/lab/states"
import { pageReading } from "@/server/pages/ask"

/** Every experiment, with filters: `/lab/experiments`. */
export async function LabExperiments({
  searchParams,
}: {
  searchParams: Promise<Params>
}) {
  await connection()
  const params = await searchParams
  const asked = experimentsAsked(params)
  const practice = isPractice(params)
  const read = await pageReading("experiments", asked)
  if (!read.ok) return <NoAnswer why={read.why} />
  if (!read.value) return <ExperimentsLocked />
  if (practice)
    return (
      <>
        <SampleNote sample="practice" />
        <ExperimentsView
          page={practiceExperiments(asked)}
          asked={asked}
          isPractice
        />
      </>
    )
  if (!read.value.ok) return <Problems problems={[read.value.problem]} />
  return <ExperimentsView page={read.value.value} asked={asked} />
}

export const LabExperimentsSkeleton = () => (
  <LabLoading what="the experiments" />
)
