/** The page of the bench with what the server told it. That it is what `bench_read` says: `server/capabilities/bench.test.ts`. */
import { benchLegState } from "@ktrader/core/bench/leg-state"
import { isValidElement, type ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { practiceBench } from "@/lib/lab/bench/practice"
import {
  botWords,
  luckWords,
  marginWords,
  moveEvidenceWords,
  moveWords,
  needWords,
  sinceWords,
} from "@/lib/lab/bench/words"
import type {
  BenchBotTold,
  BenchLegTold,
  StrategyBench,
} from "@/server/capabilities/bench"
import type { BenchMoveTold } from "@/server/capabilities/bench-moves"

import { LabBench, LabBenchSkeleton } from "./bench"
import { BenchMoves } from "./moves"
import { StrategyBenchView } from "./view"

const { pageReading } = vi.hoisted(() => ({
  pageReading: vi.fn<(name: string, asked: unknown) => Promise<unknown>>(),
}))
vi.mock("@/server/pages/ask", () => ({ pageReading }))
vi.mock("next/server", () => ({ connection: () => Promise.resolve() }))
vi.mock("@ktrader/ui/kit/explain", () => import("@ktrader/ui/testing/explain"))
beforeEach(() => {
  pageReading.mockReset()
})

/** What a person reads, one piece after the other. */
const textOf = (page: string): string =>
  page
    .replaceAll("<!-- -->", "")
    .replaceAll(/<[^>]*>/g, "|")
    .replaceAll(/\|+/g, "|")
    .replaceAll("&#x27;", "'")
    .replaceAll("&quot;", '"')
const page = async (params: Record<string, string> = {}): Promise<string> =>
  textOf(
    renderToStaticMarkup(
      await LabBench({ searchParams: Promise.resolve(params) })
    )
  )
const told = (value: unknown) =>
  pageReading.mockResolvedValue({ ok: true, value })
const shown = (bench: StrategyBench): string =>
  textOf(renderToStaticMarkup(<StrategyBenchView bench={bench} />))
const rowsOf = (text: string): string =>
  text.slice(text.indexOf("|All contracts|"))

describe("the page", () => {
  it("is the owner's, and shows made-up rows for practice", async () => {
    told(null)
    expect(await page()).toContain("The research is the owner")
    told({ sample: null, bench: { ok: true, value: practiceBench() } })
    const text = await page({ practice: "" })
    for (const words of [
      "made up for a test",
      "|Live|1|",
      "|Resting|1|",
      "|Sample momentum 2, Sample coin A|Live|",
      "|Test expects|+1.50¢ a contract|Give or take 0.90¢|600 trades on 30 days|About 20 trades a day|",
      "|Real money|+0.40¢ a contract|Give or take 2.00¢|60 trades on 6 days|",
      "|Evidence for the judge: 2.5 of 80|",
      "|Stake in percent of a whole one: 5 of 10|",
      "|1 running|",
      "|4 planned|",
    ])
      expect(text).toContain(words)
  })

  it("says that the storage did not answer", async () => {
    const problem = "The storage did not answer."
    told({ sample: null, bench: { ok: false, problem } })
    expect(await page()).toContain(problem)
  })

  it("shows ten rows, and then a button for the others", () => {
    const bench = practiceBench()
    const text = shown(bench)
    expect(bench.legs.length).toBeGreaterThan(10)
    expect(text).toContain(
      `|Show ${(bench.legs.length - 10).toString()} more|10 of ${bench.legs.length.toString()}|`
    )
    const few = shown({ ...bench, legs: bench.legs.slice(0, 10) })
    expect(few).not.toContain("|Show ")
  })

  it("says so when nothing is there", () => {
    const bench = practiceBench()
    const text = shown({ ...bench, found: 0, legs: [], experiments: null })
    expect(text).toContain("|No strategy is on the bench yet|")
    expect(text).toContain("|How many are planned or running is not known.|")
  })
})

/** The keys of the items of the lists in what a component gives back. */
function keysOf(node: ReactNode): (string | null)[] {
  if (Array.isArray(node)) return node.flatMap(keysOf)
  if (!isValidElement<{ children?: ReactNode }>(node)) return []
  return [
    ...(node.type === "li" ? [node.key] : []),
    ...keysOf(node.props.children),
  ]
}

describe("the log of moves", () => {
  const bench = practiceBench()
  const movesOf = (more: Partial<StrategyBench>): string => {
    const text = shown({ ...bench, ...more })
    return text.slice(
      text.indexOf("|Last moves|"),
      text.indexOf("|Experiments|") + 1
    )
  }
  const move: BenchMoveTold = {
    ...{ at: "2027-01-02T08:35:00.000Z", ref: null, version: null },
    ...{ name: "Sample", series: "SAMPLE-A", contracts: "Sample coin A" },
    ...{ from: "candidate", to: "ready", condition: "judge_said_yes" },
    ...{ why: "The judge said yes.", numbers: { wealth: 50, needs: 40 } },
    ...{ candidate: 1, experiment: null, bots: [], by: "bench-moves" },
  }

  it("says under the list what moved last, when and why", () => {
    expect(movesOf({ moves: [move] })).toContain(
      "|Sample, Sample coin A|Jan 2, 3:35 AM|Candidate, then ready|The judge said yes.|Evidence for the judge: 50 of 40|"
    )
    const text = shown(bench)
    // A look that could not tell writes nothing, so the change may be older than an hour.
    expect(text).toContain("came in the hour before, or earlier when")
    expect(text.indexOf("|Last moves|")).toBeGreaterThan(
      text.indexOf("|Strategies|")
    )
    expect(bench.moves?.length).toBeGreaterThan(2)
  })

  it("never says that a strategy moved on the day that it was first seen", () => {
    const text = movesOf({ moves: [{ ...move, from: null, numbers: {} }] })
    expect(text).toContain("|Seen first: ready|The judge said yes.|")
    expect(text).not.toContain("Evidence")
  })

  it("leads to the strategy and to its experiment", () => {
    const html = renderToStaticMarkup(
      <StrategyBenchView
        bench={{
          ...bench,
          moves: [
            { ...move, ref: "version:learned-odds@2", experiment: "a-try" },
          ],
        }}
      />
    )
    expect(html).toContain('href="/lab/experiments/a-try"')
    expect(html).toMatch(/href="[^"]*learned-odds[^"]*"[^>]*>Sample, Sample/)
  })

  it("has words for an empty log, for one that is not told, and for what is left out", () => {
    expect(movesOf({ moves: [] })).toContain("|Nothing in the log yet|")
    const movesNote = "The log of moves could not be read."
    expect(movesOf({ moves: null, movesNote })).toContain(`|${movesNote}|`)
    expect(movesOf({ moves: [move], movesNote: "Some are left out." })).toMatch(
      /\|Some are left out\.\|Sample, /
    )
    expect(renderToStaticMarkup(<LabBenchSkeleton />)).toContain("the bench")
  })

  it("says in each row since when it stands there, and when that is not known", () => {
    const at = "2027-01-02T08:35:00.000Z"
    const row = (more: Partial<BenchLegTold>): string =>
      rowsOf(
        shown({
          ...bench,
          legs: [{ ...bench.legs[0], ...more } as BenchLegTold],
        })
      )
    expect(row({ since: { at, isFirstSeen: false } })).toContain(
      "|Live|Since Jan 2, 3:35 AM|"
    )
    expect(row({ since: { at, isFirstSeen: true } })).toContain(
      "|Live|Seen here first Jan 2, 3:35 AM|"
    )
    expect(row({ since: null, whyNoSince: "No row." })).toContain(
      "|Live|Not known since when|"
    )
    // One on no kind of contract stands nowhere.
    expect(sinceWords({ since: null, whyNoSince: null })).toBeNull()
  })

  it("names both states, whatever they are", () => {
    expect(moveWords({ from: "idle", to: "paper" })).toBe(
      "On no bot, then on paper"
    )
  })

  it("says the numbers of a trial once", () => {
    const numbers = { wealth: 2.5, needs: 40 }
    const candidate = { place: 1, standing: "running", why: null } as const
    const why = benchLegState(
      { bots: [], candidate: { ...candidate, ...numbers }, givenUp: null },
      []
    ).because.text
    expect(why).toContain("2.5 of the 40")
    const text = movesOf({
      moves: [{ ...move, from: "paper", to: "candidate", why, numbers }],
    })
    expect(text).toContain("2.5 of the 40")
    expect(text).not.toContain("Evidence for the judge")
    // The yes of the judge has no number in its sentence.
    expect(moveEvidenceWords({ to: "ready", numbers })).toBe(
      "Evidence for the judge: 2.5 of 40"
    )
    expect(
      moveEvidenceWords({ to: "ready", numbers: { wealth: 2 } })
    ).toBeNull()
  })

  it("lists the newest first, as the log gives them", () => {
    const older = { ...move, name: "Older", at: "2027-01-01T08:35:00.000Z" }
    const text = movesOf({ moves: [move, older] })
    expect(text.indexOf("|Sample, ")).toBeGreaterThan(0)
    expect(text.indexOf("|Older, ")).toBeGreaterThan(text.indexOf("|Sample, "))
    const times = (bench.moves ?? []).map(({ at }) => at)
    expect(times).toEqual(times.toSorted().reverse())
  })

  it("tells two rules of one name apart that moved together", () => {
    const own = { ...move, name: "A rule of your own" }
    const keys = keysOf(
      <ol>
        {BenchMoves({ moves: [own, own], movesNote: null, isPractice: false })}
      </ol>
    )
    expect(keys).toHaveLength(2)
    expect(new Set(keys).size).toBe(2)
  })
})

describe("what nobody knows", () => {
  const bench = practiceBench()
  const bare = bench.legs.find(
    ({ expected, arrived }) => expected === null && arrived.paper === null
  ) as BenchLegTold
  const only = (more: Partial<StrategyBench>) =>
    rowsOf(shown({ ...bench, ...more, legs: [bare] }))

  it("is never a zero, and trades that could not be read are not none", () => {
    expect(only({})).toContain("|Test expects|Not known|")
    expect(only({})).not.toContain("0.00¢")
    // What else could not be read says nothing of the trades.
    const problems = ["The experiments could not be counted."]
    for (const more of [{}, { problems }, { unread: ["judge" as const] }])
      expect(only(more)).toContain("|On paper|No trades|")
    const text = only({ unread: ["trades"] })
    expect(text).toContain("|On paper|Not known|")
    expect(text).not.toContain("No trades")
  })

  it("is no zero among the counts either", () => {
    const { states } = bench.totals
    const text = shown({
      ...bench,
      totals: {
        legs: null,
        states: { ...states, ready: null },
        arrived: { ...bench.totals.arrived, real: null },
      },
    })
    expect(text).toContain("|Ready|Not known yet|")
    expect(text).toContain("|Live|1|")
    expect(text).toMatch(/\|With real money\|Not known yet\|(?!of )/)
  })

  it("says how many luck alone would put above zero", () => {
    // Two of the four traded on two days or fewer, where luck puts none above zero.
    expect(shown(bench)).toContain(
      "|On paper|2|of 4 that traded. Luck alone: fewer than 0.1|"
    )
    expect(shown(bench)).toContain("It is a rough number")
    expect([0, 0.025, 1, 1.25, 1234].map(luckWords)).toEqual([
      "Luck alone: none",
      "Luck alone: fewer than 0.1",
      "Luck alone: about 1",
      "Luck alone: about 1.3",
      "Luck alone: about 1,234",
    ])
  })

  it("takes one line of a row, however many needs nobody knows", () => {
    const open = (text: string) => ({ text, have: null, want: 1 })
    const needs = [
      { text: "Evidence", have: 2, want: 80 },
      open("A"),
      open("B"),
    ]
    const text = (its: BenchLegTold["needs"]) =>
      rowsOf(shown({ ...bench, legs: [{ ...bare, needs: its }] }))
    expect(text(needs)).toContain(
      "|Evidence: 2 of 80|2 things that are not known yet|"
    )
    expect(text([open("A")])).toContain("|1 thing that is not known yet|")
    expect(text(needs.slice(0, 1))).not.toContain("not known yet")
  })

  it("has words of its own in a need, a margin and a stake", () => {
    const need = { text: "Orders filled", want: 80 }
    expect(needWords({ ...need, have: null })).toBe(
      "Orders filled: not known, needs 80"
    )
    expect(needWords({ ...need, have: 0 })).toBe("Orders filled: 0 of 80")
    const day = { trades: 1, days: 1, centsAContractAfterFees: 2 }
    expect(marginWords({ ...day, plusOrMinusCents: null })).toBe(
      "One day cannot say how sure that is"
    )
    const bot: BenchBotTold = {
      ...{ id: "b", name: "B", money: "real", isOn: false, isRunning: false },
      ...{ stakePercent: null, stakeBeganAtPercent: 100, whyTheStake: null },
      note: null,
    }
    expect(botWords(bot)).toBe("B, real money: off, stake not known")
    expect(
      botWords({ ...bot, name: "Real money", isOn: true, stakePercent: 0 })
    ).toBe("Real money: 0% of a whole stake")
    const note = "It has not reported since Dec 30, 9:05 AM New York time."
    expect(botWords({ ...bot, isOn: null, note })).toBe(
      `B, real money: not known whether it is on, stake not known. ${note}`
    )
  })
})
