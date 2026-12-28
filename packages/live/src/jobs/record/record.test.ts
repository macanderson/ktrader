import type { DocumentStore } from "@ktrader/db"
import { memoryStore } from "@ktrader/db"
import { describe, expect, it } from "vitest"

import type { Clock } from "../../clock"
import { blobLike } from "../testing/market"
import type { ShiftPlan } from "./plan"
import { runRecord } from "./record"
import type { RecordOptions, RunningShift, ShiftEnd } from "./record"
import { NO_SECOND_COPY } from "./second"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const NOON = Date.UTC(2027, 0, 5, 12, 5)
const LIMIT = 800 * SECOND

/** A clock whose timers fire when it is moved past them. */
function stepClock(start: number): Clock & { pass(ms: number): void } {
  let now = start
  let timers: { at: number; run: () => void }[] = []
  return {
    now: () => now,
    every: () => () => undefined,
    after(ms, run) {
      const timer = { at: now + ms, run }
      timers.push(timer)
      return () => {
        timers = timers.filter((one) => one !== timer)
      }
    },
    pass(ms) {
      now += ms
      const due = timers.filter(({ at }) => at <= now)
      timers = timers.filter(({ at }) => at > now)
      for (const { run } of due) run()
    },
  }
}

const END: ShiftEnd = {
  shift: "20270105T120500000Zabcd",
  startedTs: NOON,
  endedTs: NOON + 11 * MINUTE,
  streams: {
    KXBTC15M: { parts: 45, lines: 9_000 },
    INDEX: { parts: 45, lines: 2_640 },
    SPOT: { parts: 45, lines: 30_000 },
  },
  unwritten: 0,
  complete: true,
  problems: [],
}

interface Stage {
  options: RecordOptions
  clock: ReturnType<typeof stepClock>
  plans: ShiftPlan[]
  ended: string[]
  /** Lets the shift end by itself. */
  finish: (end?: Partial<ShiftEnd>) => void
}

function stage(
  change: Partial<RecordOptions> = {},
  store: DocumentStore = blobLike()
): Stage {
  const clock = stepClock(NOON)
  const plans: ShiftPlan[] = []
  const ended: string[] = []
  let settle: (end: ShiftEnd) => void = () => undefined
  const done = new Promise<ShiftEnd>((resolve) => {
    settle = resolve
  })
  const shift: RunningShift = {
    id: END.shift,
    done,
    end() {
      ended.push("asked to end")
      settle({ ...END, endedTs: clock.now() })
      return done
    },
  }
  return {
    clock,
    plans,
    ended,
    finish: (end = {}) => settle({ ...END, ...end }),
    options: {
      store,
      clock,
      deadline: NOON + LIMIT,
      keyProblem: null,
      forbidden: null,
      settingsProblems: [],
      minutes: 11,
      latestEndMs: 8 * MINUTE,
      oneCopyWhy: null,
      open(plan) {
        plans.push(plan)
        return shift
      },
      ...change,
    },
  }
}

