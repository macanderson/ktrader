/**
 * The page of the gap scanner. Its parts, from the top: `ScannerPanel` (does it run, what does it
 * watch), `TriesPanel` (what could really be filled), `GapsPanel` (how often, how long, how much),
 * then what is open now and the newest tries. How sure a relation is stands in every row, and no
 * total adds two of them.
 */
import type { Gap, Try } from "@ktrader/core/gap-scan/record"
import {
  type GapRow,
  leftOutOf,
  type ScanReport,
  type ScanStatus,
  tryResult,
  type TryRow,
} from "@ktrader/core/gap-scan/report"
import type { Micros } from "@ktrader/core/units"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { Panel } from "@ktrader/ui/kit/panel"
import { StatRow, StatTile } from "@ktrader/ui/kit/stat-tile"

import { paidDollars, signedPaidDollars } from "@/app/bot/small-money"
import { type Column, DataTable } from "@/components/data-table"
import { Problems } from "@/components/held-back"
import {
  CERTAINTY_WORDS,
  contractsWords,
  countWords,
  END_WORDS,
  ENDING_WORDS,
  LEFT_OUT_WORDS,
  lengthWords,
  middleWords,
  openFor,
  PACE_WORDS,
  RELATION_WORDS,
  stateWords,
} from "@/lib/lab/gaps/words"
import { dayAndTime } from "@/lib/records"
import type { GapScanAnswer } from "@/server/capabilities/gap-scan"

import { GapScanSwitch } from "./switch"

const NONE = "–"

export function GapsView({
  scan,
  now,
  isPractice = false,
}: {
  scan: GapScanAnswer
  now: number
  isPractice?: boolean
}) {
  const { status, today, all, log } = scan
  const open = scan.health.state === "running" ? (status?.open ?? []) : []
  return (
    <div className="grid gap-10">
      <ScannerPanel scan={scan} isPractice={isPractice} />
      <TriesPanel today={today} all={all} />
      <GapsPanel
        title="Gaps today"
        report={today}
        none="No gap opened since midnight UTC."
      />
      <GapsPanel title="Gaps in all" report={all} none="No gap was seen yet." />
      <Panel
        title="Open now"
        explain="The most profitable first. What is on offer is no proof that an order would be filled."
      >
        {open.length > 0 ? (
          <GapList caption="Gaps that are open now" gaps={open} now={now} />
        ) : (
          <EmptyState
            size="small"
            title="No gap is open"
            description="One is here from the moment it opens until it closes."
          />
        )}
      </Panel>
      {log.gaps.length > 0 && (
        <Panel title="Newest gaps that closed">
          <GapList
            caption="The newest gaps that closed"
            gaps={log.gaps}
            now={now}
          />
        </Panel>
      )}
      {log.tries.length > 0 && (
        <Panel
          title="Newest tries"
          explain="Each gap is tried on paper with both accounts and at both speeds. The orders of the legs arrive one after another, and each is filled from the book as it stands then."
        >
          <TryList tries={log.tries} />
        </Panel>
      )}
    </div>
  )
}

function ScannerPanel({
  scan: { wanted, health, status },
  isPractice,
}: {
  scan: GapScanAnswer
  isPractice: boolean
}) {
  const { word, why } = stateWords(health, status)
  const isRunning = health.state === "running" && status !== null
  const tile = (value: (status: ScanStatus) => string): string | null =>
    isRunning ? value(status) : null
  const reasons = (
    Object.keys(LEFT_OUT_WORDS) as (keyof typeof LEFT_OUT_WORDS)[]
  ).flatMap((reason) => {
    const count = status?.leftOut[reason] ?? 0
    return count > 0 ? [{ reason, count }] : []
  })
  return (
    <Panel
      title="Scanner"
      details={
        <>
          <p>
            It looks for contracts that together pay at least a fixed amount,
            whatever happens, and that could be bought for less after all fees.
          </p>
          <p>
            It trades on paper only. It never places an order, and no bot
            follows it.
          </p>
          <p>
            Sure means that the rules of the contracts prove the amount. Nearly
            sure means that a rare case could break it, such as a number that is
            never published. Not checked means that nobody has read the rules
            yet, so it is counted and never tried. The three are never added
            together.
          </p>
        </>
      }
      action={
        <GapScanSwitch isOn={wanted?.isOn ?? false} isPractice={isPractice} />
      }
    >
      {why !== null && <Problems problems={[why]} />}
      <StatRow>
        <StatTile label="State" value={word} />
        <StatTile
          label="Books watched"
          value={tile(({ books }) => countWords(books.known))}
          note={tile(({ books }) => `of ${countWords(books.wanted)} wanted`)}
        />
        <StatTile
          label="Books left out"
          value={tile(({ leftOut }) => countWords(leftOutOf(leftOut)))}
        />
        <StatTile
          label="Messages a second"
          value={tile(({ load }) => countWords(load.messagesASecond))}
        />
        <StatTile
          label="Processor"
          value={tile(({ load }) => `${Math.round(load.cpu * 100)}%`)}
          note={tile(({ load }) => `${countWords(load.memoryMb)} MB of memory`)}
          explain="The share of one processor that it takes. Its server allows it no more than 80%."
        />
        <StatTile
          label="News arrives after"
          value={tile(({ load }) =>
            load.delayMs === null ? NONE : lengthWords(load.delayMs)
          )}
        />
      </StatRow>
      {isRunning && reasons.length > 0 && (
        <DataTable
          className="mt-6"
          caption="Books left out, by reason"
          rows={reasons}
          keyOf={({ reason }) => reason}
          columns={[
            {
              head: "Left out",
              cell: ({ reason }) => LEFT_OUT_WORDS[reason],
            },
            {
              head: "Books",
              numeric: true,
              cell: ({ count }) => countWords(count),
            },
          ]}
        />
      )}
    </Panel>
  )
}

