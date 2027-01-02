"use client"

import type { Standing } from "@ktrader/core/records/bot-compare"
import { Badge } from "@ktrader/ui/components/badge"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { Panel } from "@ktrader/ui/kit/panel"
import {
  cents,
  dollars,
  percent,
  signedCents,
  signedDecimal,
} from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"
import {
  HourglassIcon,
  MinusIcon,
  TrendingDownIcon,
  TrendingUpIcon,
} from "lucide-react"
import Link from "next/link"

import { botPath } from "@/app/bot/side"
import {
  ACTIVITY_WORDS,
  ALIKE_WORDS,
  alikeWords,
  COMPARE_PATH,
  type ComparedBot,
  type ComparedBots,
  MARGIN_WORDS,
  STANDING_WORDS,
} from "@/app/bots/compare"
import { type Column, DataTable } from "@/components/data-table"
import { Problems } from "@/components/held-back"
import { RowsSkeleton } from "@/components/rows-skeleton"
import { useLater } from "@/lib/fresh"

import { ACTIVITIES, activityValue } from "./activity"

const ICONS = {
  makes: TrendingUpIcon,
  loses: TrendingDownIcon,
  too_early: HourglassIcon,
  no_trades: MinusIcon,
} as const satisfies Record<Standing, unknown>

const LOOKS: Record<Standing, string> = {
  makes: "bg-up-wash text-up",
  loses: "bg-down-wash text-down",
  too_early: "border-border text-muted-foreground",
  no_trades: "border-border text-muted-foreground",
}

const StandingBadge = ({ standing }: { standing: Standing }) => {
  const Icon = ICONS[standing]
  return (
    <Badge variant="secondary" className={LOOKS[standing]}>
      <Icon aria-hidden="true" data-icon="inline-start" />
      {STANDING_WORDS[standing]}
    </Badge>
  )
}

const Dash = () => (
  <span className="text-muted-foreground">
    <span aria-hidden="true">–</span>
    <span className="sr-only">Not known</span>
  </span>
)

/** A number with a second one under it that says how to take it. */
const Two = ({
  value,
  note,
  className,
}: {
  value: React.ReactNode
  note?: React.ReactNode
  className?: string
}) => (
  <>
    <span className={cn("block", className)}>{value}</span>
    {note && (
      <span className="block text-xs text-muted-foreground">{note}</span>
    )}
  </>
)

const tradeWords = (settled: number): string =>
  `${settled.toLocaleString("en-US")} ${settled === 1 ? "trade" : "trades"}`
const dayWords = (days: number): string =>
  `${days} ${days === 1 ? "day" : "days"}`

/** Left out where the table is wide, because a column of its own has it there. */
const ON_A_PHONE = "@min-[34rem]/table:hidden"

const Fall = ({ result }: { result: NonNullable<ComparedBot["result"]> }) =>
  result.fall.share === null
    ? dollars(result.fall.money)
    : percent(result.fall.share, 1)

const NAME = (isNamedAlone: boolean): Column<ComparedBot> => ({
  head: "Bot",
  cell: ({ bot, standing, result }) => (
    <span className="grid justify-items-start gap-1">
      <Link
        href={botPath(bot.id)}
        className="touch-target text-pretty hover:underline"
      >
        {bot.name}
      </Link>
      {!isNamedAlone && (
        <>
          <StandingBadge standing={standing} />
          {result && result.settled > 0 && (
            <span
              className={cn(
                "text-xs font-normal text-muted-foreground",
                ON_A_PHONE
              )}
            >
              {tradeWords(result.settled)}, {dayWords(result.days)}
            </span>
          )}
        </>
      )}
    </span>
  ),
})

