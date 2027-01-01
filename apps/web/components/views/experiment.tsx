import { Explain } from "@ktrader/ui/kit/explain"
import { ChevronLeftIcon } from "lucide-react"
import Link from "next/link"
import * as React from "react"

import { type ExperimentsHome, experimentsPath } from "@/app/research/address"
import { daysWords, variationParts } from "@/app/research/words"
import { ExperimentState } from "@/components/views/experiments"
import { dayAndTime } from "@/lib/records"
import type { WholeExperiment } from "@/server/capabilities/experiments-read"

const timeOf = (iso: string | null): string =>
  iso === null ? "Not known" : dayAndTime(Date.parse(iso))

/** One experiment with everything that is written down about it. */
export function ExperimentView({
  experiment: one,
  isPractice = false,
  home,
}: {
  experiment: WholeExperiment
  isPractice?: boolean
  home?: ExperimentsHome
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
          href={experimentsPath({}, isPractice, home)}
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
            href={experimentsPath({ subject: one.subject }, isPractice, home)}
            className="rounded-md underline underline-offset-4 touch-target hover:text-foreground"
          >
            {one.subject}
          </Link>
          <span>Registered {timeOf(one.registered)}</span>
          <span>Last changed {timeOf(one.changed)}</span>
        </div>
      </header>
      <div className="grid max-w-[75ch] gap-6">
        <Part title="Question">{one.question}</Part>
        <Part
          title="Hypothesis"
          explain="One sentence with a number that can turn out wrong, written down before the first result."
        >
          {one.hypothesis}
        </Part>
        <Part title="Result">{one.result ?? "No result yet."}</Part>
        <Part
          title="Luck alone"
          explain="How likely luck alone does as well, after all the versions that were tried. The more versions, the easier it is for one of them to look good by chance."
        >
          {one.luck ?? "Not written down."}
        </Part>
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
