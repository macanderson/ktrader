/** Each condition of the bench has a case that gives its state and one that just misses it. Every name and number is made up. */
import { describe, expect, it } from "vitest"

import {
  BENCH_STATES,
  type BenchBot,
  type BenchCandidate,
  type BenchEvidence,
  benchLegState,
} from "./leg-state"
import { REST_BELOW } from "./settings"

const bot = (more: Partial<BenchBot> = {}): BenchBot => ({
  ...{ id: "b1", name: "Heron", side: "real", isOn: true, isRunning: true },
  stake: { now: 0.4, began: 0.25, why: null },
  ...more,
})
const onPaper = (more: Partial<BenchBot> = {}): BenchBot =>
  bot({ id: "p1", name: "Wren", side: "paper", ...more })
const staked = (now: number | null, began = 0.25): BenchBot =>
  bot({ stake: { now, began, why: null } })
const candidate = (more: Partial<BenchCandidate> = {}): BenchCandidate => ({
  ...{ place: 3, standing: "running", wealth: 2.5, needs: 40, why: null },
  ...more,
})
const standing = (evidence: Partial<BenchEvidence>) =>
  benchLegState({ bots: [], candidate: null, givenUp: null, ...evidence })
const conditionsOf = ({ also }: ReturnType<typeof benchLegState>): string[] =>
  also.map(({ condition }) => condition)

describe("live", () => {
  it("is a bot with real money that is on and has the leg", () => {
    const { state, because, needs } = standing({ bots: [bot()] })
    expect(state).toBe("live")
    expect(because).toEqual({
      condition: "real_bot_trades_it",
      text: '"Heron" has it with real money. Its stake is 40% of a whole one, and began at 25%.',
    })
    expect(needs).toEqual([])
  })

  it("is not one that is off, which is told all the same", () => {
    const read = standing({ bots: [bot({ isOn: false })] })
    expect(read.state).toBe("idle")
    expect(read.because.text).toBe("No bot trades it now.")
    expect(read.also).toEqual([
      {
        condition: "real_bot_is_off",
        text: '"Heron" has it in the plan for real money, and is off.',
      },
    ])
  })

  it("holds while the stake is not known, and says so", () => {
    const { state, because } = standing({ bots: [staked(null)] })
    expect(state).toBe("live")
    expect(because.text).toContain("Its stake now is not known.")
    expect(because.text).not.toMatch(/\b0%/)
  })
})

describe("resting", () => {
  it("is a stake that its results took below the line", () => {
    const { state, because, needs } = standing({ bots: [staked(0.099)] })
    expect(state).toBe("resting")
    expect(because.condition).toBe("stake_below_rest")
    expect(because.text).toContain("9.9% of a whole one, and began at 25%")
    expect(needs).toEqual([
      { text: "Stake in percent of a whole one", have: 9.9, want: 10 },
    ])
  })

  it("is not a stake at the line", () => {
    expect(standing({ bots: [staked(REST_BELOW)] }).state).toBe("live")
  })

  it("is not a stake that the owner set that low", () => {
    expect(standing({ bots: [staked(0.05, 0.05)] }).state).toBe("live")
    const lower = standing({ bots: [staked(0.04, 0.05)] })
    expect(lower.state).toBe("resting")
    expect(lower.needs[0]).toMatchObject({ have: 4, want: 5 })
  })

  it("is not a leg that another bot with real money trades with more", () => {
    const bots = [staked(0.02), bot({ id: "b2", name: "Egret" })]
    expect(standing({ bots }).state).toBe("live")
  })
})

