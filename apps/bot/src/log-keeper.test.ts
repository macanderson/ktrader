import type { SignalHead, SignalLine } from "@ktrader/core"
import {
  appendSignals,
  chainSignal,
  checkSignalLog,
  type DocumentStore,
  type LogKept,
  memoryStore,
  NO_SIGNALS,
  readSignals,
  SignalWorkStopped,
} from "@ktrader/db"
import { describe, expect, it } from "vitest"

import { LogKeeper } from "./log-keeper"

const owner = { userId: "owner", role: "owner" } as const
const DAY = 86_400_000

const headAt = (seq: number): SignalHead => ({ seq, hash: "a".repeat(64) })

const FINE: LogKept = {
  check: {
    ok: true,
    count: 1,
    head: headAt(1),
    at: null,
    problem: null,
    checkpoint: null,
    notes: [],
  },
  joined: [],
  problems: [],
}

/** A keeper whose work is only written down. */
function keeper(answer: () => Promise<LogKept> = () => Promise.resolve(FINE)) {
  const begun: number[] = []
  const said: string[] = []
  const one = new LogKeeper({
    store: memoryStore(),
    owner,
    mayWork: () => true,
    say: (level, message) => {
      said.push(`${level}: ${message}`)
    },
    keep: (_store, _owner, head) => {
      begun.push(head.seq)
      return answer()
    },
  })
  return { one, begun, said }
}

describe("the keeper of the signal log", () => {
  it("begins every ten files, once a day, and with a new log", async () => {
    const { one, begun } = keeper()
    const look = async (seq: number, ts: number): Promise<void> => {
      one.look(headAt(seq), ts)
      await one.done()
    }
    await look(1_999, 0)
    expect(begun).toEqual([])
    await look(2_500, 0)
    await look(2_500, 1_000)
    await look(4_499, DAY - 1)
    expect(begun).toEqual([2_500])
    await look(4_500, DAY - 1)
    expect(begun).toEqual([2_500, 4_500])
    // A quiet bot: a month can end without a new line.
    await look(4_500, 2 * DAY)
    expect(begun).toEqual([2_500, 4_500, 4_500])
    // The old log was put aside.
    await look(2_100, 2 * DAY)
    expect(begun).toEqual([2_500, 4_500, 4_500, 2_100])
  })

  it("does one thing at a time", async () => {
    let end = (): void => undefined
    const { one, begun } = keeper(
      () =>
        new Promise((done) => {
          end = () => {
            done(FINE)
          }
        })
    )
    one.look(headAt(2_000), 0)
    expect(one.isWorking).toBe(true)
    one.look(headAt(9_000), 0)
    expect(begun).toEqual([2_000])
    end()
    await one.done()
    expect(one.isWorking).toBe(false)
  })

  it("says what it found and did", async () => {
    const { one, said } = keeper(() =>
      Promise.resolve({
        check: {
          ...FINE.check,
          ok: false,
          problem: "Line 7 was changed after it was written.",
          notes: ["A note."],
        },
        joined: [{ name: "x", month: "2026-11", from: 1, to: 400 }],
        problems: ["A problem."],
      })
    )
    one.look(headAt(2_000), 0)
    await one.done()
    expect(said).toEqual([
      "warn: The signal log does not add up. Line 7 was changed after it was written.",
      "warn: A note.",
      "warn: A problem.",
      "info: The lines 1 to 400 of the signal log, from 2026-11, are now in one file. No line was changed.",
    ])
  })

  it("says that the store did not answer, and nothing when it was told to stop", async () => {
    const down = keeper(() => Promise.reject(new Error("No answer")))
    down.one.look(headAt(2_000), 0)
    await down.one.done()
    expect(down.said).toEqual([
      "warn: The signal log could not be checked. Trading goes on, and it is tried again within a day. No answer.",
    ])
    const stopped = keeper(() => Promise.reject(new SignalWorkStopped()))
    stopped.one.look(headAt(2_000), 0)
    await stopped.one.done()
    expect(stopped.said).toEqual([])
  })

  it("leaves checkpoints and month's files behind, and every line", async () => {
    const store: DocumentStore = memoryStore()
    const now = Date.parse("2027-02-03T00:00:00Z")
    let head: SignalHead = NO_SIGNALS
    const entries = Array.from({ length: 10_050 }, (_, n) => {
      const line: SignalLine = {
        kind: "stop",
        // The first 1,000 lines are from January.
        ts: n < 1_000 ? now - 20 * DAY : now,
        runId: "run-1",
        reason: "drawdown",
        note: "",
      }
      const entry = chainSignal(head, line)
      head = { seq: entry.seq, hash: entry.hash }
      return entry
    })
    await appendSignals(store, owner, entries)
    const one = new LogKeeper({
      store,
      owner,
      mayWork: () => true,
      say: () => undefined,
    })
    one.look(head, now)
    await one.done()
    const { documents } = await store.list("bot/owner/signals/")
    expect(documents.map(({ name }) => name)).toContain(
      "bot/owner/signals/months/2027-01-0000000001-0000001000.jsonl.gz"
    )
    expect(await checkSignalLog(store, owner, head)).toMatchObject({
      ok: true,
      checkpoint: 10_000,
    })
    expect(await readSignals(store, owner)).toEqual(entries)
  })
})
