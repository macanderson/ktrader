import { describe, expect, it } from "vitest"

import type { BacktestTrade } from "../backtest"
import { bookOf, readingProblem, triesOn } from "./book"
import type {
  ForwardLine,
  FreezeLine,
  JudgeLine,
  ReadingLine,
  StartedLine,
  WitnessLine,
} from "./book"
import { readingsDue, readingsUnderWay } from "./readings-due"
import { judgeForward } from "./forward"
import type { ForwardCandidate } from "./forward"
import type { PlantCheck, Word } from "./planted-batch"
import {
  couldSee,
  growthOf,
  isFamily,
  readingStats,
  statedRate,
  steadiness,
  wordOf,
} from "./reading"
import { createRandom } from "../math/random"
import { summarize } from "../sim/stats"
import { mostInRound, roundsOf } from "./rounds"
import { sealProblem, sealedDays } from "./sealed"
import type { Seal } from "./sealed"

const DAY = 86_400_000
const FIRST = Date.UTC(2026, 0, 1)
const END = FIRST + 100 * DAY
const settings = { form: "t1", misses: 2, margin: 1, recall: 2 }
const head = { form: "t1", judge: "abc" }
const daysFrom = (first: number, count = 20): number[] =>
  Array.from({ length: count }, (_, n) => FIRST + (first + n) * DAY)

const freeze = (id: string, changes: Partial<FreezeLine> = {}): FreezeLine => ({
  ...head,
  kind: "freeze",
  at: 0,
  id,
  key: id,
  program: id,
  commit: "c",
  parameters: [],
  variables: [],
  trades: ["S"],
  reads: [],
  orders: "take",
  numbers: null,
  warmDays: 0,
  mostContracts: 1,
  pace: { trades: 25, days: 1 },
  openUntil: FIRST,
  ...changes,
})
const reading = (
  at: number,
  days: readonly number[],
  words: Record<string, Word>,
  check: Partial<PlantCheck> = {}
): [StartedLine, ReadingLine] => [
  {
    ...head,
    kind: "started",
    at: at - 0.5,
    ids: Object.keys(words),
    days,
    seed: 1,
    isReplay: false,
  },
  {
    ...head,
    kind: "reading",
    at,
    of: at - 0.5,
    tries: 1,
    results: Object.entries(words).map(([id, word]) => ({ id, word, sees: 1 })),
    check: {
      at,
      statedRate: 0.001,
      fakes: 20,
      fakesPassed: [],
      fakesBroken: [],
      plantsFound: ["p"],
      plantsMissed: [],
      canary: "quiet",
      ...check,
    },
    admits: true,
    numbers: null,
  },
]

const forward = (at: number, changes: Partial<ForwardLine>): ForwardLine => ({
  ...head,
  ...{ kind: "forward", at, day: 0, live: "recorded", numbers: null },
  ...{ earned: [], stopped: [], agreed: [], doubted: [], missing: [] },
  ...changes,
})

