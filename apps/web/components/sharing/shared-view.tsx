"use client"

/**
 * The one page of a user that strategies are shared with: how their bot does, with its stop
 * button, and below it what they may start. Nothing of anybody else is on it.
 */
import { Badge } from "@ktrader/ui/components/badge"
import { Button } from "@ktrader/ui/components/button"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { Panel } from "@ktrader/ui/kit/panel"
import { plainDollars, signedPlainDollars } from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"
import { GiftIcon, SquareIcon, TriangleAlertIcon } from "lucide-react"
import * as React from "react"

import { PageHeader } from "@/components/page-header"
import { wordsOf } from "@/lib/agent/client"
import { createPoll, pageSeen } from "@/lib/poll"
import type { SharedBot, SharedShown } from "@/lib/sharing/api"
import { readShared, startShared, stopShared } from "@/lib/sharing/client"
import { holdsWords, RISK, STATE_WORDS } from "@/lib/sharing/words"

import { SharedResults } from "./shared-results"
import { SharedStart } from "./shared-start"

const EVERY_MS = 10_000

export function SharedView({ first }: { first: SharedShown }) {
  const [feed] = React.useState(() =>
    createPoll({ first, ask: readShared, everyMs: EVERY_MS, ...pageSeen })
  )
  const { value, problem } = React.useSyncExternalStore(
    feed.subscribe,
    feed.get,
    feed.get
  )
  React.useEffect(() => feed.start(), [feed])
  return (
    <SharedPage
      shown={value ?? first}
      problem={problem}
      onChanged={() => {
        feed.again()
      }}
    />
  )
}

type Said = { kind: "good" | "bad"; text: string }

/** The page itself. `onChanged` asks for what is shown once more. */
export function SharedPage({
  shown,
  problem,
  onChanged,
}: {
  shown: SharedShown
  problem: string | null
  onChanged: () => void
}) {
  const [open, setOpen] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState<"start" | "stop" | null>(null)
  const [said, setSaid] = React.useState<Said | null>(null)
  const work = async (
    what: "start" | "stop",
    step: () => Promise<string>
  ): Promise<void> => {
    setBusy(what)
    setSaid(null)
    try {
      setSaid({ kind: "good", text: await step() })
      setOpen(null)
    } catch (error) {
      setSaid({ kind: "bad", text: wordsOf(error) })
    }
    setBusy(null)
    onChanged()
  }
  const { bot, strategies } = shown
  return (
    <>
      <PageHeader title="Strategies for you" />
      <div className="grid gap-10">
        {problem && <Note kind="bad">{problem}</Note>}
        {said && <Note kind={said.kind}>{said.text}</Note>}
        {bot && (
          <BotPanel
            bot={bot}
            isBusy={busy === "stop"}
            onStop={() => void work("stop", stopShared)}
          />
        )}
        {strategies.length === 0 ? (
          <EmptyState
            icon={<GiftIcon />}
            title="Nothing is shared with you yet"
            description="Once somebody shares a strategy with you, it is here with what it does and how to start it."
          />
        ) : (
          <Panel title="Shared with you">
            <p className="mb-4 text-soft">{RISK}</p>
            <ul className="grid gap-4">
              {strategies.map(({ id, name, explanation, results }) => (
                <li
                  key={id}
                  className="grid gap-4 rounded-xl border bg-card p-4 md:p-5"
                >
                  <div className="grid gap-1">
                    <h3 className="text-lg headline">{name}</h3>
                    <p className="whitespace-pre-line">{explanation}</p>
                  </div>
                  <SharedResults results={results} />
                  {open === id ? (
                    <SharedStart
                      name={name}
                      shown={shown}
                      isBusy={busy === "start"}
                      onCancel={() => {
                        setOpen(null)
                      }}
                      onStart={(asked) =>
                        void work("start", () => startShared({ id, ...asked }))
                      }
                    />
                  ) : (
                    <div>
                      <Button
                        size="lg"
                        variant="outline"
                        className="touch-target"
                        aria-label={`Start ${name}`}
                        onClick={() => {
                          setSaid(null)
                          setOpen(id)
                        }}
                      >
                        Start this strategy
                      </Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </Panel>
        )}
      </div>
    </>
  )
}

/** Whether the stop button does anything: it is there as long as the bot may still buy. */
const canStop = ({ state }: SharedBot): boolean => state !== "off"

function BotPanel({
  bot,
  isBusy,
  onStop,
}: {
  bot: SharedBot
  isBusy: boolean
  onStop: () => void
}) {
  const { title, text } = STATE_WORDS[bot.state]
  const holds = holdsWords(bot.holds)
  const isWarning =
    bot.state === "ended" || bot.state === "limit" || bot.state === "silent"
  return (
    <Panel title="Your bot">
      <div className="grid gap-4 rounded-xl border bg-card p-4 md:p-5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h3 className="text-lg headline">{bot.name}</h3>
          <Badge variant={bot.state === "on" ? "default" : "outline"}>
            {title}
          </Badge>
          <Badge variant="secondary">Play money</Badge>
        </div>
        <p
          role={isWarning ? "status" : undefined}
          className={cn(
            isWarning && "flex gap-2 rounded-lg bg-warn-wash p-3 font-medium"
          )}
        >
          {isWarning && (
            <TriangleAlertIcon
              aria-hidden="true"
              className="mt-0.5 size-4 shrink-0"
            />
          )}
          <span>{text}</span>
        </p>
        {holds && <p>{holds}</p>}
        {bot.money && (
          <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <Fact name="Play money now">{plainDollars(bot.money.worth)}</Fact>
            <Fact name={bot.money.made < 0 ? "Lost so far" : "Made so far"}>
              {signedPlainDollars(bot.money.made)}
            </Fact>
            <Fact name="In open trades">{plainDollars(bot.money.atRisk)}</Fact>
            <Fact name="The most it may lose">
              {plainDollars(bot.mostToLose)}
            </Fact>
          </dl>
        )}
        {canStop(bot) && (
          <Button
            size="lg"
            className="h-12 w-full text-base sm:w-fit sm:px-8"
            disabled={isBusy}
            onClick={onStop}
          >
            <SquareIcon aria-hidden="true" className="fill-current" />
            {isBusy ? "Stopping" : "Stop"}
          </Button>
        )}
      </div>
    </Panel>
  )
}

const Fact = ({
  name,
  children,
}: {
  name: string
  children: React.ReactNode
}) => (
  <div className="grid content-start gap-0.5">
    <dt className="text-xs text-muted-foreground">{name}</dt>
    <dd className="text-lg font-semibold tabular-nums">{children}</dd>
  </div>
)

const Note = ({
  kind,
  children,
}: {
  kind: Said["kind"]
  children: React.ReactNode
}) => (
  <p
    role={kind === "bad" ? "alert" : "status"}
    className={cn(
      "rounded-lg p-3 font-medium",
      kind === "bad" ? "bg-warn-wash" : "bg-muted"
    )}
  >
    {children}
  </p>
)
