/** The last moves on the bench with their reasons, as the log has them. It fits a phone first. */
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { Panel } from "@ktrader/ui/kit/panel"
import Link from "next/link"

import { isStrategyRef } from "@/app/strategies/names"
import { strategyPath } from "@/app/strategies/version-path"
import { MoreLink } from "@/components/more-link"
import {
  loggedWords,
  moveEvidenceWords,
  moveWords,
} from "@/lib/lab/bench/words"
import { experimentPath } from "@/lib/lab/experiments/address"
import type { StrategyBench } from "@/server/capabilities/bench"
import type { BenchMoveTold } from "@/server/capabilities/bench-moves"

export function BenchMoves({
  moves,
  movesNote,
  isPractice,
}: Pick<StrategyBench, "moves" | "movesNote"> & { isPractice: boolean }) {
  return (
    <Panel
      title="Last moves"
      explain="Once an hour a job looks where each strategy stands, and writes down what changed and why. So the time is when it looked. The change came in the hour before, or earlier when the looks before could not tell. Seen first means that the log does not go back further, and is no move."
    >
      {moves === null ? (
        <p className="text-ui text-muted-foreground">
          {movesNote ?? "The last moves are not known."}
        </p>
      ) : moves.length === 0 ? (
        <EmptyState
          size="small"
          title="Nothing in the log yet"
          description="It is written once an hour, and begins with where each strategy stands."
        />
      ) : (
        <>
          {movesNote !== null && (
            <p className="mb-3 text-ui text-muted-foreground">{movesNote}</p>
          )}
          <ol
            aria-label="Last moves on the bench"
            className="divide-y divide-border border-y border-border"
          >
            {moves.map((move, index) => (
              // Two rules without a name of their own can move at one time and in one way.
              <li key={index}>
                <Move move={move} isPractice={isPractice} />
              </li>
            ))}
          </ol>
        </>
      )}
    </Panel>
  )
}

function Move({
  move,
  isPractice,
}: {
  move: BenchMoveTold
  isPractice: boolean
}) {
  const { at, ref, name, contracts, why, experiment } = move
  const title = `${name}, ${contracts}`
  const evidence = moveEvidenceWords(move)
  return (
    <article className="grid gap-1 py-3 text-ui text-pretty">
      <header className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
        <h3 className="min-w-0 font-semibold">
          {isStrategyRef(ref) ? (
            <Link
              href={strategyPath(ref)}
              className="underline-offset-4 hover:underline"
            >
              {title}
            </Link>
          ) : (
            title
          )}
        </h3>
        <time dateTime={at} className="text-muted-foreground tabular-nums">
          {loggedWords(at)}
        </time>
      </header>
      <p className="font-medium">{moveWords(move)}</p>
      <p className="text-muted-foreground">{why}</p>
      {evidence !== null && (
        <p className="text-muted-foreground tabular-nums">{evidence}</p>
      )}
      {experiment !== null && (
        <p>
          <MoreLink href={experimentPath(experiment, isPractice)}>
            Its experiment
          </MoreLink>
        </p>
      )}
    </article>
  )
}
