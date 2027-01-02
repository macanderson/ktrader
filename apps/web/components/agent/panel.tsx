"use client"

import { Button } from "@ktrader/ui/components/button"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@ktrader/ui/components/sheet"
import {
  KaiMark,
  KaiName,
  LoadingMark,
  LoadingSteps,
} from "@ktrader/ui/kit/brand"
import { CheckIcon, GitBranchIcon, SquarePenIcon, XIcon } from "lucide-react"
import Link from "next/link"
import * as React from "react"

import { Approval } from "@/components/agent/approval"
import { AgentChart } from "@/components/agent/chart"
import { Composer } from "@/components/agent/composer"
import { AnswerActions } from "@/components/agent/sessions/answer-actions"
import { useSessionDrawer } from "@/components/agent/sessions/drawer"
import { readAgentSettings, sendMessage, wordsOf } from "@/lib/agent/client"
import { type AgentSettingsShown, answering } from "@/lib/agent/provider"
import {
  answersOf,
  ask,
  finished,
  historyOf,
  type Item,
  parseThread,
  receive,
  say,
  type Thread,
} from "@/lib/agent/thread"
import { settingsPath } from "@/lib/settings/registry"

const STORED = "ktrader-agent"

const IDEAS = [
  "How are both bots doing today?",
  "Draw Bitcoin over the last 6 hours with its 20-bar average and RSI",
  "Which strategies are there, and how did each do in its tests?",
  "Is everything running?",
]

