import { Panel } from "@ktrader/ui/kit/panel"
import Link from "next/link"
import { connection } from "next/server"

import { isPractice, type Params } from "@/app/research/address"
import { LabHeader } from "@/components/lab/header"
import { MoreLink } from "@/components/more-link"
import { NoAnswer } from "@/components/no-answer"
import { RowsSkeleton } from "@/components/rows-skeleton"
import { labStrategyPath } from "@/lib/lab/address"
import type { LabStrategy } from "@/lib/lab/strategies/load"
import { pageReading } from "@/server/pages/ask"

import { StrategiesLocked } from "./locked"

/** Every strategy of the catalog. `/strategies` is where one is given to a bot, and where its results are. */
export async function LabStrategies({
  searchParams,
}: {
  searchParams: Promise<Params>
}) {
  await connection()
  const practice = isPractice(await searchParams)
  const read = await pageReading("labStrategies", null)
  return (
    <>
      <LabHeader tab="strategies" isPractice={practice} />
      {!read.ok ? (
        <NoAnswer />
      ) : !read.value ? (
        <StrategiesLocked />
      ) : (
        <StrategyList strategies={read.value} isPractice={practice} />
      )}
    </>
  )
}

export const LabStrategiesSkeleton = () => (
  <>
    <LabHeader tab="strategies" />
    <div role="status" aria-label="Loading the strategies">
      <RowsSkeleton rows={9} />
    </div>
  </>
)

export const versionsWord = (count: number): string =>
  `${count} ${count === 1 ? "version" : "versions"}`

function StrategyList({
  strategies,
  isPractice,
}: {
  strategies: readonly LabStrategy[]
  isPractice: boolean
}) {
  const versions = strategies.reduce((sum, one) => sum + one.versions.length, 0)
  return (
    <Panel
      title="Strategies"
      explain="Each one is an idea to trade on, in one version or more. A version never changes: another rule is a new version."
      fact={`${strategies.length} strategies, ${versionsWord(versions)}`}
      action={<MoreLink href="/strategies">Results and bots</MoreLink>}
    >
      <ul className="divide-y rounded-xl border bg-card">
        {strategies.map((one) => (
          <li key={one.id}>
            <StrategyRow strategy={one} isPractice={isPractice} />
          </li>
        ))}
      </ul>
    </Panel>
  )
}

function StrategyRow({
  strategy: { id, name, note, markets, versions },
  isPractice,
}: {
  strategy: LabStrategy
  isPractice: boolean
}) {
  return (
    <article className="relative grid gap-1.5 px-4 py-4 hover:bg-muted/50 md:px-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 className="min-w-0 font-semibold break-words">
          {/* The whole row leads to the strategy, and its name is what the link is called. */}
          <Link
            href={labStrategyPath(id, isPractice)}
            className="rounded-md after:absolute after:inset-0"
          >
            {name}
          </Link>
        </h3>
        <span className="text-ui font-medium tabular-nums">
          {versionsWord(versions.length)}
        </span>
      </div>
      <p className="text-ui text-muted-foreground">{markets.join(", ")}</p>
      <p className="max-w-[85ch] text-ui break-words">{note}</p>
    </article>
  )
}
