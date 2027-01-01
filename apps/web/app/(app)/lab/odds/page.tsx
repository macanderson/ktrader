import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { LockIcon } from "lucide-react"
import type { Metadata } from "next"
import { connection } from "next/server"
import { Suspense } from "react"

import { SampleNote } from "@/app/journal/sample-note"
import { LabHeader } from "@/components/lab/header"
import { NoAnswer } from "@/components/no-answer"
import { SetupStatus } from "@/components/setup"
import { LabSkeleton, LabView } from "@/components/views/lab"
import { pageReading } from "@/server/pages/ask"

export const metadata: Metadata = { title: "Lab odds" }

/** How ktrader makes up its mind. `/lab` has the experiments and `/lab/strategies` the strategies. */
export default function LabOddsPage() {
  return (
    <>
      <LabHeader tab="odds" />
      <Suspense fallback={<LabSkeleton />}>
        <LabBody />
      </Suspense>
    </>
  )
}

/** Read when the page is asked for. */
async function LabBody() {
  await connection()
  const answer = await pageReading("lab", null)
  if (!answer.ok) return <NoAnswer />
  if (!answer.value)
    return (
      <EmptyState
        size="page"
        icon={<LockIcon />}
        title="The lab is the owner's"
        description="Its scores rest on Kalshi's prices, which are for the account holder only."
      />
    )
  const { sample, read } = answer.value
  return (
    <>
      <SampleNote sample={sample} />
      <LabView
        scores={read.scores}
        weights={read.weights}
        held={read.held}
        problems={read.problems}
        noWeights={
          read.storage === "memory"
            ? "What ktrader learns has to be kept somewhere. Connect file storage and switch on the scheduled jobs: the settings they need are listed on this page. The first night is here a day later."
            : undefined
        }
        setup={
          sample === null && (
            <SetupStatus only={["journal", "storage", "jobs"]} />
          )
        }
      />
    </>
  )
}
