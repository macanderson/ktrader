"use client"

import { planFor } from "@ktrader/core"
import { isOldBot } from "@ktrader/core/bots/list"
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
import { Folded } from "@ktrader/ui/kit/folded"
import { cn } from "@ktrader/ui/lib/utils"
import { CheckIcon } from "lucide-react"
import type { Route } from "next"
import Link from "next/link"
import { useRouter } from "next/navigation"
import * as React from "react"

import { NotNow, Problem } from "@/app/bot/actions"
import type { SentCommand } from "@/app/bot/api"
import { createApi } from "@/app/bot/client"
import { type BotSide, botPath } from "@/app/bot/side"
import { botNowOf, doneWords, type Sent } from "@/app/bot/store"
import {
  moveWords,
  proposalTitle,
  proposalSums,
  proposalWords,
} from "@/components/strategy-results/recent-words"
import { BOT_NAMES, botInSentence } from "@/components/strategy-results/words"
import {
  ConfirmStrategies,
  type StrategiesAsk,
  TradesNow,
} from "@/components/strategies/confirm"

import { type Held, heldBy, heldOnPage } from "./held"
import type { StrategiesRead, StrategyRow } from "./load"
import type { StrategyRef } from "./names"
import { scoreBook, type ScoreBook } from "./picked"
import {
  botOfProposal,
  type Proposal,
  type ProposalBot,
  runEndedBy,
} from "./proposals"

const OFFLINE =
  "The server did not answer. Check the connection, then try again."

/** Gives a bot of the list a command from this page, by its id, and says how it went. Never rejects. */
export async function sendTo(bot: string, command: SentCommand): Promise<Sent> {
  const reply = await createApi((...asked) => fetch(...asked), bot).command(
    command
  )
  if (reply.ok) return { ok: true, text: doneWords(command, reply.value) }
  return {
    ok: false,
    text: reply.refusal === "offline" ? OFFLINE : reply.refusal.error,
    ...botNowOf(reply.refusal),
  }
}

