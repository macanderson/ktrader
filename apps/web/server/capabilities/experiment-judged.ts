/**
 * How an experiment ends by its judge reading, and which experiments are the nearest to a
 * new one: what `experiments.ts` works out so that no agent writes it twice or overlooks it.
 */
import {
  contradictsReading,
  type DecidingNumber,
  type Experiment,
  type ExperimentReading,
  type ExperimentStanding,
} from "@ktrader/core/experiments"

const SIDES: Record<DecidingNumber["direction"], string> = {
  at_least: "at least",
  at_most: "at most",
}

/** A judge reading as the result of its experiment. Its first line is what the lists show. */
export function resultOf(
  { decides }: Pick<Experiment, "decides">,
  reading: ExperimentReading
): string {
  const { metric, unit, value, margin, baselineValue, n } = reading
  const { sampleCount, sampleDays, dataFrom, dataTo } = reading
  const bar =
    decides !== null && decides.metric === metric && decides.unit === unit
      ? decides
      : null
  const first = [
    `${metric}: ${value === null ? "no value" : `${value.toString()} ${unit}`}`,
    margin !== null && `± ${margin.toString()}`,
    bar !== null && `against ${SIDES[bar.direction]} ${bar.bar.toString()}`,
    baselineValue !== null && `beside ${baselineValue.toString()}`,
  ]
  const second = [
    `Judge reading ${n.toString()}`,
    sampleCount !== null && `${sampleCount.toString()} samples`,
    sampleDays !== null && `${sampleDays.toString()} days`,
    dataFrom !== null && dataTo !== null && `from ${dataFrom} to ${dataTo}`,
  ]
  const said = (parts: (string | false)[], between: string): string =>
    parts.filter((part) => part !== false).join(between)
  return `${said(first, " ")}.\n${said(second, ", ")}.`
}

const luckOf = ({
  luckShare,
  versionsTried,
}: ExperimentReading): string | undefined =>
  luckShare === null
    ? undefined
    : `Luck alone does as well ${Number((luckShare * 100).toPrecision(3)).toString()} times in 100${versionsTried === null ? "" : `, after ${versionsTried.toString()} versions`}.`

/** What was sent for an experiment that is done, with what its judge reading says where nothing was sent and nothing is written down. */
export function endedBy(
  judge: ExperimentReading,
  old: Experiment,
  sent: ExperimentStanding
): ExperimentStanding {
  const verdict =
    judge.passed === null ? undefined : judge.passed ? "passes" : "fails"
  // The judge reading was corrected since, so what was written down of the old one is out of date.
  const before = contradictsReading(old.verdict, judge.passed)
    ? { verdict: null, result: null, luck: null }
    : old
  return {
    ...sent,
    verdict: sent.verdict ?? before.verdict ?? verdict,
    result: sent.result ?? before.result ?? resultOf(old, judge),
    luck: sent.luck ?? before.luck ?? luckOf(judge),
  }
}

type Words = Pick<Experiment, "title" | "question" | "hypothesis">
const wordsOf = ({ title, question, hypothesis }: Words): Set<string> =>
  new Set(
    `${title} ${question} ${hypothesis}`.toLowerCase().match(/[\p{L}\d]{3,}/gu)
  )

/** These experiments with the one first that shares the most words with `wish`. Those that share as many keep their order. */
export function nearestFirst<T extends Words>(
  experiments: readonly T[],
  wish: Words
): T[] {
  const asked = wordsOf(wish)
  const near = new Map(
    experiments.map((one) => {
      const words = wordsOf(one)
      const shared = [...words].filter((word) => asked.has(word)).length
      return [one, shared / Math.max(1, words.size + asked.size - shared)]
    })
  )
  return [...experiments].sort(
    (a, b) => (near.get(b) ?? 0) - (near.get(a) ?? 0)
  )
}
