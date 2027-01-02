/**
 * What is kept of each session, on the disk that outlives the machine:
 *
 *   <dir>/sessions/<id>/session.json   how it stands
 *   <dir>/sessions/<id>/log.jsonl      what was asked, said and done, one entry a line
 *
 * One process writes here, so what it holds in memory is the truth.
 */
import {
  appendFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import path from "node:path"

import type { CodingEntry, CodingSession } from "@ktrader/agent/sessions"

import type { Message } from "./messages"

export interface Saved extends CodingSession {
  version: 1
  /** The branch it starts from. Null for the default branch. */
  base: string | null
  /** The conversation's name at Stella. Null until the model answered once. */
  stella: string | null
  /** Messages for the turn that runs or comes next. Emptied when the model has read them. */
  next: Message[]
  /** Since when it waits for a place. */
  queuedTs: number
  /** Whether CI and deploys of its pull request are looked at. */
  isWatched: boolean
  /** How CI and the deploys stood at the last look, and what Stella was last told of them. */
  seen: string | null
  told: string | null
  /** Whether the session that started it knows how it ended. */
  isReported: boolean
  /** The most that one answer counted: `cost.ts`. Not there before the first one. */
  dearestUsd?: number
}

export interface Store {
  all(): Saved[]
  get(id: string): Saved | null
  /** Changes a session, or adds one, and writes it down. */
  save(session: Saved): Saved
  log(id: string, ...entries: CodingEntry[]): void
  entries(id: string): readonly CodingEntry[]
  /** Forgets a session and its log. */
  remove(id: string): void
}

/** The most that is kept of one entry. Stella's own memory has the whole. */
const MOST_LETTERS = 20_000

export function openStore(dir: string): Store {
  const root = path.join(dir, "sessions")
  mkdirSync(root, { recursive: true })
  const file = (id: string, name: string): string => path.join(root, id, name)
  const sessions = new Map<string, Saved>()
  const logs = new Map<string, CodingEntry[]>()

  for (const id of readdirSync(root)) {
    try {
      const saved = {
        // Sessions from before this was written down.
        isCostReported: true,
        question: null,
        ...(JSON.parse(
          readFileSync(file(id, "session.json"), "utf8")
        ) as Partial<Saved>),
      } as Saved
      sessions.set(id, saved)
    } catch {
      // The machine stopped before the session was written down for the first time.
    }
  }

  return {
    all: () => [...sessions.values()],
    get: (id) => sessions.get(id) ?? null,
    save(session) {
      mkdirSync(path.join(root, session.id), { recursive: true })
      const next = file(session.id, "session.json.next")
      writeFileSync(next, JSON.stringify(session))
      renameSync(next, file(session.id, "session.json"))
      sessions.set(session.id, session)
      return session
    },
    log(id, ...entries) {
      const kept = entries.map(({ kind, text }) => ({
        kind,
        text: text.slice(0, MOST_LETTERS),
      }))
      appendFileSync(
        file(id, "log.jsonl"),
        kept.map((entry) => `${JSON.stringify(entry)}\n`).join("")
      )
      logs.get(id)?.push(...kept)
    },
    entries(id) {
      const known = logs.get(id)
      if (known) return known
      const read = readLog(file(id, "log.jsonl"))
      logs.set(id, read)
      return read
    },
    remove(id) {
      rmSync(path.join(root, id), { recursive: true, force: true })
      sessions.delete(id)
      logs.delete(id)
    },
  }
}

function readLog(name: string): CodingEntry[] {
  let text: string
  try {
    text = readFileSync(name, "utf8")
  } catch {
    return []
  }
  return text.split("\n").flatMap((line) => {
    try {
      return line === "" ? [] : [JSON.parse(line) as CodingEntry]
    } catch {
      // Half a line, from a machine that stopped while it wrote.
      return []
    }
  })
}