describe("ready and candidate", () => {
  it("is ready once the judge said yes", () => {
    const { state, because, needs } = standing({
      candidate: candidate({ standing: "earned", wealth: 50 }),
    })
    expect(state).toBe("ready")
    expect(because.text).toBe(
      "The judge said yes. Place 3 on the list of the judge."
    )
    expect(needs[0]).toMatchObject({ have: 0, want: 1 })
  })

  it("is a candidate while the evidence is short of what it needs", () => {
    const { state, because, needs } = standing({ candidate: candidate() })
    expect(state).toBe("candidate")
    expect(because.text).toContain("with 2.5 of the 40 that it needs")
    expect(needs[0]).toEqual({
      text: "Evidence for the judge",
      ...{ have: 2.5, want: 40 },
    })
  })

  it("tells the evidence alone where what it needs is not told", () => {
    const { because, needs } = standing({
      candidate: candidate({ needs: null }),
    })
    expect(because.text).toBe(
      "It is on trial, and a stake of 1 on its claim has become 2.5. Place 3 on the list of the judge."
    )
    expect(needs[0]).toEqual({
      text: "A yes of the judge",
      ...{ have: null, want: 1 },
    })
  })

  it("is a candidate before the judge has come to it", () => {
    const { state, because } = standing({
      candidate: candidate({ standing: "not_met", wealth: 1 }),
    })
    expect(state).toBe("candidate")
    expect(because.text).toContain("The judge has not come to it yet.")
  })

  it("is no candidate any more once its trial ended, which is told all the same", () => {
    const read = standing({
      bots: [onPaper()],
      candidate: candidate({
        ...{ standing: "ended", needs: null, why: "Its time was over." },
      }),
    })
    expect(read.state).toBe("paper")
    expect(read.also).toEqual([
      {
        condition: "judge_ended_it",
        text: "The judge ended its trial. Place 3 on the list of the judge. Its time was over.",
      },
    ])
  })

  it.each(["withheld", "unknown"] as const)(
    "does not tell how it stands when that is %s",
    (how) => {
      // Numbers that slipped in are not told either.
      const read = standing({
        candidate: candidate({ standing: how, wealth: 77, why: "Kept shut." }),
      })
      expect(read.state).toBe("candidate")
      expect(read.because.text).toContain("Kept shut.")
      expect(read.needs[0]).toEqual({
        text: "A yes of the judge",
        ...{ have: null, want: 1 },
      })
      expect(JSON.stringify(read)).not.toContain("77")
    }
  )

  it.each(["earned", "running"] as const)(
    "names what nobody works out yet as not known, never as zero (%s)",
    (how) => {
      const { needs } = standing({ candidate: candidate({ standing: how }) })
      expect(needs.slice(1).map(({ have }) => have)).toEqual([null, null, null])
      expect(needs.map(({ want }) => want)).not.toContain(0)
    }
  )
})

describe("paper", () => {
  it("is a paper bot that has the leg, on or off", () => {
    const on = standing({ bots: [onPaper()] })
    expect(on.state).toBe("paper")
    expect(on.because.text).toBe('"Wren" has it on paper.')
    expect(on.needs).toEqual([
      { text: "A place on the list of the judge", have: 0, want: 1 },
    ])
    const off = standing({ bots: [onPaper({ isOn: false })] })
    expect(off.state).toBe("paper")
    expect(off.because.text).toBe('"Wren" has it on paper, and is off.')
  })

  it("names every bot that has it", () => {
    const bots = ["Wren", "Finch", "Lark"].map((name) => onPaper({ name }))
    expect(standing({ bots }).because.text).toBe(
      '"Wren", "Finch", and "Lark" have it on paper.'
    )
  })
})

describe("retired and idle", () => {
  const givenUp = { how: "withdrawn", why: "Replaced." } as const

  it("is retired when it was given up and no bot trades it", () => {
    const { state, because, needs } = standing({ givenUp })
    expect(state).toBe("retired")
    expect(because.text).toBe("This version was withdrawn. Replaced.")
    expect(needs).toEqual([])
  })

  it("is not retired while a bot trades it, and says that it was given up", () => {
    const read = standing({ givenUp, bots: [onPaper()] })
    expect(read.state).toBe("paper")
    expect(conditionsOf(read)).toEqual(["given_up"])
  })

  it("is idle on no bot, with no candidate and not given up", () => {
    expect(standing({})).toEqual({
      state: "idle",
      because: { condition: "no_bot_trades_it", text: "It is on no bot." },
      also: [],
      needs: [{ text: "A paper bot that has it", have: 0, want: 1 }],
    })
  })
})

it("takes the furthest state of several, and tells the others as facts", () => {
  const all: Required<BenchEvidence> = {
    bots: [bot(), onPaper()],
    candidate: candidate({ standing: "earned" }),
    givenUp: { how: "retired", why: null },
  }
  const live = benchLegState(all)
  expect(live.state).toBe("live")
  expect(conditionsOf(live)).toEqual([
    "judge_said_yes",
    "paper_bot_has_it",
    "given_up",
  ])
  // Without the furthest one each time, the next one in order is the state.
  const steps: [Partial<BenchEvidence>, string][] = [
    [{ bots: [staked(0.01), onPaper()] }, "resting"],
    [{ bots: [onPaper()] }, "ready"],
    [{ bots: [onPaper()], candidate: candidate() }, "candidate"],
    [{ bots: [onPaper()], candidate: null }, "paper"],
    [{ bots: [], candidate: null }, "retired"],
    [{ bots: [], candidate: null, givenUp: null }, "idle"],
  ]
  const states = steps.map(
    ([change]) => benchLegState({ ...all, ...change }).state
  )
  expect(states).toEqual(steps.map(([, state]) => state))
  expect(["live", ...states]).toEqual([...BENCH_STATES])
})