describe("the book", () => {
  const frozen = [freeze("a"), freeze("b"), freeze("c")]

  it("admits who passed, gives each a place for good, and proves nobody", () => {
    const lines: JudgeLine[] = [
      ...frozen,
      ...reading(1, daysFrom(0), { a: "not passed", b: "passed" }),
      ...reading(2, daysFrom(20), { c: "passed" }),
    ]
    const { candidates } = bookOf(lines, settings)
    expect(candidates.get("a")).toMatchObject({
      state: "not passed",
      place: null,
      isForward: false,
    })
    expect(candidates.get("b")).toMatchObject({
      state: "passed",
      place: 1,
      admittedAt: 1,
      isForward: true,
    })
    expect(candidates.get("c")).toMatchObject({ place: 2 })
    const earned = {
      ...head,
      kind: "forward",
      at: 3,
      day: 0,
      earned: ["c"],
      stopped: [],
      live: "saved",
      agreed: [],
      doubted: [],
      missing: [],
      numbers: null,
    } as const
    expect(
      bookOf([...lines, earned], settings).candidates.get("c")?.state
    ).toBe("proven")
    const stopped = { ...earned, at: 4, earned: [], stopped: ["c"] }
    expect(
      bookOf([...lines, earned, stopped], settings).candidates.get("c")?.state
    ).toBe("stopped")
  })

  it("counts an opening without an answer, and holds every reader to it", () => {
    const [started, answer] = reading(1, daysFrom(0), {
      a: "passed",
      b: "broken",
    })
    const no = {
      ...head,
      kind: "refused",
      of: started.at,
      id: "b",
      why: "",
    } as const
    const open: JudgeLine[] = [...frozen, started]
    expect(triesOn(open, daysFrom(0))).toBe(2)
    expect(readingProblem(open, "a", daysFrom(0), settings)).toContain(
      "has read"
    )
    // Who was refused before a day was opened has read nothing. Who was refused after has.
    expect(
      triesOn([...open, { ...no, at: 2, hasRead: false }], daysFrom(0))
    ).toBe(1)
    expect(
      triesOn([...open, { ...no, at: 2, hasRead: true }], daysFrom(0))
    ).toBe(2)
    const shut = [...frozen, started, { ...answer, admits: false }]
    expect(bookOf(shut, settings).candidates.get("a")).toMatchObject({
      state: "passed",
      place: null,
    })
  })

  it("holds who was refused and read after all to the days, and counts it", () => {
    const [started, answer] = reading(2, daysFrom(0), { a: "passed" })
    const no = {
      ...head,
      kind: "refused",
      at: 1.7,
      ...{ of: started.at, id: "a", why: "", hasRead: false },
    } as const
    const lines = [...frozen, started, no, answer]
    expect(triesOn(lines, daysFrom(0))).toBe(1)
    expect(readingProblem(lines, "a", daysFrom(0), settings)).toContain(
      "has read"
    )
  })

  it("holds a second refusal, after the days were read, above the first", () => {
    const [started] = reading(2, daysFrom(0), { a: "passed" })
    const no = (at: number, hasRead: boolean): JudgeLine => ({
      ...{ ...head, at, of: started.at, id: "a", why: "", hasRead },
      kind: "refused",
    })
    const lines = [...frozen, started, no(3, false), no(4, true)]
    expect(triesOn(lines, daysFrom(0))).toBe(1)
    expect(readingProblem(lines, "a", daysFrom(0), settings)).toContain(
      "has read"
    )
  })

  it("takes no replay for a result", () => {
    const lines: JudgeLine[] = [
      ...frozen,
      ...reading(1, daysFrom(0), { a: "passed" }),
    ]
    const [started, answer] = reading(2, daysFrom(20), {
      a: "not passed",
      b: "passed",
    })
    const after = [...lines, { ...started, isReplay: true }, answer]
    const { candidates } = bookOf(after, settings)
    expect(candidates.get("a")).toMatchObject({
      state: "passed",
      isForward: true,
    })
    expect(candidates.get("b")).toMatchObject({ state: "frozen", place: null })
  })

  it("starts anew with a candidate that is frozen again for a later judge, but not on its days", () => {
    const again = freeze("a", { form: "t2", at: 5 })
    const lines = [
      ...frozen,
      ...reading(1, daysFrom(0), { a: "passed" }),
      again,
    ]
    const later = { ...settings, form: "t2" }
    expect(bookOf(lines, later).candidates.get("a")).toMatchObject({
      frozen: again,
      state: "frozen",
      place: null,
    })
    expect(readingProblem(lines, "a", daysFrom(20), later)).toBeNull()
    expect(readingProblem(lines, "a", daysFrom(0), later)).toContain("has read")
  })

  it("admits nobody of a batch whose canary saw nothing", () => {
    for (const canary of ["blind", "alarm", undefined] as const) {
      const lines = [
        ...frozen,
        ...reading(1, daysFrom(0), { a: "passed" }, { canary }),
      ]
      expect(bookOf(lines, settings).candidates.get("a")?.place).toBeNull()
    }
  })

  it("takes the order of its lines for the order of time, whatever a check says", () => {
    const lines = [
      ...frozen,
      ...reading(1, daysFrom(0), { a: "passed" }, { at: 9 }),
      ...reading(2, daysFrom(20), { b: "passed" }, { at: 3 }),
    ]
    expect(bookOf(lines, settings).candidates.get("b")?.place).toBe(2)
  })

  it("doubts a batch whose plant was missed twice, and lets it be read again on its days", () => {
    const missed = { plantsFound: [], plantsMissed: ["p"] }
    const lines: JudgeLine[] = [
      ...frozen,
      ...reading(1, daysFrom(0), { a: "passed" }, missed),
      ...reading(2, daysFrom(20), { b: "passed" }, missed),
    ]
    expect(bookOf(lines, settings).candidates.get("a")).toMatchObject({
      state: "in doubt",
      isForward: false,
    })
    expect(readingProblem(lines, "a", daysFrom(0), settings)).toBeNull()
    const again = [...lines, ...reading(3, daysFrom(0), { a: "passed" })]
    expect(bookOf(again, settings).candidates.get("a")).toMatchObject({
      state: "passed",
      isForward: true,
    })
    expect(readingProblem(again, "a", daysFrom(0), settings)).toContain(
      "has read"
    )
  })

  it("gives no place out of a batch in doubt, and after a doubt a new place from the new reading on", () => {
    const doubtful = { fakesPassed: ["f"] }
    const lines: JudgeLine[] = [
      ...frozen,
      ...reading(1, daysFrom(0), { a: "passed" }, doubtful),
    ]
    expect(bookOf(lines, settings).firstReading).toBe("on")
    expect(bookOf(lines, settings).candidates.get("a")).toMatchObject({
      state: "in doubt",
      place: null,
    })
    const again = [...lines, ...reading(2, daysFrom(20), { a: "passed" })]
    expect(bookOf(again, settings).candidates.get("a")).toMatchObject({
      ...{ state: "passed", place: 1, admittedAt: 2, isForward: true },
    })
    // Here the doubt came after the admission: the first place stays taken.
    const missed = { plantsFound: [], plantsMissed: ["p"] }
    const late: JudgeLine[] = [
      ...frozen,
      ...reading(1, daysFrom(0), { a: "passed" }, missed),
      ...reading(2, daysFrom(20), { b: "not passed" }, missed),
      ...reading(3, daysFrom(40), { a: "passed" }),
    ]
    expect(bookOf(late, settings).candidates.get("a")).toMatchObject({
      ...{ place: 2, admittedAt: 3, isForward: true },
    })
  })

  it("lets a first reading in to paper, and to real money once the live days agree", () => {
    const lines: JudgeLine[] = [
      ...frozen,
      ...reading(1, daysFrom(0), { a: "passed", b: "passed", c: "broken" }),
      ...reading(2, daysFrom(20), { c: "passed" }),
    ]
    const both = (admittedAt: number) =>
      ["a", "b"].map((id) => ({ id, admittedAt }))
    const letIn = (all: readonly JudgeLine[]) =>
      ["a", "b", "c"].map(
        (id) => bookOf(all, settings).candidates.get(id)?.admittedTo
      )
    expect(letIn(lines)).toEqual(["paper", "paper", "paper"])
    const agreed = [
      ...lines,
      forward(3, { agreed: [{ id: "b", admittedAt: 1 }] }),
    ]
    expect(letIn(agreed)).toEqual(["paper", "real money", "paper"])
    const stopped = [...agreed, forward(4, { stopped: ["b"] })]
    expect(letIn(stopped)).toEqual(["paper", null, "paper"])
    // Stopped for good, whatever it is read on and whatever its live days say.
    const after = [...stopped, ...reading(5, daysFrom(40), { b: "passed" })]
    const late = { agreed: [{ id: "b", admittedAt: 5 }] }
    expect(letIn([...after, forward(6, late)])[1]).toBeNull()
    // Days that were saved as the first ones were are as early as those.
    const saved = forward(3, { live: "saved", agreed: both(1) })
    expect(letIn([...lines, saved])).toEqual(["paper", "paper", "paper"])
    // An answer on another admission says nothing about this one.
    expect(letIn([...lines, forward(3, late)])[1]).toBe("paper")
    // Everybody that the same reading admitted read the same days. Nobody may read those again.
    const doubted = [
      ...agreed,
      forward(4, { doubted: [{ id: "a", admittedAt: 1 }] }),
    ]
    expect(letIn(doubted)).toEqual([null, null, "paper"])
    expect(bookOf(doubted, settings).candidates.get("b")).toMatchObject({
      state: "in doubt",
      isForward: false,
    })
    expect(readingProblem(doubted, "b", daysFrom(0), settings)).toContain(
      "has read"
    )
    expect(readingProblem(doubted, "b", daysFrom(20), settings)).toBeNull()
    const again = [...doubted, ...reading(5, daysFrom(40), { b: "passed" })]
    expect(bookOf(again, settings).candidates.get("b")).toMatchObject({
      ...{ place: 4, admittedAt: 5, admittedTo: "paper" },
    })
    // A later reading of one of them, or a replay, does not lift the doubt from the others.
    expect(letIn(again)).toEqual([null, "paper", "paper"])
    const [started, answer] = reading(5, daysFrom(0), { a: "passed" })
    const replay = [{ ...started, isReplay: true }, answer]
    const then = forward(6, { doubted: [{ id: "a", admittedAt: 1 }] })
    expect(letIn([...agreed, ...replay, then])).toEqual([null, null, "paper"])
  })

  it("admits nobody whose orders wait", () => {
    const lines = [
      freeze("a", { orders: "wait" }),
      ...reading(1, daysFrom(0), { a: "passed" }),
    ]
    expect(bookOf(lines, settings).candidates.get("a")).toMatchObject({
      ...{ state: "passed", place: null },
    })
  })

  it("switches the first reading off for good, and admits nobody of that batch", () => {
    const lines: JudgeLine[] = [
      ...frozen,
      ...reading(1, daysFrom(0), { a: "passed" }),
      ...reading(2, daysFrom(20), { b: "passed" }, { fakesPassed: ["f", "g"] }),
      ...reading(3, daysFrom(40), { c: "passed" }),
    ]
    const { firstReading, candidates } = bookOf(lines, settings)
    expect(firstReading).toBe("off")
    // `recall` is 2: what was let in by the batch before goes back into doubt. Its place stays taken.
    expect(candidates.get("a")).toMatchObject({
      ...{ state: "in doubt", place: 1, isForward: false, admittedTo: null },
      doubt: { reading: 1, why: "first reading off" },
    })
    expect(candidates.get("b")?.place).toBeNull()
    expect(candidates.get("c")?.place).toBeNull()
    expect(readingProblem(lines, "a", daysFrom(60), settings)).toContain("off")
    // Another version of the judge starts anew, and only for who is frozen for it.
    const newer = { ...settings, form: "t2" }
    expect(bookOf(lines, newer).firstReading).toBe("on")
    expect(readingProblem(lines, "a", daysFrom(60), newer)).toContain(
      "another judge"
    )
  })

  it("takes back the last batches before the one that switched it off, and none before them", () => {
    const lines: JudgeLine[] = [
      ...frozen,
      ...reading(1, daysFrom(0), { a: "passed" }),
      ...reading(2, daysFrom(20), { b: "passed" }),
      forward(2.2, { live: "saved", earned: ["a", "b"] }),
    ]
    const stateOf = (all: readonly JudgeLine[], id: string) =>
      bookOf(all, settings).candidates.get(id)?.state
    expect(stateOf(lines, "b")).toBe("proven")
    const off: JudgeLine[] = [
      ...lines,
      ...reading(3, daysFrom(40), {}, { canary: "alarm" }),
    ]
    expect(stateOf(off, "a")).toBe("proven")
    expect(stateOf(off, "b")).toBe("in doubt")
    expect(readingsDue(off, settings)).toEqual([
      // Nobody has read it yet, and this judge never will.
      ...[{ id: "b", why: "first reading off", waitsFor: "another judge" }].map(
        (one) => ({ ...one, reading: 2, readDays: daysFrom(20) })
      ),
      {
        ...{ id: "c", why: "never read", reading: null },
        ...{ waitsFor: "another judge", readDays: [] },
      },
    ])
    // Another judge reads it once it is frozen for it. Its days stay read.
    const newer = { ...settings, form: "t2" }
    expect(readingsDue(off, newer).find(({ id }) => id === "b")).toMatchObject({
      waitsFor: "a new freeze",
      readDays: daysFrom(20),
    })
    const again = [...off, freeze("b", { form: "t2" })]
    expect(readingsDue(again, newer).find(({ id }) => id === "b")).toEqual({
      ...{ id: "b", why: "never read", reading: null, waitsFor: null },
      readDays: daysFrom(20),
    })
  })

  it("says who is read next: new ones, and those in doubt until a reading begins", () => {
    const due = (lines: readonly JudgeLine[]) =>
      readingsDue(lines, settings).map(({ id, why, readDays }) => ({
        ...{ id, why, readDays },
      }))
    const fresh = (id: string) => ({ id, why: "never read", readDays: [] })
    expect(due(frozen)).toEqual(["a", "b", "c"].map(fresh))
    const [started, answer] = reading(1, daysFrom(0), {
      a: "passed",
      b: "passed",
    })
    // One that has begun is done again as it is.
    expect(due([...frozen, started])).toEqual([fresh("c")])
    const read = [...frozen, started, answer]
    expect(due(read)).toEqual([fresh("c")])
    const live = [
      ...read,
      ...reading(2, daysFrom(20), { a: "not passed" }),
      forward(3, { live: "saved", doubted: [{ id: "b", admittedAt: 1 }] }),
    ]
    // `a` has a later word of its own. `b` may read no day that one of its batch has read.
    const days = [...daysFrom(0), ...daysFrom(20)]
    expect(due(live)).toEqual([
      { id: "b", why: "live days", readDays: days },
      fresh("c"),
    ])
    const [again] = reading(4, daysFrom(40), { b: "passed" })
    expect(due([...live, again])).toEqual([fresh("c")])
    // The checks of its batch were at fault, so its days are free again. Those of an earlier reading are not.
    const lucky = [
      ...frozen,
      ...reading(1, daysFrom(0), { a: "not passed" }),
      ...reading(2, daysFrom(20), { a: "passed" }, { fakesPassed: ["f"] }),
    ]
    expect(due(lucky)[0]).toEqual({
      ...{ id: "a", why: "its batch", readDays: daysFrom(0) },
    })
    expect(readingProblem(lucky, "a", daysFrom(20), settings)).toBeNull()
  })

  it("does not wait for the answer to a start of an earlier judge, which refuses it", () => {
    const [started] = reading(1, daysFrom(0), { a: "passed" })
    const newer = { ...settings, form: "t2" }
    const again = [freeze("a"), started, freeze("a", { form: "t2" })]
    expect(readingsUnderWay(again, settings)).toEqual([
      { at: started.at, ids: ["a"] },
    ])
    expect(readingsUnderWay(again, newer)).toEqual([])
    expect(readingsDue(again, newer)).toEqual([
      {
        ...{ id: "a", why: "never read", reading: null, waitsFor: null },
        readDays: daysFrom(0),
      },
    ])
    // Everybody in it was refused, so nobody waits for an answer either.
    const no = { ...head, kind: "refused", at: 2, of: started.at } as const
    const refused = { ...no, id: "a", why: "no", hasRead: false }
    expect(readingsUnderWay([...again, refused], settings)).toEqual([])
  })

  it("keeps days shut that a doubt may be about, also after a new freeze for another judge", () => {
    const newer = { ...settings, form: "t2" }
    const dueOf = (lines: readonly JudgeLine[]) =>
      readingsDue(lines, newer).find(({ id }) => id === "a")
    // Its own batch switches the first reading off, and `b` of that batch has read other days before.
    const off = [
      ...frozen,
      ...reading(1, daysFrom(40), { b: "not passed" }),
      ...reading(
        2,
        daysFrom(0),
        { a: "passed", b: "passed" },
        { fakesPassed: ["f", "g", "h", "i", "j", "k", "l"] }
      ),
    ]
    const shut = [...daysFrom(0), ...daysFrom(40)]
    expect(dueOf(off)).toMatchObject({
      ...{ why: "first reading off", readDays: shut },
    })
    const again = [...off, freeze("a", { form: "t2" })]
    expect(dueOf(again)).toMatchObject({ why: "never read", readDays: shut })
    expect(readingProblem(again, "a", daysFrom(0), newer)).toContain("has read")
    expect(readingProblem(again, "a", daysFrom(80), newer)).toBeNull()
  })

  it("lets a key read a day once, and another key not at all on a day that was open", () => {
    const lines: JudgeLine[] = [
      ...frozen,
      freeze("a2", { key: "a" }),
      freeze("late", { openUntil: FIRST + 50 * DAY }),
      ...reading(1, daysFrom(0), { a: "broken" }),
    ]
    expect(readingProblem(lines, "a2", daysFrom(19), settings)).toContain(
      "family"
    )
    expect(readingProblem(lines, "a2", daysFrom(20), settings)).toBeNull()
    expect(readingProblem(lines, "b", daysFrom(0), settings)).toBeNull()
    expect(readingProblem(lines, "late", daysFrom(49), settings)).toContain(
      "open"
    )
    expect(readingProblem(lines, "nobody", daysFrom(0), settings)).toContain(
      "frozen"
    )
    expect(readingProblem(lines, "b", daysFrom(0, 19), settings)).toContain(
      "20"
    )
    const twice = [...daysFrom(0, 19), FIRST]
    expect(readingProblem(lines, "b", twice, settings)).toContain("20")
  })

  it("counts every reading that touched one of the days", () => {
    const lines = [
      ...reading(1, daysFrom(0), { a: "passed", b: "broken" }),
      ...reading(2, daysFrom(19), { c: "not passed" }),
      ...reading(3, daysFrom(60), { d: "passed" }),
    ]
    expect(triesOn(lines, daysFrom(10))).toBe(3)
    expect(triesOn(lines, daysFrom(30))).toBe(1)
  })

  it("says disputed where the witness says another word, and blocks nothing", () => {
    const lines: JudgeLine[] = [
      ...frozen,
      ...reading(1, daysFrom(0), { a: "passed", b: "passed" }),
    ]
    const witness: WitnessLine = {
      ...head,
      kind: "witness",
      at: 2,
      of: 1,
      words: [
        { id: "a", word: "passed" },
        { id: "b", word: "not passed" },
      ],
      ...{ earned: [], stopped: [], agreed: [], doubted: [], missing: [] },
    }
    const { candidates } = bookOf([...lines, witness], settings)
    expect(candidates.get("a")?.isDisputed).toBe(false)
    expect(candidates.get("b")).toMatchObject({
      isDisputed: true,
      isForward: true,
    })
  })

  it("compares all that the witness says of the live days, where both had them", () => {
    const nothing = { earned: [], stopped: [], agreed: [], doubted: [] }
    const a = [{ id: "a", admittedAt: 1 }]
    const isDisputed = (
      judge: Partial<Extract<JudgeLine, { kind: "forward" }>>,
      other: Partial<Extract<JudgeLine, { kind: "witness" }>>
    ) =>
      bookOf(
        [
          ...[...frozen, ...reading(1, daysFrom(0), { a: "passed" })],
          {
            ...{ ...head, kind: "forward", at: 3, day: 0, live: "saved" },
            ...{ ...nothing, missing: [], numbers: null, ...judge },
          },
          {
            ...{ ...head, kind: "witness", at: 4, of: 3, words: [] },
            ...{ ...nothing, missing: [], ...other },
          },
        ],
        settings
      ).candidates.get("a")?.isDisputed
    for (const said of [
      ...[{ earned: ["a"] }, { stopped: ["a"] }, { agreed: a }, { doubted: a }],
    ]) {
      expect(isDisputed(said, said)).toBe(false)
      expect(isDisputed(said, {})).toBe(true)
      expect(isDisputed({}, said)).toBe(true)
      expect(isDisputed(said, { missing: ["a"] })).toBe(false)
      const missing = [{ id: "a", why: "" }]
      expect(isDisputed({ missing }, said)).toBe(false)
    }
  })
})

