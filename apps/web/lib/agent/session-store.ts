/**
 * The list of sessions while the drawer is open: it asks again every few seconds, keeps what "Read
 * more" brought, and remembers how the owner looks at it. It stops with the drawer, and waits while
 * the tab is hidden.
 */
import { createPoll, type Heard, type Poll } from "../poll"

import {
  parseView,
  refreshed,
  rowsShown,
  SESSION_VIEW,
  sessionsQuery,
  type SessionView,
  withMore,
} from "./session-view"
import type { SessionsShown } from "./sessions"
import { problemOf } from "./sessions-client"

export interface SessionListState {
  view: SessionView
  isArchivedShown: boolean
  /** Null until the server has answered for the first time. */
  shown: SessionsShown | null
  /** When `shown` arrived: what "today" means for the times on its rows. */
  readAt: number
  /** Why it could not be read again, or why "Read more" brought nothing. */
  problem: string | null
  /** What is shown belongs to another choice, and the answer is on its way. */
  isChanging: boolean
  /** The group whose next rows are on their way. */
  loading: string | null
}

export function createSessionStore({
  read,
  storage,
  seen,
}: {
  read: (query: URLSearchParams) => Promise<Heard<SessionsShown>>
  storage: () => Pick<Storage, "getItem" | "setItem">
  seen: Pick<Parameters<typeof createPoll>[0], "isSeen" | "onSeen">
}) {
  const remembered = (): string | null => {
    try {
      return storage().getItem(SESSION_VIEW)
    } catch {
      return null
    }
  }
  let state: SessionListState = {
    view: parseView(remembered()),
    isArchivedShown: false,
    shown: null,
    readAt: 0,
    problem: null,
    isChanging: false,
    loading: null,
  }
  /** Null while the server decides how many rows a group begins with. */
  let rows: Record<string, number> | null = null
  let poll: Poll<SessionsShown> | null = null
  /** How many times the list is being asked for right now. */
  let asking = 0
  const readList = async () => {
    asking++
    try {
      return await read(query())
    } finally {
      asking--
    }
  }
  const listeners = new Set<() => void>()
  const set = (next: Partial<SessionListState>): void => {
    state = { ...state, ...next }
    for (const listener of listeners) listener()
  }
  const query = (more?: { group: string; cursor: string }) =>
    sessionsQuery(state.view, state.isArchivedShown, rows, more)

  function setView(view: SessionView): void {
    try {
      storage().setItem(SESSION_VIEW, JSON.stringify(view))
    } catch {
      // The browser keeps nothing. The choice then lasts as long as the page.
    }
    set({ view, isChanging: true })
    poll?.again()
  }

  return {
    get: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    /** Begins to ask. Returns what ends it. */
    start(everyMs: number): () => void {
      const mine = createPoll({ ask: readList, everyMs, ...seen })
      poll = mine
      const forget = mine.subscribe(() => {
        const { value, problem } = mine.get()
        if (problem !== null || value === null)
          return set({ problem, isChanging: false })
        set({
          shown: refreshed(state.isChanging ? null : state.shown, value),
          readAt: Date.now(),
          problem: null,
          isChanging: false,
        })
      })
      const stop = mine.start()
      return () => {
        stop()
        forget()
      }
    },
    again: () => poll?.again(),

    /** What is listed and how it is grouped. */
    choose(next: Partial<Pick<SessionView, "by" | "kind">>): void {
      rows = null
      setView({ ...state.view, ...next })
    },
    showArchived(isArchivedShown: boolean): void {
      set({ isArchivedShown })
      poll?.again()
    },
    /** Opens or closes a group. */
    toggle(group: string): void {
      const { shown, view } = state
      if (shown === null) return
      const held = shown.groups.find(({ id }) => id === group)
      const isOpen = (held?.rows.length ?? 0) === 0
      const open = { ...view.open, [group]: isOpen }
      rows = rowsShown(shown, { ...view, open })
      setView({ ...view, open })
      // It closes at once. What it holds when it opens comes from the server.
      if (!isOpen)
        set({
          shown: {
            ...shown,
            groups: shown.groups.map((one) =>
              one.id === group ? { ...one, rows: [], next: null } : one
            ),
          },
        })
    },
    /** The next ten rows of a group. */
    async more(group: string): Promise<void> {
      const cursor = state.shown?.groups.find(({ id }) => id === group)?.next
      if (!cursor || state.loading !== null) return
      set({ loading: group })
      const { view, isArchivedShown } = state
      const reply = await read(query({ group, cursor }))
      // They belong to another choice than the one that is shown now.
      const isSame =
        state.view === view && state.isArchivedShown === isArchivedShown
      if (!isSame || state.shown === null) return set({ loading: null })
      if (!reply.ok) return set({ loading: null, problem: problemOf(reply) })
      const shown = withMore(state.shown, reply.value)
      rows = rowsShown(shown, state.view)
      set({ shown, loading: null, problem: null })
      // An answer that is on its way holds fewer rows, and would take these away again.
      if (asking > 0) poll?.again()
    },
  }
}
export type SessionStore = ReturnType<typeof createSessionStore>
