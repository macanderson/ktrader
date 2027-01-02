/**
 * Every move of the log has a case that makes it and one that does not. Then random histories,
 * replayed from the log alone. Every name and number is made up.
 */
import { describe, expect, it } from "vitest"

import { createRandom } from "../math/random"
import type { BenchBot } from "./bots"
import {
  type BenchCandidate,
  type BenchEvidence,
  benchLegState,
} from "./leg-state"
import {
  type BenchLegRead,
  benchLegKey,
  type BenchMove,
  benchMovesSince,
  benchSince,
  newestMoves,
} from "./moves"
import { BENCH_SOURCES, type BenchSource, type BenchState } from "./states"

const HOUR = 3_600_000
const BY = "bench-moves"

const bot = (more: Partial<BenchBot> = {}): BenchBot => ({
  ...{ id: "b1", name: "Heron", side: "real", isOn: true, isRunning: true },
  stake: { now: 0.4, began: 0.25, why: null },
  report: { how: "reports", last: "noon" },
  ...more,
})
const onPaper = (more: Partial<BenchBot> = {}): BenchBot =>
  bot({ id: "p1", name: "Wren", side: "paper", ...more })
const staked = (now: number | null): BenchBot =>
  bot({ stake: { now, began: 0.25, why: null } })
const candidate = (more: Partial<BenchCandidate> = {}): BenchCandidate => ({
  ...{ place: 3, standing: "running", wealth: 2.5, needs: 40, why: null },
  ...more,
})
const NOTHING: BenchEvidence = { bots: [], candidate: null, givenUp: null }

const leg = (
  evidence: Partial<BenchEvidence>,
  more: Partial<BenchLegRead> = {}
): BenchLegRead => ({
  ...{
    hash: "h1",
    series: "KXETH15M",
    version: "made-up@2",
    name: "Made up 2",
  },
  experiment: "made-up-try",
  evidence: { ...NOTHING, ...evidence },
  ...more,
})

/** A log that one job writes, a look an hour. */
function logOf() {
  const rows: BenchMove[] = []
  let at = 0
  const look = (
    legs: readonly BenchLegRead[],
    unread: readonly BenchSource[] = []
  ): BenchMove[] => {
    at += HOUR
    const moves = benchMovesSince(
      newestMoves(rows),
      { legs, unread },
      { at, by: BY }
    )
    rows.push(...moves)
    return moves
  }
  return { rows, look }
}

