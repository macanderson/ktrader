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
import {
  CheckIcon,
  CircleHelpIcon,
  GitBranchIcon,
  SquarePenIcon,
  XIcon,
} from "lucide-react"
import Link from "next/link"
import * as React from "react"

import { Approval } from "@/components/agent/approval"
import { AgentChart } from "@/components/agent/chart"
import { Composer } from "@/components/agent/composer"
import { AnswerActions } from "@/components/agent/sessions/answer-actions"
import { useSessionDrawer } from "@/components/agent/sessions/drawer"
import { ask, readAgentSettings } from "@/lib/agent/client"
import { type Link as ChatLink, openLink } from "@/lib/agent/link"
import { type AgentSettingsShown, answering } from "@/lib/agent/provider"
import {
  answersOf,
  isAnswering,
  isSending,
  type Item,
  parseThread,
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

/** A tab that has no conversation yet shows the newest one of the account. */
const newThread = (): Thread => ({
  id: crypto.randomUUID(),
  items: [],
  isFresh: true,
})

/** The conversation of this tab, followed while the panel is open. The answer never depends on it. */
function useChat(): ChatLink {
  const [chat] = React.useState(() =>
    openLink({
      ask,
      thread: parseThread(sessionStorage.getItem(STORED)) ?? newThread(),
      keep(thread) {
        try {
          sessionStorage.setItem(STORED, JSON.stringify(thread))
        } catch {
          // The tab's storage is full or shut. The server has the conversation.
        }
      },
      newId: () => crypto.randomUUID(),
    })
  )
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
  const chat = useChat()
  const { thread, isCutOff, stopProblem } = React.useSyncExternalStore(
    chat.subscribe,
    chat.get
  )
  const { pending } = thread
  const isBusy = isAnswering(thread)
  const [settings, setSettings] = React.useState<AgentSettingsShown | null>(
    null
  )
  const end = React.useRef<HTMLDivElement>(null)

  const items = thread.items.length + (pending ? 1 : 0)
  const last = thread.items.at(-1)
  const length = last && "text" in last ? last.text.length : 0
  const answers = React.useMemo(() => answersOf(thread), [thread])
  const lastAsked = thread.items.findLastIndex(({ kind }) => kind === "user")
  // Counted from the last message on, so that older ones, which come in above, move nothing.
  const sinceAsked = items - lastAsked
  const asked = thread.items[lastAsked]
  const turn = asked?.kind === "user" ? asked.turn : undefined
  React.useEffect(() => {
    end.current?.scrollIntoView({ block: "end" })
  }, [thread.id, turn, sinceAsked, length])

  React.useEffect(() => {
    // Without them the message still goes out, and the server says what is wrong.
    readAgentSettings().then(setSettings, () => undefined)
  }, [])

  const drawer = useSessionDrawer({
    thread,
    show: chat.enter,
    startNew: chat.startNew,
  })
  const send = (text: string): void => {
    drawer.leave()
    void chat.send(text)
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
                disabled={isSending(thread)}
                onClick={() => {
                  drawer.leave()
                  chat.startNew()
                }}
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
                  onClick={() => send(idea)}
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
              isBusy={isSending(thread) || drawer.isOpening}
            />
          )}
          {(thread.earlier ?? 0) > 0 && (
            <Button
              variant="ghost"
              size="sm"
              disabled={isSending(thread) || drawer.isOpening}
              className="self-center text-muted-foreground touch-target"
              onClick={() => void drawer.showEarlier()}
            >
              Show earlier messages
            </Button>
          )}
          {thread.items.map((item, index) => {
            const answer = answers.get(index)
            return (
              // Nothing in a conversation changes places, and another one begins anew.
              <React.Fragment key={`${thread.id} ${index}`}>
                <Entry item={item} />
                {answer && !(isBusy && index > lastAsked) && (
                  <AnswerActions
                    answer={answer}
                    isBranching={isSending(thread) || drawer.isOpening}
                    onBranch={(after) => void drawer.branch(after)}
                  />
                )}
              </React.Fragment>
            )
          })}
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
          {drawer.problem !== null && (
            <Entry item={{ kind: "problem", text: drawer.problem }} />
          )}
          {isCutOff && (
            <p role="status" className="text-ui text-muted-foreground">
              {isBusy
                ? "No connection. The agent goes on, and its answer shows here once the connection is back."
                : "No connection. Trying again."}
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
          onPick={chat.pick}
          isBusy={isBusy}
          onSend={send}
          onStop={() => void chat.stop()}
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
      {isThere === false ? (
        <span>“{title}”, which was deleted</span>
      ) : (
        <button
          type="button"
          disabled={isBusy}
          onClick={() => void onOpen(id)}
          className="max-w-full truncate rounded-sm font-medium text-foreground underline underline-offset-3 touch-target"
        >
          {title}
        </button>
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

const TOOL_ICONS = { done: CheckIcon, failed: XIcon, unknown: CircleHelpIcon }
const TOOL_WORDS = {
  started: "",
  done: "",
  failed: ", did not work",
  unknown: ", outcome unknown",
}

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
