/**
 * The K Profit Score and the K Safety Score, the same wherever a strategy stands.
 * The number says it all: the bar beside it only draws it, in one colour.
 */
import type { KScores } from "@ktrader/core/account"
import { cn } from "@ktrader/ui/lib/utils"

import { projectionWords } from "./projection-words"
import { K_PROFIT, K_SAFETY, kScoreWords } from "./words"

/** One score from 1 to 100 with its thin bar. */
export function KScore({
  value,
  className,
}: {
  value: number
  className?: string
}) {
  return (
    <span className={cn("inline-grid w-16 gap-1", className)}>
      <span className="tabular-nums">
        {value}
        <span className="sr-only"> out of 100</span>
      </span>
      <span aria-hidden="true" className="h-1 overflow-hidden rounded bg-muted">
        <span
          className="block h-full bg-foreground"
          style={{ width: `${value}%` }}
        />
      </span>
    </span>
  )
}

/** What the money of a test became in its replays: the range first, then what it rests on. */
export function Projection({ scores }: { scores: KScores }) {
  const { range, inside, source } = projectionWords(scores)
  return (
    <div className="grid max-w-[75ch] gap-1 text-ui">
      <p className="text-lg headline">{range}</p>
      <p>{inside}</p>
      {source !== null && <p className="text-muted-foreground">{source}</p>}
    </div>
  )
}

/** The projection, both scores with what they are read from, and one sentence when something speaks against them. */
export function KScoresView({ scores }: { scores: KScores }) {
  const words = kScoreWords(scores)
  return (
    <div role="group" aria-label="K scores" className="grid gap-3">
      <Projection scores={scores} />
      <dl className="grid gap-x-10 gap-y-3 sm:grid-cols-2">
        {(
          [
            [K_PROFIT, scores.profit, words.profit],
            [K_SAFETY, scores.safety, words.safety],
          ] as const
        ).map(([name, value, detail]) => (
          <div key={name} className="grid content-start gap-1">
            <dt className="text-ui text-muted-foreground">{name}</dt>
            <dd>
              <KScore value={value} className="text-2xl font-semibold" />
            </dd>
            <dd className="max-w-[45ch] text-ui">{detail}</dd>
          </div>
        ))}
      </dl>
      {words.warning !== null && (
        <p className="text-ui font-medium">{words.warning}</p>
      )}
    </div>
  )
}