describe("a move", () => {
  it("comes from nowhere the first time, with who looked, when, and what it is about", () => {
    const { look } = logOf()
    expect(look([leg({ bots: [bot(), onPaper()] })])).toEqual([
      {
        ...{ hash: "h1", series: "KXETH15M", version: "made-up@2" },
        ...{ name: "Made up 2", experiment: "made-up-try" },
        ...{ n: 1, from: null, to: "live", at: HOUR, by: BY },
        condition: "real_bot_trades_it",
        numbers: {
          stakePercent: 40,
          stakeBeganAtPercent: 25,
          restsBelowPercent: 10,
        },
        why: '"Heron" has it with real money. Its stake is 40% of a whole one, and began at 25%.',
        ...{ candidate: null, bots: ["b1"] },
      },
    ])
  })

  it("is not made by a leg that stands where it stood, whatever its numbers do", () => {
    const { look } = logOf()
    look([leg({ bots: [staked(0.4)] })])
    expect(look([leg({ bots: [staked(0.2)] })])).toEqual([])
  })

  it("is not made by a version without a leg", () => {
    expect(logOf().look([leg({}, { series: null })])).toEqual([])
  })

  /** From the first evidence to the second, and the nearest that leaves the leg where it was. */
  const MOVES: [
    BenchState,
    BenchState,
    Partial<BenchEvidence>,
    Partial<BenchEvidence>,
    Partial<BenchEvidence>,
  ][] = [
    [
      "idle",
      "paper",
      {},
      { bots: [onPaper()] },
      { bots: [bot({ isOn: false })] },
    ],
    [
      "paper",
      "candidate",
      { bots: [onPaper()] },
      { bots: [onPaper()], candidate: candidate() },
      { bots: [onPaper()], candidate: candidate({ standing: "ended" }) },
    ],
    [
      "candidate",
      "ready",
      { candidate: candidate() },
      { candidate: candidate({ standing: "earned", wealth: 41 }) },
      { candidate: candidate({ wealth: 39.9 }) },
    ],
    [
      "candidate",
      "paper",
      { bots: [onPaper()], candidate: candidate() },
      { bots: [onPaper()], candidate: candidate({ standing: "ended" }) },
      { bots: [onPaper()], candidate: candidate({ wealth: 0.01 }) },
    ],
    [
      "ready",
      "live",
      { candidate: candidate({ standing: "earned" }) },
      { candidate: candidate({ standing: "earned" }), bots: [bot()] },
      {
        candidate: candidate({ standing: "earned" }),
        bots: [bot({ isOn: false })],
      },
    ],
    [
      "live",
      "resting",
      { bots: [staked(0.4)] },
      { bots: [staked(0.099)] },
      { bots: [staked(0.1)] },
    ],
    [
      "resting",
      "live",
      { bots: [staked(0.05)] },
      { bots: [staked(0.1)] },
      { bots: [staked(0.09)] },
    ],
    [
      "live",
      "idle",
      { bots: [bot()] },
      { bots: [bot({ isOn: false })] },
      { bots: [bot({ isRunning: false })] },
    ],
    [
      "idle",
      "retired",
      {},
      { givenUp: { how: "retired", why: "It paid nothing." } },
      { bots: [bot({ isOn: false })] },
    ],
  ]
  it.each(MOVES)("goes from %s to %s, and not a step before", (...row) => {
    const [from, to, before, after, notYet] = row
    const moved = logOf()
    expect(moved.look([leg(before)])).toMatchObject([{ from: null, to: from }])
    expect(moved.look([leg(after)])).toMatchObject([{ n: 2, from, to }])
    const stayed = logOf()
    stayed.look([leg(before)])
    expect(stayed.look([leg(notYet)])).toEqual([])
  })

  it("carries the numbers of the judge where the judge decides", () => {
    const moves = logOf().look([
      leg({ candidate: candidate(), bots: [onPaper()] }),
      leg({ bots: [onPaper()] }, { series: "KXSOL15M" }),
    ])
    expect(moves).toMatchObject([
      {
        to: "candidate",
        condition: "judge_has_it",
        numbers: { wealth: 2.5, needs: 40 },
        ...{ candidate: 3, bots: [] },
      },
      { to: "paper", numbers: {}, candidate: null, bots: ["p1"] },
    ])
    // Left out where the judge did not say, and no zero.
    expect(
      logOf().look([leg({ candidate: candidate({ wealth: null }) })])[0]
        ?.numbers
    ).toEqual({ needs: 40 })
  })

  it("is made by a leg that is on nothing any more, and by one that comes back", () => {
    const { look } = logOf()
    const other = leg({ bots: [onPaper()] }, { series: "KXSOL15M" })
    look([leg({ bots: [onPaper()] }), other])
    expect(look([other])).toMatchObject([
      {
        ...{ series: "KXETH15M", version: "made-up@2", name: "Made up 2" },
        ...{ n: 2, from: "paper", to: "idle", why: "It is on no bot." },
        experiment: "made-up-try",
      },
    ])
    expect(look([other])).toEqual([])
    expect(look([leg({ bots: [onPaper()] }), other])).toMatchObject([
      { n: 3, from: "idle", to: "paper" },
    ])
    // Its version was given up, which every other row of the version says too.
    const givenUp = { how: "withdrawn", why: null } as const
    expect(look([leg({ givenUp }, { series: null })])).toMatchObject([
      { series: "KXETH15M", from: "paper", to: "retired" },
      { series: "KXSOL15M", from: "paper", to: "retired" },
    ])
  })
})

