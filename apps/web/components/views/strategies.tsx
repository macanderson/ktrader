import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@ktrader/ui/components/collapsible"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { Panel } from "@ktrader/ui/kit/panel"
import { ChevronDownIcon } from "lucide-react"

import type { BotSide } from "@/app/bot/side"
import { AssignButtons, DeleteSaved, Proposals } from "@/app/strategies/actions"
import type { StrategiesRead, StrategyRow } from "@/app/strategies/load"
import { Problems } from "@/components/held-back"
import { MoreLink } from "@/components/more-link"
import { PageHeader } from "@/components/page-header"
import { EveryStrategy } from "@/components/strategy-results/every-strategy"
import { RecentEdges } from "@/components/strategy-results/recent-edges"
import { recentGroups } from "@/components/strategy-results/recent-words"
import {
  StrategyResults,
  TestLink,
} from "@/components/strategy-results/results"
import { rankedLines } from "@/components/strategy-results/words"
import { RuleSummary } from "@/components/views/backtest"
import { RowsSkeleton } from "@/components/rows-skeleton"

export function StrategiesHeader() {
  return (
    <PageHeader
      title="Strategies"
      description="What each strategy would have made, what your bots made with it, and which bot trades it."
    />
  )
}

export const StrategiesSkeleton = () => (
  <div role="status" aria-label="Loading">
    <RowsSkeleton rows={8} />
  </div>
)

/** Every strategy with its versions, then the owner's own rules. */
export function StrategiesView({
  strategies,
  own,
  paperRunEnds,
  strategiesOn,
  canAdd,
  testedTs,
  proposals,
  problems,
}: StrategiesRead) {
  return (
    <div className="grid gap-12">
      <Problems problems={problems} />
      <p className="max-w-[75ch] text-muted-foreground">
        Each strategy shows what its test made on Kalshi&apos;s real prices next
        to what your bots made with it, coin by coin. All profits are in
        dollars, after fees.
      </p>
      <Panel
        title="What the last days propose"
        description="ktrader only proposes. A bot gets another strategy when you press, and at no other time. A proposal names another version of a strategy that a bot trades: one with an edge beyond its margin in the last 28 days, a profit in the last 90, and more made than the version on duty in both."
      >
        <Proposals proposals={proposals} paperRunEnds={paperRunEnds} />
      </Panel>
      <EveryStrategy
        lines={rankedLines({ strategies, own })}
        testedTs={testedTs}
      />
      <RecentEdges groups={recentGroups({ strategies, own })} />
      {strategies.map(({ id, name, note, rows }) => (
        <Panel key={id} title={name} description={note}>
          <ul className="grid gap-5">
            {rows.map((row, index) => (
              <Version
                key={row.ref}
                row={row}
                title={`${index + 1}. ${row.name ?? ""}`}
                label={`${name} ${index + 1}`}
                paperRunEnds={paperRunEnds}
                strategiesOn={strategiesOn}
                canAdd={canAdd}
              />
            ))}
          </ul>
        </Panel>
      ))}
      <Panel
        title="Your own"
        description="Rules that you committed on the Backtest page, and others that a bot has traded"
        action={<MoreLink href="/backtest">Backtest</MoreLink>}
      >
        {own.length === 0 ? (
          <EmptyState
            title="None yet"
            description="Change a rule on the Backtest page, test it and commit it. It is then listed here, and a bot can trade it."
          />
        ) : (
          <ul className="grid gap-5">
            {own.map((row) => {
              const title = row.name ?? "A rule that a bot traded"
              return (
                <Version
                  key={row.ref}
                  row={row}
                  title={title}
                  label={title}
                  paperRunEnds={paperRunEnds}
                  strategiesOn={strategiesOn}
                  canAdd={canAdd}
                />
              )
            })}
          </ul>
        )}
      </Panel>
    </div>
  )
}

function Version({
  row,
  title,
  label,
  paperRunEnds,
  strategiesOn,
  canAdd,
}: {
  row: StrategyRow
  title: string
  label: string
} & Pick<StrategiesRead, "paperRunEnds" | "strategiesOn" | "canAdd">) {
  const { note, ref, rule, assigned } = row
  const savedId = ref.startsWith("saved:") ? ref.slice("saved:".length) : null
  return (
    <li className="grid min-w-0 content-start gap-5 rounded-xl border bg-card p-5 [--results-surface:var(--card)] md:p-6">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h3 className="text-lg headline">{title}</h3>
          {note !== null && (
            <p className="mt-1 text-ui text-muted-foreground">{note}</p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {savedId !== null && <DeleteSaved id={savedId} name={title} />}
          <TestLink strategy={ref} />
        </div>
      </div>
      <StrategyResults row={row} title={label} />
      {rule.order.kind === "wait" && (
        <p className="text-ui text-muted-foreground">
          Its orders wait, and a test cannot know whether they would have been
          filled. Here one counts as filled only when a trade went through its
          price.
        </p>
      )}
      <Collapsible>
        <CollapsibleTrigger className="group inline-flex min-h-6 items-center gap-1 rounded-md text-ui font-medium text-soft touch-target hover:text-foreground">
          The rule
          <ChevronDownIcon
            aria-hidden="true"
            className="size-4 transition-transform group-data-panel-open:rotate-180"
          />
        </CollapsibleTrigger>
        <CollapsibleContent className="mt-3">
          <RuleSummary rule={rule} />
        </CollapsibleContent>
      </Collapsible>
      <AssignButtons
        strategy={ref}
        label={label}
        assigned={assigned satisfies readonly BotSide[]}
        paperRunEnds={paperRunEnds}
        strategiesOn={strategiesOn}
        canAdd={canAdd}
      />
    </li>
  )
}
