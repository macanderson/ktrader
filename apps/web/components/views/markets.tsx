"use client"

import type { ContractView } from "@ktrader/core"
import { contractUrl } from "@ktrader/kalshi/links"
import { EdgeChip } from "@ktrader/ui/kit/edge-chip"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { Panel } from "@ktrader/ui/kit/panel"
import { Segmented } from "@ktrader/ui/kit/segmented"
import { cents, centsValue, odds } from "@ktrader/ui/lib/format"
import { betterSide, oddsOf, priceOf } from "@ktrader/ui/lib/score"
import { cn } from "@ktrader/ui/lib/utils"
import { contractName, levelName, sideWord } from "@ktrader/ui/lib/words"
import { ArrowUpRightIcon, ListIcon } from "lucide-react"
import * as React from "react"

import { type Column, DataTable } from "@/components/data-table"
import { TimeLeft } from "@/components/live-provider"
import { PageHeader } from "@/components/page-header"
import { RowsSkeleton } from "@/components/views/now"
import { useDesk, useLiveState } from "@/lib/live"
import { type Group, type GroupKind, marketGroups } from "@/lib/live/parts"

const KINDS: { value: GroupKind; label: string }[] = [
  { value: "all", label: "All" },
  { value: "calls", label: "Worth buying" },
  { value: "updown", label: "15 min" },
  { value: "above", label: "Above" },
  { value: "range", label: "Range" },
]

const NOTHING: Record<GroupKind, string> = {
  all: "Kalshi lists no Bitcoin contracts right now.",
  calls: "No contract is worth buying after fees right now. That is normal.",
  updown: "No 15-minute contract is listed right now.",
  above: "No level is listed right now.",
  range: "No range is listed right now.",
}

const COLUMNS: Column<ContractView>[] = [
  {
    head: "Contract",
    width: "w-[36%] @min-[34rem]/table:w-[30%]",
    cell: ({ spec, score }) => (
      <span
        className={cn(
          "whitespace-nowrap",
          betterSide(score) === null && "text-muted-foreground"
        )}
      >
        {spec.kind === "updown" ? contractName(spec) : levelName(spec)}
      </span>
    ),
  },
  {
    head: "Side",
    cell: ({ score, quote }) => {
      const side = betterSide(score)
      if (!side) return "–"
      const price = priceOf(side, quote)
      return (
        <span className="whitespace-nowrap">
          {sideWord(side)}
          {price !== null && (
            <span className="text-muted-foreground"> {cents(price)}</span>
          )}
        </span>
      )
    },
  },
  {
    head: "Odds",
    numeric: true,
    // Next to a side and its price only the odds of that side make sense.
    cell: ({ score }) => {
      const side = betterSide(score)
      const chance = side && oddsOf(side, score)
      return chance === null ? "–" : odds(chance)
    },
  },
  {
    head: "Yes bid / ask",
    numeric: true,
    wideOnly: true,
    cell: ({ quote }) =>
      `${quote?.bid == null ? "–" : centsValue(quote.bid)} / ${quote?.ask == null ? "–" : centsValue(quote.ask)}`,
  },
  {
    head: "Edge ¢",
    numeric: true,
    cell: ({ score }) => {
      const side = betterSide(score) ?? "yes"
      return (
        <EdgeChip
          edge={side === "yes" ? score.edgeYes : score.edgeNo}
          side={side}
          call={score.verdict.kind === "trade"}
        />
      )
    },
  },
  {
    head: "Open on Kalshi",
    action: true,
    cell: ({ spec }) => (
      <a
        href={contractUrl(spec)}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={`Open ${contractName(spec)} on Kalshi in a new tab`}
        className="-my-2 ml-auto grid size-8 place-items-center rounded-lg text-muted-foreground hover:bg-raised hover:text-foreground pointer-coarse:size-11"
      >
        <ArrowUpRightIcon aria-hidden="true" className="size-4" />
      </a>
    ),
  },
]

/** Everything ktrader follows, grouped by when it ends. */
export function MarketsView({ setup }: { setup?: React.ReactNode }) {
  const state = useLiveState()
  const [kind, setKind] = React.useState<GroupKind>("all")
  if (state === "connecting") return <MarketsSkeleton />
  if (state === "off")
    return (
      <>
        <MarketsHeader />
        <div className="grid gap-10 xl:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
          <EmptyState
            size="page"
            icon={<ListIcon />}
            title="Live prices are not connected"
            description="Every Bitcoin contract ktrader follows, in one list, with the side that pays better."
          />
          {setup}
        </div>
      </>
    )
  return (
    <>
      <MarketsHeader />
      <div className="-mx-4 mb-6 overflow-x-auto px-4 md:mx-0 md:px-0">
        <Segmented
          className="w-max"
          label="Show"
          value={kind}
          onChange={setKind}
          segments={KINDS}
        />
      </div>
      <Groups kind={kind} />
    </>
  )
}

function Groups({ kind }: { kind: GroupKind }) {
  // Drawn again with the contracts, about once a second. What is above this, and the other pages, are not.
  const groups = useDesk((desk) => marketGroups(desk, kind)) ?? []
  return (
    <>
      {groups.length === 0 && (
        <EmptyState title="Nothing to show" description={NOTHING[kind]} />
      )}
      <div className="grid gap-x-10 gap-y-10 xl:grid-cols-2">
        {groups.map((group) => (
          <GroupPanel key={group.title} group={group} />
        ))}
      </div>
    </>
  )
}

function GroupPanel({
  group: { title, closeTs, contracts },
}: {
  group: Group
}) {
  return (
    <Panel
      title={title}
      className={closeTs === null ? "xl:col-span-2" : undefined}
      description={
        closeTs !== null && (
          <>
            Close in{" "}
            <TimeLeft until={closeTs} className="font-medium text-foreground" />
          </>
        )
      }
    >
      <DataTable
        caption={title}
        columns={COLUMNS}
        rows={contracts}
        keyOf={({ spec }) => spec.ticker}
      />
    </Panel>
  )
}

function MarketsHeader() {
  return (
    <PageHeader
      title="Markets"
      description="Every Bitcoin contract ktrader follows on Kalshi, with the side that pays better."
    />
  )
}

function MarketsSkeleton() {
  return (
    <>
      <MarketsHeader />
      <div
        role="status"
        aria-label="Loading contracts"
        className="grid gap-10 xl:grid-cols-2"
      >
        <RowsSkeleton rows={15} />
        <RowsSkeleton rows={15} />
      </div>
    </>
  )
}