const newThread = (): Thread => ({ id: crypto.randomUUID(), items: [] })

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
        {/* The button makes an svg without a `size-` class 16 by 16. */}
        <KaiMark className="size-5 sm:hidden" />
        <span aria-hidden="true" className="max-sm:hidden">
          <KaiName className="size-auto h-4" />
        </span>
        <span className="sr-only">{"kAI, the agent"}</span>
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
  const [settings, setSettings] = React.useState<AgentSettingsShown | null>(
    null
  )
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

  React.useEffect(() => () => turn.current?.abort(), [])

  React.useEffect(() => {
    // Without them the message still goes out, and the server says what is wrong.
    readAgentSettings().then(setSettings, () => undefined)
  }, [])

  const drawer = useSessionDrawer({
    thread,
    isBusy,
    show: (next) =>
      setThread((before) => ({
        ...next,
        ...(before.id === next.id &&
          before.picked && { picked: before.picked }),
      })),
    startNew: () => setThread(newThread()),
  })
  const answers = React.useMemo(() => answersOf(thread), [thread])
  const lastAsked = thread.items.findLastIndex(({ kind }) => kind === "user")

  async function send(text: string): Promise<void> {
    const message = text.trim()
    if (message === "" || isBusy) return
    const id = crypto.randomUUID()
    const stop = new AbortController()
    turn.current = stop
    setBusy(true)
    setThread((before) => ask(before, message, id))
    try {
      await drawer.whenKept()
      await sendMessage(
        {
          conversation: thread.id,
          id,
          message,
          history: historyOf(thread),
          ...thread.picked,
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
    }
  }

  return (
    <>
      <div
        inert={drawer.isCovered}
        className="flex min-h-0 flex-1 flex-col bg-inherit"
      >
        <SheetHeader className="border-b pr-36">
          <SheetTitle>
            <KaiName className="mb-1.5" />
            <span className="sr-only">, the agent of ktrader</span>
          </SheetTitle>
          <SheetDescription>
            It can look at everything and run ktrader for you. It cannot send
            money away.
          </SheetDescription>
          <div className="absolute top-2 right-12 flex gap-2">
            {items > 0 && (
              <Button
                variant="ghost"
                size="icon"
                aria-label="Start a new conversation"
                className="touch-target"
                disabled={isBusy}
                onClick={() => setThread(newThread())}
              >
                <SquarePenIcon aria-hidden="true" />
              </Button>
            )}
            {drawer.button}
          </div>
        </SheetHeader>
        <div
          role="log"
          aria-label="Conversation"
          aria-busy={isBusy}
          className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain p-4"
        >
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
          {thread.from && (
            <Origin
              from={thread.from}
              onOpen={drawer.openChat}
              isBusy={isBusy}
            />
          )}
          {(thread.earlier ?? 0) > 0 && (
            <Button
              variant="ghost"
              size="sm"
              disabled={isBusy || drawer.isOpening}
              className="self-center text-muted-foreground touch-target"
              onClick={() => void drawer.showEarlier()}
            >
              Show earlier messages
            </Button>
          )}
          {thread.items.map((item, index) => {
            const answer = answers.get(index)
            return (
              // Nothing in a conversation changes places.
              <React.Fragment key={index}>
                <Entry item={item} />
                {answer && !(isBusy && index > lastAsked) && (
                  <AnswerActions
                    answer={answer}
                    isBranching={isBusy || drawer.isOpening}
                    onBranch={(after) => void drawer.branch(after)}
                  />
                )}
              </React.Fragment>
            )
          })}
          {drawer.problem !== null && (
            <Entry item={{ kind: "problem", text: drawer.problem }} />
          )}
          {drawer.isElsewhere && (
            <p role="status" className="text-ui text-muted-foreground">
              The agent is answering in another window. The answer shows here as
              it comes.
            </p>
          )}
          {isBusy &&
            last?.kind !== "tool" &&
            !(last && length > 0 && last.kind === "agent") && (
              <p className="flex items-center gap-2 text-ui text-muted-foreground">
                <LoadingMark className="h-6" />
                Thinking
              </p>
            )}
          <div ref={end} />
        </div>
        {settings && <Missing settings={settings} />}
        <Composer
          settings={settings}
          picked={thread.picked ?? {}}
          onPick={(picked) => setThread((before) => ({ ...before, picked }))}
          isBusy={isBusy || drawer.isElsewhere}
          onSend={(text) => void send(text)}
          onStop={() => turn.current?.abort()}
        />
      </div>
      {drawer.cover}
    </>
  )
}

/** Where a branch comes from, with the way back to it. */
function Origin({
  from: { id, title, isThere },
  isBusy,
  onOpen,
}: {
  from: NonNullable<Thread["from"]>
  isBusy: boolean
  onOpen: (id: string) => Promise<void>
}) {
  return (
    <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
      <GitBranchIcon aria-hidden="true" className="size-3.5" />
      Branched from
      {isThere ? (
        <button
          type="button"
          disabled={isBusy}
          onClick={() => void onOpen(id)}
          className="max-w-full truncate rounded-sm font-medium text-foreground underline underline-offset-3 touch-target"
        >
          {title}
        </button>
      ) : (
        <span>“{title}”, which was deleted</span>
      )}
    </p>
  )
}

/** What has to be done before the agent can answer at all. */
function Missing({ settings }: { settings: AgentSettingsShown }) {
  const needsKey = answering(settings) === null
  if (!needsKey && settings.lacks.length === 0) return null
  return (
    <p className="mx-3 mb-3 rounded-lg bg-warn-wash px-3 py-2 text-ui">
      {needsKey
        ? "The agent needs the key of a model provider. "
        : "The agent's own server is not connected yet. "}
      <Link
        href={settingsPath("agent")}
        className="font-medium underline underline-offset-3"
      >
        Open its settings
      </Link>
    </p>
  )
}

const TOOL_ICONS = { done: CheckIcon, failed: XIcon }
const TOOL_WORDS = { started: "", done: "", failed: ", did not work" }

function Entry({ item }: { item: Item }) {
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
    case "question":
      return (
        <p className="rounded-lg border-l-3 border-warn bg-warn-wash px-3 py-2 break-words whitespace-pre-wrap">
          <span className="mb-0.5 block text-ui font-medium">It asks you</span>
          {item.text}
        </p>
      )
    case "problem":
      return (
        <p role="alert" className="rounded-lg bg-warn-wash px-3 py-2 text-ui">
          {item.text}
        </p>
      )
    // For the model alone.
    case "event":
      return null
    case "tool": {
      const Icon = item.state === "started" ? null : TOOL_ICONS[item.state]
      return (
        <p className="-my-1 flex items-center gap-1.5 text-xs text-muted-foreground">
          {Icon ? (
            <Icon aria-hidden="true" className="size-3.5 shrink-0" />
          ) : (
            <LoadingSteps />
          )}
          {item.title}
          {TOOL_WORDS[item.state]}
        </p>
      )
    }
    case "chart":
      return <AgentChart chart={item.chart} />
    case "approval":
      return <Approval approval={item.approval} />
    case "cost":
      return (
        <p className="-mt-1 figure text-2xs text-muted-foreground">
          {item.costUsd !== null &&
            (item.costUsd < 0.0001
              ? "Less than $0.0001, "
              : `$${item.costUsd.toFixed(4)}, `)}
          {item.models.join(", ")}
        </p>
      )
  }
}
