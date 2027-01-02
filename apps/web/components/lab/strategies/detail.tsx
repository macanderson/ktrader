import { Badge } from "@ktrader/ui/components/badge"
import { Panel } from "@ktrader/ui/kit/panel"
import { ChevronLeftIcon } from "lucide-react"
import Link from "next/link"
import { notFound } from "next/navigation"
import { connection } from "next/server"

import { SampleNote } from "@/app/journal/sample-note"
import { isPractice, type Params } from "@/lib/lab/experiments/address"
import { strategyPath } from "@/app/strategies/version-path"
import { Problems } from "@/components/held-back"
import { NoAnswer } from "@/components/no-answer"
import { RowsSkeleton } from "@/components/rows-skeleton"
import { labTabPath } from "@/lib/lab/address"
import type { LabStrategy, LabVersion } from "@/lib/lab/strategies/load"
import { pageReading } from "@/server/pages/ask"

import { isGone, versionsWords } from "./list"
import { StrategiesLocked } from "./locked"

/** One strategy of the catalog with all of its versions. */
export async function LabStrategyDetail({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<Params>
}) {
  await connection()
  const { id } = await params
  const practice = isPractice(await searchParams)
  const read = await pageReading("labStrategy", id)
  if (!read.ok) return <NoAnswer why={read.why} />
  if (!read.value) return <StrategiesLocked />
  const { sample, found, problems } = read.value
  if (!found) notFound()
  return (
    <div className="grid gap-6">
      <SampleNote sample={sample} />
      <Problems problems={problems} />
      <StrategyDetail strategy={found} isPractice={practice} />
    </div>
  )
}

export const LabStrategySkeleton = () => (
  <div role="status" aria-label="Loading the strategy">
    <RowsSkeleton rows={6} />
  </div>
)

function StrategyDetail({
  strategy,
  isPractice,
}: {
  strategy: LabStrategy
  isPractice: boolean
}) {
  const { name, note, markets, versions } = strategy
  return (
    <article className="grid min-w-0 gap-8">
      <header className="grid gap-3">
        <Link
          href={labTabPath("strategies", isPractice)}
          className="inline-flex min-h-6 w-fit items-center gap-0.5 rounded-md text-ui font-medium text-soft touch-target hover:text-foreground"
        >
          <ChevronLeftIcon aria-hidden="true" className="size-4" />
          All strategies
        </Link>
        <h2 className="max-w-[50ch] text-2xl headline break-words">{name}</h2>
        {isGone(strategy) && <Deleted />}
        <p className="text-ui text-muted-foreground">{markets.join(", ")}</p>
        <p className="max-w-[75ch] text-soft">{note}</p>
      </header>
      <Panel
        title="Versions"
        explain="Newest first. A version never changes, so its tests and its runs always belong to one rule."
        fact={versionsWords(versions)}
      >
        <ul className="divide-y rounded-xl border bg-card">
          {versions.map((one) => (
            <li key={one.id}>
              <VersionRow version={one} />
            </li>
          ))}
        </ul>
      </Panel>
    </article>
  )
}

/** No list to pick from offers it any more. Its own page puts it back. */
const Deleted = () => (
  <Badge variant="outline" className="w-fit">
    Deleted
  </Badge>
)

function VersionRow({
  version: { id, n, name, note, rule, isDeleted },
}: {
  version: LabVersion
}) {
  return (
    <section className="grid gap-1.5 px-4 py-4 md:px-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
          <h3 className="min-w-0 font-semibold break-words tabular-nums">
            {n}. {name}
          </h3>
          {isDeleted && <Deleted />}
        </div>
        <Link
          href={strategyPath(`version:${id}`)}
          aria-label={`Tests and runs of version ${n}`}
          className="rounded-md text-ui font-medium text-soft underline underline-offset-4 touch-target hover:text-foreground"
        >
          Tests and runs
        </Link>
      </div>
      <p className="max-w-[85ch] text-ui break-words">{note}</p>
      <p className="max-w-[85ch] text-ui break-words text-muted-foreground tabular-nums">
        {rule}
      </p>
    </section>
  )
}
