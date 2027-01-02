/** Stella's server for a test: coding sessions in this process, with the abilities of `apps/stella`. */
import type {
  CodingEntry,
  CodingServer,
  CodingSession,
} from "@ktrader/agent/sessions"
import { StellaError } from "@ktrader/agent/stella"

import { NOW } from "./tools"

export const codingSession = (
  more: Partial<CodingSession> = {}
): CodingSession => ({
  id: "code1",
  title: "Fix the footer",
  repository: "macanderson/ktrader",
  branch: "stella/fix-the-footer-code1",
  state: "done",
  problem: null,
  model: "anthropic/some-model",
  effort: "medium",
  parent: null,
  createdTs: NOW,
  updatedTs: NOW,
  turns: 1,
  costUsd: 0.25,
  isCostReported: true,
  question: null,
  pull: null,
  ...more,
})

export function testCoding(
  sessions: CodingSession[],
  {
    entries = [],
    isOld = false,
  }: {
    entries?: CodingEntry[]
    /** A server from before 2 January 2027: no `remove`, and no reading from the end. */
    isOld?: boolean
  } = {}
) {
  const calls: string[] = []
  const at = (id: string): number => {
    const index = sessions.findIndex((one) => one.id === id)
    if (index === -1)
      throw new StellaError(`There is no session with the id ${id}.`, 404)
    return index
  }
  const change = (id: string, more: Partial<CodingSession>) => {
    const index = at(id)
    const session = { ...codingSession(), ...sessions[index], ...more }
    sessions[index] = session
    return session
  }
  const server: CodingServer = {
    list: async () => ({
      sessions: await Promise.resolve([...sessions]),
      lacks: [],
    }),
    read: async (id, after, tail) => {
      calls.push(`read ${id}`)
      await Promise.resolve()
      const session = sessions[at(id)] ?? codingSession()
      if (tail && !isOld) {
        const end = Math.min(tail.before ?? entries.length, entries.length)
        const from = Math.max(0, end - tail.last)
        return { session, entries: entries.slice(from, end), from, next: end }
      }
      const some = entries.slice(after, after + 2)
      return { session, entries: some, next: after + some.length }
    },
    start: () => Promise.reject(new Error("No test starts one here.")),
    send: async (id, text) => {
      calls.push(`send ${id} ${text}`)
      return Promise.resolve(change(id, { state: "working", question: null }))
    },
    stop: async (id) => {
      calls.push(`stop ${id}`)
      return Promise.resolve(change(id, { state: "stopped" }))
    },
    remove: async (id) => {
      if (isOld) throw new StellaError("There is no such address.", 404)
      calls.push(`remove ${id}`)
      sessions.splice(at(id), 1)
      return Promise.resolve({})
    },
  }
  return { server, sessions, calls }
}
