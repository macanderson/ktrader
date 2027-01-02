"use client"

/**
 * What lies over the conversation in the drawer: the list of sessions, or one coding session. The
 * conversation stays mounted below it, so an answer that is being written goes on.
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
import { historyOf, type Thread, threadOf } from "@/lib/agent/thread"
import { pageSeen } from "@/lib/poll"

/** While the list is open, and while only the dot on its button shows something of it. */
const LIST_EVERY_MS = 5_000
const DOT_EVERY_MS = 30_000
/** How often an answer that another window writes is read again. */
const ELSEWHERE_EVERY_MS = 4_000
const EARLIER_TURNS = 30
/** As many as the server takes of a conversation that only this tab has. */
const MOST_KEPT = 400

type Place = { at: "chat" } | { at: "list" } | { at: "coding"; id: string }

export function useSessionDrawer({
  thread,
  isBusy,
  show,
  startNew,
}: {
  thread: Thread
  /** An answer is being written here. Another conversation would break it off. */
  isBusy: boolean
  show: (thread: Thread) => void
  startNew: () => void
}) {
  const [place, setPlace] = React.useState<Place>({ at: "chat" })
  const [opening, setOpening] = React.useState<string | null>(null)
  const [problem, setProblem] = React.useState<string | null>(null)
  /** The conversation whose answer another window writes. */
  const [elsewhere, setElsewhere] = React.useState<string | null>(null)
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
    const { id, items } = first.current
    if (!items.some((item) => item.kind === "user" && item.turn === undefined))
      return
    const said = historyOf(first.current, MOST_KEPT)
    kept.current = changeSession({ do: "keep", id, said }).then(store.again)
  }, [store])

  async function open(id: string, turns?: number): Promise<string | null> {
    setOpening(id)
    const reply = await readChat(id, turns)
    setOpening(null)
    if (!reply.ok) return problemOf(reply)
    show(threadOf(reply.value))
    setElsewhere(reply.value.isWorking ? id : null)
    return null
  }
  const openFromList = async (id: string): Promise<void> => {
    if (id !== thread.id && isBusy)
      return setProblem(
        "The agent is still answering in the open conversation. Wait for the end, or stop it first."
      )
    const why = id === thread.id && isBusy ? null : await open(id)
    setProblem(why)
    if (why === null) setPlace({ at: "chat" })
  }

  const isElsewhere = elsewhere !== null && elsewhere === thread.id && !isBusy
  const showNow = React.useRef(show)
  React.useEffect(() => {
    showNow.current = show
  })
  React.useEffect(() => {
    if (!isElsewhere || elsewhere === null) return
    const timer = setInterval(() => {
      if (!pageSeen.isSeen()) return
      void readChat(elsewhere).then((reply) => {
        if (!reply.ok) return
        showNow.current(threadOf(reply.value))
        if (!reply.value.isWorking) setElsewhere(null)
      })
    }, ELSEWHERE_EVERY_MS)
    return () => clearInterval(timer)
  }, [isElsewhere, elsewhere])

  return {
    /** Whether something lies over the conversation. */
    isCovered,
    isElsewhere,
    isOpening: opening !== null,
    /** Why a branch or older messages did not come. Said in the conversation. */
    problem: place.at === "chat" ? problem : null,
    /** Once what only this tab had is on the server. Never rejects. */
    whenKept: () => kept.current,
    openChat: async (id: string) => setProblem(await open(id)),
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
      setOpening(to)
      await kept.current
      const reply = await changeSession({
        do: "branch",
        id: thread.id,
        to,
        after,
      })
      setProblem(reply.ok ? await open(to) : problemOf(reply))
      setOpening(null)
      store.again()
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
          onBack: () => setPlace({ at: "chat" }),
          onNew() {
            if (isBusy)
              return setProblem(
                "The agent is still answering. Wait for the end, or stop it first."
              )
            startNew()
            setPlace({ at: "chat" })
          },
          onOpen(row) {
            if (row.kind === "coding") setPlace({ at: "coding", id: row.id })
            else void openFromList(row.id)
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
