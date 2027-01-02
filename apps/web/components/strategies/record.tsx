"use client"

import { countsForSide, isOldBot } from "@ktrader/core/bots/list"
import { curveOf } from "@ktrader/core/strategy/track"
import { type ContractChoice, isChosen } from "@ktrader/kalshi/contract-choice"
import { Button } from "@ktrader/ui/components/button"
import { AgainstTestChart } from "@ktrader/ui/kit/against-test-chart"
import { EdgeVerdict } from "@ktrader/ui/kit/edge-verdict"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { Panel } from "@ktrader/ui/kit/panel"
import { Segmented } from "@ktrader/ui/kit/segmented"
import { dayOfYear, signedDollars } from "@ktrader/ui/lib/format"
import * as React from "react"

import { type BotSide, SIDES } from "@/app/bot/side"
import type { NamedTrack } from "@/app/strategies/tracks"

/** Noon in New York, give or take an hour: a moment that every clock puts on that day. */
const noonOf = (day: string): number => Date.parse(`${day}T17:00:00Z`)

const FIRST_TRACKS = 6

/** What a backend that is some minutes older than the page sends has neither field (`docs/web-on-aws.md`, "New versions"), and is about the two bots from before the list. */
type Told = Omit<NamedTrack, "bot" | "name"> &
  Partial<Pick<NamedTrack, "bot" | "name">>

const counts = ({ side, bot = side }: Told): boolean =>
  countsForSide({ id: bot, side })

/**
 * The stored record: day by day what the bots made beside what the tests had promised
 * before that day. The curve is that of the bots that `countsForSide` counts. Every other
 * paper bot has lines of its own below theirs. A test that is made again later changes nothing in it.
 */
export function TrackRecord({
  tracks: all,
  choice,
}: {
  /** Null when they could not be read. */
  tracks: readonly Told[] | null
  choice: ContractChoice
}) {
  const chosen = (all ?? []).filter(({ series }) => isChosen(choice, series))
  const [picked, pick] = React.useState<BotSide | null>(null)
  const [isAll, setIsAll] = React.useState(false)
  // Real money first, unless only the paper bot has traded these.
  const side =
    picked ?? (chosen.some((one) => one.side === "real") ? "real" : "paper")
  const own = chosen.filter((one) => one.side === side)
  const counted = own.filter(counts)
  const tracks = [...counted, ...own.filter((one) => !counts(one))]
  const curve = curveOf(counted)
  const shown = isAll ? tracks : tracks.slice(0, FIRST_TRACKS)
  const name = SIDES.find(({ value }) => value === side)?.label ?? ""
  return (
    <Panel
      title="Live against the tests"
      explain="What the bots made, beside what the tests promised for the same trades. On paper the line is that of the main bot alone, and the others stand below it by name. Each day is written down once: a test that is made again later changes nothing in it."
      action={
        <Segmented
          label="Whose money"
          segments={[...SIDES]}
          value={side}
          onChange={pick}
        />
      }
    >
      {tracks.length === 0 ? (
        <EmptyState
          size="small"
          {...(all === null
            ? {
                title: "The record could not be read",
                description: "Load the page again in a minute.",
              }
            : {
                title: "Nothing on record yet",
                description: `Every day with a trade ${side === "real" ? "with real money" : "on paper"} is added here.`,
              })}
        />
      ) : (
        <div className="grid items-start gap-x-12 gap-y-6 xl:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
          {curve.length > 0 && (
            <AgainstTestChart
              // The readout of one curve says nothing about another one.
              key={side}
              label={`${name} against the tests`}
              points={curve.map(({ day, ...sums }) => ({
                ts: noonOf(day),
                ...sums,
              }))}
            />
          )}
          <div>
            <ul className="divide-y border-y">
              {shown.map((track) => (
                <TrackRow
                  key={`${track.bot} ${track.strategy} ${track.series}`}
                  track={track}
                />
              ))}
            </ul>
            {tracks.length > FIRST_TRACKS && (
              <Button
                variant="outline"
                aria-expanded={isAll}
                onClick={() => setIsAll(!isAll)}
                className="mt-3 touch-target"
              >
                {isAll ? "Show fewer" : `Show all ${tracks.length}`}
              </Button>
            )}
          </div>
        </div>
      )}
    </Panel>
  )
}

function TrackRow({
  track: { side, bot = side, name, ...track },
}: {
  track: Told
}) {
  const { title, facts, live, against, comparison, from, through } = track
  const [start, end] = [from, through].map((day) => dayOfYear(noonOf(day)))
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 gap-y-1 py-3">
      <div className="min-w-0">
        <p className="text-ui font-medium">
          {facts.asset.name}{" "}
          <span className="font-normal text-muted-foreground">
            {facts.kind.name}
          </span>
        </p>
        <p className="text-ui text-pretty text-soft">{title}</p>
        {name !== undefined && !isOldBot(bot) && (
          <p className="text-xs text-muted-foreground">Bot: {name}</p>
        )}
      </div>
      <EdgeVerdict kind={comparison.kind} words="short" />
      <p className="col-span-full text-xs text-muted-foreground tabular-nums">
        {start === end ? start : `${start} to ${end}`} · {live.trades}{" "}
        {live.trades === 1 ? "trade" : "trades"} ·{" "}
        {against === null
          ? `made ${signedDollars(live.pnl)}, no test at the time`
          : `made ${signedDollars(against.made)}, promised ${signedDollars(against.promised)}`}
      </p>
    </li>
  )
}
