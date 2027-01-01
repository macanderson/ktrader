import type { Metadata } from "next"
import { notFound } from "next/navigation"
import { connection } from "next/server"
import { Suspense } from "react"

import { SampleNote } from "@/app/journal/sample-note"
import { isPractice } from "@/lib/lab/experiments/address"
import { PRACTICE_IDS, practiceExperiment } from "@/lib/lab/experiments/practice"
import { Problems } from "@/components/held-back"
import { NoAnswer } from "@/components/no-answer"
import { ExperimentView } from "@/components/lab/experiments/experiment-view"
import {
  ResearchHeader,
  ResearchLocked,
  ResearchSkeleton,
} from "@/components/lab/states"
import { pageReading } from "@/server/pages/ask"

type Props = PageProps<"/research/experiments/[id]">

/**
 * The build needs one address to make the frame of the page from, because the menu in it asks
 * where it is. Any other experiment is read when it is asked for.
 */
export const generateStaticParams = () => PRACTICE_IDS.map((id) => ({ id }))

export const metadata: Metadata = { title: "Experiment" }

export default function ExperimentPage(props: Props) {
  return (
    <Suspense fallback={<ResearchSkeleton what="the experiment" />}>
      <Experiment {...props} />
    </Suspense>
  )
}

async function Experiment({ params, searchParams }: Props) {
  await connection()
  const { id } = await params
  const practice = isPractice(await searchParams)
  const read = await pageReading("experiment", id)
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
  if (practice) {
    const experiment = practiceExperiment(id)
    if (!experiment) notFound()
    return (
      <>
        {header}
        <SampleNote sample="practice" />
        <ExperimentView experiment={experiment} isPractice />
      </>
    )
  }
  if (!read.value.ok)
    return (
      <>
        {header}
        <Problems problems={[read.value.problem]} />
      </>
    )
  if (!read.value.value) notFound()
  return (
    <>
      {header}
      <ExperimentView experiment={read.value.value} />
    </>
  )
}
