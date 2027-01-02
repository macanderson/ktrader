"use client"

/**
 * What lies over the conversation in the drawer: the list of sessions, or one coding session. The
 * conversation stays mounted below it. An answer goes on by itself, so another conversation can be
 * opened at any time but one: while a message is on its way, this page alone knows of it.
 */
import { Button } from "@ktrader/ui/components/button"
import { ListIcon } from "lucide-react"
import * as React from "react"

import { CodingView } from "@/components/agent/sessions/coding"
import { StatusDot } from "@/components/agent/sessions/dot"
import { SessionList } from "@/components/agent/sessions/list"
import { createSessionStore } from "@/lib/agent/session-store"
import type { BranchPoint } from "@/lib/agent/sessions"
import {
  changeSession,
  problemOf,
  readChat,
  readSessions,
} from "@/lib/agent/sessions-client"
import {
  historyOf,
  isAnswering,
  isSending,
  type Thread,
  threadOf,
} from "@/lib/agent/thread"
import { pageSeen } from "@/lib/poll"

/** While the list is open, and while only the dot on its button shows something of it. */
const LIST_EVERY_MS = 5_000
const DOT_EVERY_MS = 30_000
const EARLIER_TURNS = 30
/** As many as the server takes of a conversation that only this tab has. */
const MOST_KEPT = 400
const ON_ITS_WAY = "Your message is still on its way. Try again in a moment."

type Place = { at: "chat" } | { at: "list" } | { at: "coding"; id: string }

export function useSessionDrawer({
  thread,
  show,
  startNew,
}: {
  thread: Thread
  show: (thread: Thread) => void
  startNew: () => void
}) {
  const isBusy = isAnswering(thread)
  const [place, setPlace] = React.useState<Place>({ at: "chat" })
  const [opening, setOpening] = React.useState<string | null>(null)
  const [problem, setProblem] = React.useState<string | null>(null)
  const [store] = React.useState(() =>
    createSessionStore({
      read: readSessions,
      storage: () => localStorage,
      seen: pageSeen,
    })
  )
  const state = React.useSyncExternalStore(
    store.subscribe,
    store.get,
    store.get
  )
  const isList = place.at === "list"
  const isCovered = place.at !== "chat"
  const button = React.useRef<HTMLButtonElement>(null)
  const wasCovered = React.useRef(false)
  React.useEffect(() => {
    // The button that closed the list is gone, and the keyboard goes on where it opened.
    if (wasCovered.current && !isCovered) button.current?.focus()
    wasCovered.current = isCovered
  }, [isCovered])
  React.useEffect(
    () => store.start(isList ? LIST_EVERY_MS : DOT_EVERY_MS),
    [store, isList]
  )
  // The dot of this conversation, when its answer begins and ends.
  React.useEffect(() => store.again(), [store, isBusy])

  // A conversation from before the server kept them is in this tab alone. Now it is in the list too.
  const first = React.useRef(thread)
  const kept = React.useRef<Promise<unknown>>(Promise.resolve())
  React.useEffect(() => {
    const { id, items, place } = first.current
    if (place || !items.some(({ kind }) => kind === "user")) return
    const said = historyOf(first.current, MOST_KEPT)
    kept.current = changeSession({ do: "keep", id, said }).then(store.again)
  }, [store])

  // What the page shows when an answer of the server arrives, which can be later than the question.
  const now = React.useRef(thread)
  React.useEffect(() => {
    now.current = thread
  })
  const asked = React.useRef(0)
  /** Loads a conversation and shows it, unless something else was chosen meanwhile. */
  async function open(id: string, turns?: number): Promise<string | null> {
    const mine = ++asked.current
    setOpening(id)
    const reply = await readChat(id, turns)
    if (mine !== asked.current) return null
    setOpening(null)
    if (!reply.ok) return problemOf(reply)
    if (isSending(now.current)) return ON_ITS_WAY
    show(threadOf(reply.value))
    return null
  }
  /** Whatever is being loaded is not wanted any more. */
  const leave = (): void => {
    asked.current++
    setOpening(null)
  }
  const openFromList = async (id: string): Promise<void> => {
    if (id === thread.id) {
      leave()
      setProblem(null)
      return setPlace({ at: "chat" })
    }
    const before = asked.current + 1
    const why = await open(id)
    if (before !== asked.current) return
    setProblem(why)
    if (why === null) setPlace({ at: "chat" })
  }

  return {
    /** Whether something lies over the conversation. */
    isCovered,
    isOpening: opening !== null,
    /** Why a branch or older messages did not come. Said in the conversation. */
    problem: place.at === "chat" ? problem : null,
    openChat: async (id: string) => setProblem(await open(id)),
    /** A message goes out here, so nothing else comes in its place. */
    leave,
    showEarlier: async () =>
      setProblem(
        await open(
          thread.id,
          thread.items.filter(({ kind }) => kind === "user").length +
            EARLIER_TURNS
        )
      ),
    async branch(after: BranchPoint): Promise<void> {
      const to = crypto.randomUUID()
      const mine = ++asked.current
      setOpening(to)
      await kept.current
      const reply = await changeSession({
        do: "branch",
        id: thread.id,
        to,
        after,
      })
      store.again()
      // Something else was chosen meanwhile. The branch is in the list.
      if (mine !== asked.current) return
      setOpening(null)
      setProblem(reply.ok ? await open(to) : problemOf(reply))
    },
    button: (
      <Button
        ref={button}
        variant="ghost"
        size="icon"
        aria-label="Sessions"
        className="relative touch-target"
        onClick={() => {
          setProblem(null)
          setPlace({ at: "list" })
        }}
      >
        <ListIcon aria-hidden="true" />
        {state.shown?.groups.some(({ states }) => states.waiting > 0) && (
          <StatusDot
            status="waiting"
            isNamed
            className="absolute top-[calc(50%-0.75rem)] left-[calc(50%+0.375rem)] size-2 ring-2"
          />
        )}
      </Button>
    ),
    cover: isList ? (
      <SessionList
        store={store}
        state={state}
        openId={thread.id}
        opening={opening}
        openProblem={problem}
        actions={{
          onBack() {
            leave()
            setPlace({ at: "chat" })
          },
          onNew() {
            leave()
            if (isSending(thread)) return setProblem(ON_ITS_WAY)
            startNew()
            setPlace({ at: "chat" })
          },
          onOpen(row) {
            if (row.kind === "chat") return void openFromList(row.id)
            leave()
            setPlace({ at: "coding", id: row.id })
          },
          onDeleted(row) {
            if (row.kind === "chat" && row.id === thread.id) startNew()
          },
        }}
      />
    ) : place.at === "coding" ? (
      <CodingView
        key={place.id}
        id={place.id}
        onBack={() => setPlace({ at: "list" })}
        onDeleted={() => setPlace({ at: "list" })}
      />
    ) : null,
  }
}