const toneOf = (amount: Micros): string =>
  amount > 0 ? "text-up" : amount < 0 ? "text-down" : ""

/** Its sign says the same as its colour. */
const Result = ({ amount }: { amount: Micros }) => (
  <span className={toneOf(amount)}>{signedPaidDollars(amount)}</span>
)

const tryColumns = (isAll: boolean): Column<TryRow>[] => [
  { head: "How sure", cell: ({ certainty }) => CERTAINTY_WORDS[certainty] },
  { head: "Account", cell: ({ purse }) => `$${countWords(purse)}` },
  { head: "Speed", cell: ({ pace }) => PACE_WORDS[pace] },
  {
    ...{ head: "Tries", numeric: true, wideOnly: true },
    cell: ({ tries }) => countWords(tries),
  },
  { head: END_WORDS.full, numeric: true, cell: ({ full }) => countWords(full) },
  {
    ...{ head: END_WORDS.part, numeric: true, wideOnly: true },
    cell: ({ part }) => countWords(part),
  },
  { head: "Lone legs", numeric: true, cell: ({ lone }) => countWords(lone) },
  {
    ...{ head: END_WORDS.none, numeric: true, wideOnly: true },
    cell: ({ none }) => countWords(none),
  },
  {
    ...{ head: "Groups made", numeric: true, wideOnly: true },
    cell: ({ setsProfit }) => <Result amount={setsProfit} />,
  },
  {
    ...{ head: "Lone legs sold", numeric: true, wideOnly: true },
    cell: ({ loneIfSold }) => <Result amount={loneIfSold} />,
  },
  ...(isAll
    ? [
        {
          ...{ head: "Lone legs held", numeric: true, wideOnly: true },
          cell: ({ settled, loneIfHeld }: TryRow) =>
            settled === 0 ? NONE : <Result amount={loneIfHeld} />,
        },
      ]
    : []),
  {
    head: "A day",
    numeric: true,
    cell: ({ aDay }) => (aDay === null ? NONE : <Result amount={aDay} />),
  },
]

const keyOfTry = ({ certainty, pace, purse }: TryRow): string =>
  `${certainty}/${pace}/${purse}`

function TriesPanel({ today, all }: { today: ScanReport; all: ScanReport }) {
  return (
    <Panel
      title="What could be filled"
      details={
        <>
          <p>
            Every gap is tried on paper. Each order leaves after the time that
            the bot needs, or after a much longer one, and is filled from the
            book as it stands when it arrives.
          </p>
          <p>
            A lone leg was filled without the others. It is counted as sold at
            once at the bid, after fees. Lone legs held shows what they bring
            when they are kept to the result instead, for those whose result is
            known.
          </p>
          <p>
            A day is what the groups made, less what the lone legs lost, for
            each day that was watched.
          </p>
        </>
      }
      fact={all.watchedMs > 0 && `Watched for ${lengthWords(all.watchedMs)}`}
    >
      {all.tries.length === 0 ? (
        <EmptyState
          size="small"
          title="No try yet"
          description="The first gap that opens while the scanner runs is tried at once."
        />
      ) : (
        <div className="grid gap-6">
          {(
            [
              ["Today", today],
              ["In all", all],
            ] as const
          ).map(([name, report]) => (
            <div key={name} className="grid gap-2">
              <h3 className="font-semibold">{name}</h3>
              {report.tries.length === 0 ? (
                <p className="text-ui text-muted-foreground">No try yet.</p>
              ) : (
                <DataTable
                  caption={`Tries on paper, ${name.toLowerCase()}`}
                  rows={report.tries}
                  keyOf={keyOfTry}
                  columns={tryColumns(report === all)}
                />
              )}
            </div>
          ))}
        </div>
      )}
    </Panel>
  )
}

