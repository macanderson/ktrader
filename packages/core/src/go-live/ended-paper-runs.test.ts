import { describe, expect, it } from "vitest"

import { CONTRACT, DOLLAR } from "../units"
import type { EndedPaperRun } from "./ended-paper-runs"
import { readEndedPaperRuns, withEnded } from "./ended-paper-runs"
import { countMarket, openPaperRecord, summaryOf } from "./paper-record"

const START = Date.UTC(2027, 0, 4, 17)
const HOUR = 3_600_000

/** A run that was judged once, after a single market. */
const judged = (openedTs: number) =>
  countMarket(openPaperRecord(openedTs), {
    ts: openedTs + HOUR,
    closeTs: openedTs + HOUR,
    orders: 1_000,
    qty: 100_000 * CONTRACT,
    pnl: 2_000 * DOLLAR,
  })

describe("the paper runs that are over", () => {
  it("keep their count and their verdicts, oldest first", () => {
    const first = judged(START)
    const { totals, fall, verdicts } = summaryOf(first)
    const one = withEnded([], first, START + 9 * HOUR)
    expect(one).toEqual([
      { openedTs: START, endedTs: START + 9 * HOUR, totals, fall, verdicts },
    ])
    expect(verdicts).toMatchObject([{ result: "passed", orders: 1_000 }])
    const both = withEnded(one, judged(START + 10 * HOUR), START + 20 * HOUR)
    expect(both.map(({ openedTs }) => openedTs)).toEqual([
      START,
      START + 10 * HOUR,
    ])
  })

  it("are none where nothing was counted", () => {
    const ended = withEnded([], judged(START), START + HOUR)
    // An account of no run, and a run that ends before its first result.
    expect(withEnded(ended, null, START)).toEqual(ended)
    expect(withEnded(ended, openPaperRecord(START), START)).toEqual(ended)
  })

  it("are the ten newest", () => {
    let ended: EndedPaperRun[] = []
    for (let n = 0; n < 12; n++)
      ended = withEnded(ended, judged(START + n * HOUR), START + n * HOUR)
    expect(ended).toHaveLength(10)
    expect(ended[0]?.openedTs).toBe(START + 2 * HOUR)
  })

  it("come back from storage as they were, without one that is damaged", () => {
    const [run] = withEnded([], judged(START), START + HOUR)
    const [verdict] = run!.verdicts
    const saved = (...runs: unknown[]) =>
      readEndedPaperRuns(JSON.parse(JSON.stringify(runs)))
    expect(saved(run)).toEqual([run])
    for (const damaged of [
      null,
      { ...run, endedTs: "today" },
      { ...run, totals: { ...run!.totals, pnl: 0.5 } },
      { ...run, verdicts: [{ ...verdict, result: "won" }] },
      { ...run, verdicts: [{ ...verdict, since: undefined }] },
    ])
      expect(saved(damaged, run)).toEqual([run])
  })

  it("are no list where a bot does not keep them", () => {
    for (const saved of [undefined, null, {}, "none"])
      expect(readEndedPaperRuns(saved)).toBeNull()
  })
})
