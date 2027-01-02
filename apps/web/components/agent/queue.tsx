"use client"

/** The messages that wait for the end of the answer, above the input. */
import { Button } from "@ktrader/ui/components/button"
import { Textarea } from "@ktrader/ui/components/textarea"
import { cn } from "@ktrader/ui/lib/utils"
import {
  ArrowDownIcon,
  ArrowUpIcon,
  PencilIcon,
  PlayIcon,
  Trash2Icon,
} from "lucide-react"
import * as React from "react"

import { useSecondClick } from "@/components/agent/second-click"
import { LONGEST_MESSAGE } from "@/lib/agent/conversation"
import type { Link } from "@/lib/agent/link"
import type { Held, QueuedShown } from "@/lib/agent/queue"
import type { Pending, Thread } from "@/lib/agent/thread"

const WHY: Record<Held, string> = {
  stop: "Paused.",
  failed: "Paused, because the answer before broke off.",
  asked:
    "Paused, because K Agent asks you something. It goes on after your reply.",
  late: "Paused, because ktrader was away for a while.",
}

interface Editing {
  id: string
  text: string
  /** The text as it is in the queue. */
  before: string
}
/** Nothing that somebody wrote may be dropped for a button that says something else. */
const isChanged = ({ text, before }: Editing): boolean =>
  text.trim() !== "" && text.trim() !== before

export function Queue({
  thread,
  problem,
  chat,
  isBusy,
  onLost,
}: {
  thread: Thread
  problem: string | null
  chat: Link
  isBusy: boolean
  /** An edited text whose message had gone out already, or is gone. */
  onLost: (text: string) => void
}) {
  const { id: of, queue, outbox = [] } = thread
  const items = queue?.items ?? []
  const [editing, setEditing] = React.useState<Editing | null>(null)
  const list = React.useRef<HTMLOListElement>(null)
  const dropSecondClick = useSecondClick()

  // Whoever closes the panel or opens another conversation while editing lets the message go on as it was.
  const open = React.useRef<string | null>(null)
  React.useEffect(() => {
    open.current = editing?.id ?? null
  }, [editing])
  React.useEffect(
    () => () => {
      if (open.current !== null)
        void chat.arrange({ kind: "keep", id: open.current }, of)
    },
    [chat, of]
  )

  // Another page sent or removed it in the middle of the edit. What was written goes into the input.
  const rescue = React.useEffectEvent(() => {
    const { thread: now } = chat.get()
    if (!editing || now.id !== of || !now.queue) return
    if (now.queue.items.some(({ id }) => id === editing.id)) return
    setEditing(null)
    if (isChanged(editing)) onLost(editing.text)
  })
  React.useEffect(() => chat.subscribe(() => rescue()), [chat])

  if (items.length === 0 && outbox.length === 0 && problem === null) return null

  async function edit({ id, text }: QueuedShown): Promise<void> {
    if (editing) leave(editing)
    if (await chat.arrange({ kind: "edit", id }))
      setEditing({ id, text, before: text })
  }
  /** Ends an edit for another button: what was written counts. */
  function leave(one: Editing): void {
    if (isChanged(one)) void save(one)
    else keep(one)
  }
  async function save({ id, text }: Editing): Promise<void> {
    setEditing(null)
    if (!(await chat.arrange({ kind: "save", id, message: text }))) onLost(text)
  }
  function keep({ id }: Editing): void {
    setEditing(null)
    void chat.arrange({ kind: "keep", id })
  }
  /** The button that was pressed goes with its row, or is off at the end of the list. */
  const toTheList = (): void => list.current?.focus()

  const isHeld = queue !== undefined && queue.held !== null && items.length > 0
  // Somebody edits one on another page, or left in the middle of it.
  const isLeftOpen = items.some(
    ({ id, isOpen }) => isOpen && id !== editing?.id
  )
  return (
    <section
      aria-label="Messages that wait"
      onClickCapture={dropSecondClick}
      className="flex max-h-[45%] shrink-0 flex-col gap-1.5 border-t px-3 py-2.5"
    >
      {items.length > 0 && (
        <div className="flex min-h-7 items-center gap-2 text-ui text-muted-foreground">
          <p role="status" className="min-w-0 flex-1">
            <span className="font-medium">Queue</span>{" "}
            {isHeld && queue.held !== null
              ? WHY[queue.held]
              : isLeftOpen
                ? "Waits for an edit on another page."
                : isBusy
                  ? "Next when this answer ends."
                  : ""}
          </p>
          {(isHeld || isLeftOpen) && (
            <Button
              variant="outline"
              size="sm"
              className="touch-target"
              onClick={() => {
                if (editing) leave(editing)
                void chat.arrange({ kind: "resume" })
              }}
            >
              <PlayIcon aria-hidden="true" />
              Resume
            </Button>
          )}
        </div>
      )}
      <ol
        ref={list}
        tabIndex={-1}
        className="flex min-h-0 flex-col gap-1.5 overflow-y-auto overscroll-contain outline-none"
      >
        {items.map((item, at) =>
          editing?.id === item.id ? (
            <Editor
              key={item.id}
              editing={editing}
              onChange={setEditing}
              onSave={() => void save(editing)}
              onKeep={() => keep(editing)}
            />
          ) : (
            <Row key={item.id} id={item.id} text={item.text}>
              {item.isNow ? (
                <span className="px-1.5 text-xs text-muted-foreground">
                  Sending next
                </span>
              ) : (
                <Button
                  variant="outline"
                  size="sm"
                  className="touch-target"
                  onClick={() => {
                    void chat.arrange({ kind: "now", id: item.id })
                    toTheList()
                  }}
                >
                  Send now
                </Button>
              )}
              <Step
                label={`Move up: ${item.text}`}
                isOff={at === 0 || items[at - 1]?.isNow !== item.isNow}
                onClick={() =>
                  void chat.arrange({
                    kind: "move",
                    id: item.id,
                    before: items[at - 1]?.id ?? null,
                  })
                }
              >
                <ArrowUpIcon aria-hidden="true" />
              </Step>
              <Step
                label={`Move down: ${item.text}`}
                isOff={
                  at === items.length - 1 || items[at + 1]?.isNow !== item.isNow
                }
                onClick={() =>
                  void chat.arrange({
                    kind: "move",
                    id: item.id,
                    before: items[at + 2]?.id ?? null,
                  })
                }
              >
                <ArrowDownIcon aria-hidden="true" />
              </Step>
              <Step
                label={`Edit: ${item.text}`}
                onClick={() => void edit(item)}
              >
                <PencilIcon aria-hidden="true" />
              </Step>
              <Step
                label={`Remove: ${item.text}`}
                onClick={() => {
                  void chat.arrange({ kind: "remove", id: item.id })
                  toTheList()
                }}
              >
                <Trash2Icon aria-hidden="true" />
              </Step>
            </Row>
          )
        )}
        {outbox.map((one) => (
          <OnItsWay key={one.id} one={one} chat={chat} />
        ))}
      </ol>
      {problem !== null && (
        <p role="alert" className="rounded-lg bg-warn-wash px-3 py-2 text-ui">
          {problem}
        </p>
      )}
    </section>
  )
}

