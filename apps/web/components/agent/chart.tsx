"use client"

import type { Chart } from "@ktrader/capabilities/chart"
import { Skeleton } from "@ktrader/ui/components/skeleton"
import dynamic from "next/dynamic"

/** Loaded with the first chart: most conversations have none. */
const KtraderChart = dynamic(
  () =>
    import("@ktrader/charts/react").then(({ KtraderChart: Drawn }) => Drawn),
  { loading: () => <Skeleton className="h-80 rounded-xl" /> }
)

/** A chart that the agent was asked for. */
export const AgentChart = ({ chart }: { chart: Chart }) => (
  <KtraderChart chart={chart} className="min-w-0" />
)
