"use client"

import { DEFAULT_ACCOUNT, FAIR_SCORE, GOOD_SCORE } from "@ktrader/core/account"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@ktrader/ui/components/collapsible"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { Panel } from "@ktrader/ui/kit/panel"
import { plainDollars } from "@ktrader/ui/lib/format"
import { ChevronDownIcon } from "lucide-react"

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
  type Assigning,
  StrategyDetails,
} from "@/components/strategies/details"
import { TrackRecord } from "@/components/strategies/record"
import { Setups } from "@/components/strategies/setups"
import { seriesOnShelves, shelvesOf } from "@/components/strategies/shelf"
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
            What a bot can trade, by asset class, the best first. Each night
            tests every strategy again with{" "}
            {plainDollars(DEFAULT_ACCOUNT.start)} and the newest days.
          </p>
          <p>
            Both scores run from 1 to 100, higher is better. The {K_PROFIT} says
            how much the test made of the money, the {K_SAFETY} how surely. From{" "}
            {GOOD_SCORE} on a score is green, from {FAIR_SCORE} on amber, and
            below that red.
          </p>
          <p>
            A strategy that lost money, or that is more than a tenth behind the
            best one of its contract type, is not offered.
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
 * What can be traded, by asset class and best first, then how it did live, what goes
 * together in one account, and the owner's own rules.
 */
export function StrategiesView({
  strategies,
  own,
  testedTs,
  proposals,
  problems,
  tracks,
  setupTests,
  readings,
  ...assigning
}: StrategiesPage) {
  const [choice, setChoice] = useContractChoice()
  const rows = strategies.flatMap((one) => one.rows)
  const shelves = shelvesOf(rows, choice)
  const scores = scoreBook([...rows, ...own])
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
            title="No strategy for these contracts yet"
            description="The nights test every strategy on the contracts that they have saved days of. One that passes shows up here."
          />
        ) : (
          <ShelfList
            shelves={shelves}
            testedTs={testedTs}
            assigning={assigning}
          />
        )}
      </div>
      {proposals.length > 0 && (
        <Panel
          title="What the last days propose"
          explain="Another version of a strategy that a bot trades did surely better. A bot gets it when you press, and at no other time."
        >
          <Proposals
            proposals={proposals}
            paperRunEnds={assigning.paperRunEnds}
            scores={scores}
          />
        </Panel>
      )}
      <TrackRecord tracks={tracks} choice={choice} />
      <Setups readings={readings} tests={setupTests} scores={scores} />
      <Own rows={own} assigning={assigning} />
    </div>
  )
}

function Own({
  rows,
  assigning,
}: {
  rows: readonly StrategyRow[]
  assigning: Assigning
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
                  <StrategyDetails row={row} assigning={assigning} />
                </CollapsibleContent>
              </Collapsible>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  )
}