describe("what is not known", () => {
  it.each(BENCH_SOURCES)(
    "makes no leg go or fall back while %s did not answer",
    (source) => {
      const { look } = logOf()
      look([leg({ bots: [onPaper()] })])
      expect(look([], [source])).toEqual([])
      expect(look([])).toMatchObject([{ to: "idle" }])
    }
  )

  it("moves nothing where the whole storage is silent", () => {
    const { look } = logOf()
    look([
      leg({ bots: [bot()] }),
      leg({ candidate: candidate() }, { hash: "h2" }),
    ])
    expect(look([leg({}), leg({}, { hash: "h2" })], BENCH_SOURCES)).toEqual([])
    expect(look([], BENCH_SOURCES)).toEqual([])
  })

  it("does not hold up a leg that it could not change", () => {
    expect(
      logOf().look([leg({ bots: [bot()] })], ["real_bots", "judge"])
    ).toMatchObject([{ to: "live" }])
    expect(logOf().look([leg({ bots: [onPaper()] })], ["judge"])).toEqual([])
    expect(
      logOf().look([leg({ bots: [onPaper()] })], ["versions"])
    ).toMatchObject([{ to: "paper" }])
  })

  it("is a bot with real money of which nobody can say whether it is on", () => {
    const { look } = logOf()
    look([leg({ bots: [bot(), onPaper()] })])
    expect(look([leg({ bots: [bot({ isOn: null }), onPaper()] })])).toEqual([])
    // With another one that is on for certain, the leg trades real money all the same.
    expect(
      logOf().look([leg({ bots: [bot({ isOn: null }), bot({ id: "b2" })] })])
    ).toMatchObject([{ to: "live", bots: ["b2"] }])
  })

  it.each(["unknown", "withheld"] as const)(
    "is a trial that is %s",
    (standing) => {
      const { look } = logOf()
      look([leg({ candidate: candidate({ standing: "earned" }) })])
      expect(look([leg({ candidate: candidate({ standing }) })])).toEqual([])
      // A bot with real money decides before any judge.
      expect(
        look([leg({ bots: [bot()], candidate: candidate({ standing }) })])
      ).toMatchObject([{ from: "ready", to: "live" }])
    }
  )

  /**
   * The bench calls such a leg live, and the log did too. A bot that was just started, or whose
   * report could not be read, then had a row "live" and an hour later "live, then resting", while
   * its stake had rested all along. No row is ever taken back, so the log waits for the report.
   */
  it.each([
    ["has not reported yet", { how: "none", last: null }],
    ["reports what could not be read", { how: "unread", last: null }],
    ["fell silent before it told of a run", { how: "silent", last: "noon" }],
    ["reports, and of no run that trades it", { how: "reports", last: "noon" }],
  ] as const)("is the stake of a bot with real money that %s", (_, report) => {
    const waiting = bot({
      ...{ isRunning: false, report },
      stake: { now: null, began: 0.25, why: null },
    })
    const { look } = logOf()
    expect(benchLegState({ ...NOTHING, bots: [waiting] }, []).state).toBe(
      "live"
    )
    expect(look([leg({ bots: [waiting] })])).toEqual([])
    look([leg({ bots: [onPaper()] })])
    expect(look([leg({ bots: [waiting, onPaper()] })])).toEqual([])
    // Another one that rests does not say how this one stands.
    const rests = bot({ ...staked(0.05), id: "b2" })
    expect(look([leg({ bots: [waiting, rests] })])).toEqual([])
    expect(look([leg({ bots: [staked(0.05)] })])).toMatchObject([
      { from: "paper", to: "resting" },
    ])
    // One that tells a stake is enough, whatever the others do.
    const trades = bot({ id: "b3" })
    expect(look([leg({ bots: [waiting, rests, trades] })])).toMatchObject([
      { from: "resting", to: "live" },
    ])
  })

  it("is a stake that a running bot never tells: it says that the leg trades, and not that it came back", () => {
    const { look } = logOf()
    expect(look([leg({ bots: [staked(null)] })])).toMatchObject([
      {
        to: "live",
        numbers: { stakeBeganAtPercent: 25, restsBelowPercent: 10 },
      },
    ])
    expect(look([leg({ bots: [staked(0.05)] })])).toMatchObject([
      { to: "resting" },
    ])
    expect(look([leg({ bots: [staked(null)] })])).toEqual([])
    expect(look([leg({ bots: [staked(0.3)] })])).toMatchObject([
      { from: "resting", to: "live" },
    ])
  })
})

it("logs a leg that flickers each time, and once a look at most", () => {
  const { rows, look } = logOf()
  const stakes = [0.11, 0.09, 0.11, 0.09, 0.09, 0.11]
  for (const now of stakes)
    expect(look([leg({ bots: [staked(now)] })]).length).toBeLessThan(2)
  expect(rows.map(({ n, to, at }) => [n, to, at / HOUR])).toEqual([
    [1, "live", 1],
    [2, "resting", 2],
    [3, "live", 3],
    [4, "resting", 4],
    [5, "live", 6],
  ])
})

it("gives two looks at once the same place in the log", () => {
  const { rows, look } = logOf()
  look([leg({ bots: [onPaper()] })])
  const before = newestMoves(rows)
  const read = { legs: [leg({ bots: [bot()] })], unread: [] }
  const one = benchMovesSince(before, read, { at: 2 * HOUR, by: BY })
  const other = benchMovesSince(before, read, { at: 2 * HOUR + 1, by: BY })
  expect(one[0]?.n).toBe(2)
  expect(other[0]?.n).toBe(2)
})

