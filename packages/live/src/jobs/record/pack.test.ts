import type { DocumentStore } from "@ktrader/db"
import { memoryStore } from "@ktrader/db"
import { describe, expect, it } from "vitest"

import type { Clock } from "../../clock"
import { KALSHI_LEASE, takeLease } from "../lease"
import { blobLike } from "../testing/market"
import { runPack } from "./pack"
import type {
  NightlySummary,
  PackedHour,
  PackOptions,
  PackSummary,
} from "./pack"
import { NO_SECOND_COPY } from "./second"

const SECOND = 1_000
const MINUTE = 60 * SECOND
/** Ten past six in the morning (UTC), when the nightly check is due. */
const NOW = Date.UTC(2027, 0, 6, 6, 10)
const LIMIT = 800 * SECOND
const PACK_AFTER = 9.5 * MINUTE

function clockAt(start: number): Clock & { pass(ms: number): void } {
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

const hour = (
  stream: string,
  change: Partial<PackedHour> = {}
): PackedHour => ({
  stream,
  hour: "2027-01-06T05",
  shifts: 12,
  lines: 4_000,
  bytes: 90_000,
  gaps: 0,
  copies: { primary: true, second: true },
  ...change,
})

const SUMMARY: PackSummary = {
  hasSecondCopy: true,
  packed: [hour("KXBTC15M"), hour("INDEX"), hour("SPOT", { gaps: 2 })],
  removedParts: 540,
  lateParts: 0,
  badParts: 0,
  // The hour that is being recorded always waits.
  waiting: ["INDEX 2027-01-06T06", "KXBTC15M 2027-01-06T06"],
  problems: [],
}

const NIGHTLY: NightlySummary = {
  day: "2027-01-05",
  ran: true,
  line: "ktrader recorder 2027-01-05: complete. 192 files for 8 streams, two copies each.",
  posted: true,
  why: null,
}

interface Stage {
  options: PackOptions
  clock: ReturnType<typeof clockAt>
  calls: string[]
  second: DocumentStore
}

function stage(
  change: Partial<PackOptions> = {},
  store: DocumentStore = blobLike()
): Stage {
  const clock = clockAt(NOW)
  const calls: string[] = []
  const second = blobLike()
  return {
    clock,
    calls,
    second,
    options: {
      store,
      clock,
      deadline: NOW + LIMIT,
      second,
      oneCopyWhy: null,
      packAfterMs: PACK_AFTER,
      pack(input) {
        calls.push(
          `pack until ${(input.deadline - NOW) / SECOND} s, second ${input.second ? "yes" : "no"}`
        )
        expect(input.primary).toBe(store)
        return Promise.resolve(SUMMARY)
      },
      async nightly(input) {
        calls.push(`nightly, waiting ${input.waiting.length}`)
        const giveBack = await input.turn()
        calls.push(giveBack ? "has the turn" : "no turn")
        await giveBack?.()
        return NIGHTLY
      },
      ...change,
    },
  }
}

describe("the pack job", () => {
  it("packs what is ready, then runs the nightly check, and answers with counts", async () => {
    const { options, calls, clock } = stage()
    const running = runPack(options)
    clock.pass(0)
    const report = await running
    expect(report).toEqual({
      job: "pack",
      startedTs: NOW,
      tookMs: 0,
      missing: [],
      did: {
        packed: SUMMARY.packed,
        withGaps: 1,
        removedParts: 540,
        lateParts: 0,
        badParts: 0,
        overdue: [],
        secondCopy: true,
        nightly: NIGHTLY,
        problems: [],
      },
      left: null,
    })
    // The packer may not begin an hour in the last three minutes.
    expect(calls).toEqual([
      "pack until 620 s, second yes",
      "nightly, waiting 2",
      "has the turn",
    ])
    // The turn at Kalshi's bulk allowance was given back.
    expect(
      await takeLease(options.store, KALSHI_LEASE, NOW, NOW + MINUTE)
    ).not.toBeNull()
  })

  it("does nothing without a Blob store, and says what to connect", async () => {
    const { options, calls } = stage({}, memoryStore())
    const report = await runPack(options)
    expect(calls).toEqual([])
    expect(report.missing).toEqual(["file_storage"])
    expect(report.left).toBe(
      "Nothing is packed: the Blob store is not connected, so there are no parts to join. Connect a private Blob store to the project on Vercel and deploy again."
    )
  })

  it("packs with one copy when there is no second store, and says so plainly", async () => {
    const { options, calls } = stage({
      second: null,
      oneCopyWhy: NO_SECOND_COPY,
      pack(input) {
        calls.push(`second ${input.second ? "yes" : "no"}`)
        return Promise.resolve({
          ...SUMMARY,
          hasSecondCopy: false,
          packed: [
            hour("KXBTC15M", { copies: { primary: true, second: false } }),
          ],
        })
      },
    })
    const report = await runPack(options)
    expect(calls[0]).toBe("second no")
    expect(report.did.secondCopy).toBe(false)
    expect(report.did.problems).toEqual([NO_SECOND_COPY])
    // One copy that read back right is all there can be.
    expect(report.left).toBeNull()
  })

  it("says what is overdue and what did not read back, and passes the packer's problems on", async () => {
    const problem =
      "The second copy of KXBTC15M 2027-01-06T05 could not be written: the store cannot be reached. The parts are kept until it is."
    const { options } = stage({
      pack: () =>
        Promise.resolve({
          ...SUMMARY,
          packed: [
            hour("KXBTC15M", { copies: { primary: true, second: false } }),
          ],
          removedParts: 0,
          waiting: [
            "INDEX 2027-01-06T04",
            "INDEX 2027-01-06T05",
            "INDEX 2027-01-06T06",
          ],
          problems: [problem],
        }),
    })
    const report = await runPack(options)
    expect(report.did.overdue).toEqual([
      "INDEX 2027-01-06T04",
      "INDEX 2027-01-06T05",
    ])
    expect(report.did.problems).toEqual([problem])
    expect(report.left).toBe(
      "2 hours are not packed yet. Their parts are kept and the next run tries again."
    )

    const copies = stage({
      pack: () =>
        Promise.resolve({
          ...SUMMARY,
          packed: [
            hour("KXBTC15M", { copies: { primary: true, second: false } }),
          ],
        }),
    })
    expect((await runPack(copies.options)).left).toBe(
      "Not every copy read back right. The parts of those hours are kept and the next run checks again."
    )
  })

  it("does not count an hour as overdue before its time", async () => {
    const waiting = ["SPOT 2027-01-06T05"]
    const early = stage({
      pack: () => Promise.resolve({ ...SUMMARY, waiting }),
    })
    // 06:09:29, half a minute too early for the hour that ended at six.
    early.clock.pass(-31 * SECOND)
    early.options.deadline = early.clock.now() + LIMIT
    expect((await runPack(early.options)).did.overdue).toEqual([])
    const due = stage({ pack: () => Promise.resolve({ ...SUMMARY, waiting }) })
    expect((await runPack(due.options)).did.overdue).toEqual(waiting)
  })

  it("says so when the packer stops, and deletes nothing itself", async () => {
    const store = blobLike()
    await store.write("recordings/parts/INDEX/x", "a part")
    const { options, calls } = stage(
      {
        pack: () => Promise.reject(new Error("The store cannot be listed")),
      },
      store
    )
    const report = await runPack(options)
    expect(report.did.problems).toEqual([
      "The packer stopped. The store cannot be listed.",
    ])
    expect(report.left).toBe(
      "The hours that are ready were not packed. Their parts are kept and the next run tries again."
    )
    expect(calls).toEqual([])
    expect(await store.read("recordings/parts/INDEX/x")).not.toBeNull()
  })

  /** Lets the clock run until the job answers. */
  async function answer({ options, clock }: Stage): Promise<number> {
    const took: number[] = []
    const running = runPack(options).then(({ tookMs }) => {
      took.push(tookMs)
      return tookMs
    })
    for (;;) {
      await new Promise((resolve) => setImmediate(resolve))
      if (took.length > 0) return running
      clock.pass(5 * SECOND)
    }
  }

  it("lets the nightly check wait for its turn while another job reads Kalshi in bulk", async () => {
    const one = stage()
    const { store } = one.options
    await takeLease(store, KALSHI_LEASE, NOW, NOW + 4 * MINUTE)
    await answer(one)
    expect(one.calls.at(-1)).toBe("has the turn")
  })

  it("waits for that as long as the run has time for the check afterwards", async () => {
    const one = stage()
    const { store } = one.options
    // A day of charts takes another job that long while Kalshi refuses most requests.
    await takeLease(store, KALSHI_LEASE, NOW, NOW + 8 * MINUTE)
    await answer(one)
    expect(one.calls.at(-1)).toBe("has the turn")
  })

  it("keeps the place of the nightly check for the next run when its turn does not come", async () => {
    const one = stage()
    const { options, clock, calls } = one
    const { store } = options
    await takeLease(store, KALSHI_LEASE, NOW, NOW + 20 * MINUTE)
    // It has to have five minutes left when its turn comes.
    options.deadline = NOW + 7 * MINUTE
    expect(await answer(one)).toBeLessThanOrEqual(2 * MINUTE + 5 * SECOND)
    expect(calls.at(-1)).toBe("no turn")

    // Half an hour later another job came, and it has waited ever since.
    const place = { name: "archive", forMs: 60 * MINUTE }
    const at = NOW + 30 * MINUTE
    const learning = { name: "learning", forMs: 90 * SECOND }
    const held = await takeLease(store, KALSHI_LEASE, at, at + MINUTE, learning)
    expect(await takeLease(store, KALSHI_LEASE, at, at, place)).toBeNull()
    await held?.release()
    // The next run is an hour later, and it packs for longer before it comes to the check.
    clock.pass(NOW + 68 * MINUTE - clock.now())
    options.deadline = clock.now() + LIMIT
    expect(await answer(one)).toBe(0)
    expect(calls.at(-1)).toBe("has the turn")
  })

  it("does not start the nightly check with less than five minutes left", async () => {
    const { options, calls, clock } = stage({
      pack: () => {
        clock.pass(LIMIT - 4 * MINUTE)
        return Promise.resolve(SUMMARY)
      },
    })
    const report = await runPack(options)
    expect(calls).toEqual([])
    expect(report.did.nightly).toEqual({
      day: "",
      ran: false,
      line: null,
      posted: null,
      why: "There was too little time left for the nightly check. The next run looks again.",
    })
  })

  it("stops the nightly check before the function is cut off", async () => {
    const { options, clock } = stage({
      nightly: ({ signal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => {
            reject(new Error("This operation was aborted"))
          })
        }),
    })
    const running = runPack(options)
    await Promise.resolve()
    clock.pass(LIMIT - 20 * SECOND)
    const report = await running
    expect(report.tookMs).toBe(LIMIT - 20 * SECOND)
    expect(report.did.nightly).toBeNull()
    expect(report.did.problems).toEqual([
      "The nightly check ran out of time. The next run starts it again.",
    ])
  })

  it("says why the nightly check stopped", async () => {
    const { options } = stage({
      nightly: () => Promise.reject(new Error("Kalshi answered 503")),
    })
    expect((await runPack(options)).did.problems).toEqual([
      "The nightly check stopped. Kalshi answered 503. The next run starts it again.",
    ])
  })

  it("keeps a long list of problems short", async () => {
    const { options } = stage({
      pack: () =>
        Promise.resolve({
          ...SUMMARY,
          problems: Array.from({ length: 50 }, (_, i) => `Problem ${i}.`),
        }),
    })
    expect((await runPack(options)).did.problems).toHaveLength(20)
  })
})
