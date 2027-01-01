import { notFound } from "next/navigation"
import { connection } from "next/server"

import { SampleNote } from "@/app/journal/sample-note"
import { isPractice, type Params } from "@/app/research/address"
import { practiceExperiment } from "@/app/research/practice"
import { Problems } from "@/components/held-back"
import { LabHeader } from "@/components/lab/header"
import { NoAnswer } from "@/components/no-answer"
import { ExperimentView } from "@/components/views/experiment"
import { ResearchLocked, ResearchSkeleton } from "@/components/views/research"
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
          <ExperimentView
            experiment={practiceExperiment(id) ?? notFound()}
            isPractice
            home="/lab"
          />
        </>
      ) : read.value.ok ? (
        <ExperimentView
          experiment={read.value.value ?? notFound()}
          home="/lab"
        />
      ) : (
        <Problems problems={[read.value.problem]} />
      )}
    </>
  )
}

export const LabExperimentSkeleton = () => (
  <>
    <LabHeader tab="experiments" />
    <ResearchSkeleton what="the experiment" />
  </>
)
