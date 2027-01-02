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
import { Log } from "@/components/agent/log"
import { Markdown } from "@/components/agent/markdown"
import { Queue } from "@/components/agent/queue"
import { ThinkingStep, ToolCall } from "@/components/agent/step"
import { ask, readAgentSettings } from "@/lib/agent/client"
import { type Link as ChatLink, openLink } from "@/lib/agent/link"
import { type AgentSettingsShown, answering } from "@/lib/agent/provider"
import {
  isAnswering,
  type Item,
  parseThread,
  type Thread,
} from "@/lib/agent/thread"
import { settingsPath } from "@/lib/settings/registry"
import { accountHere, chatKey, keepOnly } from "@/lib/settings/who"

const IDEAS = [
  "How are both bots doing today?",
  "Draw Bitcoin over the last 6 hours with its 20-bar average and RSI",
  "Which strategies are there, and how did each do in its tests?",
  "Is everything running?",
]

/** A tab that has no conversation yet shows the newest one of the account. */
const newThread = (): Thread => ({
  id: crypto.randomUUID(),
  items: [],
  isFresh: true,
})

/** The copy of this tab for whoever the page was served for: nobody finds that of another who used the tab before. */
function tabCopy(): { thread: Thread | null; keep(thread: Thread): void } {
  const account = accountHere()
  const place = account === null ? null : chatKey(account)
  let thread: Thread | null = null
  try {
    keepOnly(sessionStorage, account)
    if (place !== null) thread = parseThread(sessionStorage.getItem(place))
  } catch {
    // The tab's storage is shut. The server has the conversation.
  }
  return {
    thread,
    keep(next) {
      // Somebody else can have signed in since, in another tab.
      if (place === null || accountHere() !== account) return
      try {
        sessionStorage.setItem(place, JSON.stringify(next))
      } catch {
        // The tab's storage is full or shut. The server has the conversation.
      }
    },
  }
}

/** The conversation of this tab, followed while the panel is open. The answer never depends on it. */
function useChat(): ChatLink {
  const [chat] = React.useState(() => {
    const { thread, keep } = tabCopy()
    return openLink({
      ask,
      thread: thread ?? newThread(),
      keep,
      newId: () => crypto.randomUUID(),
    })
  })
  React.useEffect(() => {
    // A browser lets a hidden tab sleep, and cuts its connections.
    const wakeUp = (): void => {
      if (document.visibilityState === "visible") chat.wakeUp()
    }
    chat.open()
    document.addEventListener("visibilitychange", wakeUp)
    window.addEventListener("pageshow", wakeUp)
    window.addEventListener("online", wakeUp)
    return () => {
      document.removeEventListener("visibilitychange", wakeUp)
      window.removeEventListener("pageshow", wakeUp)
      window.removeEventListener("online", wakeUp)
      chat.close()
    }
  }, [chat])
  return chat
}

/** The agent, one button away on every page. */
export function AgentPanel() {
  const [isOpen, setOpen] = React.useState(false)
  /** Stops the answer that runs. Null while none does. */
  const stop = React.useRef<(() => void) | null>(null)
  // A page that was left stays in the document, hidden. The panel must not be open when it comes back.
  React.useLayoutEffect(() => () => setOpen(false), [])
  return (
    <Sheet
      open={isOpen}
      onOpenChange={(isNext, details) => {
        // Escape ends the answer first, and then the panel.
        if (details.reason === "escape-key" && stop.current) {
          details.cancel()
          stop.current()
        } else setOpen(isNext)
      }}
    >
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
        <Conversation stopRef={stop} />
      </SheetContent>
    </Sheet>
  )
}

/** Mounted only while the panel is open. */
function Conversation({
  stopRef,
}: {
  /** What the Escape key does while an answer runs. */
  stopRef: React.RefObject<(() => void) | null>
}) {
  const chat = useChat()
  const { thread, isCutOff, stopProblem, queueProblem } =
    React.useSyncExternalStore(chat.subscribe, chat.get)
  const [draft, setDraft] = React.useState("")
  const { pending } = thread
  const isBusy = isAnswering(thread)
  const [settings, setSettings] = React.useState<AgentSettingsShown | null>(
    null
  )

  const items = thread.items.length + (pending ? 1 : 0)
  const last = thread.items.at(-1)
  const length = last && "text" in last ? last.text.length : 0

  React.useEffect(() => {
    // Without them the message still goes out, and the server says what is wrong.
    readAgentSettings().then(setSettings, () => undefined)
  }, [])

  React.useEffect(() => {
    stopRef.current = isBusy ? () => void chat.stop() : null
    return () => {
      stopRef.current = null
    }
  }, [chat, stopRef, isBusy])

  const send = (text: string): void => void chat.send(text)
  const sendNow = (text: string): void => {
    const first = thread.queue?.items.find(({ isNow }) => !isNow)
    if (text.trim() !== "") void chat.send(text, true)
    else if (first) void chat.arrange({ kind: "now", id: first.id })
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
            onClick={() => chat.startNew()}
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
      <Log
        isBusy={isBusy}
        asked={
          thread.items.filter(({ kind }) => kind === "user").length +
          (pending ? 1 : 0)
        }
        grown={`${items} ${length} ${pending?.problem} ${stopProblem} ${isCutOff}`}
      >
        {items === 0 && (
          <div className="my-auto flex flex-col gap-2">
            {IDEAS.map((idea) => (
              <Button
                key={idea}
                variant="outline"
                className="h-auto min-h-9 justify-start py-2 text-left whitespace-normal pointer-coarse:min-h-11"
                onClick={() => send(idea)}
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
        {pending && <Entry item={{ kind: "user", text: pending.text }} />}
        {pending?.problem !== undefined && (
          <div
            role="alert"
            className="flex flex-wrap items-center gap-2 rounded-lg bg-warn-wash px-3 py-2 text-ui"
          >
            {pending.problem}
            <Button
              variant="outline"
              size="sm"
              disabled={isBusy}
              onClick={() => void chat.sendAgain()}
            >
              Try again
            </Button>
          </div>
        )}
        {stopProblem !== null && (
          <Entry item={{ kind: "problem", text: stopProblem }} />
        )}
        {isCutOff && (
          <p role="status" className="text-ui text-muted-foreground">
            {isBusy
              ? "No connection. K Agent goes on, and its answer shows here once the connection is back."
              : "No connection. Trying again."}
          </p>
        )}
        {isBusy &&
          (pending ||
            (last?.kind !== "tool" &&
              !(last?.kind === "agent" && (length > 0 || last.thinking)))) && (
            <p className="flex items-center gap-2 text-ui text-muted-foreground">
              <LoadingMark className="h-6" />
              Thinking
            </p>
          )}
      </Log>
      {settings && <Missing settings={settings} />}
      <Queue
        thread={thread}
        problem={queueProblem}
        chat={chat}
        isBusy={isBusy}
        onLost={(text) =>
          setDraft((draft) => (draft === "" ? text : `${draft}\n${text}`))
        }
      />
      <Composer
        settings={settings}
        picked={thread.picked ?? {}}
        onPick={chat.pick}
        isBusy={isBusy}
        draft={draft}
        onDraft={setDraft}
        onSend={send}
        onSendNow={sendNow}
        onStop={() => void chat.stop()}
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
  isRunning = false,
}: {
  item: Item
  /** More of it may still come. */
  isRunning?: boolean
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
