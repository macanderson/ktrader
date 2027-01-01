import type {
  LabCounts,
  LabOpen,
  LabOverview,
  LabResult,
} from "@ktrader/core/lab-overview"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { ResearchIcon } from "@ktrader/ui/kit/icons"
import { Panel } from "@ktrader/ui/kit/panel"
import {
  CirclePlayIcon,
  GavelIcon,
  HourglassIcon,
  ListStartIcon,
  UserIcon,
} from "lucide-react"
import Link from "next/link"

import { DataTable } from "@/components/data-table"
import { ExperimentState } from "@/components/lab/experiments/list-view"
import { MoreLink } from "@/components/more-link"
import { labTabPath, unusedPath } from "@/lib/lab/address"
import { experimentPath, experimentsPath } from "@/lib/lab/experiments/address"
import {
  followedWords,
  growthWords,
  VERDICT_WORDS,
} from "@/lib/lab/experiments/words"
import {
  countOfDays,
  EVIDENCE_WORDS,
  luckWords,
  OPEN_WORDS,
  partWords,
  untilWords,
} from "@/lib/lab/results/words"
import { utcDate } from "@/lib/records"

const OPEN_ICONS = {
  decide: GavelIcon,
  owner: UserIcon,
  running: CirclePlayIcon,
  waiting: HourglassIcon,
  ready: ListStartIcon,
}

/** "12 questions tried: 2 held up, 9 did not hold up, 1 unclear". */
const countWords = ({ tried, heldUp, failed, cannotTell }: LabCounts): string =>
  `${tried === 1 ? "1 question" : `${tried} questions`} tried: ${heldUp} held up, ${failed} did not hold up, ${cannotTell} unclear`

