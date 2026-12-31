"use client"

import { factsOf } from "@ktrader/kalshi/contract-kinds"
import { buttonVariants } from "@ktrader/ui/components/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@ktrader/ui/components/collapsible"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { Panel } from "@ktrader/ui/kit/panel"
import { cn } from "@ktrader/ui/lib/utils"
import { ChevronDownIcon } from "lucide-react"
import Link from "next/link"

import type { PartNow } from "@/app/bot/live"
import { botWords, partWords } from "@/app/bot/live-words"
import { legName } from "@/app/bot/plan-words"
import { byClass, contractPath } from "@/app/trading/contracts"
import { MoreLink } from "@/components/more-link"
import { kindOf } from "@/lib/records"

import { Decisions, type SaveOwnPrice } from "./decisions"
import { SideMark, useLive } from "./live-view"

/**
 * Every contract type that the bot trades, and what it does there right now. A row opens to
 * every decision of the contract that trades now. What a strategy is and how it did in its
 * tests is on its own page, and what it made for this bot is in `run-view.tsx`.
 */
export function Traded({
  now,
  commit,
  onOwnPrice,
}: {
  now: number
  commit: string | null
  onOwnPrice: SaveOwnPrice
}) {
  const { view, opened, open } = useLive()
  const { parts } = view
  return (
    <Panel title="What it trades">
      {/* What the bot decides is read out. The prices would never stop. */}
      <p aria-live="polite" className="sr-only">
        {view.calls.length > 0 && botWords(view)}
      </p>
      {parts.length === 0 ? (
        <EmptyState
          title="No strategy is assigned"
          description="Pick one on the Strategies page. The bot trades it from its next start on."
          action={
            <Link href="/strategies" className={buttonVariants()}>
              Pick a strategy
            </Link>
          }
        />
      ) : (
        <div className="grid gap-7">
          {byClass(parts, ({ part }) => factsOf(part.series)).map(
            ({ of, members }) => (
              <section key={of.id} aria-label={of.name}>
                <h3 className="pb-2.5 text-lg font-semibold">{of.name}</h3>
                <ul className="divide-y border-y">
                  {members.map((each) => (
                    <TradedRow
                      key={each.part.key}
                      now={each}
                      isAlone={
                        parts.filter(
                          ({ part }) => part.series === each.part.series
                        ).length === 1
                      }
                      isOpen={each.part.key === opened}
                      onOpen={(isOpen) => open(isOpen ? each.part.key : null)}
                    >
                      <Decisions
                        now={now}
                        commit={commit}
                        onOwnPrice={onOwnPrice}
                      />
                    </TradedRow>
                  ))}
                </ul>
              </section>
            )
          )}
        </div>
      )}
    </Panel>
  )
}

function TradedRow({
  now,
  isAlone,
  isOpen,
  onOpen,
  children,
}: {
  now: PartNow
  /** Whether nothing else of the bot trades these contracts. Otherwise the row says which strategy it is. */
  isAlone: boolean
  isOpen: boolean
  onOpen: (isOpen: boolean) => void
  children: React.ReactNode
}) {
  const facts = factsOf(now.part.series)
  return (
    <li>
      <Collapsible open={isOpen} onOpenChange={onOpen}>
        {/* The row takes the press, not what is in it: a browser drops one that began on something that is gone when the finger lifts. */}
        <CollapsibleTrigger className="group grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 py-3 text-left *:pointer-events-none hover:bg-muted/40 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_auto]">
          <span className="min-w-0">
            <span className="block font-semibold">
              {facts.asset.name}{" "}
              <span className="text-ui font-normal whitespace-nowrap text-muted-foreground">
                {facts.kind.name}
              </span>
            </span>
            {!isAlone && (
              <span className="block text-ui text-pretty text-soft">
                {legName(now.part.rule)}
              </span>
            )}
          </span>
          <ChevronDownIcon
            aria-hidden="true"
            className="size-4 text-muted-foreground transition-transform group-data-panel-open:rotate-180 sm:order-last"
          />
          <span className="col-span-full text-ui sm:col-span-1">
            <Doing now={now} />
          </span>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="mb-4 grid gap-5 rounded-xl border bg-card p-4 md:p-6">
            {children}
            <div className="flex justify-end border-t pt-4">
              <MoreLink href={contractPath(facts)}>Open this market</MoreLink>
            </div>
          </div>
        </CollapsibleContent>
      </Collapsible>
    </li>
  )
}

/** What the strategy did on the contract that trades now. */
function Doing({ now }: { now: PartNow }) {
  const { bought } = now
  const side = bought?.side ?? null
  return (
    <span className="flex flex-wrap items-baseline gap-x-1.5 tabular-nums">
      <span className="text-muted-foreground sm:sr-only">Now</span>
      {bought !== null && side !== null && (
        <SideMark kind={kindOf(bought.ticker)} side={side} />
      )}
      <span className={cn(side === null && "text-soft")}>{partWords(now)}</span>
    </span>
  )
}