describe("the record job", () => {
  it("runs one shift to its end and answers with counts", async () => {
    const { options, clock, plans, finish } = stage()
    const running = runRecord(options)
    clock.pass(11 * MINUTE)
    finish()
    clock.pass(900)
    expect(await running).toEqual({
      job: "record",
      startedTs: NOON,
      tookMs: 11 * MINUTE + 900,
      missing: [],
      did: {
        shift: END.shift,
        notStarted: null,
        recordedMs: 11 * MINUTE,
        minutes: 11,
        shiftsAtOnce: 3,
        streams: 3,
        parts: 135,
        lines: 41_640,
        unwritten: 0,
        complete: true,
        secondCopy: true,
        problems: [],
      },
      left: null,
    })
    expect(plans).toEqual([
      { endTs: NOON + 11 * MINUTE, lastWriteTs: NOON + LIMIT - 5 * SECOND },
    ])
  })

  it("does nothing without a Blob store, and says what to connect", async () => {
    const { options, plans } = stage({}, memoryStore())
    const report = await runRecord(options)
    expect(plans).toEqual([])
    expect(report.missing).toEqual(["file_storage"])
    expect(report.did).toMatchObject({ shift: null, parts: 0, lines: 0 })
    expect(report.left).toBe(
      "Nothing is recorded: the Blob store is not connected, so a shift has nowhere to keep its parts. Connect a private Blob store to the project on Vercel and deploy again."
    )
    expect(report.did.notStarted).toBe(report.left)
  })

  it("does nothing without a key, and says which settings are missing", async () => {
    const { options, plans } = stage({
      keyProblem: "There is no API key.",
    })
    const report = await runRecord(options)
    expect(plans).toEqual([])
    expect(report.missing).toEqual([])
    expect(report.left).toBe(
      "Nothing is recorded: Kalshi's order books need a key. There is no API key. Set KALSHI_API_KEY_ID and KALSHI_PRIVATE_KEY to a read-only key and deploy again."
    )
  })

  it("does nothing while a setting names an exchange that must never be recorded", async () => {
    const { options, plans } = stage({
      forbidden:
        "RECORDER_FAMILIES names coinbase, which must never be recorded. Remove it.",
    })
    const report = await runRecord(options)
    expect(plans).toEqual([])
    expect(report.left).toBe(
      "Nothing is recorded. RECORDER_FAMILIES names coinbase, which must never be recorded. Remove it."
    )
  })

  it("does not start a shift it could not finish", async () => {
    const { options, plans } = stage({ deadline: NOON + 60 * SECOND })
    const report = await runRecord(options)
    expect(plans).toEqual([])
    expect(report.left).toMatch(/too short for a shift/)
  })

  it("says so when the shift cannot start", async () => {
    const { options } = stage({
      open() {
        throw new Error("Prices from gemini must never be recorded")
      },
    })
    const report = await runRecord(options)
    expect(report.did.shift).toBeNull()
    expect(report.left).toBe(
      "The shift could not start. Prices from gemini must never be recorded."
    )
  })

  it("passes on what went wrong, and says when there is one copy only", async () => {
    const { options, clock, finish } = stage({
      oneCopyWhy: NO_SECOND_COPY,
      settingsProblems: ['RECORDER_VERIFY_SECONDS is "often".'],
    })
    const running = runRecord(options)
    clock.pass(11 * MINUTE)
    finish({
      unwritten: 120,
      complete: false,
      problems: ["Kalshi refused the connection."],
    })
    const report = await running
    expect(report.did).toMatchObject({
      complete: false,
      unwritten: 120,
      secondCopy: false,
      problems: [
        'RECORDER_VERIFY_SECONDS is "often".',
        NO_SECOND_COPY,
        "Kalshi refused the connection.",
      ],
    })
    expect(report.left).toBe(
      "120 lines did not reach the store. The other shifts have that time, or the packed hour marks it as a gap."
    )
  })

  it("answers before the function is cut off, even when the shift does not end", async () => {
    const { options, clock } = stage()
    const running = runRecord(options)
    clock.pass(LIMIT - 3 * SECOND)
    const report = await running
    expect(report.tookMs).toBe(LIMIT - 3 * SECOND)
    expect(report.did).toMatchObject({
      shift: END.shift,
      complete: false,
      recordedMs: LIMIT - 3 * SECOND,
    })
    expect(report.left).toBe(
      "The shift did not finish writing its last parts. What it had stored is kept, and the other shifts have the rest."
    )
  })

  it("ends the shift when the caller goes away", async () => {
    const controller = new AbortController()
    const { options, clock, ended } = stage({ signal: controller.signal })
    const running = runRecord(options)
    clock.pass(2 * MINUTE)
    controller.abort()
    const report = await running
    expect(ended).toEqual(["asked to end"])
    expect(report.did.recordedMs).toBe(2 * MINUTE)
  })
})
