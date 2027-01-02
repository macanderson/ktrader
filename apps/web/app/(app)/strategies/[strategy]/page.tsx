import { STRATEGY_VERSIONS, versionName } from "@ktrader/core/strategy/catalog"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { LockIcon } from "lucide-react"
import type { Metadata } from "next"
import { headers } from "next/headers"
import { notFound } from "next/navigation"
import { connection } from "next/server"
import { Suspense } from "react"

import type { Reply } from "@/app/bot/store"
import type { VersionRuns } from "@/app/bots/api"
import { SampleNote } from "@/app/journal/sample-note"
import { refInPath, versionInPath } from "@/app/strategies/version-path"
import { NoAnswer } from "@/components/no-answer"
import {
  StrategyHeader,
  StrategySkeleton,
  StrategyView,
} from "@/components/views/strategy"
import { inRequest, requestIdOf } from "@/server/log"
import { pageReading } from "@/server/pages/ask"

type Props = PageProps<"/strategies/[strategy]">

/** Every version of the catalog, also those that nobody can pick any more. A rule of the owner's own is made when it is asked for. */
export const generateStaticParams = () =>
  STRATEGY_VERSIONS.map(({ id }) => ({ strategy: id }))

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const version = versionInPath((await params).strategy)
  return { title: version ? versionName(version) : "Strategy" }
}

/** One strategy. `version-path.ts` says how the address names it. */
export default function StrategyPage({ params }: Props) {
  return (
    <Suspense fallback={<StrategySkeleton />}>
      <Strategy params={params} />
    </Suspense>
  )
}

async function Strategy({ params }: Pick<Props, "params">) {
  await connection()
  const ref = refInPath((await params).strategy)
  const read = await pageReading("strategy", ref)
  if (!read.ok)
    return (
      <>
        <StrategyHeader title="Strategy" />
        <NoAnswer why={read.why} />
      </>
    )
  if (!read.value)
    return (
      <>
        <StrategyHeader title="Strategy" />
        <EmptyState
          size="page"
          icon={<LockIcon />}
          title="The strategies are the owner's"
          description="Their results rest on Kalshi's prices, which are for the account holder only."
        />
      </>
    )
  const { sample, result } = read.value
  if (!result) notFound()
  const requestId = requestIdOf(await headers())
  return (
    <>
      <SampleNote sample={sample} />
      <StrategyView
        result={result}
        // Not waited for: it counts every trade of every run.
        runs={inRequest(
          { route: "/strategies", method: "GET", requestId },
          async (): Promise<Reply<VersionRuns>> => {
            const runs = await pageReading("strategyRuns", result.row.ref)
            return runs.ok ? runs.value : { ok: false, refusal: "offline" }
          }
        )}
      />
    </>
  )
}
