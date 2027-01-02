/** Stand-in data of the experiments and the changes, for `?practice`. Every experiment and every change here is made up. */
import {
  type DecidingNumber,
  type ExperimentReading,
  NO_EXPERIMENT_PLAN,
} from "@ktrader/core/experiments"
import { labOverview, type LabOverview } from "@ktrader/core/lab-overview"

import type {
  ExperimentsPage,
  ToldReading,
  WholeExperiment,
} from "@/server/capabilities/experiments-read"

import { type ExperimentsAsked, isVerdict, REPEATED } from "./address"
import type { ChangesPage } from "./load"

type Whole = WholeExperiment

const experiment = (
  part: Pick<Whole, "id" | "title" | "hypothesis" | "subject" | "registered"> &
    Partial<Whole>
): Whole => ({
  ...NO_EXPERIMENT_PLAN,
  question: "Does the sample rule earn more this way?",
  variation: {},
  data: { source: "Made-up books", from: "2026-11-01", to: "2026-11-30" },
  fingerprint: "sample",
  status: "planned",
  verdict: null,
  result: null,
  luck: null,
  percentADay: null,
  followed: null,
  links: {},
  by: "the owner or another agent, with the command line",
  imported: null,
  repeats: [],
  lines: 0,
  changed: part.registered,
  ...part,
})

const reading = (
  part: Pick<ToldReading, "n"> & Partial<ToldReading>
): ToldReading => ({
  kind: "judge",
  time: "2026-12-27T09:00:00.000Z",
  added: "2026-12-27T09:00:00.000Z",
  dataFrom: "2026-11-01",
  dataTo: "2026-11-30",
  metric: "Net of each contract",
  unit: "cents",
  value: null,
  margin: null,
  baselineValue: null,
  sampleCount: null,
  sampleDays: 30,
  versionsTried: 1,
  luckShare: null,
  passed: null,
  provenance: "lab",
  program: "samples/made_up.py",
  commit: "0123abc",
  runUrl: null,
  outputSha256: null,
  note: null,
  by: "a made-up agent",
  corrects: null,
  ...part,
})
const DECIDES: DecidingNumber = {
  metric: "Net of each contract",
  unit: "cents",
  bar: 0.5,
  direction: "at_least",
  baseline: "The sample rule as it is",
}

