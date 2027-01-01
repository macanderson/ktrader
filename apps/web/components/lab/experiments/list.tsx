import { connection } from "next/server"

import { SampleNote } from "@/app/journal/sample-note"
import {
  experimentsAsked,
  isPractice,
  type Params,
} from "@/app/research/address"
import { practiceExperiments } from "@/app/research/practice"
import { Problems } from "@/components/held-back"
import { LabHeader } from "@/components/lab/header"
import { NoAnswer } from "@/components/no-answer"
import { ExperimentsView } from "@/components/views/experiments"
import { ResearchLocked, ResearchSkeleton } from "@/components/views/research"
import { pageReading } from "@/server/pages/ask"

/** The experiments as `/research` shows them, with links that stay in the Lab. */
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
  return (
    <>
      <LabHeader tab="experiments" isPractice={practice} />
      {!read.ok ? (
        <NoAnswer />
      ) : !read.value ? (
        <ResearchLocked />
      ) : practice ? (
        <>
          <SampleNote sample="practice" />
          <ExperimentsView
            page={practiceExperiments(asked)}
            asked={asked}
            isPractice
            home="/lab"
          />
        </>
      ) : read.value.ok ? (
        <ExperimentsView page={read.value.value} asked={asked} home="/lab" />
      ) : (
        <Problems problems={[read.value.problem]} />
      )}
    </>
  )
}

export const LabExperimentsSkeleton = () => (
  <>
    <LabHeader tab="experiments" />
    <ResearchSkeleton what="the experiments" />
  </>
)
