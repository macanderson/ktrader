"use client"

import { Skeleton } from "@ktrader/ui/components/skeleton"
import { DIRECTION_TEXT, directionOf } from "@ktrader/ui/kit/direction"
import { EdgeVerdict } from "@ktrader/ui/kit/edge-verdict"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { Panel } from "@ktrader/ui/kit/panel"
import { Segmented } from "@ktrader/ui/kit/segmented"
import { signedDollars } from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"
import type { Route } from "next"
import Link from "next/link"
import * as React from "react"

import { SIDES } from "@/app/bot/side"
import { byClass, contractPath } from "@/app/trading/contracts"
import {
  activeContracts,
  type ContractSide,
  type ContractTrading,
  type Trading,
} from "@/app/trading/model"
import { PULSE_SPANS, type PulseSpan } from "@/app/trading/pulses"
import { Problems } from "@/components/held-back"
import { MoreLink } from "@/components/more-link"
import { AccountPulse, SPAN_WORDS } from "@/components/views/home-account"
import { useFresh } from "@/lib/fresh"

/**
 * The dashboard: for each account the numbers to watch and whether they get better or
 * worse (`AccountPulse`), then every market that the bots trade. One switch chooses the
 * period for both accounts. `tradingOf` has every period already, so nothing is asked again.
 */
const NAMES = "w-[36%] pr-3 text-left"
const FIGURES = "w-[32%] pl-3 text-right"

const SPANS = PULSE_SPANS.map((value) => ({
  value,
  label: SPAN_WORDS[value].label,
}))

export function HomeView({ first }: { first: Trading }) {
  const { value, problem } = useFresh("/api/trading", first)
  const [span, setSpan] = React.useState<PulseSpan>("week")
  const { bots, contracts, problems } = value
  return (
    <div className="grid min-w-0 gap-y-10">
      <h1 className="sr-only">Home</h1>
      {(problems.length > 0 || problem !== null) && (
        <Problems
          problems={problem === null ? problems : [problem, ...problems]}
        />
      )}
      <div className="-mb-4 flex items-center justify-between gap-x-3">
        <Segmented
          label="Period"
          segments={SPANS}
          value={span}
          onChange={setSpan}
          className="max-sm:min-w-0 max-sm:flex-1"
        />
        <MoreLink href={"/reports" as Route}>Reports</MoreLink>
      </div>
      {SIDES.map(({ value: side, label }) => (
        <AccountPulse
          key={side}
          side={side}
          label={label}
          bot={bots[side]}
          span={span}
        />
      ))}
      <BeingTraded contracts={activeContracts(contracts)} bots={bots} />
    </div>
  )
}

/** Every contract type that a bot is on, by asset class, with what the bots of each side made there. */
function BeingTraded({
  contracts,
  bots,
}: {
  contracts: readonly ContractTrading[]
  bots: Trading["bots"]
}) {
  return (
    <Panel
      title="Markets being traded"
      action={<MoreLink href="/markets">All markets</MoreLink>}
    >
      {contracts.length === 0 ? (
        <EmptyState
          title="No market is being traded"
          description="Give a bot a strategy, and every market that it trades shows up here with what it makes there."
        />
      ) : (
        <div className="@container/table">
          <table className="w-full table-fixed">
            <caption className="sr-only">
              What the bots made in each market so far, and whether that is what
              the tests of its strategies promised
            </caption>
            <thead className="max-lg:sr-only">
              <tr className="border-b border-border-strong [&>*]:pb-2 [&>*]:eyebrow [&>*]:text-muted-foreground">
                <th scope="col" className={NAMES}>
                  Market
                </th>
                {SIDES.map(({ value, label }) => (
                  <th key={value} scope="col" className={FIGURES}>
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            {byClass(contracts, ({ facts }) => facts).map(({ of, members }) => (
              <tbody key={of.id} className="group/class">
                <tr>
                  <th
                    scope="rowgroup"
                    colSpan={3}
                    className="pt-1 pb-1 text-left eyebrow text-muted-foreground lg:pt-4"
                  >
                    {of.name}
                  </th>
                </tr>
                {members.map((contract) => (
                  <Market
                    key={contract.facts.series}
                    contract={contract}
                    bots={bots}
                  />
                ))}
              </tbody>
            ))}
          </table>
        </div>
      )}
    </Panel>
  )
}

function Market({
  contract: { facts, sides },
  bots,
}: {
  contract: ContractTrading
  bots: Trading["bots"]
}) {
  return (
    <tr className="relative border-t hover:bg-muted/50 [&>*]:py-2.5 [&>*]:align-top">
      <th scope="row" className={cn(NAMES, "font-normal")}>
        {/* The whole row leads there. */}
        <Link
          href={contractPath(facts)}
          className="after:absolute after:inset-0"
        >
          <span className="block font-semibold">{facts.asset.name}</span>
          <span className="block text-xs text-pretty text-muted-foreground">
            {facts.kind.name}
          </span>
        </Link>
      </th>
      {SIDES.map(({ value: side }) => (
        <td key={side} className={FIGURES}>
          <There
            at={sides[side]}
            isTrading={sides[side].isTrading ?? bots[side].isTrading}
          />
        </td>
      ))}
    </tr>
  )
}

/** The bots of one side in one market. The verdict is only for what it trades there right now. */
function There({
  at: { duty, returns, verdict },
  isTrading,
}: {
  at: ContractSide
  /** Whether a bot that is on duty there trades at all. */
  isTrading: boolean
}) {
  if (duty === null)
    return (
      <span className="text-faint">
        <span aria-hidden="true">–</span>
        <span className="sr-only">not traded</span>
      </span>
    )
  const { trades, pnl } = returns.all
  return (
    <span className="grid justify-items-end gap-1">
      <span
        className={cn(
          "font-semibold tabular-nums",
          DIRECTION_TEXT[directionOf(pnl)]
        )}
      >
        {trades === 0 ? "$0.00" : signedDollars(pnl)}
      </span>
      {duty === "running" && verdict !== null ? (
        <EdgeVerdict kind={verdict} words="short" />
      ) : (
        <span className="text-xs text-muted-foreground">
          {duty === "past"
            ? "Stopped"
            : isTrading
              ? "Next start"
              : "Bot is off"}
        </span>
      )}
    </span>
  )
}

export const HomeSkeleton = () => (
  <div role="status" aria-label="Loading your bots" className="grid gap-y-10">
    <Skeleton className="h-9 w-64 rounded-lg" />
    <Skeleton className="h-96 rounded-xl" />
    <Skeleton className="h-96 rounded-xl" />
  </div>
)
