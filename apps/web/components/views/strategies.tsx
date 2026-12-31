"use client"

import { DEFAULT_ACCOUNT, FAIR_SCORE, GOOD_SCORE } from "@ktrader/core/account"
import { Button } from "@ktrader/ui/components/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@ktrader/ui/components/collapsible"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { Folded } from "@ktrader/ui/kit/folded"
import { Panel } from "@ktrader/ui/kit/panel"
import { Segmented } from "@ktrader/ui/kit/segmented"
import { plainDollars } from "@ktrader/ui/lib/format"
import { ChevronDownIcon } from "lucide-react"
import * as React from "react"

import { Proposals } from "@/app/strategies/actions"
import type { StrategiesPage, StrategyRow } from "@/app/strategies/load"
import { scoreBook } from "@/app/strategies/picked"
import {
  ContractChoiceBar,
  useContractChoice,
} from "@/components/contract-choice"
import { Problems } from "@/components/held-back"
import { MoreLink } from "@/components/more-link"
import { PageHeader } from "@/components/page-header"
import { RowsSkeleton } from "@/components/rows-skeleton"
import {
  DeletedStrategies,
  type Deleting,
  DeletingBar,
  useDeleting,
} from "@/components/strategies/deleting"
import {
  type Assigning,
  StrategyDetails,
} from "@/components/strategies/details"
import { TrackRecord } from "@/components/strategies/record"
import { Setups } from "@/components/strategies/setups"
import {
  type Order,
  ORDERS,
  seriesOnShelves,
  shelvesOf,
} from "@/components/strategies/shelf"
import { ShelfList } from "@/components/strategies/shelf-list"
import { KScorePair } from "@/components/strategy-results/k-scores"
import {
  K_PROFIT,
  K_SAFETY,
  lacks,
  newestTest,
  scoresOf,
  testWords,
} from "@/components/strategy-results/words"

export function StrategiesHeader() {
  return (
    <PageHeader
      title="Strategies"
      details={
        <>
          <p>
            What a bot can trade, by asset class. Each night tests every
            strategy again with {plainDollars(DEFAULT_ACCOUNT.start)} and the
            newest days.
          </p>
          <p>
            Both scores run from 1 to 100, higher is better. The {K_PROFIT} says
            how much the test made of the money, the {K_SAFETY} how surely. From{" "}
            {GOOD_SCORE} on a score is green, from {FAIR_SCORE} on amber, and
            below that red. A strategy that trades rarely can make much on each
            contract and still have a low {K_PROFIT}.
          </p>
          <p>
            The bars show the last weeks of the test: above the line it made
            money, below it lost. The dark ones are the newest.
          </p>
          <p>
            A strategy that you delete goes from every list. A bot that has it
            keeps it, and you can put it back at the end of this page.
          </p>
        </>
      }
    />
  )
}

export const StrategiesSkeleton = () => (
  <div role="status" aria-label="Loading">
    <RowsSkeleton rows={8} />
  </div>
)

/**
 * What can be traded, by asset class, then how it did live, what goes together in one
 * account, the owner's own rules, and last what the program proposes and what was deleted.
 */
export function StrategiesView({
  strategies,
  own,
  deleted,
  testedTs,
  proposals,
  problems,
  tracks,
  setupTests,
  readings,
  gone,
  ...assigning
}: StrategiesPage) {
  const [choice, setChoice] = useContractChoice()
  const [order, setOrder] = React.useState<Order>("score")
  const deleting = useDeleting()
  const rows = strategies
    .flatMap((one) => one.rows)
    .filter(({ ref }) => !deleting.isHidden(ref))
  const shelves = shelvesOf(rows, choice, order)
  const scores = scoreBook([...rows, ...own])
  // One that trades two asset classes stands on two shelves.
  const listed = new Set(
    shelves.flatMap((shelf) => shelf.rows.map(({ row }) => row))
  )
  return (
    <div className="grid gap-10">
      <Problems problems={problems} />
      <div className="grid gap-5">
        <ContractChoiceBar
          tickers={[
            ...seriesOnShelves(rows),
            ...(tracks ?? []).map(({ series }) => series),
          ]}
          choice={choice}
          onChange={setChoice}
        />
        {shelves.length === 0 ? (
          <EmptyState
            title={
              rows.length === 0
                ? "No strategies left"
                : "No strategy for these contracts yet"
            }
            description={
              rows.length === 0
                ? "You deleted all of them. Put one back at the end of this page."
                : "Choose other contracts above."
            }
          />
        ) : (
          <>
            <div className="flex items-center justify-between gap-3">
              <Segmented
                label="Sort by"
                segments={[...ORDERS]}
                value={order}
                onChange={setOrder}
              />
              {deleting.selected === null && (
                <Button
                  variant="outline"
                  onClick={() => {
                    deleting.close()
                    deleting.select([])
                  }}
                  className="touch-target"
                >
                  Select
                </Button>
              )}
            </div>
            <ShelfList {...{ shelves, testedTs, order, assigning, deleting }} />
          </>
        )}
      </div>
      <TrackRecord tracks={tracks} choice={choice} />
      <Setups
        readings={readings}
        tests={setupTests}
        gone={gone}
        scores={scores}
      />
      <Own
        rows={own.filter(({ ref }) => !deleting.isHidden(ref))}
        assigning={assigning}
        deleting={deleting}
      />
      {proposals.length > 0 && (
        <Folded title={`Suggestions (${proposals.length})`}>
          <Proposals
            proposals={proposals}
            paperRunEnds={assigning.paperRunEnds}
            scores={scores}
          />
        </Folded>
      )}
      <DeletedStrategies rows={deleted} deleting={deleting} />
      <DeletingBar rows={[...listed]} deleting={deleting} />
    </div>
  )
}

function Own({
  rows,
  assigning,
  deleting,
}: {
  rows: readonly StrategyRow[]
  assigning: Assigning
  deleting: Deleting
}) {
  return (
    <Panel
      title="Your own"
      explain="Rules that you committed on the Backtest page, and others that a bot has traded."
      action={<MoreLink href="/backtest">Backtest</MoreLink>}
    >
      {rows.length === 0 ? (
        <EmptyState
          size="small"
          title="None yet"
          description="Change a rule on the Backtest page, test it and commit it. It is then listed here, and a bot can trade it."
        />
      ) : (
        <ul className="divide-y border-y">
          {rows.map((row) => (
            <li key={row.ref}>
              <Collapsible>
                <CollapsibleTrigger className="group grid w-full grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 gap-y-2 py-3.5 text-left hover:bg-muted/40 md:grid-cols-[minmax(0,1fr)_auto_auto]">
                  <span className="grid min-w-0 gap-0.5">
                    <span className="font-semibold">{row.title}</span>
                    <span className="text-ui text-soft">{testWords(row)}</span>
                  </span>
                  <KScorePair
                    scores={scoresOf(row)}
                    unscored={lacks(newestTest(row)?.account ?? null)}
                  />
                  <ChevronDownIcon
                    aria-hidden="true"
                    className="mt-1 size-4 text-muted-foreground transition-transform group-data-panel-open:rotate-180"
                  />
                </CollapsibleTrigger>
                <CollapsibleContent className="pb-4">
                  <StrategyDetails
                    row={row}
                    assigning={assigning}
                    deleting={deleting}
                  />
                </CollapsibleContent>
              </Collapsible>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  )
}