const EXPERIMENTS: readonly Whole[] = [
  experiment({
    id: "sample-new-days",
    title: "The sample rule on new days",
    hypothesis: "New days earn 0.5 cents a contract.",
    subject: "sample-rule",
    registered: "2026-12-28T16:00:00.000Z",
    data: { source: "Made-up books", from: "2027-01-01", to: "2027-01-31" },
    notBefore: "2027-02-01",
    followsId: "sample-two-signals",
  }),
  experiment({
    id: "sample-later-start",
    title: "Start the sample rule a minute later",
    hypothesis: "A later start earns 0.2% a day more.",
    subject: "sample-rule",
    registered: "2026-12-28T15:00:00.000Z",
    variation: { startsAfterMinutes: 1 },
  }),
  experiment({
    id: "sample-wide-books",
    title: "The sample rule in wide books",
    hypothesis: "Books with a gap of 3 cents earn 0.1% a day.",
    subject: "sample-books",
    registered: "2026-12-27T12:30:00.000Z",
    status: "running",
    decides: DECIDES,
    steps: [
      {
        ...{ n: 1, text: "Collect the made-up books.", notBefore: null },
        done: "2026-12-27T18:00:00.000Z",
      },
      {
        ...{ n: 2, text: "Judge them once.", notBefore: "2027-01-05" },
        done: null,
      },
    ],
  }),
  experiment({
    id: "sample-two-signals",
    title: "Two sample signals at once",
    question: "Does the sample rule earn more when two signals agree?",
    hypothesis: "Two signals earn 0.5 cents a contract.",
    subject: "sample-signals",
    registered: "2026-12-26T12:00:00.000Z",
    changed: "2026-12-27T10:00:00.000Z",
    status: "done",
    verdict: "passes",
    result: "It earned 1.2 cents a contract on made-up books.",
    luck: "4 in 100, after 3 versions.",
    percentADay: 0.2,
    mechanism: "Made-up traders are slow when two signals agree.",
    killIf: "Less than 0.5 cents a contract.",
    testPlan: "Once, on 30 made-up days.",
    decides: DECIDES,
    readings: [
      reading({
        ...{ n: 1, kind: "learn", value: 2.5, margin: 1.5, sampleCount: 40 },
        ...{ provenance: "seen", note: "A first look at made-up books." },
      }),
      reading({
        ...{ n: 2, value: 1.2, margin: 0.6, baselineValue: 0.1 },
        ...{ sampleCount: 420, versionsTried: 3, luckShare: 0.04 },
        passed: true,
      }),
    ],
    judgedBy: 2,
    steps: [
      {
        ...{ n: 1, text: "Judge it once.", notBefore: null },
        done: "2026-12-27T09:00:00.000Z",
      },
    ],
  }),
  experiment({
    id: "sample-early-exit",
    title: "Sell the sample rule early",
    question: "Does the sample rule earn more when it sells before the result?",
    hypothesis: "Selling at 65 cents earns 0.3% a day more.",
    subject: "sample-rule",
    registered: "2026-12-26T09:00:00.000Z",
    changed: "2026-12-26T18:00:00.000Z",
    variation: { exit: "bid<=65", sellsInParts: false },
    status: "done",
    verdict: "passes",
    result:
      "It earned 0.4% a day more on made-up books.\nThe half with quiet days did as well as the other.",
    luck: "1 in 50, after 4 versions.",
    percentADay: 0.4,
    followed: { kind: "change", what: "sample-rule sells at 65 cents" },
    repeats: [
      {
        time: "2026-12-27T08:00:00.000Z",
        by: "the shepherd",
        id: "sample-exit-again",
        title: "Sell the sample rule at 65 cents",
      },
    ],
    links: {
      pullRequests: ["https://example.com/pull/1"],
      notes: "notes/sample/early-exit.md",
    },
  }),
  experiment({
    id: "sample-slow-books",
    title: "Slow books",
    hypothesis: "Slow books pay 0.5 cents a contract.",
    subject: "sample-books",
    registered: "2026-12-25T12:00:00.000Z",
    changed: "2026-12-26T12:00:00.000Z",
    status: "done",
    verdict: "unclear",
    result: "Too few made-up trades to tell.",
    decides: DECIDES,
    readings: [
      reading({
        ...{ n: 1, value: 0.7, margin: 2.1, sampleCount: 12 },
        ...{ time: "2026-12-26T12:00:00.000Z", luckShare: 0.38 },
        ...{ provenance: "seen", passed: true, sampleDays: 4 },
      }),
    ],
    judgedBy: 1,
  }),
  experiment({
    id: "sample-round-prices",
    title: "Round prices",
    hypothesis: "Prices at a round number pay 0.5 cents a trade.",
    subject: "sample-books",
    registered: "2026-12-25T09:00:00.000Z",
    status: "done",
    verdict: "fails",
    result: "They lost 0.2 cents a trade.",
    luck: "1 in 2.",
    followed: { kind: "nothing" },
    lines: 1,
  }),
  experiment({
    id: "sample-old-weekend",
    title: "The sample rule at weekends",
    question: "Does the sample rule pay at weekends?",
    hypothesis: "Does the sample rule pay at weekends?",
    subject: "sample-rule",
    registered: "2026-12-24T00:00:00.000Z",
    by: null,
    status: "done",
    verdict: "passes",
    result: "2 cents a contract on 90 made-up trades.",
    percentADay: 1.5,
    imported: { file: "notes/sample/old.md", line: 30, date: "2026-12-24" },
  }),
  experiment({
    id: "sample-old-round-prices-cents",
    title: "Round prices, the line on 50 cents",
    question: "Do round prices pay?",
    hypothesis: "Do round prices pay?",
    subject: "sample-books",
    registered: "2026-12-24T00:00:00.000Z",
    by: null,
    status: "done",
    verdict: "fails",
    result: "0.1 cents lost a trade on 300 trades.",
    imported: {
      file: "notes/sample/old.md",
      line: 12,
      date: "2026-12-24",
      partOf: "sample-round-prices",
    },
  }),
]

