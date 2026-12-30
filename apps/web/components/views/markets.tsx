"use client"

import { contractUrl } from "@ktrader/kalshi/links"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { Panel } from "@ktrader/ui/kit/panel"
import { PickTable } from "@ktrader/ui/kit/pick-table"
import { Segmented } from "@ktrader/ui/kit/segmented"
import { ListIcon } from "lucide-react"
import * as React from "react"

import { TimeLeft } from "@/components/live-provider"
import { PageHeader } from "@/components/page-header"
import { RowsSkeleton } from "@/components/views/now"
import { useDesk, useLiveState, useProblem } from "@/lib/live"
import {
  type Group,
  type GroupKind,
  marketGroups,
  oldestPrice,
  priceAgeWords,
} from "@/lib/live/parts"
import { offTitle } from "@/lib/live/problem-words"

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

/** Everything ktrader follows, grouped by when it ends. */
export function MarketsView({ setup }: { setup?: React.ReactNode }) {
  const state = useLiveState()
  const problem = useProblem()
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
            title={offTitle(problem)}
            description="Every Bitcoin contract ktrader follows, in one list, with the side to buy and the prices to get in and out."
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
  const age = useDesk((desk) => oldestPrice(desk, kind))
  return (
    <>
      {age !== null && (
        <p className="mb-6 text-xs text-muted-foreground tabular-nums">
          {priceAgeWords(age)}
        </p>
      )}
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
      <PickTable
        caption={title}
        rows={contracts}
        linkTo={(ticker) => contractUrl({ ticker })}
      />
    </Panel>
  )
}

function MarketsHeader() {
  return (
    <PageHeader
      title="Markets"
      description="Every Bitcoin contract ktrader follows on Kalshi: how it is likely to end, which side to buy, and the prices to get in and out."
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