/** One contract at 50 cents that wins `wins` times in `of`, several a day. */
const tradesOf = (
  days: number,
  each: number,
  wins: number,
  of: number
): BacktestTrade[] =>
  Array.from({ length: days * each }, (_, n) => {
    const entryTs =
      FIRST + 14 * 3_600_000 + Math.floor(n / each) * DAY + (n % each) * 600_000
    const isWon = (n * 7) % of < wins
    return {
      ticker: `S-${n.toString()}`,
      side: "yes",
      entryTs,
      entryPrice: 5_000,
      exitTs: entryTs + 300_000,
      exitPrice: isWon ? 10_000 : 0,
      exit: "result",
      qty: 100,
      fees: 20_000,
      pnl: (isWon ? 500_000 : -500_000) - 20_000,
      waited: false,
    }
  })

describe("the word", () => {
  it("passes what clears the bar of the tries, and never on few days or trades", () => {
    const good = tradesOf(28, 24, 7, 10)
    expect(wordOf(good, 1, 28).word).toBe("passed")
    expect(wordOf(tradesOf(28, 24, 5, 10), 1, 28).word).toBe("not passed")
    expect(wordOf(tradesOf(19, 24, 7, 10), 1, 28).word).toBe("not passed")
    expect(wordOf(tradesOf(28, 3, 10, 10), 1, 28).word).toBe("not passed")
    expect(wordOf([], 1, 28).word).toBe("not passed")
  })

  it("sees the money at risk behind losses of a cent", () => {
    const dear = tradesOf(28, 24, 1, 1).map((one) => ({
      ...one,
      entryPrice: 9_800,
      qty: 100_000,
      fees: 0,
      pnl: 20_000_000,
    }))
    const cheap = tradesOf(28, 1, 0, 1).map((one) => ({
      ...one,
      ticker: `cheap-${one.ticker}`,
      entryPrice: 100,
      fees: 0,
      pnl: -10_000,
    }))
    const both = [...dear, ...cheap].sort((a, b) => a.exitTs - b.exitTs)
    expect(summarize(both).t).toBeGreaterThan(20)
    expect(readingStats(both, 28).t).toBeLessThan(5)
    // What is held to its result is read as everywhere else.
    const plain = tradesOf(28, 24, 7, 10)
    expect(readingStats(plain, 28)).toEqual(summarize(plain))
  })

  it("is not fooled by who stops once it is ahead", () => {
    // Worth nothing. It bets ten contracts until its own result clears the bar, and a tenth of one from then on.
    const worlds = 400
    let fooled = 0
    for (let seed = 1; seed <= worlds; seed++) {
      const random = createRandom(seed)
      const trades: BacktestTrade[] = []
      let isAhead = false
      let [sum, squares] = [0, 0]
      for (const [n, trade] of tradesOf(28, 24, 1, 1).entries()) {
        const qty = isAhead ? 10 : 1_000
        const pnl = (random.uniform() < 0.5 ? 5_000 : -5_000) * qty
        trades.push({ ...trade, qty, pnl, fees: 0 })
        sum += pnl
        squares += pnl ** 2
        isAhead ||= n >= 48 && sum > 2.3 * Math.sqrt(squares)
      }
      if (wordOf(trades, 1, 28).word === "passed") fooled++
    }
    expect(fooled / worlds).toBeLessThan(statedRate(1, 28))
  })

  it("asks for the risk of every day that was read", () => {
    const even = tradesOf(28, 24, 7, 10)
    expect(steadiness(even, 28)).toBeCloseTo(1)
    expect(steadiness(even, 56)).toBeCloseTo(0.5)
    const sold = even.map((one) => ({ ...one, exit: "target" as const }))
    expect(steadiness(sold, 56)).toBeCloseTo(0.5, 1)
    expect(steadiness([], 28)).toBe(1)
  })

  it("gets harder with the tries, and says how often it errs", () => {
    expect(wordOf(tradesOf(28, 24, 7, 10), 50, 28).errors).toBeGreaterThan(
      wordOf(tradesOf(28, 24, 7, 10), 1, 28).errors
    )
    expect(statedRate(1, 28)).toBeLessThan(0.05)
    expect(statedRate(1, 28)).toBeGreaterThan(0.01)
    expect(statedRate(26, 28)).toBeLessThan(statedRate(1, 28) / 10)
  })

  it("sees 3.3 cents in 700 results", () => {
    expect(couldSee(700)).toBeCloseTo(3.33, 2)
    expect(couldSee(0)).toBeNull()
  })

  it("says growth whatever the size of a trade was", () => {
    const trades = tradesOf(28, 24, 7, 10)
    const ten = trades.map((one) => ({
      ...one,
      qty: 1_000,
      fees: 200_000,
      pnl: one.pnl * 10,
    }))
    const growth = growthOf(trades, 0.8, { margin: 300 }, 28)
    expect(growthOf(ten, 0.8, { margin: 300 }, 28)?.seen).toBeCloseTo(
      growth!.seen
    )
    expect(growth!.cautious).toBeLessThan(growth!.seen)
    expect(growthOf([], 0.8, { margin: 300 }, 28)).toBeNull()
    // Days without a trade are days.
    expect(growthOf(trades, 0.8, { margin: 300 }, 56)?.seen).toBeCloseTo(
      growth!.seen / 2
    )
  })
})

