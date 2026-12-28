import type {
  CalibrationBin,
  Outcome,
  Prediction,
  ScoreLine,
} from "@ktrader/core"
import { Skeleton } from "@ktrader/ui/components/skeleton"
import { CalibrationChart } from "@ktrader/ui/kit/calibration-chart"
import {
  DIRECTION_TEXT,
  directionOf,
  DirectionMark,
} from "@ktrader/ui/kit/direction"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { Panel } from "@ktrader/ui/kit/panel"
import { SizeTierLabel } from "@ktrader/ui/kit/size-tier"
import { StatRow, StatTile } from "@ktrader/ui/kit/stat-tile"
import {
  compactDollars,
  dayOfYear,
  decimal,
  odds,
  signedCents,
  signedCompactDollars,
  signedDecimal,
  timeOfDay,
} from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"
import { callWord, sideWord } from "@ktrader/ui/lib/words"
import { BookOpenIcon, CheckIcon, XIcon } from "lucide-react"

import { DataTable } from "@/components/data-table"
import { HeldBackNote, Problems } from "@/components/held-back"
import { PageHeader } from "@/components/page-header"
import { RowsSkeleton } from "@/components/views/now"
import {
  type HeldBack,
  heldBackWords,
  predictedContract,
  type TierRecord,
  versusKalshi,
} from "@/lib/records"

interface Entry {
  prediction: Pick<
    Prediction,
    | "id"
    | "ticker"
    | "kind"
    | "ts"
    | "closeTs"
    | "floorStrike"
    | "capStrike"
    | "blended"
    | "market"
    | "verdict"
  >
  /** Null until the contract has settled, and while the result is held back. */
  outcome: Pick<Outcome, "result"> | null
  /** True while the result is held back. */
  held?: boolean
}

export interface JournalData {
  /** The combined odds, the ones its calls are based on. */
  score: ScoreLine | null
  bins: CalibrationBin[]
  /** Newest first. */
  entries: Entry[]
  /** Largest size first. */
  tiers: TierRecord[]
}

/** How the list of predictions was put together, in the page's words and controls. */
export interface JournalList {
  /** Above the table: which predictions these are, and where they come from. */
  note?: string
  /** At the end of the heading: which predictions to show. */
  action?: React.ReactNode
  /** Under the table: the way to older predictions. */
  footer?: React.ReactNode
  /** Why the list is empty, when it is. */
  empty?: string
}

const NO_PREDICTIONS = {
  title: "No predictions yet",
  description:
    "Every prediction is written down before the result is known and never changed. After a day there is enough to see how good the odds are.",
}

/** What was predicted, and what happened. */
export function JournalView({
  data,
  setup,
  held,
  problems = [],
  list = {},
  empty = NO_PREDICTIONS,
}: {
  data: JournalData | null
  setup?: React.ReactNode
  /** Set while some days are held back: the page then says which, and until when. */
  held?: HeldBack | null
  /** What could not be read, and what to do about it. */
  problems?: readonly string[]
  list?: JournalList
  /** What to say in place of a journal without a single prediction. */
  empty?: { title: string; description: string }
}) {
  const notes = (problems.length > 0 || held) && (
    <div className="mb-8 grid gap-3">
      <Problems problems={problems} />
      {held && (
        <HeldBackNote
          held={held}
          what="Until then they are in no score, total or chart on this page, and their results are not shown."
        />
      )}
    </div>
  )
  if (!data)
    return (
      <>
        {notes}
        <div className="grid gap-10 xl:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
          <EmptyState
            size="page"
            icon={<BookOpenIcon />}
            title={empty.title}
            description={empty.description}
          />
          {setup}
        </div>
      </>
    )
  const { score, bins, entries, tiers } = data
  const notEnough = held
    ? `Nothing that may be counted has finished in the last 30 days. The rest is held back until ${heldBackWords(held).until}.`
    : null
  return (
    <>
      {notes}
      <div className="grid gap-x-10 gap-y-10 xl:grid-cols-[minmax(0,1fr)_minmax(0,30rem)]">
        <div className="grid min-w-0 content-start gap-10">
          {score && <TrackRecord score={score} />}
          <Panel
            title="Latest predictions"
            description="Newest first"
            action={list.action}
          >
            {list.note && (
              <p className="mb-3 max-w-[70ch] text-ui text-muted-foreground">
                {list.note}
              </p>
            )}
            {entries.length > 0 ? (
              <Predictions entries={entries} />
            ) : (
              <EmptyState
                size="small"
                title="Nothing to list"
                description={
                  list.empty ?? "No prediction of this kind has been written."
                }
              />
            )}
            {list.footer}
          </Panel>
        </div>
        <div className="grid min-w-0 content-start gap-10">
          <Panel
            title="Do the odds mean what they say?"
            description="Of the times ktrader said 70%, about 70% should happen"
          >
            {bins.length > 0 ? (
              <CalibrationChart bins={bins} />
            ) : (
              <EmptyState
                size="small"
                title="Not enough results"
                description={
                  notEnough ?? "This needs about a day of settled contracts."
                }
              />
            )}
          </Panel>
          <Panel
            title="Who was right, by order size"
            description="Profit after fees if every order was held to the result"
          >
            {tiers.length > 0 ? (
              <Tiers tiers={tiers} />
            ) : (
              <EmptyState
                size="small"
                title="Not enough results"
                description={
                  notEnough ??
                  "Each finished contract adds one line for every order size."
                }
              />
            )}
          </Panel>
          {setup}
        </div>
      </div>
    </>
  )
}

