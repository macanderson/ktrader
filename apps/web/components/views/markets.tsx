"use client"

import { SERIES_FACTS } from "@ktrader/kalshi/contract-kinds"
import { Badge } from "@ktrader/ui/components/badge"
import { Skeleton } from "@ktrader/ui/components/skeleton"
import { FeedDot } from "@ktrader/ui/kit/feed-badge"
import { Segmented } from "@ktrader/ui/kit/segmented"
import { ChevronRightIcon } from "lucide-react"
import Link from "next/link"
import * as React from "react"

import { SIDES } from "@/app/bot/side"
import { byClass, contractPath } from "@/app/trading/contracts"
import type { ContractTrading, Trading } from "@/app/trading/model"
import { Problems } from "@/components/held-back"
import { SwipeRow } from "@/components/swipe-row"
import { useFresh } from "@/lib/fresh"
import { useDesk } from "@/lib/live"
import { buysBySeries } from "@/lib/live/parts"

/** The classes that the list of contract types has, for the choice above it. */
const CLASSES = byClass(SERIES_FACTS, (facts) => facts).map(({ of }) => of)
const ALL = "all"

/**
 * Every contract type, asset by asset, with who trades it. The way to the page of each.
 * What the bots made there stands on the dashboard and on that page.
 */
export function MarketsView({ first }: { first: Trading }) {
  const {
    value: { contracts, problems },
    problem,
  } = useFresh("/api/trading", first)
  return (
    <>
      {(problems.length > 0 || problem !== null) && (
        <div className="mb-6">
          <Problems
            problems={problem === null ? problems : [problem, ...problems]}
          />
        </div>
      )}
      <MarketList contracts={contracts} />
    </>
  )
}

/** The same list for whoever has no bots: then nothing says who trades. */
export function MarketList({
  contracts,
}: {
  contracts: readonly Pick<
    ContractTrading,
    "facts" | "sides" | "strategies" | "others"
  >[]
}) {
  const [picked, setPicked] = React.useState<string>(ALL)
  const classes = byClass(contracts, ({ facts }) => facts).filter(
    ({ of }) => picked === ALL || of.id === picked
  )
  return (
    <>
      <SwipeRow className="mb-6">
        <Segmented
          className="w-max"
          label="Asset class"
          value={picked}
          onChange={setPicked}
          segments={[
            { value: ALL, label: "All" },
            ...CLASSES.map(({ id, name }) => ({ value: id, label: name })),
          ]}
        />
      </SwipeRow>
      <div className="grid gap-9">
        {classes.map(({ of, members }) => (
          <section key={of.id} aria-labelledby={`class-${of.id}`}>
            <h2 id={`class-${of.id}`} className="mb-3 text-xl headline">
              {of.name}
            </h2>
            <ul className="grid items-start gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {byAsset(members).map(({ id, name, kinds }) => (
                <li
                  key={id}
                  className="overflow-hidden rounded-xl border bg-card"
                >
                  <h3 className="px-4 pt-3 pb-1 font-semibold">{name}</h3>
                  <ul className="divide-y">
                    {kinds.map((contract) => (
                      <Kind key={contract.facts.series} contract={contract} />
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </>
  )
}

type Listed = Pick<ContractTrading, "facts" | "sides" | "strategies" | "others">

function byAsset(
  members: readonly Listed[]
): { id: string; name: string; kinds: Listed[] }[] {
  const assets = new Map<
    string,
    { id: string; name: string; kinds: Listed[] }
  >()
  for (const one of members) {
    const { id, name } = one.facts.asset
    const known = assets.get(id)
    if (known) known.kinds.push(one)
    else assets.set(id, { id, name, kinds: [one] })
  }
  return [...assets.values()]
}

const testedWords = (count: number): string =>
  count === 0
    ? "No strategy tested yet"
    : `${count} ${count === 1 ? "strategy" : "strategies"} tested`

/** One contract type of an asset: what it asks, who trades it, and whether anything is worth buying this second. */
function Kind({
  contract: { facts, sides, strategies, others = 0 },
}: {
  contract: Listed
}) {
  const trading = SIDES.filter(({ value }) => sides[value].duty === "running")
  return (
    <li className="relative flex min-h-13 items-center gap-3 px-4 py-2 hover:bg-muted/50">
      <div className="min-w-0 flex-1">
        {/* The whole row leads there. */}
        <Link
          href={contractPath(facts)}
          className="text-ui font-medium after:absolute after:inset-0"
        >
          <span className="sr-only">{facts.asset.name}: </span>
          {facts.kind.name}
        </Link>
        <p className="flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
          {trading.map(({ value, label }) => (
            <span key={value} className="flex items-center gap-1.5">
              <FeedDot state="live" />
              {label}
              <span className="sr-only"> trades it now</span>
            </span>
          ))}
          {others > 0 && (
            <span>
              {others} more paper {others === 1 ? "bot" : "bots"}
            </span>
          )}
          <span>{testedWords(strategies)}</span>
        </p>
      </div>
      <Buys series={facts.series} />
      <ChevronRightIcon
        aria-hidden="true"
        className="size-4 shrink-0 text-muted-foreground"
      />
    </li>
  )
}

/** Shows nothing for a contract type without live odds, and nothing while none is worth buying. */
function Buys({ series }: { series: string }) {
  const count = useDesk(buysBySeries)?.[series] ?? 0
  if (count === 0) return null
  return (
    <Badge className="tabular-nums">
      {count} to buy<span className="sr-only"> after fees right now</span>
    </Badge>
  )
}

export const MarketsSkeleton = () => (
  <div role="status" aria-label="Loading markets" className="grid gap-3">
    <Skeleton className="mb-3 h-8 w-80 max-w-full" />
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {Array.from({ length: 9 }, (_, i) => (
        <Skeleton key={i} className="h-24 rounded-xl" />
      ))}
    </div>
  </div>
)
