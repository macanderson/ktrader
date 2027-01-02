"use client"

import { Button } from "@ktrader/ui/components/button"
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@ktrader/ui/components/sheet"
import { BrandMark, LoadingMark } from "@ktrader/ui/kit/brand"
import { SquarePenIcon, XIcon } from "lucide-react"
import Link from "next/link"
import * as React from "react"

import { Approval } from "@/components/agent/approval"
import { AgentChart } from "@/components/agent/chart"
import { Composer } from "@/components/agent/composer"
import { Markdown } from "@/components/agent/markdown"
import { ThinkingStep, ToolCall } from "@/components/agent/step"
import { readAgentSettings, sendMessage, wordsOf } from "@/lib/agent/client"
import { type AgentSettingsShown, answering } from "@/lib/agent/provider"
import {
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
        <BrandMark className="size-5 sm:size-4" />
        <span className="max-sm:sr-only">K Agent</span>
      </SheetTrigger>
      {/* The page's own colour, so that the white answers stand out from it. */}
      <SheetContent
        showCloseButton={false}
        className="gap-0 bg-background text-foreground data-[side=right]:w-full data-[side=right]:sm:max-w-xl"
      >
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

  async function send(text: string): Promise<void> {
    const message = text.trim()
    if (message === "" || isBusy) return
    const stop = new AbortController()
    turn.current = stop
    setBusy(true)
    setThread((before) => ask(before, message))
    try {
      await sendMessage(
        {
          conversation: thread.id,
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
      <SheetHeader className="h-13 shrink-0 flex-row items-center gap-1 border-b py-0 pr-2 pl-4">
        <SheetTitle className="mr-auto flex items-center gap-2.5 text-base headline">
          <BrandMark className="h-5" />K Agent
        </SheetTitle>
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
        <SheetClose
          render={
            <Button
              variant="ghost"
              size="icon"
              aria-label="Close"
              className="touch-target"
            />
          }
        >
          <XIcon aria-hidden="true" />
        </SheetClose>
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
        {thread.items.map((item, index) => (
          // Nothing in a conversation changes places.
          <Entry
            key={index}
            item={item}
            isRunning={isBusy && index === items - 1}
          />
        ))}
        {isBusy &&
          last?.kind !== "tool" &&
          !(last?.kind === "agent" && (length > 0 || last.thinking)) && (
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
        isBusy={isBusy}
        onSend={(text) => void send(text)}
        onStop={() => turn.current?.abort()}
      />
    </>
  )
}

/** What has to be done before the agent can answer at all. */
function Missing({ settings }: { settings: AgentSettingsShown }) {
  const needsKey = answering(settings) === null
  if (!needsKey && settings.lacks.length === 0) return null
  return (
    <p className="mx-3 mb-3 rounded-lg bg-warn-wash px-3 py-2 text-ui">
      {needsKey
        ? "K Agent needs the key of a model provider. "
        : "The server of K Agent is not connected yet. "}
      <Link
        href={settingsPath("agent")}
        className="font-medium underline underline-offset-3"
      >
        Open its settings
      </Link>
    </p>
  )
}

/** What did not change is not drawn again while an answer comes in. */
const Entry = React.memo(function Entry({
  item,
  isRunning,
}: {
  item: Item
  /** More of it may still come. */
  isRunning: boolean
}) {
  switch (item.kind) {
    case "user":
      return (
        <p className="max-w-[85%] self-end rounded-xl bg-raised px-3 py-2 break-words whitespace-pre-wrap">
          {item.text}
        </p>
      )
    case "agent":
      return (
        <>
          {item.thinking && (
            <ThinkingStep
              text={item.thinking}
              isRunning={isRunning && item.text === ""}
            />
          )}
          {item.text !== "" && (
            <div className="paper max-w-full self-start rounded-xl border bg-card px-3.5 py-2.5 text-foreground">
              <Markdown text={item.text} isRunning={isRunning} />
            </div>
          )}
        </>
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
    case "tool":
      return <ToolCall step={item} />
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
})
