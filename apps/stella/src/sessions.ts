/**
 * All coding sessions: starts them, gives each a place when one is free, passes messages on,
 * wakes them when CI or a deploy ends, and lets every turn go on that the end of the machine
 * or of this program cut off.
 *
 * How a session moves:
 *
 *   start, message, news -> queued -> working -> done | failed | stopped -> queued -> ...
 */
import type {
  CodingAsked,
  CodingEntry,
  CodingList,
  CodingRead,
  CodingSession,
} from "@ktrader/agent/sessions"

import type { Checkouts } from "./checkout"
import type { Command } from "./command"
import type { GitHub } from "./github"
import { messageOf, newPlace, openMessages, type Place } from "./messages"
import type { Secrets } from "./secrets"
import type { Saved, Store } from "./store"
import type { RunTurn } from "./turn"
import { lookAt } from "./watch"

export interface Tools {
  store: Store
  checkouts: Checkouts
  github: Pick<GitHub, "get" | "isSignedIn">
  secrets: () => Secrets
  /** The environment of everything that runs in a session. */
  envOf: (session: Saved) => NodeJS.ProcessEnv
  /** Runs as the user of the sessions. */
  run: Command
  runTurn: RunTurn
  /** How `runTurn` starts `stella`: behind the words that make it another user. `run` adds them itself. */
  stella: readonly string[]
  overlayOf: (effort: NonNullable<Saved["effort"]>) => string
  atOnce: number
  /** How long one turn may run. */
  turnLimitMs: number
  /** Where the owner puts the keys. */
  parameters: string
  now: () => number
  newId: () => string
  report: (what: string, error: unknown) => void
}

/** A request that cannot be met, in words for whoever asked. */
export class Refusal extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** A code for a program that reads it. */
    readonly reason?: string
  ) {
    super(message)
  }
}

export interface Sessions {
  list(): CodingList
  read(id: string, after: number): CodingRead
  start(asked: CodingAsked, parent: string | null): CodingSession
  send(id: string, text: string): Promise<CodingSession>
  stop(id: string): CodingSession
  /** Lets everything go on that was cut off. Once, at the start. */
  goOn(): void
  /** Looks at every open pull request. Every minute. */
  watch(): Promise<void>
  /** Deletes the checkouts that nobody has used for a while. */
  tidy(): Promise<void>
}

/** Entries in one answer, and their letters. The agent of the web app cuts off what is longer. */
const MOST_ENTRIES = 200
const MOST_LETTERS = 30_000
/** Letters that can wait for one turn. */
const MOST_WAITING = 200_000
const DAY_MS = 24 * 60 * 60_000
/** A pull request that nobody touched for this long is not looked at any more. */
const WATCH_MS = 14 * DAY_MS
/** The longer a session rests, the longer the pause between two looks: GitHub counts requests. */
const PART_OF_REST = 1 / 20
const LONGEST_PAUSE_MS = 15 * 60_000
const KEEP_CHECKOUT_MS = 3 * DAY_MS
const LETTERS_OF_TITLE = 40

