import type { Ranged } from "@ktrader/core/search/together"
import type { SearchSummary, SurvivorLine } from "@ktrader/live/search/summary"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { Explain } from "@ktrader/ui/kit/explain"
import { ResearchIcon } from "@ktrader/ui/kit/icons"
import { Panel } from "@ktrader/ui/kit/panel"
import { StatTile } from "@ktrader/ui/kit/stat-tile"
import { decimal, percent, signedDecimal } from "@ktrader/ui/lib/format"
import Link from "next/link"

import { DataTable } from "@/components/data-table"
import { experimentPath } from "@/lib/lab/experiments/address"
import { dayAndTime } from "@/lib/records"

const count = (value: number): string => value.toLocaleString("en-US")

/** What it does right now, in a word and a sentence. */
function stateOf({
  isOn,
  why,
  problem,
  round,
  waitsFor,
}: SearchSummary): [string, string] {
  if (!isOn) return ["Off", why]
  if (problem !== null) return ["Cannot run", problem]
  if (waitsFor !== null) return ["Waiting", waitsFor]
  return round
    ? [
        "Searching",
        `Round ${round.number} has scored ${count(round.scored)} rules.`,
      ]
    : ["On", "The first round begins within half an hour."]
}

/** "0.18 (0.02 to 0.33)", or that nobody can say. */
const rangeWords = (range: Ranged, decimals: number): string =>
  range === null
    ? "Unknown"
    : `${decimal(range.value, decimals)} (${decimal(range.low, decimals)} to ${decimal(range.high, decimals)})`

/** The rules that reached each tier, and what it takes to get there. */
const TIERS: readonly {
  name: string
  of: (search: SearchSummary) => number
  asks: string
}[] = [
  {
    name: "Scored",
    of: ({ reached }) => reached.scored,
    asks: "Every rule that was ever tried. Each of them makes it harder for the next one.",
  },
  {
    name: "Better than luck",
    of: ({ reached }) => reached.passed,
    asks: "On the days of the search it earned more than the best of all rules tried so far would by luck, in 95 of 100 searches without any edge.",
  },
  {
    name: "Replayed",
    of: ({ reached }) => reached.replayed,
    asks: "It stands for its near-copies, rules beside it earn too, and it was run through the real backtest with late orders and dearer fills. At most 50 a round.",
  },
  {
    name: "Checked",
    of: ({ reached }) => reached.checked,
    asks: "It earned there too, and was tried once on later days. At most 10 a round.",
  },
  {
    name: "Passed the check",
    of: ({ reached }) => reached.survived,
    asks: "It earned on those later days. Older research has seen them, so this is a filter and no proof.",
  },
  {
    name: "Candidates",
    of: ({ reached }) => reached.candidates,
    asks: "It was written down to be judged on markets that open later. Only those can prove it. At most 5 in 7 days.",
  },
]