/** What held up and waits to be used, what runs, what came out last, and how each subject did. */
export function ResultsView({
  overview,
  isUnusedAlone = false,
  isPractice = false,
}: {
  overview: LabOverview
  /** Only what held up and is not used yet. The overview then has all of it. */
  isUnusedAlone?: boolean
  isPractice?: boolean
}) {
  const { counts, lines, unused, open, newest, subjects } = overview
  if (subjects.all === 0)
    return (
      <EmptyState
        size="page"
        icon={<ResearchIcon />}
        title="No result yet"
        description="An agent registers an experiment before it begins a study. What comes out of it is here from then on."
      />
    )
  const unusedPanel = (
    <UnusedPanel
      unused={unused}
      isAlone={isUnusedAlone}
      isPractice={isPractice}
    />
  )
  if (isUnusedAlone) return unusedPanel
  return (
    <div className="grid gap-10">
      {unusedPanel}
      <Panel
        title="Running and waiting"
        explain="What has no answer yet. First what is overdue, then what needs a verdict, what runs, what waits and what can begin. The days are in UTC."
        fact={open.all > 0 && partWords(open, "experiment")}
        action={
          <MoreLink href={experimentsPath({}, isPractice)}>
            All experiments
          </MoreLink>
        }
      >
        {open.first.length > 0 ? (
          <ul className="divide-y rounded-xl border bg-card">
            {open.first.map((one) => (
              <li key={one.id}>
                <OpenRow open={one} isPractice={isPractice} />
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState
            size="small"
            title="Nothing runs or waits"
            description="An experiment is here from the moment it is registered."
          />
        )}
      </Panel>
      <Panel
        title="Newest results"
        explain="Every result counts, also one that did not hold up: nobody has to try it again. One from the old record was done before experiments were registered, so its words were not written down before its result."
        fact={newest.all > 0 && partWords(newest, "result")}
        action={
          newest.all > 0 && (
            <MoreLink href={experimentsPath({ status: "done" }, isPractice)}>
              All results
            </MoreLink>
          )
        }
      >
        <ResultList
          results={newest.first}
          isPractice={isPractice}
          none={{
            title: "No experiment is done yet",
            description: "The first one to end will be here.",
          }}
        />
      </Panel>
      <Panel
        title="By subject"
        explain={`How many questions each subject has had, and how they ended. The more that were tried, the easier it is for one to hold up by luck.${
          lines > 0
            ? ` Lines of old studies are not counted, ${lines} in all: each belongs to a study that is.`
            : ""
        }`}
        fact={`${countWords(counts)}${
          subjects.first.length < subjects.all
            ? `. ${partWords(subjects, "subject")}`
            : ""
        }`}
      >
        <DataTable
          caption="Questions of each subject"
          rows={subjects.first}
          keyOf={({ subject }) => subject}
          columns={[
            {
              head: "Subject",
              cell: ({ subject }) => (
                <Link
                  href={experimentsPath({ subject }, isPractice)}
                  className="rounded-md break-words underline underline-offset-4 touch-target"
                >
                  {subject}
                </Link>
              ),
            },
            { head: "Tried", numeric: true, cell: ({ tried }) => tried },
            {
              head: VERDICT_WORDS.passes,
              numeric: true,
              cell: ({ heldUp }) => heldUp,
            },
            { head: "Did not", numeric: true, cell: ({ failed }) => failed },
            {
              head: VERDICT_WORDS.unclear,
              numeric: true,
              cell: ({ cannotTell }) => cannotTell,
            },
            {
              ...{ head: "Open", numeric: true, wideOnly: true },
              cell: ({ open: count }) => count,
            },
            {
              ...{ head: "Abandoned", numeric: true, wideOnly: true },
              cell: ({ abandoned }) => abandoned,
            },
          ]}
        />
      </Panel>
    </div>
  )
}

/** What held up and waits to be used, the strongest evidence first. */
function UnusedPanel({
  unused,
  isAlone,
  isPractice,
}: {
  unused: LabOverview["unused"]
  isAlone: boolean
  isPractice: boolean
}) {
  return (
    <Panel
      title="Held up and not used yet"
      details={
        <>
          <p>
            These held up, and nothing is written down as having come of them:
            no candidate, no strategy version and no change. One that is in use
            without such a note stands here too, until somebody writes it down.
          </p>
          <p>
            The strongest evidence comes first, not the largest growth. Among
            many results the largest one is most often luck.
          </p>
          <p>
            First come those that the lab measured with a program of its own,
            then those that were registered before their result, then those of
            the old record. Within each, the one that luck alone matches least
            often comes first, and then the one with the most days.
          </p>
          <p>
            Luck that was written down in words is shown, but the order does not
            compare it: such a result stands below those with a number. Where
            the measured days are not known, the days are those from the first
            day of the data to the last.
          </p>
          <p>
            One from the old record was done before experiments were registered.
            Its words were not written down before its result, so it counts
            least.
          </p>
        </>
      }
      fact={unused.all > 0 && partWords(unused, "result")}
      action={
        isAlone ? (
          <MoreLink href={labTabPath("results", isPractice)}>
            Every group
          </MoreLink>
        ) : (
          unused.first.length < unused.all && (
            <MoreLink href={unusedPath(isPractice)}>
              {`Show all ${unused.all}`}
            </MoreLink>
          )
        )
      }
    >
      <ResultList
        results={unused.first}
        isPractice={isPractice}
        none={{
          title: "Nothing waits to be used",
          description:
            "What holds up is here until a candidate, a version or a change is written down as having come of it.",
        }}
      />
    </Panel>
  )
}

function ResultList({
  results,
  isPractice,
  none,
}: {
  results: readonly LabResult[]
  isPractice: boolean
  none: { title: string; description: string }
}) {
  if (results.length === 0) return <EmptyState size="small" {...none} />
  return (
    <ul className="divide-y rounded-xl border bg-card">
      {results.map((one) => (
        <li key={one.id}>
          <ResultRow result={one} isPractice={isPractice} />
        </li>
      ))}
    </ul>
  )
}

/** The name of an experiment. The whole row leads to it, and its title is what the link is called. */
function RowTitle({
  id,
  title,
  isPractice,
}: {
  id: string
  title: string
  isPractice: boolean
}) {
  return (
    <h3 className="min-w-0 font-semibold break-words">
      <Link
        href={experimentPath(id, isPractice)}
        className="rounded-md after:absolute after:inset-0"
      >
        {title}
      </Link>
    </h3>
  )
}

function ResultRow({
  result: one,
  isPractice,
}: {
  result: LabResult
  isPractice: boolean
}) {
  const facts = [
    {
      what: "Growth",
      value:
        one.percentADay === null
          ? "Not measured"
          : growthWords(one.percentADay),
    },
    { what: "Luck alone", value: luckWords(one) },
    { what: "Days of data", value: countOfDays(one.days) },
    {
      what: "What followed",
      value:
        one.followed === null
          ? "Not written down"
          : followedWords(one.followed),
    },
  ]
  return (
    <article className="relative grid gap-2 px-4 py-4 hover:bg-muted/50 md:px-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <RowTitle id={one.id} title={one.title} isPractice={isPractice} />
        <ExperimentState status="done" verdict={one.verdict} />
      </div>
      {one.finding !== null && (
        <p className="line-clamp-2 max-w-[85ch] break-words tabular-nums">
          {one.finding}
        </p>
      )}
      <p className="text-ui break-words text-muted-foreground tabular-nums">
        {one.subject}, {utcDate(one.ts)}, {EVIDENCE_WORDS[one.evidence]}
        {one.isSeen && ". Not measured by the lab, so it proves nothing"}
      </p>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-ui @min-[44rem]/panel:grid-cols-4">
        {facts.map(({ what, value }) => (
          <div key={what} className="min-w-0">
            <dt className="text-muted-foreground">{what}</dt>
            <dd className="line-clamp-3 break-words tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
    </article>
  )
}

function OpenRow({
  open: one,
  isPractice,
}: {
  open: LabOpen
  isPractice: boolean
}) {
  const Icon = OPEN_ICONS[one.state]
  return (
    <article className="relative grid gap-1.5 px-4 py-4 hover:bg-muted/50 md:px-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <RowTitle id={one.id} title={one.title} isPractice={isPractice} />
        <span className="inline-flex items-center gap-1.5 text-ui font-medium">
          <Icon aria-hidden="true" className="size-4 shrink-0" />
          {OPEN_WORDS[one.state]}
        </span>
      </div>
      <p className="text-ui break-words text-muted-foreground tabular-nums">
        {one.subject}
        {(one.until !== null || one.state === "running") &&
          `. ${untilWords(one)}`}
      </p>
      {one.waitsFor !== null && (
        <p className="line-clamp-3 max-w-[85ch] text-ui break-words">
          Waits for: {one.waitsFor}
        </p>
      )}
    </article>
  )
}
