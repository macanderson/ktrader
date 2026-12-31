"use client"

import { Badge } from "@ktrader/ui/components/badge"
import { Button, buttonVariants } from "@ktrader/ui/components/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@ktrader/ui/components/dialog"
import { Explain } from "@ktrader/ui/kit/explain"
import { cn } from "@ktrader/ui/lib/utils"
import { CheckIcon } from "lucide-react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import * as React from "react"

import { NotNow, Problem } from "@/app/bot/actions"
import type { BotCommand } from "@/app/bot/api"
import { createApi } from "@/app/bot/client"
import { type BotSide, sidePath } from "@/app/bot/side"
import { doneWords } from "@/app/bot/store"
import {
  moveWords,
  proposalTitle,
  proposalSums,
  proposalWords,
} from "@/components/strategy-results/recent-words"
import { BOT_NAMES } from "@/components/strategy-results/words"

import type { StrategiesRead } from "./load"
import type { StrategyRef } from "./names"
import type { Proposal } from "./proposals"

const OFFLINE =
  "The server did not answer. Check the connection, then try again."

/** How a request ended, in words for the person. */
interface Ended {
  ok: boolean
  text: string
}

const assign = (side: BotSide, strategy: StrategyRef): Promise<Ended> =>
  sendTo(side, { kind: "assign", strategy })

/** Gives a bot a command from this page, and says how it went. Never rejects. */
export async function sendTo(
  side: BotSide,
  command: BotCommand
): Promise<Ended> {
  const reply = await createApi((...asked) => fetch(...asked), side).command(
    command
  )
  if (reply.ok) return { ok: true, text: doneWords(command, reply.value) }
  return {
    ok: false,
    text: reply.refusal === "offline" ? OFFLINE : reply.refusal.error,
  }
}

