import type { Metadata } from "next"
import { connection } from "next/server"
import { Suspense } from "react"

import { SampleNote } from "@/app/journal/sample-note"
import { experimentsAsked, isPractice } from "@/lib/lab/experiments/address"
import { practiceExperiments } from "@/lib/lab/experiments/practice"
import { Problems } from "@/components/held-back"
import { NoAnswer } from "@/components/no-answer"
import { ExperimentsView } from "@/components/lab/experiments/list-view"
import {
  ResearchHeader,
  ResearchLocked,
  ResearchSkeleton,
} from "@/components/lab/states"
import { pageReading } from "@/server/pages/ask"

export const metadata: Metadata = { title: "Research" }

/** The experiments. `/research/changes` has the other part. */
export default function ResearchPage({ searchParams }: PageProps<"/research">) {
  return (
    <Suspense fallback={<ResearchSkeleton what="the experiments" />}>
      <Experiments searchParams={searchParams} />
    </Suspense>
  )
}

async function Experiments({
  searchParams,
}: Pick<PageProps<"/research">, "searchParams">) {
  await connection()
  const params = await searchParams
  const asked = experimentsAsked(params)
  const practice = isPractice(params)
  const read = await pageReading("experiments", asked)
  const header = <ResearchHeader current="experiments" isPractice={practice} />
  if (!read.ok)
    return (
      <>
        {header}
        <NoAnswer />
      </>
    )
  if (!read.value)
    return (
      <>
        {header}
        <ResearchLocked />
      </>
    )
  if (practice)
    return (
      <>
        {header}
        <SampleNote sample="practice" />
        <ExperimentsView
          page={practiceExperiments(asked)}
          asked={asked}
          isPractice
        />
      </>
    )
  return (
    <>
      {header}
      {read.value.ok ? (
        <ExperimentsView page={read.value.value} asked={asked} />
      ) : (
        <Problems problems={[read.value.problem]} />
      )}
    </>
  )
}