/** Deletes strategies, or puts deleted ones back. Never rejects. */
export async function changeListed(
  change: "delete" | "restore",
  strategies: readonly StrategyRef[]
): Promise<Sent> {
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

/**
 * Runs one request at a time and reads the page again after one that worked, and after one
 * that was refused because the page is out of date. With `next`, that page takes its place.
 */
export function useRequest(onDone?: () => void, next?: Route) {
  const router = useRouter()
  const [busy, setBusy] = React.useState<string | null>(null)
  const [ended, setEnded] = React.useState<Sent | null>(null)
  const [isReading, startReading] = React.useTransition()
  async function run(name: string, work: () => Promise<Sent>): Promise<Sent> {
    setBusy(name)
    setEnded(null)
    const answer = await work()
    setBusy(null)
    setEnded(answer)
    if (answer.ok || answer.botNow !== undefined) {
      startReading(() => {
        if (answer.ok && next !== undefined) router.push(next)
        router.refresh()
      })
      onDone?.()
    }
    return answer
  }
  return { busy, ended, isReading, run, forget: () => setEnded(null) }
}

/** What the page knows of both bots, for "Assign". */
type Before = Pick<
  StrategiesRead,
  "paperRunEnds" | "strategiesOn" | "canAdd" | "onPlan"
>

/** What "Assign" was pressed for. */
interface Asked extends Pick<Sent, "botNow"> {
  side: BotSide
  /**
   * What the bot had when the page was read, or by the last refusal. The question and the
   * command both go by it, so nobody is asked about one plan and replaces another.
   */
  held: Held
}

/** What is asked before a strategy goes to a bot, above the list of what the bot trades then. */
interface Asks extends Pick<StrategiesAsk, "title" | "yes"> {
  text: string
  /** Whether the strategy can also be added to the ones that the bot has. */
  canAdd: boolean
}

const endsRun = (
  paperRunEnds: string,
  yes: string,
  { id, name }: ProposalBot
): Asks => ({
  title: "End the paper run?",
  text: `${isOldBot(id) ? "The paper bot" : name} is on the paper run, which trades one frozen rule. ${paperRunEnds}`,
  yes,
  canAdd: false,
})

/** An older bot trades one strategy at a time, so it is not told about a second one. */
function asksFirst(
  side: BotSide,
  { paperRunEnds, strategiesOn: count, canAdd }: Held
): Asks {
  if (paperRunEnds !== null)
    return endsRun(paperRunEnds, "End the run and assign", {
      ...{ id: side, name: side, side },
    })
  const isOne = count < 2
  if (isOne && !canAdd)
    return {
      title: "Trade this strategy?",
      text: `The ${BOT_NAMES[side]} gets this strategy. A bot that is on changes over by itself.`,
      yes: "Trade this strategy",
      canAdd: false,
    }
  return {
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
 * Before it goes to the bot, `ConfirmStrategies` shows it with its K scores.
 */
export function AssignButtons({
  row,
  onAssigned,
  ...before
}: {
  row: Pick<
    StrategyRow,
    "ref" | "title" | "assigned" | "rule" | "nightly" | "backtested"
  >
  /** For a page that asked for the strategy itself: it has to ask again. */
  onAssigned?: () => void
} & Before) {
  const { busy, ended, isReading, run, forget } = useRequest(onAssigned)
  const [isAsking, setAsking] = React.useState(false)
  // It stays when the dialog closes, so that the words do not go before the dialog does.
  const [asked, setAsked] = React.useState<Asked | null>(null)
  const asks = asked && asksFirst(asked.side, asked.held)
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-2.5">
        {(["real", "paper"] as const).map((side) =>
          row.assigned.includes(side) ? (
            <Badge key={side} variant="outline" className="h-8 gap-1.5 px-3">
              <CheckIcon aria-hidden="true" className="size-3.5" />
              Assigned to the {BOT_NAMES[side]}
            </Badge>
          ) : (
            <Button
              key={side}
              variant="outline"
              disabled={busy !== null || isReading}
              aria-label={`Assign to the ${BOT_NAMES[side]}: ${row.title}`}
              onClick={() => {
                forget()
                setAsked({
                  side,
                  held: heldOnPage(side, before),
                })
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
      <ConfirmStrategies
        ask={
          asks && {
            ...asks,
            lines: [asks.text],
            plan: planFor(row.rule),
            scores: scoreBook([row]),
            sending: "Assigning",
          }
        }
        isOpen={isAsking}
        isBusy={busy !== null}
        problem={ended?.ok === false ? ended.text : null}
        botNow={asked?.botNow}
        close={() => setAsking(false)}
        onYes={() => {
          if (asked === null) return
          const { side, held } = asked
          void run(side, () =>
            sendTo(side, {
              kind: "assign",
              strategy: row.ref,
              onPlan: held.onPlan,
            })
          ).then(({ ok, botNow }) => {
            if (ok) setAsking(false)
            else if (botNow !== undefined)
              setAsked({ side, held: heldBy(botNow), botNow })
          })
        }}
        other={
          asked !== null &&
          asks?.canAdd === true && (
            <Link
              href={botPath(asked.side, "setup")}
              className={cn(
                buttonVariants({ variant: "outline" }),
                "touch-target"
              )}
            >
              Change the strategies
            </Link>
          )
        }
      />
    </div>
  )
}

/** Carries a proposal out on the bot that it is for, and on no other. Never rejects. */
export const sendProposal = ({ command, ...whose }: Proposal): Promise<Sent> =>
  sendTo(botOfProposal(whose).id, command)

/** What is asked before that. */
export function asksBeforeMove(
  proposal: Proposal,
  /** `runEndedBy`. */
  runEnds: string | null
): Pick<Asks, "title" | "yes" | "text"> {
  const bot = botOfProposal(proposal)
  return runEnds === null
    ? {
        title: "Trade this version?",
        yes: moveWords(proposal),
        text: `${proposalTitle(proposal)} for ${botInSentence(bot)}. This is all that it trades then.`,
      }
    : endsRun(runEnds, "End the run and move", bot)
}

/**
 * What the last days propose, each with the one press that carries it out. Nothing else
 * sends a proposal's command: no timer, no job and no load of the page. How a press ended
 * stays here also when no proposal is left.
 */
export function Proposals({
  proposals,
  paperRunEnds,
  scores,
}: Pick<StrategiesRead, "proposals" | "paperRunEnds"> & {
  scores: ScoreBook
}) {
  const { busy, ended, isReading, run, forget } = useRequest()
  // It stays when the dialog closes, as `asked` above.
  const [asked, setAsked] = React.useState<Proposal | null>(null)
  const [isAsking, setAsking] = React.useState(false)
  const asks = asked && asksBeforeMove(asked, runEndedBy(asked, paperRunEnds))
  const count = proposals.length
  if (count === 0 && ended === null) return null
  return (
    <Folded title={count === 0 ? "Suggestions" : `Suggestions (${count})`}>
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
        {ended?.botNow !== undefined && asked !== null && (
          <TradesNow
            plan={ended.botNow.control.plan}
            bot={botInSentence(botOfProposal(asked))}
          />
        )}
        <ul className="grid gap-5">
          {proposals.map((proposal) => {
            const { key } = proposal
            const ends = runEndedBy(proposal, paperRunEnds)
            const title = proposalTitle(proposal)
            return (
              <li
                key={key}
                className="grid min-w-0 content-start gap-3 rounded-xl border bg-card p-5 md:p-6"
              >
                <div className="grid gap-1">
                  <p className="text-ui text-muted-foreground">
                    For {botInSentence(botOfProposal(proposal))}
                  </p>
                  <h3 className="text-lg headline">{title}</h3>
                </div>
                <ul className="grid gap-1 text-ui tabular-nums">
                  {proposalSums(proposal).map((sums) => (
                    <li key={sums}>{sums}</li>
                  ))}
                </ul>
                {ends !== null && (
                  <p className="max-w-[75ch] text-ui text-soft">{ends}</p>
                )}
                <div className="flex items-center gap-1.5">
                  <Button
                    disabled={busy !== null || isReading}
                    aria-label={`${moveWords(proposal)}: ${title}`}
                    onClick={() => {
                      forget()
                      setAsked(proposal)
                      setAsking(true)
                    }}
                    className="touch-target"
                  >
                    {busy === key ? "Moving" : moveWords(proposal)}
                  </Button>
                  <Explain about="this proposal" isLong>
                    {proposalWords(proposal).map((words) => (
                      <p key={words}>{words}</p>
                    ))}
                    <p>
                      Everything else stays: the other strategies, the coins,
                      the shares, and the money settings. A bot that is on
                      changes over by itself.
                    </p>
                  </Explain>
                </div>
              </li>
            )
          })}
        </ul>
        <ConfirmStrategies
          ask={
            asked &&
            asks && {
              ...{ title: asks.title, yes: asks.yes, lines: [asks.text] },
              plan: asked.plan,
              scores,
              sending: "Moving",
            }
          }
          isOpen={isAsking}
          isBusy={busy !== null}
          problem={ended?.ok === false ? ended.text : null}
          close={() => setAsking(false)}
          onYes={() => {
            if (asked !== null)
              void run(asked.key, () => sendProposal(asked)).then(
                ({ ok, botNow }) => {
                  // A proposal fits one plan only. The page reads those for the plan of now.
                  if (ok || botNow !== undefined) setAsking(false)
                }
              )
          }}
        />
      </div>
    </Folded>
  )
}

/** Deletes a saved rule after asking once: unlike every other strategy, nobody can put it back. It stands on the page of that rule, which is gone then. */
export function DeleteSaved({ id, name }: { id: string; name: string }) {
  const { busy, ended, run, forget } = useRequest(undefined, "/strategies")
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
