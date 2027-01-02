"use client"

/** One coding session: what it was asked, said and did, how it stands, and a box to write to it. */
import type { CodingEntry } from "@ktrader/agent/sessions"
import { Button } from "@ktrader/ui/components/button"
import { Skeleton } from "@ktrader/ui/components/skeleton"
import { Textarea } from "@ktrader/ui/components/textarea"
import {
  ArrowLeftIcon,
  ArrowUpIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  SquareIcon,
} from "lucide-react"
import * as React from "react"

import { StatusDot } from "@/components/agent/sessions/dot"
import { SessionMenu } from "@/components/agent/sessions/menu"
import { pullWords, SessionMeta } from "@/components/agent/sessions/meta"
import type { CodingShown } from "@/lib/agent/sessions"
import {
  changeSession,
  problemOf,
  readCodingSession,
} from "@/lib/agent/sessions-client"
import { createPoll, pageSeen } from "@/lib/poll"

const EVERY_MS = 5_000
/** So close to the end, the newest entry stays in view. */
const NEAR_PX = 60

/** The session with everything that was loaded of it, and what came since. */
function useCoding(id: string) {
  const [shown, setShown] = React.useState<CodingShown | null>(null)
  const [problem, setProblem] = React.useState<string | null>(null)
  const next = React.useRef<number | null>(null)
  const [again, setAgain] = React.useState<() => void>(() => () => undefined)
  React.useEffect(() => {
    const poll = createPoll({
      ask: () =>
        readCodingSession(
          id,
          next.current === null ? null : { after: next.current }
        ),
      everyMs: EVERY_MS,
      ...pageSeen,
    })
    const forget = poll.subscribe(() => {
      const { value, problem: why } = poll.get()
      setProblem(why)
      if (why !== null || value === null) return
      const isFirst = next.current === null
      // An answer that was asked for before another one arrived brings nothing new.
      const isNewer = isFirst || value.next > (next.current ?? 0)
      next.current = Math.max(value.next, next.current ?? 0)
      setShown((before) =>
        before === null || isFirst
          ? value
          : {
              ...value,
              from: before.from,
              entries: isNewer
                ? [...before.entries, ...value.entries]
                : before.entries,
            }
      )
    })
    setAgain(() => poll.again)
    const stop = poll.start()
    return () => {
      stop()
      forget()
      next.current = null
    }
  }, [id])
  async function loadOlder(): Promise<void> {
    if (shown === null) return
    const reply = await readCodingSession(id, { before: shown.from })
    setProblem(problemOf(reply))
    if (reply.ok)
      setShown((now) =>
        // Pressed twice, the same entries come twice.
        now?.from !== shown.from
          ? now
          : {
              ...now,
              from: reply.value.from,
              entries: [...reply.value.entries, ...now.entries],
            }
      )
  }
  return { shown, problem, setProblem, again, loadOlder }
}