describe("a family", () => {
  const of = (key: string, ...moments: string[]) => ({
    key,
    moments: new Set(moments),
  })
  it("has one key, or shares more than half of the moments of the smaller", () => {
    expect(isFamily(of("k"), of("k"))).toBe(true)
    expect(isFamily(of("a", "1", "2"), of("b", "2", "3"))).toBe(false)
    expect(
      isFamily(of("a", "1", "2", "3"), of("b", "2", "3", "4", "5", "6", "7"))
    ).toBe(true)
    expect(isFamily(of("a"), of("b", "1"))).toBe(false)
  })
})

describe("the seals", () => {
  const markets = (ticker: string, closeTs: number) => [
    { ticker, openTs: closeTs - 900_000, closeTs },
  ]
  const none = new Set<string>()
  const ran = new Set(["january"])

  it("shut Bitcoin from 6 December until its test has run, and its test days for good", () => {
    for (const series of ["KXBTC15M", "KXBTC5M"]) {
      const at = (closeTs: number, hasRun: ReadonlySet<string>) =>
        sealProblem(markets(`${series}-X`, closeTs), [], hasRun)
      expect(at(Date.UTC(2026, 11, 6), none)).toBeNull()
      expect(at(Date.UTC(2026, 11, 6, 0, 15), none)).toContain("january")
      expect(at(Date.UTC(2026, 11, 20), ran)).toContain("january")
      expect(at(Date.UTC(2027, 0, 20), none)).toContain("january")
      expect(at(Date.UTC(2027, 0, 18, 0, 15), ran)).toBeNull()
      expect(at(NaN, ran)).toContain("january")
    }
  })

  it("shut a name however it is written", () => {
    for (const name of ["kxbtc15m-1", " KXBTC15M-1", "KXBTC15M "])
      expect(
        sealProblem(markets(name, Date.UTC(2026, 11, 20)), [], none)
      ).toContain("january")
  })

  it("shut what the list names, and by the whole day before one is opened", () => {
    const from = Date.UTC(2026, 11, 31, 21)
    const list: Seal[] = [
      { series: ["KXMADEUP15M"], from, countsFrom: null, test: "mine" },
    ]
    const day = Date.UTC(2026, 11, 31)
    expect(sealedDays(["KXMADEUP15M"], [day], list, none)).toContain("mine")
    expect(
      sealedDays(["KXMADEUP15M"], [day - DAY], list, new Set(["mine"]))
    ).toBeNull()
    const all = [{ ...list[0]!, series: ["KXMADE*"] }]
    expect(sealedDays(["kxmadeup15m"], [day], all, none)).toContain("mine")
    expect(sealedDays(["KXMAD15M"], [day], all, none)).toBeNull()
    // Nobody has said from when on they count, so the result alone opens nothing.
    expect(
      sealedDays(["KXMADEUP15M"], [day + 90 * DAY], list, new Set(["mine"]))
    ).toContain("mine")
    expect(
      sealProblem(markets("KXETH15M-X", from + DAY), list, none)
    ).toBeNull()
  })
})