const VERSUS_WORDS = {
  better: "Better than Kalshi's price",
  worse: "Worse than Kalshi's price",
  unclear: "No clear difference from Kalshi's price",
  early: "Too early to compare with Kalshi's price",
}

function TrackRecord({ score }: { score: ScoreLine }) {
  const verdict = versusKalshi(score)
  return (
    <Panel
      title={VERSUS_WORDS[verdict]}
      description="Kalshi's price is hard to beat. Until ktrader does, its own odds count for little."
    >
      <StatRow>
        <StatTile
          label="Predictions"
          value={score.n.toLocaleString("en-US")}
          note={`Over ${score.days} ${score.days === 1 ? "day" : "days"}`}
        />
        <StatTile
          label="Error"
          value={decimal(score.logLoss, 3)}
          note="Log loss. Lower is better"
        />
        <StatTile
          label="Against Kalshi"
          value={signedDecimal(score.versusMarket, 4)}
          note={
            verdict === "early"
              ? "Two days are needed to tell skill from luck"
              : `Give or take ${decimal(score.margin, 4)}. Below zero is better`
          }
        />
      </StatRow>
    </Panel>
  )
}

function Predictions({ entries }: { entries: readonly Entry[] }) {
  return (
    <DataTable
      caption="Latest predictions, newest first"
      rows={entries}
      keyOf={({ prediction }) => prediction.id}
      columns={[
        {
          head: "Contract",
          cell: ({ prediction }) => (
            <span className="whitespace-nowrap">
              {predictedContract(prediction)}
              <span className="block text-xs font-normal text-muted-foreground">
                {dayOfYear(prediction.ts)}, written {timeOfDay(prediction.ts)}
              </span>
            </span>
          ),
        },
        {
          head: "ktrader",
          numeric: true,
          cell: ({ prediction }) => odds(prediction.blended),
        },
        {
          head: "Kalshi",
          numeric: true,
          wideOnly: true,
          cell: ({ prediction }) =>
            prediction.market === null ? "–" : odds(prediction.market),
        },
        {
          head: "Call",
          cell: ({ prediction }) =>
            prediction.verdict.kind === "trade" ? (
              <span className="font-medium">
                {callWord(prediction.kind, prediction.verdict.side)}
              </span>
            ) : (
              <span className="text-muted-foreground">Wait</span>
            ),
        },
        { head: "Result", cell: (entry) => <Result entry={entry} /> },
      ]}
    />
  )
}

function Result({ entry: { prediction, outcome, held } }: { entry: Entry }) {
  if (held) return <span className="text-muted-foreground">Held back</span>
  if (!outcome) return <span className="text-muted-foreground">Open</span>
  const word =
    prediction.kind === "updown"
      ? callWord("updown", outcome.result)
      : sideWord(outcome.result)
  if (prediction.verdict.kind === "wait") return word
  const right = prediction.verdict.side === outcome.result
  const Icon = right ? CheckIcon : XIcon
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 font-medium whitespace-nowrap",
        right ? "text-up" : "text-down"
      )}
    >
      <Icon aria-hidden="true" className="size-3.5" />
      <span>
        {word}
        <span className="sr-only @min-[34rem]/table:not-sr-only">
          , {right ? "right" : "wrong"}
        </span>
      </span>
    </span>
  )
}

function Tiers({ tiers }: { tiers: readonly TierRecord[] }) {
  return (
    <DataTable
      caption="Profit by order size"
      rows={tiers}
      keyOf={({ tier }) => tier}
      columns={[
        { head: "Size", cell: ({ tier }) => <SizeTierLabel tier={tier} /> },
        {
          head: "Orders",
          numeric: true,
          cell: ({ orders }) => orders.toLocaleString("en-US"),
        },
        {
          head: "Spent",
          numeric: true,
          cell: ({ yes, no }) => compactDollars(yes + no),
        },
        {
          head: "1 min later",
          numeric: true,
          wideOnly: true,
          cell: ({ after60s }) =>
            after60s === null ? "–" : signedCents(after60s),
        },
        {
          head: "Made",
          numeric: true,
          cell: ({ profit }) => (
            <span
              className={cn(
                "inline-flex items-baseline gap-1.5 font-medium",
                DIRECTION_TEXT[directionOf(profit)]
              )}
            >
              <DirectionMark direction={directionOf(profit)} />
              {signedCompactDollars(profit)}
            </span>
          ),
        },
      ]}
    />
  )
}

export function JournalHeader() {
  return (
    <PageHeader
      title="Journal"
      description="Every prediction, written down before the result was known."
    />
  )
}

export function JournalSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading predictions"
      className="grid gap-10 xl:grid-cols-[minmax(0,1fr)_minmax(0,30rem)]"
    >
      <div className="grid content-start gap-10">
        <Skeleton className="h-24" />
        <RowsSkeleton rows={10} />
      </div>
      <Skeleton className="h-96 rounded-2xl" />
    </div>
  )
}