const GAP_COLUMNS: Column<GapRow>[] = [
  { head: "Relation", cell: ({ relation }) => RELATION_WORDS[relation] },
  { head: "How sure", cell: ({ certainty }) => CERTAINTY_WORDS[certainty] },
  { head: "Gaps", numeric: true, cell: ({ gaps }) => countWords(gaps) },
  {
    head: "Half were open",
    numeric: true,
    cell: (row) => middleWords(row) ?? NONE,
  },
  {
    ...{ head: "Contracts", numeric: true, wideOnly: true },
    cell: ({ contracts }) => contractsWords(contracts),
  },
  {
    ...{ head: "Over $1", numeric: true, wideOnly: true },
    cell: ({ overADollar }) => countWords(overADollar),
  },
  {
    head: "On offer",
    numeric: true,
    cell: ({ profit }) => paidDollars(profit),
  },
]

function GapsPanel({
  title,
  report,
  none,
}: {
  title: string
  report: ScanReport
  none: string
}) {
  const { ignored, gaps } = report
  const left = Object.values(ignored).reduce((sum, count) => sum + count, 0)
  return (
    <Panel
      title={title}
      explain="Contracts is how many of each leg could be bought at a profit, on average. On offer is what every gap could have made if all legs had been filled, which they never all are."
      fact={left > 0 && `${countWords(left)} not counted: a book was not fit`}
    >
      {gaps.length === 0 ? (
        <EmptyState size="small" title="No gap" description={none} />
      ) : (
        <DataTable
          caption={title}
          rows={gaps}
          keyOf={({ relation, certainty }) => `${relation}/${certainty}`}
          columns={GAP_COLUMNS}
        />
      )}
    </Panel>
  )
}

function GapList({
  caption,
  gaps,
  now,
}: {
  caption: string
  gaps: readonly Gap[]
  now: number
}) {
  return (
    <DataTable
      caption={caption}
      rows={gaps}
      keyOf={({ id }) => id}
      columns={[
        {
          head: "Contracts",
          cell: ({ legs }) => (
            <ul className="grid gap-0.5">
              {legs.map(({ ticker, side, price }) => (
                <li
                  key={`${ticker}/${side}`}
                  className="wrap-anywhere tabular-nums"
                >
                  {side === "yes" ? "Yes" : "No"} on {ticker} at{" "}
                  {(price / 100).toFixed(price % 100 === 0 ? 0 : 1)}¢
                </li>
              ))}
            </ul>
          ),
        },
        {
          head: "How sure",
          cell: ({ certainty }) => CERTAINTY_WORDS[certainty],
        },
        {
          head: "Of each",
          numeric: true,
          cell: ({ qty }) => contractsWords(qty),
        },
        {
          head: "On offer",
          numeric: true,
          cell: ({ profit }) => paidDollars(profit),
        },
        {
          ...{ head: "Open for", numeric: true, wideOnly: true },
          cell: (gap) => openFor(gap, now),
        },
        {
          ...{ head: "Ended", wideOnly: true },
          cell: ({ ending }) =>
            ending === null ? "Still open" : ENDING_WORDS[ending.why],
        },
      ]}
    />
  )
}

const TryList = ({ tries }: { tries: readonly Try[] }) => (
  <DataTable
    caption="The newest tries on paper"
    rows={tries}
    keyOf={({ id }) => id}
    columns={[
      { head: "When", cell: ({ seenTs }) => dayAndTime(seenTs) },
      { head: "How sure", cell: ({ certainty }) => CERTAINTY_WORDS[certainty] },
      { head: "Account", cell: ({ purse }) => `$${countWords(purse)}` },
      {
        ...{ head: "Speed", wideOnly: true },
        cell: ({ pace }) => PACE_WORDS[pace],
      },
      { head: "Came of it", cell: ({ end }) => END_WORDS[end] },
      {
        head: "Result",
        numeric: true,
        cell: (one) => <Result amount={tryResult(one)} />,
      },
    ]}
  />
)
