/**
 * What the store of the Lab has about one experiment beside its words: the plan that was fixed
 * before the first number, each reading and the steps. Each part is left out when there is
 * nothing of it, as for every experiment from before there were any.
 */
import { Explain } from "@ktrader/ui/kit/explain"
import {
  CircleCheckIcon,
  CircleDashedIcon,
  CircleHelpIcon,
  CircleXIcon,
} from "lucide-react"
import Link from "next/link"
import * as React from "react"

import { labStrategyPath } from "@/lib/lab/address"
import { experimentPath } from "@/lib/lab/experiments/address"
import { daysWords, ROLE_WORDS } from "@/lib/lab/experiments/words"
import {
  barWords,
  dayWords,
  luckWords,
  READING_WORDS,
  sampleWords,
  timeOf,
  valueWords,
} from "@/lib/lab/results/words"
import type {
  ToldReading,
  WholeExperiment,
} from "@/server/capabilities/experiments-read"

type Fact = { what: string; value: React.ReactNode }

/** Names and what they hold, without those that nobody wrote down. */
function Facts({ facts }: { facts: readonly Fact[] }) {
  return (
    <dl className="grid gap-x-4 gap-y-1 text-ui sm:grid-cols-[9rem_minmax(0,1fr)]">
      {facts
        .filter(({ value }) => value !== null)
        .map(({ what, value }) => (
          <React.Fragment key={what}>
            <dt className="text-muted-foreground not-first:mt-1 sm:not-first:mt-0">
              {what}
            </dt>
            <dd className="break-words whitespace-pre-wrap tabular-nums">
              {value}
            </dd>
          </React.Fragment>
        ))}
    </dl>
  )
}

function Heading({ title, explain }: { title: string; explain: string }) {
  return (
    <div className="mb-2 flex items-center gap-1">
      <h3 className="font-semibold">{title}</h3>
      <Explain about={title}>{explain}</Explain>
    </div>
  )
}

export function PlanPart({
  experiment: one,
  isPractice,
}: {
  experiment: WholeExperiment
  isPractice: boolean
}) {
  const { decides } = one
  const facts: Fact[] = [
    { what: "Why it should pay", value: one.mechanism },
    {
      what: "What decides",
      value: decides && `${decides.metric}. ${barWords(decides)}.`,
    },
    { what: "Compared with", value: decides?.baseline ?? null },
    { what: "What proves it wrong", value: one.killIf },
    { what: "The test", value: one.testPlan },
    { what: "What goes in", value: one.knownInputs },
    { what: "Telling luck apart", value: one.luckPlan },
    { what: "Seen before", value: one.seenBefore },
    { what: "What it is worth", value: one.worth },
    {
      what: "Begins",
      value:
        one.notBefore === null ? null : `${dayWords(one.notBefore)} or later`,
    },
    { what: "Waits for", value: one.waitsFor },
    {
      what: "Goes on from",
      value: one.followsId && (
        <Link
          href={experimentPath(one.followsId, isPractice)}
          className="rounded-md break-all underline underline-offset-4 touch-target"
        >
          {one.followsId}
        </Link>
      ),
    },
    { what: "Came from", value: one.origin },
  ]
  if (facts.every(({ value }) => value === null)) return null
  return (
    <section>
      <Heading
        title="Plan"
        explain="What was fixed before the first number was seen. Nobody can change it after the first reading."
      />
      <Facts facts={facts} />
    </section>
  )
}

/** Whether a reading reached the bar, as an icon and a word. */
function Answer({ passed }: Pick<ToldReading, "passed">) {
  const [Icon, words] =
    passed === null
      ? ([CircleHelpIcon, "Cannot tell"] as const)
      : passed
        ? ([CircleCheckIcon, "Reached the bar"] as const)
        : ([CircleXIcon, "Missed the bar"] as const)
  return (
    <span className="inline-flex items-center gap-1.5 text-ui font-medium">
      <Icon aria-hidden="true" className="size-4 shrink-0" />
      {words}
    </span>
  )
}

