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
import { bench, market, OPEN, OWNER, ruleWith } from "./testing/bench"

const owner = { userId: "owner", role: "owner" } as const
const DAY = 86_400_000
const TICKER = "TEST-1"
const TAKE = ruleWith()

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

describe("a bot that has lost its books, with a signal log of many lines", () => {
  /** A desk whose log has 2,100 lines and whose books are gone. */
  async function desk() {
    const one = bench()
    let head: SignalHead = NO_SIGNALS
    const entries = Array.from({ length: 2_100 }, () => {
      const line: SignalLine = {
        kind: "stop",
        ts: OPEN,
        runId: "run-1",
        reason: "drawdown",
        note: "",
      }
      const entry = chainSignal(head, line)
      head = { seq: entry.seq, hash: entry.hash }
      return entry
    })
    await appendSignals(one.store, OWNER, entries)
    return { one, entries }
  }

  it("goes on after its last line, and leaves a checkpoint", async () => {
    const { one, entries } = await desk()
    const trader = one.trader("a")
    one.list(market())
    one.quote(TICKER, 48, 50)
    await one.arm(TAKE)
    await one.run(8_000)
    const lines = await one.signals()
    expect(lines.slice(0, 2_100)).toEqual(entries)
    expect(lines.slice(2_100).map(({ line }) => line.kind)).toEqual([
      "run",
      "signal",
      "fill",
      "order",
    ])
    expect(await one.checkLog(trader)).toMatchObject({
      ok: true,
      checkpoint: 2_000,
      head: { seq: 2_104 },
      notes: [],
    })
  })

  it("does not put a broken log aside while it is being checked", async () => {
    const { one } = await desk()
    const trader = one.trader("a")
    one.list(market())
    one.quote(TICKER, 48, 50)
    // The check waits for this file, which ends with the checkpoint.
    let answer = (): void => undefined
    const waits = new Promise<void>((done) => {
      answer = done
    })
    const read = one.store.read.bind(one.store)
    one.store.read = async (name) => {
      if (trader.isHolding && name.endsWith("/0000001801.jsonl")) await waits
      return read(name)
    }
    await one.arm(TAKE)
    await one.run(8_000)
    const last = "bot/owner/signals/0000002001.jsonl"
    const text = new TextDecoder().decode((await read(last))?.body)
    await one.store.write(last, text.split("\n").slice(0, 50).join("\n"))
    const isAside = async (): Promise<boolean> =>
      (await one.store.list("bot/owner/", null)).documents.some(({ name }) =>
        name.includes("/signals-")
      )
    one.quote(TICKER, 49, 51)
    while (trader.state?.signalBreak === null) await one.run(500)
    await one.run(3_000)
    expect(await isAside()).toBe(false)
    answer()
    await one.run(3_000)
    expect(await isAside()).toBe(true)
    expect(await one.checkLog(trader)).toMatchObject({ ok: true })
  })
})
