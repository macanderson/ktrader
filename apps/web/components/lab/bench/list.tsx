"use client"

import { BENCH_STATES, type BenchState } from "@ktrader/core/bench/states"
import { Badge } from "@ktrader/ui/components/badge"
import { Button } from "@ktrader/ui/components/button"
import { DIRECTION_TEXT, directionOf } from "@ktrader/ui/kit/direction"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { Explain } from "@ktrader/ui/kit/explain"
import { SelectField } from "@ktrader/ui/kit/field"
import type { Route } from "next"
import Link from "next/link"
import * as React from "react"

import {
  BENCH_STATE_WORDS,
  botWords,
  madeWords,
  marginWords,
  needWords,
  NOT_KNOWN,
  openNeedsWords,
  paceWords,
  sinceWords,
  tradesWords,
} from "@/lib/lab/bench/words"
import type { BenchLegTold, BenchMade } from "@/server/capabilities/bench"

/** As many as are shown at first, and with each press more. */
const PAGE = 10

const ALL = "all"

/** A leg with what the server adds for the list: telling a name from an address takes code that reaches the database. */
export interface BenchListRow {
  /** Two rules without a version can share every name, so the place in the list tells them apart. */
  key: string
  leg: BenchLegTold
  /** The page of the strategy. Null for a rule that has none. */
  href: Route | null
}

/** Every strategy of the bench, by ten, and only those in one state or on one kind of contract when asked. */
export function BenchList({
  rows,
  hasTrades,
}: {
  /** The furthest first. */
  rows: readonly BenchListRow[]
  /** False when the trades could not be read: those that are missing may then be there. */
  hasTrades: boolean
}) {
  const [state, setState] = React.useState<BenchState | typeof ALL>(ALL)
  const [series, setSeries] = React.useState<string>(ALL)
  const [shown, setShown] = React.useState(PAGE)
  const show = (change: () => void): void => {
    change()
    setShown(PAGE)
  }
  const fitting = rows.filter(
    ({ leg }) =>
      (state === ALL || leg.state === state) &&
      (series === ALL || leg.series === series)
  )
  const names = new Map(
    rows.flatMap(({ leg: { series: one, contracts } }) =>
      one === null ? [] : [[one, contracts ?? one] as const]
    )
  )
  return (
    <>
      <div className="mb-4 grid max-w-lg grid-cols-2 gap-3">
        <SelectField
          label="State"
          value={state}
          onChange={(next) => show(() => setState(next))}
          choices={[
            { value: ALL, label: "Every state" },
            ...BENCH_STATES.map((one) => ({
              value: one,
              label: BENCH_STATE_WORDS[one].name,
            })),
          ]}
        />
        <SelectField
          label="Contracts"
          value={series}
          onChange={(next) => show(() => setSeries(next))}
          choices={[
            { value: ALL, label: "All contracts" },
            ...[...names]
              .sort(([, one], [, other]) => one.localeCompare(other))
              .map(([value, label]) => ({ value, label })),
          ]}
        />
      </div>
      {fitting.length === 0 ? (
        <EmptyState
          size="small"
          title="No strategy fits"
          description="Choose another state or other contracts."
        />
      ) : (
        <ul aria-label="Strategies on the bench" className="grid gap-3">
          {fitting.slice(0, shown).map(({ key, ...row }) => (
            <li key={key}>
              <BenchRow {...row} hasTrades={hasTrades} />
            </li>
          ))}
        </ul>
      )}
      {shown < fitting.length && (
        <p className="mt-4 flex items-center gap-4">
          <Button
            variant="outline"
            onClick={() => setShown((count) => count + PAGE)}
          >
            Show {Math.min(PAGE, fitting.length - shown)} more
          </Button>
          <span className="text-ui text-muted-foreground tabular-nums">
            {shown} of {fitting.length}
          </span>
        </p>
      )}
    </>
  )
}