export function ReadingsPart({
  experiment: { readings = [], judgedBy, decides },
}: {
  experiment: WholeExperiment
}) {
  if (readings.length === 0) return null
  return (
    <section>
      <Heading
        title="Readings"
        explain="Each one is a measurement, and none is ever changed. One that was wrong stays, and the one that corrects it says so. The verdict rests on one judge reading."
      />
      <ol className="divide-y rounded-xl border bg-card">
        {readings.map((one) => (
          <li key={one.n} className="grid gap-2 px-4 py-4 md:px-5">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <h4 className="font-semibold">
                {one.n}. {READING_WORDS[one.kind]}
              </h4>
              <Answer passed={one.passed} />
            </div>
            {one.n === judgedBy && (
              <p className="text-ui font-medium">
                The verdict rests on this reading.
              </p>
            )}
            {one.provenance === "seen" && (
              <p className="text-ui font-medium">
                Not measured by the lab, so it proves nothing.
              </p>
            )}
            {one.corrects !== null && (
              <p className="text-ui">
                Takes the place of reading {one.corrects}.
              </p>
            )}
            <Facts
              facts={[
                { what: one.metric, value: valueWords(one) },
                {
                  what: "Bar",
                  // A bar is for one number only. Another one may not look as if it had reached it.
                  value:
                    decides?.metric === one.metric && decides.unit === one.unit
                      ? barWords(decides)
                      : null,
                },
                {
                  what: "Compared with",
                  value:
                    one.baselineValue === null
                      ? null
                      : valueWords({
                          ...{ value: one.baselineValue, margin: null },
                          unit: one.unit,
                        }),
                },
                {
                  what: "Luck alone",
                  value: luckWords({ ...one, luck: null }),
                },
                {
                  what: "Measured on",
                  value: `${sampleWords(one)}. ${daysWords({ from: one.dataFrom, to: one.dataTo })}.`,
                },
                { what: "Taken", value: `${timeOf(one.time)} by ${one.by}` },
                { what: "Note", value: one.note },
                {
                  what: "Program",
                  value:
                    one.program === null
                      ? null
                      : [one.program, one.commit].filter(Boolean).join(" at "),
                },
                {
                  what: "Run",
                  value: one.runUrl?.startsWith("https://") ? (
                    <a
                      href={one.runUrl}
                      rel="noreferrer"
                      className="rounded-md break-all underline underline-offset-4 touch-target"
                    >
                      {one.runUrl}
                    </a>
                  ) : (
                    one.runUrl
                  ),
                },
              ]}
            />
          </li>
        ))}
      </ol>
    </section>
  )
}

/** The versions that it tests, that came out of it or that it speaks against. */
export function StrategiesPart({
  experiment: { strategies = [] },
  isPractice,
}: {
  experiment: WholeExperiment
  isPractice: boolean
}) {
  if (strategies.length === 0) return null
  return (
    <section>
      <h3 className="font-semibold">Strategy versions</h3>
      <ul className="mt-1 grid gap-1 text-ui">
        {strategies.map(({ versionId, role }) => (
          <li key={`${versionId} ${role}`} className="break-words tabular-nums">
            <Link
              href={labStrategyPath(versionId.split("@")[0] ?? "", isPractice)}
              className="rounded-md underline underline-offset-4 touch-target"
            >
              {versionId}
            </Link>
            {role !== null && (
              <span className="text-muted-foreground"> {ROLE_WORDS[role]}</span>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}

export function StepsPart({
  experiment: { steps = [] },
}: {
  experiment: WholeExperiment
}) {
  if (steps.length === 0) return null
  return (
    <section>
      <Heading
        title="Steps"
        explain="What is done on the way to an answer, in this order."
      />
      <ol className="grid gap-2 text-ui">
        {steps.map(({ n, text, notBefore, done }) => {
          const Icon = done === null ? CircleDashedIcon : CircleCheckIcon
          return (
            <li key={n} className="flex gap-2">
              <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
              <div className="min-w-0">
                <p className="break-words">{text}</p>
                <p className="text-muted-foreground tabular-nums">
                  {done !== null
                    ? `Done ${timeOf(done)}`
                    : notBefore === null
                      ? "Not done yet"
                      : `Not done yet, on ${dayWords(notBefore)} or later`}
                </p>
              </div>
            </li>
          )
        })}
      </ol>
    </section>
  )
}