/** Deletes strategies, or puts deleted ones back. Never rejects. */
export async function changeListed(
  change: "delete" | "restore",
  strategies: readonly StrategyRef[]
): Promise<Ended> {
  try {
    const response = await fetch(`/api/strategies/${change}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ strategies }),
    })
    if (response.ok) return { ok: true, text: "" }
    const { error } = (await response.json()) as { error?: string }
    return { ok: false, text: error ?? OFFLINE }
  } catch {
    return { ok: false, text: OFFLINE }
  }
}

/** Runs one request at a time and reads the page again after one that worked. */
export function useRequest(onDone?: () => void) {
  const router = useRouter()
  const [busy, setBusy] = React.useState<string | null>(null)
  const [ended, setEnded] = React.useState<Ended | null>(null)
  const [isReading, startReading] = React.useTransition()
  async function run(name: string, work: () => Promise<Ended>): Promise<Ended> {
    setBusy(name)
    setEnded(null)
    const answer = await work()
    setBusy(null)
    setEnded(answer)
    if (answer.ok) {
      startReading(() => router.refresh())
      onDone?.()
    }
    return answer
  }
  return { busy, ended, isReading, run, forget: () => setEnded(null) }
}

/** What a bot asks before a strategy takes the place of what it trades. */
interface Asks {
  side: BotSide
  title: string
  text: string
  /** The button that goes on. */
  yes: string
  /** Whether the strategy can also be added to the ones that the bot has. */
  canAdd: boolean
}

const endsRun = (side: BotSide, paperRunEnds: string, yes: string): Asks => ({
  side,
  title: "End the paper run?",
  text: `The paper bot is on the paper run, which trades one frozen rule. ${paperRunEnds}`,
  yes,
  canAdd: false,
})

/** What `asksFirst` goes by. */
type Before = Pick<StrategiesRead, "paperRunEnds" | "strategiesOn" | "canAdd">

/** Null when nothing ends that somebody chose, and for an older bot that trades one strategy at a time. */
function asksFirst(
  side: BotSide,
  { paperRunEnds, strategiesOn, canAdd }: Before
): Asks | null {
  if (side === "paper" && paperRunEnds !== null)
    return endsRun(side, paperRunEnds, "End the run and assign")
  const count = strategiesOn[side]
  const isOne = count < 2
  if (isOne && !canAdd[side]) return null
  return {
    side,
    title: "Trade only this strategy?",
    text: isOne
      ? `The ${BOT_NAMES[side]} has a strategy already. This one takes its place. To trade both, change the strategies on the Bot page.`
      : `The ${BOT_NAMES[side]} has ${count} strategies. This one takes the place of all of them. To trade it beside them, change the strategies on the Bot page.`,
    yes: "Trade only this one",
    canAdd: true,
  }
}

/**
 * A button for each bot that puts this strategy on duty there, or a word that it is.
 * A bot asks once more when the paper run ends with it, or when it could trade the
 * strategy beside what it has.
 */
export function AssignButtons({
  strategy,
  label,
  assigned,
  paperRunEnds,
  strategiesOn,
  canAdd,
  onAssigned,
}: {
  strategy: StrategyRef
  /** What the strategy is called, for a screen reader that hears only the button. */
  label: string
  assigned: readonly BotSide[]
  /** For a page that asked for the strategy itself: it has to ask again. */
  onAssigned?: () => void
} & Before) {
  const { busy, ended, isReading, run, forget } = useRequest(onAssigned)
  const [isAsking, setAsking] = React.useState(false)
  // It stays when the dialog closes, so that the words do not go before the dialog does.
  const [asks, setAsks] = React.useState<Asks | null>(null)
  const send = (side: BotSide): Promise<Ended> =>
    run(side, () => assign(side, strategy))
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-2.5">
        {(["real", "paper"] as const).map((side) =>
          assigned.includes(side) ? (
            <Badge key={side} variant="outline" className="h-8 gap-1.5 px-3">
              <CheckIcon aria-hidden="true" className="size-3.5" />
              Assigned to the {BOT_NAMES[side]}
            </Badge>
          ) : (
            <Button
              key={side}
              variant="outline"
              disabled={busy !== null || isReading}
              aria-label={`Assign to the ${BOT_NAMES[side]}: ${label}`}
              onClick={() => {
                forget()
                const first = asksFirst(side, {
                  paperRunEnds,
                  strategiesOn,
                  canAdd,
                })
                if (first === null) return void send(side)
                setAsks(first)
                setAsking(true)
              }}
              className="touch-target"
            >
              {busy === side ? "Assigning" : `Assign to the ${BOT_NAMES[side]}`}
            </Button>
          )
        )}
      </div>
      <p
        aria-live="polite"
        className={cn(
          "text-ui font-medium",
          ended === null && "sr-only",
          ended?.ok === false && "text-destructive"
        )}
      >
        {ended?.text}
      </p>
      <AskDialog
        asks={asks}
        isOpen={isAsking}
        isBusy={busy !== null}
        problem={ended?.ok === false ? ended.text : null}
        close={() => setAsking(false)}
        onYes={(side) => send(side)}
      />
    </div>
  )
}

/** Asks what `asks` says, and closes once the answer worked. */
function AskDialog({
  asks,
  isOpen,
  isBusy,
  problem,
  close,
  onYes,
}: {
  asks: Asks | null
  isOpen: boolean
  isBusy: boolean
  problem: string | null
  close: () => void
  onYes: (side: BotSide) => Promise<Ended>
}) {
  return (
    <Dialog
      open={isOpen}
      onOpenChange={(next) => {
        if (!next && !isBusy) close()
      }}
    >
      {asks !== null && (
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{asks.title}</DialogTitle>
            <DialogDescription>{asks.text}</DialogDescription>
          </DialogHeader>
          <Problem problem={problem} />
          <DialogFooter>
            <NotNow />
            {asks.canAdd && (
              <Link
                href={sidePath(asks.side, "setup")}
                className={cn(
                  buttonVariants({ variant: "outline" }),
                  "touch-target"
                )}
              >
                Change the strategies
              </Link>
            )}
            <Button
              disabled={isBusy}
              onClick={() =>
                void onYes(asks.side).then(({ ok }) => {
                  if (ok) close()
                })
              }
              className="touch-target"
            >
              {isBusy ? "Assigning" : asks.yes}
            </Button>
          </DialogFooter>
        </DialogContent>
      )}
    </Dialog>
  )
}

/**
 * What the last days propose, each with the one press that carries it out. Nothing else
 * sends a proposal's command: no timer, no job and no load of the page.
 */
export function Proposals({
  proposals,
  paperRunEnds,
}: Pick<StrategiesRead, "proposals" | "paperRunEnds">) {
  const { busy, ended, isReading, run, forget } = useRequest()
  // The proposal that would end the paper run. It stays when the dialog closes, as `asks` above.
  const [asked, setAsked] = React.useState<Proposal | null>(null)
  const [isAsking, setAsking] = React.useState(false)
  const move = ({ key, side, command }: Proposal): Promise<Ended> =>
    run(key, () => sendTo(side, command))
  return (
    <div className="grid gap-5">
      {/* Outside the cards: the one that was pressed is gone once its bot has moved. */}
      <p
        aria-live="polite"
        className={cn(
          "text-ui font-medium",
          ended === null && "sr-only",
          ended?.ok === false && "text-destructive"
        )}
      >
        {ended?.text}
      </p>
      <ul className="grid gap-5">
        {proposals.map((proposal) => {
          const { key, side } = proposal
          const runEnds = side === "paper" ? paperRunEnds : null
          const title = proposalTitle(proposal)
          return (
            <li
              key={key}
              className="grid min-w-0 content-start gap-3 rounded-xl border bg-card p-5 md:p-6"
            >
              <div className="grid gap-1">
                <p className="text-ui text-muted-foreground">
                  For the {BOT_NAMES[side]}
                </p>
                <h3 className="text-lg headline">{title}</h3>
              </div>
              <ul className="grid gap-1 text-ui tabular-nums">
                {proposalSums(proposal).map((sums) => (
                  <li key={sums}>{sums}</li>
                ))}
              </ul>
              {runEnds !== null && (
                <p className="max-w-[75ch] text-ui text-soft">{runEnds}</p>
              )}
              <div className="flex items-center gap-1.5">
                <Button
                  disabled={busy !== null || isReading}
                  aria-label={`${moveWords(side)}: ${title}`}
                  onClick={() => {
                    if (runEnds === null) return void move(proposal)
                    forget()
                    setAsked(proposal)
                    setAsking(true)
                  }}
                  className="touch-target"
                >
                  {busy === key ? "Moving" : moveWords(side)}
                </Button>
                <Explain about="this proposal" isLong>
                  {proposalWords(proposal).map((words) => (
                    <p key={words}>{words}</p>
                  ))}
                  <p>
                    Everything else stays: the other strategies, the coins, the
                    shares, and the money settings. A bot that is on changes
                    over by itself.
                  </p>
                </Explain>
              </div>
            </li>
          )
        })}
      </ul>
      <AskDialog
        asks={
          asked &&
          endsRun(asked.side, paperRunEnds ?? "", "End the run and move")
        }
        isOpen={isAsking}
        isBusy={busy !== null}
        problem={ended?.ok === false ? ended.text : null}
        close={() => setAsking(false)}
        onYes={() =>
          asked ? move(asked) : Promise.resolve({ ok: true, text: "" })
        }
      />
    </div>
  )
}

/** Deletes a saved rule after asking once: unlike every other strategy, nobody can put it back. */
export function DeleteSaved({ id, name }: { id: string; name: string }) {
  const { busy, ended, run, forget } = useRequest()
  const [isOpen, setOpen] = React.useState(false)
  return (
    <>
      <Button
        variant="ghost"
        aria-label={`Delete ${name}`}
        onClick={() => {
          forget()
          setOpen(true)
        }}
        className="touch-target"
      >
        Delete
      </Button>
      <Dialog
        open={isOpen}
        onOpenChange={(next) => {
          if (next || busy === null) setOpen(next)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete this strategy?</DialogTitle>
            <DialogDescription>
              {name} is removed from your saved rules and cannot be put back. A
              bot that trades it goes on with it, and its backtests stay
              counted.
            </DialogDescription>
          </DialogHeader>
          <Problem problem={ended?.ok === false ? ended.text : null} />
          <DialogFooter>
            <NotNow />
            <Button
              variant="destructive"
              disabled={busy !== null}
              onClick={() =>
                void run("delete", () =>
                  changeListed("delete", [`saved:${id}`])
                ).then(({ ok }) => {
                  if (ok) setOpen(false)
                })
              }
              className="touch-target"
            >
              {busy === null ? "Delete the strategy" : "Deleting"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