export function SearchView({
  search,
  isPractice = false,
}: {
  search: SearchSummary
  isPractice?: boolean
}) {
  const [state, sentence] = stateOf(search)
  const { edges, lanes, nextTs, reached, rounds, survivors } = search
  return (
    <div className="grid gap-10">
      <section aria-label="State of the search" className="grid gap-5">
        <dl className="grid grid-cols-2 gap-x-6 gap-y-6 md:grid-cols-4">
          <StatTile label="Search" value={state} size="compact" />
          <StatTile
            label="Rules scored"
            value={count(reached.scored)}
            note={`${count(search.lastWeek)} in the last 7 days`}
            explain={`${count(reached.copies)} of them made the very trades of another rule, or none. Near-copies count as less than one: all together they were worth ${count(Math.round(reached.effective))} independent tries.`}
          />
          <StatTile
            label="Bar"
            value={decimal(search.bar, 2)}
            explain="How many standard errors above zero a rule has to earn on the days of the search. It rises with every rule that is tried, so that luck gets no better chance."
          />
          <StatTile
            label="Independent edges"
            value={edges ? decimal(edges.value, 1) : null}
            note={
              edges
                ? `${decimal(edges.low, 1)} to ${decimal(edges.high, 1)}`
                : "Nothing passed the check yet"
            }
            explain="Rules that win and lose on the same days are worth less than their number. This is the square of their number over the sum of the squared correlations of their daily profits. The range comes from drawing whole days again."
          />
        </dl>
        <p className="text-ui text-muted-foreground">
          {sentence}
          {nextTs !== null && ` Next round: ${dayAndTime(nextTs)}.`}
        </p>
      </section>

      <Panel
        title="How far the rules came"
        explain="Every round sends its best rules through the same steps. What each step asks stands behind the icon beside it."
      >
        <ol className="divide-y rounded-xl border bg-card">
          {TIERS.map(({ name, of, asks }) => (
            <li
              key={name}
              className="flex items-center justify-between gap-4 px-4 py-2.5 text-ui"
            >
              <span className="flex items-center gap-0.5">
                {name}
                <Explain about={name}>{asks}</Explain>
              </span>
              <span className="tabular-nums">{count(of(search))}</span>
            </li>
          ))}
        </ol>
      </Panel>

      <Panel
        title="Passed the check"
        explain="What each of them earned on the later days, in cents for one contract after fees, with its standard error. Overlap is the share of trades that it shares with a strategy that is traded today. Same days and worst days say how their daily profits move together, from −1 to 1, on all days and on the worst tenth. Unknown means that too few days have trades of both."
      >
        {survivors.length > 0 ? (
          <ul className="divide-y rounded-xl border bg-card">
            {survivors.map((one) => (
              <li key={one.hash} className="grid gap-2 p-4">
                <Survivor one={one} />
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState
            size="small"
            icon={<ResearchIcon />}
            title="No rule passed yet"
            description="Most rounds end without one. A rule that passes stands here."
          />
        )}
      </Panel>

      {lanes.length > 0 && (
        <Panel
          title="Lanes"
          explain="What the search looks at. A lane whose rules were all tried waits for a new plan or for new days."
        >
          <DataTable
            caption="Lanes of the search"
            rows={lanes}
            keyOf={({ id }) => id}
            columns={[
              {
                head: "Lane",
                cell: ({ id, words }) => (
                  <span className="flex items-center gap-0.5">
                    {id}
                    <Explain about={id}>{words}</Explain>
                  </span>
                ),
              },
              {
                ...{ head: "Tried", numeric: true },
                cell: ({ tried }) => count(tried),
              },
              {
                ...{ head: "In all", numeric: true },
                cell: ({ size }) =>
                  size === null ? "Not counted" : count(size),
              },
            ]}
          />
        </Panel>
      )}

      {rounds.length > 0 && (
        <Panel
          title="Rounds"
          explain="The newest first. Each is one experiment of the registry."
        >
          <DataTable
            caption="Rounds of the search"
            rows={rounds}
            keyOf={({ number }) => String(number)}
            columns={[
              {
                head: "Round",
                cell: ({ number, experiment }) => (
                  <Link
                    href={experimentPath(experiment, isPractice)}
                    className="rounded-md underline underline-offset-4 touch-target"
                  >
                    {number}
                  </Link>
                ),
              },
              { head: "Ended", cell: ({ endedTs }) => dayAndTime(endedTs) },
              { ...{ head: "Lane", wideOnly: true }, cell: ({ lane }) => lane },
              {
                ...{ head: "Scored", numeric: true },
                cell: ({ scored }) => count(scored),
              },
              {
                ...{ head: "Bar", numeric: true, wideOnly: true },
                cell: ({ bar }) => decimal(bar, 2),
              },
              {
                ...{ head: "Above it", numeric: true, wideOnly: true },
                cell: ({ passed }) => count(passed),
              },
              {
                ...{ head: "Passed", numeric: true },
                cell: ({ survived }) => survived,
              },
            ]}
          />
        </Panel>
      )}
    </div>
  )
}

function Survivor({ one }: { one: SurvivorLine }) {
  const { candidate, cents, error, pairs, trades, waitsFor, words } = one
  return (
    <>
      <p className="text-ui break-words">{words}</p>
      <p className="text-ui text-muted-foreground tabular-nums">
        {signedDecimal(cents, 2)}¢ a contract, ± {decimal(error, 2)}¢, on{" "}
        {count(trades)} trades.{" "}
        {candidate === null
          ? (waitsFor ?? "It becomes a candidate with the next run.")
          : `Candidate ${candidate}.`}
      </p>
      {pairs.length > 0 && (
        <DataTable
          caption="Beside the strategies that are traded"
          rows={pairs}
          keyOf={({ name }) => name}
          columns={[
            { head: "Beside", cell: ({ name }) => name },
            {
              ...{ head: "Overlap", numeric: true },
              cell: ({ overlap }) => percent(overlap),
            },
            {
              ...{ head: "Same days", numeric: true },
              cell: ({ daily }) => rangeWords(daily, 2),
            },
            {
              ...{ head: "Worst days", numeric: true, wideOnly: true },
              cell: ({ worstDays }) => rangeWords(worstDays, 2),
            },
            {
              ...{ head: "Most lost at once", numeric: true, wideOnly: true },
              cell: ({ worstWindowCents }) =>
                `${decimal(worstWindowCents, 0)}¢`,
            },
          ]}
        />
      )}
    </>
  )
}