export function openSessions(tools: Tools): Sessions {
  const { store, checkouts, github, secrets, now } = tools
  /** The sessions that work at this moment. */
  const running = new Map<string, Place>()
  /** Checkouts that are being deleted. */
  const removing = new Map<string, Promise<void>>()
  /** When the pull request of a session was looked at. */
  const looked = new Map<string, number>()

  /** An error here, such as a full disk, must not end the server and with it every turn. */
  const guard = (what: string, work: () => void): void => {
    try {
      work()
    } catch (error) {
      tools.report(what, error)
    }
  }

  const need = (id: string): Saved => {
    const session = store.get(id)
    if (session === null)
      throw new Refusal(404, `There is no session with the id ${id}.`)
    return session
  }
  const change = (id: string, to: Partial<Saved>): Saved =>
    store.save({ ...need(id), updatedTs: now(), ...to })

  const messages = openMessages({ tools, need, change, guard })

  const lacks = (): string[] => [
    ...(Object.keys(secrets().models).length === 0
      ? [
          `A key of a model provider. Put it into the parameter ${tools.parameters}/ANTHROPIC_API_KEY.`,
        ]
      : []),
    ...(github.isSignedIn()
      ? []
      : [
          `A sign-in to GitHub. Put the app's number and its key into the parameters ${tools.parameters}/GITHUB_APP_ID and GITHUB_APP_KEY, and install the app on the repositories.`,
        ]),
  ]

  /** Hands a message to a session that rests or waits. */
  function queue(id: string, text: string): Saved {
    const { state, next, queuedTs } = need(id)
    if (
      next.reduce((sum, one) => sum + one.text.length, text.length) >
      MOST_WAITING
    )
      throw new Refusal(413, "Too much waits for this session already.")
    store.log(id, { kind: "asked", text })
    return change(id, {
      state: "queued",
      problem: null,
      next: [...next, messageOf(text)],
      queuedTs: state === "queued" ? queuedTs : now(),
      isReported: false,
    })
  }

  function fill(): void {
    if (lacks().length > 0) return
    const waiting = store
      .all()
      .filter(({ id, state }) => state === "queued" && !running.has(id))
      .sort((a, b) => a.queuedTs - b.queuedTs)
    for (const { id, turns } of waiting.slice(
      0,
      Math.max(0, tools.atOnce - running.size)
    )) {
      const place = newPlace()
      running.set(id, place)
      void work(id, place)
        .catch((error: unknown) => {
          tools.report(`session ${id}`, error)
          guard(`session ${id}`, () => {
            fail(id, error instanceof Error ? error.message : String(error))
          })
          // It could not even begin. `watch` tries again in a minute, not this at once and for ever.
          return need(id).turns === turns
        })
        .then((isStuck) => {
          running.delete(id)
          if (!isStuck) guard("the next session", fill)
        })
    }
  }

  function fail(id: string, problem: string): void {
    if (need(id).state !== "working") return
    store.log(id, { kind: "problem", text: problem })
    change(id, { state: "failed", problem })
    tellParent(id)
  }

  async function work(id: string, place: Place): Promise<void> {
    change(id, { state: "working", turns: need(id).turns + 1 })
    await removing.get(id)
    await checkouts.prepare(need(id))
    // Stopped while the checkout was made.
    if (need(id).state !== "working") return

    let end = await messages.turnOf(id, place, true)
    if (end.isPartway && need(id).state === "working")
      end = await messages.turnOf(id, place, false)
    if (need(id).state !== "working") return
    if (!end.ok) {
      fail(id, end.problem ?? "Stella gave no reason.")
      return
    }
    // A message that came too late for this turn starts the next one.
    if (need(id).next.length > 0) {
      change(id, { state: "queued", queuedTs: now() })
      return
    }
    change(id, { state: "done", problem: null, isWatched: true, seen: null })
    await look(id)
  }

  /** What came of a session, for the one that started it. */
  function tellParent(id: string): void {
    const session = need(id)
    const { parent, title, state, problem, branch, pull, isReported } = session
    if (isReported || parent === null || store.get(parent) === null) return
    store.save({ ...session, isReported: true })
    const last = store.entries(id).findLast(({ kind }) => kind === "said")?.text
    void send(
      parent,
      [
        `The session ${id} that you started ("${title}") is ${state}.`,
        `Its branch is ${branch}.`,
        pull ? `Its pull request is ${pull.url} (${pull.state}).` : "",
        problem ?? "",
        last ? `Its last words:\n${last}` : "",
      ]
        .filter((line) => line !== "")
        .join("\n")
    ).catch((error: unknown) => {
      tools.report(`telling session ${parent}`, error)
    })
  }

  /**
   * Looks at the pull request of a session that rests. Wakes it when there is news, and tells
   * the one that started it once nothing more comes of it by itself.
   */
  async function look(id: string): Promise<void> {
    if (!github.isSignedIn()) return
    looked.set(id, now())
    const { pull, key, news, isOver } = await lookAt(github, need(id), now())
    const session = need(id)
    if (session.state !== "done") return
    // Checks are added one after the other. What was the same twice has settled.
    const isSettled = session.seen === key
    const isIdle = now() - session.updatedTs > WATCH_MS
    // Somebody can have ended the watch while GitHub was asked.
    const isWatched =
      session.isWatched && !(isIdle || (isOver && (isSettled || pull === null)))
    store.save({
      ...session,
      pull: pull ?? session.pull,
      seen: key,
      isWatched,
    })
    if (news !== null && isSettled && session.told !== key) {
      change(id, { told: key })
      queue(id, news)
      fill()
      return
    }
    // It left things as it was told they are, or nothing is watched.
    if (!isWatched || session.told === key) tellParent(id)
  }

  async function send(id: string, text: string): Promise<Saved> {
    const session = need(id)
    const place = running.get(id)
    if (session.state !== "working" || !place) {
      const queued = queue(id, text)
      fill()
      return need(queued.id)
    }
    // It goes into the running turn. When that is over already, `work` begins the next one with it.
    store.log(id, { kind: "asked", text })
    change(id, { next: [...session.next, messageOf(text)] })
    await messages.pass(id, place)
    return need(id)
  }

  return {
    list: () => ({
      sessions: store
        .all()
        .sort((a, b) => b.updatedTs - a.updatedTs)
        .map(shown),
      lacks: lacks(),
    }),
    read(id, after) {
      const entries: CodingEntry[] = []
      let letters = 0
      for (const entry of store
        .entries(id)
        .slice(after, after + MOST_ENTRIES)) {
        letters += entry.text.length
        if (letters > MOST_LETTERS && entries.length > 0) break
        entries.push(entry)
      }
      // `next` in front: whoever cuts a long answer off still has it.
      return { session: shown(need(id)), next: after + entries.length, entries }
    },
    start({ repository, prompt, title, model, effort, base }, parent) {
      const [missing] = lacks()
      if (missing) throw new Refusal(503, `The server still needs: ${missing}`)
      const id = tools.newId()
      const at = now()
      store.save({
        version: 1,
        id,
        title,
        repository,
        branch: `stella/${wordsOf(title)}-${id}`,
        base,
        state: "done",
        problem: null,
        model,
        effort,
        parent: parent !== null && store.get(parent) ? parent : null,
        createdTs: at,
        updatedTs: at,
        turns: 0,
        costUsd: 0,
        isCostReported: true,
        pull: null,
        stella: null,
        next: [],
        queuedTs: at,
        isWatched: false,
        seen: null,
        told: null,
        isReported: false,
      })
      queue(id, prompt)
      fill()
      return shown(need(id))
    },
    send: async (id, text) => shown(await send(id, text)),
    stop(id) {
      const { state, stella, next } = need(id)
      if (state === "queued" || state === "working")
        // Without its task a session would know nothing. So that stays until the model has read it.
        change(id, { state: "stopped", next: stella === null ? next : [] })
      else change(id, { isWatched: false })
      running.get(id)?.turn?.stop()
      return shown(need(id))
    },
    goOn() {
      for (const { id, state } of store.all())
        if (state === "working")
          guard(`session ${id}`, () => {
            change(id, { state: "queued" })
          })
      fill()
    },
    async watch() {
      // The keys may have come in the meantime.
      fill()
      for (const { id, state, isWatched, updatedTs } of store.all()) {
        if (state !== "done" || !isWatched) continue
        const pause = Math.min(
          (now() - updatedTs) * PART_OF_REST,
          LONGEST_PAUSE_MS
        )
        if (now() - (looked.get(id) ?? 0) < pause) continue
        await look(id).catch((error: unknown) => {
          tools.report(`looking at the pull request of ${id}`, error)
        })
      }
    },
    async tidy() {
      for (const { id } of store.all()) {
        // As it stands now: a message can have come while another checkout was deleted.
        const { state, updatedTs } = need(id)
        if (
          running.has(id) ||
          state === "working" ||
          state === "queued" ||
          now() - updatedTs <= KEEP_CHECKOUT_MS
        )
          continue
        const removal = checkouts.remove(id)
        // `work` waits for it, whatever comes of it.
        removing.set(
          id,
          removal.catch(() => undefined)
        )
        await removal.finally(() => removing.delete(id))
      }
    },
  }
}

const wordsOf = (title: string): string =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, LETTERS_OF_TITLE)
    .replace(/^-+|-+$/g, "") || "work"

const shown = ({
  id,
  title,
  repository,
  branch,
  state,
  problem,
  model,
  effort,
  parent,
  createdTs,
  updatedTs,
  turns,
  costUsd,
  isCostReported,
  pull,
}: Saved): CodingSession => ({
  id,
  title,
  repository,
  branch,
  state,
  problem,
  model,
  effort,
  parent,
  createdTs,
  updatedTs,
  turns,
  costUsd,
  isCostReported,
  pull,
})