export function CodingView({
  id,
  onBack,
  onDeleted,
}: {
  id: string
  onBack: () => void
  onDeleted: () => void
}) {
  const { shown, problem, setProblem, again, loadOlder } = useCoding(id)
  const back = React.useRef<HTMLButtonElement>(null)
  const end = React.useRef<HTMLDivElement>(null)
  React.useEffect(() => back.current?.focus(), [])
  const newest = shown?.next
  /** Whoever reads further up stays there when something new comes. */
  const isAtEnd = React.useRef(true)
  React.useEffect(() => {
    if (isAtEnd.current) end.current?.scrollIntoView({ block: "end" })
  }, [newest])
  const row = shown?.row
  const isWorking = row?.status === "working" || row?.status === "queued"
  return (
    <section
      aria-label="Coding session"
      className="absolute inset-0 flex flex-col bg-inherit"
    >
      <header className="flex shrink-0 items-start gap-2 border-b py-2 pr-14 pl-2 pointer-coarse:pt-1">
        <Button
          ref={back}
          variant="ghost"
          size="icon"
          aria-label="Back to the sessions"
          className="touch-target"
          onClick={onBack}
        >
          <ArrowLeftIcon aria-hidden="true" />
        </Button>
        <div className="grid min-w-0 flex-1 gap-0.5 py-1">
          {row ? (
            <>
              <h2 className="flex items-start gap-2 text-base leading-snug font-medium">
                <StatusDot status={row.status} className="mt-1.5" />
                <span className="line-clamp-2 min-w-0 break-words">
                  {row.title}
                </span>
              </h2>
              <SessionMeta row={row}>
                {row.coding?.pull && (
                  <a
                    href={row.coding.pull.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-foreground underline underline-offset-3 touch-target"
                  >
                    {pullWords(row.coding.pull)}
                    <ExternalLinkIcon aria-hidden="true" className="size-3" />
                    <span className="sr-only">, on GitHub</span>
                  </a>
                )}
              </SessionMeta>
              <p className="truncate text-xs text-muted-foreground">
                {row.coding?.repository}, {shown.branch}
              </p>
            </>
          ) : (
            <Skeleton className="h-5 w-3/5" />
          )}
        </div>
        {row && (
          <SessionMenu
            row={row}
            onProblem={setProblem}
            onChanged={again}
            onDeleted={onDeleted}
          />
        )}
      </header>
      <div
        role="log"
        aria-label="What the session was asked, said and did"
        aria-busy={shown === null && problem === null}
        tabIndex={0}
        onScroll={({ currentTarget: log }) => {
          isAtEnd.current =
            log.scrollHeight - log.scrollTop - log.clientHeight < NEAR_PX
        }}
        className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain p-4 outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset"
      >
        {shown === null && problem === null && (
          <div role="status" className="grid gap-3">
            <span className="sr-only">Loading the session</span>
            <Skeleton className="h-16 w-4/5 justify-self-end" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-2/3" />
          </div>
        )}
        {shown !== null && shown.from > 0 && (
          <Button
            variant="ghost"
            size="sm"
            className="self-center text-muted-foreground touch-target"
            onClick={() => void loadOlder()}
          >
            Show earlier
          </Button>
        )}
        {shown?.entries.map((entry, index) => (
          <Entry key={shown.from + index} entry={entry} />
        ))}
        {row?.status === "waiting" && row.note !== null && (
          <p className="rounded-lg border-l-3 border-warn bg-warn-wash px-3 py-2 text-ui whitespace-pre-wrap">
            <span className="mb-0.5 block font-medium">It asks you</span>
            {row.note}
          </p>
        )}
        {problem !== null && (
          <p role="alert" className="rounded-lg bg-warn-wash px-3 py-2 text-ui">
            {problem}
          </p>
        )}
        <div ref={end} />
      </div>
      {row && (
        <MessageBox
          isWorking={isWorking}
          onSend={async (text) => {
            const reply = await changeSession({ do: "send", id, text })
            setProblem(problemOf(reply))
            again()
            return reply.ok
          }}
          onStop={async () => {
            setProblem(problemOf(await changeSession({ do: "stop", id })))
            again()
          }}
        />
      )}
    </section>
  )
}

/** How much of a step a closed line shows. */
const firstLine = (text: string): string => text.split("\n", 1)[0] ?? ""
const LONG_STEP = 60

const Entry = React.memo(function Entry({ entry }: { entry: CodingEntry }) {
  const { kind, text } = entry
  switch (kind) {
    case "asked":
      return (
        <p className="max-w-[85%] self-end rounded-xl bg-muted px-3 py-2 break-words whitespace-pre-wrap">
          {text}
        </p>
      )
    case "said":
      return <p className="break-words whitespace-pre-wrap">{text}</p>
    case "problem":
      return (
        <p className="rounded-lg bg-warn-wash px-3 py-2 text-ui break-words whitespace-pre-wrap">
          {text}
        </p>
      )
    case "did": {
      const line = firstLine(text)
      if (line === text && text.length <= LONG_STEP)
        return (
          <p className="-my-1.5 pl-4.5 font-mono text-xs break-words text-muted-foreground">
            {text}
          </p>
        )
      return (
        <details className="group -my-1.5 text-xs text-muted-foreground">
          <summary className="flex cursor-pointer list-none items-center gap-1 rounded-md font-mono outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
            <ChevronRightIcon
              aria-hidden="true"
              className="size-3.5 shrink-0 group-open:rotate-90"
            />
            <span className="truncate">{line}</span>
          </summary>
          <pre className="mt-1 ml-4.5 rounded-md bg-muted px-2.5 py-2 break-words whitespace-pre-wrap text-foreground">
            {text}
          </pre>
        </details>
      )
    }
  }
})

/** A session that works reads a message at its next step, so it can be written to at any time. */
function MessageBox({
  isWorking,
  onSend,
  onStop,
}: {
  isWorking: boolean
  /** Whether it arrived. */
  onSend: (text: string) => Promise<boolean>
  onStop: () => Promise<void>
}) {
  const [draft, setDraft] = React.useState("")
  const [isBusy, setBusy] = React.useState(false)
  async function work(what: () => Promise<unknown>): Promise<void> {
    setBusy(true)
    await what()
    setBusy(false)
  }
  const send = (): void => {
    if (draft.trim() === "" || isBusy) return
    void work(async () => {
      if (await onSend(draft.trim())) setDraft("")
    })
  }
  return (
    <form
      className="border-t p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
      onSubmit={(event) => {
        event.preventDefault()
        send()
      }}
    >
      <div className="flex items-end gap-2 rounded-xl border border-input p-1.5 transition-colors has-[textarea:focus-visible]:border-ring has-[textarea:focus-visible]:ring-3 has-[textarea:focus-visible]:ring-ring/50 dark:bg-input/30">
        <Textarea
          aria-label="Message to the coding session"
          placeholder="Write to this session"
          value={draft}
          rows={1}
          className="max-h-40 min-h-9 resize-none border-0 bg-transparent px-1.5 py-1.5 shadow-none focus-visible:border-0 focus-visible:ring-0 dark:bg-transparent"
          onChange={({ target }) => setDraft(target.value)}
          onKeyDown={(event) => {
            if (
              event.key !== "Enter" ||
              event.shiftKey ||
              event.nativeEvent.isComposing
            )
              return
            event.preventDefault()
            send()
          }}
        />
        {isWorking && (
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label="Stop the session"
            className="touch-target"
            disabled={isBusy}
            onClick={() => void work(onStop)}
          >
            <SquareIcon aria-hidden="true" />
          </Button>
        )}
        <Button
          type="submit"
          size="icon"
          aria-label="Send"
          className="touch-target"
          disabled={isBusy || draft.trim() === ""}
        >
          <ArrowUpIcon aria-hidden="true" />
        </Button>
      </div>
    </form>
  )
}
