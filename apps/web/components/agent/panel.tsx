"use client"

import type { ApprovalCard } from "@ktrader/capabilities/approval"
import { Button } from "@ktrader/ui/components/button"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@ktrader/ui/components/sheet"
import { Textarea } from "@ktrader/ui/components/textarea"
import { cn } from "@ktrader/ui/lib/utils"
import {
  ArrowUpIcon,
  CheckIcon,
  LoaderCircleIcon,
  MessageSquareTextIcon,
  SquareIcon,
  SquarePenIcon,
  XIcon,
} from "lucide-react"
import * as React from "react"

import { Approval } from "@/components/agent/approval"
import { AgentChart } from "@/components/agent/chart"
import {
  AgentProblem,
  answerApproval,
  readApprovals,
  sendMessage,
} from "@/lib/agent/client"
import { eventOf, LONGEST_MESSAGE } from "@/lib/agent/conversation"
import {
  ask,
  finished,
  historyOf,
  type Item,
  parseThread,
  receive,
  say,
  type Thread,
  waitingIn,
  withCard,
} from "@/lib/agent/thread"

const STORED = "ktrader-agent"
/** While the panel is open: another program may ask for something at any time. */
const LOOK_EVERY_MS = 20_000

const IDEAS = [
  "How are both bots doing today?",
  "Draw Bitcoin over the last 6 hours with its 20-bar average and RSI",
  "Which strategies are there, and how did each do in its tests?",
  "Is everything running?",
]

const newThread = (): Thread => ({ id: crypto.randomUUID(), items: [] })
const wordsOf = (error: unknown): string =>
  error instanceof AgentProblem
    ? error.message
    : "Something went wrong on this page. Load it again."

/** The agent, one button away on every page. */
export function AgentPanel() {
  const [isOpen, setOpen] = React.useState(false)
  // A page that was left stays in the document, hidden. The panel must not be open when it comes back.
  React.useLayoutEffect(() => () => setOpen(false), [])
  return (
    <Sheet open={isOpen} onOpenChange={setOpen}>
      <SheetTrigger
        render={
          <Button
            variant="outline"
            size="lg"
            className="touch-target max-sm:size-9 max-sm:px-0"
          />
        }
      >
        <MessageSquareTextIcon aria-hidden="true" />
        <span className="max-sm:sr-only">Agent</span>
      </SheetTrigger>
      <SheetContent className="gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-xl">
        <Conversation />
      </SheetContent>
    </Sheet>
  )
}