describe("since when", () => {
  it("is the newest row, and says whether anybody saw it come", () => {
    const first = { from: null, to: "live", at: 5 } as const
    expect(benchSince(first, "live")).toEqual({ at: 5, isFirstSeen: true })
    expect(benchSince({ ...first, from: "paper" }, "live")).toEqual({
      at: 5,
      isFirstSeen: false,
    })
  })

  it("is not known where the log says another state, or nothing", () => {
    expect(benchSince({ from: null, to: "live", at: 5 }, "paper")).toBeNull()
    expect(benchSince(undefined, "paper")).toBeNull()
  })
})

describe("the log of a random history", () => {
  /** Twelve legs for `looks` hours: bots come, go and go silent, trials run, versions are given up, and storages do not answer. */
  function historyOf(seed: number, looks: number) {
    const random = createRandom(seed)
    const is = (share: number): boolean => random.uniform() < share
    const oneOf = <T>(all: readonly T[]): T =>
      all[Math.floor(random.uniform() * all.length)]!
    const evidenceNow = (): BenchEvidence => ({
      bots: [
        ...(is(0.4)
          ? [
              bot({
                isOn: oneOf([true, true, true, false, null]),
                stake: {
                  now: oneOf([0.05, 0.09, 0.1, 0.3, 1, null]),
                  ...{ began: 0.25, why: null },
                },
              }),
            ]
          : []),
        ...(is(0.5) ? [onPaper({ isOn: oneOf([true, false, null]) })] : []),
      ],
      candidate: is(0.4)
        ? candidate({
            standing: oneOf([
              ...(["not_met", "running", "earned"] as const),
              ...(["ended", "unknown", "withheld"] as const),
            ]),
          })
        : null,
      givenUp: null,
    })
    const names = ["h1", "h2", "h3"].flatMap((hash) =>
      ["KXA", "KXB", "KXC", "KXD"].map((series) => ({ hash, series }))
    )
    const evidence = new Map<string, BenchEvidence | null>()
    const log = logOf()
    /** What each look could say for certain, next to the log as it was then. */
    const seen: {
      at: number
      certain: Map<string, BenchState>
      rows: number
    }[] = []
    for (let n = 1; n <= looks; n++) {
      for (const name of names)
        if (is(0.3))
          evidence.set(benchLegKey(name), is(0.2) ? null : evidenceNow())
      const unread = is(0.2) ? BENCH_SOURCES.filter(() => is(0.5)) : []
      const isSilent = is(0.05)
      const legs = names.flatMap(({ hash, series }) => {
        const known = evidence.get(benchLegKey({ hash, series }))
        return known && !isSilent ? [leg(known, { hash, series })] : []
      })
      log.look(legs, isSilent ? BENCH_SOURCES : unread)
      const isCertain = ({ bots, candidate: on }: BenchEvidence): boolean =>
        bots.every(({ isOn, stake }) => isOn !== null && stake.now !== null) &&
        on?.standing !== "unknown" &&
        on?.standing !== "withheld"
      seen.push({
        at: n * HOUR,
        rows: log.rows.length,
        certain: new Map(
          isSilent || unread.length > 0
            ? []
            : legs.flatMap((one) =>
                isCertain(one.evidence)
                  ? [
                      [
                        `${one.hash} ${one.series ?? ""}`,
                        benchLegState(one.evidence, []).state,
                      ] as const,
                    ]
                  : []
              )
        ),
      })
    }
    return { rows: log.rows, seen }
  }

  const SEEDS = Array.from({ length: 40 }, (_, at) => at + 1)

  it("gives the states that it was written from, at every look", () => {
    let compared = 0
    for (const seed of SEEDS) {
      const { rows, seen } = historyOf(seed, 60)
      for (const { at, certain } of seen) {
        // From the rows alone, in no order, as somebody would who knows nothing else.
        const then = newestMoves(rows.filter((row) => row.at <= at).reverse())
        for (const [key, state] of certain) {
          expect(then.get(key)?.to).toBe(state)
          compared += 1
        }
      }
    }
    expect(compared).toBeGreaterThan(5_000)
  })

  it("has one unbroken chain for each leg, and no row that says nothing", () => {
    const states = new Set<BenchState>()
    for (const seed of SEEDS) {
      const { rows } = historyOf(seed, 60)
      for (const key of new Set(rows.map(benchLegKey))) {
        const its = rows.filter((row) => benchLegKey(row) === key)
        its.forEach((row, at) => {
          states.add(row.to)
          expect(row.n).toBe(at + 1)
          expect(row.from).toBe(its[at - 1]?.to ?? null)
          expect(row.from).not.toBe(row.to)
          expect(row.at).toBeGreaterThan(its[at - 1]?.at ?? 0)
        })
      }
    }
    expect([...states].sort()).toEqual([
      ...["candidate", "idle", "live", "paper", "ready", "resting"],
    ])
  })
})