const COLUMNS: Column<ComparedBot>[] = [
  NAME(false),
  {
    head: "Growth a day",
    numeric: true,
    cell: ({ result }) =>
      result &&
      result.settled > 0 && (
        <>
          {result.growth === null ? (
            <Dash />
          ) : (
            `${signedDecimal(result.growth * 100, 1)}%`
          )}
          <span
            className={cn("block text-xs text-muted-foreground", ON_A_PHONE)}
          >
            Fell <Fall result={result} />
          </span>
        </>
      ),
  },
  {
    head: "Trades",
    numeric: true,
    wideOnly: true,
    cell: ({ result }) =>
      result && (
        <Two
          value={result.settled.toLocaleString("en-US")}
          note={result.settled > 0 && dayWords(result.days)}
        />
      ),
  },
  {
    head: "Each contract",
    numeric: true,
    cell: ({ standing, result }) =>
      result?.each && (
        <Two
          value={signedCents(result.each.net)}
          note={
            result.each.margin === null
              ? "1 day only"
              : `± ${cents(result.each.margin, 1)}`
          }
          // Coloured only once it is more than luck.
          className={cn(
            standing === "makes" && "text-up",
            standing === "loses" && "text-down"
          )}
        />
      ),
  },
  {
    head: "Deepest fall",
    numeric: true,
    wideOnly: true,
    cell: ({ result }) =>
      result &&
      result.settled > 0 && (
        <Two
          value={<Fall result={result} />}
          note={result.fall.share !== null && dollars(result.fall.money)}
        />
      ),
  },
  {
    head: "Alike",
    numeric: true,
    cell: ({ result }) => result && <Two {...alikeWords(result.alike)} />,
  },
]

const DID: Column<ComparedBot>[] = [
  NAME(true),
  ...ACTIVITIES.map((name): Column<ComparedBot> => ({
    head: ACTIVITY_WORDS[name].label,
    numeric: true,
    cell: ({ result, ...one }) =>
      result && "did" in one
        ? (activityValue(one.did, name) ?? <Dash />)
        : null,
  })),
]

const Name = ({ children }: { children: string }) => (
  <strong className="font-semibold text-foreground">{children}</strong>
)

const ABOUT = (
  <>
    <p>
      Each bot is here with its newest run and by itself. Two bots often make
      the same trade, so their numbers are never added up.
    </p>
    <p>
      <Name>Each contract</Name> is what one contract made after fees, with its
      margin. {MARGIN_WORDS}
    </p>
    <p>
      <Name>Growth a day</Name> is what its trades added to its own account, and{" "}
      <Name>Deepest fall</Name> is the most that it lost from a top it had
      reached. Money paid in or out is in neither.
    </p>
    <p>
      <Name>Alike</Name>: {ALIKE_WORDS}
    </p>
    <p>
      First come the bots with real money and the main paper bot, then those of
      which something can be said. The order says nothing about which one is
      best.
    </p>
  </>
)

const ABOUT_DID = (
  <>
    <p>
      A bot checks the price every minute and buys only when the edge is large
      enough. So it checks thousands of minutes for a few orders.
    </p>
    {ACTIVITIES.map((name) => (
      <p key={name}>
        <Name>{ACTIVITY_WORDS[name].label}</Name>:{" "}
        {ACTIVITY_WORDS[name].explain}
      </p>
    ))}
  </>
)

const factOf = ({ tries }: ComparedBots): string =>
  tries === 1
    ? "1 bot has a result"
    : `${tries} bots have a result, and the margins are for that many`

/** All bots side by side: what is certain of each, and what it did. It takes longer than the list, so it comes after it. */
export function ComparePanel() {
  const { value, problem } = useLater<ComparedBots>(COMPARE_PATH)
  return (
    <>
      <Panel
        title="All bots side by side"
        details={ABOUT}
        fact={value !== null && value.tries > 0 && factOf(value)}
      >
        {value && value.bots.length > 0 && (
          <Problems
            problems={[problem, value.problem].filter((one) => one !== null)}
          />
        )}
        {value && value.bots.length > 0 ? (
          <DataTable
            caption="All bots side by side"
            rows={value.bots}
            keyOf={({ bot }) => bot.id}
            columns={COLUMNS}
          />
        ) : value === null && problem === null ? (
          <div role="status" aria-label="Comparing the bots">
            <RowsSkeleton rows={4} />
          </div>
        ) : (
          <EmptyState
            size="small"
            title="The bots could not be compared"
            description={value?.problem ?? problem ?? undefined}
          />
        )}
      </Panel>
      {value && value.bots.length > 0 && (
        <Panel title="What each bot did" details={ABOUT_DID}>
          <DataTable
            caption="What each bot did"
            rows={value.bots}
            keyOf={({ bot }) => bot.id}
            columns={DID}
          />
        </Panel>
      )}
    </>
  )
}
