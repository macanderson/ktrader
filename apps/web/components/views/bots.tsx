"use client"

import { MAIN_PAPER_BOT } from "@ktrader/core/bots/list"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@ktrader/ui/components/collapsible"
import { Panel } from "@ktrader/ui/kit/panel"
import { dollars } from "@ktrader/ui/lib/format"
import { ChevronDownIcon } from "lucide-react"
import Link from "next/link"
import * as React from "react"

import { botPath } from "@/app/bot/side"
import { momentWords } from "@/app/bot/words"
import type { BotsView as Bots } from "@/app/bots/api"
import { BOTS_PATH } from "@/app/bots/client"
import { BotTable } from "@/components/bots/bot-table"
import { askForChange, type ChangeList } from "@/components/bots/change"
import { ComparePanel } from "@/components/bots/compare-panel"
import { EachVersion } from "@/components/bots/each-version"
import { NewBot } from "@/components/bots/new-bot"
import { ShareOut } from "@/components/bots/share-out"
import { DataTable } from "@/components/data-table"
import { Problems } from "@/components/held-back"
import { PageHeader } from "@/components/page-header"
import { resultColumns } from "@/components/result-columns"
import { RowsSkeleton } from "@/components/rows-skeleton"
import { useFresh } from "@/lib/fresh"

export const BotsHeader = ({ action }: { action?: React.ReactNode }) => (
  <PageHeader
    title="Bots"
    explain="Each bot trades by itself, and its numbers here are those of its newest run. Trades is how many it found of those that the tests of its strategy expect in that time."
    action={action}
  />
)

export const BotsSkeleton = () => (
  <>
    <BotsHeader />
    <div role="status" aria-label="Loading the bots">
      <RowsSkeleton rows={8} />
    </div>
  </>
)

const withoutWords = (count: number): string =>
  count === 1
    ? "1 strategy version has no paper bot"
    : `${count} strategy versions have no paper bot`

/** Every bot: those with real money and how they share the account, those on paper, and those that were put away. */
export function BotsView({
  first,
  strategy,
  gone = [],
  onChange = askForChange,
}: {
  first: Bots
  /** The strategy that a new bot starts with, when the page was asked for one. */
  strategy?: string
  /** The strategies that the owner deleted, by `bodyHash`. A new bot gets none of them. */
  gone?: readonly string[]
  /** A stand-in for the server, in the gallery and in tests. */
  onChange?: ChangeList
}) {
  const { value, problem, again } = useFresh<Bots>(BOTS_PATH, first)
  // Why a bot that was just made does not trade yet.
  const [notYet, setNotYet] = React.useState<string | null>(null)
  const change: ChangeList = async (asked) => {
    setNotYet(null)
    const changed = await onChange(asked)
    if (changed.ok) {
      setNotYet(changed.value.problem)
      again()
    }
    return changed
  }
  const { bots, away, capital, taken, noNewBot, toMake } = value
  const real = bots.filter(({ bot }) => bot.side === "real")
  const paper = bots.filter(({ bot }) => bot.side === "paper")
  const main = paper.filter(({ bot }) => bot.id === MAIN_PAPER_BOT)
  const others = paper.filter(({ bot }) => bot.id !== MAIN_PAPER_BOT)
  return (
    <>
      <BotsHeader
        action={
          <NewBot
            others={{ bots: bots.map(({ bot }) => bot), taken }}
            problem={noNewBot}
            strategy={strategy}
            gone={gone}
            onChange={change}
          />
        }
      />
      <div className="grid gap-10">
        <Problems
          problems={[notYet, problem, value.problem].filter(
            (one) => one !== null
          )}
        />
        <Panel
          title="Real money"
          fact={capital !== null && `${dollars(capital)} to trade with`}
          explain="The bots share the account at Kalshi, and together they always have 100% of it. Each one sizes a trade by its share of what is there at that moment. The share of a bot that is off goes to the ones that are on."
          action={
            real.length > 1 && (
              <ShareOut bots={real.map(({ bot }) => bot)} onChange={change} />
            )
          }
        >
          <BotTable side="real" caption="Bots with real money" bots={real} />
        </Panel>
        <Panel
          title="Paper"
          explain="Each paper bot has a practice account of its own, so you can run as many as you like beside each other. With one for every version of a strategy, you see whether each does what its tests found."
          fact={
            toMake !== null && toMake.length > 0 && withoutWords(toMake.length)
          }
          action={
            <EachVersion
              toMake={toMake}
              onChange={onChange}
              onEnd={(problem) => {
                setNotYet(problem)
                again()
              }}
            />
          }
        >
          <BotTable side="paper" caption="Main paper bot" bots={main} />
          {others.length > 0 && (
            <Folded words={`Other paper bots (${others.length})`}>
              <BotTable side="paper" caption="Other paper bots" bots={others} />
            </Folded>
          )}
        </Panel>
        <ComparePanel />
        {away.length > 0 && <Away away={away} />}
      </div>
    </>
  )
}

/** What is there for whoever looks for it. */
const Folded = ({
  words,
  children,
}: {
  words: string
  children: React.ReactNode
}) => (
  <Collapsible>
    <CollapsibleTrigger className="group inline-flex min-h-6 items-center gap-1 rounded-md text-ui font-medium text-soft touch-target hover:text-foreground">
      {words}
      <ChevronDownIcon
        aria-hidden="true"
        className="size-4 transition-transform group-data-panel-open:rotate-180"
      />
    </CollapsibleTrigger>
    <CollapsibleContent className="mt-3">{children}</CollapsibleContent>
  </Collapsible>
)

/** Bots that were put away. Their runs stay, so their pages do too. */
const Away = ({ away }: Pick<Bots, "away">) => (
  <Folded words={`Put away (${away.length})`}>
    <DataTable
      caption="Bots that were put away"
      rows={away}
      keyOf={({ bot }) => bot.id}
      columns={[
        {
          head: "Bot",
          cell: ({ bot }) => (
            <>
              <Link
                href={botPath(bot.id)}
                className="font-medium touch-target hover:underline"
              >
                {bot.name}
              </Link>
              {bot.archivedTs !== null && (
                <span className="block text-xs font-normal text-muted-foreground">
                  Since {momentWords(bot.archivedTs)}
                </span>
              )}
            </>
          ),
        },
        ...resultColumns<Bots["away"][number]>(({ run }) => run),
      ]}
    />
  </Folded>
)
