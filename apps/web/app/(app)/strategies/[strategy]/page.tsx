import { hashOf } from "@/app/strategies/hash"
import { isStrategyRef, ruleOf } from "@/app/strategies/names"
import { can } from "@ktrader/db"
import { STRATEGY_VERSIONS, versionName } from "@ktrader/core/strategy/catalog"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { LockIcon } from "lucide-react"
import type { Metadata } from "next"
import { headers } from "next/headers"
import { notFound } from "next/navigation"
import { connection } from "next/server"
import { Suspense } from "react"

import { botTools } from "@/app/api/bot/tools"
import { readVersionRuns } from "@/app/api/bots/runs"
import { SampleNote } from "@/app/journal/sample-note"
import { readStrategyResults } from "@/app/strategies/load"
import { refInPath, versionInPath } from "@/app/strategies/version-path"
import {
  StrategyHeader,
  StrategySkeleton,
  StrategyView,
} from "@/components/views/strategy"
import { inRequest, requestIdOf } from "@/server/log"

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
  const [paper, real] = [await botTools("paper"), await botTools("real")]
  if (!can(paper.viewer, "practice_bot"))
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
  const rule = isStrategyRef(ref) ? await ruleOf(ref, paper) : null
  const hash = rule && hashOf(rule)
  if (hash === null) notFound()
  const requestId = requestIdOf(await headers())
  const [result] = await readStrategyResults({ paper, real }, { hash })
  if (!result) notFound()
  return (
    <>
      <SampleNote sample={paper.sample} />
      <StrategyView
        result={result}
        // Not waited for: it counts every trade of every run.
        runs={inRequest(
          { route: "/strategies", method: "GET", requestId },
          () => readVersionRuns(paper, result.row.ref)
        )}
      />
    </>
  )
}
