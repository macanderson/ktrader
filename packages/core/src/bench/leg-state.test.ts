/** Each condition of the bench has a case that gives its state and one that just misses it. Every name and number is made up. */
import { describe, expect, it } from "vitest"

import type { BenchBot } from "./bots"
import {
  type BenchCandidate,
  type BenchEvidence,
  benchLegState,
} from "./leg-state"
import { REST_BELOW } from "./settings"
import { BENCH_STATES, type BenchSource } from "./states"

const bot = (more: Partial<BenchBot> = {}): BenchBot => ({
  ...{ id: "b1", name: "Heron", side: "real", isOn: true, isRunning: true },
  stake: { now: 0.4, began: 0.25, why: null },
  report: { how: "reports", last: "noon" },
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
const standing = (
  evidence: Partial<BenchEvidence>,
  unread: readonly BenchSource[] = []
) =>
  benchLegState(
    { bots: [], candidate: null, givenUp: null, ...evidence },
    unread
  )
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

  it.each([
    ["reports", "No run under way trades it."],
    ["silent", "It has not reported since noon."],
    ["none", "It has given no report yet that can be read."],
    ["unread", "What it reports could not be read."],
  ] as const)("says so where no run is known to go on (%s)", (how, text) => {
    const idle = { isRunning: false, report: { how, last: "noon" } }
    const { state, because } = standing({ bots: [bot(idle)] })
    expect(state).toBe("live")
    expect(because.text).toContain(text)
    // By name when another one has it too.
    const both = standing({
      bots: [bot(idle), bot({ id: "b2", name: "Egret" })],
    }).because.text
    expect(both).toMatch(/"Heron"[^.]*\.$/)
    expect(standing({ bots: [bot()] }).because.text).not.toContain(text)
  })

  it("is not one of which nobody knows whether it is on, and that is not off either", () => {
    const silent = { how: "silent", last: "noon" } as const
    const read = standing(
      { bots: [bot({ isOn: null, isRunning: false, report: silent })] },
      ["real_bots"]
    )
    expect(read.state).toBe("idle")
    expect(read.because.text).toBe(
      "Whether a bot trades it now is not known. Not every bot with real money could be read, so it may be live."
    )
    expect(read.also).toEqual([
      {
        condition: "real_bot_is_not_known",
        text: '"Heron" has it with real money. Whether it is on is not known. It has not reported since noon.',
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

  it("never reads as the line while it is below it", () => {
    const { because, needs } = standing({ bots: [staked(0.0998)] })
    expect(because.text).toContain("Its stake is 9.9% of a whole one")
    expect(needs[0]).toMatchObject({ have: 9.9, want: 10 })
  })

  it("holds for a bot that fell silent, by the stake that it last reported", () => {
    const { state, because } = standing({
      bots: [
        bot({
          ...{ isRunning: false, report: { how: "silent", last: "noon" } },
          stake: { now: 0.04, began: 1, why: null },
        }),
      ],
    })
    expect(state).toBe("resting")
    expect(because.text).toBe(
      '"Heron" has it with real money. Its stake was 4% of a whole one when it last reported, and began at 100%. It has not reported since noon. Below 10% it rests.'
    )
  })

  it("names the line that decided, for a stake that began below the usual one", () => {
    const { state, because, needs } = standing({ bots: [staked(0.04, 0.05)] })
    expect(state).toBe("resting")
    expect(because.text).toContain("Its stake is 4% of a whole one")
    expect(because.text).toMatch(/ Below 5% it rests\.$/)
    expect(needs[0]).toMatchObject({ have: 4, want: 5 })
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
    // It was on the list once, and that place is taken.
    expect(read.needs).toEqual([
      { text: "A new place on the list of the judge", have: 0, want: 1 },
    ])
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

describe("what could not be read", () => {
  const evidence: Record<string, Partial<BenchEvidence>> = {
    ready: { candidate: candidate({ standing: "earned" }) },
    paper: { bots: [onPaper()] },
    retired: { givenUp: { how: "retired", why: null } },
    idle: {},
  }
  const whole = Object.fromEntries(
    Object.entries(evidence).map(([state, one]) => [state, standing(one)])
  )

  it.each([
    ["real_bots", { ready: null, paper: 0, retired: undefined, idle: 0 }],
    ["paper_bots", { ready: 0, paper: 0, retired: undefined, idle: null }],
    ["judge", { ready: 0, paper: null, retired: undefined, idle: 0 }],
    ["versions", { ready: 0, paper: 0, retired: undefined, idle: 0 }],
    ["trades", { ready: 0, paper: 0, retired: undefined, idle: 0 }],
  ] as const)(
    "leaves no zero in a need that rests on it (%s)",
    (source, have) => {
      for (const [state, one] of Object.entries(evidence)) {
        const read = standing(one, [source])
        expect(read.state).toBe(state)
        expect(read.needs[0]?.have).toBe(have[state as keyof typeof have])
      }
    }
  )

  it.each([
    ["real_bots", "it may be live", ["ready", "paper", "retired", "idle"]],
    ["paper_bots", "one may have it", ["retired", "idle"]],
    ["judge", "a candidate or ready", ["paper", "retired", "idle"]],
    ["versions", "may be one of them", ["idle"]],
    ["trades", "could not", []],
  ] as const)(
    "is said of each state that it could change (%s)",
    (source, text, states) => {
      const said = Object.entries(evidence).flatMap(([state, one]) =>
        standing(one, [source]).because.text.includes(text) ? [state] : []
      )
      expect(said).toEqual(states)
      // The others say what they say when all is read.
      for (const [state, one] of Object.entries(evidence))
        if (!said.includes(state))
          expect(standing(one, [source]).because).toEqual(whole[state]?.because)
    }
  )

  it("never reads as a leg on no bot while a bot is missing", () => {
    for (const source of ["real_bots", "paper_bots"] as const)
      expect(standing({}, [source]).because.text).toMatch(
        /^Whether a bot has it is not known\./
      )
  })
})

it("takes the furthest state of several, and tells the others as facts", () => {
  const all: Required<BenchEvidence> = {
    bots: [bot(), onPaper()],
    candidate: candidate({ standing: "earned" }),
    givenUp: { how: "retired", why: null },
  }
  const live = benchLegState(all, [])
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
    ([change]) => benchLegState({ ...all, ...change }, []).state
  )
  expect(states).toEqual(steps.map(([, state]) => state))
  expect(["live", ...states]).toEqual([...BENCH_STATES])
})
