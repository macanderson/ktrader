import { notFound } from "next/navigation"
import { connection } from "next/server"

import { SampleNote } from "@/app/journal/sample-note"
import { isPractice, type Params } from "@/lib/lab/experiments/address"
import { practiceExperiment } from "@/lib/lab/experiments/practice"
import { Problems } from "@/components/held-back"
import { NoAnswer } from "@/components/no-answer"
import { ExperimentView } from "@/components/lab/experiments/experiment-view"
import { ResearchLocked, ResearchSkeleton } from "@/components/lab/states"
import { pageReading } from "@/server/pages/ask"

/** One experiment as `/research/experiments/<id>` shows it, with links that stay in the Lab. */
export async function LabExperiment({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<Params>
}) {
  await connection()
  const { id } = await params
  const practice = isPractice(await searchParams)
  const read = await pageReading("experiment", id)
  if (!read.ok) return <NoAnswer />
  if (!read.value) return <ResearchLocked />
  if (practice) {
    const experiment = practiceExperiment(id)
    if (!experiment) notFound()
    return (
      <>
        <SampleNote sample="practice" />
        <ExperimentView experiment={experiment} isPractice home="/lab" />
      </>
    )
  }
  if (!read.value.ok) return <Problems problems={[read.value.problem]} />
  if (!read.value.value) notFound()
  return <ExperimentView experiment={read.value.value} home="/lab" />
}

export const LabExperimentSkeleton = () => (
  <ResearchSkeleton what="the experiment" />
)