function BenchRow({
  leg,
  href,
  hasTrades,
}: Omit<BenchListRow, "key"> & { hasTrades: boolean }) {
  const { name, contracts, state, because, also, needs, bots } = leg
  const { expected, arrived } = leg
  const none = hasTrades ? "No trades" : NOT_KNOWN
  const since = sinceWords(leg)
  const title = contracts === null ? name : `${name}, ${contracts}`
  const known = needs.filter(({ have }) => have !== null)
  // The same ones stand under many strategies, so they take one line.
  const open = needs.filter(({ have }) => have === null)
  return (
    <article className="grid gap-3 rounded-xl border border-border p-4 text-ui">
      <header className="flex items-start justify-between gap-3">
        <h3 className="min-w-0 font-semibold text-pretty">
          {href !== null ? (
            <Link href={href} className="underline-offset-4 hover:underline">
              {title}
            </Link>
          ) : (
            title
          )}
        </h3>
        <Badge variant={state === "live" ? "default" : "secondary"}>
          {BENCH_STATE_WORDS[state].name}
        </Badge>
      </header>
      <div className="grid gap-1 text-pretty">
        {since !== null && (
          <p className="text-muted-foreground tabular-nums">{since}</p>
        )}
        <p>{because.text}</p>
        {also.map(({ condition, text }) => (
          <p key={condition} className="text-muted-foreground">
            {text}
          </p>
        ))}
      </div>
      <dl className="grid gap-3 @min-[34rem]/panel:grid-cols-3">
        <Made
          label="Test expects"
          made={expected}
          none={NOT_KNOWN}
          more={expected && paceWords(expected.tradesADay)}
        />
        <Made label="On paper" made={arrived.paper} none={none} />
        <Made label="Real money" made={arrived.real} none={none} />
      </dl>
      {bots.length > 0 && (
        <Lines title="Bots">
          {bots.map((bot) => (
            <li key={`${bot.money} ${bot.id}`}>
              {botWords(bot)}
              {bot.whyTheStake !== null && (
                <Explain about={`the stake of ${bot.name}`}>
                  {bot.whyTheStake}
                </Explain>
              )}
            </li>
          ))}
        </Lines>
      )}
      {needs.length > 0 && (
        <Lines title="Needs for the next state">
          {known.map((need) => (
            <li key={need.text}>{needWords(need)}</li>
          ))}
          {open.length > 0 && (
            <li>
              {openNeedsWords(open.length)}
              <Explain about={`what is not known of ${title}`}>
                <ul className="grid gap-1">
                  {open.map((need) => (
                    <li key={need.text}>{needWords(need)}</li>
                  ))}
                </ul>
              </Explain>
            </li>
          )}
        </Lines>
      )}
    </article>
  )
}

/** The sign says the same as the colour. */
function Made({
  label,
  made,
  none,
  more = null,
}: {
  label: string
  made: BenchMade | null
  /** What to say when there is nothing. */
  none: string
  more?: string | null
}) {
  return (
    // On a phone the name stands beside the figures, so that a row without any takes one line.
    <div className="grid min-w-0 grid-cols-[6.5rem_1fr] content-start gap-x-3 gap-y-1 @min-[34rem]/panel:grid-cols-1">
      <dt className="text-muted-foreground">{label}</dt>
      {made === null ? (
        <dd className="text-muted-foreground">{none}</dd>
      ) : (
        <dd className="tabular-nums">
          <span
            className={`block font-semibold ${DIRECTION_TEXT[directionOf(made.centsAContractAfterFees)]}`}
          >
            {madeWords(made)}
          </span>
          <span className="block text-muted-foreground">
            {marginWords(made)}
          </span>
          <span className="block text-muted-foreground">
            {tradesWords(made)}
          </span>
          {more !== null && (
            <span className="block text-muted-foreground">{more}</span>
          )}
        </dd>
      )}
    </div>
  )
}

const Lines = ({
  title,
  children,
}: {
  title: string
  children: React.ReactNode
}) => (
  <div>
    <h4 className="text-muted-foreground">{title}</h4>
    <ul className="mt-1 grid gap-0.5 text-pretty tabular-nums">{children}</ul>
  </div>
)
