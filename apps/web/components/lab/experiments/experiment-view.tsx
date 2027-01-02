import { Explain } from "@ktrader/ui/kit/explain"
import { ChevronLeftIcon } from "lucide-react"
import Link from "next/link"
import * as React from "react"

import { experimentPath, experimentsPath } from "@/lib/lab/experiments/address"
import {
  daysWords,
  followedWords,
  growthWords,
  placeWords,
  variationParts,
} from "@/lib/lab/experiments/words"
import { ExperimentState } from "@/components/lab/experiments/list-view"
import { timeOf } from "@/lib/lab/results/words"
import type { WholeExperiment } from "@/server/capabilities/experiments-read"

import { ExperimentControls } from "./edit/controls"
import { PlanPart, ReadingsPart, StepsPart } from "./record"

/** One experiment with everything that is written down about it. */
export function ExperimentView({
  experiment: one,
  isPractice = false,
}: {
  experiment: WholeExperiment
  isPractice?: boolean
}) {
  const variation = variationParts(one.variation)
  const { issue, pullRequests = [], notes, runs = [] } = one.links
  const links = [
    ...(issue === undefined ? [] : [{ what: "Issue", where: issue }]),
    ...pullRequests.map((where) => ({ what: "Pull request", where })),
    ...(notes === undefined ? [] : [{ what: "Notes", where: notes }]),
    ...runs.map((where) => ({ what: "Run", where })),
  ]
  return (
    <article className="grid gap-8">
      <header className="grid gap-3">
        <Link
          href={experimentsPath({}, isPractice)}
          className="inline-flex min-h-6 w-fit items-center gap-0.5 rounded-md text-ui font-medium text-soft touch-target hover:text-foreground"
        >
          <ChevronLeftIcon aria-hidden="true" className="size-4" />
          All experiments
        </Link>
        <h2 className="max-w-[50ch] text-2xl headline break-words">
          {one.title}
        </h2>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-ui text-muted-foreground tabular-nums">
          <span className="text-foreground">
            <ExperimentState status={one.status} verdict={one.verdict} />
          </span>
          <Link
            href={experimentsPath({ subject: one.subject }, isPractice)}
            className="rounded-md underline underline-offset-4 touch-target hover:text-foreground"
          >
            {one.subject}
          </Link>
          {one.imported === null ? (
            <>
              <span>
                Registered {timeOf(one.registered)}
                {one.by !== null && ` by ${one.by}`}
              </span>
              <span>Last changed {timeOf(one.changed)}</span>
            </>
          ) : (
            <span>Written down on {one.imported.date}</span>
          )}
        </div>
        {one.imported !== null && (
          <div className="max-w-[75ch] text-ui text-muted-foreground">
            <p className="break-words">
              From the old record: {placeWords(one.imported)}.
              {one.imported.fromSealedWeeks && " From the sealed weeks."}
              <Explain about="From the old record" className="ml-1">
                It was done before experiments were registered. Its hypothesis
                was not written down here before its result.
              </Explain>
            </p>
            {one.imported.partOf !== undefined && (
              <p className="mt-1">
                Part of{" "}
                <Link
                  href={experimentPath(one.imported.partOf, isPractice)}
                  className="rounded-md break-all underline underline-offset-4 touch-target hover:text-foreground"
                >
                  {one.imported.partOf}
                </Link>
              </p>
            )}
          </div>
        )}
      </header>
      <div className="grid max-w-[75ch] gap-6">
        <Part title="Question">{one.question}</Part>
        <Part
          title="Hypothesis"
          explain="One sentence with a number that can turn out wrong, written down before the first result."
        >
          {one.hypothesis}
        </Part>
        <PlanPart experiment={one} isPractice={isPractice} />
        <Part title="Result">{one.result ?? "No result yet."}</Part>
        <Part
          title="Growth"
          explain="How an account would grow with it, a day and a week. Many experiments measure something else, such as cents a contract, and have no growth."
        >
          {one.percentADay === null
            ? "Not measured."
            : `${growthWords(one.percentADay)}.`}
        </Part>
        <Part title="What followed">
          {one.followed === null
            ? "Not written down."
            : followedWords(one.followed)}
        </Part>
        <Part
          title="Luck alone"
          explain="How likely luck alone does as well, after all the versions that were tried. The more versions, the easier it is for one of them to look good by chance."
        >
          {one.luck ?? "Not written down."}
        </Part>
        <ReadingsPart experiment={one} />
        <StepsPart experiment={one} />
        <ExperimentControls
          // A form begins anew once the experiment is another than before.
          key={one.changed}
          experiment={one}
          isPractice={isPractice}
        />
        <section>
          <h3 className="font-semibold">Data</h3>
          <p className="mt-1 break-words tabular-nums">
            {one.data.source}. {daysWords(one.data)}.
          </p>
        </section>
        {variation.length > 0 && (
          <section>
            <div className="flex items-center gap-1">
              <h3 className="font-semibold">What sets it apart</h3>
              <Explain about="What sets it apart">
                How it differs from the other experiments on the same subject.
              </Explain>
            </div>
            <dl className="mt-1 grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-x-4 gap-y-1 text-ui">
              {variation.map(({ label, value }) => (
                <React.Fragment key={label}>
                  <dt className="break-words text-muted-foreground">{label}</dt>
                  <dd className="break-words tabular-nums">{value}</dd>
                </React.Fragment>
              ))}
            </dl>
          </section>
        )}
        {one.lines > 0 && (
          <section>
            <h3 className="font-semibold">In the old record</h3>
            <Link
              href={experimentsPath({ partOf: one.id }, isPractice)}
              className="mt-1 inline-flex min-h-6 items-center rounded-md text-ui underline underline-offset-4 touch-target"
            >
              {one.lines === 1
                ? "1 line of this study"
                : `${one.lines} lines of this study`}
            </Link>
          </section>
        )}
        {one.repeats.length > 0 && (
          <section>
            <div className="flex items-center gap-1">
              <h3 className="font-semibold">Refused as a repeat</h3>
              <Explain about="Refused as a repeat">
                Somebody asked to register the same test again. It was refused,
                because this one tested it already.
              </Explain>
            </div>
            <ul className="mt-1 grid gap-1 text-ui">
              {one.repeats.map(({ id, title, time, by }) => (
                <li key={id} className="break-words tabular-nums">
                  {title}, {timeOf(time)}, by {by}
                </li>
              ))}
            </ul>
          </section>
        )}
        {links.length > 0 && (
          <section>
            <h3 className="font-semibold">Where the rest is</h3>
            <ul className="mt-1 grid gap-1 text-ui">
              {links.map(({ what, where }, index) => (
                <li key={index} className="break-all">
                  <span className="text-muted-foreground">{what}: </span>
                  {where.startsWith("https://") ? (
                    <a
                      href={where}
                      rel="noreferrer"
                      className="rounded-md underline underline-offset-4 touch-target"
                    >
                      {where}
                    </a>
                  ) : (
                    where
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </article>
  )
}

function Part({
  title,
  explain,
  children,
}: {
  title: string
  explain?: string
  children: string
}) {
  return (
    <section>
      <div className="flex items-center gap-1">
        <h3 className="font-semibold">{title}</h3>
        {explain && <Explain about={title}>{explain}</Explain>}
      </div>
      <p className="mt-1 break-words whitespace-pre-wrap tabular-nums">
        {children}
      </p>
    </section>
  )
}
