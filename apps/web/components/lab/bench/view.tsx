/** The bench: how many strategies are in each state and how many made money beyond chance, then each of them (`list.tsx`). */
import { BENCH_STATES } from "@ktrader/core/bench/states"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { Panel } from "@ktrader/ui/kit/panel"
import { StatRow, StatTile } from "@ktrader/ui/kit/stat-tile"

import { isStrategyRef } from "@/app/strategies/names"
import { strategyPath } from "@/app/strategies/version-path"
import { Problems } from "@/components/held-back"
import { MoreLink } from "@/components/more-link"
import { BENCH_STATE_WORDS, countWords, luckWords } from "@/lib/lab/bench/words"
import { experimentsPath } from "@/lib/lab/experiments/address"
import type { StrategyBench } from "@/server/capabilities/bench"

import { BenchList } from "./list"
import { BenchMoves } from "./moves"

const whole = (count: number): string => count.toLocaleString("en-US")

export function StrategyBenchView({
  bench,
  isPractice = false,
}: {
  bench: StrategyBench
  isPractice?: boolean
}) {
  const { problems, unread, totals, experiments, legs, found } = bench
  const { moves, movesNote } = bench
  return (
    <div className="grid gap-10">
      <Problems problems={problems} />
      <Panel
        title="States"
        details={
          <>
            <p>
              A strategy counts once for every kind of contract that it is on.
              When several states fit, the one that is furthest counts, and the
              others are told beside it.
            </p>
            <dl className="grid gap-2">
              {BENCH_STATES.map((state) => (
                <div key={state}>
                  <dt className="font-semibold text-foreground">
                    {BENCH_STATE_WORDS[state].name}
                  </dt>
                  <dd>{BENCH_STATE_WORDS[state].means}</dd>
                </div>
              ))}
            </dl>
            <p>
              The states are worked out when the page loads. This page changes
              nothing.
            </p>
          </>
        }
      >
        <StatRow>
          {BENCH_STATES.map((state) => (
            <StatTile
              key={state}
              label={BENCH_STATE_WORDS[state].name}
              value={countWords(totals.states[state])}
            />
          ))}
        </StatRow>
      </Panel>
      <Panel
        title="Made money beyond chance"
        explain="Those whose average after fees stays above zero even at the low end of what chance explains, 95 times out of 100. Luck alone is about how many would stand there if none of them had an edge. It is a rough number, for trades that have nothing to do with each other. Paper and real money are never added up."
      >
        <StatRow>
          {(
            [
              ["On paper", totals.arrived.paper],
              ["With real money", totals.arrived.real],
            ] as const
          ).map(([label, proof]) => (
            <StatTile
              key={label}
              label={label}
              value={countWords(proof && proof.aboveZero)}
              note={
                proof
                  ? `of ${whole(proof.traded)} that traded. ${luckWords(proof.byLuck)}`
                  : undefined
              }
            />
          ))}
        </StatRow>
      </Panel>
      <Panel
        title="Strategies"
        explain="The furthest first. What a test makes one expect, what arrived on paper and what arrived with real money stand apart. Since when one stands where it does comes from a log that is written once an hour. Seen here first means that the log does not go back further."
        fact={
          found > legs.length
            ? `The first ${whole(legs.length)} of ${whole(found)}`
            : undefined
        }
      >
        {legs.length === 0 ? (
          <EmptyState
            title="No strategy is on the bench yet"
            description="One is here as soon as there is a version of it."
          />
        ) : (
          <BenchList
            rows={legs.map((leg, at) => ({
              key: at.toString(),
              leg,
              href: isStrategyRef(leg.ref) ? strategyPath(leg.ref) : null,
            }))}
            hasTrades={!unread.includes("trades")}
          />
        )}
      </Panel>
      <BenchMoves {...{ moves, movesNote, isPractice }} />
      <Panel
        title="Experiments"
        explain="An experiment has no version and no kind of contract yet, so it is not in the list above."
      >
        {experiments === null ? (
          <p className="text-ui text-muted-foreground">
            How many are planned or running is not known.
          </p>
        ) : (
          <p className="flex flex-wrap gap-x-4 gap-y-1">
            <MoreLink href={experimentsPath({ status: "running" }, isPractice)}>
              {`${whole(experiments.running)} running`}
            </MoreLink>
            <MoreLink href={experimentsPath({ status: "planned" }, isPractice)}>
              {`${whole(experiments.planned)} planned`}
            </MoreLink>
          </p>
        )}
      </Panel>
    </div>
  )
}