function Row({
  id,
  text,
  isFaint = false,
  children,
}: {
  id: string
  text: string
  isFaint?: boolean
  children: React.ReactNode
}) {
  return (
    <li
      data-message={id}
      className="flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded-lg border bg-raised py-1 pr-1 pl-3"
    >
      <p
        className={cn(
          "line-clamp-3 min-w-48 flex-1 py-1 text-ui break-words whitespace-pre-wrap",
          isFaint && "text-muted-foreground"
        )}
      >
        {text}
      </p>
      <div className="ml-auto flex items-center">{children}</div>
    </li>
  )
}

/** One that the server has not confirmed. */
function OnItsWay({ one, chat }: { one: Pending; chat: Link }) {
  return (
    <Row id={one.id} text={one.text} isFaint>
      {one.problem === undefined ? (
        <span role="status" className="px-1.5 text-xs text-muted-foreground">
          Sending
        </span>
      ) : (
        <>
          <span role="alert" className="px-1.5 text-xs">
            {one.problem}
          </span>
          <Button
            variant="outline"
            size="sm"
            className="touch-target"
            onClick={() => void chat.sendAgain(one.id)}
          >
            Try again
          </Button>
          <Step
            label={`Remove: ${one.text}`}
            onClick={() => void chat.drop(one.id)}
          >
            <Trash2Icon aria-hidden="true" />
          </Step>
        </>
      )}
    </Row>
  )
}

function Step({
  label,
  isOff = false,
  onClick,
  children,
}: {
  label: string
  isOff?: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      className="touch-target aria-disabled:opacity-40"
      // It keeps the focus at the end of the list, where a disabled one would lose it.
      aria-disabled={isOff}
      onClick={() => {
        if (!isOff) onClick()
      }}
    >
      {children}
    </Button>
  )
}

function Editor({
  editing,
  onChange,
  onSave,
  onKeep,
}: {
  editing: Editing
  onChange: (editing: Editing) => void
  onSave: () => void
  onKeep: () => void
}) {
  const box = React.useRef<HTMLTextAreaElement>(null)
  React.useEffect(() => {
    const { current } = box
    current?.focus()
    current?.setSelectionRange(current.value.length, current.value.length)
  }, [])
  const isEmpty = editing.text.trim() === ""
  return (
    <li className="flex flex-col gap-1.5 rounded-lg border border-ring bg-card p-1.5">
      <Textarea
        ref={box}
        aria-label="Edit the message"
        value={editing.text}
        maxLength={LONGEST_MESSAGE}
        rows={1}
        className="max-h-32 min-h-9 resize-none border-0 bg-transparent px-1.5 py-1 shadow-none focus-visible:border-0 focus-visible:ring-0"
        onChange={({ target }) => onChange({ ...editing, text: target.value })}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return
          if (event.key === "Escape") {
            // Here it ends the edit, and neither the answer nor the panel.
            event.stopPropagation()
            event.nativeEvent.stopImmediatePropagation()
            onKeep()
          } else if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault()
            if (!isEmpty) onSave()
          }
        }}
      />
      <div className="flex justify-end gap-1.5">
        <Button
          variant="ghost"
          size="sm"
          className="touch-target"
          onClick={onKeep}
        >
          Cancel
        </Button>
        <Button
          size="sm"
          className="touch-target"
          disabled={isEmpty}
          onClick={onSave}
        >
          Save
        </Button>
      </div>
    </li>
  )
}
