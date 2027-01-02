import { factsOf } from "@ktrader/kalshi/contract-kinds"
import { Skeleton } from "@ktrader/ui/components/skeleton"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { Panel } from "@ktrader/ui/kit/panel"
import { StatRow, StatTile } from "@ktrader/ui/kit/stat-tile"
import { ChevronDownIcon, FlaskConicalIcon } from "lucide-react"
import type { Route } from "next"

import { contractName } from "@/app/trading/contracts"
import { Problems } from "@/components/held-back"
import { MoreLink } from "@/components/more-link"
import { dayAndTime } from "@/lib/records"
import type { CandidatesPage } from "@/server/capabilities/candidates-read"

type Candidate = CandidatesPage["candidates"][number]
type Test = NonNullable<Candidate["test"]>

const STATES: Readonly<Record<Test["state"], string>> = {
  not_met: "Not judged yet",
  running: "On trial",
  earned: "Earned its place",
  ended: "Trial ended",
}

/** The wealth of a test and what it needs differ by powers of ten, so both are told in three figures. */
const threeFigures = (amount: number): string =>
  amount.toLocaleString("en-US", { maximumSignificantDigits: 3 })
const wholePercent = (share: number): string => `${Math.floor(share * 100)}%`
const timeOf = (iso: string): string => dayAndTime(Date.parse(iso))

export function CandidatesSkeleton() {
  return (
    <div role="status" aria-label="Loading the rules on trial">
      <Skeleton className="h-64 rounded-xl" />
    </div>
  )
}

/** Every rule that was written down to be judged, newest first. */
export function CandidatesView({
  page,
  isOlder = false,
}: {
  page: CandidatesPage
  /** Whether newer rules than these are on another page. */
  isOlder?: boolean
}) {
  const { listed, older, problem, judged, candidates } = page
  const problems = [problem, judged.problem].filter((one) => one !== null)
  const facts = [
    listed === 1 ? "1 rule" : `${listed} rules`,
    ...(judged.earnedPlaces === null
      ? []
      : [`${judged.earnedPlaces.length} earned a place`]),
    ...(judged.lastDay === null ? [] : [`judged up to ${judged.lastDay}`]),
  ]
  return (
    <Panel
      title="Rules on trial"
      explain={`New rules that an agent or a person wrote down. Each one is replayed on the markets that open after that, at one contract and without money. One that earns its place starts nothing by itself. Of those that do, about ${wholePercent(judged.acceptedFalseShare)} may be luck.`}
      fact={listed > 0 && facts.join(", ")}
      action={
        isOlder && <MoreLink href={"/shepherd" as Route}>Newest rules</MoreLink>
      }
    >
      {problems.length > 0 && (
        <div className="mb-4">
          <Problems problems={problems} />
        </div>
      )}
      {candidates.length > 0 ? (
        <ul className="divide-y rounded-xl border bg-card">
          {candidates.map((one, index) => (
            // A list that was changed by hand can hold a place twice.
            <li key={index}>
              <CandidateRow candidate={one} />
            </li>
          ))}
        </ul>
      ) : (
        problems.length === 0 && (
          <EmptyState
            icon={<FlaskConicalIcon />}
            title={isOlder ? "No older rules" : "No rule on trial yet"}
            description={
              isOlder
                ? "These were the first ones."
                : "Ask the agent to write a new rule down. It is here from then on."
            }
          />
        )
      )}
      {older !== null && (
        <nav aria-label="More rules" className="mt-4 flex justify-end">
          <MoreLink href={`/shepherd?rules=${older}` as Route}>
            Older rules
          </MoreLink>
        </nav>
      )}
    </Panel>
  )
}

function standing({ test }: Candidate): string {
  if (test === null) return "Not known"
  const words = STATES[test.state]
  return test.state === "running" && test.wayToItsPlace !== null
    ? `${words}, ${wholePercent(test.wayToItsPlace)} of the way`
    : words
}

function CandidateRow({ candidate }: { candidate: Candidate }) {
  const { place, written, by, claim, rule, series, lineCents, test, dropsAt } =
    candidate
  return (
    <details className="group">
      <summary className="relative grid cursor-pointer gap-1 py-3 pr-11 pl-4 md:pr-12 md:pl-5">
        <ChevronDownIcon
          aria-hidden="true"
          className="absolute top-3.5 right-4 size-4 text-muted-foreground group-open:rotate-180 md:right-5"
        />
        <h3 className="max-w-[75ch] font-semibold break-words">{claim}</h3>
        <p className="text-ui text-muted-foreground tabular-nums">
          {standing(candidate)}. Place {place}, written by {by}
          {written !== null && `, ${timeOf(written)}`}
        </p>
      </summary>
      <div className="grid gap-5 px-4 pb-5 md:px-5">
        <section className="max-w-[75ch]">
          <h4 className="font-semibold">Rule</h4>
          <p className="break-words">
            {rule ?? "This version of ktrader cannot read the rule."}
          </p>
          <p className="mt-1 text-ui text-muted-foreground">
            {series.map((one) => contractName(factsOf(one))).join("; ")}
          </p>
        </section>
        {test !== null && (
          <TestNumbers test={test} lineCents={lineCents} dropsAt={dropsAt} />
        )}
      </div>
    </details>
  )
}

function TestNumbers({
  test,
  lineCents,
  dropsAt,
}: {
  test: Test
  lineCents: number
  dropsAt: string | null
}) {
  const { rounds, wealth, needs, countsFrom, lastRound, daysLeftOut } = test
  const notes = [
    `Markets that open from ${timeOf(countsFrom)} on count.`,
    ...(dropsAt === null
      ? []
      : [`Its trial ends on ${timeOf(dropsAt)} if it has no place by then.`]),
    ...(test.earned
      ? [
          `It earned its place on ${timeOf(test.earned.at)}, with ${threeFigures(test.earned.wealth)}${test.earned.needed === null ? "" : ` of the ${threeFigures(test.earned.needed)} it needed`}.${test.earned.isNewIdea === false ? " It repeats a rule that had earned one before." : ""}`,
        ]
      : []),
    ...(test.ended
      ? [`Its trial ended on ${timeOf(test.ended.at)}. ${test.ended.inWords}`]
      : []),
    ...(daysLeftOut
      ? [
          `It took no round on ${daysLeftOut} ${daysLeftOut === 1 ? "day" : "days"}, because data was missing or set aside.`,
        ]
      : []),
    ...test.leftOutNow.map(
      ({ series, since, inWords }) =>
        `${contractName(factsOf(series))} takes no round since ${since}: ${inWords}.`
    ),
  ]
  return (
    <div className="grid gap-4">
      <StatRow className="max-w-3xl">
        <StatTile
          label="Evidence"
          value={threeFigures(wealth)}
          note={needs !== null && `Needs ${threeFigures(needs)}`}
          explain="It starts at 1. Rounds that speak for the rule raise it, and the others lower it."
        />
        <StatTile
          label="Rounds"
          value={rounds.toLocaleString("en-US")}
          note={lastRound !== null && `Last one ${timeOf(lastRound)}`}
        />
        <StatTile
          label="Has to make"
          value={`${lineCents}¢`}
          note="More than this a contract, after fees"
        />
      </StatRow>
      <ul className="grid max-w-[75ch] gap-1 text-ui text-muted-foreground tabular-nums">
        {notes.map((note) => (
          <li key={note}>{note}</li>
        ))}
      </ul>
    </div>
  )
}
