/**
 * The K Profit Score and the K Safety Score, the same wherever a strategy stands: in the
 * colours of a traffic light, with a word that says the same without the colour.
 */
import { type KScores, scoreTone, type ScoreTone } from "@ktrader/core/account"
import { Explain } from "@ktrader/ui/kit/explain"
import { cn } from "@ktrader/ui/lib/utils"

import type { TwoScores } from "@/app/strategies/picked"

import { projectionWords } from "./projection-words"
import { K_PROFIT, K_SAFETY, kScoreWords, TONE_WORDS } from "./words"

const TONE_TEXT: Record<ScoreTone, string> = {
  good: "tabular-nums text-up",
  fair: "tabular-nums text-warn",
  bad: "tabular-nums text-down",
}
const TONE_BAR: Record<ScoreTone, string> = {
  good: "bg-up-mark",
  fair: "bg-warn-solid",
  bad: "bg-down-mark",
}

/** One score from 1 to 100 with its word and its thin bar. */
export function KScore({
  value,
  className,
}: {
  value: number
  className?: string
}) {
  const tone = scoreTone(value)
  return (
    <span className="inline-grid w-16 gap-1 sm:w-20">
      <span className={cn(TONE_TEXT[tone], className)}>
        {value}
        <span className="sr-only"> out of 100,</span>{" "}
        <span className="text-xs font-medium">{TONE_WORDS[tone]}</span>
      </span>
      <span aria-hidden="true" className="h-1 overflow-hidden rounded bg-muted">
        <span
          className={cn("block h-full", TONE_BAR[tone])}
          style={{ width: `${value}%` }}
        />
      </span>
    </span>
  )
}

const SCORES = [
  { of: "profit", short: "Profit", name: K_PROFIT },
  { of: "safety", short: "Safety", name: K_SAFETY },
] as const

/** Both scores with their short names above them, for a row that is folded up. On a phone they stand below its name. */
export const KScorePair = ({
  scores,
  unscored,
}: {
  scores: TwoScores | null
  /** What stands there without scores. */
  unscored: string
}) =>
  scores === null ? (
    <span className="max-w-44 text-ui text-muted-foreground max-md:order-last max-md:col-span-full md:text-right">
      {unscored}
    </span>
  ) : (
    <span className="flex gap-5 max-md:order-last max-md:col-span-full">
      {SCORES.map(({ of, short, name }) => (
        <span key={of} className="grid justify-items-start">
          <span className="text-xs text-muted-foreground">
            <span aria-hidden="true">{short}</span>
            <span className="sr-only">{name}: </span>
          </span>
          <KScore value={scores[of]} className="text-xl font-semibold" />
        </span>
      ))}
    </span>
  )

/** Both scores as small numbers beside a name: "84 / 54". */
export const KScoresInline = ({ scores }: { scores: TwoScores }) => (
  <span className="font-medium">
    {SCORES.map(({ of, name }, at) => {
      const tone = scoreTone(scores[of])
      return (
        <span key={of}>
          {at > 0 && <span aria-hidden="true"> / </span>}
          <span className="sr-only">
            {" "}
            {name} {TONE_WORDS[tone].toLowerCase()}:{" "}
          </span>
          <span className={TONE_TEXT[tone]}>{scores[of]}</span>
        </span>
      )
    })}
  </span>
)

/** What the replays of a test ended with: the range first, and what it rests on beside it. The middle and the rest stand behind the icon. */
function ProjectedRange({ scores }: { scores: KScores }) {
  const { range, inside, source, mark } = projectionWords(scores)
  return (
    <div>
      <div className="flex items-center gap-1">
        <p className="font-medium">{range}</p>
        <Explain about="this range" isLong>
          <p>{inside}</p>
          {source !== null && <p>{source}</p>}
        </Explain>
      </div>
      <p className="text-ui text-muted-foreground">{mark}</p>
    </div>
  )
}

/** The range of the replays, both scores with what they are read from, and one sentence when something speaks against them. */
export function KScoresView({ scores }: { scores: KScores }) {
  const words = kScoreWords(scores)
  return (
    <div role="group" aria-label="K scores" className="grid gap-3">
      <ProjectedRange scores={scores} />
      <dl className="grid gap-x-10 gap-y-3 sm:grid-cols-2">
        {(
          [
            [K_PROFIT, scores.profit, words.short.profit, words.profit],
            [K_SAFETY, scores.safety, words.short.safety, words.safety],
          ] as const
        ).map(([name, value, short, detail]) => (
          <div key={name} className="grid content-start gap-1">
            <dt className="flex items-center gap-1 text-ui text-muted-foreground">
              {name}
              <Explain about={name}>{detail}</Explain>
            </dt>
            <dd>
              <KScore value={value} className="text-2xl font-semibold" />
            </dd>
            <dd className="text-ui text-soft">{short}</dd>
          </div>
        ))}
      </dl>
      {words.warning !== null && (
        <p className="text-ui font-medium">{words.warning}</p>
      )}
    </div>
  )
}
