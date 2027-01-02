import { buttonVariants } from "@ktrader/ui/components/button"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { ResearchIcon } from "@ktrader/ui/kit/icons"
import { Panel } from "@ktrader/ui/kit/panel"
import { cn } from "@ktrader/ui/lib/utils"
import type {
  ExperimentStatus,
  ExperimentVerdict,
} from "@ktrader/core/experiments"
import {
  BanIcon,
  CircleCheckIcon,
  CircleHelpIcon,
  CirclePlayIcon,
  CircleXIcon,
  ClipboardListIcon,
} from "lucide-react"
import Link from "next/link"

import {
  experimentPath,
  type ExperimentsAsked,
  experimentsPath,
  newExperimentPath,
} from "@/lib/lab/experiments/address"
import { ExperimentsFilter } from "@/components/lab/experiments/filter"
import {
  followedWords,
  growthWords,
  STATUS_WORDS,
  timesWords,
  VERDICT_WORDS,
} from "@/lib/lab/experiments/words"
import { MoreLink } from "@/components/more-link"
import { dayAndTime } from "@/lib/records"
import type {
  ExperimentsPage,
  ShortExperiment,
} from "@/server/capabilities/experiments-read"

const STATUS_ICONS = {
  planned: ClipboardListIcon,
  running: CirclePlayIcon,
  done: CircleHelpIcon,
  abandoned: BanIcon,
}
const VERDICT_ICONS = {
  passes: CircleCheckIcon,
  fails: CircleXIcon,
  unclear: CircleHelpIcon,
}

/** How an experiment stands, with an icon and a word. One that is done says what came of its hypothesis. */
export function ExperimentState({
  status,
  verdict,
}: {
  status: ExperimentStatus
  verdict: ExperimentVerdict | null
}) {
  const Icon = verdict === null ? STATUS_ICONS[status] : VERDICT_ICONS[verdict]
  return (
    <span className="inline-flex items-center gap-1.5 text-ui font-medium">
      <Icon aria-hidden="true" className="size-4 shrink-0" />
      {status === "done" && verdict !== null
        ? VERDICT_WORDS[verdict]
        : verdict === null
          ? STATUS_WORDS[status]
          : `${STATUS_WORDS[status]}, ${VERDICT_WORDS[verdict].toLowerCase()}`}
    </span>
  )
}

/** Every experiment that fits the filter, newest first. */
export function ExperimentsView({
  page,
  asked,
  isPractice = false,
}: {
  page: ExperimentsPage
  asked: ExperimentsAsked
  isPractice?: boolean
}) {
  const { experiments, subjects, older } = page
  const all = subjects.reduce((sum, one) => sum + one.experiments, 0)
  const isFiltered =
    asked.text !== null ||
    asked.subject !== null ||
    asked.status !== null ||
    asked.partOf !== null
  const isOlder = asked.before !== null
  return (
    <Panel
      title="Experiments"
      explain="Each one is a question about an edge, written down with a sentence that can turn out wrong. Most of them do: that is how the few that hold up are found."
      fact={
        all > 0 &&
        `${all === 1 ? "1 experiment" : `${all} experiments`} on ${subjects.length === 1 ? "1 subject" : `${subjects.length} subjects`}`
      }
      action={
        <div className="flex items-center gap-4">
          {isOlder && (
            <MoreLink
              href={experimentsPath({ ...asked, before: null }, isPractice)}
            >
              Newest
            </MoreLink>
          )}
          <Link
            href={newExperimentPath(null, isPractice)}
            className={cn(buttonVariants({ size: "sm" }), "touch-target")}
          >
            New experiment
          </Link>
        </div>
      }
    >
      {asked.partOf !== null && (
        <p className="mb-4 text-ui text-muted-foreground">
          Lines of the old record that belong to{" "}
          <Link
            href={experimentPath(asked.partOf, isPractice)}
            className="rounded-md break-all underline underline-offset-4 touch-target hover:text-foreground"
          >
            {asked.partOf}
          </Link>
          .
        </p>
      )}
      <ExperimentsFilter
        // What was typed begins anew with each address.
        key={JSON.stringify(asked)}
        asked={asked}
        subjects={subjects}
        isPractice={isPractice}
      />
      {experiments.length > 0 ? (
        <ul className="divide-y rounded-xl border bg-card">
          {experiments.map((one) => (
            <li key={one.id}>
              <ExperimentRow experiment={one} isPractice={isPractice} />
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState
          icon={<ResearchIcon />}
          title={
            isFiltered
              ? "No experiment fits"
              : isOlder
                ? "No older experiments"
                : "No experiment yet"
          }
          description={
            isFiltered
              ? "Choose another subject or state, or clear the filter."
              : isOlder
                ? "These were the first ones."
                : "An agent registers one before it begins a study. It is here from then on."
          }
        />
      )}
      {older !== null && (
        <nav aria-label="More experiments" className="mt-4 flex justify-end">
          <MoreLink
            href={experimentsPath({ ...asked, before: older }, isPractice)}
          >
            Older experiments
          </MoreLink>
        </nav>
      )}
    </Panel>
  )
}

function ExperimentRow({
  experiment: one,
  isPractice,
}: {
  experiment: ShortExperiment
  isPractice: boolean
}) {
  return (
    <article className="relative grid gap-2 px-4 py-4 hover:bg-muted/50 md:px-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 className="min-w-0 font-semibold break-words">
          {/* The whole row leads to the experiment, and the title is what the link is called. */}
          <Link
            href={experimentPath(one.id, isPractice)}
            className="rounded-md after:absolute after:inset-0"
          >
            {one.title}
          </Link>
        </h3>
        <ExperimentState status={one.status} verdict={one.verdict} />
      </div>
      <p className="text-ui text-muted-foreground tabular-nums">
        {one.subject}
        {one.registered !== null &&
          (one.imported === null
            ? `, ${dayAndTime(Date.parse(one.registered))}`
            : `, ${one.imported.date}, from the old record`)}
        {one.by !== null && `, by ${one.by}`}
        {one.repeats > 0 &&
          `. Asked for again ${timesWords(one.repeats)} and refused`}
      </p>
      <dl className="grid max-w-[85ch] gap-x-4 gap-y-1 text-ui sm:grid-cols-[6.5rem_minmax(0,1fr)]">
        <dt className="text-muted-foreground">Hypothesis</dt>
        <dd className="break-words">{one.hypothesis}</dd>
        {one.result !== null && (
          <>
            <dt className="text-muted-foreground">Result</dt>
            <dd className="break-words tabular-nums">{one.result}</dd>
          </>
        )}
        {one.percentADay !== null && (
          <>
            <dt className="text-muted-foreground">Growth</dt>
            <dd className="tabular-nums">{growthWords(one.percentADay)}</dd>
          </>
        )}
        {one.followed !== null && (
          <>
            <dt className="text-muted-foreground">What followed</dt>
            <dd className="break-words">{followedWords(one.followed)}</dd>
          </>
        )}
        {one.luck !== null && (
          <>
            <dt className="text-muted-foreground">Luck alone</dt>
            <dd className="break-words tabular-nums">{one.luck}</dd>
          </>
        )}
      </dl>
    </article>
  )
}