/** As the registry filters, over the stand-ins. */
export function practiceExperiments({
  text,
  subject,
  status,
  partOf,
}: ExperimentsAsked): ExperimentsPage {
  const wanted = text?.toLowerCase()
  const count = (name: string): number =>
    EXPERIMENTS.filter((one) => one.subject === name).length
  return {
    older: null,
    subjects: [...new Set(EXPERIMENTS.map((one) => one.subject))].map(
      (name) => ({ subject: name, experiments: count(name) })
    ),
    experiments: EXPERIMENTS.filter(
      (one) =>
        (subject === null || one.subject === subject) &&
        (partOf === null || one.imported?.partOf === partOf) &&
        (status === null ||
          (status === REPEATED
            ? one.repeats.length > 0
            : isVerdict(status)
              ? one.verdict === status
              : one.status === status)) &&
        (wanted === undefined ||
          [one.title, one.question, one.hypothesis, one.result, one.id].some(
            (part) => part?.toLowerCase().includes(wanted)
          ))
    ).map((one) => ({
      id: one.id,
      title: one.title,
      subject: one.subject,
      hypothesis: one.hypothesis,
      variation: one.variation,
      data: one.data,
      status: one.status,
      verdict: one.verdict,
      result: one.result?.split("\n")[0] ?? null,
      luck: one.luck,
      percentADay: one.percentADay,
      followed: one.followed,
      registered: one.registered,
      by: one.by,
      imported: one.imported,
      repeats: one.repeats.length,
    })),
  }
}

const ms = (iso: string | null): number => Date.parse(iso ?? "")

/** A reading as the store has it, from how the page is told of it. */
const stored = (
  experimentId: string,
  { time, added, ...told }: ToldReading
): ExperimentReading => ({
  ...told,
  ...{ experimentId, ts: ms(time), addedTs: ms(added) },
})

/** The same overview as of a real registry, on the evening of the newest stand-in. */
export const practiceResults = (isUnusedWhole = false): LabOverview =>
  labOverview(
    EXPERIMENTS.map((one) => {
      const judge = one.readings?.find(({ n }) => n === one.judgedBy)
      const next = one.steps?.find(({ done }) => done === null)
      return {
        experiment: {
          ...one,
          createdTs: ms(one.registered),
          updatedTs: ms(one.changed),
        },
        judge: judge ? stored(one.id, judge) : null,
        nextStep: next ? { ...next, experimentId: one.id, doneTs: null } : null,
        isWithheld: false,
      }
    }),
    { now: Date.UTC(2026, 11, 28, 20), most: 12, isUnusedWhole }
  )

export const PRACTICE_IDS = EXPERIMENTS.map(({ id }) => id)

export const practiceExperiment = (id: string): Whole | null =>
  EXPERIMENTS.find((one) => one.id === id) ?? null

export const practiceChanges: ChangesPage = {
  problems: [],
  older: null,
  changes: [
    {
      id: "agent/sample-1",
      ts: Date.UTC(2026, 11, 28, 16),
      what: "Assign several strategies",
      about: "Put the sample rule with the early exit on duty for Sample bot.",
      details: [{ label: "Strategy", value: "Sample rule 2, early exit" }],
      by: "the shepherd",
      bot: { id: "bsample", name: "Sample bot" },
      state: "done",
      outcome: "Sample bot trades Sample rule 2 now.",
      reason: "It sold too late in 4 of 9 made-up rounds.",
      expected: "Fewer rounds that fall back before the result.",
      expectedPercentADay: 0.3,
      experiment: "sample-early-exit",
      since: { percentADay: 0.21, days: 3.5, trades: 64 },
    },
    {
      id: "version/sample@2",
      ts: Date.UTC(2026, 11, 28, 9),
      what: "Publish Sample rule 2: early exit",
      about: "Sells at 65 cents.",
      details: [],
      by: "a new version of ktrader",
      bot: null,
      state: "done",
      outcome: null,
      reason: "No reason recorded.",
      expected: null,
      expectedPercentADay: null,
      experiment: null,
      since: null,
    },
    {
      id: "bot/paper/sample-2",
      ts: Date.UTC(2026, 11, 27, 9),
      what: "Change limits",
      about: null,
      details: [],
      by: "the owner, on the Bot page",
      bot: { id: "paper", name: "Paper" },
      state: "not_done",
      outcome: "Not carried out. Another change came first.",
      reason: null,
      expected: null,
      expectedPercentADay: null,
      experiment: null,
      since: null,
    },
  ],
}