describe("the forward judge", () => {
  const candidate = (place: number, wins: number): ForwardCandidate => {
    const trades = tradesOf(60, 24, wins, 10).map((one) => ({
      ...one,
      ticker: `${place.toString()}-${one.ticker}`,
    }))
    return {
      ...{ id: place.toString(), key: place.toString(), place, trades },
      ...{ admittedAt: FIRST, mostContracts: 1, line: 0, until: END },
      markets: trades.map(({ ticker, entryTs, exitTs }) => ({
        ticker,
        openTs: entryTs - 60_000,
        closeTs: exitTs,
      })),
    }
  }
  it("finds who earns, by rounds that opened after the admission", () => {
    const [bad, good] = judgeForward([candidate(2, 8), candidate(1, 5)], 0.1)
    expect(good).toMatchObject({ place: 2, stopped: null })
    expect(good?.earned).not.toBeNull()
    expect(bad?.earned).toBeNull()
    const late = { ...candidate(1, 8), admittedAt: FIRST + 59 * DAY }
    const [one] = judgeForward([late], 0.1)
    expect(one?.test.seen).toBe(24)
  })

  it("stops who buys more than it said", () => {
    const one = candidate(1, 8)
    const greedy = {
      ...one,
      trades: one.trades.map((trade) => ({
        ...trade,
        qty: 300,
        pnl: trade.pnl * 3,
      })),
    }
    expect(judgeForward([greedy], 0.1)[0]?.stopped?.why).toBe("more_contracts")
  })

  it("counts contracts by the round, with all markets that overlap in it", () => {
    const [won] = tradesOf(1, 1, 1, 1)
    const hour = 3_600_000
    // An hour, and its four quarters.
    const markets = [0, 0, 1, 2, 3].map((quarter, n) => ({
      ticker: n.toString(),
      openTs: FIRST + (quarter * hour) / 4,
      closeTs: FIRST + (n === 0 ? hour : ((quarter + 1) * hour) / 4),
    }))
    const trades = markets.map(({ ticker, openTs, closeTs }) => ({
      ...{ ...won!, ticker, entryTs: openTs + 1 },
      exitTs: closeTs,
    }))
    expect(mostInRound(trades)).toBe(5)
    expect(mostInRound(trades.slice(1))).toBe(1)
    const judged = (mostContracts: number) =>
      judgeForward(
        [{ ...candidate(1, 5), mostContracts, trades, markets }],
        0.1
      )[0]?.stopped
    expect(judged(4)?.why).toBe("more_contracts")
    expect(judged(5)).toBeNull()
  })

  it("takes the strikes of a ladder for a day as one bet, however long it was open", () => {
    const [won] = tradesOf(1, 1, 1, 1)
    // Each opens four days before it settles, so one is always open. Three strikes are bought in the last hour.
    const ladders = Array.from({ length: 30 }, (_, day) =>
      [0, 1, 2].map((strike) => ({
        ...won!,
        ticker: `${day.toString()}-${strike.toString()}`,
        entryTs: FIRST + (day + 4) * DAY - 3_600_000 + strike,
        exitTs: FIRST + (day + 4) * DAY,
      }))
    ).flat()
    const markets = ladders.map(({ ticker, exitTs }) => ({
      ticker,
      openTs: exitTs - 4 * DAY,
    }))
    expect(roundsOf(ladders, END).size).toBe(30)
    expect(mostInRound(ladders)).toBe(3)
    const one = { ...candidate(1, 5), mostContracts: 3, trades: ladders }
    expect(judgeForward([{ ...one, markets }], 0.1)[0]?.test.seen).toBe(30)
    // Bought as soon as it opens, the next one is held before the last has settled: one bet without an end.
    const held = ladders.map((trade) => ({
      ...trade,
      entryTs: trade.exitTs - 3 * DAY,
    }))
    expect(roundsOf(held, END).size).toBe(1)
    expect(readingStats(held, 30).days).toBe(1)
  })

  it("ends a round when nothing is held, in whatever order the trades come", () => {
    const [won] = tradesOf(1, 1, 1, 1)
    const held = (from: number, to: number) => ({
      ...{ ...won!, entryTs: FIRST + from, exitTs: FIRST + to },
    })
    // The second is bought at the moment that the first settles.
    const trades = [held(20, 30), held(10, 20), held(0, 10), held(5, 8)]
    expect([...roundsOf(trades, FIRST + 30).keys()]).toEqual([
      ...[FIRST + 10, FIRST + 20, FIRST + 30],
    ])
    expect(roundsOf(trades, FIRST + 29).size).toBe(2)
    expect(mostInRound(trades)).toBe(2)
  })

  it("counts one settlement that was bought on three days as one day", () => {
    const [won] = tradesOf(1, 1, 1, 1)
    const exitTs = FIRST + 3.5 * DAY
    const bought = [0.5, 1.5, 2.5].map((day, n) => ({
      ...{ ...won!, ticker: n.toString(), entryTs: FIRST + day * DAY, exitTs },
    }))
    expect(summarize(bought).days).toBe(3)
    expect(readingStats(bought, 28).days).toBe(1)
  })

  it("puts bets that are held at once into one round, so that no loss falls out of it", () => {
    const at = (hours: number): number => FIRST + hours * 3_600_000
    // The short ones win and the long one beside them loses more.
    const [won] = tradesOf(1, 1, 1, 1)
    const [lost] = tradesOf(1, 1, 0, 1)
    const made = Array.from({ length: 60 }, (_, day) =>
      [0, 1, 2, 3].map((n) => ({
        ...(n === 0 ? lost! : won!),
        ticker: `${day.toString()}-${n.toString()}`,
        pnl: n === 0 ? -520_000 : 100_000,
        entryTs: at(day * 24 + n + 0.5),
        exitTs: at(day * 24 + (n === 0 ? 9 : n + 1)),
      }))
    ).flat()
    const markets = made.map(({ ticker, entryTs, exitTs }) => ({
      ticker,
      openTs: entryTs - 1_000,
      closeTs: exitTs,
    }))
    const one = { ...candidate(1, 5), mostContracts: 4, trades: made, markets }
    const [judged] = judgeForward([one], 0.1)
    expect(judged?.test.seen).toBe(60)
    expect(judged?.earned).toBeNull()
    // A round that may still grow is not judged.
    expect(judgeForward([{ ...one, until: at(5) }], 0.1)[0]?.test.seen).toBe(0)
  })
})
