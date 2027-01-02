import { Panel } from "@ktrader/ui/kit/panel"
import Link from "next/link"
import { connection } from "next/server"

import { SampleNote } from "@/app/journal/sample-note"
import { isPractice, type Params } from "@/lib/lab/experiments/address"
import { Problems } from "@/components/held-back"
import { MoreLink } from "@/components/more-link"
import { NoAnswer } from "@/components/no-answer"
import { RowsSkeleton } from "@/components/rows-skeleton"
import { labStrategyPath } from "@/lib/lab/address"
import type { LabStrategy, LabVersion } from "@/lib/lab/strategies/load"
import { pageReading } from "@/server/pages/ask"

import { StrategiesLocked } from "./locked"

/** Every strategy of the catalog and of the store. `/strategies` is where one is given to a bot, and where its results are. */
export async function LabStrategies({
  searchParams,
}: {
  searchParams: Promise<Params>
}) {
  await connection()
  const practice = isPractice(await searchParams)
  const read = await pageReading("labStrategies", null)
  if (!read.ok) return <NoAnswer why={read.why} />
  if (!read.value) return <StrategiesLocked />
  const { sample, strategies, problems } = read.value
  return (
    <div className="grid gap-6">
      <SampleNote sample={sample} />
      <Problems problems={problems} />
      <StrategyList strategies={strategies} isPractice={practice} />
    </div>
  )
}

export const LabStrategiesSkeleton = () => (
  <div role="status" aria-label="Loading the strategies">
    <RowsSkeleton rows={9} />
  </div>
)

/** "13 versions, 2 deleted" */
export function versionsWords(versions: readonly LabVersion[]): string {
  const count = versions.length
  const deleted = versions.filter(({ isDeleted }) => isDeleted).length
  const all = `${count} ${count === 1 ? "version" : "versions"}`
  return deleted === 0 ? all : `${all}, ${deleted} deleted`
}

/** Whether the owner deleted every version of it. */
export const isGone = ({ versions }: LabStrategy): boolean =>
  versions.every(({ isDeleted }) => isDeleted)

function StrategyList({
  strategies,
  isPractice,
}: {
  strategies: readonly LabStrategy[]
  isPractice: boolean
}) {
  const versions = strategies.flatMap((one) => one.versions)
  return (
    <Panel
      title="Strategies"
      explain="Each one is an idea to trade on, in one version or more. A version never changes: another rule is a new version."
      fact={`${strategies.length} strategies, ${versionsWords(versions)}`}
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
  strategy,
  isPractice,
}: {
  strategy: LabStrategy
  isPractice: boolean
}) {
  const { id, name, note, markets, versions } = strategy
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
          {isGone(strategy) ? "Deleted" : versionsWords(versions)}
        </span>
      </div>
      <p className="text-ui text-muted-foreground">{markets.join(", ")}</p>
      <p className="max-w-[85ch] text-ui break-words">{note}</p>
    </article>
  )
}
