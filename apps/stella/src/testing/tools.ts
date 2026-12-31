/** Sessions for a test: turns that the test ends by hand, a GitHub that the test fills, a clock that the test moves. */
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

import type { CodingAsked } from "@ktrader/agent/sessions"

import { NO_SECRETS, type Secrets } from "../secrets"
import { openSessions, type Sessions } from "../sessions"
import { openStore } from "../store"
import type { TurnAsked, TurnEnd, TurnHeard } from "../turn"

export const ASKED: CodingAsked = {
  repository: "macanderson/ktrader",
  prompt: "Fix the clock.",
  title: "Fix the clock",
  model: "anthropic/newest",
  effort: "medium",
  base: null,
}

export const TURN_LIMIT_MS = 55 * 60_000

export interface RunningTurn {
  asked: TurnAsked
  heard: TurnHeard
  isStopped: boolean
  /** The model answers for the first time. */
  read(): void
  /** Ends it, and waits until the server has taken note. A turn that ends well was read. */
  end(how?: Partial<TurnEnd>): Promise<void>
}

export const settled = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 5))

export function openBench({
  dir = mkdtempSync(path.join(tmpdir(), "stella-")),
  atOnce = 2,
}: { dir?: string; atOnce?: number } = {}) {
  const turns: RunningTurn[] = []
  const commands: string[][] = []
  const problems: string[] = []
  const removed: string[] = []
  const clock = { ts: Date.UTC(2027, 0, 4) }
  const github = {
    isSignedIn: true,
    answers: new Map<string, unknown>(),
    /** Every address that it was asked for. */
    asked: [] as string[],
    /** What happens while it is asked. */
    meanwhile: (): void => undefined,
  }
  /** What a write to the disk does before it is done. */
  const disk = { write: (): void => undefined }
  /** What the deletion of a checkout waits for. */
  const removal = { until: Promise.resolve() }
  const store = openStore(dir)
  const keys: { now: Secrets } = {
    now: { ...NO_SECRETS, models: { ANTHROPIC_API_KEY: "key" } },
  }
  let ids = 0
  const sessions: Sessions = openSessions({
    store: {
      ...store,
      save: (session) => {
        disk.write()
        return store.save(session)
      },
      log: (...entry) => {
        disk.write()
        store.log(...entry)
      },
    },
    checkouts: {
      folder: (id) => `/trees/${id}`,
      prepare: () => Promise.resolve(),
      remove: (id) => {
        removed.push(id)
        return removal.until
      },
    },
    github: {
      isSignedIn: () => github.isSignedIn,
      get: async <T>(address: string) => {
        github.asked.push(address)
        await Promise.resolve()
        github.meanwhile()
        const answer = [...github.answers].find(([start]) =>
          address.startsWith(start)
        )?.[1]
        return (answer ?? null) as T | null
      },
    },
    secrets: () => keys.now,
    envOf: () => ({}),
    run: (file, args) => {
      commands.push([file, ...args])
      return Promise.resolve("")
    },
    runTurn: (asked, heard) => {
      let done: (end: TurnEnd) => void = () => undefined
      let isRead = false
      const stella = asked.resume ?? `ses-${turns.length + 1}`
      const turn: RunningTurn = {
        asked,
        heard,
        isStopped: false,
        read() {
          if (!isRead) heard.onRead(stella)
          isRead = true
        },
        async end(how) {
          if (how?.ok !== false) turn.read()
          done({ ok: true, problem: null, ...how })
          await settled()
        },
      }
      turns.push(turn)
      return {
        stella: () => stella,
        stop: () => {
          turn.isStopped = true
          done({ ok: false, problem: "terminated" })
        },
        ended: new Promise((resolve) => {
          done = resolve
        }),
      }
    },
    // With a user in front, so that a test sees when it is handed over twice.
    stella: ["as-another-user", "stella"],
    overlayOf: (effort) => `/etc/${effort}.toml`,
    atOnce,
    turnLimitMs: TURN_LIMIT_MS,
    parameters: "/ktrader/stella",
    now: () => clock.ts,
    newId: () => `id0${(ids += 1)}`,
    report: (what) => problems.push(what),
  })
  return {
    dir,
    sessions,
    turns,
    commands,
    problems,
    removed,
    clock,
    github,
    keys,
    disk,
    removal,
    stateOf: (id: string) => sessions.read(id, 0).session.state,
  }
}
