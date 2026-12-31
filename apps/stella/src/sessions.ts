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
  CodingList,
  CodingRead,
  CodingSession,
} from "@ktrader/agent/sessions"

import type { Checkouts } from "./checkout"
import type { Command } from "./command"
import type { GitHub } from "./github"
import { introduction } from "./prompt"
import type { Secrets } from "./secrets"
import type { Saved, Store } from "./store"
import type { RunTurn, Turn } from "./turn"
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
  /** `stella`, behind the words that make it another user. */
  stella: readonly string[]
  overlayOf: (effort: NonNullable<Saved["effort"]>) => string
  atOnce: number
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
    message: string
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

/** Entries in one answer. */
const MOST_ENTRIES = 200
/** Letters that can wait for one turn. */
const MOST_WAITING = 200_000
const DAY_MS = 24 * 60 * 60_000
/** A pull request that nobody touched for this long is not looked at any more. */
const WATCH_MS = 14 * DAY_MS
const KEEP_CHECKOUT_MS = 3 * DAY_MS
const LETTERS_OF_TITLE = 40

export function openSessions(tools: Tools): Sessions {
  const { store, checkouts, github, secrets, now } = tools
  /** The turns of this moment. Null while the checkout is made. */
  const running = new Map<string, Turn | null>()

  const need = (id: string): Saved => {
    const session = store.get(id)
    if (session === null)
      throw new Refusal(404, `There is no session with the id ${id}.`)
    return session
  }
  const change = (id: string, to: Partial<Saved>): Saved =>
    store.save({ ...need(id), updatedTs: now(), ...to })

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
    if ([...next, text].join("").length > MOST_WAITING)
      throw new Refusal(413, "Too much waits for this session already.")
    store.log(id, { kind: "asked", text })
    return change(id, {
      state: "queued",
      problem: null,
      next: [...next, text],
      queuedTs: state === "queued" ? queuedTs : now(),
    })
  }

  function fill(): void {
    if (lacks().length > 0) return
    const waiting = store
      .all()
      .filter(({ id, state }) => state === "queued" && !running.has(id))
      .sort((a, b) => a.queuedTs - b.queuedTs)
    for (const { id } of waiting.slice(
      0,
      Math.max(0, tools.atOnce - running.size)
    )) {
      running.set(id, null)
      change(id, { state: "working", turns: need(id).turns + 1 })
      void work(id)
        .catch((error: unknown) => {
          tools.report(`session ${id}`, error)
          fail(id, error instanceof Error ? error.message : String(error))
        })
        .finally(() => {
          running.delete(id)
          fill()
        })
    }
  }

  function fail(id: string, problem: string): void {
    if (need(id).state !== "working") return
    store.log(id, { kind: "problem", text: problem })
    change(id, { state: "failed", problem })
    tellParent(id)
  }

  async function work(id: string): Promise<void> {
    await checkouts.prepare(need(id))
    const session = need(id)
    // Stopped while the checkout was made.
    if (session.state !== "working") return

    /** Messages that went into the running turn and did not reach the model yet. */
    const given = session.next.length
    const turn = tools.runTurn(
      {
        command: tools.stella,
        cwd: checkouts.folder(id),
        env: tools.envOf(session),
        model: session.model,
        overlay: session.effort && tools.overlayOf(session.effort),
        resume: session.stella,
        prompt:
          given === 0
            ? null
            : `${session.stella === null ? introduction(session) : ""}${session.next.join("\n\n")}`,
      },
      {
        onRead: (stella) => {
          change(id, { stella, next: need(id).next.slice(given) })
        },
        onSteered: () => {
          change(id, { next: need(id).next.slice(1) })
        },
        onEntry: (entry) => {
          store.log(id, entry)
        },
        onCost: (usd) => {
          change(id, { costUsd: need(id).costUsd + usd })
        },
      }
    )
    running.set(id, turn)
    const { ok, problem } = await turn.ended
    if (need(id).state !== "working") return
    if (!ok) {
      fail(id, problem ?? "Stella gave no reason.")
      return
    }
    // A message that came too late for this turn starts the next one.
    if (need(id).next.length > 0) {
      change(id, { state: "queued", queuedTs: now() })
      return
    }
    change(id, { state: "done", problem: null, isWatched: true, seen: null })
    await look(id)
    const { isWatched, seen, told } = need(id)
    // Nothing will wake it by itself: nothing is watched, or it left things as it was told they are.
    if (!isWatched || seen === told) tellParent(id)
  }

  /** What came of a session, for the one that started it. */
  function tellParent(id: string): void {
    const { parent, title, state, problem, branch, pull } = need(id)
    if (parent === null || store.get(parent) === null) return
    const last = store
      .entries(id)
      .findLast(({ kind }) => kind === "said")?.text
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

  /** Looks at the pull request of a session that rests, and wakes it when there is news. */
  async function look(id: string): Promise<void> {
    if (!github.isSignedIn()) return
    const { pull, key, news, isOver } = await lookAt(github, need(id), now())
    const session = need(id)
    if (session.state !== "done") return
    // Checks are added one after the other. What was the same twice has settled.
    const isSettled = session.seen === key
    const isIdle = now() - session.updatedTs > WATCH_MS
    store.save({
      ...session,
      pull: pull ?? session.pull,
      seen: key,
      isWatched: !(isIdle || (isOver && (isSettled || pull === null))),
    })
    if (news === null || !isSettled || session.told === key) return
    change(id, { told: key })
    queue(id, news)
    fill()
  }

  async function send(id: string, text: string): Promise<Saved> {
    const session = need(id)
    if (session.state !== "working") {
      const queued = queue(id, text)
      fill()
      return need(queued.id)
    }
    // It goes into the running turn. When that is over already, `work` begins the next one with it.
    store.log(id, { kind: "asked", text })
    change(id, { next: [...session.next, text] })
    const stella = running.get(id)?.stella()
    if (stella) {
      const [file = "stella", ...before] = tools.stella
      await tools
        .run(file, [...before, "whistle", "--session", stella, "--", text], {
          cwd: checkouts.folder(id),
          env: tools.envOf(session),
          timeoutMs: 15_000,
        })
        .catch((error: unknown) => {
          tools.report(`a message into the turn of ${id}`, error)
        })
    }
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
      const entries = store.entries(id).slice(after, after + MOST_ENTRIES)
      return { session: shown(need(id)), entries, next: after + entries.length }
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
        pull: null,
        stella: null,
        next: [],
        queuedTs: at,
        isWatched: false,
        seen: null,
        told: null,
      })
      queue(id, prompt)
      fill()
      return shown(need(id))
    },
    send: async (id, text) => shown(await send(id, text)),
    stop(id) {
      const { state } = need(id)
      if (state === "queued" || state === "working")
        change(id, { state: "stopped", next: [] })
      else change(id, { isWatched: false })
      running.get(id)?.stop()
      return shown(need(id))
    },
    goOn() {
      for (const { id, state } of store.all())
        // An empty `next` lets Stella go on in the middle of the turn.
        if (state === "working") change(id, { state: "queued" })
      fill()
    },
    async watch() {
      // The keys may have come in the meantime.
      fill()
      for (const { id, state, isWatched } of store.all()) {
        if (state !== "done" || !isWatched) continue
        await look(id).catch((error: unknown) => {
          tools.report(`looking at the pull request of ${id}`, error)
        })
        const session = need(id)
        if (session.state === "done" && !session.isWatched) tellParent(id)
      }
    },
    async tidy() {
      for (const { id, state, updatedTs } of store.all())
        if (
          state !== "working" &&
          state !== "queued" &&
          now() - updatedTs > KEEP_CHECKOUT_MS
        )
          await checkouts.remove(id)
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
  pull,
})