/** Mounted only while the panel is open. */
function Conversation() {
  const [thread, setThread] = React.useState<Thread>(
    () => parseThread(sessionStorage.getItem(STORED)) ?? newThread()
  )
  const [elsewhere, setElsewhere] = React.useState<ApprovalCard[]>([])
  const [draft, setDraft] = React.useState("")
  const [isBusy, setBusy] = React.useState(false)
  const turn = React.useRef<AbortController | null>(null)
  const end = React.useRef<HTMLDivElement>(null)

  React.useEffect(() => {
    try {
      sessionStorage.setItem(STORED, JSON.stringify(thread))
    } catch {
      // The tab's storage is full or shut. The conversation then ends with the panel.
    }
  }, [thread])

  const items = thread.items.length
  const last = thread.items.at(-1)
  const length = last && "text" in last ? last.text.length : 0
  React.useEffect(() => {
    end.current?.scrollIntoView({ block: "end" })
  }, [items, length])

  const look = React.useCallback(async () => {
    // A look that fails says nothing: the next one comes soon, and an answer says why it failed.
    const cards = await readApprovals().catch(() => null)
    if (!cards) return
    setThread((before) =>
      cards.reduce((next, card) => withCard(next, card, false), before)
    )
    setElsewhere(
      cards.filter(({ via, state }) => via !== "app" && state === "waiting")
    )
  }, [])
  React.useEffect(() => {
    const first = setTimeout(() => void look())
    const timer = setInterval(() => void look(), LOOK_EVERY_MS)
    return () => {
      clearTimeout(first)
      clearInterval(timer)
      turn.current?.abort()
    }
  }, [look])

  async function send(text: string): Promise<void> {
    const message = text.trim()
    if (message === "" || isBusy) return
    const stop = new AbortController()
    turn.current = stop
    setBusy(true)
    setDraft("")
    setThread((before) => ask(before, message))
    try {
      await sendMessage(
        {
          conversation: thread.id,
          message,
          history: historyOf(thread),
          shown: waitingIn(thread, Date.now()),
        },
        (sent) => setThread((before) => receive(before, sent)),
        stop.signal
      )
    } catch (error) {
      setThread((before) =>
        stop.signal.aborted
          ? finished(before)
          : say(finished(before), "problem", wordsOf(error))
      )
    } finally {
      setBusy(false)
      // An older request may have been replaced by a newer one.
      void look()
    }
  }

  async function answer(id: string, approves: boolean): Promise<void> {
    try {
      const card = await answerApproval(id, approves)
      setThread((before) =>
        say(withCard(before, card, true), "event", eventOf(card))
      )
      setElsewhere((before) => before.filter((one) => one.id !== id))
    } catch (error) {
      setThread((before) => say(before, "problem", wordsOf(error)))
      await look()
    }
  }

  return (
    <>
      <SheetHeader className="border-b pr-24">
        <SheetTitle>Agent</SheetTitle>
        <SheetDescription>
          It can look at everything and run your bots. It asks you before it
          changes what was recorded.
        </SheetDescription>
        {items > 0 && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Start a new conversation"
            className="absolute top-3 right-12"
            disabled={isBusy}
            onClick={() => setThread(newThread())}
          >
            <SquarePenIcon aria-hidden="true" />
          </Button>
        )}
      </SheetHeader>
      <div
        role="log"
        aria-label="Conversation"
        aria-busy={isBusy}
        className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain p-4"
      >
        {elsewhere.map((approval) => (
          <Approval key={approval.id} approval={approval} onAnswer={answer} />
        ))}
        {items === 0 && (
          <div className="my-auto flex flex-col gap-2">
            <p className="text-muted-foreground">
              Ask about prices, results, strategies, or the bots, or tell it
              what to change.
            </p>
            {IDEAS.map((idea) => (
              <Button
                key={idea}
                variant="outline"
                className="h-auto min-h-9 justify-start py-2 text-left whitespace-normal pointer-coarse:min-h-11"
                onClick={() => void send(idea)}
              >
                {idea}
              </Button>
            ))}
          </div>
        )}
        {thread.items.map((item, index) => (
          // Nothing in a conversation changes places.
          <Entry key={index} item={item} onAnswer={answer} />
        ))}
        {isBusy &&
          last?.kind !== "tool" &&
          !(last && length > 0 && last.kind === "agent") && (
            <p className="flex items-center gap-1.5 text-ui text-muted-foreground">
              <LoaderCircleIcon
                aria-hidden="true"
                className="size-3.5 motion-safe:animate-spin"
              />
              Thinking
            </p>
          )}
        <div ref={end} />
      </div>
      <form
        className="flex items-end gap-2 border-t p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
        onSubmit={(event) => {
          event.preventDefault()
          void send(draft)
        }}
      >
        <Textarea
          aria-label="Message to the agent"
          placeholder="Ask or tell it something"
          value={draft}
          maxLength={LONGEST_MESSAGE}
          rows={1}
          className="max-h-40 min-h-10 flex-1 resize-none"
          onChange={({ target }) => setDraft(target.value)}
          onKeyDown={(event) => {
            // Enter also ends a word in an input method for other scripts.
            if (
              event.key !== "Enter" ||
              event.shiftKey ||
              event.nativeEvent.isComposing
            )
              return
            event.preventDefault()
            void send(draft)
          }}
        />
        {isBusy ? (
          <Button
            type="button"
            variant="outline"
            aria-label="Stop"
            className="size-10 pointer-coarse:size-11"
            onClick={() => turn.current?.abort()}
          >
            <SquareIcon aria-hidden="true" />
          </Button>
        ) : (
          <Button
            type="submit"
            aria-label="Send"
            className="size-10 pointer-coarse:size-11"
            disabled={draft.trim() === ""}
          >
            <ArrowUpIcon aria-hidden="true" />
          </Button>
        )}
      </form>
    </>
  )
}

const TOOL_ICONS = {
  started: LoaderCircleIcon,
  done: CheckIcon,
  failed: XIcon,
}
const TOOL_WORDS = { started: "", done: "", failed: ", did not work" }

function Entry({
  item,
  onAnswer,
}: {
  item: Item
  onAnswer: (id: string, approves: boolean) => Promise<void>
}) {
  switch (item.kind) {
    case "user":
      return (
        <p className="max-w-[85%] self-end rounded-xl bg-muted px-3 py-2 break-words whitespace-pre-wrap">
          {item.text}
        </p>
      )
    case "agent":
      return item.text === "" ? null : (
        <p className="break-words whitespace-pre-wrap">{item.text}</p>
      )
    case "problem":
      return (
        <p role="alert" className="rounded-lg bg-warn-wash px-3 py-2 text-ui">
          {item.text}
        </p>
      )
    // The card says it already.
    case "event":
      return null
    case "tool": {
      const Icon = TOOL_ICONS[item.state]
      return (
        <p className="-my-1 flex items-center gap-1.5 text-xs text-muted-foreground">
          <Icon
            aria-hidden="true"
            className={cn(
              "size-3.5 shrink-0",
              item.state === "started" && "motion-safe:animate-spin"
            )}
          />
          {item.title}
          {TOOL_WORDS[item.state]}
        </p>
      )
    }
    case "chart":
      return <AgentChart chart={item.chart} />
    case "approval":
      return <Approval approval={item.approval} onAnswer={onAnswer} />
    case "cost":
      return (
        <p className="-mt-1 figure text-2xs text-muted-foreground">
          {item.costUsd < 0.0001
            ? "Less than $0.0001"
            : `$${item.costUsd.toFixed(4)}`}
          , {item.models.join(", ")}
        </p>
      )
  }
}
