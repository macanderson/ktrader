"use client"

import { WHOLE_SHARE } from "@ktrader/core/bots/list"
import { FeedDot } from "@ktrader/ui/kit/feed-badge"
import { dollars } from "@ktrader/ui/lib/format"
import Link from "next/link"

import { type BotSide, botPath } from "@/app/bot/side"
import type { BotLine } from "@/app/bots/api"
import { shareWords } from "@/app/bots/words"
import { marketName } from "@/app/strategies/markets"
import { type Column, DataTable } from "@/components/data-table"
import { resultColumns } from "@/components/result-columns"

const NAME: Column<BotLine> = {
  head: "Bot",
  cell: ({ bot, state, strategy }) => (
    // The link covers all of the lines, so a finger finds it without a taller name.
    <span className="relative grid gap-0.5">
      <Link
        href={botPath(bot.id)}
        className="text-base font-semibold text-pretty after:absolute after:inset-0 hover:underline"
      >
        {bot.name}
      </Link>
      <span className="flex items-center gap-1.5 text-xs font-normal text-soft">
        <FeedDot state={state.dot} />
        {state.word}
        {bot.series !== null && `, ${marketName(bot.series)}`}
      </span>
      <span className="text-xs font-normal text-pretty text-muted-foreground">
        {strategy ?? "No strategy yet"}
      </span>
      {state.line !== null && (
        <span className="text-xs font-normal text-pretty text-warn">
          {state.line}
        </span>
      )}
    </span>
  ),
}

const Account = ({ account }: Pick<BotLine, "account">) =>
  account === null ? (
    <span className="text-muted-foreground">
      <span aria-hidden="true">–</span>
      <span className="sr-only">Not known yet</span>
    </span>
  ) : (
    dollars(account)
  )

/** What a bot trades with: its share of the one account at Kalshi, or its own practice account. */
const MONEY: Record<BotSide, Column<BotLine>> = {
  real: {
    head: "Share",
    numeric: true,
    cell: ({ bot: { share }, account }) => (
      <span className="inline-grid min-w-20 justify-items-end gap-1">
        <span className="font-medium text-foreground">
          {shareWords(share ?? 0)}
        </span>
        {/* The number above says the same. */}
        <span
          aria-hidden="true"
          className="h-1 w-full overflow-hidden rounded-full bg-muted"
        >
          <span
            className="block h-full rounded-full bg-foreground"
            style={{ width: `${((share ?? 0) / WHOLE_SHARE) * 100}%` }}
          />
        </span>
        <span className="text-xs text-muted-foreground">
          <Account account={account} />
        </span>
      </span>
    ),
  },
  paper: {
    head: "Account",
    numeric: true,
    wideOnly: true,
    cell: ({ account }) => <Account account={account} />,
  },
}

/** Bots with the same kind of money: how each one is, what it trades with, and what its newest run made against the tests. */
export const BotTable = ({
  side,
  caption,
  bots,
}: {
  side: BotSide
  caption: string
  bots: readonly BotLine[]
}) => (
  <DataTable
    caption={caption}
    rows={bots}
    keyOf={({ bot }) => bot.id}
    columns={[NAME, MONEY[side], ...resultColumns<BotLine>(({ run }) => run)]}
  />
)
