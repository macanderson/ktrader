"use client"

import type { BotStatusDetails } from "@ktrader/core"
import { sumsOf, TURN_OUTCOMES } from "@ktrader/core/records/turn-counts"
import type { TallySums } from "@ktrader/core/records/turn-counts"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { Panel } from "@ktrader/ui/kit/panel"
import { Segmented } from "@ktrader/ui/kit/segmented"
import { StatRow, StatTile } from "@ktrader/ui/kit/stat-tile"
import { timeRange } from "@ktrader/ui/lib/format"
import * as React from "react"

import { lookWords, orderWords, reasonTitle } from "@/app/bot/turn-words"
import { momentWords } from "@/app/bot/words"
import { DataTable } from "@/components/data-table"

type Span = "today" | "day" | "run"

const ABOUT = "Why the bot buys or does not: every look, by what came of it."

const count = (n: number): string => n.toLocaleString("en-US")

function Sums({ sums }: { sums: TallySums }) {
  const { looks, buys, sent, filled, empty, markets } = sums
  return (
    <StatRow>
      <StatTile
        label="Looks"
        value={count(looks)}
        explain="One look is at one market, once a minute."
      />
      <StatTile
        label="Buys"
        value={count(buys)}
        explain="Looks that led to an order."
      />
      <StatTile label="Orders sent" value={count(sent)} />
      <StatTile label="Orders filled" value={count(filled)} />
      <StatTile label="Orders not filled" value={count(empty)} />
      <StatTile
        label="Trades"
        value={count(markets)}
        explain="Markets that the bot bought in."
      />
    </StatRow>
  )
}

/** Whether the bot trades, and if not, why: every look by what came of it. */
export function TurnsPanel({
  counts,
}: {
  /** Undefined from a bot that does not count yet. */
  counts: BotStatusDetails["counts"]
}) {
  const [span, setSpan] = React.useState<Span>("day")
  if (counts === undefined)
    return (
      <Panel title="Looks and buys" explain={ABOUT}>
        <EmptyState
          size="small"
          title="Nothing counted yet"
          description="The count starts with the first look of a bot that runs the newest version."
        />
      </Panel>
    )
  const all = {
    today: sumsOf(counts.today),
    day: sumsOf(counts.day),
    run: sumsOf(counts.run),
  }
  const sums = all[span]
  const of = ({ reasons }: TallySums, why: string): number =>
    reasons.find((one) => one.why === why)?.count ?? 0
  const rows = TURN_OUTCOMES.flatMap((why) =>
    why === "bought" ||
    why === "off" ||
    !Object.values(all).some((one) => of(one, why) > 0)
      ? []
      : [{ why, name: reasonTitle(why) }]
  ).sort((a, b) => of(sums, b.why) - of(sums, a.why))
  const windows = counts.windows.map(({ openTs, closeTs, tally }) => ({
    openTs,
    closeTs,
    sums: sumsOf(tally),
  }))
  return (
    <Panel
      title="Looks and buys"
      explain={`${ABOUT} Counted since ${momentWords(counts.sinceTs)}.`}
      action={
        <Segmented
          label="Time to count"
          value={span}
          onChange={setSpan}
          segments={[
            { value: "today", label: "Today" },
            { value: "day", label: "24 hours" },
            { value: "run", label: "This run" },
          ]}
        />
      }
    >
      <div className="grid gap-7 rounded-xl border bg-card p-5 md:p-7">
        <div className="grid max-w-[80ch] gap-2">
          <p className="font-medium">{lookWords(sums)}</p>
          <p className="text-soft">{orderWords(sums)}</p>
        </div>
        <Sums sums={sums} />
        {rows.length > 0 && (
          <DataTable
            caption="Why a look bought nothing"
            rows={rows}
            keyOf={({ why }) => why}
            columns={[
              { head: "Why it bought nothing", cell: ({ name }) => name },
              {
                head: "Today",
                numeric: true,
                cell: ({ why }) => count(of(all.today, why)),
              },
              {
                head: "24 hours",
                numeric: true,
                cell: ({ why }) => count(of(all.day, why)),
              },
              {
                head: "This run",
                numeric: true,
                cell: ({ why }) => count(of(all.run, why)),
              },
            ]}
          />
        )}
        {windows.length > 0 && (
          <DataTable
            caption="The newest windows"
            rows={windows}
            keyOf={({ openTs, closeTs }) => `${openTs} ${closeTs}`}
            columns={[
              {
                head: "Window",
                cell: ({ openTs, closeTs }) => (
                  <span className="whitespace-nowrap tabular-nums">
                    {timeRange(openTs, closeTs)}
                  </span>
                ),
              },
              {
                head: "Looks",
                numeric: true,
                cell: (one) => count(one.sums.looks),
              },
              {
                head: "Orders sent",
                numeric: true,
                cell: (one) => count(one.sums.sent),
              },
              {
                head: "Orders filled",
                numeric: true,
                cell: (one) => count(one.sums.filled),
              },
              {
                head: "Mostly no buy because",
                wideOnly: true,
                cell: ({ sums: { looks, off, reasons } }) => {
                  const [most] = reasons
                  if (most) return reasonTitle(most.why)
                  return looks === 0 && off > 0
                    ? "The bot was not trading"
                    : "–"
                },
              },
            ]}
          />
        )}
      </div>
    </Panel>
  )
}
