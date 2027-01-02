import { STRATEGIES } from "@ktrader/core/strategy/catalog"
import type { Metadata } from "next"
import { Suspense } from "react"

import {
  LabStrategyDetail,
  LabStrategySkeleton,
} from "@/components/lab/strategies"

export const generateStaticParams = () => STRATEGIES.map(({ id }) => ({ id }))

export const metadata: Metadata = { title: "Lab strategy" }

export default function LabStrategyPage(
  props: PageProps<"/lab/strategies/[id]">
) {
  return (
    <Suspense fallback={<LabStrategySkeleton />}>
      <LabStrategyDetail {...props} />
    </Suspense>
  )
}
