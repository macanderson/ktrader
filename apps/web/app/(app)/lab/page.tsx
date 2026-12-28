import { can } from "@ktrader/db"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { LockIcon } from "lucide-react"
import type { Metadata } from "next"
import { connection } from "next/server"
import { Suspense } from "react"

import { cachedScores } from "@/app/journal/cached"
import { SampleNote } from "@/app/journal/sample-note"
import { requestSources } from "@/app/journal/sources"
import { readLab } from "@/app/lab/load"
import { SetupStatus } from "@/components/setup"
import { LabHeader, LabSkeleton, LabView } from "@/components/views/lab"

export const metadata: Metadata = { title: "Lab" }

export default function LabPage() {
  return (
    <>
      <LabHeader />
      <Suspense fallback={<LabSkeleton />}>
        <LabBody />
      </Suspense>
    </>
  )
}

/** Read when the page is asked for. */
async function LabBody() {
  await connection()
  const sources = await requestSources()
  if (!can(sources.viewer, "journal"))
    return (
      <EmptyState
        size="page"
        icon={<LockIcon />}
        title="The lab is the owner's"
        description="Its scores rest on Kalshi's prices, which are for the account holder only."
      />
    )
  const read = await readLab(sources, (quarter) =>
    cachedScores(sources.sample, quarter)
  )
  return (
    <>
      <SampleNote sample={sources.sample} />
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
          sources.sample === null && (
            <SetupStatus only={["journal", "storage", "jobs"]} />
          )
        }
      />
    </>
  )
}
